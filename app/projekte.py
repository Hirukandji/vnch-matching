"""Projekte: hochgeladenes Fachnetz + Matching-Ergebnis + manuelle Korrekturen.

Ablage je Projekt in daten/projekte/<id>/:
  fachnetz.parquet  Original-Fachnetz (Originalattribute, Original-KBS) + Spalte _fid
  projekt.json      Parameter, Status und Ergebnisse je Objekt
"""
from __future__ import annotations

import json
import os
import shutil
import tempfile
import threading
import time
import uuid
import zipfile
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
import pyogrio
import shapely
import shapely.ops

from .matching import Matcher, Parameter

LABEL_KANDIDATEN = ["STRASSENNAME", "ACHSENAME", "NAME", "SEGMENTNAME", "BEZEICHNUNG", "ID", "OBJECTID"]


# ---------------------------------------------------------------- Einlesen
def entpacke_upload(datei: Path, ziel: Path) -> Path:
    """Gibt den lesbaren Datensatzpfad zurück (GeoJSON, GPKG, SHP, GDB)."""
    name = datei.name.lower()
    if name.endswith(".zip"):
        with zipfile.ZipFile(datei) as z:
            for m in z.namelist():
                p = (ziel / m).resolve()
                if not str(p).startswith(str(ziel.resolve())):
                    raise ValueError("Ungültiger Pfad im ZIP")
            z.extractall(ziel)
        gdbs = [p for p in ziel.rglob("*.gdb") if p.is_dir()]
        if gdbs:
            return gdbs[0]
        shps = sorted(ziel.rglob("*.shp"))
        if len(shps) > 1 and len({p.parent for p in shps}) == 1:
            return shps[0].parent  # Ordner mit mehreren Shapefiles = mehrere Layer
        if shps:
            return shps[0]
        for ext in ("*.gpkg", "*.geojson", "*.json"):
            f = sorted(ziel.rglob(ext), key=lambda p: ("tne_referenzen" in p.name, p.name))
            if f:
                return f[0]
        raise ValueError("Im ZIP wurde kein Shapefile, keine File-Geodatabase und kein GeoPackage gefunden.")
    return datei


_NAMENS_RE = None


def _sieht_nach_strassenname_aus(werte) -> bool:
    import re
    global _NAMENS_RE
    _NAMENS_RE = _NAMENS_RE or re.compile(
        r"[a-zäöüéè]{2,}(strasse|str\.|weg|gasse|platz|allee|quai|rain|halde|steig)\b", re.I)
    werte = [str(w) for w in werte if w is not None and str(w).strip()]
    return bool(werte) and sum(1 for w in werte if _NAMENS_RE.search(w)) / len(werte) > 0.3


def linien_layer(pfad: Path) -> list[dict]:
    out = []
    layers = sorted(pyogrio.list_layers(pfad), key=lambda x: ("tne_referenzen" in str(x[0]), str(x[0])))
    for name, gtyp in layers:
        g = (gtyp or "").lower()
        if "line" in g or g in ("unknown", "", "none"):
            try:
                info = pyogrio.read_info(pfad, layer=name)
                probe = pyogrio.read_dataframe(pfad, layer=name, max_features=300, read_geometry=False)
                namensfelder = [c for c in probe.columns
                                if (probe[c].dtype == object or pd.api.types.is_string_dtype(probe[c]))
                                and _sieht_nach_strassenname_aus(probe[c].tolist())]
                out.append(dict(name=str(name), geometrie=gtyp, anzahl=int(info["features"]),
                                felder=[str(f) for f in info["fields"]], namensfelder=namensfelder))
            except Exception:
                pass
    return out


def lese_fachnetz(pfad: Path, layer: str | None) -> gpd.GeoDataFrame:
    gdf = gpd.read_file(pfad, layer=layer, engine="pyogrio")
    if gdf.crs is None:
        xs = shapely.get_coordinates(gdf.geometry.values[:50])[:, 0]
        gdf = gdf.set_crs(2056 if np.nanmedian(xs) > 100000 else 4326)
    gdf = gdf[gdf.geometry.notna() & ~gdf.geometry.is_empty]
    gdf = gdf[gdf.geom_type.isin(["LineString", "MultiLineString"])].reset_index(drop=True)
    if len(gdf) == 0:
        raise ValueError("Der Layer enthält keine Linien.")
    return gdf


def vorschlag_zuordnungen(layer: dict) -> list[dict]:
    """Namensvergleich nur vorschlagen, wenn ein Feld wirklich Strassennamen enthält."""
    nf = layer.get("namensfelder") or []
    return [{"fach": nf[0], "tlm": "STRASSENNAME"}] if nf else []


def _json_wert(v):
    if v is None:
        return None
    if isinstance(v, (np.integer,)):
        return int(v)
    if isinstance(v, (np.floating, float)):
        return None if np.isnan(v) else float(v)
    if isinstance(v, (np.bool_,)):
        return bool(v)
    if isinstance(v, (str, int, bool)):
        return v
    return str(v)


# ---------------------------------------------------------------- Projekt
class Projekt:
    def __init__(self, ordner: Path):
        self.ordner = ordner
        self.lock = threading.RLock()
        self.meta = json.loads((ordner / "projekt.json").read_text(encoding="utf-8"))
        self.gdf = gpd.read_parquet(ordner / "fachnetz.parquet")
        self.lv95 = self.gdf.to_crs(2056).geometry.values
        self._geojson_cache = None
        self._probleme_cache = None

    @property
    def id(self):
        return self.meta["id"]

    def speichern(self):
        with self.lock:
            tmp = self.ordner / "projekt.json.tmp"
            tmp.write_text(json.dumps(self.meta, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, self.ordner / "projekt.json")

    def statistik(self):
        st = {"ok": 0, "unsicher": 0, "kein_match": 0, "manuell": 0}
        for r in self.meta.get("ergebnisse", {}).values():
            st[anzeige_status(r)] = st.get(anzeige_status(r), 0) + 1
        return st

    def zusammenfassung(self):
        m = self.meta
        return dict(id=m["id"], name=m["name"], datei=m["datei"], erstellt=m["erstellt"], anzahl=len(self.gdf),
                    param=m["param"], job=m.get("job"), statistik=self.statistik(), label_feld=m.get("label_feld"),
                    felder=[c for c in self.gdf.columns if c not in ("geometry", "_fid")])

    # ---------------------------------------------------------- matching
    def matching_starten(self, bn):
        def lauf():
            try:
                bn.bereit.wait()
                self.meta["job"] = dict(status="läuft", fortschritt=0.0, start=time.time())
                p = Parameter.aus_dict(self.meta["param"])
                m = Matcher(bn, p)
                attrs = self.gdf.drop(columns="geometry").to_dict("records")

                def fs(x):
                    self.meta["job"]["fortschritt"] = round(x, 3)
                res = m.match_alle(list(self.lv95), attrs, fs)
                with self.lock:
                    alt = self.meta.get("ergebnisse", {})
                    neu = {}
                    for oi, r in res.items():
                        fid = str(int(self.gdf["_fid"].iloc[oi]))
                        if fid in alt and alt[fid].get("manuell"):
                            a = alt[fid]
                            a["auto"] = r
                            neu[fid] = a
                        else:
                            r["auto"] = dict(r)
                            neu[fid] = r
                    self.meta["ergebnisse"] = neu
                    self.meta["job"] = dict(status="fertig", fortschritt=1.0,
                                            dauer_s=round(time.time() - self.meta["job"]["start"], 1))
                    self._geojson_cache = None
                    self._probleme_cache = None
                    self.speichern()
            except Exception as ex:
                import traceback
                traceback.print_exc()
                self.meta["job"] = dict(status="fehler", fehler=repr(ex))
                self.speichern()
        threading.Thread(target=lauf, daemon=True).start()

    # ---------------------------------------------------------- anzeige
    def fachnetz_geojson(self) -> str:
        with self.lock:
            if self._geojson_cache is None:
                wgs = shapely.set_precision(np.asarray(self.gdf.to_crs(4326).geometry.values, dtype=object), 1e-7)
                gj = shapely.to_geojson(wgs)
                erg = self.meta.get("ergebnisse", {})
                lf = self.meta.get("label_feld")
                feats = []
                for k, fid in enumerate(self.gdf["_fid"].values):
                    r = erg.get(str(int(fid)), {})
                    props = dict(fid=int(fid), st=anzeige_status(r) if r else "offen",
                                 lb=None if not lf else _json_wert(self.gdf[lf].iloc[k]))
                    feats.append('{"type":"Feature","id":%d,"geometry":%s,"properties":%s}'
                                 % (int(fid), gj[k], json.dumps(props, ensure_ascii=False)))
                self._geojson_cache = '{"type":"FeatureCollection","features":[' + ",".join(feats) + "]}"
            return self._geojson_cache

    LUECKEN_TYPEN = ("nicht_abgedeckt", "luecke", "gesamt")

    def _stellen(self, k: int, r: dict, bn) -> list[dict]:
        """Problemstellen eines Objekts mit Teilgeometrie (LV95) und betroffenen zugewiesenen Kanten."""
        from .matching import _teile, abschnitt
        teile = _teile(self.lv95[k])
        if not teile:
            return []
        offs = np.concatenate([[0.0], np.cumsum([t.length for t in teile])[:-1]])
        probs = r.get("probleme")
        if probs is None:  # ältere Ergebnisse ohne Problemstellen
            probs = [dict(a=0, b=sum(t.length for t in teile), typ="gesamt", text="; ".join(r.get("gruende", [])), kand=[])]
        zugewiesen = [kk["e"] for kk in r.get("kanten", [])]
        out = []
        for pi, p in enumerate(probs):
            sub = abschnitt(teile, offs, p["a"], p["b"])
            if sub is None:
                continue
            kand = p.get("kand", [])
            betroffen = [e for e in zugewiesen if e in kand]
            if p["typ"] in self.LUECKEN_TYPEN and zugewiesen and p["typ"] != "gesamt":
                d = shapely.distance(bn.geoms[zugewiesen], sub)
                betroffen += [e for e, dd in zip(zugewiesen, d) if dd <= 2.0]
            if sub.geom_type == "LineString":
                punkt = sub.interpolate(0.5, normalized=True)
            else:
                punkt = shapely.ops.nearest_points(sub, sub.centroid)[0]
            out.append(dict(pi=pi, typ=p["typ"], text=p.get("text"), a=p["a"], b=p["b"], sub=sub, punkt=punkt,
                            kand=[e for e in kand if e not in zugewiesen],
                            betroffen=list(dict.fromkeys(betroffen))))
        return out

    def probleme_geojson(self, bn) -> str:
        """Für die Übersichtskarte: Problempunkte, unsichere Basisnetz-Kanten und Lücken-Abschnitte."""
        with self.lock:
            if getattr(self, "_probleme_cache", None) is None:
                erg = self.meta.get("ergebnisse", {})
                geoms, props = [], []
                for k, fid in enumerate(self.gdf["_fid"].values):
                    r = erg.get(str(int(fid)), {})
                    st = anzeige_status(r)
                    if st not in ("unsicher", "kein_match"):
                        continue
                    gesehen = set()
                    try:
                        stellen = self._stellen(k, r, bn)
                    except Exception:  # ein fehlerhaftes Objekt darf die Karte nicht blockieren
                        import traceback
                        print(f"Problemstellen für Objekt {fid} nicht berechenbar:")
                        traceback.print_exc()
                        stellen = []
                    for s in stellen:
                        geoms.append(s["punkt"])
                        props.append(dict(art="punkt", fid=int(fid), st=st, pi=s["pi"], typ=s["typ"], text=s["text"]))
                        if s["typ"] in self.LUECKEN_TYPEN:
                            geoms.append(s["sub"])
                            props.append(dict(art="stelle", fid=int(fid), st=st, pi=s["pi"], typ=s["typ"], text=s["text"]))
                        for e in s["betroffen"]:
                            if e in gesehen:
                                continue
                            gesehen.add(e)
                            geoms.append(bn.geoms[e])
                            props.append(dict(art="kante", fid=int(fid), st=st, pi=s["pi"], e=int(e), typ=s["typ"],
                                              text=s["text"]))
                if geoms:
                    wgs = gpd.GeoSeries(geoms, crs=2056).to_crs(4326).values
                    gj = shapely.to_geojson(shapely.set_precision(np.asarray(wgs, dtype=object), 1e-7))
                else:
                    gj = []
                feats = ['{"type":"Feature","geometry":%s,"properties":%s}' % (g, json.dumps(p, ensure_ascii=False))
                         for g, p in zip(gj, props)]
                self._probleme_cache = '{"type":"FeatureCollection","features":[' + ",".join(feats) + "]}"
            return self._probleme_cache

    def zeile(self, fid: int) -> int:
        idx = np.where(self.gdf["_fid"].values == fid)[0]
        if not len(idx):
            raise KeyError(fid)
        return int(idx[0])

    def objekt(self, fid: int, bn) -> dict:
        k = self.zeile(fid)
        attrs = {c: _json_wert(v) for c, v in self.gdf.drop(columns=["geometry"]).iloc[k].items() if c != "_fid"}
        r = self.meta.get("ergebnisse", {}).get(str(fid), {})
        kanten = []
        for kk in r.get("kanten", []):
            info = bn.kante_info(kk["e"])
            info.update(f0=kk["f0"], f1=kk["f1"], q=kk.get("q"), md=kk.get("md"))
            kanten.append(info)
        g = shapely.set_precision(self.gdf.to_crs(4326).geometry.values[k], 1e-7)
        # Problemstellen, betroffene (unsichere) Kanten und mögliche Kandidaten (nur wenn nicht manuell)
        probleme, kand, unsicher = [], [], set()
        if not r.get("manuell") and anzeige_status(r) in ("unsicher", "kein_match"):
            try:
                stellen = self._stellen(k, r, bn)
            except Exception:
                import traceback
                traceback.print_exc()
                stellen = []
            for s in stellen:
                wgs = gpd.GeoSeries([s["sub"], s["sub"].buffer(30), s["punkt"]], crs=2056).to_crs(4326).values
                probleme.append(dict(typ=s["typ"], text=s["text"], laenge_m=round(s["b"] - s["a"]),
                                     bbox=list(shapely.bounds(wgs[1])),
                                     geometry=json.loads(shapely.to_geojson(shapely.set_precision(wgs[0], 1e-7))),
                                     punkt=list(shapely.get_coordinates(wgs[2])[0]),
                                     kand=s["kand"], betroffen=s["betroffen"]))
                kand += s["kand"]
                unsicher |= set(s["betroffen"])
        for kk in kanten:
            kk["unsicher"] = kk["i"] in unsicher
        kand = list(dict.fromkeys(kand))
        return dict(probleme=probleme, kandidaten_geojson=kanten_geojson(bn, kand),fid=fid, attribute=attrs, ergebnis={x: r.get(x) for x in
                    ("status", "gruende", "abdeckung", "mittl_abstand", "mehrdeutig", "luecken", "konfidenz",
                     "manuell", "bemerkung")} | {"anzeige_status": anzeige_status(r) if r else "offen"},
                    kanten=kanten, kanten_geojson=kanten_geojson(bn, [kk["e"] for kk in r.get("kanten", [])], unsicher),
                    bbox=list(shapely.bounds(g)), hat_auto=bool(r.get("auto")),
                    auto_status=(r.get("auto") or {}).get("status"))

    def manuell_setzen(self, fid: int, kanten: list, bn, bemerkung: str | None = None):
        with self.lock:
            k = self.zeile(fid)
            m = Matcher(bn, Parameter.aus_dict(self.meta["param"]))
            r = m.manuell_bewerten(self.lv95[k], kanten)
            alt = self.meta["ergebnisse"].get(str(fid), {})
            r["auto"] = alt.get("auto")
            r["manuell"] = True
            r["bemerkung"] = bemerkung
            r["geaendert"] = time.strftime("%Y-%m-%d %H:%M:%S")
            self.meta["ergebnisse"][str(fid)] = r
            self._geojson_cache = None
            self._probleme_cache = None
            self.speichern()

    def auto_wiederherstellen(self, fid: int, bn):
        with self.lock:
            alt = self.meta["ergebnisse"].get(str(fid), {})
            auto = alt.get("auto")
            if not auto:
                return
            r = dict(auto)
            r["auto"] = auto
            r["manuell"] = False
            self.meta["ergebnisse"][str(fid)] = r
            self._geojson_cache = None
            self._probleme_cache = None
            self.speichern()


def anzeige_status(r: dict) -> str:
    if not r:
        return "offen"
    if r.get("manuell"):
        return "manuell"
    return r.get("status", "offen")


def kanten_geojson(bn, idx, unsicher=()) -> dict:
    feats = []
    for e in idx:
        feats.append({"type": "Feature", "id": int(e), "geometry": json.loads(bn.geojson_geom[e]),
                      "properties": {"i": int(e), "oa": _json_wert(bn.props["OBJEKTART"][e]),
                                     "n": _json_wert(bn.props["STRASSENNAME"][e]), "u": int(e) in unsicher}})
    return {"type": "FeatureCollection", "features": feats}


class ProjektVerwaltung:
    def __init__(self, ordner: Path):
        self.ordner = ordner
        self.ordner.mkdir(parents=True, exist_ok=True)
        self.projekte: dict[str, Projekt] = {}
        for p in sorted(self.ordner.iterdir()):
            if (p / "projekt.json").exists():
                try:
                    pr = Projekt(p)
                    if (pr.meta.get("job") or {}).get("status") == "läuft":
                        pr.meta["job"] = dict(status="abgebrochen")
                    self.projekte[pr.id] = pr
                except Exception as ex:
                    print("Projekt nicht lesbar:", p, ex)

    def neu(self, gdf: gpd.GeoDataFrame, name: str, datei: str, param: dict, label_feld: str | None) -> Projekt:
        pid = time.strftime("%Y%m%d-%H%M%S-") + uuid.uuid4().hex[:6]
        ordner = self.ordner / pid
        ordner.mkdir(parents=True)
        gdf = gdf.copy()
        gdf["_fid"] = np.arange(1, len(gdf) + 1)
        gdf.to_parquet(ordner / "fachnetz.parquet")
        if not label_feld:
            # erstes Kandidatenfeld mit genügend unterschiedlichen Werten
            n = len(gdf)
            label_feld = next((c for c in LABEL_KANDIDATEN + [c for c in gdf.columns if "NAME" in c.upper()]
                               if c in gdf.columns and gdf[c].nunique() >= max(2, 0.05 * n)), None)
        meta = dict(id=pid, name=name, datei=datei, erstellt=time.strftime("%Y-%m-%d %H:%M"),
                    param=param, label_feld=label_feld, crs=gdf.crs.to_string() if gdf.crs else None,
                    job=dict(status="wartet"), ergebnisse={})
        (ordner / "projekt.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
        pr = Projekt(ordner)
        self.projekte[pid] = pr
        return pr

    def loeschen(self, pid: str):
        pr = self.projekte.pop(pid, None)
        if pr:
            shutil.rmtree(pr.ordner, ignore_errors=True)

"""Korrekturmeldungen an den Basisnetz-Ersteller.

Eine Meldung beschreibt eine Stelle, an der das Basisnetz fehlt oder nicht aktuell ist:
  - Perimeter (Polygon, optional)
  - Linien: selbst gezeichnet oder aus Fachnetz-Abschnitten übernommen (auf den Perimeter zugeschnitten)
  - Typ, Bemerkung, Datum, Projekt

Ablage: daten/meldungen/meldungen.json (Geometrien in WGS84, wie im Browser).
Export: File-Geodatabase / GeoPackage / Shapefile / GeoJSON mit den Layern
  korrektur_perimeter (Polygon) und korrektur_linien (Linie).
"""
from __future__ import annotations

import json
import tempfile
import threading
import time
import uuid
import zipfile
from pathlib import Path

import geopandas as gpd
import shapely
import shapely.ops
from pyproj import Transformer
from shapely.geometry import LineString, Polygon, mapping, shape

TYPEN = {
    "fehlt": "Basisnetz fehlt",
    "veraltet": "Basisnetz nicht aktuell",
    "geometrie": "Geometrie ungenau",
    "attribut": "Attribut falsch",
    "sonstiges": "Sonstiges",
}

_ZU_LV95 = Transformer.from_crs(4326, 2056, always_xy=True)
_ZU_WGS = Transformer.from_crs(2056, 4326, always_xy=True)


def lv95(lon: float, lat: float) -> tuple[float, float]:
    return _ZU_LV95.transform(lon, lat)


def _nach_lv95(g):
    return shapely.ops.transform(_ZU_LV95.transform, g)


def _nach_wgs(g):
    return shapely.ops.transform(_ZU_WGS.transform, g)


def _linien(g) -> list[LineString]:
    """Beliebige Geometrie -> Liste einfacher Linien (zusammengehängt, wo möglich)."""
    if g is None or g.is_empty:
        return []
    teile = [x for x in shapely.get_parts(g) if x.geom_type in ("LineString", "MultiLineString")]
    if not teile:
        return []
    m = shapely.ops.linemerge(shapely.MultiLineString([p for t in teile for p in shapely.get_parts(t)]))
    return [LineString([c[:2] for c in p.coords]) for p in shapely.get_parts(m) if p.length > 0.5]


class Meldungen:
    def __init__(self, ordner: Path):
        self.ordner = ordner
        self.datei = ordner / "meldungen.json"
        self.lock = threading.Lock()
        self.liste: list[dict] = []
        if self.datei.exists():
            try:
                self.liste = json.loads(self.datei.read_text(encoding="utf-8"))
            except Exception as ex:
                print("Meldungen nicht lesbar:", ex)

    def _speichern(self):
        self.ordner.mkdir(parents=True, exist_ok=True)
        tmp = self.datei.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.liste, ensure_ascii=False), encoding="utf-8")
        tmp.replace(self.datei)

    # ---------------------------------------------------------------- Erfassen
    def erfassen(self, daten: dict, projekte) -> dict:
        typ = daten.get("typ") or "fehlt"
        if typ not in TYPEN:
            raise ValueError("Unbekannter Typ")
        peri = None
        if daten.get("perimeter") and len(daten["perimeter"]) >= 3:
            ring = [tuple(map(float, c[:2])) for c in daten["perimeter"]]
            peri = Polygon(ring)
            if not peri.is_valid:
                peri = shapely.make_valid(peri)
                peri = max(shapely.get_parts(peri), key=lambda p: p.area) if peri.geom_type != "Polygon" else peri
        peri_lv = _nach_lv95(peri) if peri is not None else None

        linien = []
        for coords in daten.get("linien") or []:
            if len(coords) >= 2:
                linien.append(dict(quelle="gezeichnet", geometry=mapping(LineString([c[:2] for c in coords]))))
        for ref in daten.get("fachnetz") or []:
            pr = projekte.projekte.get(ref.get("pid"))
            if pr is None:
                continue
            fid = int(ref["fid"])
            treffer = (pr.gdf["_fid"].values == fid).nonzero()[0]
            if not len(treffer):
                continue
            k = int(treffer[0])
            g = pr.lv95[k]
            if peri_lv is not None:
                g = g.intersection(peri_lv.buffer(0.01))
            lf = pr.meta.get("label_feld")
            name = None if not lf or lf not in pr.gdf.columns else pr.gdf[lf].iloc[k]
            for teil in _linien(g):
                linien.append(dict(quelle="fachnetz", projekt=pr.meta["name"], fn_fid=fid,
                                   fn_name=None if name is None else str(name),
                                   geometry=mapping(_nach_wgs(teil))))
        if peri is None and not linien:
            raise ValueError("Bitte einen Perimeter zeichnen oder mindestens eine Linie erfassen.")
        for nr, l in enumerate(linien, 1):
            l["nr"] = nr
            l["laenge_m"] = round(_nach_lv95(shape(l["geometry"])).length, 1)
        m = dict(id=uuid.uuid4().hex[:8], typ=typ, bemerkung=(daten.get("bemerkung") or "").strip(),
                 erstellt=time.strftime("%Y-%m-%d %H:%M"), projekt=daten.get("projekt_name"),
                 perimeter=mapping(peri) if peri is not None else None,
                 flaeche_m2=round(peri_lv.area, 1) if peri_lv is not None else None,
                 linien=linien)
        with self.lock:
            self.liste.append(m)
            self._speichern()
        return m

    def aendern(self, mid: str, daten: dict) -> dict:
        with self.lock:
            m = self._finde(mid)
            if "typ" in daten and daten["typ"] in TYPEN:
                m["typ"] = daten["typ"]
            if "bemerkung" in daten:
                m["bemerkung"] = (daten["bemerkung"] or "").strip()
            self._speichern()
            return m

    def loeschen(self, mid: str):
        with self.lock:
            self.liste = [m for m in self.liste if m["id"] != mid]
            self._speichern()

    def _finde(self, mid: str) -> dict:
        for m in self.liste:
            if m["id"] == mid:
                return m
        raise KeyError(mid)

    # ---------------------------------------------------------------- Karte
    def geojson(self) -> dict:
        feats = []
        for m in self.liste:
            p = dict(mid=m["id"], typ=m["typ"])
            if m.get("perimeter"):
                feats.append(dict(type="Feature", geometry=m["perimeter"], properties=p | {"art": "perimeter"}))
            for l in m["linien"]:
                feats.append(dict(type="Feature", geometry=l["geometry"],
                                  properties=p | {"art": "linie", "quelle": l["quelle"]}))
        return {"type": "FeatureCollection", "features": feats}

    # ---------------------------------------------------------------- Export
    def exportieren(self, fmt: str, crs: int, formate: dict) -> tuple[Path, str]:
        if fmt not in formate:
            raise ValueError("Unbekanntes Format")
        if not self.liste:
            raise ValueError("Es sind noch keine Korrekturmeldungen erfasst.")
        peri_rows, lin_rows = [], []
        for m in self.liste:
            basis = dict(MELD_ID=m["id"], TYP=TYPEN.get(m["typ"], m["typ"]), BEMERKUNG=m.get("bemerkung") or None,
                         DATUM=m["erstellt"], PROJEKT=m.get("projekt"))
            if m.get("perimeter"):
                peri_rows.append(basis | dict(ANZ_LIN=len(m["linien"]), FLAECHE_M2=m.get("flaeche_m2"),
                                              geometry=shape(m["perimeter"])))
            for l in m["linien"]:
                lin_rows.append(basis | dict(LIN_NR=l["nr"], QUELLE=l["quelle"], FN_PROJEKT=l.get("projekt"),
                                             FN_FID=l.get("fn_fid"), FN_NAME=l.get("fn_name"),
                                             LAENGE_M=l.get("laenge_m"), geometry=shape(l["geometry"])))
        peri = gpd.GeoDataFrame(peri_rows, geometry="geometry", crs=4326) if peri_rows else None
        lin = gpd.GeoDataFrame(lin_rows, geometry="geometry", crs=4326) if lin_rows else None
        layer = []
        if peri is not None:
            peri["ANZ_LIN"] = peri["ANZ_LIN"].astype("int32")
            layer.append(("korrektur_perimeter", peri.to_crs(crs)))
        if lin is not None:
            lin["FN_FID"] = lin["FN_FID"].astype("Int32")
            lin["LIN_NR"] = lin["LIN_NR"].astype("int32")
            layer.append(("korrektur_linien", lin.to_crs(crs)))

        name = "Korrekturmeldungen_Basisnetz_" + time.strftime("%Y%m%d")
        tmp = Path(tempfile.mkdtemp(prefix="vnch_meldungen_"))
        treiber = formate[fmt][1]
        if fmt in ("gdb", "gpkg"):
            ziel = tmp / (name + (".gdb" if fmt == "gdb" else ".gpkg"))
            for ln, df in layer:
                df.to_file(ziel, driver=treiber, layer=ln, engine="pyogrio")
            if fmt == "gpkg":
                return ziel, ziel.name
            return _zip(ziel, tmp / (name + "_gdb.zip")), name + "_gdb.zip"
        ordner = tmp / name
        ordner.mkdir()
        for ln, df in layer:
            if fmt == "shp":
                df.to_file(ordner / f"{ln}.shp", driver=treiber, engine="pyogrio", encoding="UTF-8")
            else:
                df.to_file(ordner / f"{ln}.geojson", driver=treiber, engine="pyogrio",
                           **({"RFC7946": "YES"} if crs == 4326 else {}))
        return _zip(ordner, tmp / f"{name}_{fmt}.zip"), f"{name}_{fmt}.zip"


def _zip(ordner: Path, ziel: Path) -> Path:
    with zipfile.ZipFile(ziel, "w", zipfile.ZIP_DEFLATED) as zf:
        for p in ordner.rglob("*"):
            if p.is_file():
                zf.write(p, Path(ordner.name) / p.relative_to(ordner))
    return ziel

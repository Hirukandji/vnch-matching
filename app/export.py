"""Export des referenzierten Fachnetzes als File-Geodatabase, Shapefile, GeoPackage oder GeoJSON.

Zwei Layer:
  fachnetz_referenziert  Fachnetz-Objekte (Originalgeometrie + Originalattribute + Referenzfelder)
  tne_referenzen         eine Zeile je Zuordnung Fachnetz-Objekt <-> TNE-Kante (Geometrie = Kantenabschnitt)

Feldnamen der Referenzfelder sind <= 10 Zeichen (Shapefile-tauglich).
"""
from __future__ import annotations

import shutil
import tempfile
import zipfile
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely
from shapely.ops import substring

from .projekte import anzeige_status

FORMATE = {
    "gdb": ("File-Geodatabase (.gdb, gezippt)", "OpenFileGDB"),
    "shp": ("Shapefile (gezippt)", "ESRI Shapefile"),
    "geojson": ("GeoJSON", "GeoJSON"),
    "gpkg": ("GeoPackage", "GPKG"),
}


def _referenz_tabellen(pr, bn, crs):
    gdf = pr.gdf.copy()
    erg = pr.meta.get("ergebnisse", {})
    tne_ids, anz, status, gruende, abd, abst, man, konf, bem = [], [], [], [], [], [], [], [], []
    ref_rows = []
    id_feld = next((c for c in ("OBJECTID", "ID", "SEGMENTID") if c in gdf.columns), None)
    for k, fid in enumerate(gdf["_fid"].values):
        r = erg.get(str(int(fid)), {})
        ks = r.get("kanten", [])
        ids = list(dict.fromkeys(str(bn.props["object_id"][x["e"]]) for x in ks))
        tne_ids.append(";".join(ids))
        anz.append(len(ids))
        status.append(anzeige_status(r) if r else "offen")
        gruende.append("; ".join(r.get("gruende", []) or []))
        abd.append(round(100 * r.get("abdeckung", 0), 1) if r else None)
        abst.append(r.get("mittl_abstand"))
        man.append(1 if r.get("manuell") else 0)
        konf.append(r.get("konfidenz"))
        bem.append(r.get("bemerkung"))
        for x in ks:
            e = x["e"]
            g = bn.geoms[e]
            f0, f1 = sorted((float(x.get("f0", 0)), float(x.get("f1", 1))))
            if f1 - f0 < 0.999 and (f1 - f0) * bn.length[e] > 0.5:
                g = substring(g, f0, f1, normalized=True)
            ref_rows.append(dict(
                FN_FID=int(fid),
                FN_ID=None if id_feld is None else _str(gdf[id_feld].iloc[k]),
                TNE_ID=str(bn.props["object_id"][e]),
                BN_OBJID=_int(bn.props["OBJECTID"][e]),
                VON_POS=round(f0, 4), BIS_POS=round(f1, 4),
                KANTE_M=round(float(bn.length[e]), 2),
                REF_M=round(float(bn.length[e]) * (f1 - f0), 2),
                ABST_M=x.get("md"), QUAL=x.get("q"),
                MANUELL=1 if r.get("manuell") else 0,
                OBJEKTART=_str(bn.props["OBJEKTART"][e]),
                STR_NAME=_str(bn.props["STRASSENNAME"][e]),
                BELAG=_str(bn.props["BELAGSART"][e]),
                geometry=g,
            ))
    gdf["TNE_IDS"] = tne_ids
    gdf["TNE_ANZ"] = anz
    gdf["M_STATUS"] = status
    gdf["M_GRUND"] = gruende
    gdf["M_ABDECK"] = abd
    gdf["M_ABST"] = abst
    gdf["M_KONF"] = konf
    gdf["M_MANUELL"] = man
    gdf["M_BEMERK"] = bem
    gdf = gdf.rename(columns={"_fid": "FN_FID"})
    gdf = gdf.to_crs(crs)
    if ref_rows:
        refs = gpd.GeoDataFrame(ref_rows, geometry="geometry", crs=2056).to_crs(crs)
    else:
        refs = gpd.GeoDataFrame(columns=["FN_FID", "TNE_ID", "geometry"], geometry="geometry", crs=crs)
    # Objektspalten (Listen, Datum o.ä.) in Text umwandeln, Int64 -> Int32 (ArcGIS-kompatibel)
    for df in (gdf, refs):
        for c in df.columns:
            if c != "geometry" and str(df[c].dtype) in ("int64", "Int64"):
                v = df[c]
                if v.isna().any() or v.abs().max() >= 2**31:
                    df[c] = v.astype("float64") if v.isna().any() else v
                else:
                    df[c] = v.astype("int32")
            if c != "geometry" and df[c].dtype == object:
                df[c] = df[c].map(lambda v: None if v is None or (isinstance(v, float) and np.isnan(v)) else str(v))
    return gdf, refs


def _str(v):
    if v is None or (isinstance(v, float) and np.isnan(v)):
        return None
    return str(v)


def _int(v):
    try:
        return int(v)
    except Exception:
        return None


def exportieren(pr, bn, fmt: str, crs: int = 2056, mit_referenzen: bool = True) -> tuple[Path, str]:
    """Erzeugt die Exportdatei. Rückgabe: (Pfad, Downloadname)."""
    if fmt not in FORMATE:
        raise ValueError("Unbekanntes Format")
    fach, refs = _referenz_tabellen(pr, bn, crs)
    basis = _dateiname(pr.meta["name"]) + "_referenziert"
    tmp = Path(tempfile.mkdtemp(prefix="vnch_export_"))
    treiber = FORMATE[fmt][1]
    if fmt == "gdb":
        ziel = tmp / (basis + ".gdb")
        fach.to_file(ziel, driver=treiber, layer="fachnetz_referenziert", engine="pyogrio")
        if mit_referenzen:
            refs.to_file(ziel, driver=treiber, layer="tne_referenzen", engine="pyogrio")
        return _zip(ziel, tmp / (basis + "_gdb.zip")), basis + "_gdb.zip"
    if fmt == "gpkg":
        ziel = tmp / (basis + ".gpkg")
        fach.to_file(ziel, driver=treiber, layer="fachnetz_referenziert", engine="pyogrio")
        if mit_referenzen:
            refs.to_file(ziel, driver=treiber, layer="tne_referenzen", engine="pyogrio")
        return ziel, ziel.name
    if fmt == "shp":
        ordner = tmp / basis
        ordner.mkdir()
        fach.to_file(ordner / "fachnetz_referenziert.shp", driver=treiber, engine="pyogrio", encoding="UTF-8")
        if mit_referenzen:
            refs.to_file(ordner / "tne_referenzen.shp", driver=treiber, engine="pyogrio", encoding="UTF-8")
        return _zip(ordner, tmp / (basis + "_shp.zip")), basis + "_shp.zip"
    # geojson
    opts = {"RFC7946": "YES"} if crs == 4326 else {}
    f1 = tmp / (basis + ".geojson")
    fach.to_file(f1, driver=treiber, engine="pyogrio", **opts)
    if not mit_referenzen:
        return f1, f1.name
    f2 = tmp / (_dateiname(pr.meta["name"]) + "_tne_referenzen.geojson")
    refs.to_file(f2, driver=treiber, engine="pyogrio", **opts)
    z = tmp / (basis + "_geojson.zip")
    with zipfile.ZipFile(z, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.write(f1, f1.name)
        zf.write(f2, f2.name)
    return z, z.name


def _zip(ordner: Path, ziel: Path) -> Path:
    with zipfile.ZipFile(ziel, "w", zipfile.ZIP_DEFLATED) as zf:
        for p in ordner.rglob("*"):
            if p.is_file():
                zf.write(p, Path(ordner.name) / p.relative_to(ordner))
    return ziel


def _dateiname(s: str) -> str:
    import re
    return re.sub(r"[^A-Za-z0-9_\-]+", "_", s).strip("_") or "fachnetz"

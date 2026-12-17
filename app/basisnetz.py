"""Basisnetz (Verkehrsnetz CH, TNE-Kanten) laden, cachen und abfragen.

Das Basisnetz wird einmalig aus der GeoJSON-/GPKG-/GDB-Quelle gelesen und als
GeoParquet (LV95) im Cache-Ordner abgelegt. Folgestarts lesen nur den Cache.
"""
from __future__ import annotations

import os
import threading
import time
from pathlib import Path

import geopandas as gpd
import numpy as np
import pandas as pd
import shapely
from shapely import STRtree

# TLM-Attribute, die für Matching, Anzeige und Export gebraucht werden.
TLM_FELDER = [
    "OBJECTID", "object_id", "from_node_object_id", "to_node_object_id", "basetype",
    "OBJEKTART", "STRASSENNAME", "NAME", "BELAGSART", "KUNSTBAUTE", "WANDERWEGE",
    "VERKEHRSBESCHRAENKUNG", "BEFAHRBARKEIT", "VERKEHRSBEDEUTUNG", "RICHTUNGSGETRENNT",
    "KREISEL", "STUFE", "EIGENTUEMER",
]


def _merge_line(g):
    g = shapely.force_2d(g)
    if g is not None and g.geom_type == "MultiLineString":
        m = shapely.line_merge(g)
        if m.geom_type == "MultiLineString":
            m = max(m.geoms, key=lambda x: x.length)
        return m
    return g


class Basisnetz:
    def __init__(self, quelle: str | Path, cache_dir: str | Path):
        self.quelle = Path(quelle)
        self.cache_dir = Path(cache_dir)
        self.status = "nicht geladen"
        self.fehler = None
        self.bereit = threading.Event()

    # ------------------------------------------------------------------ laden
    def laden(self):
        try:
            t0 = time.time()
            self.cache_dir.mkdir(parents=True, exist_ok=True)
            cache = self.cache_dir / (self.quelle.stem + ".parquet")
            if cache.exists() and cache.stat().st_mtime >= self.quelle.stat().st_mtime:
                self.status = "Lade Basisnetz aus Cache …"
                gdf = gpd.read_parquet(cache)
            else:
                self.status = "Lese Basisnetz (erster Start, dauert 1-3 Minuten) …"
                import pyogrio
                vorhandene = set(pyogrio.read_info(self.quelle)["fields"])
                spalten = [c for c in TLM_FELDER if c in vorhandene]
                gdf = gpd.read_file(self.quelle, engine="pyogrio", columns=spalten)
                if gdf.crs is None:
                    gdf = gdf.set_crs(4326)
                gdf = gdf.to_crs(2056)
                gdf["geometry"] = [_merge_line(g) for g in gdf.geometry.values]
                gdf = gdf[~gdf.geometry.is_empty & gdf.geometry.notna()].reset_index(drop=True)
                for c in TLM_FELDER:
                    if c not in gdf.columns:
                        gdf[c] = None
                gdf.to_parquet(cache)
            self.status = "Baue räumlichen Index …"
            self.gdf = gdf.reset_index(drop=True)
            self.geoms = np.asarray(gdf.geometry.values, dtype=object)  # LV95
            self.length = shapely.length(self.geoms)
            self.tree = STRtree(self.geoms)
            wgs = gpd.GeoSeries(self.geoms, crs=2056).to_crs(4326).values
            self.geoms_wgs = shapely.set_precision(np.asarray(wgs, dtype=object), 1e-7)
            self.geojson_geom = shapely.to_geojson(self.geoms_wgs)
            # Knoten-Indizes für Zusammenhangsprüfung
            fn = gdf["from_node_object_id"].astype(str).values
            tn = gdf["to_node_object_id"].astype(str).values
            codes, uniq = pd.factorize(np.concatenate([fn, tn]))
            n = len(gdf)
            self.fn = codes[:n]
            self.tn = codes[n:]
            self.props = {c: gdf[c].values for c in TLM_FELDER if c in gdf.columns}
            self.anzeige_props = [
                "{" + f'"i":{i},"oa":{_js(oa)},"n":{_js(nm)}' + "}"
                for i, (oa, nm) in enumerate(zip(gdf["OBJEKTART"].values, gdf["STRASSENNAME"].values))
            ]
            self.status = "bereit ({} Kanten, {:.0f} s)".format(f"{len(gdf):,}".replace(",", "'"), time.time() - t0)
            self.bereit.set()
        except Exception as ex:  # pragma: no cover
            import traceback
            traceback.print_exc()
            self.fehler = repr(ex)
            self.status = f"Fehler beim Laden: {ex}"

    def starte_laden(self):
        threading.Thread(target=self.laden, daemon=True).start()

    # --------------------------------------------------------------- abfragen
    def bbox_geojson(self, minx, miny, maxx, maxy, limit=25000) -> str:
        """Kanten im WGS84-Ausschnitt als GeoJSON-String."""
        from pyproj import Transformer
        t = Transformer.from_crs(4326, 2056, always_xy=True)
        xs, ys = t.transform([minx, maxx, minx, maxx], [miny, miny, maxy, maxy])
        box = shapely.box(min(xs), min(ys), max(xs), max(ys))
        idx = self.tree.query(box, predicate="intersects")
        idx = np.sort(idx)[:limit]
        feats = [
            '{"type":"Feature","id":%d,"geometry":%s,"properties":%s}'
            % (i, self.geojson_geom[i], self.anzeige_props[i])
            for i in idx
        ]
        return '{"type":"FeatureCollection","features":[' + ",".join(feats) + "]}"

    def kante_info(self, i: int) -> dict:
        d = {k: _py(v[i]) for k, v in self.props.items()}
        d["i"] = int(i)
        d["laenge_m"] = round(float(self.length[i]), 1)
        return d


def _py(v):
    if v is None:
        return None
    if isinstance(v, float) and np.isnan(v):
        return None
    if isinstance(v, np.generic):
        v = v.item()
        if isinstance(v, float) and np.isnan(v):
            return None
    return v


def _js(v):
    import json
    return json.dumps(_py(v), ensure_ascii=False)


def kuerzester_pfad(bn, von: int, nach: int, puffer: float = 400.0, max_kanten: int = 20000):
    """Kürzester Pfad (Kantenliste) zwischen zwei Kanten, inkl. beider Kanten."""
    import heapq
    if von == nach:
        return [von]
    box = shapely.envelope(shapely.union(bn.geoms[von], bn.geoms[nach])).buffer(puffer)
    idx = bn.tree.query(box, predicate="intersects")[:max_kanten]
    adj = {}
    for e in idx:
        a, b = int(bn.fn[e]), int(bn.tn[e])
        w = float(bn.length[e])
        adj.setdefault(a, []).append((b, w, int(e)))
        adj.setdefault(b, []).append((a, w, int(e)))
    start = [int(bn.fn[von]), int(bn.tn[von])]
    ziel = {int(bn.fn[nach]), int(bn.tn[nach])}
    dist = {s: 0.0 for s in start}
    pred = {}
    pq = [(0.0, s) for s in start]
    gefunden = None
    while pq:
        d, u = heapq.heappop(pq)
        if d > dist.get(u, 1e18):
            continue
        if u in ziel:
            gefunden = u
            break
        for v, w, e in adj.get(u, []):
            if d + w < dist.get(v, 1e18):
                dist[v] = d + w
                pred[v] = (u, e)
                heapq.heappush(pq, (d + w, v))
    if gefunden is None:
        return None
    pfad = [nach]
    u = gefunden
    while u in pred:
        u, e = pred[u]
        pfad.append(e)
    pfad.append(von)
    return list(dict.fromkeys(reversed(pfad)))

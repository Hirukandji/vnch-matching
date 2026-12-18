"""VNCH Matching-Korrektur – Webserver (FastAPI).

Start:  python -m app            (siehe README.md)
"""
from __future__ import annotations

import json
import os
import shutil
import tempfile
import uuid
from pathlib import Path

from fastapi import BackgroundTasks, FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

from . import VERSION
from .basisnetz import Basisnetz, kuerzester_pfad
from .export import FORMATE, exportieren
from .matching import PROFILE, Parameter
from .meldungen import TYPEN, Meldungen, lv95
from .projekte import ProjektVerwaltung, entpacke_upload, lese_fachnetz, linien_layer, vorschlag_zuordnungen

WURZEL = Path(__file__).resolve().parent.parent
DATEN = Path(os.environ.get("VNCH_DATEN", WURZEL / "daten"))


def _basisnetz_pfad() -> Path:
    p = os.environ.get("VNCH_BASISNETZ")
    if p:
        return Path(p)
    for kand in sorted(DATEN.glob("*")):
        if kand.is_file() and kand.suffix.lower() in (".json", ".geojson", ".gpkg") and kand.stem.lower().startswith("bn"):
            return kand
    for kand in sorted(DATEN.glob("*.gdb")):
        return kand
    return DATEN / "bn_edge_spatialJoin_TLM_KTZH.json"


BN = Basisnetz(_basisnetz_pfad(), DATEN / "cache")
PROJEKTE = ProjektVerwaltung(DATEN / "projekte")
MELDUNGEN = Meldungen(DATEN / "meldungen")
UPLOADS: dict[str, dict] = {}

app = FastAPI(title="VNCH Matching-Korrektur")


@app.exception_handler(Exception)
async def _fehler(request, ex):
    """Unerwartete Fehler mit Ursache zurückgeben (wird in der App rot angezeigt) und ins Fenster schreiben."""
    import traceback
    traceback.print_exc()
    return JSONResponse({"detail": f"Serverfehler bei {request.url.path}: {type(ex).__name__}: {ex}"}, status_code=500)


@app.on_event("startup")
def _start():
    if not BN.quelle.exists():
        BN.status = f"Basisnetz nicht gefunden: {BN.quelle}. Datei in den Ordner 'daten' kopieren und neu starten."
        return
    BN.starte_laden()


# ------------------------------------------------------------------ Basisnetz
@app.get("/api/status")
def status():
    return dict(version=VERSION, basisnetz=BN.status, bereit=BN.bereit.is_set(), quelle=str(BN.quelle.name),
                profile=PROFILE, formate={k: v[0] for k, v in FORMATE.items()},
                parameter=Parameter().__dict__, meldung_typen=TYPEN)


@app.post("/api/beenden")
def beenden():
    """Beendet den Server (wird beim Start einer neueren Version aufgerufen)."""
    import threading
    threading.Timer(0.5, lambda: os._exit(0)).start()
    return dict(ok=True, version=VERSION)


@app.get("/api/basisnetz")
def basisnetz(bbox: str):
    if not BN.bereit.is_set():
        raise HTTPException(503, BN.status)
    minx, miny, maxx, maxy = map(float, bbox.split(","))
    return Response(BN.bbox_geojson(minx, miny, maxx, maxy), media_type="application/geo+json")


@app.get("/api/basisnetz/pfad")
def pfad(von: int, nach: int):
    if not BN.bereit.is_set():
        raise HTTPException(503, BN.status)
    p = kuerzester_pfad(BN, von, nach)
    if p is None:
        raise HTTPException(404, "Kein Weg im Basisnetz gefunden (max. 400 m Umkreis).")
    from .projekte import kanten_geojson
    return kanten_geojson(BN, p)


@app.get("/api/basisnetz/{i}")
def kante(i: int):
    if not BN.bereit.is_set():
        raise HTTPException(503, BN.status)
    return BN.kante_info(i)


# ------------------------------------------------------------------ Upload
@app.post("/api/upload")
async def upload(datei: UploadFile = File(...)):
    token = uuid.uuid4().hex
    ordner = Path(tempfile.mkdtemp(prefix="vnch_upload_"))
    ziel = ordner / Path(datei.filename).name
    with open(ziel, "wb") as f:
        shutil.copyfileobj(datei.file, f)
    try:
        pfad = entpacke_upload(ziel, ordner / "x")
        layer = linien_layer(pfad)
    except Exception as ex:
        shutil.rmtree(ordner, ignore_errors=True)
        raise HTTPException(400, f"Datei nicht lesbar: {ex}")
    if not layer:
        raise HTTPException(400, "Keine Linien-Layer gefunden.")
    UPLOADS[token] = dict(pfad=str(pfad), ordner=str(ordner), datei=datei.filename)
    for l in layer:
        l["vorschlag"] = vorschlag_zuordnungen(l)
    return dict(token=token, datei=datei.filename, layer=layer, tlm_felder=list(BN.props.keys()) if BN.bereit.is_set() else [])


class NeuesProjekt(BaseModel):
    token: str
    layer: str | None = None
    name: str
    profil: str = "langsamverkehr"
    toleranz: float = 15.0
    max_winkel: float = 35.0
    zuordnungen: list[dict] = []
    label_feld: str | None = None
    schwellwerte: dict = {}


@app.post("/api/projekte")
def projekt_neu(p: NeuesProjekt):
    up = UPLOADS.get(p.token)
    if not up:
        raise HTTPException(400, "Upload abgelaufen, bitte Datei erneut hochladen.")
    try:
        gdf = lese_fachnetz(Path(up["pfad"]), p.layer)
    except Exception as ex:
        raise HTTPException(400, str(ex))
    param = dict(profil=p.profil, toleranz=p.toleranz, max_winkel=p.max_winkel,
                 zuordnungen=[z for z in p.zuordnungen if z.get("fach") and z.get("tlm")])
    param.update(_schwellwerte(p.schwellwerte))
    pr = PROJEKTE.neu(gdf, p.name, up["datei"], param, p.label_feld)
    shutil.rmtree(up["ordner"], ignore_errors=True)
    UPLOADS.pop(p.token, None)
    pr.matching_starten(BN)
    return pr.zusammenfassung()


@app.get("/api/projekte")
def projekte():
    return [pr.zusammenfassung() for pr in sorted(PROJEKTE.projekte.values(), key=lambda x: x.id, reverse=True)]


def _pr(pid):
    pr = PROJEKTE.projekte.get(pid)
    if not pr:
        raise HTTPException(404, "Projekt nicht gefunden")
    return pr


@app.get("/api/projekte/{pid}")
def projekt(pid: str):
    return _pr(pid).zusammenfassung()


@app.delete("/api/projekte/{pid}")
def projekt_loeschen(pid: str):
    _pr(pid)
    PROJEKTE.loeschen(pid)
    return {"ok": True}


SCHWELLWERTE = ("min_abdeckung", "kein_match_unter", "parallel_faktor", "max_abstand_anteil", "luecken_pruefen",
                "min_stelle_m")


def _schwellwerte(d: dict | None) -> dict:
    return {k: v for k, v in (d or {}).items() if k in SCHWELLWERTE and v is not None}


class Neuberechnung(BaseModel):
    profil: str | None = None
    toleranz: float | None = None
    max_winkel: float | None = None
    zuordnungen: list[dict] | None = None
    schwellwerte: dict | None = None


@app.post("/api/projekte/{pid}/matching")
def neu_matchen(pid: str, p: Neuberechnung):
    """Auto-Matching neu rechnen. Manuell bestätigte Objekte bleiben erhalten."""
    pr = _pr(pid)
    for k, v in p.model_dump().items():
        if v is not None and k != "schwellwerte":
            pr.meta["param"][k] = v
    pr.meta["param"].update(_schwellwerte(p.schwellwerte))
    pr.matching_starten(BN)
    return pr.zusammenfassung()


@app.get("/api/projekte/{pid}/fachnetz")
def fachnetz(pid: str):
    return Response(_pr(pid).fachnetz_geojson(), media_type="application/geo+json")


@app.get("/api/projekte/{pid}/probleme")
def probleme(pid: str):
    return Response(_pr(pid).probleme_geojson(BN), media_type="application/geo+json")


@app.get("/api/projekte/{pid}/liste")
def liste(pid: str):
    """Kompakte Liste aller Objekte für Navigation (Status, Konfidenz, Label)."""
    pr = _pr(pid)
    erg = pr.meta.get("ergebnisse", {})
    lf = pr.meta.get("label_feld")
    out = []
    from .projekte import _json_wert, anzeige_status
    for k, fid in enumerate(pr.gdf["_fid"].values):
        r = erg.get(str(int(fid)), {})
        out.append(dict(fid=int(fid), st=anzeige_status(r), konf=r.get("konfidenz"),
                        gr="; ".join(r.get("gruende", []) or []),
                        lb=None if not lf else _json_wert(pr.gdf[lf].iloc[k])))
    return out


@app.get("/api/projekte/{pid}/objekte/{fid}")
def objekt(pid: str, fid: int):
    try:
        return _pr(pid).objekt(fid, BN)
    except KeyError:
        raise HTTPException(404, "Objekt nicht gefunden")


class Korrektur(BaseModel):
    kanten: list[dict]
    bemerkung: str | None = None


@app.put("/api/projekte/{pid}/objekte/{fid}")
def korrigieren(pid: str, fid: int, k: Korrektur):
    pr = _pr(pid)
    pr.manuell_setzen(fid, k.kanten, BN, k.bemerkung)
    return pr.objekt(fid, BN) | {"statistik": pr.statistik()}


@app.post("/api/projekte/{pid}/objekte/{fid}/auto")
def auto(pid: str, fid: int):
    pr = _pr(pid)
    pr.auto_wiederherstellen(fid, BN)
    return pr.objekt(fid, BN) | {"statistik": pr.statistik()}


@app.get("/api/projekte/{pid}/export")
def export(pid: str, background: BackgroundTasks, format: str = "gdb", crs: int = 2056, referenzen: bool = True):
    pr = _pr(pid)
    if crs not in (2056, 4326):
        raise HTTPException(400, "crs muss 2056 oder 4326 sein")
    try:
        pfad, name = exportieren(pr, BN, format, crs, referenzen)
    except ValueError as ex:
        raise HTTPException(400, str(ex))
    background.add_task(shutil.rmtree, pfad.parent, True)
    return FileResponse(pfad, filename=name)


# ------------------------------------------------------------------ Koordinaten
@app.get("/api/koordinate")
def koordinate(lon: float, lat: float):
    e, n = lv95(lon, lat)
    return dict(e=round(e, 2), n=round(n, 2), lon=round(lon, 7), lat=round(lat, 7))


# ------------------------------------------------------------------ Korrekturmeldungen
@app.get("/api/meldungen")
def meldungen_liste():
    return dict(liste=MELDUNGEN.liste, karte=MELDUNGEN.geojson())


@app.post("/api/meldungen")
def meldung_neu(daten: dict):
    try:
        return MELDUNGEN.erfassen(daten, PROJEKTE)
    except ValueError as ex:
        raise HTTPException(400, str(ex))


@app.put("/api/meldungen/{mid}")
def meldung_aendern(mid: str, daten: dict):
    try:
        return MELDUNGEN.aendern(mid, daten)
    except KeyError:
        raise HTTPException(404, "Meldung nicht gefunden")


@app.delete("/api/meldungen/{mid}")
def meldung_loeschen(mid: str):
    MELDUNGEN.loeschen(mid)
    return dict(ok=True)


@app.get("/api/meldungen/export")
def meldungen_export(background: BackgroundTasks, format: str = "gdb", crs: int = 2056):
    if crs not in (2056, 4326):
        raise HTTPException(400, "crs muss 2056 oder 4326 sein")
    try:
        pfad, name = MELDUNGEN.exportieren(format, crs, FORMATE)
    except ValueError as ex:
        raise HTTPException(400, str(ex))
    background.add_task(shutil.rmtree, pfad.parent, True)
    return FileResponse(pfad, filename=name)


# ------------------------------------------------------------------ Frontend
STATIC = Path(__file__).resolve().parent / "static"


@app.middleware("http")
async def _kein_cache(request, call_next):
    """Browser sollen nach einem Update nie alte JS/CSS-Dateien verwenden."""
    antwort = await call_next(request)
    antwort.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
    return antwort


@app.get("/", include_in_schema=False)
@app.get("/index.html", include_in_schema=False)
def startseite():
    html = (STATIC / "index.html").read_text(encoding="utf-8")
    for datei in ("app.js", "style.css"):
        html = html.replace(f'"{datei}"', f'"{datei}?v={VERSION}"')
    return Response(html, media_type="text/html")


app.mount("/", StaticFiles(directory=STATIC, html=True), name="static")

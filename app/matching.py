"""Automatisches Matching eines Fachnetzes auf das Basisnetz (TNE-Kanten).

Vorgehen (alles in LV95, Meter):
1. Kandidaten: alle Basisnetz-Kanten innerhalb der Toleranz zur Fachnetz-Linie.
2. Jede Kandidatenkante wird alle ~3 m abgetastet. Ein Abtastpunkt "passt", wenn er
   näher als die Toleranz an der Fachnetz-Linie liegt UND die Richtung beider
   Linien ähnlich ist (max. Winkel). Daraus: Anteil passender Kantenlänge,
   mittlerer Abstand, abgedeckter Abschnitt auf Kante (von/bis) und Fachnetz.
3. Strassenattribute (TLM): Profilgewichte nach OBJEKTART/basetype und optional
   Namens-/Attributvergleich (Fachnetz-Feld <-> TLM-Feld).
4. Parallele Kandidaten für denselben Fachnetz-Abschnitt: die beste Kante gewinnt,
   ist die zweitbeste fast gleich gut, wird das Objekt als "unsicher" markiert.
5. Kurze Verbindungskanten (Kreuzungen), die zwei gewählte Kanten verbinden, werden
   ergänzt.
6. Bewertung pro Fachnetz-Objekt: Abdeckung, Abstand, Lücken, Mehrdeutigkeit,
   Attributkonflikt -> Status ok / unsicher / kein_match.
"""
from __future__ import annotations

import math
import re
from dataclasses import dataclass, field

import numpy as np
import shapely

STEP = 3.0  # m Abtastabstand auf den Basisnetz-Kanten
DIR_D = 2.0  # m Fenster für Richtungsbestimmung

BAHN_BASETYPES = {2, 3, 5, 12}
HLS = {"Autobahn", "Autostrasse", "Einfahrt", "Ausfahrt", "Raststaette", "Dienstzufahrt"}
WEGE = {"1m Weg", "2m Weg", "1m Wegfragment", "2m Wegfragment"}

PROFILE = {
    "langsamverkehr": "Langsamverkehr (Fuss/Velo/Wanderwege)",
    "strasse": "Strassennetz (MIV)",
    "neutral": "Neutral (nur Lage)",
}


def profil_gewicht(profil: str, oa, bt, vb_bed, befahrbar) -> float:
    """0 = Kante ausgeschlossen, 1 = neutral, >1 bevorzugt."""
    try:
        bt = int(bt) if bt is not None and not (isinstance(bt, float) and math.isnan(bt)) else None
    except Exception:
        bt = None
    if profil == "neutral":
        return 1.0
    if bt in BAHN_BASETYPES:
        return 0.0
    if profil == "langsamverkehr":
        if oa in HLS or vb_bed == "Hochleistungsstrasse":
            return 0.15
        if bt == 4:  # Fähre
            return 0.6
        return 1.0
    if profil == "strasse":
        if oa in WEGE:
            return 0.55
        if befahrbar == "Falsch":
            return 0.7
        if bt == 4:
            return 0.6
        return 1.0
    return 1.0


_NORM_RE = re.compile(r"[\s\-_.,/']+")


def norm(v) -> str | None:
    if v is None:
        return None
    if isinstance(v, float) and math.isnan(v):
        return None
    s = str(v).strip().lower()
    if not s:
        return None
    s = s.replace("ß", "ss").replace("str.", "strasse").replace("ä", "ae").replace("ö", "oe").replace("ü", "ue")
    s = _NORM_RE.sub("", s)
    return s or None


@dataclass
class Parameter:
    profil: str = "langsamverkehr"
    toleranz: float = 15.0  # m
    max_winkel: float = 35.0  # Grad
    min_anteil: float = 0.6  # Anteil der Kantenlänge, der passen muss
    min_teil_m: float = 20.0  # oder: so viele Meter passen (Teilkante an Enden)
    zuordnungen: list = field(default_factory=list)  # [{"fach": "STRNAME", "tlm": "STRASSENNAME"}]

    @classmethod
    def aus_dict(cls, d: dict) -> "Parameter":
        p = cls()
        for k, v in (d or {}).items():
            if hasattr(p, k):
                setattr(p, k, v)
        p.toleranz = float(p.toleranz)
        p.max_winkel = float(p.max_winkel)
        p.min_anteil = float(p.min_anteil)
        p.min_teil_m = float(p.min_teil_m)
        return p


# ---------------------------------------------------------------------------
def _richtung(geoms, pos, laenge):
    a = shapely.line_interpolate_point(geoms, np.clip(pos - DIR_D, 0, laenge))
    b = shapely.line_interpolate_point(geoms, np.clip(pos + DIR_D, 0, laenge))
    ca = shapely.get_coordinates(a)
    cb = shapely.get_coordinates(b)
    return np.arctan2(cb[:, 1] - ca[:, 1], cb[:, 0] - ca[:, 0])


def _winkel_ungerichtet(a, b):
    d = np.abs((a - b + np.pi) % (2 * np.pi) - np.pi)
    return np.minimum(d, np.pi - d)


def kanten_bewerten(bn, teil_geoms, teil_idx, kant_idx, tol, max_winkel, winkel_pruefen=True):
    """Bewertet Paare (Fachnetz-Teil, Basisnetz-Kante) vektorisiert.

    Rückgabe: dict von Arrays je Paar.
    """
    npaar = len(teil_idx)
    if npaar == 0:
        return None
    EL = bn.length[kant_idx]
    nk = np.clip(np.ceil(EL / STEP).astype(int) + 1, 3, 2000)
    starts = np.concatenate([[0], np.cumsum(nk)[:-1]])
    tot = int(nk.sum())
    rep = np.repeat(np.arange(npaar), nk)
    off = np.arange(tot) - np.repeat(starts, nk)
    frac = off / (nk[rep] - 1)
    eg = bn.geoms[kant_idx][rep]
    fg = teil_geoms[teil_idx][rep]
    pos_e = frac * EL[rep]
    pts = shapely.line_interpolate_point(eg, pos_e)
    d = shapely.distance(pts, fg)
    s = shapely.line_locate_point(fg, pts)
    inside = d <= tol
    if winkel_pruefen:
        FL = shapely.length(fg)
        w = _winkel_ungerichtet(_richtung(eg, pos_e, EL[rep]), _richtung(fg, s, FL))
        inside &= w <= math.radians(max_winkel)
    n_in = np.add.reduceat(inside.astype(float), starts)
    anteil = n_in / nk
    d_in = np.where(inside, d, 0.0)
    md = np.add.reduceat(d_in, starts) / np.maximum(n_in, 1)
    big = 1e18
    f0 = np.minimum.reduceat(np.where(inside, frac, big), starts)
    f1 = np.maximum.reduceat(np.where(inside, frac, -big), starts)
    s0 = np.minimum.reduceat(np.where(inside, s, big), starts)
    s1 = np.maximum.reduceat(np.where(inside, s, -big), starts)
    leer = n_in == 0
    f0[leer] = 0; f1[leer] = 0; s0[leer] = 0; s1[leer] = 0
    return dict(anteil=anteil, md=md, f0=f0, f1=f1, s0=s0, s1=s1, n_in=n_in, EL=EL)


def _union_laenge(iv):
    if not iv:
        return 0.0
    iv = sorted(iv)
    tot = 0.0
    ca, cb = iv[0]
    for a, b in iv[1:]:
        if a > cb:
            tot += cb - ca
            ca, cb = a, b
        else:
            cb = max(cb, b)
    return tot + cb - ca


def _ueberlappung(a, b, akzeptiert):
    return sum(max(0.0, min(b, y) - max(a, x)) for x, y in akzeptiert)


class Matcher:
    def __init__(self, bn, param: Parameter):
        self.bn = bn
        self.p = param
        oa = bn.props["OBJEKTART"]
        bt = bn.props["basetype"]
        vb = bn.props["VERKEHRSBEDEUTUNG"]
        bf = bn.props["BEFAHRBARKEIT"]
        self.gewicht = np.array([profil_gewicht(param.profil, oa[i], bt[i], vb[i], bf[i]) for i in range(len(oa))])

    # --------------------------------------------------------------
    def _attr_faktor(self, fach_attr, e):
        """Faktor aus Attributvergleich und Liste der Konflikte."""
        fak = 1.0
        konflikte = []
        for z in self.p.zuordnungen:
            fv = norm(fach_attr.get(z["fach"]))
            tv = norm(self.bn.props.get(z["tlm"], [None])[e] if z["tlm"] in self.bn.props else None)
            if fv is None or tv is None:
                continue
            if fv == tv or (len(fv) > 4 and (fv in tv or tv in fv)):
                fak *= 1.15
            else:
                fak *= 0.85
                konflikte.append(z["tlm"])
        return fak, konflikte

    # --------------------------------------------------------------
    def match_alle(self, fach_geoms_lv95, fach_attrs, fortschritt=None):
        """fach_geoms_lv95: Liste shapely-Geometrien (LV95) je Objekt."""
        # In Linienteile zerlegen
        teile, teil_obj = [], []
        for oi, g in enumerate(fach_geoms_lv95):
            if g is None or g.is_empty:
                continue
            g = shapely.force_2d(g)
            if g.geom_type == "MultiLineString":
                m = shapely.line_merge(g)
                parts = list(m.geoms) if m.geom_type == "MultiLineString" else [m]
            elif g.geom_type == "LineString":
                parts = [g]
            else:
                parts = []
            for pg in parts:
                if pg.length > 0:
                    teile.append(pg); teil_obj.append(oi)
        teile = np.array(teile, dtype=object)
        teil_obj = np.array(teil_obj, dtype=int)
        # Offset jedes Teils entlang des Objekts (für Abdeckungsrechnung)
        self._teil_off = np.zeros(len(teile))
        for k in range(1, len(teile)):
            if teil_obj[k] == teil_obj[k - 1]:
                self._teil_off[k] = self._teil_off[k - 1] + teile[k - 1].length
        ergebnisse = {oi: [] for oi in range(len(fach_geoms_lv95))}  # oi -> list of (teil, kandidaten)
        tol = self.p.toleranz
        # Chunking nach Länge
        reihenfolge = np.arange(len(teile))
        chunk, acc, chunks = [], 0.0, []
        for t in reihenfolge:
            chunk.append(t); acc += teile[t].length
            if acc > 40000 or len(chunk) >= 300:
                chunks.append(chunk); chunk, acc = [], 0.0
        if chunk:
            chunks.append(chunk)
        for ci, ch in enumerate(chunks):
            ch = np.array(ch)
            q = self.bn.tree.query(teile[ch], predicate="dwithin", distance=tol)
            ti = ch[q[0]]; ei = q[1]
            keep = self.gewicht[ei] > 0
            ti, ei = ti[keep], ei[keep]
            r = kanten_bewerten(self.bn, teile, ti, ei, tol, self.p.max_winkel)
            if r is not None:
                for k in range(len(ti)):
                    ergebnisse[teil_obj[ti[k]]].append((int(ti[k]), int(ei[k]), {x: float(r[x][k]) for x in r}))
            if fortschritt:
                fortschritt(0.9 * (ci + 1) / len(chunks))
        resultate = {}
        for oi in range(len(fach_geoms_lv95)):
            resultate[oi] = self._auswahl(oi, fach_geoms_lv95[oi], fach_attrs[oi], teile, ergebnisse[oi])
        if fortschritt:
            fortschritt(1.0)
        return resultate

    # --------------------------------------------------------------
    def _auswahl(self, oi, geom, attr, teile, kands):
        p = self.p
        tol = p.toleranz
        pro_teil = {}
        for ti, e, r in kands:
            pro_teil.setdefault(ti, []).append((e, r))
        gewaehlt = []  # dicts
        mehrdeutig = 0
        alle_kand = {}
        for ti, liste in pro_teil.items():
            bewertet = []
            for e, r in liste:
                passlen = r["anteil"] * r["EL"]
                alle_kand[e] = r
                if r["n_in"] == 0:
                    continue
                if not (r["anteil"] >= p.min_anteil or passlen >= p.min_teil_m):
                    continue
                fak, konfl = self._attr_faktor(attr, e)
                q = self.gewicht[e] * fak * (0.5 * (1 - r["md"] / tol) + 0.5 * min(1.0, r["anteil"] / 0.9))
                if q < 0.25:
                    continue
                bewertet.append((q, e, r, konfl))
            bewertet.sort(key=lambda x: -x[0])
            akz_iv, akz_q = [], []
            for q, e, r, konfl in bewertet:
                off = self._teil_off[ti]
                a, b = r["s0"] + off, r["s1"] + off
                lang = b - a
                ov = _ueberlappung(a, b, akz_iv)
                if lang > 5 and ov > 0.5 * lang:
                    # Paralleler Kandidat: mehrdeutig, wenn fast gleich gut
                    best = max((qq for (x, y), qq in zip(akz_iv, akz_q) if min(b, y) > max(a, x)), default=0)
                    if q >= 0.85 * best and r["anteil"] >= 0.8:
                        mehrdeutig += 1
                    continue
                akz_iv.append((a, b)); akz_q.append(q)
                gewaehlt.append(dict(e=e, teil=ti, q=round(q, 3), f0=round(r["f0"], 4), f1=round(r["f1"], 4),
                                     s0=a, s1=b, md=r["md"], konfl=konfl))
        # kurze Verbindungskanten ergänzen (Kreuzungen)
        gewaehlt = self._verbinder_ergaenzen(gewaehlt, alle_kand, geom)
        return self.bewerte(geom, teile_geom_len(geom), gewaehlt, mehrdeutig, auto=True)

    def _verbinder_ergaenzen(self, gewaehlt, alle_kand, geom):
        """Lücken im gewählten Kantenzug über kurze Netzpfade schliessen.

        Füllkanten: Kandidaten (<= 80 m), die vollständig innerhalb der Toleranz
        zur Fachnetz-Linie liegen (Richtung egal, z.B. Kreuzungs-/Kreiselstücke).
        """
        if len(gewaehlt) < 2:
            return gewaehlt
        import heapq
        bn = self.bn
        tol = self.p.toleranz
        sel = {g["e"] for g in gewaehlt}
        fueller = []
        for e in alle_kand:
            if e in sel or bn.length[e] > 80 or self.gewicht[e] == 0:
                continue
            pts = shapely.line_interpolate_point(bn.geoms[e], np.linspace(0, 1, 5), normalized=True)
            if float(np.max(shapely.distance(pts, geom))) <= tol:
                fueller.append(e)
        if not fueller:
            return gewaehlt
        adj = {}
        for e in list(sel) + fueller:
            a, b = int(bn.fn[e]), int(bn.tn[e])
            w = 0.0 if e in sel else float(bn.length[e])
            adj.setdefault(a, []).append((b, w, e))
            adj.setdefault(b, []).append((a, w, e))
        neu = set()
        for _ in range(20):
            # Komponente des ersten gewählten Knotens
            start = int(bn.fn[next(iter(sel))])
            dist = {start: 0.0}; pred = {}
            pq = [(0.0, start)]
            while pq:
                d, u = heapq.heappop(pq)
                if d > dist.get(u, 1e18):
                    continue
                for v, w, e in adj.get(u, []):
                    if e not in sel and e not in neu:
                        continue
                    if d + w < dist.get(v, 1e18):
                        dist[v] = d + w; pred[v] = (u, e); heapq.heappush(pq, (d + w, v))
            erreicht = set(dist)
            offen = [e for e in sel if int(bn.fn[e]) not in erreicht]
            if not offen:
                break
            # kürzester Pfad (mit Füllkanten) von Komponente zu irgendeinem offenen Knoten
            ziel_knoten = {int(bn.fn[e]) for e in offen} | {int(bn.tn[e]) for e in offen}
            dist2 = {u: 0.0 for u in erreicht}; pred2 = {}
            pq = [(0.0, u) for u in erreicht]
            gefunden = None
            while pq:
                d, u = heapq.heappop(pq)
                if d > dist2.get(u, 1e18):
                    continue
                if u in ziel_knoten:
                    gefunden = u; break
                for v, w, e in adj.get(u, []):
                    if d + w < dist2.get(v, 1e18) and d + w <= 150:
                        dist2[v] = d + w; pred2[v] = (u, e); heapq.heappush(pq, (d + w, v))
            if gefunden is None:
                break
            u = gefunden
            while u in pred2:
                u0, e = pred2[u]
                if e not in sel:
                    neu.add(e)
                u = u0
            sel |= neu
        for e in neu:
            r = alle_kand[e]
            gewaehlt.append(dict(e=e, teil=-1, q=0.5, f0=0.0, f1=1.0, s0=0, s1=0, md=r["md"], konfl=[],
                                 verbinder=True))
        return gewaehlt

    # --------------------------------------------------------------
    def bewerte(self, geom, L, gewaehlt, mehrdeutig=0, auto=True):
        bn = self.bn
        iv = [(g["s0"], g["s1"]) for g in gewaehlt if g.get("teil", 0) >= 0]
        # Intervalle sind je Teil; bei Multi-Teilen approximativ addiert
        abdeckung = min(1.0, _union_laenge([(a - STEP / 2, b + STEP / 2) for a, b in iv]) / L) if L > 0 else 0
        gl = sum(bn.length[g["e"]] * max(0.01, g["f1"] - g["f0"]) for g in gewaehlt)
        md = (sum(g["md"] * bn.length[g["e"]] * max(0.01, g["f1"] - g["f0"]) for g in gewaehlt) / gl) if gl else None
        # Zusammenhang
        parent = {}

        def find(x):
            while parent.setdefault(x, x) != x:
                parent[x] = parent[parent[x]]
                x = parent[x]
            return x
        for g in gewaehlt:
            a, b = find(bn.fn[g["e"]]), find(bn.tn[g["e"]])
            parent[a] = b
        komponenten = len({find(bn.fn[g["e"]]) for g in gewaehlt})
        konflikte = sorted({k for g in gewaehlt for k in g.get("konfl", [])})
        gruende = []
        if not gewaehlt or abdeckung < 0.3:
            status = "kein_match"
            gruende.append("keine passenden Basisnetz-Kanten" if not gewaehlt else f"Abdeckung nur {abdeckung:.0%}")
        else:
            if abdeckung < 0.9:
                gruende.append(f"Abdeckung {abdeckung:.0%}")
            if mehrdeutig:
                gruende.append(f"{mehrdeutig} parallele Kandidaten")
            if komponenten > 1:
                gruende.append(f"{komponenten - 1} Lücke(n) im Kantenzug")
            if konflikte:
                gruende.append("Attribut weicht ab: " + ", ".join(konflikte))
            if md is not None and md > 0.6 * self.p.toleranz:
                gruende.append(f"mittlerer Abstand {md:.1f} m")
            status = "unsicher" if gruende else "ok"
        konf = 0.0
        if gewaehlt:
            qm = float(np.mean([g["q"] for g in gewaehlt]))
            konf = qm * abdeckung * (0.8 if mehrdeutig else 1) * (0.85 if komponenten > 1 else 1)
        return dict(
            status=status,
            gruende=gruende,
            abdeckung=round(abdeckung, 3),
            mittl_abstand=None if md is None else round(md, 2),
            mehrdeutig=mehrdeutig,
            luecken=max(0, komponenten - 1),
            konfidenz=round(konf, 3),
            kanten=[dict(e=int(g["e"]), f0=float(g["f0"]), f1=float(g["f1"]), q=float(g["q"]),
                         md=round(float(g["md"]), 2), s0=float(g["s0"]), s1=float(g["s1"]), teil=int(g.get("teil", 0)))
                    for g in gewaehlt],
        )

    # --------------------------------------------------------------
    def manuell_bewerten(self, geom, kanten):
        """Neu bewerten für eine manuell gesetzte Kantenliste.

        kanten: Liste von {"e": idx, "f0": 0..1, "f1": 0..1} (f0/f1 optional = ganze Kante).
        """
        teile = _teile(geom)
        kanten = [k if isinstance(k, dict) else {"e": int(k)} for k in kanten]
        if not teile or not kanten:
            return self.bewerte(geom, teile_geom_len(geom), [], 0, auto=False)
        teile_arr = np.array(teile, dtype=object)
        ei = np.array([int(k["e"]) for k in kanten], dtype=int)
        if len(teile) == 1:
            ti = np.zeros(len(ei), dtype=int)
        else:
            ti = np.array([int(np.argmin([t.distance(self.bn.geoms[e]) for t in teile])) for e in ei])
        r = kanten_bewerten(self.bn, teile_arr, ti, ei, self.p.toleranz * 2, self.p.max_winkel, winkel_pruefen=False)
        offs = np.concatenate([[0], np.cumsum([t.length for t in teile])[:-1]])
        gewaehlt = []
        for k, e in enumerate(ei):
            off = float(offs[ti[k]])
            if r["n_in"][k]:
                md = float(r["md"][k])
            else:
                md = float(self.bn.geoms[e].distance(teile[ti[k]]))
            gewaehlt.append(dict(e=int(e), teil=int(ti[k]), q=1.0,
                                 f0=float(kanten[k].get("f0", 0.0)), f1=float(kanten[k].get("f1", 1.0)),
                                 s0=float(r["s0"][k]) + off, s1=float(r["s1"][k]) + off, md=md,
                                 konfl=[]))
        return self.bewerte(geom, teile_geom_len(geom), gewaehlt, 0, auto=False)


def _teile(g):
    if g is None or g.is_empty:
        return []
    g = shapely.force_2d(g)
    if g.geom_type == "MultiLineString":
        m = shapely.line_merge(g)
        return list(m.geoms) if m.geom_type == "MultiLineString" else [m]
    return [g] if g.geom_type == "LineString" else []


def teile_geom_len(g):
    return sum(t.length for t in _teile(g))

/* VNCH Matching-Korrektur – Frontend (MapLibre GL, ohne Build-Schritt) */
"use strict";

const FARBEN = { ok: "#2b8a3e", unsicher: "#f08c00", kein_match: "#e03131", manuell: "#1c7ed6", offen: "#868e96" };
const STATUS_TEXT = { ok: "ok", unsicher: "unsicher", kein_match: "kein Match", manuell: "manuell", offen: "offen" };
const BN_MINZOOM = 13;

const $ = (id) => document.getElementById(id);
const S = {
  status: null, projekt: null, liste: [], filterStatus: new Set(["ok", "unsicher", "kein_match", "manuell", "offen"]),
  sel: null, objekt: null, edit: false, arbeit: new Map(), letzteKante: null,
  bnFeatures: new Map(), bnAbort: null, poll: null,
};

// ------------------------------------------------------------------ Helfer
async function api(url, opt = {}) {
  const r = await fetch(url, opt);
  if (!r.ok) {
    let t = await r.text();
    try { t = JSON.parse(t).detail || t; } catch (e) {}
    throw new Error(t);
  }
  const ct = r.headers.get("content-type") || "";
  return ct.includes("json") ? r.json() : r;
}
function toast(t, ms = 2500) {
  const el = $("toast"); el.textContent = t; el.classList.remove("hidden");
  clearTimeout(toast._t); toast._t = setTimeout(() => el.classList.add("hidden"), ms);
}
function esc(s) { return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }
const leerFC = () => ({ type: "FeatureCollection", features: [] });

// ------------------------------------------------------------------ Karte
const map = new maplibregl.Map({
  container: "karte",
  center: [8.65, 47.42], zoom: 10, maxZoom: 20,
  style: {
    version: 8,
    sources: {
      grau: { type: "raster", tileSize: 256, maxzoom: 19,
        tiles: ["https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.pixelkarte-grau/default/current/3857/{z}/{x}/{y}.jpeg"],
        attribution: "© swisstopo" },
      luftbild: { type: "raster", tileSize: 256, maxzoom: 20,
        tiles: ["https://wmts.geo.admin.ch/1.0.0/ch.swisstopo.swissimage/default/current/3857/{z}/{x}/{y}.jpeg"],
        attribution: "© swisstopo" },
    },
    layers: [
      { id: "grau", type: "raster", source: "grau", paint: { "raster-opacity": 0.55 } },
      { id: "luftbild", type: "raster", source: "luftbild", layout: { visibility: "none" } },
    ],
  },
});
map.addControl(new maplibregl.NavigationControl(), "top-right");
map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-left");

map.on("load", () => {
  map.addSource("bn", { type: "geojson", data: leerFC() });
  map.addSource("fach", { type: "geojson", data: leerFC(), promoteId: "fid" });
  map.addSource("kanten", { type: "geojson", data: leerFC() });

  map.addLayer({ id: "fach-sel", type: "line", source: "fach", filter: ["==", ["get", "fid"], -1],
    paint: { "line-color": "#ffd43b", "line-width": 14, "line-opacity": 0.6 }, layout: { "line-cap": "round", "line-join": "round" } });
  map.addLayer({ id: "kanten", type: "line", source: "kanten",
    paint: { "line-color": "#ae3ec9", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 3, 16, 9], "line-opacity": 0.65 },
    layout: { "line-cap": "round", "line-join": "round" } });
  map.addLayer({ id: "bn", type: "line", source: "bn", minzoom: BN_MINZOOM,
    paint: { "line-color": ["case", ["boolean", ["feature-state", "hover"], false], "#000", "#495057"],
      "line-width": ["case", ["boolean", ["feature-state", "hover"], false], 4, 1.4], "line-opacity": 0.9 } });
  map.addLayer({ id: "fach", type: "line", source: "fach",
    paint: {
      "line-color": ["match", ["get", "st"], "ok", FARBEN.ok, "unsicher", FARBEN.unsicher, "kein_match", FARBEN.kein_match,
        "manuell", FARBEN.manuell, FARBEN.offen],
      "line-width": ["interpolate", ["linear"], ["zoom"], 9, 1.5, 15, 3.5],
      "line-opacity": 0.9,
    }, layout: { "line-cap": "round", "line-join": "round" } });
  map.addLayer({ id: "fach-hit", type: "line", source: "fach", paint: { "line-width": 12, "line-opacity": 0 } });
  map.addLayer({ id: "bn-hit", type: "line", source: "bn", minzoom: BN_MINZOOM, paint: { "line-width": 12, "line-opacity": 0 } });
  map.addLayer({ id: "bn-arbeit", type: "line", source: "kanten", filter: ["==", ["get", "neu"], true],
    paint: { "line-color": "#2b8a3e", "line-width": 3, "line-dasharray": [2, 1] } });

  ladeBasisnetz();
  init();
});

map.on("moveend", ladeBasisnetz);

async function ladeBasisnetz() {
  const z = map.getZoom();
  $("zoomHinweis").classList.toggle("hidden", z >= BN_MINZOOM || !S.edit);
  if (z < BN_MINZOOM || !S.status?.bereit || !$("chkBn").checked) return;
  const b = map.getBounds();
  const dx = (b.getEast() - b.getWest()) * 0.15, dy = (b.getNorth() - b.getSouth()) * 0.15;
  const bbox = [b.getWest() - dx, b.getSouth() - dy, b.getEast() + dx, b.getNorth() + dy].map((v) => v.toFixed(6)).join(",");
  if (S.bnAbort) S.bnAbort.abort();
  S.bnAbort = new AbortController();
  try {
    const fc = await api(`/api/basisnetz?bbox=${bbox}`, { signal: S.bnAbort.signal });
    S.bnFeatures.clear();
    for (const f of fc.features) S.bnFeatures.set(f.id, f);
    map.getSource("bn").setData(fc);
  } catch (e) { if (e.name !== "AbortError") console.warn(e); }
}

// Hover auf Basisnetz
let hoverId = null;
map.on("mousemove", "bn-hit", (e) => {
  if (!e.features.length) return;
  if (hoverId !== null) map.setFeatureState({ source: "bn", id: hoverId }, { hover: false });
  hoverId = e.features[0].id;
  map.setFeatureState({ source: "bn", id: hoverId }, { hover: true });
  map.getCanvas().style.cursor = "pointer";
});
map.on("mouseleave", "bn-hit", () => {
  if (hoverId !== null) map.setFeatureState({ source: "bn", id: hoverId }, { hover: false });
  hoverId = null; map.getCanvas().style.cursor = "";
});
map.on("mouseenter", "fach-hit", () => { if (!S.edit) map.getCanvas().style.cursor = "pointer"; });
map.on("mouseleave", "fach-hit", () => { if (!S.edit) map.getCanvas().style.cursor = ""; });

map.on("click", async (e) => {
  if (S.edit) {
    const f = map.queryRenderedFeatures(e.point, { layers: ["bn-hit"] })[0];
    if (f) await kanteUmschalten(f.id, e.originalEvent.shiftKey);
    return;
  }
  const ff = map.queryRenderedFeatures(e.point, { layers: ["fach-hit"] });
  if (ff.length) { waehle(ff[0].properties.fid, false); return; }
  const fb = map.queryRenderedFeatures(e.point, { layers: ["bn-hit"] })[0];
  if (fb) {
    const k = await api(`/api/basisnetz/${fb.id}`);
    new maplibregl.Popup().setLngLat(e.lngLat).setHTML(kantePopup(k)).addTo(map);
  }
});

function kantePopup(k) {
  const z = ["object_id", "OBJECTID", "OBJEKTART", "STRASSENNAME", "BELAGSART", "VERKEHRSBEDEUTUNG", "WANDERWEGE", "KUNSTBAUTE", "laenge_m"];
  return "<b>Basisnetz-Kante (TNE)</b><table class='attr'>" +
    z.map((x) => `<tr><td>${x}</td><td>${esc(k[x])}</td></tr>`).join("") + "</table>";
}

document.querySelectorAll("input[name=bg]").forEach((r) => r.addEventListener("change", () => {
  const lb = document.querySelector("input[name=bg]:checked").value === "luftbild";
  map.setLayoutProperty("luftbild", "visibility", lb ? "visible" : "none");
  map.setLayoutProperty("grau", "visibility", lb ? "none" : "visible");
}));
$("chkBn").addEventListener("change", () => {
  const v = $("chkBn").checked ? "visible" : "none";
  map.setLayoutProperty("bn", "visibility", v); map.setLayoutProperty("bn-hit", "visibility", v);
  ladeBasisnetz();
});
$("chkFach").addEventListener("change", () => {
  map.setLayoutProperty("fach", "visibility", $("chkFach").checked ? "visible" : "none");
});

// ------------------------------------------------------------------ Start
async function init() {
  S.status = await api("/api/status");
  zeigeBnStatus();
  if (!S.status.bereit) {
    const t = setInterval(async () => {
      S.status = await api("/api/status"); zeigeBnStatus();
      if (S.status.bereit) { clearInterval(t); ladeBasisnetz(); }
    }, 1500);
  }
  const sel = $("expFormat");
  for (const [k, v] of Object.entries(S.status.formate)) sel.add(new Option(v, k));
  for (const id of ["upProfil", "nmProfil"]) for (const [k, v] of Object.entries(S.status.profile)) $(id).add(new Option(v, k));
  await ladeProjektliste();
  const letzte = localStorage.getItem("vnch_projekt");
  if (letzte && [...$("projektSelect").options].some((o) => o.value === letzte)) {
    $("projektSelect").value = letzte; oeffneProjekt(letzte);
  }
}
function zeigeBnStatus() { $("bnStatus").textContent = "Basisnetz: " + S.status.basisnetz; }

async function ladeProjektliste() {
  const ps = await api("/api/projekte");
  const sel = $("projektSelect");
  const akt = sel.value;
  sel.innerHTML = '<option value="">– Projekt wählen –</option>';
  for (const p of ps) sel.add(new Option(`${p.name} (${p.anzahl} Obj., ${p.erstellt})`, p.id));
  sel.value = akt;
}
$("projektSelect").addEventListener("change", (e) => oeffneProjekt(e.target.value));

async function oeffneProjekt(pid) {
  editBeenden();
  S.sel = null; S.objekt = null;
  $("objektPanel").classList.add("hidden");
  map.getSource("kanten")?.setData(leerFC());
  if (!pid) {
    S.projekt = null; ["projektPanel", "listePanel"].forEach((x) => $(x).classList.add("hidden"));
    $("leer").classList.remove("hidden"); map.getSource("fach").setData(leerFC()); return;
  }
  localStorage.setItem("vnch_projekt", pid);
  S.projekt = await api(`/api/projekte/${pid}`);
  $("leer").classList.add("hidden");
  $("projektPanel").classList.remove("hidden");
  $("listePanel").classList.remove("hidden");
  $("pName").textContent = S.projekt.name;
  zeigeProjekt();
  if (S.projekt.job?.status === "läuft" || S.projekt.job?.status === "wartet") starteJobPoll();
  else await ladeFachnetz(true);
}

function zeigeProjekt() {
  const j = S.projekt.job || {};
  const laeuft = j.status === "läuft" || j.status === "wartet";
  $("pJob").classList.toggle("hidden", !laeuft && j.status !== "fehler");
  if (laeuft) {
    $("pJobBar").style.width = `${Math.round(100 * (j.fortschritt || 0))}%`;
    $("pJobText").textContent = j.status === "wartet" ? "Warte auf Basisnetz…" : `Auto-Matching läuft… ${Math.round(100 * (j.fortschritt || 0))}%`;
  } else if (j.status === "fehler") {
    $("pJobText").textContent = "Fehler: " + j.fehler;
  }
  const st = S.projekt.statistik;
  $("pStat").innerHTML = ["ok", "unsicher", "kein_match", "manuell"].map((k) =>
    `<span class="chip ${k} ${S.filterStatus.has(k) ? "" : "aus"}" data-st="${k}" title="Klick: auf Karte ein-/ausblenden">${STATUS_TEXT[k]}: ${st[k] || 0}</span>`).join("");
  $("pStat").querySelectorAll(".chip").forEach((c) => c.addEventListener("click", () => {
    const k = c.dataset.st; S.filterStatus.has(k) ? S.filterStatus.delete(k) : S.filterStatus.add(k);
    setzeKartenFilter(); zeigeProjekt();
  }));
}

function setzeKartenFilter() {
  const f = ["in", ["get", "st"], ["literal", [...S.filterStatus]]];
  map.setFilter("fach", f); map.setFilter("fach-hit", f);
}

function starteJobPoll() {
  clearInterval(S.poll);
  S.poll = setInterval(async () => {
    S.projekt = await api(`/api/projekte/${S.projekt.id}`);
    zeigeProjekt();
    const s = S.projekt.job?.status;
    if (s !== "läuft" && s !== "wartet") {
      clearInterval(S.poll);
      await ladeFachnetz(true);
      if (s === "fertig") toast(`Auto-Matching fertig (${S.projekt.job.dauer_s} s)`);
    }
  }, 1000);
}

async function ladeFachnetz(zoomen) {
  const fc = await api(`/api/projekte/${S.projekt.id}/fachnetz`);
  S.fachFC = fc;
  map.getSource("fach").setData(fc);
  setzeKartenFilter();
  if (zoomen && fc.features.length) {
    const b = new maplibregl.LngLatBounds();
    for (const f of fc.features) {
      const cs = f.geometry.type === "LineString" ? f.geometry.coordinates : f.geometry.coordinates.flat();
      for (let i = 0; i < cs.length; i += Math.max(1, Math.floor(cs.length / 4))) b.extend(cs[i]);
    }
    map.fitBounds(b, { padding: 30, duration: 0 });
  }
  await ladeListe();
}

// ------------------------------------------------------------------ Liste
async function ladeListe() {
  S.liste = await api(`/api/projekte/${S.projekt.id}/liste`);
  zeigeListe();
}
function gefilterteListe() {
  const f = $("listeFilter").value;
  const q = $("listeSuche").value.trim().toLowerCase();
  const rang = { kein_match: 0, unsicher: 1, offen: 2, manuell: 3, ok: 4 };
  return S.liste.filter((x) =>
    (f === "alle" || (f === "probleme" ? (x.st === "unsicher" || x.st === "kein_match") : x.st === f)) &&
    (!q || String(x.lb ?? "").toLowerCase().includes(q) || String(x.fid) === q))
    .sort((a, b) => (rang[a.st] - rang[b.st]) || ((a.konf ?? 0) - (b.konf ?? 0)) || (a.fid - b.fid));
}
function zeigeListe() {
  const l = gefilterteListe();
  $("liste").innerHTML = l.slice(0, 1500).map((x) =>
    `<div class="e ${x.fid === S.sel ? "aktiv" : ""}" data-fid="${x.fid}"><span class="pkt" style="background:${FARBEN[x.st]}"></span>
     <span><b>#${x.fid}</b> ${esc(x.lb ?? "")} <span class="gr">${esc(x.gr)}</span></span></div>`).join("") +
    (l.length > 1500 ? `<div class="hinweis">… ${l.length - 1500} weitere (Suche verwenden)</div>` : "") +
    (l.length === 0 ? `<div class="hinweis">Keine Objekte in dieser Auswahl.</div>` : "");
  $("liste").querySelectorAll(".e").forEach((el) => el.addEventListener("click", () => waehle(+el.dataset.fid, true)));
}
$("listeFilter").addEventListener("change", zeigeListe);
$("listeSuche").addEventListener("input", zeigeListe);

function naechstes() {
  const l = S.liste.filter((x) => x.st === "unsicher" || x.st === "kein_match")
    .sort((a, b) => a.fid - b.fid);
  if (!l.length) { toast("Keine offenen Probleme mehr 🎉"); return; }
  const n = l.find((x) => x.fid > (S.sel ?? 0)) || l[0];
  waehle(n.fid, true);
}
$("btnNaechstes").addEventListener("click", naechstes);

// ------------------------------------------------------------------ Objekt
async function waehle(fid, zoomen) {
  if (S.edit && fid !== S.sel) { if (!confirm("Ungespeicherte Änderungen verwerfen?")) return; editBeenden(); }
  S.sel = fid;
  map.setFilter("fach-sel", ["==", ["get", "fid"], fid]);
  S.objekt = await api(`/api/projekte/${S.projekt.id}/objekte/${fid}`);
  zeigeObjekt();
  if (zoomen) {
    const [x0, y0, x1, y1] = S.objekt.bbox;
    map.fitBounds([[x0, y0], [x1, y1]], { padding: 80, maxZoom: 17, duration: 400 });
  }
  document.querySelectorAll("#liste .e").forEach((el) => el.classList.toggle("aktiv", +el.dataset.fid === fid));
}

function zeigeObjekt() {
  const o = S.objekt; const r = o.ergebnis;
  $("objektPanel").classList.remove("hidden");
  const lb = S.projekt.label_feld ? o.attribute[S.projekt.label_feld] : null;
  $("oTitel").textContent = `#${o.fid}${lb ? " – " + lb : ""}`;
  const st = r.anzeige_status;
  $("oBadge").className = "badge " + st; $("oBadge").textContent = STATUS_TEXT[st];
  $("oGruende").innerHTML = (r.gruende || []).map((g) => `<li>${esc(g)}</li>`).join("") +
    (r.manuell && o.auto_status ? `<li style="color:#495057">Auto-Match war: ${STATUS_TEXT[o.auto_status]}</li>` : "") +
    (r.bemerkung ? `<li style="color:#495057">Bemerkung: ${esc(r.bemerkung)}</li>` : "");
  $("oKennzahlen").innerHTML = [
    ["Abdeckung", r.abdeckung != null ? Math.round(100 * r.abdeckung) + " %" : "–"],
    ["mittl. Abstand", r.mittl_abstand != null ? r.mittl_abstand + " m" : "–"],
    ["Lücken", r.luecken ?? "–"], ["parallele Kand.", r.mehrdeutig ?? "–"],
    ["Konfidenz", r.konfidenz != null ? Math.round(100 * r.konfidenz) + " %" : "–"],
  ].map(([a, b]) => `<span>${a}</span><b>${b}</b>`).join("");
  $("oAttr").innerHTML = Object.entries(o.attribute).map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join("");
  $("btnAuto").classList.toggle("hidden", !r.manuell || !o.hat_auto);
  if (!S.edit) {
    map.getSource("kanten").setData(o.kanten_geojson);
    zeigeKantenliste(o.kanten.map((k) => ({ e: k.i, f0: k.f0, f1: k.f1, oa: k.OBJEKTART, n: k.STRASSENNAME, l: k.laenge_m })));
  }
}

function zeigeKantenliste(ks, editierbar = false) {
  $("oKantenAnz").textContent = ks.length;
  $("oKanten").innerHTML = ks.map((k) => {
    const teil = k.f1 - k.f0 < 0.999 ? ` (${Math.round(100 * (k.f1 - k.f0))}%)` : "";
    return `<div class="k" data-e="${k.e}"><span>${k.neu ? '<span class="neu">＋</span> ' : ""}${esc(k.oa ?? "–")}${k.n ? " · " + esc(k.n) : ""}</span>
      <span>${k.l != null ? Math.round(k.l) + " m" : ""}${teil}${editierbar ? ' <span class="x" title="entfernen">✕</span>' : ""}</span></div>`;
  }).join("") || '<div class="hinweis" style="padding:4px 6px">keine</div>';
  $("oKanten").querySelectorAll(".k").forEach((el) => {
    el.addEventListener("click", (ev) => {
      const e = +el.dataset.e;
      if (ev.target.classList.contains("x")) { kanteUmschalten(e, false); return; }
      const f = S.edit ? S.arbeit.get(e)?.f : S.objekt.kanten_geojson.features.find((x) => x.id === e);
      if (f) {
        const cs = f.geometry.coordinates.flat(f.geometry.type === "LineString" ? 0 : 1);
        const b = cs.reduce((bb, c) => bb.extend(c), new maplibregl.LngLatBounds(cs[0], cs[0]));
        map.fitBounds(b, { padding: 120, maxZoom: 18, duration: 300 });
      }
    });
  });
}

// ------------------------------------------------------------------ Bearbeiten
function editStarten() {
  if (!S.objekt) return;
  S.edit = true;
  S.arbeit = new Map();
  for (const f of S.objekt.kanten_geojson.features) {
    const k = S.objekt.kanten.find((x) => x.i === f.id);
    S.arbeit.set(f.id, { e: f.id, f0: k?.f0 ?? 0, f1: k?.f1 ?? 1, f, oa: k?.OBJEKTART, n: k?.STRASSENNAME, l: k?.laenge_m });
  }
  S.letzteKante = null;
  $("editModus").classList.remove("hidden"); $("editLeiste").classList.add("hidden");
  $("oBemerkung").value = S.objekt.ergebnis.bemerkung || "";
  if (map.getZoom() < BN_MINZOOM) map.easeTo({ zoom: BN_MINZOOM + 1 });
  $("zoomHinweis").classList.toggle("hidden", map.getZoom() >= BN_MINZOOM);
  map.setPaintProperty("bn", "line-color", ["case", ["boolean", ["feature-state", "hover"], false], "#000", "#343a40"]);
  map.setPaintProperty("bn", "line-width", ["case", ["boolean", ["feature-state", "hover"], false], 5, 2]);
  arbeitZeigen();
}
function editBeenden() {
  S.edit = false; S.arbeit = new Map();
  $("editModus").classList.add("hidden"); $("editLeiste").classList.remove("hidden");
  $("zoomHinweis").classList.add("hidden");
  if (map.getLayer("bn")) {
    map.setPaintProperty("bn", "line-color", ["case", ["boolean", ["feature-state", "hover"], false], "#000", "#495057"]);
    map.setPaintProperty("bn", "line-width", ["case", ["boolean", ["feature-state", "hover"], false], 4, 1.4]);
  }
}
function arbeitZeigen() {
  const feats = [...S.arbeit.values()].map((k) => ({ ...k.f, properties: { ...k.f.properties, neu: !!k.neu } }));
  map.getSource("kanten").setData({ type: "FeatureCollection", features: feats });
  zeigeKantenliste([...S.arbeit.values()], true);
}
async function kanteUmschalten(e, pfad) {
  if (S.arbeit.has(e) && !pfad) {
    S.arbeit.delete(e);
  } else if (pfad && S.letzteKante != null && S.letzteKante !== e) {
    try {
      const fc = await api(`/api/basisnetz/pfad?von=${S.letzteKante}&nach=${e}`);
      for (const f of fc.features) if (!S.arbeit.has(f.id)) {
        S.arbeit.set(f.id, { e: f.id, f0: 0, f1: 1, f, oa: f.properties.oa, n: f.properties.n, neu: true });
      }
      toast(`${fc.features.length} Kanten auf dem Weg hinzugefügt`);
    } catch (err) { toast(err.message, 4000); return; }
  } else {
    const f = S.bnFeatures.get(e);
    if (!f) return;
    S.arbeit.set(e, { e, f0: 0, f1: 1, f, oa: f.properties.oa, n: f.properties.n, neu: true });
  }
  S.letzteKante = e;
  arbeitZeigen();
}
async function speichern(kanten) {
  const body = { kanten: kanten.map((k) => ({ e: k.e, f0: k.f0, f1: k.f1 })), bemerkung: $("oBemerkung").value || null };
  const r = await api(`/api/projekte/${S.projekt.id}/objekte/${S.sel}`, {
    method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  nachAenderung(r, "Gespeichert");
}
async function nachAenderung(r, meldung) {
  editBeenden();
  S.objekt = r; S.projekt.statistik = r.statistik;
  zeigeObjekt(); zeigeProjekt();
  const li = S.liste.find((x) => x.fid === r.fid);
  if (li) { li.st = r.ergebnis.anzeige_status; li.gr = (r.ergebnis.gruende || []).join("; "); li.konf = r.ergebnis.konfidenz; }
  zeigeListe();
  // Kartenstatus aktualisieren ohne kompletten Reload
  if (S.fachFC) {
    const f = S.fachFC.features.find((x) => x.properties.fid === r.fid);
    if (f) { f.properties.st = r.ergebnis.anzeige_status; map.getSource("fach").setData(S.fachFC); }
  }
  toast(meldung);
  if ($("chkWeiter").checked && meldung === "Gespeichert") naechstes();
}

$("btnEdit").addEventListener("click", editStarten);
$("btnAbbrechen").addEventListener("click", () => { editBeenden(); zeigeObjekt(); });
$("btnSpeichern").addEventListener("click", () => speichern([...S.arbeit.values()]));
$("btnLeeren").addEventListener("click", () => { S.arbeit.clear(); arbeitZeigen(); });
$("btnKeinMatch").addEventListener("click", () => { S.arbeit.clear(); speichern([]); });
$("btnOk").addEventListener("click", () => {
  if (!S.objekt) return;
  $("oBemerkung").value = S.objekt.ergebnis.bemerkung || "";
  speichern(S.objekt.kanten.map((k) => ({ e: k.i, f0: k.f0, f1: k.f1 })));
});
$("btnAuto").addEventListener("click", async () => {
  const r = await api(`/api/projekte/${S.projekt.id}/objekte/${S.sel}/auto`, { method: "POST" });
  nachAenderung(r, "Auto-Match wiederhergestellt");
});

document.addEventListener("keydown", (ev) => {
  if (["INPUT", "SELECT", "TEXTAREA"].includes(ev.target.tagName)) return;
  if (!S.projekt) return;
  const k = ev.key.toLowerCase();
  if (k === "n" && !S.edit) naechstes();
  else if (k === "e" && !S.edit && S.objekt) editStarten();
  else if (k === "b" && !S.edit && S.objekt) $("btnOk").click();
  else if (k === "s" && S.edit) $("btnSpeichern").click();
  else if (k === "escape" && S.edit) { editBeenden(); zeigeObjekt(); }
});

// ------------------------------------------------------------------ Projekt-Menü
$("btnProjektMenu").addEventListener("click", () => $("pMenu").classList.toggle("hidden"));
$("btnProjektLoeschen").addEventListener("click", async () => {
  if (!confirm(`Projekt „${S.projekt.name}“ inkl. aller Korrekturen löschen?`)) return;
  await api(`/api/projekte/${S.projekt.id}`, { method: "DELETE" });
  localStorage.removeItem("vnch_projekt");
  $("projektSelect").value = ""; await ladeProjektliste(); oeffneProjekt("");
});
$("btnNeuMatchen").addEventListener("click", () => {
  const p = S.projekt.param;
  $("nmProfil").value = p.profil; $("nmToleranz").value = p.toleranz; $("nmWinkel").value = p.max_winkel;
  $("dlgNeuMatchen").showModal();
});
$("dlgNeuMatchen").addEventListener("close", async () => {
  if ($("dlgNeuMatchen").returnValue !== "ok") return;
  S.projekt = await api(`/api/projekte/${S.projekt.id}/matching`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ profil: $("nmProfil").value, toleranz: +$("nmToleranz").value, max_winkel: +$("nmWinkel").value }) });
  S.projekt.job = { status: "läuft", fortschritt: 0 };
  zeigeProjekt(); starteJobPoll();
});

// ------------------------------------------------------------------ Export
$("btnExport").addEventListener("click", () => {
  const u = `/api/projekte/${S.projekt.id}/export?format=${$("expFormat").value}&crs=${$("expCrs").value}&referenzen=${$("expRefs").checked}`;
  toast("Export wird erstellt…", 4000);
  window.location.href = u;
});

// ------------------------------------------------------------------ Upload
let UP = null;
$("btnNeu").addEventListener("click", () => {
  $("frmUpload").reset(); $("upSchritt2").classList.add("hidden"); $("upStart").disabled = true; $("upFehler").textContent = "";
  $("upProfil").value = "langsamverkehr";
  $("dlgUpload").showModal();
});
$("upAbbrechen").addEventListener("click", () => $("dlgUpload").close());
$("upDatei").addEventListener("change", async () => {
  const file = $("upDatei").files[0]; if (!file) return;
  $("upFehler").textContent = "Lade hoch und lese Datei…"; $("upStart").disabled = true;
  const fd = new FormData(); fd.append("datei", file);
  try {
    UP = await api("/api/upload", { method: "POST", body: fd });
  } catch (e) { $("upFehler").textContent = e.message; return; }
  $("upFehler").textContent = "";
  const sl = $("upLayer"); sl.innerHTML = "";
  for (const l of UP.layer) sl.add(new Option(`${l.name} (${l.anzahl} Objekte, ${l.geometrie})`, l.name));
  $("upName").value = file.name.replace(/\.(zip|json|geojson|gpkg)$/i, "");
  const n = file.name.toLowerCase();
  $("upProfil").value = /(lv|velo|fuss|wander|logo)/.test(n) ? "langsamverkehr" : /(strass|miv|kantonsstr)/.test(n) ? "strasse" : "langsamverkehr";
  layerGewaehlt();
  $("upSchritt2").classList.remove("hidden"); $("upStart").disabled = false;
});
$("upLayer").addEventListener("change", layerGewaehlt);
function aktLayer() { return UP.layer.find((l) => l.name === $("upLayer").value) || UP.layer[0]; }
function layerGewaehlt() {
  const l = aktLayer();
  const lb = $("upLabel"); lb.innerHTML = "<option value=''>(automatisch)</option>";
  for (const f of l.felder) lb.add(new Option(f, f));
  $("upZuordnungen").innerHTML = "";
  for (const z of l.vorschlag) zuordnungZeile(z.fach, z.tlm);
}
function zuordnungZeile(fach = "", tlm = "STRASSENNAME") {
  const l = aktLayer();
  const d = document.createElement("div"); d.className = "zuordnung";
  const tlmFelder = (UP.tlm_felder.length ? UP.tlm_felder : ["STRASSENNAME", "OBJEKTART", "BELAGSART", "WANDERWEGE", "VERKEHRSBEDEUTUNG"])
    .filter((x) => !["object_id", "from_node_object_id", "to_node_object_id", "OBJECTID"].includes(x));
  d.innerHTML = `<select class="zf"><option value="">Fachnetz-Feld…</option>${l.felder.map((f) => `<option ${f === fach ? "selected" : ""}>${esc(f)}</option>`).join("")}</select>
    <span>↔</span><select class="zt">${tlmFelder.map((f) => `<option ${f === tlm ? "selected" : ""}>${esc(f)}</option>`).join("")}</select>
    <button type="button" class="klein">✕</button>`;
  d.querySelector("button").addEventListener("click", () => d.remove());
  $("upZuordnungen").appendChild(d);
}
$("upZuAdd").addEventListener("click", () => zuordnungZeile());
$("upStart").addEventListener("click", async () => {
  const zu = [...document.querySelectorAll("#upZuordnungen .zuordnung")]
    .map((d) => ({ fach: d.querySelector(".zf").value, tlm: d.querySelector(".zt").value })).filter((z) => z.fach);
  const body = { token: UP.token, layer: $("upLayer").value, name: $("upName").value || "Fachnetz",
    profil: $("upProfil").value, toleranz: +$("upToleranz").value, max_winkel: +$("upWinkel").value,
    zuordnungen: zu, label_feld: $("upLabel").value || null };
  $("upStart").disabled = true; $("upFehler").textContent = "Lese Fachnetz…";
  try {
    const p = await api("/api/projekte", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    $("dlgUpload").close();
    await ladeProjektliste();
    $("projektSelect").value = p.id;
    oeffneProjekt(p.id);
  } catch (e) { $("upFehler").textContent = e.message; $("upStart").disabled = false; }
});

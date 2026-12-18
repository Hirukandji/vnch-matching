/* VNCH Matching-Korrektur – Frontend (MapLibre GL, ohne Build-Schritt) */
"use strict";

const APP_VERSION = "2026-12-18.4";

// Fehler sichtbar machen statt still zu scheitern
function zeigeFehler(text, info = false) {
  const b = document.getElementById("fehlerBanner");
  if (!b) { console.error(text); return; }
  document.getElementById("fehlerText").textContent = text;
  b.classList.toggle("info", info);
  b.classList.remove("hidden");
}
window.addEventListener("error", (e) => zeigeFehler("Fehler in der App: " + (e.message || e)));
window.addEventListener("unhandledrejection", (e) => {
  if (e.reason?.name === "AbortError") return;
  zeigeFehler("Fehler: " + (e.reason?.message || e.reason));
});
document.getElementById("fehlerZu")?.addEventListener("click", () => document.getElementById("fehlerBanner").classList.add("hidden"));

const FARBEN = { ok: "#2b8a3e", unsicher: "#f08c00", kein_match: "#e03131", manuell: "#1c7ed6", offen: "#868e96" };
const STATUS_TEXT = { ok: "ok", unsicher: "unsicher", kein_match: "kein Match", manuell: "manuell", offen: "offen" };
const BN_MINZOOM = 13;
const BN_FARBE = "#22b8cf", BN_HOVER = "#0b7285", KAND_FARBE = "#fab005";
const bnFarbe = (h) => ["case", ["boolean", ["feature-state", "hover"], false], BN_HOVER, h];

const $ = (id) => document.getElementById(id);
const S = {
  status: null, projekt: null, liste: [], filterStatus: new Set(["ok", "unsicher", "kein_match", "manuell", "offen"]),
  sel: null, objekt: null, stelle: 0, edit: false, arbeit: new Map(), letzteKante: null,
  bnFeatures: new Map(), kandFeatures: new Map(), bnAbort: null, poll: null, fachFC: null, probFC: null,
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
      { id: "hintergrund", type: "background", paint: { "background-color": "#ffffff" } },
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
  map.addSource("probleme", { type: "geojson", data: leerFC() });
  map.addSource("kand", { type: "geojson", data: leerFC() });

  map.addLayer({ id: "fach-sel", type: "line", source: "fach", filter: ["==", ["get", "fid"], -1],
    paint: { "line-color": "#495057", "line-width": 14, "line-opacity": 0.22 }, layout: { "line-cap": "round", "line-join": "round" } });
  map.addSource("stelle", { type: "geojson", data: leerFC() });
  map.addLayer({ id: "stelle", type: "line", source: "stelle",
    paint: { "line-color": ["match", ["get", "st"], "kein_match", "#e03131", "#f08c00"],
      "line-width": ["interpolate", ["linear"], ["zoom"], 10, ["case", ["get", "aktiv"], 14, 9], 16, ["case", ["get", "aktiv"], 26, 18]],
      "line-opacity": ["case", ["get", "aktiv"], 0.55, 0.3] },
    layout: { "line-cap": "round", "line-join": "round" } });
  map.addLayer({ id: "bn", type: "line", source: "bn", minzoom: BN_MINZOOM,
    paint: { "line-color": bnFarbe(BN_FARBE),
      "line-width": ["case", ["boolean", ["feature-state", "hover"], false], 4, 1.6], "line-opacity": 0.9 } });
  map.addLayer({ id: "kand", type: "line", source: "kand",
    paint: { "line-color": KAND_FARBE, "line-width": ["interpolate", ["linear"], ["zoom"], 10, 3, 16, 6], "line-dasharray": [1.5, 1] } });
  // referenzierte Basisnetz-Kanten des gewählten Objekts: kräftig violett, über dem Basisnetz
  map.addLayer({ id: "kanten", type: "line", source: "kanten",
    paint: { "line-color": ["case", ["boolean", ["get", "u"], false], "#fd7e14", "#be4bdb"],
      "line-width": ["interpolate", ["linear"], ["zoom"], 10, 4, 16, 10], "line-opacity": 0.9 },
    layout: { "line-cap": "round", "line-join": "round" } });
  map.addLayer({ id: "fach", type: "line", source: "fach",
    paint: {
      "line-color": ["match", ["get", "st"], "ok", FARBEN.ok, "unsicher", FARBEN.unsicher, "kein_match", FARBEN.kein_match,
        "manuell", FARBEN.manuell, FARBEN.offen],
      // unsichere/rote Objekte nur dünn; die Problemstellen werden separat kräftig gezeichnet
      "line-width": ["interpolate", ["linear"], ["zoom"],
        9, ["case", ["in", ["get", "st"], ["literal", ["unsicher", "kein_match"]]], 1, 1.5],
        15, ["case", ["in", ["get", "st"], ["literal", ["unsicher", "kein_match"]]], 2, 3.5]],
      "line-opacity": ["case", ["in", ["get", "st"], ["literal", ["unsicher", "kein_match"]]], 0.45, 0.9],
    }, layout: { "line-cap": "round", "line-join": "round" } });
  // ausgewähltes Fachnetz-Objekt: fluoreszierend grüner Rand um den Schatten (Verlauf klar sichtbar)
  map.addLayer({ id: "fach-sel-rand", type: "line", source: "fach", filter: ["==", ["get", "fid"], -1],
    paint: { "line-color": "#39ff14", "line-width": 2.5, "line-gap-width": 14, "line-opacity": 0.95 },
    layout: { "line-cap": "round", "line-join": "round" } });
  // Problemstellen: unsichere Basisnetz-Kanten (kräftig, dunkler Rand) und Lücken-Abschnitte (gestrichelt)
  const stFarbe = ["match", ["get", "st"], "kein_match", FARBEN.kein_match, FARBEN.unsicher];
  map.addLayer({ id: "p-kante-rand", type: "line", source: "probleme", filter: ["==", ["get", "art"], "kante"],
    paint: { "line-color": "#212529", "line-width": ["interpolate", ["linear"], ["zoom"], 9, 4, 16, 11] },
    layout: { "line-cap": "round", "line-join": "round" } });
  map.addLayer({ id: "p-kante", type: "line", source: "probleme", filter: ["==", ["get", "art"], "kante"],
    paint: { "line-color": stFarbe, "line-width": ["interpolate", ["linear"], ["zoom"], 9, 2.5, 16, 7] },
    layout: { "line-cap": "round", "line-join": "round" } });
  map.addLayer({ id: "p-stelle", type: "line", source: "probleme", filter: ["==", ["get", "art"], "stelle"],
    paint: { "line-color": stFarbe, "line-width": ["interpolate", ["linear"], ["zoom"], 9, 3, 16, 7], "line-dasharray": [1, 1] } });
  map.addLayer({ id: "fach-hit", type: "line", source: "fach", paint: { "line-width": 12, "line-opacity": 0 } });
  map.addLayer({ id: "bn-hit", type: "line", source: "bn", minzoom: BN_MINZOOM, paint: { "line-width": 12, "line-opacity": 0 } });
  map.addLayer({ id: "kand-hit", type: "line", source: "kand", paint: { "line-width": 12, "line-opacity": 0 } });
  map.addLayer({ id: "bn-arbeit", type: "line", source: "kanten", filter: ["==", ["get", "neu"], true],
    paint: { "line-color": "#2b8a3e", "line-width": 3, "line-dasharray": [2, 1] } });
  // markierte Kante (Klick in Liste oder Karte)
  map.addSource("hl", { type: "geojson", data: leerFC() });
  map.addLayer({ id: "hl-rand", type: "line", source: "hl",
    paint: { "line-color": "#212529", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 8, 16, 15] },
    layout: { "line-cap": "round", "line-join": "round" } });
  map.addLayer({ id: "hl", type: "line", source: "hl",
    paint: { "line-color": "#ffd43b", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 5, 16, 10] },
    layout: { "line-cap": "round", "line-join": "round" } });
  // Korrekturmeldungen (gespeichert) und Meldung in Arbeit
  map.addSource("meld", { type: "geojson", data: leerFC() });
  map.addSource("meldA", { type: "geojson", data: leerFC() });
  map.addLayer({ id: "meld-flaeche", type: "fill", source: "meld", filter: ["==", ["get", "art"], "perimeter"],
    paint: { "fill-color": "#d6336c", "fill-opacity": 0.07 } });
  map.addLayer({ id: "meld-peri", type: "line", source: "meld", filter: ["==", ["get", "art"], "perimeter"],
    paint: { "line-color": "#d6336c", "line-width": 2, "line-dasharray": [3, 2] } });
  map.addLayer({ id: "meld-linie", type: "line", source: "meld", filter: ["==", ["get", "art"], "linie"],
    paint: { "line-color": "#d6336c", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 3, 16, 6], "line-opacity": 0.85 },
    layout: { "line-cap": "round", "line-join": "round" } });
  map.addLayer({ id: "meld-hit", type: "line", source: "meld", paint: { "line-width": 12, "line-opacity": 0 } });
  map.addLayer({ id: "meldA-flaeche", type: "fill", source: "meldA", filter: ["==", ["get", "art"], "perimeter"],
    paint: { "fill-color": "#d6336c", "fill-opacity": 0.12 } });
  map.addLayer({ id: "meldA-fach", type: "line", source: "meldA", filter: ["==", ["get", "art"], "fach"],
    paint: { "line-color": "#f783ac", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 6, 16, 12], "line-opacity": 0.7 },
    layout: { "line-cap": "round", "line-join": "round" } });
  map.addLayer({ id: "meldA-linie", type: "line", source: "meldA",
    filter: ["in", ["get", "art"], ["literal", ["perimeter", "peri-offen", "linie", "gummi"]]],
    paint: { "line-color": "#d6336c", "line-width": ["match", ["get", "art"], "linie", 4, 2.5],
      "line-dasharray": ["match", ["get", "art"], "linie", ["literal", [1, 0]], ["literal", [2, 1.5]]] },
    layout: { "line-cap": "round", "line-join": "round" } });
  map.addLayer({ id: "meldA-punkt", type: "circle", source: "meldA", filter: ["==", ["get", "art"], "punkt"],
    paint: { "circle-color": "#fff", "circle-radius": 4.5, "circle-stroke-color": "#d6336c", "circle-stroke-width": 2 } });
  // Problempunkte: auf jeder Zoomstufe sichtbar, anklickbar
  map.addLayer({ id: "p-punkt", type: "circle", source: "probleme", filter: ["==", ["get", "art"], "punkt"],
    paint: { "circle-color": ["match", ["get", "st"], "kein_match", FARBEN.kein_match, FARBEN.unsicher],
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 9, 4, 16, 8],
      "circle-stroke-color": "#fff", "circle-stroke-width": 1.5 } });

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
map.on("mouseenter", "p-punkt", () => { map.getCanvas().style.cursor = "pointer"; });
map.on("mouseleave", "p-punkt", () => { map.getCanvas().style.cursor = ""; });
const tip = new maplibregl.Popup({ closeButton: false, closeOnClick: false });
map.on("mousemove", "p-punkt", (e) => {
  const p = e.features[0].properties;
  tip.setLngLat(e.lngLat).setHTML(`<b>#${p.fid}</b> ${esc(p.text)}`).addTo(map);
});
map.on("mouseleave", "p-punkt", () => tip.remove());
map.on("mouseenter", "kand-hit", () => { map.getCanvas().style.cursor = "pointer"; });
map.on("mouseleave", "kand-hit", () => { map.getCanvas().style.cursor = ""; });
map.on("mouseenter", "fach-hit", () => { if (!S.edit) map.getCanvas().style.cursor = "pointer"; });
map.on("mouseleave", "fach-hit", () => { if (!S.edit) map.getCanvas().style.cursor = ""; });

map.on("click", async (e) => {
  if (S.meld) { meldKlick(e); return; }
  if (S.edit) {
    const f = map.queryRenderedFeatures(e.point, { layers: ["bn-hit", "kand-hit"] })[0];
    if (f) await kanteUmschalten(f.properties.i ?? f.id, e.originalEvent.shiftKey);
    return;
  }
  const pp = map.queryRenderedFeatures(e.point, { layers: ["p-punkt", "p-kante"] })[0];
  if (pp) { await waehle(pp.properties.fid, false); zeigeStelle(pp.properties.pi, true); return; }
  const ff = map.queryRenderedFeatures(e.point, { layers: ["fach-hit"] });
  if (ff.length) { waehle(ff[0].properties.fid, false); return; }
  const fm = map.queryRenderedFeatures(e.point, { layers: ["meld-hit", "meld-flaeche"] })[0];
  const fb = map.queryRenderedFeatures(e.point, { layers: ["kand-hit", "bn-hit"] })[0];
  // Klick neben die Achsen: Auswahl aufheben
  if (!fb && S.sel != null) abwaehlen();
  if (fm && !fb) { meldungPopup(fm.properties.mid, e.lngLat); return; }
  if (fb) {
    const ei = fb.properties.i ?? fb.id;
    if (S.objekt && S.objekt.kanten.some((k) => k.i === ei)) markiereKante(ei, false);
    const k = await api(`/api/basisnetz/${ei}`);
    new maplibregl.Popup().setLngLat(e.lngLat).setHTML(kantePopup(k)).addTo(map);
  }
});

function kantePopup(k) {
  const z = ["object_id", "OBJECTID", "OBJEKTART", "STRASSENNAME", "BELAGSART", "VERKEHRSBEDEUTUNG", "WANDERWEGE", "KUNSTBAUTE", "laenge_m"];
  return "<b>Basisnetz-Kante (TNE)</b><table class='attr'>" +
    z.map((x) => `<tr><td>${x}</td><td>${esc(k[x])}</td></tr>`).join("") + "</table>";
}

document.querySelectorAll("input[name=bg]").forEach((r) => r.addEventListener("change", () => {
  const v = document.querySelector("input[name=bg]:checked").value;
  map.setLayoutProperty("luftbild", "visibility", v === "luftbild" ? "visible" : "none");
  map.setLayoutProperty("grau", "visibility", v === "grau" ? "visible" : "none");
  localStorage.setItem("vnch_bg", v);
}));
$("chkBn").addEventListener("change", () => {
  const v = $("chkBn").checked ? "visible" : "none";
  map.setLayoutProperty("bn", "visibility", v); map.setLayoutProperty("bn-hit", "visibility", v);
  ladeBasisnetz();
});
$("chkFach").addEventListener("change", () => {
  const v = $("chkFach").checked ? "visible" : "none";
  for (const id of ["fach", "p-kante-rand", "p-kante", "p-stelle", "p-punkt"]) map.setLayoutProperty(id, "visibility", v);
});

$("chkMeld").addEventListener("change", () => {
  const v = $("chkMeld").checked ? "visible" : "none";
  for (const id of ["meld-flaeche", "meld-peri", "meld-linie", "meld-hit"]) map.setLayoutProperty(id, "visibility", v);
});

// ------------------------------------------------------------------ Start
async function init() {
  try {
    const st = await api("/api/status");
    if (!st.version || st.version < APP_VERSION) {
      S.alterServer = true;
      zeigeFehler(`Es läuft noch ein ALTER App-Server (Version ${st.version || "unbekannt"}, benötigt ${APP_VERSION}). ` +
        "Bitte alle schwarzen Fenster der App schliessen (bzw. im Task-Manager alle 'python.exe' beenden), " +
        "dann start_windows.bat neu starten.");
    } else if (st.version !== APP_VERSION) {
      zeigeFehler(`Der Browser verwendet eine alte Version der App (${APP_VERSION}, Server ${st.version}). Bitte Ctrl+F5 drücken.`, true);
    }
  } catch (e) { /* Status wird unten nochmals geladen */ }
  const bg = localStorage.getItem("vnch_bg");
  if (bg) { const r = document.querySelector(`input[name=bg][value=${bg}]`); if (r) { r.checked = true; r.dispatchEvent(new Event("change")); } }
  S.status = await api("/api/status");
  zeigeBnStatus();
  if (!S.status.bereit) {
    const t = setInterval(async () => {
      S.status = await api("/api/status"); zeigeBnStatus();
      if (S.status.bereit) { clearInterval(t); ladeBasisnetz(); }
    }, 1500);
  }
  const sel = $("expFormat");
  for (const [k, v] of Object.entries(S.status.formate)) { sel.add(new Option(v, k)); $("meldFormat").add(new Option(v, k)); }
  for (const [k, v] of Object.entries(S.status.meldung_typen || {})) $("meldTyp").add(new Option(v, k));
  ladeMeldungen();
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
  map.getSource("kand")?.setData(leerFC());
  map.getSource("hl")?.setData(leerFC());
  map.getSource("stelle")?.setData(leerFC());
  if (!pid) {
    map.getSource("probleme").setData(leerFC());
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
  for (const [id, art] of [["p-kante-rand", "kante"], ["p-kante", "kante"], ["p-stelle", "stelle"], ["p-punkt", "punkt"]])
    map.setFilter(id, ["all", ["==", ["get", "art"], art], f]);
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
  // 1) Objektliste zuerst: Navigation („Nächstes Problem“) darf nie von den Kartenlayern abhängen
  await ladeListe();
  // 2) Fachnetz-Geometrien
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
  // 3) Problemstellen (Einfärbung); ein Fehler hier blockiert nichts anderes
  await ladeProbleme();
}

async function ladeProbleme() {
  try {
    S.probFC = await api(`/api/projekte/${S.projekt.id}/probleme`);
    map.getSource("probleme").setData(S.probFC);
  } catch (e) {
    if (S.alterServer) return; // Hinweis auf alten Server wird bereits angezeigt
    const alt = /not found/i.test(e.message);
    zeigeFehler("Problemstellen konnten nicht geladen werden: " + e.message +
      (alt ? " – vermutlich läuft noch ein alter App-Server. Bitte alle App-Fenster bzw. 'python.exe' beenden und neu starten." : ""));
  }
}

// ------------------------------------------------------------------ Liste
async function ladeListe() {
  S.liste = await api(`/api/projekte/${S.projekt.id}/liste`);
  navInfo();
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

const istProblem = (x) => x.st === "unsicher" || x.st === "kein_match";

// N: nächstes unsicheres / rotes Objekt (nach Objekt-ID, wie in der ersten Version)
async function naechstes() {
  if (!S.projekt) return;
  let l = S.liste.filter(istProblem).sort((a, b) => a.fid - b.fid);
  const st = S.projekt.statistik || {};
  if (!l.length && (st.unsicher || st.kein_match)) {
    // Liste fehlt oder ist veraltet: neu laden und nochmals versuchen
    await ladeListe();
    l = S.liste.filter(istProblem).sort((a, b) => a.fid - b.fid);
  }
  if (!l.length) {
    if (st.unsicher || st.kein_match) zeigeFehler(`Objektliste konnte nicht geladen werden (Statistik meldet ${st.unsicher} unsicher / ${st.kein_match} kein Match). Bitte Ctrl+F5.`);
    else toast("Keine offenen Probleme mehr 🎉");
    return;
  }
  const n = l.find((x) => x.fid > (S.sel ?? S.navAb ?? 0)) || l[0];
  waehle(n.fid, true);
}

// Alle Problemstellen des gewählten Objekts einfärben; i >= 0 hebt eine Stelle hervor und zoomt hin
function zeigeStelle(i, zoomen) {
  const pr = (S.objekt && !S.objekt.ergebnis.manuell) ? (S.objekt.probleme || []) : [];
  const st = S.objekt?.ergebnis?.anzeige_status;
  S.stelle = i;
  map.getSource("stelle").setData({ type: "FeatureCollection", features: pr.filter((p) => p.geometry).map((p, k) =>
    ({ type: "Feature", geometry: p.geometry, properties: { st, aktiv: k === i } })) });
  // betroffene (unsichere) Basisnetz-Kanten gelb markieren: der aktiven Stelle oder aller Stellen
  const ids = new Set((i >= 0 ? [pr[i]] : pr).flatMap((p) => p?.betroffen || []));
  const hl = [...ids].map((e) => S.objekt.kanten_geojson.features.find((x) => x.id === e)).filter(Boolean);
  map.getSource("hl").setData({ type: "FeatureCollection", features: hl });
  document.querySelectorAll("#oProbleme .p").forEach((el) => el.classList.toggle("aktiv", +el.dataset.i === i));
  document.querySelectorAll("#oKanten .k").forEach((el) => el.classList.toggle("aktiv", ids.has(+el.dataset.e)));
  const p = pr[i];
  if (zoomen && p?.bbox) map.fitBounds([[p.bbox[0], p.bbox[1]], [p.bbox[2], p.bbox[3]]], { padding: 80, maxZoom: 18, duration: 400 });
  navInfo();
}

function navInfo() {
  const l = S.liste.filter(istProblem);
  const pr = S.objekt?.probleme || [];
  const teile = [];
  teile.push(`${l.length} Objekte offen`);
  const el = $("navInfo");
  if (el) el.textContent = teile.join(" · ");
}

function markiereKante(e, zoomen) {
  const quelle = S.edit ? S.arbeit.get(e)?.f
    : (S.objekt?.kanten_geojson.features.find((x) => x.id === e) || S.kandFeatures.get(e));
  map.getSource("hl").setData(quelle ? { type: "FeatureCollection", features: [quelle] } : leerFC());
  document.querySelectorAll("#oKanten .k").forEach((el) => el.classList.toggle("aktiv", +el.dataset.e === e));
  const row = document.querySelector(`#oKanten .k[data-e="${e}"]`);
  if (row) row.scrollIntoView({ block: "nearest" });
  if (zoomen && quelle) {
    const cs = quelle.geometry.type === "LineString" ? quelle.geometry.coordinates : quelle.geometry.coordinates.flat();
    const bb = cs.reduce((b, c) => b.extend(c), new maplibregl.LngLatBounds(cs[0], cs[0]));
    map.fitBounds(bb, { padding: 120, maxZoom: 18, duration: 300 });
  }
}

$("btnNaechstes").addEventListener("click", () => naechstes());

// ------------------------------------------------------------------ Objekt
function abwaehlen() {
  if (S.edit) return;
  S.navAb = S.sel; S.sel = null; S.objekt = null;
  map.setFilter("fach-sel", ["==", ["get", "fid"], -1]);
  map.setFilter("fach-sel-rand", ["==", ["get", "fid"], -1]);
  for (const q of ["kanten", "kand", "hl", "stelle"]) map.getSource(q)?.setData(leerFC());
  $("objektPanel").classList.add("hidden");
  document.querySelectorAll("#liste .e.aktiv").forEach((el) => el.classList.remove("aktiv"));
  navInfo();
}
async function waehle(fid, zoomen) {
  if (S.edit && fid !== S.sel) { if (!confirm("Ungespeicherte Änderungen verwerfen?")) return; editBeenden(); }
  S.sel = fid;
  map.setFilter("fach-sel", ["==", ["get", "fid"], fid]);
  map.setFilter("fach-sel-rand", ["==", ["get", "fid"], fid]);
  S.objekt = await api(`/api/projekte/${S.projekt.id}/objekte/${fid}`);
  zeigeObjekt();
  zeigeStelle(-1, false);  // alle Problemstellen des Objekts einfärben
  if (zoomen) {
    const [x0, y0, x1, y1] = S.objekt.bbox;
    map.fitBounds([[x0, y0], [x1, y1]], { padding: 80, maxZoom: 17, duration: 400 });
  }
  document.querySelectorAll("#liste .e").forEach((el) => {
    el.classList.toggle("aktiv", +el.dataset.fid === fid);
    if (+el.dataset.fid === fid) el.scrollIntoView({ block: "nearest" });
  });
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
  $("oProbleme").innerHTML = (o.probleme || []).map((p, i) =>
    `<div class="p ${r.status === "kein_match" ? "kein_match" : ""}" data-i="${i}" title="Klick: zur Stelle zoomen">
      <span>${i + 1}. ${esc(p.text)}</span><span class="k">${[p.betroffen?.length ? "⚠ " + p.betroffen.length + " Seg." : "", p.kand.length ? p.kand.length + " Kand." : ""].filter(Boolean).join(" · ")}</span></div>`).join("");
  $("oProbleme").querySelectorAll(".p").forEach((el) => el.addEventListener("click", () => zeigeStelle(+el.dataset.i, true)));
  S.kandFeatures.clear();
  for (const f of (o.kandidaten_geojson?.features || [])) S.kandFeatures.set(f.id, f);
  zeigeKandidaten();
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
    zeigeKantenliste(o.kanten.map((k) => ({ e: k.i, f0: k.f0, f1: k.f1, oa: k.OBJEKTART, n: k.STRASSENNAME, l: k.laenge_m, u: k.unsicher })));
  }
}

function zeigeKantenliste(ks, editierbar = false) {
  $("oKantenAnz").textContent = ks.length;
  $("oKanten").innerHTML = ks.map((k) => {
    const teil = k.f1 - k.f0 < 0.999 ? ` (${Math.round(100 * (k.f1 - k.f0))}%)` : "";
    return `<div class="k ${k.u ? "unsicher" : ""}" data-e="${k.e}" ${k.u ? 'title="unsichere Zuordnung (siehe Problemstellen)"' : ""}><span>${k.u ? "⚠ " : ""}${k.neu ? '<span class="neu">＋</span> ' : ""}${esc(k.oa ?? "–")}${k.n ? " · " + esc(k.n) : ""}</span>
      <span>${k.l != null ? Math.round(k.l) + " m" : ""}${teil}${editierbar ? ' <span class="x" title="entfernen">✕</span>' : ""}</span></div>`;
  }).join("") || '<div class="hinweis" style="padding:4px 6px">keine</div>';
  $("oKanten").querySelectorAll(".k").forEach((el) => {
    const e = +el.dataset.e;
    el.addEventListener("click", (ev) => {
      if (ev.target.classList.contains("x")) { kanteUmschalten(e, false); return; }
      markiereKante(e, true);
    });
  });
}

function zeigeKandidaten() {
  // Kandidaten, die im Bearbeitungsmodus schon zugewiesen sind, nicht doppelt zeigen
  const fs = [...S.kandFeatures.values()].filter((f) => !(S.edit && S.arbeit.has(f.id)));
  map.getSource("kand").setData({ type: "FeatureCollection", features: fs });
}

// ------------------------------------------------------------------ Bearbeiten
function editStarten() {
  if (!S.objekt) return;
  S.edit = true;
  S.arbeit = new Map();
  for (const f of S.objekt.kanten_geojson.features) {
    const k = S.objekt.kanten.find((x) => x.i === f.id);
    S.arbeit.set(f.id, { e: f.id, f0: k?.f0 ?? 0, f1: k?.f1 ?? 1, f, oa: k?.OBJEKTART, n: k?.STRASSENNAME, l: k?.laenge_m, u: k?.unsicher });
  }
  S.letzteKante = null;
  $("editModus").classList.remove("hidden"); $("editLeiste").classList.add("hidden");
  $("oBemerkung").value = S.objekt.ergebnis.bemerkung || "";
  if (map.getZoom() < BN_MINZOOM) map.easeTo({ zoom: BN_MINZOOM + 1 });
  $("zoomHinweis").classList.toggle("hidden", map.getZoom() >= BN_MINZOOM);
  map.setPaintProperty("bn", "line-width", ["case", ["boolean", ["feature-state", "hover"], false], 5, 2.2]);
  arbeitZeigen();
}
function editBeenden() {
  S.edit = false; S.arbeit = new Map();
  $("editModus").classList.add("hidden"); $("editLeiste").classList.remove("hidden");
  $("zoomHinweis").classList.add("hidden");
  if (map.getLayer("bn")) {
    map.setPaintProperty("bn", "line-width", ["case", ["boolean", ["feature-state", "hover"], false], 4, 1.6]);
  }
}
function arbeitZeigen() {
  const feats = [...S.arbeit.values()].map((k) => ({ ...k.f, properties: { ...k.f.properties, neu: !!k.neu } }));
  map.getSource("kanten").setData({ type: "FeatureCollection", features: feats });
  zeigeKantenliste([...S.arbeit.values()], true);
  zeigeKandidaten();
}
async function kanteUmschalten(e, pfad) {
  if (S.arbeit.has(e) && !pfad) {
    S.arbeit.delete(e);
    map.getSource("hl").setData(leerFC());
  } else if (pfad && S.letzteKante != null && S.letzteKante !== e) {
    try {
      const fc = await api(`/api/basisnetz/pfad?von=${S.letzteKante}&nach=${e}`);
      for (const f of fc.features) if (!S.arbeit.has(f.id)) {
        S.arbeit.set(f.id, { e: f.id, f0: 0, f1: 1, f, oa: f.properties.oa, n: f.properties.n, neu: true });
      }
      toast(`${fc.features.length} Kanten auf dem Weg hinzugefügt`);
    } catch (err) { toast(err.message, 4000); return; }
  } else {
    const f = S.bnFeatures.get(e) || S.kandFeatures.get(e);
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
  zeigeObjekt(); zeigeProjekt(); zeigeStelle(-1, false);
  const li = S.liste.find((x) => x.fid === r.fid);
  if (li) { li.st = r.ergebnis.anzeige_status; li.gr = (r.ergebnis.gruende || []).join("; "); li.konf = r.ergebnis.konfidenz; }
  zeigeListe();
  // Kartenstatus aktualisieren ohne kompletten Reload
  if (S.fachFC) {
    const f = S.fachFC.features.find((x) => x.properties.fid === r.fid);
    if (f) { f.properties.st = r.ergebnis.anzeige_status; map.getSource("fach").setData(S.fachFC); }
  }
  if (r.ergebnis.manuell && S.probFC) {
    S.probFC.features = S.probFC.features.filter((x) => x.properties.fid !== r.fid);
    map.getSource("probleme").setData(S.probFC);
  } else {
    await ladeProbleme();
  }
  toast(meldung);
  navInfo();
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
  if (S.meld) { meldTaste(ev); return; }
  if (!S.projekt) return;
  const k = ev.key.toLowerCase();
  if (k === "n" && !S.edit) naechstes();
  else if (k === "e" && !S.edit && S.objekt) editStarten();
  else if (k === "b" && !S.edit && S.objekt) $("btnOk").click();
  else if (k === "s" && S.edit) $("btnSpeichern").click();
  else if (k === "escape" && S.edit) { editBeenden(); zeigeObjekt(); }
  else if (k === "escape" && S.sel != null) abwaehlen();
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
  schwellenFormular("nmSchwellen", p);
  $("dlgNeuMatchen").showModal();
});
$("dlgNeuMatchen").addEventListener("close", async () => {
  if ($("dlgNeuMatchen").returnValue !== "ok") return;
  S.projekt = await api(`/api/projekte/${S.projekt.id}/matching`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ profil: $("nmProfil").value, toleranz: +$("nmToleranz").value, max_winkel: +$("nmWinkel").value,
      schwellwerte: schwellenLesen("nmSchwellen") }) });
  S.projekt.job = { status: "läuft", fortschritt: 0 };
  zeigeProjekt(); starteJobPoll();
});

// ------------------------------------------------------------------ Export
$("btnExport").addEventListener("click", () => {
  const u = `/api/projekte/${S.projekt.id}/export?format=${$("expFormat").value}&crs=${$("expCrs").value}&referenzen=${$("expRefs").checked}`;
  toast("Export wird erstellt…", 4000);
  window.location.href = u;
});

// ------------------------------------------------------------------ Schwellwerte
const SCHWELLEN = [
  // [Schlüssel, Beschriftung, Einheit, Faktor Anzeige->Wert, min, max, Hinweis]
  ["min_abdeckung", "„ok“ erst ab Abdeckung", "%", 100, 50, 100, "Anteil der Fachnetz-Länge, der durch Basisnetz-Segmente abgedeckt sein muss."],
  ["kein_match_unter", "„kein Match“ unter Abdeckung", "%", 100, 0, 90, "Darunter wird das Objekt rot statt orange."],
  ["parallel_faktor", "Paralleler Kandidat unsicher ab", "% der besten Bewertung", 100, 50, 100, "100 = parallele Segmente nie als unsicher werten."],
  ["max_abstand_anteil", "Max. mittlerer Abstand", "% der Suchtoleranz", 100, 10, 100, "Liegen die Segmente im Mittel weiter weg, wird das Objekt unsicher."],
  ["min_stelle_m", "Nicht abgedeckte Stellen ignorieren unter", "m", 1, 0, 500, "Kurze Abschnitte ohne Segment zählen nicht als Problemstelle."],
];
function schwellenFormular(id, werte) {
  const w = { ...S.status.parameter, ...(werte || {}) };
  $(id).innerHTML = SCHWELLEN.map(([k, txt, einh, f, mi, ma, hint]) =>
    `<label title="${esc(hint)}">${esc(txt)} [${esc(einh)}]
      <input type="number" data-k="${k}" data-f="${f}" min="${mi}" max="${ma}" step="1" value="${Math.round(w[k] * f)}"></label>`).join("") +
    `<label class="check" title="Unterbrochener Kantenzug (Basisnetz-Segmente nicht verbunden) macht das Objekt unsicher.">
      <input type="checkbox" data-k="luecken_pruefen" ${w.luecken_pruefen ? "checked" : ""}> Lücken im Kantenzug als „unsicher“ werten</label>
     <div class="zeile"><button type="button" class="klein" data-reset>Standardwerte</button></div>`;
  $(id).querySelector("[data-reset]").addEventListener("click", () => schwellenFormular(id, {}));
}
function schwellenLesen(id) {
  const d = {};
  $(id).querySelectorAll("input[data-k]").forEach((el) => {
    d[el.dataset.k] = el.type === "checkbox" ? el.checked : (+el.value) / (+el.dataset.f);
  });
  return d;
}

// ------------------------------------------------------------------ Upload
let UP = null;
$("btnNeu").addEventListener("click", () => {
  $("frmUpload").reset(); $("upSchritt2").classList.add("hidden"); $("upStart").disabled = true; $("upFehler").textContent = "";
  $("upProfil").value = "langsamverkehr";
  schwellenFormular("upSchwellen", {});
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
    zuordnungen: zu, label_feld: $("upLabel").value || null, schwellwerte: schwellenLesen("upSchwellen") };
  $("upStart").disabled = true; $("upFehler").textContent = "Lese Fachnetz…";
  try {
    const p = await api("/api/projekte", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    $("dlgUpload").close();
    await ladeProjektliste();
    $("projektSelect").value = p.id;
    oeffneProjekt(p.id);
  } catch (e) { $("upFehler").textContent = e.message; $("upStart").disabled = false; }
});

// ------------------------------------------------------------------ Koordinaten kopieren (Rechtsklick)
async function kopieren(text) {
  try { await navigator.clipboard.writeText(text); }
  catch (e) {
    const ta = document.createElement("textarea"); ta.value = text; document.body.appendChild(ta);
    ta.select(); document.execCommand("copy"); ta.remove();
  }
  toast("Kopiert: " + text);
}
const tausender = (x) => x.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, "'");
let kopPopup = null;
map.on("contextmenu", async (e) => {
  e.originalEvent?.preventDefault();
  const { lng, lat } = e.lngLat;
  let k;
  try { k = await api(`/api/koordinate?lon=${lng}&lat=${lat}`); }
  catch (ex) { zeigeFehler("Koordinaten konnten nicht berechnet werden: " + ex.message); return; }
  const lv = `${k.e.toFixed(2)}, ${k.n.toFixed(2)}`;
  const wgs = `${k.lat.toFixed(7)}, ${k.lon.toFixed(7)}`;
  const html = `<div class="kopmenu"><b>Koordinaten</b>
    <div class="r"><span>LV95<br><code>E ${tausender(k.e)}<br>N ${tausender(k.n)}</code></span><button class="klein" data-t="${lv}">Kopieren</button></div>
    <div class="r"><span>WGS84 (Breite, Länge)<br><code>${wgs}</code></span><button class="klein" data-t="${wgs}">Kopieren</button></div></div>`;
  kopPopup?.remove();
  kopPopup = new maplibregl.Popup({ closeButton: true, maxWidth: "300px" }).setLngLat(e.lngLat).setHTML(html).addTo(map);
  kopPopup.getElement().querySelectorAll("button[data-t]").forEach((b) =>
    b.addEventListener("click", () => { kopieren(b.dataset.t); kopPopup.remove(); }));
});

// ------------------------------------------------------------------ Korrekturmeldungen
S.meldungen = [];
async function ladeMeldungen() {
  try {
    const r = await api("/api/meldungen");
    S.meldungen = r.liste;
    map.getSource("meld")?.setData(r.karte);
    zeigeMeldungsliste();
  } catch (e) { zeigeFehler("Korrekturmeldungen konnten nicht geladen werden: " + e.message); }
}
function typText(t) { return (S.status?.meldung_typen || {})[t] || t; }
function zeigeMeldungsliste() {
  $("meldAnz").textContent = S.meldungen.length;
  $("meldListe").innerHTML = S.meldungen.length ? S.meldungen.slice().reverse().map((m) =>
    `<div class="e m" data-mid="${m.id}" title="Klick: auf der Karte zeigen">
      <span class="typ">${esc(typText(m.typ))}</span>
      <span class="gr">${esc(m.erstellt)} · ${m.linien.length} Linie(n)${m.bemerkung ? " · " + esc(m.bemerkung) : ""}</span>
      <span class="x" data-del="${m.id}" title="Meldung löschen">✕</span></div>`).join("")
    : '<div class="hinweis" style="padding:4px 6px">Noch keine Meldungen. Oben „⚑ Korrektur melden“ klicken.</div>';
}
$("meldListe").addEventListener("click", async (ev) => {
  const del = ev.target.dataset.del;
  if (del) {
    if (!confirm("Diese Korrekturmeldung löschen?")) return;
    await api(`/api/meldungen/${del}`, { method: "DELETE" });
    await ladeMeldungen(); return;
  }
  const el = ev.target.closest(".m"); if (!el) return;
  const m = S.meldungen.find((x) => x.id === el.dataset.mid); if (!m) return;
  const b = new maplibregl.LngLatBounds();
  const geoms = [m.perimeter, ...m.linien.map((l) => l.geometry)].filter(Boolean);
  for (const g of geoms) for (const c of (g.type === "Polygon" ? g.coordinates[0] : g.coordinates)) b.extend(c);
  if (!b.isEmpty()) map.fitBounds(b, { padding: 80, maxZoom: 18, duration: 400 });
  meldungPopup(m.id, b.getCenter());
});
function meldungPopup(mid, lngLat) {
  const m = S.meldungen.find((x) => x.id === mid); if (!m) return;
  new maplibregl.Popup().setLngLat(lngLat).setHTML(
    `<b>⚑ ${esc(typText(m.typ))}</b><table class="attr">
      <tr><td>Datum</td><td>${esc(m.erstellt)}</td></tr>
      <tr><td>Bemerkung</td><td>${esc(m.bemerkung)}</td></tr>
      <tr><td>Projekt</td><td>${esc(m.projekt)}</td></tr>
      <tr><td>Linien</td><td>${m.linien.map((l) => `${l.nr}: ${l.quelle === "fachnetz" ? "Fachnetz " + esc(l.fn_name ?? l.fn_fid) : "gezeichnet"} (${l.laenge_m} m)`).join("<br>") || "–"}</td></tr>
    </table>`).addTo(map);
}
$("meldExport").addEventListener("click", () => {
  if (!S.meldungen.length) { toast("Noch keine Korrekturmeldungen erfasst"); return; }
  toast("Export wird erstellt…", 4000);
  window.location.href = `/api/meldungen/export?format=${$("meldFormat").value}&crs=${$("meldCrs").value}`;
});

// --- Erfassen
function meldStarten() {
  if (S.meld) return;
  if (S.edit) { editBeenden(); zeigeObjekt(); }
  S.meld = { schritt: 1, peri: [], periZu: false, wz: "zeichnen", linien: [], akt: [], fach: new Map(), maus: null };
  map.doubleClickZoom.disable();
  map.getCanvas().style.cursor = "crosshair";
  $("meldPanel").classList.remove("hidden"); $("btnMelden").classList.add("aktiv");
  $("meldBemerkung").value = "";
  $("seite").scrollTop = 0;
  meldAnzeigen();
}
function meldBeenden() {
  S.meld = null;
  map.doubleClickZoom.enable();
  map.getCanvas().style.cursor = "";
  map.getSource("meldA").setData(leerFC());
  $("meldPanel").classList.add("hidden"); $("btnMelden").classList.remove("aktiv");
}
function meldAnzeigen() {
  const m = S.meld; if (!m) return;
  $("meldSchritt").textContent = m.schritt === 1 ? "Schritt 1/2" : "Schritt 2/2";
  $("meldS1").classList.toggle("hidden", m.schritt !== 1);
  $("meldS2").classList.toggle("hidden", m.schritt !== 2);
  $("meldWzZeichnen").classList.toggle("aktiv", m.wz === "zeichnen");
  $("meldWzFach").classList.toggle("aktiv", m.wz === "fach");
  $("meldWzHinweis").innerHTML = m.wz === "zeichnen"
    ? "Punkte anklicken (rastet auf Stützpunkte von Basis-/Fachnetz ein). <b>Doppelklick</b> oder <b>Enter</b> beendet die Linie, <b>Rücktaste</b> entfernt den letzten Punkt, <b>Esc</b> verwirft die Linie."
    : (S.projekt ? "Fachnetz-Objekte auf der Karte anklicken (nochmals klicken = abwählen)." + (m.periZu ? " Sie werden auf den Perimeter zugeschnitten." : "")
                 : "Zuerst oben ein Projekt öffnen, damit Fachnetz-Objekte gewählt werden können.");
  const zeilen = [
    ...m.linien.map((l, i) => `<div class="k"><span>✎ Gezeichnete Linie ${i + 1} (${l.length} Punkte)</span><span class="x" data-l="${i}">✕</span></div>`),
    ...[...m.fach.entries()].map(([fid, f]) => `<div class="k"><span>⇢ Fachnetz ${esc(f.properties.lb ?? fid)}</span><span class="x" data-f="${fid}">✕</span></div>`),
  ];
  $("meldLinien").innerHTML = zeilen.join("") || '<div class="hinweis" style="padding:4px 6px">Noch keine Linien – optional, der Perimeter allein genügt auch.</div>';
  // Karte
  const feats = [];
  const P = (art, geom) => feats.push({ type: "Feature", properties: { art }, geometry: geom });
  if (m.peri.length) {
    if (m.periZu) { P("perimeter", { type: "Polygon", coordinates: [[...m.peri, m.peri[0]]] }); }
    else {
      if (m.peri.length >= 2) P("peri-offen", { type: "LineString", coordinates: m.peri });
      for (const c of m.peri) P("punkt", { type: "Point", coordinates: c });
    }
  }
  for (const f of m.fach.values()) P("fach", f.geometry);
  for (const l of m.linien) P("linie", { type: "LineString", coordinates: l });
  if (m.akt.length) {
    if (m.akt.length >= 2) P("linie", { type: "LineString", coordinates: m.akt });
    for (const c of m.akt) P("punkt", { type: "Point", coordinates: c });
  }
  const letzter = m.schritt === 1 && !m.periZu ? m.peri.at(-1) : (m.wz === "zeichnen" ? m.akt.at(-1) : null);
  if (letzter && m.maus) P("gummi", { type: "LineString", coordinates: [letzter, m.maus] });
  map.getSource("meldA").setData({ type: "FeatureCollection", features: feats });
}
function pixAbst(a, b) { const p = map.project(a), q = map.project(b); return Math.hypot(p.x - q.x, p.y - q.y); }
function fang(e) {
  // auf nächsten Stützpunkt von Basis-/Fachnetz in 12 px einrasten
  const r = 12, pt = e.point;
  const fs = map.queryRenderedFeatures([[pt.x - r, pt.y - r], [pt.x + r, pt.y + r]], { layers: ["bn-hit", "fach-hit"] });
  let best = null, bd = r;
  for (const f of fs) {
    const g = f.geometry;
    const linien = g.type === "LineString" ? [g.coordinates] : g.type === "MultiLineString" ? g.coordinates : [];
    for (const l of linien) for (const c of l) {
      const p = map.project(c); const d = Math.hypot(p.x - pt.x, p.y - pt.y);
      if (d < bd) { bd = d; best = c; }
    }
  }
  return best ? [best[0], best[1]] : [e.lngLat.lng, e.lngLat.lat];
}
function meldKlick(e) {
  const m = S.meld;
  if (m.schritt === 1) {
    const c = [e.lngLat.lng, e.lngLat.lat];
    if (m.peri.length >= 3 && pixAbst(c, m.peri[0]) < 10) { periSchliessen(); return; }
    if (m.peri.length && pixAbst(c, m.peri.at(-1)) < 4) return;  // Doppelklick-Duplikat
    m.peri.push(c); meldAnzeigen(); return;
  }
  if (m.wz === "zeichnen") {
    const c = fang(e);
    if (m.akt.length && pixAbst(c, m.akt.at(-1)) < 4) return;
    m.akt.push(c); meldAnzeigen(); return;
  }
  // Fachnetz-Objekt wählen/abwählen
  const f = map.queryRenderedFeatures(e.point, { layers: ["fach-hit"] })[0];
  if (!f || !S.projekt) return;
  const fid = f.properties.fid;
  if (m.fach.has(fid)) m.fach.delete(fid);
  else {
    const voll = S.fachFC?.features.find((x) => x.properties.fid === fid);
    m.fach.set(fid, voll || { geometry: f.geometry, properties: f.properties });
  }
  meldAnzeigen();
}
function periSchliessen() {
  const m = S.meld;
  if (m.peri.length < 3) { toast("Mindestens 3 Punkte für einen Perimeter"); return; }
  m.periZu = true; m.schritt = 2; meldAnzeigen();
}
function linieAbschliessen() {
  const m = S.meld;
  if (m.akt.length >= 2) m.linien.push(m.akt);
  else if (m.akt.length) toast("Eine Linie braucht mindestens 2 Punkte");
  m.akt = []; meldAnzeigen();
}
map.on("dblclick", (e) => {
  if (!S.meld) return;
  e.preventDefault();
  if (S.meld.schritt === 1) periSchliessen();
  else if (S.meld.wz === "zeichnen") linieAbschliessen();
});
map.on("mousemove", (e) => {
  if (!S.meld) return;
  S.meld.maus = [e.lngLat.lng, e.lngLat.lat];
  if (S.meld.schritt === 1 ? S.meld.peri.length && !S.meld.periZu : S.meld.wz === "zeichnen" && S.meld.akt.length) meldAnzeigen();
});
function meldTaste(ev) {
  const m = S.meld; const k = ev.key;
  if (k === "Backspace") {
    ev.preventDefault();
    if (m.schritt === 1) m.peri.pop(); else if (m.akt.length) m.akt.pop();
    meldAnzeigen();
  } else if (k === "Enter") {
    if (m.schritt === 1) periSchliessen(); else if (m.wz === "zeichnen") linieAbschliessen();
  } else if (k === "Escape") {
    if (m.akt.length) { m.akt = []; meldAnzeigen(); }
    else if (m.schritt === 1 && m.peri.length) { m.peri = []; meldAnzeigen(); }
  }
}
$("btnMelden").addEventListener("click", () => (S.meld ? null : meldStarten()));
$("meldAbbrechen").addEventListener("click", () => {
  const m = S.meld;
  if (m && (m.peri.length || m.linien.length || m.fach.size) && !confirm("Erfassung verwerfen?")) return;
  meldBeenden();
});
$("meldOhnePeri").addEventListener("click", () => { S.meld.peri = []; S.meld.periZu = false; S.meld.schritt = 2; meldAnzeigen(); });
$("meldPeriNeu").addEventListener("click", () => { S.meld.peri = []; S.meld.periZu = false; S.meld.schritt = 1; meldAnzeigen(); });
$("meldWzZeichnen").addEventListener("click", () => { S.meld.wz = "zeichnen"; meldAnzeigen(); });
$("meldWzFach").addEventListener("click", () => { linieAbschliessen(); S.meld.wz = "fach"; meldAnzeigen(); });
$("meldLinien").addEventListener("click", (ev) => {
  const d = ev.target.dataset;
  if (d.l !== undefined) S.meld.linien.splice(+d.l, 1);
  else if (d.f !== undefined) S.meld.fach.delete(+d.f);
  else return;
  meldAnzeigen();
});
$("meldSpeichern").addEventListener("click", async () => {
  const m = S.meld;
  if (m.akt.length >= 2) linieAbschliessen();
  if (!m.periZu && !m.linien.length && !m.fach.size) { toast("Bitte einen Perimeter oder mindestens eine Linie erfassen"); return; }
  try {
    await api("/api/meldungen", { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        typ: $("meldTyp").value, bemerkung: $("meldBemerkung").value,
        perimeter: m.periZu ? [...m.peri, m.peri[0]] : null,
        linien: m.linien,
        fachnetz: [...m.fach.keys()].map((fid) => ({ pid: S.projekt?.id, fid })),
        projekt_name: S.projekt?.name || null }) });
  } catch (e) { zeigeFehler("Meldung konnte nicht gespeichert werden: " + e.message); return; }
  meldBeenden();
  await ladeMeldungen();
  $("meldBox").open = true;
  toast("Korrekturmeldung gespeichert");
});

// ------------------------------------------------------------------ Legende / Seitenpanel
function legendeSetzen(zu) {
  $("legende").classList.toggle("zu", zu);
  $("legPfeil").textContent = zu ? "▸" : "▾";
  localStorage.setItem("vnch_leg_zu", zu ? "1" : "0");
}
$("legKopf").addEventListener("click", () => legendeSetzen(!$("legende").classList.contains("zu")));
legendeSetzen(localStorage.getItem("vnch_leg_zu") === "1");

function seiteSetzen(zu) {
  document.body.classList.toggle("seite-zu", zu);
  $("btnSeiteAuf").classList.toggle("hidden", !zu);
  localStorage.setItem("vnch_seite_zu", zu ? "1" : "0");
  map.resize();
}
function seiteBreite(px) {
  const b = Math.max(240, Math.min(Math.round(px), Math.round(window.innerWidth * 0.6)));
  $("seite").style.width = b + "px";
  localStorage.setItem("vnch_seite_breite", b);
  map.resize();
}
$("btnSeiteZu").addEventListener("click", (e) => { e.stopPropagation(); seiteSetzen(true); });
$("btnSeiteAuf").addEventListener("click", () => seiteSetzen(false));
$("trenner").addEventListener("dblclick", () => seiteSetzen(true));
$("trenner").addEventListener("mousedown", (e) => {
  if (e.target !== $("trenner")) return;
  e.preventDefault();
  const x0 = e.clientX, w0 = $("seite").getBoundingClientRect().width;
  $("trenner").classList.add("zieht");
  const bewegen = (ev) => seiteBreite(w0 + ev.clientX - x0);
  const los = () => { $("trenner").classList.remove("zieht"); document.removeEventListener("mousemove", bewegen); document.removeEventListener("mouseup", los); };
  document.addEventListener("mousemove", bewegen);
  document.addEventListener("mouseup", los);
});
if (localStorage.getItem("vnch_seite_breite")) seiteBreite(+localStorage.getItem("vnch_seite_breite"));
seiteSetzen(localStorage.getItem("vnch_seite_zu") === "1");

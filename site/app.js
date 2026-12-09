/* HeritageWatch · Planet imagery coverage
 *
 * Data, all served locally from ./data/:
 *   footprints.pmtiles  222 536 scene polygons as vector tiles
 *   components.geojson  6 219 points, each with the months it has imagery
 *   sites.geojson       1 247 points, same
 *   downloaded.json     what is actually on disk, keyed by UNESCO site id
 *
 * Two different ideas of "available" are kept apart on purpose:
 *   catalogue  - the scene exists in Planet's archive and we may download it
 *   downloaded - the file is on our disk (downloaded.json, built from the
 *                order plans, and only where the folder still has a .tif)
 */
const NAVY = "#1a237e", BLUE = "#3f51b5", PALE = "#7986cb",
      AMBER = "#eda100", RED = "#ff1d23", GREEN = "#1baf7a";

// the timeline runs in whole months; `t` is stored as the integer YYYYMM
const T_START = 2014, T_END = 2026;
const MONTHS = [];
for (let y = T_START; y <= T_END; y++)
  for (let m = 1; m <= 12; m++) MONTHS.push(y * 100 + m);
const fmt = t => `${Math.floor(t / 100)}-${String(t % 100).padStart(2, "0")}`;

const esc = t => String(t == null ? "" : t)
  .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
  .replace(/"/g, "&quot;");

// UNESCO's own list URL pattern - the id comes from the source data
const unescoUrl = id => `https://whc.unesco.org/en/list/${encodeURIComponent(id)}`;

const DIAG = [];
function diag(k, v) {
  // the on-screen panel was removed; this still shows in the browser console
  DIAG.push(k + ": " + v);
  console.log("[diag]", k, v);
}

let DOWNLOADED = {};          // site_id -> [ {date, aoi_id, item_type, ...} ]
let FOCUS = null;             // the site we are zoomed into, for the timeline
let SITES = null, COMPONENTS = null;   // our own copies, so we can restyle them

const protocol = new pmtiles.Protocol();
maplibregl.addProtocol("pmtiles", protocol.tile);

const map = new maplibregl.Map({
  container: "map",
  style: "./basemap.json",        // Positron Indigo (OpenFreeMap vector tiles)
  center: [20, 25],
  zoom: 1.6,
  maxZoom: 16
});
map.on("error", e => diag("ERROR", (e && e.error && e.error.message) || String(e)));
map.addControl(new maplibregl.NavigationControl(), "top-right");
map.addControl(new maplibregl.ScaleControl(), "bottom-right");

map.on("load", async () => {
  const tileUrl = new URL("data/footprints.pmtiles", location.href).href;
  let haveTiles = false;
  try {
    haveTiles = (await fetch(tileUrl, { method: "HEAD" })).ok;
  } catch (e) { haveTiles = false; }
  diag("tiles file", haveTiles ? "found" : "NOT FOUND at " + tileUrl);

  try {
    DOWNLOADED = await (await fetch("./data/downloaded.json")).json();
    const n = Object.values(DOWNLOADED).reduce((a, v) => a + v.length, 0);
    diag("downloaded.json", `${n} acquisitions over ${Object.keys(DOWNLOADED).length} site(s)`);
  } catch (e) { diag("downloaded.json", "not found - downloaded markers disabled"); }

  if (haveTiles) {
    map.addSource("footprints", { type: "vector", url: "pmtiles://" + tileUrl });
    document.getElementById("lyr-footprints").checked = true;
  } else {
    const box = document.getElementById("lyr-footprints");
    box.checked = false; box.disabled = true;
    box.parentElement.title = "run make_tiles.sh to build footprints.pmtiles";
    box.parentElement.style.opacity = .5;
  }
  // kept in memory because the period colouring is recomputed in JS: MapLibre
  // has no array-filter expression, so "any month inside the window" cannot be
  // expressed in the style and is written onto each feature instead
  [SITES, COMPONENTS] = await Promise.all([
    fetch("./data/sites.geojson").then(r => r.json()),
    fetch("./data/components.geojson").then(r => r.json())
  ]);
  diag("features", `${SITES.features.length} sites, ${COMPONENTS.features.length} components`);
  map.addSource("components", { type: "geojson", data: COMPONENTS });
  map.addSource("sites", { type: "geojson", data: SITES });
  map.addSource("links", { type: "geojson", data: { type: "FeatureCollection", features: [] } });

  const firstLabel = (map.getStyle().layers.find(l => l.type === "symbol") || {}).id;

  // ---- footprints: OUTLINES, not fills ----------------------------------
  // Filled polygons stack into an opaque mass where scenes overlap, and a
  // click can only ever reach the top one. Outlines leave the interior free,
  // so every edge stays visible and clickable, and the click handler below
  // lists every footprint under the cursor rather than just the top one.
  if (haveTiles) map.addLayer({
    id: "footprints-line", source: "footprints", "source-layer": "footprints",
    type: "line", minzoom: 0,
    // higher sort key draws later, so the most recent scene sits on top
    layout: { visibility: "visible", "line-join": "round", "line-sort-key": ["get", "t"] },
    paint: {
      "line-color": ["match", ["get", "it"], "P", AMBER, BLUE],
      "line-width": ["interpolate", ["linear"], ["zoom"], 4, 0.6, 10, 1.4, 14, 2],
      "line-opacity": 0.75
    }
  }, firstLabel);
  // recency is also shown by weight, so a stack of outlines reads newest-first
  map.setPaintProperty("footprints-line", "line-opacity",
    ["interpolate", ["linear"], ["get", "t"], 201401, 0.35, 202612, 0.9]);

  // a wide, invisible line underneath widens the click target without
  // painting anything: selection stays easy, the picture stays clean
  if (haveTiles) map.addLayer({
    id: "footprints-hit", source: "footprints", "source-layer": "footprints",
    type: "line", minzoom: 6,
    layout: { visibility: "visible", "line-sort-key": ["get", "t"] },
    paint: { "line-color": "#000", "line-opacity": 0.01, "line-width": 12 }
  }, "footprints-line");

  // ---- links: component -> its parent site ------------------------------
  map.addLayer({
    id: "links-line", source: "links", type: "line",
    layout: { visibility: "none" },
    paint: { "line-color": PALE, "line-width": 1, "line-opacity": 0.65,
             "line-dasharray": [2, 2] }
  }, firstLabel);

  map.addLayer({
    id: "components-pt", source: "components", type: "circle",
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"], 3, 2.5, 10, 7],
      "circle-color": BLUE,                       // set properly by restyle()
      "circle-stroke-width": 0.6, "circle-stroke-color": "#fff",
      "circle-opacity": 0.9
    }
  });

  map.addLayer({
    id: "sites-pt", source: "sites", type: "circle",
    paint: {
      "circle-radius": ["interpolate", ["linear"], ["zoom"],
        1, ["interpolate", ["linear"], ["get", "n_components"], 1, 3.5, 100, 9],
        5, ["interpolate", ["linear"], ["get", "n_components"], 1, 6, 100, 15],
        10, ["interpolate", ["linear"], ["get", "n_components"], 1, 10, 100, 26]],
      "circle-color": BLUE,
      "circle-opacity": 0.18,
      "circle-stroke-width": 2.2,
      "circle-stroke-color": BLUE
    }
  });
  map.moveLayer("components-pt");

  diag("layers", map.getStyle().layers.map(l => l.id).join(", "));
  map.on("sourcedata", e => {
    if (e.sourceId === "footprints" && e.isSourceLoaded)
      diag("footprint tiles", "source loaded");
  });

  wireUI();
  wireSearch();
  applyFilters();
  popups();

  map.once("idle", () => { buildLinks(); updateStats(); drawTimeline(); });
});

/* ------------------------------------------------------------------ */
function val(id) { return +document.getElementById(id).value; }
function on(id) { return document.getElementById(id).checked; }
function window_() { return [MONTHS[val("t0")], MONTHS[val("t1")]]; }

/* ---- dynamic styling by the selected period --------------------------
 * Three states, computed from the `months` array each feature carries:
 *   blue  - has at least one acquisition inside the selected window
 *   amber - has imagery, but none of it falls inside the window
 *   red   - nothing in the catalogue, ever
 * The window is the only filter folded into the colour: cloud, satellite and
 * hour are per-scene and are not stored per month, so they cannot change a
 * site's colour without re-running the search.
 */
// avail: 0 = imagery inside the window, 1 = imagery but not in it, 2 = none
const AVAIL_COLOR = ["match", ["get", "avail"], 0, BLUE, 1, AMBER, RED];

function computeAvail(t0, t1) {
  for (const fc of [SITES, COMPONENTS]) {
    if (!fc) continue;
    for (const f of fc.features) {
      const m = f.properties.months || [];
      f.properties.avail = !m.length ? 2
        : (m.some(x => x >= t0 && x <= t1) ? 0 : 1);
    }
  }
  map.getSource("sites").setData(SITES);
  map.getSource("components").setData(COMPONENTS);
}

function applyFilters() {
  const [t0, t1] = window_();
  const cc = val("cc"), h0 = val("h0"), h1 = val("h1");
  const types = [...document.querySelectorAll(".it:checked")].map(e => e.value);
  const nmin = val("nmin"), dangerOnly = on("danger-only");
  const coverage = document.getElementById("coverage-filter").value;

  document.getElementById("t0-val").textContent = fmt(t0);
  document.getElementById("t1-val").textContent = fmt(t1);
  document.getElementById("cc-val").textContent = cc + " %";
  document.getElementById("h-val").textContent = `${h0}–${h1} h`;
  document.getElementById("n-val").textContent = nmin;
  const bar = (el, lo, hi, max) => {
    el.style.left = (100 * lo / max) + "%";
    el.style.width = (100 * (hi - lo) / max) + "%";
  };
  bar(document.getElementById("t-fill"), val("t0"), val("t1"), MONTHS.length - 1);
  bar(document.getElementById("h-fill"), val("h0"), val("h1"), 23);

  const sceneFilter = ["all",
    [">=", ["get", "t"], t0], ["<=", ["get", "t"], t1],
    ["<=", ["get", "cc"], cc],
    [">=", ["get", "h"], h0], ["<=", ["get", "h"], h1],
    ["in", ["get", "it"], ["literal", types]]
  ];
  ["footprints-line", "footprints-hit"].forEach(l => {
    if (map.getLayer(l)) map.setFilter(l, sceneFilter);
  });

  // "empty" = nothing at all; "partial" = at least one component missing
  const siteRule = { empty: ["==", ["get", "status"], 2],
                     partial: [">", ["get", "status"], 0] }[coverage];
  const compRule = { empty: ["==", ["get", "gap"], 1],
                     partial: ["==", ["get", "gap"], 1] }[coverage];
  const pointFilter = rule => {
    const fl = ["all", [">=", ["get", "n_scenes"], nmin]];
    if (dangerOnly) fl.push(["==", ["get", "danger"], true]);
    if (rule) fl.push(rule);
    return fl;
  };
  map.setFilter("components-pt", pointFilter(compRule));
  map.setFilter("sites-pt", pointFilter(siteRule));

  // recomputing writes 7 466 features back to the sources, so debounce it
  clearTimeout(applyFilters._avail);
  applyFilters._avail = setTimeout(() => computeAvail(t0, t1), 120);
  map.setPaintProperty("components-pt", "circle-color", AVAIL_COLOR);
  map.setPaintProperty("sites-pt", "circle-color", AVAIL_COLOR);
  map.setPaintProperty("sites-pt", "circle-stroke-color", AVAIL_COLOR);

  showQuery(t0, t1, cc, types);
  buildLinks();
  updateStats();
  clearTimeout(applyFilters._t);
  applyFilters._t = setTimeout(drawTimeline, 300);
}

/* the map filters a pre-computed catalogue; it cannot re-query Planet by
 * itself, so show the command these settings correspond to */
function showQuery(t0, t1, cc, types) {
  const name = { S: "SkySatScene", C: "SkySatCollect", P: "PelicanScene" };
  document.getElementById("query").textContent =
    `DATE_FROM = "${fmt(t0)}-01T00:00:00Z"\n` +
    `DATE_TO   = "${fmt(t1)}-28T23:59:59Z"\n` +
    `MAX_CLOUD = ${(cc / 100).toFixed(2)}        # cloud_percent <= ${cc}\n` +
    `item types: ${types.map(t => name[t]).join(", ") || "none"}\n\n` +
    `python planet_multi_aoi_search.py <sites.geojson> \\\n` +
    `    --relation contains --out-prefix search_results/new`;
}

/* ---- links: a dashed line from each component to its parent site ------ */
function buildLinks() {
  if (!on("lyr-links")) {
    map.setLayoutProperty("links-line", "visibility", "none");
    return;
  }
  const sites = {};
  for (const f of (SITES ? SITES.features : []))
    sites[f.properties.site_id] = f.geometry.coordinates;
  // only for what is currently displayed, otherwise 6 219 lines at world zoom
  const shown = map.queryRenderedFeatures({ layers: ["components-pt"] });
  const seen = new Set(), feats = [];
  for (const c of shown) {
    const p = c.properties;
    if (seen.has(p.ref)) continue;
    seen.add(p.ref);
    const s = sites[p.site_id];
    if (!s) continue;
    feats.push({ type: "Feature", properties: { site_id: p.site_id },
                 geometry: { type: "LineString",
                             coordinates: [c.geometry.coordinates, s] } });
  }
  map.getSource("links").setData({ type: "FeatureCollection", features: feats });
  map.setLayoutProperty("links-line", "visibility", "visible");
  diag("links", feats.length + " component→site lines");
}

function updateStats() {
  const feats = map.queryRenderedFeatures({ layers: ["sites-pt"] });
  const [t0, t1] = window_();
  const seen = new Set();
  let inPeriod = 0, elsewhere = 0, none = 0;
  for (const f of feats) {
    const id = f.properties.site_id;
    if (seen.has(id)) continue;
    seen.add(id);
    let months = f.properties.months;
    if (typeof months === "string") { try { months = JSON.parse(months); } catch (e) { months = []; } }
    months = months || [];
    if (!months.length) none++;
    else if (months.some(m => m >= t0 && m <= t1)) inPeriod++;
    else elsewhere++;
  }
  document.getElementById("stats").innerHTML =
    `<b>${seen.size}</b> sites in view · <b>${inPeriod}</b> with imagery in period · ` +
    `<b>${elsewhere}</b> outside it · <b>${none}</b> with none at all`;
}

/* ================= bottom timeline ================= */
const tlTip = () => document.getElementById("tl-tip");
let TL = { points: [], downloaded: [], selected: null };

const TL_MIN_PX_PER_MONTH = 14;     // below this the bars merge into a smear

function drawTimeline() {
  const cv = document.getElementById("tl");
  const scroller = document.getElementById("tl-scroll");
  const [w0, w1] = window_();
  const nMonths = MONTHS.indexOf(w1) - MONTHS.indexOf(w0) + 1;
  // widen the canvas when the window is long, and let the user scroll it
  const wanted = Math.max(scroller.clientWidth, nMonths * TL_MIN_PX_PER_MONTH);
  cv.parentElement.style.width = wanted + "px";
  const box = cv.parentElement.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  cv.width = box.width * dpr; cv.height = box.height * dpr;
  const g = cv.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, box.width, box.height);

  const [t0, t1] = window_();
  const W = box.width, H = box.height, padL = 8, padR = 8;
  const x = t => padL + (W - padL - padR) *
      (MONTHS.indexOf(t) - MONTHS.indexOf(t0)) / Math.max(1, MONTHS.indexOf(t1) - MONTHS.indexOf(t0));

  // A. every footprint currently drawn, bucketed by month so one bar can
  //    stand for many scenes without hiding how many there are
  const buckets = new Map();
  if (map.getLayer("footprints-line") &&
      map.getLayoutProperty("footprints-line", "visibility") === "visible") {
    for (const f of map.queryRenderedFeatures({ layers: ["footprints-line"] })) {
      const t = f.properties.t;
      if (t < t0 || t > t1) continue;
      if (!buckets.has(t)) buckets.set(t, { n: 0, ids: new Set() });
      const b = buckets.get(t);
      b.n++; b.ids.add(f.properties.r || f.properties.s);
    }
  }
  const maxN = Math.max(1, ...[...buckets.values()].map(b => b.n));

  // axis
  g.strokeStyle = "#d4daf0"; g.lineWidth = 1;
  g.beginPath(); g.moveTo(padL, H - 22); g.lineTo(W - padR, H - 22); g.stroke();
  g.fillStyle = "#8a90ae"; g.font = "10px Inter, Calibri, sans-serif";
  const span = MONTHS.indexOf(t1) - MONTHS.indexOf(t0);
  const step = Math.max(1, Math.round(span / 10));
  for (let i = 0; i <= span; i += step) {
    const t = MONTHS[MONTHS.indexOf(t0) + i];
    g.fillText(fmt(t), x(t) - 16, H - 8);
    g.strokeStyle = "#eef1fa";
    g.beginPath(); g.moveTo(x(t), 4); g.lineTo(x(t), H - 22); g.stroke();
  }

  TL.points = [];
  for (const [t, b] of buckets) {
    const h = 6 + (H - 44) * (b.n / maxN);
    const px = x(t);
    g.fillStyle = (TL.selected === t) ? NAVY : BLUE;
    g.fillRect(px - 3, H - 22 - h, 6, h);
    TL.points.push({ x: px, y: H - 22 - h, h, t, n: b.n, sites: b.ids.size });
  }

  // B. what is already downloaded for the site in focus
  TL.downloaded = [];
  const dl = FOCUS && DOWNLOADED[FOCUS.site_id] ? DOWNLOADED[FOCUS.site_id] : null;
  if (dl) {
    for (const r of dl) {
      const t = +(r.date.slice(0, 4) + r.date.slice(5, 7));
      if (t < t0 || t > t1) continue;
      const px = x(t);
      g.beginPath(); g.arc(px, 12, 4.5, 0, 7); g.fillStyle = GREEN; g.fill();
      g.strokeStyle = "#fff"; g.lineWidth = 1.5; g.stroke();
      TL.downloaded.push({ x: px, y: 12, r });
    }
  }

  const title = document.getElementById("tl-title");
  const count = document.getElementById("tl-count");
  if (FOCUS) {
    title.textContent = FOCUS.name;
    count.textContent = dl
      ? `${[...buckets.values()].reduce((a, b) => a + b.n, 0)} scenes in the catalogue · ${TL.downloaded.length} already downloaded`
      : `${[...buckets.values()].reduce((a, b) => a + b.n, 0)} scenes in the catalogue · nothing downloaded for this site`;
  } else {
    title.textContent = "Acquisitions in view";
    count.textContent = buckets.size
      ? `${[...buckets.values()].reduce((a, b) => a + b.n, 0)} scenes across ${buckets.size} month(s)` +
        (map.getZoom() < 6 ? " · zoom in for the hit layer" : "")
      : "no footprints drawn — tick Footprints and zoom in";
  }
}

/* clicking a bar zooms the map to the scenes of that month and highlights
 * them, so the timeline is a way of navigating, not just a readout */
function zoomToMonth(t) {
  const feats = map.queryRenderedFeatures({ layers: ["footprints-line"] })
    .filter(f => f.properties.t === t);
  if (!feats.length) return;
  let [w, s2, e, n] = [180, 90, -180, -90];
  for (const f of feats) {
    const walk = c => Array.isArray(c[0]) ? c.forEach(walk)
      : (w = Math.min(w, c[0]), e = Math.max(e, c[0]),
         s2 = Math.min(s2, c[1]), n = Math.max(n, c[1]));
    walk(f.geometry.coordinates);
  }
  TL.selected = t;
  // isolate that month so the selection is obvious on the map
  map.setPaintProperty("footprints-line", "line-color",
    ["case", ["==", ["get", "t"], t], NAVY,
     ["match", ["get", "it"], "P", AMBER, BLUE]]);
  map.setPaintProperty("footprints-line", "line-width",
    ["case", ["==", ["get", "t"], t], 2.6,
     ["interpolate", ["linear"], ["zoom"], 4, 0.6, 10, 1.4, 14, 2]]);
  map.setPaintProperty("footprints-line", "line-opacity",
    ["case", ["==", ["get", "t"], t], 1, 0.18]);
  map.fitBounds([[w, s2], [e, n]], { padding: 80, maxZoom: 14, duration: 700 });
  drawTimeline();
}

function clearMonthSelection() {
  TL.selected = null;
  map.setPaintProperty("footprints-line", "line-color",
    ["match", ["get", "it"], "P", AMBER, BLUE]);
  map.setPaintProperty("footprints-line", "line-width",
    ["interpolate", ["linear"], ["zoom"], 4, 0.6, 10, 1.4, 14, 2]);
  map.setPaintProperty("footprints-line", "line-opacity",
    ["interpolate", ["linear"], ["get", "t"], 201401, 0.35, 202612, 0.9]);
  drawTimeline();
}

function wireTimelineHover() {
  const cv = document.getElementById("tl");
  cv.style.cursor = "pointer";
  cv.addEventListener("click", e => {
    const b = cv.getBoundingClientRect();
    const mx = e.clientX - b.left, my = e.clientY - b.top;
    const hit = TL.points.find(p => Math.abs(p.x - mx) < 7 && my > p.y - 6);
    if (hit) { if (TL.selected === hit.t) clearMonthSelection(); else zoomToMonth(hit.t); }
    else if (TL.selected !== null) clearMonthSelection();
  });
  cv.addEventListener("mousemove", e => {
    const b = cv.getBoundingClientRect();
    const mx = e.clientX - b.left, my = e.clientY - b.top;
    const near = (p) => Math.abs(p.x - mx) < 6 && Math.abs(p.y - my) < 40;
    const d = TL.downloaded.find(p => Math.abs(p.x - mx) < 7 && Math.abs(p.y - my) < 10);
    const p = d || TL.points.find(near);
    const tip = tlTip();
    if (!p) { tip.style.display = "none"; return; }
    tip.style.display = "block";
    tip.style.left = Math.min(mx + 10, b.width - 190) + "px";
    tip.style.top = Math.max(0, my - 28) + "px";
    tip.innerHTML = d
      ? `<b>downloaded</b> ${esc(d.r.date)}<br>${esc(d.r.item_type)} · ${esc(d.r.label || d.r.aoi_id)}`
      : `${fmt(p.t)} · ${p.n} scene(s)`;
  });
  cv.addEventListener("mouseleave", () => { tlTip().style.display = "none"; });
}

/* ================= UI wiring ================= */
function wireUI() {
  ["t0", "t1", "cc", "h0", "h1", "nmin"].forEach(id =>
    document.getElementById(id).addEventListener("input", () => {
      // two handles share one track, so stop them crossing over
      if (val("t0") > val("t1")) {
        const which = document.activeElement && document.activeElement.id;
        if (which === "t0") document.getElementById("t1").value = val("t0");
        else document.getElementById("t0").value = val("t1");
      }
      if (val("h0") > val("h1")) {
        const w = document.activeElement && document.activeElement.id;
        if (w === "h0") document.getElementById("h1").value = val("h0");
        else document.getElementById("h0").value = val("h1");
      }
      applyFilters();
    }));
  document.querySelectorAll(".it, #coverage-filter, #danger-only")
    .forEach(e => e.addEventListener("change", applyFilters));

  const vis = { "lyr-sites": "sites-pt", "lyr-components": "components-pt",
                "lyr-footprints": "footprints-line" };
  Object.entries(vis).forEach(([box, layer]) =>
    document.getElementById(box).addEventListener("change", e => {
      if (map.getLayer(layer))
        map.setLayoutProperty(layer, "visibility", e.target.checked ? "visible" : "none");
      if (layer === "footprints-line" && map.getLayer("footprints-hit"))
        map.setLayoutProperty("footprints-hit", "visibility", e.target.checked ? "visible" : "none");
      drawTimeline();
    }));
  document.getElementById("lyr-links").addEventListener("change", buildLinks);

  map.on("moveend", () => { updateFocus(); updateStats(); buildLinks(); drawTimeline(); });
  window.addEventListener("resize", drawTimeline);
  wireTimelineHover();

  let timer = null;
  document.getElementById("play").addEventListener("click", e => {
    if (timer) { clearInterval(timer); timer = null; e.target.textContent = "▶ Play";
                 e.target.classList.remove("on"); return; }
    e.target.textContent = "❚❚ Pause"; e.target.classList.add("on");
    timer = setInterval(() => {
      const t1 = document.getElementById("t1");
      t1.value = (+t1.value + 1) > MONTHS.length - 1 ? val("t0") : +t1.value + 1;
      applyFilters();
    }, 320);
  });
  document.getElementById("reset").addEventListener("click", () => {
    document.getElementById("t0").value = 0;
    document.getElementById("t1").value = MONTHS.length - 1;
    document.getElementById("cc").value = 5;          // the search default
    document.getElementById("h0").value = 0;
    document.getElementById("h1").value = 23;
    document.getElementById("nmin").value = 0;
    document.querySelectorAll(".it").forEach(e => e.checked = true);
    document.getElementById("coverage-filter").value = "";
    document.getElementById("danger-only").checked = false;
    applyFilters();
  });
}

/* which site are we looking at? drives the downloaded markers */
function updateFocus() {
  if (map.getZoom() < 9) { FOCUS = null; return; }
  const c = map.getCenter();
  const near = map.queryRenderedFeatures(
    [[map.project(c).x - 160, map.project(c).y - 160],
     [map.project(c).x + 160, map.project(c).y + 160]],
    { layers: ["sites-pt"] });
  FOCUS = near.length ? { site_id: near[0].properties.site_id,
                          name: near[0].properties.name } : null;
}

/* ================= popups ================= */
function popups() {
  const show = (e, html) => new maplibregl.Popup({ closeButton: true, maxWidth: "330px" })
    .setLngLat(e.lngLat).setHTML(html).addTo(map);

  map.on("click", "sites-pt", e => {
    const p = e.features[0].properties;
    const label = { 0: "all components covered", 1: "partially covered",
                    2: "no imagery anywhere" }[p.status];
    const dl = DOWNLOADED[p.site_id];
    show(e, `<b>${esc(p.name)}</b><br>site ${esc(p.site_id)} · ${esc(p.category)}
      ${p.danger === true || p.danger === "true" ? " · <span style='color:#ff1d23'>in danger</span>" : ""}
      <br><br>${p.n_components} component(s), ${p.gap_components} with no imagery
      <br>${p.n_scenes.toLocaleString()} scenes<br><i>${label}</i>
      ${dl ? `<br><br><b style="color:${GREEN}">${dl.length} acquisition(s) downloaded</b>` : ""}
      <br><br><a href="${unescoUrl(p.site_id)}" target="_blank" rel="noopener">UNESCO site page ↗</a>`);
  });

  map.on("click", "components-pt", e => {
    const p = e.features[0].properties;
    show(e, `<b>${esc(p.name) || "(unnamed component)"}</b><br>${esc(p.ref)}
      <br><i>${esc(p.site_name)}</i><br><br>
      ${p.n_scenes} scenes · ${p.n_dates} distinct dates
      ${p.first ? `<br>${esc(p.first)} → ${esc(p.last)}` : "<br><span style='color:#ff1d23'>no imagery</span>"}
      <br><br><a href="${unescoUrl(p.site_id)}" target="_blank" rel="noopener">UNESCO site page ↗</a>`);
  });

  // every footprint under the cursor, not just the top one: that is the
  // whole point of drawing outlines instead of fills
  if (map.getLayer("footprints-line")) {
    const pick = e => {
      const pad = 6;
      const bbox = [[e.point.x - pad, e.point.y - pad], [e.point.x + pad, e.point.y + pad]];
      const layers = ["footprints-line"].concat(map.getLayer("footprints-hit") ? ["footprints-hit"] : []);
      const seen = new Set(), rows = [];
      for (const f of map.queryRenderedFeatures(bbox, { layers })) {
        const p = f.properties;
        const k = p.r + "|" + p.t + "|" + p.it + "|" + p.cc + "|" + p.h;
        if (seen.has(k)) continue;
        seen.add(k);
        rows.push(p);
      }
      if (!rows.length) return;
      rows.sort((a, b) => b.t - a.t);
      const name = { S: "SkySatScene", C: "SkySatCollect", P: "PelicanScene" };
      show(e, `<b>${rows.length} footprint(s) here</b>` +
        rows.slice(0, 12).map(p => `<div class="fp-row">${esc(name[p.it] || p.it)} ·
           <b>${fmt(p.t)}</b> · ${p.cc}% cloud · ${p.h}h local<br>
           <small>component ${esc(p.r)} · site ${esc(p.s)}</small></div>`).join("") +
        (rows.length > 12 ? `<div class="fp-row"><small>…and ${rows.length - 12} more</small></div>` : ""));
    };
    map.on("click", "footprints-line", pick);
    if (map.getLayer("footprints-hit")) map.on("click", "footprints-hit", pick);
  }

  ["sites-pt", "components-pt", "footprints-line", "footprints-hit"]
    .filter(l => map.getLayer(l)).forEach(l => {
      map.on("mouseenter", l, () => map.getCanvas().style.cursor = "pointer");
      map.on("mouseleave", l, () => map.getCanvas().style.cursor = "");
    });
}

/* ================= address search (Nominatim) ================= */
const GEOCODER = "https://nominatim.openstreetmap.org/search";

async function geocode(q) {
  const url = `${GEOCODER}?q=${encodeURIComponent(q)}&format=jsonv2&limit=8&addressdetails=0`;
  const r = await fetch(url, { headers: { "Accept-Language": "en" } });
  if (!r.ok) throw new Error("geocoder HTTP " + r.status);
  return r.json();
}

function wireSearch() {
  const box = document.getElementById("search");
  const list = document.getElementById("results");
  let hits = [], cursor = -1, timer = null, seq = 0;

  const render = (msg) => {
    if (msg) { list.innerHTML = `<div><small>${esc(msg)}</small></div>`;
               list.style.display = "block"; return; }
    list.innerHTML = hits.map((h, i) =>
      `<div class="${i === cursor ? "sel" : ""}" data-i="${i}">
         <b>${esc(h.name || h.display_name.split(",")[0])}</b><br>
         <small>${esc(h.display_name)}</small>
       </div>`).join("");
    list.style.display = hits.length ? "block" : "none";
  };

  const go = i => {
    const h = hits[i];
    if (!h) return;
    const bb = h.boundingbox;
    if (bb) map.fitBounds([[+bb[2], +bb[0]], [+bb[3], +bb[1]]], { padding: 60, maxZoom: 15 });
    else map.flyTo({ center: [+h.lon, +h.lat], zoom: 13 });
    box.value = h.display_name.split(",")[0];
    hits = []; render();
  };

  box.addEventListener("input", () => {
    clearTimeout(timer);
    const q = box.value.trim();
    if (q.length < 3) { hits = []; render(); return; }
    render("searching…");
    timer = setTimeout(async () => {          // Nominatim asks for <= 1 req/s
      const mine = ++seq;
      try {
        const res = await geocode(q);
        if (mine !== seq) return;
        hits = res; cursor = -1;
        render(res.length ? null : "no match");
      } catch (e) {
        if (mine === seq) render("search unavailable (offline?)");
      }
    }, 1000);
  });

  box.addEventListener("keydown", e => {
    if (!hits.length) return;
    if (e.key === "ArrowDown") { cursor = Math.min(cursor + 1, hits.length - 1); render(); e.preventDefault(); }
    else if (e.key === "ArrowUp") { cursor = Math.max(cursor - 1, 0); render(); e.preventDefault(); }
    else if (e.key === "Enter") { go(cursor < 0 ? 0 : cursor); e.preventDefault(); }
    else if (e.key === "Escape") { hits = []; render(); }
  });
  list.addEventListener("click", e => {
    const d = e.target.closest("[data-i]");
    if (d) go(+d.dataset.i);
  });
  document.addEventListener("click", e => {
    if (!e.target.closest("#search, #results")) { hits = []; render(); }
  });
}

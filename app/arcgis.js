// ArcGIS crossfilter: DuckDB-WASM aggregates app/points.parquet for the SVG charts;
// a ParquetLayer draws the same file, with brushes as layerView.filter and hover as layerView.featureEffect.
import * as duckdb from "https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.33.1-dev114.0/+esm";

const url = new URL("./points.parquet", location.href).href;
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const VIRIDIS = ["#440154", "#46327e", "#365c8d", "#277f8e", "#1fa187", "#4ac16d", "#a0da39", "#fde725"];
// Chart layout (px): hour bars on top, 7 x 24 heatmap, day bars on its right.
const L = 34, CW = 18, CH = 24, TOP_H = 64, HY = 72, DX = L + 24 * CW + 8, DW = 80;
const svg = document.getElementById("charts");
const status = document.getElementById("status");

async function openDb() {
  const bundle = await duckdb.selectBundle(duckdb.getJsDelivrBundles());
  const workerUrl = URL.createObjectURL(new Blob([`importScripts("${bundle.mainWorker}");`], { type: "text/javascript" }));
  const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), new Worker(workerUrl));
  await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
  URL.revokeObjectURL(workerUrl);
  const conn = await db.connect();
  await conn.query(`CREATE TABLE pts AS SELECT * FROM '${url}'`);
  return conn;
}

const t0 = performance.now();
const [conn, [Basemap, TileLayer, ParquetLayer, ParquetFilesData, webMercatorUtils, reactiveUtils]] = await Promise.all([
  openDb(),
  $arcgis.import([
    "@arcgis/core/Basemap.js",
    "@arcgis/core/layers/TileLayer.js",
    "@arcgis/core/layers/ParquetLayer.js",
    "@arcgis/core/layers/support/ParquetFilesData.js",
    "@arcgis/core/geometry/support/webMercatorUtils.js",
    "@arcgis/core/core/reactiveUtils.js",
  ]),
]);
const loadSec = ((performance.now() - t0) / 1000).toFixed(1);
const query = async (sql) => (await conn.query(sql)).toArray();

// Crossfilter state. hour and dow are inclusive [lo, hi]; bbox is [xmin, ymin, xmax, ymax] in degrees.
const f = { hour: null, dow: null, bbox: null };
const clause = (k) => f[k] && `${k} BETWEEN ${f[k][0]} AND ${f[k][1]}`;
function where(skip) {
  // Each bar chart ignores its own brush, so it still shows what you can select.
  const w = ["hour", "dow"].filter((k) => k !== skip).map(clause);
  const b = f.bbox;
  if (b) w.push(`lat BETWEEN ${b[1]} AND ${b[3]}` + (b[0] > -180 || b[2] < 180 ? ` AND lon BETWEEN ${b[0]} AND ${b[2]}` : ""));
  const parts = w.filter(Boolean);
  return parts.length ? `WHERE ${parts.join(" AND ")}` : "";
}

function viridis(t) {
  const x = Math.max(0, Math.min(1, t)) * (VIRIDIS.length - 1), i = Math.min(Math.floor(x), VIRIDIS.length - 2);
  const [a, b] = [VIRIDIS[i], VIRIDIS[i + 1]].map((c) => [1, 3, 5].map((j) => parseInt(c.slice(j, j + 2), 16)));
  return `rgb(${a.map((v, j) => Math.round(v + (b[j] - v) * (x - i))).join(",")})`;
}
const inRange = (r, v) => !r || (v >= r[0] && v <= r[1]);

let data = { hours: [], days: [], cells: [] }, hot = null, drag = null;
function draw() {
  const { hours, days, cells } = data;
  const mh = Math.max(1, ...hours.map((r) => r.v)), md = Math.max(1, ...days.map((r) => r.v)), mc = Math.max(1, ...cells.map((r) => r.v));
  const mc0 = Math.min(mc, ...cells.map((r) => r.v)); // color spans min..max, like the Mosaic heatmap
  const hourSel = drag?.key === "hour" ? drag.range : f.hour, dowSel = drag?.key === "dow" ? drag.range : f.dow;
  const s = [];
  for (const { k, v } of hours) {
    const h = (v / mh) * TOP_H;
    s.push(`<rect class="bar${inRange(hourSel, k) ? "" : " out"}" x="${L + k * CW + 1}" y="${TOP_H - h}" width="${CW - 2}" height="${h}"><title>${k}:00 ${v.toLocaleString()} pings</title></rect>`);
  }
  for (const { k, v } of days) {
    s.push(`<rect class="bar${inRange(dowSel, k) ? "" : " out"}" x="${DX}" y="${HY + (k - 1) * CH + 1}" width="${(v / md) * DW}" height="${CH - 2}"><title>${DAYS[k - 1]} ${v.toLocaleString()} pings</title></rect>`);
  }
  for (const { d, h, v } of cells) {
    const isHot = hot && hot[0] === d && hot[1] === h;
    s.push(`<rect class="cell${isHot ? " hot" : ""}" x="${L + h * CW + 0.5}" y="${HY + (d - 1) * CH + 0.5}" width="${CW - 1}" height="${CH - 1}" fill="${viridis((v - mc0) / (mc - mc0 || 1))}"><title>${DAYS[d - 1]} ${h}:00 ${v.toLocaleString()} pings</title></rect>`);
  }
  DAYS.forEach((name, i) => s.push(`<text x="${L - 4}" y="${HY + i * CH + CH / 2 + 3}" text-anchor="end">${name}</text>`));
  for (let h = 0; h < 24; h += 3) s.push(`<text x="${L + h * CW + CW / 2}" y="${HY + 7 * CH + 12}" text-anchor="middle">${h}</text>`);
  s.push(`<text x="${L + 12 * CW}" y="${HY + 7 * CH + 26}" text-anchor="middle">Hour (UTC)</text>`);
  s.push(`<text x="${L - 4}" y="10" text-anchor="end">Pings</text>`);
  if (hourSel) s.push(`<rect class="sel" x="${L + hourSel[0] * CW}" y="0" width="${(hourSel[1] - hourSel[0] + 1) * CW}" height="${TOP_H}"/>`);
  if (dowSel) s.push(`<rect class="sel" x="${DX}" y="${HY + (dowSel[0] - 1) * CH}" width="${DW}" height="${(dowSel[1] - dowSel[0] + 1) * CH}"/>`);
  svg.innerHTML = s.join("");
}

let seq = 0;
async function refresh() {
  const my = ++seq, t = performance.now();
  const [hours, days, cells] = await Promise.all([
    query(`SELECT hour AS k, sum(n)::DOUBLE AS v FROM pts ${where("hour")} GROUP BY 1`),
    query(`SELECT dow AS k, sum(n)::DOUBLE AS v FROM pts ${where("dow")} GROUP BY 1`),
    query(`SELECT dow AS d, hour AS h, sum(n)::DOUBLE AS v FROM pts ${where()} GROUP BY 1, 2`),
  ]);
  if (my !== seq) return; // a newer refresh started; drop this stale result
  data = { hours, days, cells };
  draw();
  const total = cells.reduce((a, r) => a + r.v, 0);
  status.textContent = `${total.toLocaleString()} pings selected · loaded in ${loadSec} s · 3 queries in ${Math.round(performance.now() - t)} ms`;
}

// Map: same file, read by ArcGIS from its lon/lat columns.
const layer = new ParquetLayer({
  data: new ParquetFilesData({ urls: [url] }),
  geometryEncoding: { type: "location", xField: "lon", yField: "lat" },
  geometryType: "point",
  spatialReference: { wkid: 4326 },
  title: "AIS pings per H3 cell, day and hour",
  renderer: {
    type: "simple",
    symbol: { type: "simple-marker", size: 2.5, color: VIRIDIS[7], outline: { width: 0 } },
    visualVariables: [{
      type: "color", field: "n",
      stops: [1, 10, 100, 1000, 10000].map((value, i) => ({ value, color: VIRIDIS[1 + i * 1.5 | 0] })),
    }],
  },
});
const mapEl = document.querySelector("arcgis-map");
// Key-free Esri tile service; the arcgis/* basemap styles need an API key.
mapEl.basemap = new Basemap({
  baseLayers: [new TileLayer({ url: "https://services.arcgisonline.com/arcgis/rest/services/Canvas/World_Dark_Gray_Base/MapServer" })],
});
await mapEl.viewOnReady();
mapEl.map.add(layer);
const view = mapEl.view;
const lv = await view.whenLayerView(layer);

function applyBrushes() {
  const w = ["hour", "dow"].map(clause).filter(Boolean).join(" AND ");
  lv.filter = w ? { where: w } : null;
  refresh();
}

let frame = 0;
function setHover(cell) {
  if (String(cell) === String(hot)) return;
  hot = cell;
  draw();
  cancelAnimationFrame(frame); // at most one featureEffect change per frame
  frame = requestAnimationFrame(() => {
    lv.featureEffect = hot
      ? { filter: { where: `dow = ${hot[0]} AND hour = ${hot[1]}` }, includedEffect: "bloom(1.5, 0.5px, 0.1)", excludedEffect: "opacity(10%)" }
      : null;
  });
}

// Pointer -> chart part. Bars: drag to brush, click to clear. Heatmap: hover.
function locate(e) {
  const r = svg.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
  const h = Math.floor((x - L) / CW), d = Math.floor((y - HY) / CH) + 1;
  if (h >= 0 && h < 24 && y >= 0 && y < TOP_H) return { key: "hour", v: h };
  if (x >= DX && x <= DX + DW && d >= 1 && d <= 7) return { key: "dow", v: d };
  if (h >= 0 && h < 24 && d >= 1 && d <= 7) return { key: "cell", v: [d, h] };
  return null;
}
svg.addEventListener("pointerdown", (e) => {
  const p = locate(e);
  if (!p || p.key === "cell") return;
  drag = { key: p.key, start: p.v, range: [p.v, p.v], moved: false };
  svg.setPointerCapture(e.pointerId);
});
svg.addEventListener("pointermove", (e) => {
  const p = locate(e);
  if (drag) {
    const range = p?.key === drag.key && [Math.min(drag.start, p.v), Math.max(drag.start, p.v)];
    if (range && String(range) !== String(drag.range)) {
      drag.range = range;
      drag.moved = true;
      draw();
    }
    return;
  }
  setHover(p?.key === "cell" ? p.v : null);
});
svg.addEventListener("pointerup", () => {
  if (!drag) return;
  f[drag.key] = drag.moved ? drag.range : null;
  drag = null;
  applyBrushes();
});
svg.addEventListener("pointerleave", () => drag || setHover(null));

// Map extent -> chart filter, once the view stops moving.
reactiveUtils.watch(() => view.stationary && view.extent, (ext) => {
  if (!ext) return;
  const g = webMercatorUtils.webMercatorToGeographic(ext, false);
  const wide = g.xmax - g.xmin >= 360 || g.xmin > g.xmax; // whole world, or normalized across the antimeridian
  f.bbox = [wide ? -180 : g.xmin, g.ymin, wide ? 180 : g.xmax, g.ymax].map((v) => +v.toFixed(4));
  refresh();
}, { initial: true });

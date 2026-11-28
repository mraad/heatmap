// Mosaic vgplot crossfilter over app/points.parquet; every aggregate runs in DuckDB-WASM.
import * as vg from "https://cdn.jsdelivr.net/npm/@uwdata/vgplot@0.35.1/+esm";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const W = 640, H = 230, GRAY = "#9E9E9E";
const LOG_PINGS = vg.sql`ln(1 + sum(n))`;
const status = document.getElementById("status");

const t0 = performance.now();
vg.coordinator().databaseConnector(vg.wasmConnector());
const url = new URL("./points.parquet", location.href).href;
await vg.coordinator().exec(
  `CREATE TABLE pts AS SELECT lon, lat, dow, hour, n, ['${DAYS.join("','")}'][dow] AS day FROM '${url}'`
);
const [{ rows, pings }] = (await vg.coordinator().query("SELECT count(*)::INT AS rows, sum(n)::BIGINT AS pings FROM pts")).toArray();

const brush = vg.Selection.crossfilter(); // hour range, day range, map box
// Hovered (day, hour). Not {empty: true}: a raster over 0 rows throws in vgplot 0.35.1, so the map hides the layer instead.
const hover = vg.Selection.intersect();
// Bars use linear scales (interval brushes need invert(); band scales have none): hour h spans [h, h+1].

const top = vg.plot(
  vg.rectY(vg.from("pts", { filterBy: brush }), { x1: "hour", x2: vg.sql`hour + 1`, y: vg.sum("n"), fill: GRAY, inset: 0.5 }),
  vg.intervalX({ as: brush, field: "hour" }),
  vg.xDomain([0, 24]), vg.xAxis(null), vg.yLabel("Pings"), vg.yTickFormat("~s"),
  vg.width(W), vg.height(90), vg.marginLeft(60), vg.marginRight(0)
);
const heat = vg.plot(
  vg.cell(vg.from("pts", { filterBy: brush }), { x: "hour", y: "day", fill: vg.sum("n"), inset: 0.5 }),
  vg.xDomain([...Array(24).keys()]), vg.yDomain(DAYS), vg.xPadding(0), vg.yPadding(0), vg.marginRight(0), vg.xLabel("Hour (UTC)"), vg.yLabel(null),
  vg.colorScheme("viridis"), vg.colorScale("linear"),
  vg.width(W), vg.height(H), vg.marginLeft(60)
);
const right = vg.plot(
  vg.rectX(vg.from("pts", { filterBy: brush }), { x: vg.sum("n"), y1: "dow", y2: vg.sql`dow + 1`, fill: GRAY, inset: 0.5 }),
  vg.intervalY({ as: brush, field: "dow" }),
  vg.yDomain([1, 8]), vg.yReverse(true), vg.yAxis(null), vg.xLabel("Pings"), vg.xTickFormat("s"),
  vg.width(140), vg.height(H), vg.marginLeft(4)
);
// Equirectangular lon/lat raster of US waters; the few Guam and junk positions fall outside the domain.
const map = vg.plot(
  // Opacity = ln(1 + pings) per pixel: linear density shows only the ports. A color fill would also paint empty bins.
  vg.raster(vg.from("pts", { filterBy: brush }), { x: "lon", y: "lat", fill: "#4f7fcf", fillOpacity: LOG_PINGS, pixelSize: 2 }),
  vg.intervalXY({ as: brush }),
  vg.raster(vg.from("pts", { filterBy: hover }), { x: "lon", y: "lat", fill: "#e8113a", fillOpacity: LOG_PINGS, pixelSize: 2 }),
  vg.xDomain([-180, -64]), vg.yDomain([16, 72]),
  vg.xLabel("Longitude"), vg.yLabel("Latitude"),
  vg.width(W + 140), vg.height(420), vg.marginLeft(60)
);

// Hover: vgplot's nearest interactors need invert(), which the heatmap's band scales lack, so map the pointer to a cell here.
const svg = heat.querySelector("svg") ?? heat;
svg.addEventListener("pointermove", (e) => {
  const r = svg.getBoundingClientRect(), left = 60, width = W - left, top = 20, height = H - top - 30;
  const h = Math.floor(((e.clientX - r.left - left) / width) * 24), d = Math.floor(((e.clientY - r.top - top) / height) * 7);
  const inside = h >= 0 && h < 24 && d >= 0 && d < 7;
  const value = inside ? [DAYS[d], h] : null;
  if (String(value) === String(hover.value)) return;
  hover.update({ source: svg, clients: new Set(), value,
    predicate: inside ? vg.and(vg.eq("day", vg.literal(DAYS[d])), vg.eq("hour", vg.literal(h))) : null });
});
svg.addEventListener("pointerleave", () => hover.update({ source: svg, clients: new Set(), value: null, predicate: null }));
hover.addEventListener("value", (v) => map.classList.toggle("hovering", v != null));

document.getElementById("view").replaceChildren(
  vg.vconcat(top, vg.hconcat(heat, right), vg.vspace(16), map)
);
status.textContent = `${rows.toLocaleString()} rows (${Number(pings).toLocaleString()} pings) in ${((performance.now() - t0) / 1000).toFixed(1)} s`;

const [[Basemap, TileLayer, ParquetLayer, ParquetFilesData], meta] = await Promise.all([
  $arcgis.import([
    "@arcgis/core/Basemap.js",
    "@arcgis/core/layers/TileLayer.js",
    "@arcgis/core/layers/ParquetLayer.js",
    "@arcgis/core/layers/support/ParquetFilesData.js",
  ]),
  fetch("./meta.json").then((r) => r.json()),
]);
const fmt = (n) => n.toLocaleString("en-US");

// Quantile class breaks from build_h3.py, so each color holds about the same number of cells.
const edges = [meta.min, ...meta.breaks, Infinity];
const classBreakInfos = meta.colors.map((color, i) => ({
  minValue: edges[i],
  maxValue: edges[i + 1],
  label: i === meta.colors.length - 1 ? `≥ ${fmt(edges[i])}` : `${fmt(edges[i])} – ${fmt(edges[i + 1])}`,
  symbol: { type: "simple-fill", color, outline: { color: [0, 0, 0, 0.25], width: 0.25 } },
}));

// Set the WKB encoding explicitly: with auto-detection from the GeoParquet metadata (SDK 5.2.9),
// the layer reports polygons but every feature geometry is null and nothing draws.
const cells = new ParquetLayer({
  data: new ParquetFilesData({ urls: [new URL("./cells.parquet", location.href).href] }),
  geometryEncoding: { type: "wkb", field: "geometry" },
  geometryType: "polygon",
  spatialReference: { wkid: 4326 },
  title: `AIS pings per H3 cell (res ${meta.resolution})`,
  opacity: 0.85,
  renderer: { type: "class-breaks", field: "pings", classBreakInfos },
  popupTemplate: {
    title: "H3 {h3}",
    content: [{
      type: "fields",
      fieldInfos: [
        { fieldName: "pings", label: "AIS pings", format: { digitSeparator: true, places: 0 } },
        { fieldName: "vessels", label: "Distinct vessels (MMSI)", format: { digitSeparator: true, places: 0 } },
      ],
    }],
  },
});

const mapEl = document.querySelector("arcgis-map");
// Key-free Esri tile service; the arcgis/* basemap styles need an API key.
mapEl.basemap = new Basemap({
  baseLayers: [new TileLayer({ url: "https://services.arcgisonline.com/arcgis/rest/services/Canvas/World_Dark_Gray_Base/MapServer" })],
});
await mapEl.viewOnReady();
mapEl.map.add(cells);

const [d0, d1] = meta.dates;
document.getElementById("info").innerHTML = `
  <h1>AIS pings, ${d0 === d1 ? d0 : `${d0} to ${d1}`} (UTC)</h1>
  <p>${fmt(meta.pings)} pings · ${fmt(meta.vessels)} vessels · ${fmt(meta.cells)} cells</p>
  <p>H3 resolution <b>${meta.resolution}</b> maximizes the MAUP score:
  count variety × pattern preservation.</p>
  <table>${meta.scores.map((s) => `<tr${s.r === meta.resolution ? ' class="best"' : ""}>
    <td>res ${s.r}</td><td>${fmt(s.cells)} cells</td><td>score ${s.S.toFixed(2)}</td></tr>`).join("")}</table>`;

# AIS heatmap and H3 map

This project makes five web views of AIS vessel pings. A landing page (`app/index.html`) links to each view:

1. A web map of pings per H3 cell (`app/map.html`).
2. A day-of-week × hour heatmap with marginal bar charts (`app/heatmap.html`).
3. A crossfilter app made with Mosaic (`app/mosaic.html`).
4. A crossfilter app made with the ArcGIS Maps SDK (`app/arcgis.html`).
5. A turn-based strategy-game map of the week (`app/game.html`).

DuckDB reads the source CSV files. Python scripts make the outputs. The maps use the ArcGIS Maps SDK for JavaScript 5.2. The crossfilter apps run DuckDB-WASM in the browser.

<img src="docs/images/map-overview.png" alt="Web map: AIS pings per H3 cell, resolution 6, United States waters" width="720">

---

## 1. Terms

This document uses these terms. Each term has one meaning only.

| Term | Meaning |
|---|---|
| Ping | One row in the AIS CSV file. One ping is one vessel position at one time. |
| Vessel | One unique `MMSI` value. |
| H3 | A global grid of hexagons. Each hexagon has a 64-bit index. |
| Cell | One H3 hexagon. |
| Resolution | The H3 cell size, 0 (largest) to 15 (smallest). Each resolution step divides one cell into about 7 child cells. |
| Reference grid | H3 resolution 11 (`REF`). The edge length is about 29 m. The scripts use it as the fine grid. |
| MAUP | Modifiable Areal Unit Problem. Results change when the cell size changes. |
| Slice | One H3 cell for one day of the week and one hour. The crossfilter apps use slices. |
| Crossfilter | Linked charts. A selection in one chart filters the data of the other charts. |
| DuckDB-WASM | DuckDB compiled to WebAssembly. It runs SQL in the browser. |
| GeoParquet | A Parquet file with a geometry column in WKB and a `geo` metadata key. |

---

## 2. Requirements

| Item | Version or note |
|---|---|
| `uv` | Runs the Python scripts. Each script declares its dependencies in a PEP 723 header. |
| Python | 3.11 or later. |
| DuckDB (Python) | Installed by `uv`. The build script installs the `h3` (community) and `spatial` extensions. |
| Web browser | A current browser with WebGL. The map loads the SDK from `https://js.arcgis.com/5.2/`. |
| Network | The browser needs internet access for the SDK, the basemap, the Vega scripts, Mosaic, and DuckDB-WASM (jsDelivr CDN). |
| Data folder | A folder with the AIS CSV files, about 4.7 GB for one week. Set `AIS_DIR` to this folder, or use `data/` in the project folder (section 3.2). Only the build scripts need it. The web views use the committed outputs. |

The workspace `python3` does not have `duckdb` or `altair`. Do not run the scripts with `python3`. Use `uv run`.

---

## 3. Source data

| Property | Value |
|---|---|
| Location | `$AIS_DIR/AIS_*.csv`. If `AIS_DIR` is not set, the location is `data/AIS_*.csv` in the project folder. `build_h3.py` sets `SRC`. The other scripts import it. |
| Files now | `AIS_2020_01_01.csv` to `AIS_2020_01_07.csv`. Seven files, 4.7 GB in total. |
| Pings | 48,734,843 |
| Vessels | 20,234 |
| Dates | 2020-01-01 (Wednesday) to 2020-01-07 (Tuesday). Each day of the week has data. |
| Time zone | UTC (`BaseDateTime`) |
| Columns used | `MMSI`, `BaseDateTime`, `LAT`, `LON` |
| Extent | US waters: Atlantic, Gulf of Mexico, Pacific, Great Lakes, Mississippi River, Alaska, Hawaii, Puerto Rico. Some pings are near Guam (longitude 145 to 152). Some positions are far outside US waters (latitude −13, near 0, and 89). These positions are valid numbers. The scripts keep them. |

The scripts read the files with a glob. To add more days, put more `AIS_*.csv` files in the folder. You do not change the code.

AIS uses latitude 91 and longitude 181 for "position not available". `build_h3.py` removes pings with a latitude outside −90 to 90, a longitude outside −180 to 180, or no position. The script prints the number of removed pings. The heatmap does not use positions. Thus, `heatmap_marginals.py` keeps all pings.

### 3.1 Data source

The CSV files come from the NOAA / BOEM MarineCadastre archive. The data is free. It covers US waters.

| Item | Value |
|---|---|
| Archive folder | `https://coast.noaa.gov/htdata/CMSP/AISDataHandler/<year>/` |
| File name | `AIS_YYYY_MM_DD.zip`. One zip file per day. The zip holds one CSV file. |
| File size | About 250 MB (zip). About 700 MB (CSV). |
| Years with this format | 2015 to 2024. The years 2009 to 2014 use a different layout (monthly files per UTM zone). The scripts do not read that layout. |
| Overview page | `https://hub.marinecadastre.gov/pages/vesseltraffic` |

### 3.2 Procedure: get the data

You need about 4.7 GB of free disk space, `curl`, `unzip`, and `zsh` (macOS has them).

1. Open a terminal in the project folder.
2. Select the data folder. Do one of these:
   - Use the default folder `data/` in the project folder. Do nothing. Git ignores `data/`.
   - Use a different folder. Run `export AIS_DIR=/path/to/AIS`.
3. Run `zsh fetch_ais_week.sh`.
4. Wait for the line `DONE`. The download takes some minutes. The speed of your network controls the time.
5. Run the build scripts in the same terminal, so that they use the same `AIS_DIR`.

Example with a different folder:

```
export AIS_DIR=/Volumes/Data/AIS
zsh fetch_ais_week.sh
uv run heatmap_marginals.py
uv run build_h3.py
uv run build_points.py
```

To download a day by hand:

1. Open `https://coast.noaa.gov/htdata/CMSP/AISDataHandler/2020/` in a web browser.
2. Download `AIS_2020_01_01.zip`.
3. Extract `AIS_2020_01_01.csv` into the data folder.
4. Do steps 2 and 3 again for each day.

The script does not overwrite files. Thus, you can stop it and start it again.

The script does these steps for each day from 2020-01-01 to 2020-01-07:

1. It skips the day if the CSV file is already in the data folder.
2. It downloads the zip file. It tries again up to 5 times if the download fails.
3. It extracts the CSV file into the data folder.
4. It deletes the zip file.
5. It compares the CSV header with the expected header. It stops if the header is different.

To get other days, change the dates in `fetch_ais_week.sh`.

The build loads all pings into memory. One week of CSV files is 4.7 GB on disk.

---

## 4. Heatmap

### 4.1 Procedure: make the heatmap

1. Open a terminal in the project folder.
2. Run `uv run heatmap_marginals.py`.
3. Read the day totals and the hour totals in the output.
4. Start `serve.py` (section 8.1).
5. Open `http://localhost:8765/heatmap.html` in a web browser.

The script writes `app/heatmap.html`. The working folder has no effect on the output path.

### 4.2 What the script does

1. DuckDB reads the CSV files one time into table `t`.
2. A SQL query counts pings per cell of the day × hour grid. The day is `isodow(BaseDateTime)` (1 = Monday, 7 = Sunday). The hour is `hour(BaseDateTime)` (0 to 23).
3. The script prints the day totals and the hour totals.
4. The script asserts that each set of totals is equal to the total ping count.
5. Altair makes the chart.
6. The script adds an inline SVG favicon to the HTML head and a `← Home` link to the body. Then it saves the HTML file.

Run time for one week of data is about 2 seconds.

### 4.3 Output

<img src="docs/images/heatmap.png" alt="Heatmap: pings per day of week and hour, with marginal bars" width="720">

| Part | Specification |
|---|---|
| Center | `mark_rect`. X axis is `hour:O`. Y axis is the day. Color scheme is `viridis`. |
| Top | Bar chart of pings per hour. |
| Right | Horizontal bar chart of pings per day. |
| Layout | `alt.vconcat(top, alt.hconcat(heat, right))`. The top chart has the heatmap width. The right chart has the heatmap height. |
| Bar color | `#9E9E9E` for both marginal charts. |
| Day order | Monday to Sunday (fixed domain `DAYS`). The order is not alphabetical. |

The source data has seven days (2020-01-01 to 2020-01-07). Thus, each row of the heatmap has data. Each row shows one date only.

Monday (2020-01-06) has low counts at 13:00, 22:00, and 23:00 UTC. The source files have fewer pings at these hours.

The hourly counts are almost equal (1,952,543 to 2,106,562). The viridis scale stretches this small range across all colors. Small differences look large.

---

## 5. H3 map data

### 5.1 Procedure: make the map data

1. Open a terminal in the project folder.
2. Run `uv run build_h3.py`.
3. Read the score table in the output.
4. Make sure that the output shows `wrote .../app/cells.parquet`.

Run time for one week of data is about 5 seconds.

The script writes two files:

| File | Content |
|---|---|
| `app/cells.parquet` | GeoParquet. One row per cell. Size is about 5.3 MB (96,307 cells). |
| `app/meta.json` | Resolution, totals, date range, class breaks, colors, and the score table. |

### 5.2 Data flow

```mermaid
flowchart LR
  CSV["AIS_*.csv<br/>48.7 M pings"] --> P["table p<br/>MMSI, LAT, LON, BaseDateTime"]
  P --> Q["table q<br/>res-11 cell, MMSI, count"]
  Q --> F["table f<br/>res-11 cell, count"]
  F --> G["table g<br/>parent cells, res 2..9"]
  G --> S["score per resolution<br/>V, P, Score"]
  S --> R["chosen resolution"]
  Q --> C["table cells<br/>h3, pings, vessels, geometry"]
  R --> C
  C --> GP["app/cells.parquet"]
  S --> M["app/meta.json"]
```

1. DuckDB reads the CSV files one time into table `p`. The script removes pings with no valid position.
2. The script calculates the reference cell (resolution 11) of each ping one time. Table `q` keeps the reference cell, the `MMSI`, and the ping count.
3. Table `f` keeps the ping count per reference cell.
4. Table `g` keeps the ping count per parent cell for each candidate resolution (2 to 9). The parent comes from `h3_cell_to_parent`.
5. The script calculates the score of each candidate resolution (section 6).
6. The script selects the resolution with the highest score.
7. Table `cells` keeps one row per cell at the selected resolution: the H3 index, the pings, the vessels, and the polygon.
8. DuckDB writes table `cells` to `app/cells.parquet`.

### 5.3 Cell assignment

The script puts a ping in the parent of its reference cell. It does not hash the ping again at the selected resolution.

Reason: H3 child cells do not fill their parent cell exactly. For the 2020-01-01 data, a direct hash at resolution 6 gives 37,298 cells. The parent method gives 38,314 cells. The score uses the parent method. The map must use the same method. Thus, the map cell count is equal to the cell count in the score table.

The position error of this method is less than one reference cell (about 29 m).

---

## 6. Resolution selection (MAUP)

### 6.1 Problem

The cell size changes the pattern on the map:

- Large cells hide detail. The map becomes smooth.
- Small cells hold very few pings. Most cells show 1 ping. The counts do not show a pattern.

The script calculates an evaluation score for each candidate resolution. The score balances two metrics.

### 6.2 Metric V: point count variety

V shows how much the cell counts vary. V favors large cells.

1. Put each cell count `n` in a log2 class: `floor(log2(n))`.
2. Calculate the Shannon entropy of the class distribution. DuckDB function: `entropy()`.
3. Divide the entropy by `log2(K)`. `K` is the number of log2 classes at the coarsest candidate.

V is 0 when all cells have the same class. V is near 1 when the cells spread equally across all classes. The same `K` applies to all resolutions. Thus, the V values are comparable.

V does not count empty cells. The number of empty cells depends on the area around the data. That area has no fixed size.

### 6.3 Metric P: pattern preservation

P shows how much fine detail a resolution keeps. P favors small cells.

The reference grid is resolution 11. Replace each reference cell count with the mean count of its parent cell. P is the part of the sum of squares that stays:

```
P(r) = Σ n_r²  /  ( 7^(11 − r) · Σ n_11² )
```

- `n_r` is the ping count of a cell at resolution `r`.
- `n_11` is the ping count of a reference cell.
- `7^(11 − r)` is the number of reference cells in one cell at resolution `r`.

P is 1 at resolution 11. P decreases by about 7 times for each coarser resolution. The script uses `log10(P)`.

The 12 H3 pentagons have 6 children, not 7. The formula ignores this. The pentagons are in open ocean. The error is very small.

### 6.4 Score

1. Scale V to 0–1 across the candidates (min-max). The result is `Vn`.
2. Scale `log10(P)` to 0–1 across the candidates (min-max). The result is `Pn`.
3. Calculate `Score = Vn × Pn`.
4. Select the resolution with the highest score.

The product is 0 at the two ends of the range. Thus, a high score needs a balance of the two metrics.

<img src="docs/images/maup-score.png" alt="Chart: Vn decreases and Pn increases with resolution; the score peaks at resolution 6" width="640">

### 6.5 Result (2020-01-01 to 2020-01-07)

| Res | Cells | V | log10 P | Vn | Pn | Score |
|---|---|---|---|---|---|---|
| 2 | 388 | 0.944 | −4.68 | 1.00 | 0.00 | 0.000 |
| 3 | 1,477 | 0.921 | −4.16 | 0.96 | 0.15 | 0.142 |
| 4 | 5,976 | 0.875 | −3.68 | 0.89 | 0.28 | 0.251 |
| 5 | 24,469 | 0.806 | −3.24 | 0.77 | 0.41 | 0.316 |
| **6** | **96,307** | **0.718** | **−2.72** | **0.63** | **0.56** | **0.352** |
| 7 | 357,136 | 0.612 | −2.22 | 0.46 | 0.70 | 0.319 |
| 8 | 1,162,998 | 0.477 | −1.70 | 0.24 | 0.84 | 0.203 |
| 9 | 2,702,695 | 0.329 | −1.15 | 0.00 | 1.00 | 0.000 |

The 2020-01-01 data alone also gives resolution 6 (score 0.324, 38,314 cells).

The script selects resolution 6. A resolution-6 cell has an area of about 36 km².

### 6.6 Limits of the score

- Min-max scaling uses the candidate range (`RES = range(2, 10)`). A different range can change the selected resolution.
- The scores of resolutions 5 and 7 are near the score of resolution 6 (difference 0.03 to 0.04).
- If each cell has 1 ping at all resolutions, V has no value. The script stops with this message: `Every cell holds 1 ping at every candidate resolution, so count variety is undefined. Use more data.`

---

## 7. GeoParquet file

### 7.1 Schema

| Column | Parquet type | Content |
|---|---|---|
| `h3` | `BYTE_ARRAY` (String) | H3 index as a hexadecimal string, for example `86446cc57ffffff`. |
| `pings` | `INT32` | Ping count in the cell. |
| `vessels` | `INT32` | Number of different `MMSI` values in the cell. |
| `geometry` | `BYTE_ARRAY` | Cell polygon as ISO WKB, little-endian, longitude/latitude (WGS84). |

The file has this `geo` metadata (GeoParquet 1.0.0):

```json
{"version":"1.0.0","primary_column":"geometry",
 "columns":{"geometry":{"encoding":"WKB","geometry_types":["Polygon"],
 "bbox":[-179.5913,-12.9996,152.4226,88.9517]}}}
```

### 7.2 How the script writes the file

1. The script reads the cell boundary as WKT: `h3_cell_to_boundary_wkt`.
2. The function `ring()` moves the points of a cell that crosses the antimeridian. It adds 360 to each negative longitude. Thus, the cell stays one piece.
3. The function `ring()` rounds each coordinate to 4 decimals (about 11 m).
4. DuckDB `spatial` converts the WKT to a `GEOMETRY` value: `ST_GeomFromText`.
5. DuckDB writes the file: `COPY cells TO 'app/cells.parquet' (FORMAT parquet, COMPRESSION gzip)`.

DuckDB `spatial` writes the WKB column and the `geo` metadata. The script does not write the metadata itself.

### 7.3 Compression

Sizes for the 2020-01-01 data (38,314 cells):

| Codec | File size | ArcGIS `ParquetLayer` |
|---|---|---|
| zstd | 1.9 MB | Not supported |
| gzip | 2.1 MB | Supported (used) |
| snappy | 3.2 MB | Supported |

For comparison, the same cells as GeoJSON were 9.6 MB. All sizes in this table are MiB.

---

## 8. Web map

### 8.1 Procedure: start the web map

1. Open a terminal in the project folder.
2. Run `python3 serve.py`.
3. Open `http://localhost:8765/` in a web browser. The landing page opens.
4. Click `H3 map (traditional)`.
5. Push `Ctrl+C` in the terminal to stop the server.

Do not open the files in `app/` from the file system. The browser does not load module scripts from `file://`.

Do not use `python3 -m http.server`. That server ignores HTTP Range requests. `ParquetLayer` reads the file with Range requests. With `http.server`, the layer stops with `Failed to parse file`.

`serve.py` uses the Python standard library only. It adds Range support (`206 Partial Content`) to `http.server`. It also sends `Cache-Control: no-cache` with each file. Thus, after a rebuild, the browser does not show an old `meta.json` with the new cells. DuckDB-WASM also reads `points.parquet` with Range requests. To use a different port, run `python3 serve.py 9000`.

### 8.2 Map components

<img src="docs/images/map-popup.png" alt="Web map zoomed to Houston and Galveston, with an open cell popup" width="720">

| Component | Content |
|---|---|
| Basemap | Esri `Canvas/World_Dark_Gray_Base` tile service. This service does not need an API key. The `arcgis/*` basemap styles need an API key. |
| Cell layer | `ParquetLayer` with `app/cells.parquet`. Opacity 0.85. |
| Renderer | `class-breaks` on field `pings`. Eight quantile classes from `meta.json`. Each class holds about the same number of cells. Colors are viridis. |
| Popup | Title is the H3 index. Fields are `AIS pings` and `Distinct vessels (MMSI)`. |
| Info panel (top right) | Date range, totals, selected resolution, and the score of each candidate resolution. The selected resolution is yellow. |
| Legend (bottom right) | Class ranges of the renderer. |
| Zoom (top left) | Zoom in and zoom out buttons. |

### 8.3 Load sequence (`app/main.js`)

1. The script loads the SDK modules and `meta.json` at the same time (`Promise.all`).
2. The script makes the class breaks from `meta.min`, `meta.breaks`, and `meta.colors`.
3. The script makes the `ParquetLayer`.
4. The script sets the basemap.
5. The script waits for the view (`viewOnReady`).
6. The script adds the layer to the map.
7. The script writes the info panel.

### 8.4 `ParquetLayer` settings

```js
new ParquetLayer({
  data: new ParquetFilesData({ urls: [new URL("./cells.parquet", location.href).href] }),
  geometryEncoding: { type: "wkb", field: "geometry" },
  geometryType: "polygon",
  spatialReference: { wkid: 4326 },
  ...
});
```

Set the WKB encoding explicitly. With automatic detection from the `geo` metadata (SDK 5.2.9), the layer reports the polygon type, but the geometry of each feature is `null`. The layer then shows nothing.

Use `data` with `ParquetFilesData`. The `urls` property of `ParquetLayer` is deprecated since SDK 5.1.

### 8.5 `meta.json` contract

`build_h3.py` writes `meta.json`. `app/main.js` reads it. If you rename a key, change both files.

| Key | Type | Content |
|---|---|---|
| `resolution` | integer | Selected H3 resolution. |
| `pings` | integer | Total ping count. |
| `vessels` | integer | Total vessel count. |
| `cells` | integer | Cell count at the selected resolution. |
| `dates` | [string, string] | First and last date (UTC), `YYYY-MM-DD`. |
| `min` | integer | Smallest cell count. Lower edge of the first class. |
| `breaks` | integer[] | Quantile class breaks. Repeated values are removed. |
| `colors` | string[] | One color per class (`breaks` length + 1). |
| `scores` | object[] | One object per candidate: `r`, `cells`, `S`. |

---

## 9. Crossfilter apps

The two crossfilter apps show the same data in linked views:

- Top: pings per hour.
- Center: pings per day × hour (heatmap).
- Right: pings per day.
- Map: the pings.

Put the pointer on a heatmap cell. The map then highlights the pings of that day and hour.

### 9.1 Choice of methods

| Method | Source | Use in this project |
|---|---|---|
| Mosaic | Heer and Moritz, IEEE VIS 2023. | Linked views send their filters and aggregates to DuckDB as SQL. Mosaic keeps pre-aggregated indexes, so a brush stays fast on millions of rows. |
| DuckDB-WASM | Kohn et al., VLDB 2022. | DuckDB runs in the browser. It reads Parquet over HTTP Range requests. Both apps use it. |
| GPU filter | ArcGIS Maps SDK 5.2 (WebGL2). | `layerView.filter` and `layerView.featureEffect` change the drawn points. The layer does not load the data again. |

### 9.2 Procedure: make the point data

1. Open a terminal in the project folder.
2. Run `uv run build_points.py`.
3. Read the score table in the output.

The script writes `app/points.parquet`. The run time for one week of data is about 3 seconds.

### 9.3 Point data (`build_points.py`)

The apps filter by day and hour. Thus, `build_points.py` selects the resolution with the MAUP score of section 6, but it counts slices, not cells. It imports `score()`, `REF`, and `RES` from `build_h3.py`. It uses the same position filter.

Result for 2020-01-01 to 2020-01-07 (candidates 2 to 9):

| Resolution | Slices | V | log10 P | Vn | Pn | Score |
|---|---|---|---|---|---|---|
| 5 | 435,189 | 0.800 | −3.43 | 0.72 | 0.40 | 0.289 |
| 6 | 934,402 | 0.759 | −2.90 | 0.64 | 0.55 | 0.352 |
| **7** | **2,040,988** | **0.692** | **−2.40** | **0.51** | **0.69** | **0.352** |
| 8 | 4,390,517 | 0.577 | −1.85 | 0.29 | 0.84 | 0.243 |

Resolution 6 and resolution 7 have almost the same score. More data can change the selection.

| Column | Type | Content |
|---|---|---|
| `lon`, `lat` | FLOAT | Center of the H3 cell, in degrees. |
| `dow` | UTINYINT | Day of the week, 1 (Monday) to 7 (Sunday). |
| `hour` | UTINYINT | Hour (UTC), 0 to 23. |
| `n` | INTEGER | Ping count of the slice. |

The rows are sorted by `dow` and `hour`. The file has no WKB column. `ParquetLayer` reads `lon` and `lat` as point locations. This makes the file half the size (15.6 MB, gzip). The script asserts that the sum of `n` is equal to the valid ping count.

### 9.4 Mosaic app (`app/mosaic.html`)

<img src="docs/images/mosaic.png" alt="Mosaic app: the hovered cell Monday 12:00 shows red on the lon/lat raster" width="720">

| Part | Specification |
|---|---|
| Library | `@uwdata/vgplot` 0.35.1. Mosaic loads DuckDB-WASM (`wasmConnector`). |
| Table | `pts`, made from `points.parquet`, plus a `day` name column. |
| Selections | `brush` (crossfilter: hour range, day range, map box). `hover` (day and hour of the cell under the pointer). |
| Hour bars | `rectY` with `intervalX` on `hour`. Linear scale: hour h is the interval [h, h + 1]. |
| Heatmap | `cell`, viridis, filtered by `brush`. |
| Day bars | `rectX` with `intervalY` on `dow`. |
| Map | Two `raster` marks on lon/lat, no basemap. Base: blue. Highlight: red, filtered by `hover`. The opacity is `ln(1 + sum(n))` per pixel. `intervalXY` sets a box filter. |

Known limits of vgplot 0.35.1, and the workarounds:

- The interval and nearest interactors need a scale with `invert()`. Band scales do not have it. Thus, the bars use linear scales. A `pointermove` handler gives the hovered heatmap cell.
- A `raster` over 0 rows throws `Cannot read properties of undefined (reading 'forEach')`. Thus, `hover` does not use `{empty: true}`. A CSS rule hides the highlight raster while no cell is hovered.
- A color fill on a `raster` also paints empty pixels. Thus, the rasters use a constant color and set the opacity.

### 9.5 ArcGIS app (`app/arcgis.html`)

<img src="docs/images/arcgis-crossfilter.png" alt="ArcGIS app: the hovered cell Monday 12:00 shows its pings with a bloom effect" width="720">

| Part | Specification |
|---|---|
| Database | `@duckdb/duckdb-wasm` 1.33.1-dev114.0 (the version that Mosaic 0.35.1 uses). Table `pts` from `points.parquet`. |
| Charts | SVG made by `arcgis.js`. Three SQL queries per change: pings per hour, per day, per day × hour. Each bar chart ignores its own brush. |
| Map layer | `ParquetLayer` on the same file. `geometryEncoding: { type: "location", xField: "lon", yField: "lat" }`. Points of 2.5 px, colored by `n`. |
| Brush | Drag on a bar chart. The charts use the range in SQL. The map uses it in `layerView.filter`. Click a bar chart to clear its brush. |
| Hover | `layerView.featureEffect` with `dow = D AND hour = H`. Included: `bloom`. Excluded: `opacity(10%)`. One change per animation frame. |
| Map extent | When the view stops, the extent becomes a lon/lat filter for the charts. |

The app reads `points.parquet` two times: one time in DuckDB-WASM and one time in `ParquetLayer`.

Measured in headless Chrome (software WebGL): load 2.0 s, three queries 21 to 83 ms.

---

## 10. Strategy-game map

`app/game.html` shows the week as a turn-based hex strategy map. The look is original. It follows the genre (hex tiles, turns, fog of war, units, cities) and uses no art or names from a published game.

<img src="docs/images/game.png" alt="Hex strategy map of the contiguous US at turn 168: blue water tiles, green and tan land tiles, dark fog over unexplored land, port markers with names and levels" width="720">

### 10.1 Procedure: make the board

1. Open a terminal in the project folder.
2. Run `uv run build_game.py`.
3. Read the tile counts in the output.

The script writes `app/game.json` (3.0 MB). The run time for one week of data is about 4 seconds. The first run needs network access: DuckDB reads the Natural Earth land and lake files from GitHub.

### 10.2 Board (`build_game.py`)

| Item | Value |
|---|---|
| Tiles | H3 resolution 4 (edge about 22 km) inside lon −130 to −64, lat 22 to 51. 10,614 tiles. |
| Water and land | A tile is land when its center is inside a Natural Earth 50m land polygon and not inside a lake polygon. 4,892 tiles are water. |
| Coastal water | A water tile with a land tile in its first ring (`h3_grid_disk`). |
| Land terrain | Decoration only: tundra north of latitude 47, desert in a box in the southwest, else grassland, forest, or hills from a hash of the cell. |
| Turns | One turn per hour, from 2020-01-01 00:00 to 2020-01-07 23:00 UTC. 168 turns. |
| Activity | Pings per tile per hour. 3,990 tiles have pings. 159,298 tile-hours. |
| Pings on the board | 45,445,340. The script asserts that the activity sums to this number. |
| Ports | 12 public port locations in the script. Each port moves to the tile with the most pings in its first ring. |

`game.json` keys:

| Key | Content |
|---|---|
| `res`, `dates`, `hours` | H3 resolution, first and last date, number of turns. |
| `tiles` | `[h3, terrain, [lon, lat, ... 6 vertices]]`. Terrain codes: 0 deep water, 1 coastal water, 2 grassland, 3 forest, 4 hills, 5 desert, 6 tundra. |
| `activity` | `[tile index, n_0, ..., n_167]` for each tile with pings. |
| `ports` | `[name, tile index]`. |

### 10.3 Game rules

| Rule | Data behind it |
|---|---|
| Fog of war | A tile clears at the first turn that a ship is on the tile or on a next tile. Turn 1: 36.2 % of the water is explored. Turn 168: 83.6 %. |
| Units | The 60 water tiles with the most pings in the turn show a ship. The ship size grows with the log of the pings. |
| Traffic now | Water tiles with pings in the turn get a light tint. Five steps on a log scale. |
| Port level | 1 to 5, from the pings so far in the port tile, on a log scale of the busiest port's week total. |

<img src="docs/images/game-zoom.png" alt="Zoomed hex map of the northern Gulf of Mexico at turn 61: ships on the tiles near Houston and New Orleans, port markers at level 4" width="720">

### 10.4 Controls

| Control | Action |
|---|---|
| ▶ / ❚❚ | Play or pause. Play moves 4 turns per second. |
| −1 / +1 | Go one turn back or forward. |
| Slider | Go to a turn. |
| Drag | Pan the map. |
| Mouse wheel | Zoom at the pointer. |
| Pointer on a tile | Show the terrain, the H3 index, the pings in this turn and in the week, and the turn of the first ship. |

The page draws with Canvas 2D and needs no library. It loads only `game.json`.

---

## 11. Self-checks

The project has no separate test suite. The scripts do these checks at each run. A run that completes is a passed test.

| Script | Check |
|---|---|
| `heatmap_marginals.py` | The day totals are equal to the total ping count. |
| `heatmap_marginals.py` | The hour totals are equal to the total ping count. |
| `heatmap_marginals.py` | The Altair HTML has a `<head>` tag for the favicon and a `<body>` tag for the Home link. |
| `build_h3.py` | `ring()` keeps the antimeridian cell `851659affffffff` in one piece. |
| `build_h3.py` | `quantile_breaks()` removes repeated breaks. |
| `build_h3.py` | `score()` gives 0 at the two ends of the range. The middle wins. |
| `build_h3.py` | The cell counts are equal to the total ping count. |
| `build_game.py` | `terrain()` gives the expected codes for water, coast, tundra, and desert. The activity sums to the pings on the board. |
| `build_points.py` | The slice counts are equal to the valid ping count. It also runs the `build_h3.py` checks when it imports that file. |
| `serve.py` | `byte_range()` parses single, open, suffix, empty, multiple, and out-of-range `Range` headers correctly. Run `python3 -c "import serve"`. |

---

## 12. Files

| File | Purpose |
|---|---|
| `heatmap_marginals.py` | Makes `app/heatmap.html` with an inline SVG favicon. |
| `build_h3.py` | Selects the H3 resolution. Writes `app/cells.parquet` and `app/meta.json`. Other scripts can import it: the build runs only in `main()`. |
| `build_points.py` | Selects the slice resolution. Writes `app/points.parquet`. |
| `build_game.py` | Makes the hex board and the hourly activity. Writes `app/game.json`. |
| `serve.py` | Local web server with HTTP Range support. Serves `app/`. |
| `fetch_ais_week.sh` | Downloads the AIS CSV files for 2020-01-01 to 2020-01-07 into `$AIS_DIR` (default `data/`). |
| `app/index.html` | Landing page. Links to the four views. |
| `app/map.html` | H3 map: page layout, styles, SDK script tag, and inline SVG favicon. |
| `app/main.js` | H3 map: map, layer, renderer, popup, and info panel. |
| `app/heatmap.html` | Heatmap (generated). |
| `app/mosaic.html`, `app/mosaic.js` | Mosaic crossfilter app. |
| `app/arcgis.html`, `app/arcgis.js` | ArcGIS crossfilter app. |
| `app/game.html`, `app/game.js` | Strategy-game map. |
| `docs/images/` | Images for this document. |
| `CLAUDE.md` | Notes for Claude Code. |
| `.gitignore` | Excludes `__pycache__/`, `data/`, `.DS_Store`, and `.claude/settings.local.json`. |

---

## 13. Troubleshooting

| Symptom | Cause | Action |
|---|---|---|
| `ModuleNotFoundError: No module named 'duckdb'` | You ran the script with `python3`. | Run the script with `uv run`. |
| A page is blank. | You opened a file in `app/` from `file://`. | Start `serve.py`. Open `http://localhost:8765/`. |
| `ParquetLayer` error: `Failed to parse file`, `InvalidRangeRequest` | The server does not support Range requests. | Use `serve.py`. |
| `ParquetLayer` error: `Compression codec zstd is unsupported` | The Parquet file uses zstd. | Write the file with `COMPRESSION gzip` or `snappy`. |
| The layer loads, but no cells show. | The layer uses automatic geometry detection. | Set `geometryEncoding: { type: "wkb", field: "geometry" }`. |
| The DuckDB CLI stops with `h3.duckdb_extension not found`. | A DuckDB upgrade removed the extension for the new version. | Run `duckdb -init /dev/null -c "INSTALL spatial; INSTALL h3 FROM community;"`. |
| Pyright shows `Import "duckdb" could not be resolved`. | The workspace Python does not have the package. | No action. `uv` supplies the package at run time. |
| DuckDB error `No files found that match the pattern ".../AIS_*.csv"`. | The folder in the message has no AIS CSV files. `AIS_DIR` is not set, or it is set to the wrong folder. | Set `AIS_DIR` to the data folder, or run `fetch_ais_week.sh` (section 3.2). Run the script again. |
| The build stops with `count variety is undefined`. | Each cell has 1 ping at all resolutions. | Use more data. |
| The legend does not agree with the cells after a rebuild. | The browser shows a cached `meta.json`. | Use `serve.py`. It sends `Cache-Control: no-cache`. |

---

## 14. Repository

The project is a local git repository. The branch is `main`. The repository has no remote.

The repository includes the generated files `app/cells.parquet`, `app/meta.json`, `app/points.parquet`, `app/game.json`, and `app/heatmap.html`. Thus, all views work without the AIS data. Each rebuild adds a new copy of the Parquet files (about 5 MB and 16 MB) to the history.

The repository does not include the AIS CSV files. `fetch_ais_week.sh` downloads them again.

### 14.1 Procedure: update after a data change

1. Run `uv run heatmap_marginals.py`.
2. Run `uv run build_h3.py`.
3. Run `uv run build_points.py`.
4. Run `uv run build_game.py`.
5. Copy the new numbers into sections 3, 4.3, 5.1, 6.5, 7.1, 9.3, 10.2, and 10.3 of this document.
6. Make the images in `docs/images/` again.
7. Run `git add -A`.
8. Run `git commit`.

The tables in this document are copies of the script output. The scripts do not update this document.

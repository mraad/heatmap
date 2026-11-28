# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Five local web views of US AIS vessel pings (NOAA MarineCadastre CSVs), all built with DuckDB, linked from a landing page `app/index.html`. Local git repo (branch `main`, no remote); generated outputs (`app/cells.parquet`, `app/meta.json`, `app/points.parquet`, `app/game.json`, `app/heatmap.html`) are committed so the apps run without the data volume. No package manager config and no test suite. `README.md` is the full user documentation (STE100 style, images in `docs/images/`); keep it in sync with behavior changes.

- `heatmap_marginals.py` → `app/heatmap.html`: day-of-week × hour heatmap with marginal bars (Altair / Vega-Lite).
- `build_h3.py` → `app/cells.parquet` (GeoParquet) + `app/meta.json`, shown by `app/map.html` + `app/main.js` (VanillaJS on ArcGIS Maps SDK for JavaScript 5.2, CDN `https://js.arcgis.com/5.2/`).
- `build_points.py` → `app/points.parquet`, shown by two crossfilter apps that both query it with DuckDB-WASM in the browser: `app/mosaic.html|js` (Mosaic vgplot) and `app/arcgis.html|js` (ArcGIS map + hand-written SVG charts).
- `build_game.py` → `app/game.json`, shown by `app/game.html|js`: "A Week at Sea", a turn-based hex strategy map (Canvas 2D, no libraries). Original look in the 4X genre; do not copy names, art or UI from a published game.

## Commands

Deps are not installed in the workspace `python3`. Each script has a PEP 723 header, so run it with `uv`:

```
uv run heatmap_marginals.py                 # prints day/hour totals, writes app/heatmap.html
uv run build_h3.py                          # prints per-resolution stats, writes app/cells.parquet + app/meta.json
uv run build_points.py                      # prints per-resolution slice scores, writes app/points.parquet (imports build_h3)
uv run build_game.py                        # hex board + hourly activity -> app/game.json (fetches Natural Earth land/lakes once)
python3 serve.py                            # serves app/ with HTTP Range support; open http://localhost:8765/
```

- Do not open `app/*.html` from `file://`: browsers block their module scripts.
- Do not use `python3 -m http.server`: it ignores Range requests, and `ParquetLayer` then fails with `Failed to parse file` / `InvalidRangeRequest`. DuckDB-WASM also reads Parquet with Range requests.
- `serve.py` serves only `app/`, so pages cannot reference `../docs/`.
- Tests: none separate. Each script asserts on every run (`serve.py` checks `byte_range()` at import: `python3 -c "import serve"`): totals sum to the row count, the Altair HTML has `<head>` (favicon insert), the antimeridian `ring()` case, the `quantile_breaks()` dedupe, and the `score()` toy case, `build_points.py` slice counts sum to the valid pings. A run that finishes is the test.
- Run times for one week: heatmap ~2 s, build_h3 ~5 s, build_points ~3 s, build_game ~4 s.
- Pyright reports `duckdb`/`altair` imports as unresolved. That is expected; `uv` supplies them at run time.

## Data

- Source glob `$AIS_DIR/AIS_*.csv`, default `./data/` (gitignored). `SRC` is defined once in `build_h3.py`; `heatmap_marginals.py` and `build_points.py` import it. Never hard-code a local data path; the repo is meant to be public. Holds 2020-01-01..07: 7 files, 4.7 GB, 48,734,843 rows, 20,234 vessels. `fetch_ais_week.sh` downloads them from NOAA MarineCadastre (`https://coast.noaa.gov/htdata/CMSP/AISDataHandler/<year>/AIS_YYYY_MM_DD.zip`, same format 2015–2024). `fetch_ais_week.sh` writes to `$AIS_DIR` too.
- `BaseDateTime` is UTC. One row = one ping; count rows.
- One week = every heatmap row populated (each row is one date). Monday 2020-01-06 has source gaps at 13 and 22–23 UTC. More daily files need no code change.
- `build_h3.py` deletes pings with NULL or out-of-range LAT/LON (AIS uses 91/181 for "not available"; h3 hashes those to a wrong cell instead of failing). Its ping totals can thus be lower than the heatmap's.
- Extent: US waters (coasts, Gulf, Great Lakes, Alaska, Hawaii, Puerto Rico; a few points at Guam, lon 145–152). Valid-but-junk positions (lat −13, near 0, 89) are kept.
- DuckDB CLI: `~/.duckdbrc` loads `spatial` and `h3`. After a DuckDB upgrade, run `duckdb -init /dev/null -c "INSTALL spatial; INSTALL h3 FROM community;"`. The Python `duckdb` module does not read `~/.duckdbrc`; `build_h3.py` installs `h3` and `spatial` itself.

## Heatmap requirements (keep when editing `heatmap_marginals.py`)

- Aggregate in SQL: `isodow(BaseDateTime)` (1=Mon..7=Sun), `hour(BaseDateTime)`, `count(*)`. Read the CSVs once into a table.
- Print day and hour totals before plotting. Assert each sums to the total row count.
- Center `mark_rect`, x = `hour:O`, y = day, scheme `"viridis"`. Top: pings per hour. Right: horizontal pings per day.
- Layout `alt.vconcat(top, alt.hconcat(heat, right))`. Top width = heatmap width; right height = heatmap height, so bars align. Shared `x`/`y` encodings with fixed domains (`HOURS`, `DAYS` Mon-Sun) keep the alignment and day order.
- Both marginal bars `#9E9E9E`.

## H3 map architecture

`build_h3.py` decides everything; `app/main.js` only renders what it is given.

- Resolution rule (MAUP trade-off): for each candidate r in 2..9, Score = Vn · Pn, the argmax wins (currently res 6, 96,307 cells; also res 6 for 01-01 alone).
  - V = Point Count Variety: normalized entropy of per-cell counts in log2 classes (favors large cells).
  - P = Pattern Preservation: share of res-11 (`REF`) sum of squares kept by res-r cell means, `Σn_r² / (7^(REF−r) · Σn_REF²)` (favors small cells).
  - V and log10(P) are min-max scaled over the candidates, so changing `RES` can change the choice. If every cell holds 1 ping, the build exits with a message.
- Points are hashed once at `REF`; a candidate cell is `h3_cell_to_parent` of that cell. The map uses the same assignment, so its cell count matches the score table. Direct `h3_latlng_to_cell(…, r)` gives slightly different counts, because H3 children do not tile their parent exactly.
- `meta.json` is the contract with `main.js`: `resolution`, `pings`, `vessels`, `cells`, `dates`, `min`, `breaks`, `colors`, `scores` (`r`, `cells`, `S`; the build prints V and log10 P). Rename a key in both files together.
- Class breaks are cell-count quantiles; `colors` has `len(breaks) + 1` entries. `main.js` builds class edges as `[min, ...breaks, Infinity]`.
- Cells that cross the antimeridian get +360 on negative longitudes so they stay contiguous.
- GeoParquet: DuckDB `spatial` writes the `GEOMETRY` column as WKB plus `geo` 1.0.0 metadata (`COPY cells TO … (FORMAT parquet, COMPRESSION gzip)`). `ParquetLayer` (SDK 5.2) rejects zstd; it reads only uncompressed, snappy, gzip.
- `ParquetLayer` needs explicit `geometryEncoding: { type: "wkb", field: "geometry" }`, `geometryType`, `spatialReference`. With auto-detection from the `geo` metadata, every geometry is `null` and nothing draws. Use `data: new ParquetFilesData({urls})`; `urls` on the layer is deprecated since 5.1.
- Basemap is the key-free `Canvas/World_Dark_Gray_Base` tile service. The `arcgis/*` basemap styles need an API key.

## Crossfilter apps

- `build_h3.py` is importable: its pipeline is in `main()`; `build_points.py` imports `score`, `REF`, `RES`, `SRC`, `APP`; `heatmap_marginals.py` imports `SRC`. Keep module level free of side effects except the asserts.
- `points.parquet` = (res-r cell centroid `lon`/`lat` FLOAT, `dow`, `hour` UTINYINT, `n`), sorted by dow, hour. r = MAUP argmax over (cell, dow, hour) slices (currently 7, 2,040,988 rows, 15.6 MB; res 6 ties within 0.001, so more data can flip it). No WKB column: `ParquetLayer` reads lon/lat with `geometryEncoding: {type: "location", xField, yField}`; WKB doubled the file.
- CDN pins: `@uwdata/vgplot@0.35.1`, `@duckdb/duckdb-wasm@1.33.1-dev114.0` (the version mosaic-core 0.35.1 depends on; npm `latest` is a dev tag).
- vgplot 0.35.1 quirks (in `mosaic.js`): interval/nearest interactors need `scale.invert`, which band scales lack (`t.invert is not a function`), so bars use linear scales with `x1: hour, x2: hour + 1`, and heatmap hover is a manual `pointermove` that calls `hover.update(...)`. A `raster` over 0 rows throws (`reading 'forEach'`), so `hover` has no `{empty: true}`; CSS hides the second `g[aria-label="image"]` while nothing is hovered. Raster color fills paint empty bins and a custom `colorRange` renders black, so rasters use constant fill + `fillOpacity: ln(1 + sum(n))`.
- `arcgis.js`: crossfilter state `{hour, dow, bbox}`; each bar chart's query skips its own brush. Brushes → SQL and `layerView.filter`; hover → `layerView.featureEffect` (rAF-throttled); `view.stationary` extent → bbox clause. SQL is built from numbers only.

## Strategy-game map

- Board: H3 res 4 inside lon −130..−64, lat 22..51 (10,614 tiles; Alaska/Hawaii off the board). Land = tile center in Natural Earth 50m land and not in 50m lakes (else the Great Lakes become land). Only land vs water and the ping counts are data; land terrain types (`terrain()`) are decoration.
- Turn index = hours since the first date 00:00 UTC (168 turns), chronological, not day-of-week.
- `game.json` contract with `game.js`: `res`, `dates`, `hours`, `tiles` `[h3, terrain, flat lon/lat ring]`, `activity` `[tileIndex, n_0..n_{hours-1}]` (dense, active tiles only), `ports` `[name, tileIndex]`. Rename keys in both files together.
- `game.js` draws all tiles of one fill style as one `Path2D` per frame; fog reveal = first ship turn on the tile or a neighbor (centers within 1.3 × the measured neighbor spacing).

## Verifying the map

Headless Chrome with `--virtual-time-budget` screenshots before the 96k polygons draw. Serve with `serve.py`. Use Playwright with `channel="chrome"` and `--use-angle=swiftshader --enable-unsafe-swiftshader`. Wait for the layer view to stop updating, plus ~20 s, before the screenshot. Crossfilter apps: wait until `#status` shows the row/query text, then drive the pointer over the chart SVG (layout constants at the top of `arcgis.js`).

## Keeping docs in sync

- README tables (sections 3, 4.3, 5.1, 6.5, 7.1, 9.3, 10.2, 10.3) and the Mermaid ping count are hand-copied from script output; update them after any data or scoring change (procedure in README §14.1).
- `docs/images/*.png` are regenerated by hand, not by a repo script: map shots with Playwright against `serve.py` (1200×750 viewport; overview, then `goTo({center: [-94.9, 29.4], zoom: 8})` and a click at the center for the popup); `heatmap.png` via `chart.save(..., ".png")` with `vl-convert-python`; `maup-score.png` is an Altair line chart of Vn, Pn, Score per resolution from the build's printed table; `mosaic.png` and `arcgis-crossfilter.png` are Playwright shots with the pointer on heatmap cell (Mon, 12); `game.png` is turn 168 at the fitted view, `game-zoom.png` is turn 61 after 3 wheel steps over the Gulf.
- Commit regenerated `app/cells.parquet`, `app/meta.json`, `app/points.parquet`, `app/game.json`, `app/heatmap.html` with the code change that produced them. A rebuild with unchanged data can still change `cells.parquet` bytes (row order among equal counts); compare its content before committing it.

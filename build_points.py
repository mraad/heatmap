# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb"]
# ///
"""Export AIS pings as H3 cell centroids per (day of week, hour) for the crossfilter apps.

The crossfilter apps filter the map by day x hour, so the resolution is chosen with the
MAUP score of build_h3.py on (cell, dow, hour) slices instead of whole cells.
Writes app/points.parquet with columns lon, lat, dow, hour, n (ArcGIS reads lon/lat as point locations).
"""

import time

import duckdb

from build_h3 import APP, REF, RES, SRC, score

t = time.time()
con = duckdb.connect()
con.execute("INSTALL h3 FROM community; LOAD h3;")
# Same position filter as build_h3.py: AIS 91/181 and NULL positions would hash to wrong or NULL cells.
con.execute(
    """CREATE TABLE f AS
       SELECT h3_latlng_to_cell(LAT, LON, $ref) AS cell, isodow(BaseDateTime) AS d, hour(BaseDateTime) AS h,
              count(*)::DOUBLE AS n
       FROM read_csv($src)
       WHERE coalesce(LAT BETWEEN -90 AND 90 AND LON BETWEEN -180 AND 180, false)
       GROUP BY ALL""",
    {"src": SRC, "ref": REF},
)
pings = int(con.execute("SELECT sum(n) FROM f").fetchone()[0])
con.execute(
    """CREATE TABLE g AS SELECT r, h3_cell_to_parent(cell, r::INT) AS cell, d, h, sum(n) AS n
       FROM f, range($lo, $hi) t(r) GROUP BY ALL""",
    {"lo": RES.start, "hi": RES.stop},
)
k = con.execute("SELECT floor(log2(max(n)))::INT + 1 FROM g").fetchone()[0]
if k < 2:
    raise SystemExit("Every slice holds 1 ping at every candidate resolution, so count variety is undefined. Use more data.")
ss = con.execute("SELECT sum(n * n) FROM f").fetchone()[0]
stats = con.execute(
    """SELECT r, count(*), entropy(floor(log2(n))::INT) / log2($k), log10(sum(n * n) / (pow(7, $ref - r) * $ss))
       FROM g GROUP BY r ORDER BY r""",
    {"k": k, "ref": REF, "ss": ss},
).fetchall()
scores = score(stats)
best = max(scores, key=lambda s: s["S"])
print("res       rows    V      log10P  Vn    Pn    Score")
for s in scores:
    print(f"{s['r']:>3} {s['cells']:>10,}  {s['V']:.3f}  {s['logP']:6.2f}  {s['Vn']:.2f}  {s['Pn']:.2f}  {s['S']:.3f}"
          + ("  <- chosen" if s is best else ""))

out = APP / "points.parquet"
con.execute(
    """CREATE TABLE pts AS
       SELECT h3_cell_to_lng(cell)::FLOAT AS lon, h3_cell_to_lat(cell)::FLOAT AS lat,
              d::UTINYINT AS dow, h::UTINYINT AS hour, n::INTEGER AS n
       FROM g WHERE r = $r ORDER BY dow, hour""",
    {"r": best["r"]},
)
rows, total = con.execute("SELECT count(*), sum(n) FROM pts").fetchone()
assert total == pings, (total, pings)
APP.mkdir(exist_ok=True)
# Sorted by (dow, hour), so a day x hour filter touches few row groups. gzip: ArcGIS ParquetLayer rejects zstd.
con.execute(
    f"COPY pts TO '{str(out).replace(chr(39), chr(39) * 2)}' (FORMAT parquet, COMPRESSION gzip)"
)
print(f"wrote {out} res {best['r']}, {rows:,} rows, {pings:,} pings, {out.stat().st_size / 1e6:.1f} MB in {time.time() - t:.1f} s")

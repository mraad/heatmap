# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb"]
# ///
"""Build the board for the strategy-game map (app/game.html): H3 res-4 hex tiles over the
contiguous US, real land/water from Natural Earth, and AIS pings per tile per hour of the week.

Writes app/game.json:
  res, dates, hours (turn count), tiles [[h3, terrain, [lon, lat, ...6 vertices]]],
  activity [[tile index, n_0, ..., n_{hours-1}]] for tiles with pings, ports [[name, tile index]].
Terrain codes: 0 deep water, 1 coastal water, 2 grass, 3 forest, 4 hills, 5 desert, 6 tundra.
Only water vs land is data; the land terrain types are decoration (hash + latitude bands).
"""

import json

import duckdb

from build_h3 import APP, SRC, ring

RES = 4  # edge ~22 km: reads as a game board; 10.6k tiles over the bbox
BBOX = (-130, 22, -64, 51)  # lon/lat: CONUS, Gulf of Mexico, Great Lakes; Alaska and Hawaii are off the board
NE = "/vsicurl/https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_50m_{}.geojson"
# Public port locations (approximate); each snaps to the busiest water tile next to it.
PORTS = [
    ("Houston", 29.73, -95.02), ("Los Angeles", 33.74, -118.24), ("Oakland", 37.80, -122.30),
    ("Seattle", 47.60, -122.35), ("New Orleans", 29.93, -90.06), ("New York", 40.67, -74.07),
    ("Norfolk", 36.92, -76.33), ("Savannah", 32.08, -81.09), ("Charleston", 32.78, -79.92),
    ("Miami", 25.77, -80.17), ("Corpus Christi", 27.81, -97.40), ("Chicago", 41.88, -87.60),
]


def terrain(land: bool, coast: bool, cell: int, lat: float, lon: float) -> int:
    """Water from data; land type is decoration, stable per cell."""
    if not land:
        return 1 if coast else 0
    if lat > 47:
        return 6
    if -120 < lon < -103 and 31 < lat < 38:
        return 5
    return (2, 2, 2, 3, 3, 4)[(cell * 2654435761 >> 7) % 6]


assert terrain(False, True, 1, 30, -90) == 1 and terrain(True, False, 1, 48, -100) == 6
assert terrain(True, False, 1, 35, -110) == 5 and terrain(True, False, 7, 35, -90) in (2, 3, 4)

con = duckdb.connect()
con.execute("INSTALL h3 FROM community; LOAD h3; INSTALL spatial; LOAD spatial; INSTALL httpfs; LOAD httpfs;")
x0, y0, x1, y1 = BBOX
box = f"POLYGON(({x0} {y0}, {x1} {y0}, {x1} {y1}, {x0} {y1}, {x0} {y0}))"
con.execute("CREATE TABLE land AS SELECT geom FROM ST_Read($u)", {"u": NE.format("land")})
con.execute("CREATE TABLE lakes AS SELECT geom FROM ST_Read($u)", {"u": NE.format("lakes")})  # Great Lakes are water
con.execute(
    """CREATE TABLE tiles AS
       WITH c AS (SELECT unnest(h3_polygon_wkt_to_cells($box, $res)) AS cell)
       SELECT cell, h3_cell_to_lat(cell) AS lat, h3_cell_to_lng(cell) AS lng FROM c""",
    {"box": box, "res": RES},
)
con.execute(
    """CREATE TABLE onland AS
       SELECT t.cell FROM tiles t
       WHERE EXISTS (SELECT 1 FROM land l WHERE ST_Intersects(l.geom, ST_Point(t.lng, t.lat)))
         AND NOT EXISTS (SELECT 1 FROM lakes k WHERE ST_Intersects(k.geom, ST_Point(t.lng, t.lat)))"""
)
con.execute(
    """CREATE TABLE coast AS
       SELECT DISTINCT t.cell FROM tiles t, unnest(h3_grid_disk(t.cell, 1)) AS n(nb)
       WHERE t.cell NOT IN (SELECT cell FROM onland) AND n.nb IN (SELECT cell FROM onland)"""
)

t0, t1, hours = con.execute(
    """SELECT strftime(min(BaseDateTime), '%Y-%m-%d'), strftime(max(BaseDateTime), '%Y-%m-%d'),
              datediff('hour', date_trunc('day', min(BaseDateTime)), date_trunc('day', max(BaseDateTime))) + 24
       FROM read_csv($src)""",
    {"src": SRC},
).fetchone()
con.execute(
    """CREATE TABLE act AS
       SELECT h3_latlng_to_cell(LAT, LON, $res) AS cell,
              datediff('hour', $t0::TIMESTAMP, date_trunc('hour', BaseDateTime)) AS t, count(*) AS n
       FROM read_csv($src)
       WHERE LAT BETWEEN $y0 AND $y1 AND LON BETWEEN $x0 AND $x1
       GROUP BY ALL""",
    {"src": SRC, "res": RES, "t0": t0, "x0": x0, "y0": y0, "x1": x1, "y1": y1},
)
# Box edges are straight lon/lat lines, hex edges are not: keep only pings whose tile is on the board.
on_board, in_box = con.execute(
    "SELECT sum(n) FILTER (WHERE cell IN (SELECT cell FROM tiles)), sum(n) FROM act"
).fetchone()

rows = con.execute(
    """SELECT t.cell, h3_h3_to_string(t.cell), t.lat, t.lng, t.cell IN (SELECT cell FROM onland),
              t.cell IN (SELECT cell FROM coast), h3_cell_to_boundary_wkt(t.cell)
       FROM tiles t ORDER BY t.cell"""
).fetchall()
index = {r[0]: i for i, r in enumerate(rows)}
tiles = [[h, terrain(land, coast, cell, lat, lng), [round(v, 3) for pt in ring(wkt) for v in pt]]
         for cell, h, lat, lng, land, coast, wkt in rows]

series: dict[int, list[int]] = {}
for cell, t, n in con.execute("SELECT cell, t, n FROM act WHERE cell IN (SELECT cell FROM tiles)").fetchall():
    series.setdefault(index[cell], [0] * hours)[t] = n
activity = [[i, *s] for i, s in sorted(series.items())]
assert sum(sum(a[1:]) for a in activity) == on_board, "activity must sum to the pings on the board"

total = {i: sum(s) for i, s in series.items()}
ports = []
for name, lat, lon in PORTS:
    near = con.execute("SELECT unnest(h3_grid_disk(h3_latlng_to_cell($lat, $lon, $res), 1))",
                       {"lat": lat, "lon": lon, "res": RES}).fetchall()
    best = max((index[c] for (c,) in near if c in index), key=lambda i: total.get(i, 0))
    ports.append([name, best])

out = APP / "game.json"
out.write_text(json.dumps({"res": RES, "dates": [t0, t1], "hours": hours, "tiles": tiles,
                           "activity": activity, "ports": ports}, separators=(",", ":")))
water = sum(1 for t in tiles if t[1] < 2)
print(f"tiles {len(tiles):,} (water {water:,}), active {len(activity):,}, "
      f"tile-hours {sum(1 for a in activity for n in a[1:] if n):,}, turns {hours}, "
      f"pings on board {on_board:,} of {in_box:,} in box")
print(f"wrote {out} ({out.stat().st_size / 1e6:.1f} MB)")

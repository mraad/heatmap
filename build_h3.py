# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb"]
# ///
"""Pick the H3 resolution for the AIS pings and export its cells for the map app.

The choice handles the Modifiable Areal Unit Problem (MAUP) with an Evaluation Score per
candidate resolution r that balances two competing metrics:

- Point Count Variety V(r), which favors larger bins: normalized Shannon entropy of the
  per-cell counts in log2 classes. Low when most cells hold 1 ping.
- Pattern Preservation P(r), which favors smaller bins: the share of fine-scale (res REF)
  sum of squares kept when each fine cell is replaced by its res-r parent's mean,
  P = sum(n_r^2) / (7^(REF-r) * sum(n_REF^2)). P = 1 at REF.

Score = Vn * Pn, with V and log10(P) min-max scaled over the candidates; the argmax wins.
Writes app/cells.parquet (GeoParquet) and app/meta.json.
"""

import json
import os
from pathlib import Path

import duckdb

# Folder with the NOAA AIS_YYYY_MM_DD.csv files: env AIS_DIR, else ./data (where fetch_ais_week.sh writes by default).
AIS_DIR = Path(os.environ.get("AIS_DIR") or Path(__file__).parent / "data").expanduser()
SRC = str(AIS_DIR / "AIS_*.csv")
RES = range(2, 10)  # candidate resolutions
REF = 11  # fine reference grid (~29 m edge, near AIS GPS precision)
APP = Path(__file__).parent / "app"
VIRIDIS = ["#440154", "#46327e", "#365c8d", "#277f8e", "#1fa187", "#4ac16d", "#a0da39", "#fde725"]


def ring(wkt: str) -> list[list[float]]:
    pts = [[float(x) for x in pt.split()] for pt in wkt[wkt.index("((") + 2 : wkt.index("))")].split(",")]
    lons = [p[0] for p in pts]
    if max(lons) - min(lons) > 180:  # cell crosses the antimeridian: keep it contiguous
        pts = [[x + 360 if x < 0 else x, y] for x, y in pts]
    return [[round(x, 4), round(y, 4)] for x, y in pts]  # ~11 m; finest candidate (res 9) edge is ~174 m


# Self-check: H3 res-5 cell 851659affffffff (Aleutians) crosses the antimeridian.
_lons = [x for x, _ in ring(
    "POLYGON ((-179.953035 51.940745, -179.932422 52.027579, 179.950832 52.085097, 179.813486 52.055688, "
    "179.793222 51.968799, 179.909955 51.911374, -179.953035 51.940745))"
)]
assert max(_lons) - min(_lons) < 1 and min(_lons) > 179, _lons


def quantile_breaks(sorted_counts: list[int], k: int) -> list[int]:
    """k-quantile class breaks; drops repeats and breaks at the minimum, which would make empty classes."""
    n = len(sorted_counts)
    return sorted({sorted_counts[n * q // k] for q in range(1, k)} - {sorted_counts[0]})


assert quantile_breaks([1] * 6 + [2, 5], 8) == [2, 5]


def pick_colors(k: int) -> list[str]:
    """k colors spread over the full viridis ramp."""
    return [VIRIDIS[-1]] if k == 1 else [VIRIDIS[round(i * (len(VIRIDIS) - 1) / (k - 1))] for i in range(k)]


def score(stats: list[tuple[int, int, float, float]]) -> list[dict]:
    """Rows (r, cells, V, log10P) -> rows with min-max scaled Vn, Pn and Score = Vn * Pn."""
    def scale(xs):
        lo, hi = min(xs), max(xs)
        return [(x - lo) / (hi - lo) if hi > lo else 1.0 for x in xs]

    vn, pn = scale([s[2] for s in stats]), scale([s[3] for s in stats])
    return [{"r": r, "cells": c, "V": v, "logP": lp, "Vn": a, "Pn": b, "S": a * b}
            for (r, c, v, lp), a, b in zip(stats, vn, pn)]


_toy = score([(2, 1, 1.0, -3.0), (3, 1, 0.5, -2.0), (4, 1, 0.0, -1.0)])
assert [t["S"] for t in _toy] == [0.0, 0.25, 0.0], _toy  # extremes score 0, the balance wins


def main():
    con = duckdb.connect()
    con.execute("INSTALL h3 FROM community; LOAD h3; INSTALL spatial; LOAD spatial;")
    con.execute("CREATE TABLE p AS SELECT MMSI, LAT, LON, BaseDateTime FROM read_csv($src)", {"src": SRC})
    # AIS uses lat 91 / lon 181 for "not available"; h3 hashes those to a wrong cell, and NULL gives a NULL cell.
    dropped = con.execute(
        "DELETE FROM p WHERE NOT coalesce(LAT BETWEEN -90 AND 90 AND LON BETWEEN -180 AND 180, false)"
    ).fetchone()[0]
    print(f"dropped {dropped:,} pings with a missing or invalid position")

    pings, vessels, lon0, lat0, lon1, lat1, t0, t1 = con.execute(
        "SELECT count(*), count(DISTINCT MMSI), min(LON), min(LAT), max(LON), max(LAT), "
        "strftime(min(BaseDateTime), '%Y-%m-%d'), strftime(max(BaseDateTime), '%Y-%m-%d') FROM p"
    ).fetchone()
    print(f"pings={pings:,} vessels={vessels:,} dates {t0}..{t1} extent lon[{lon0}, {lon1}] lat[{lat0}, {lat1}]")

    # Hash points once at REF. Score cells (g) and map cells are both parents of these, so they always agree.
    con.execute("CREATE TABLE q AS SELECT h3_latlng_to_cell(LAT, LON, $ref) AS cell, MMSI, count(*) AS n FROM p GROUP BY ALL",
                {"ref": REF})
    con.execute("CREATE TABLE f AS SELECT cell, sum(n)::DOUBLE AS n FROM q GROUP BY cell")
    con.execute(
        """CREATE TABLE g AS SELECT r, h3_cell_to_parent(cell, r::INT) AS cell, sum(n) AS n
           FROM f, range($lo, $hi) t(r) GROUP BY ALL""",
        {"lo": RES.start, "hi": RES.stop},
    )
    k = con.execute("SELECT floor(log2(max(n)))::INT + 1 FROM g").fetchone()[0]  # number of log2 count classes
    ss = con.execute("SELECT sum(n * n) FROM f").fetchone()[0]
    if k < 2:
        raise SystemExit("Every cell holds 1 ping at every candidate resolution, so count variety is undefined. Use more data.")
    # shortcut: 7^(REF-r) children assumes hexagons; the 12 pentagons (mostly open ocean) are off by 1/7, negligible here
    stats = con.execute(
        """SELECT r, count(*) AS cells, entropy(floor(log2(n))::INT) / log2($k) AS V,
                  log10(sum(n * n) / (pow(7, $ref - r) * $ss)) AS logP
           FROM g GROUP BY r ORDER BY r""",
        {"k": k, "ref": REF, "ss": ss},
    ).fetchall()
    scores = score(stats)
    best = max(scores, key=lambda s: s["S"])
    res = best["r"]
    print("\nres      cells    V      log10P  Vn    Pn    Score")
    for s in scores:
        print(f"{s['r']:>3} {s['cells']:>9,}  {s['V']:.3f}  {s['logP']:6.2f}  {s['Vn']:.2f}  {s['Pn']:.2f}  {s['S']:.3f}"
              + ("  <- chosen" if s is best else ""))

    rows = con.execute(
        """SELECT h3_h3_to_string(cell), n, v, h3_cell_to_boundary_wkt(cell)
           FROM (SELECT h3_cell_to_parent(cell, $r) AS cell, sum(n)::BIGINT AS n, count(DISTINCT MMSI) AS v FROM q GROUP BY 1)
           ORDER BY n""",
        {"r": res},
    ).fetchall()
    assert sum(n for _, n, _, _ in rows) == pings, "cell counts must sum to total pings"

    counts = [n for _, n, _, _ in rows]
    breaks = quantile_breaks(counts, len(VIRIDIS))
    h3s, ns, vs, wkts = zip(*rows)
    con.execute(
        """CREATE TABLE cells AS
           SELECT h3, pings::INTEGER AS pings, vessels::INTEGER AS vessels, ST_GeomFromText(wkt) AS geometry
           FROM (SELECT unnest($h) AS h3, unnest($n) AS pings, unnest($v) AS vessels, unnest($w) AS wkt)""",
        {"h": list(h3s), "n": list(ns), "v": list(vs),
         "w": ["POLYGON ((" + ", ".join(f"{x} {y}" for x, y in ring(w)) + "))" for w in wkts]},
    )
    meta = {
        "resolution": res, "pings": pings, "vessels": vessels, "cells": len(rows), "dates": [t0, t1],
        "min": counts[0], "breaks": breaks, "colors": pick_colors(len(breaks) + 1),
        "scores": [{"r": s["r"], "cells": s["cells"], "S": round(s["S"], 3)} for s in scores],
    }
    APP.mkdir(exist_ok=True)
    # DuckDB spatial writes the GEOMETRY column as WKB plus GeoParquet "geo" metadata.
    # ArcGIS ParquetLayer reads only uncompressed, snappy or gzip (not zstd); gzip is smallest of those.
    out = str(APP / "cells.parquet").replace("'", "''")  # SQL string literal: escape quotes in the path
    con.execute(f"COPY cells TO '{out}' (FORMAT parquet, COMPRESSION gzip)")
    (APP / "meta.json").write_text(json.dumps(meta, indent=1))
    print(f"wrote {APP}/cells.parquet ({len(rows):,} cells) and meta.json (breaks {breaks})")


if __name__ == "__main__":
    main()

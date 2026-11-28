# /// script
# requires-python = ">=3.11"
# dependencies = ["duckdb", "altair", "pandas"]
# ///
"""Day-of-week x hour heatmap of AIS pings, with marginal bars."""

from pathlib import Path

import altair as alt
import duckdb

from build_h3 import SRC  # one AIS_DIR rule for every script

DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]
HOURS = list(range(24))
GRAY = "#9E9E9E"
W, H = 720, 280  # heatmap size; marginals share these

con = duckdb.connect()
con.execute("CREATE TABLE t AS SELECT BaseDateTime FROM read_csv($src)", {"src": SRC})  # read the CSVs once
cells = con.execute(
    "SELECT isodow(BaseDateTime) AS dow, hour(BaseDateTime) AS hour, count(*) AS n FROM t GROUP BY ALL ORDER BY ALL"
).df()
cells["day"] = cells["dow"].map(lambda d: DAYS[d - 1])
total = con.execute("SELECT count(*) FROM t").fetchone()[0]

day_tot = cells.groupby("day")["n"].sum().reindex(DAYS, fill_value=0)
hour_tot = cells.groupby("hour")["n"].sum().reindex(HOURS, fill_value=0)
print("Pings per day:\n" + day_tot.to_string())
print("\nPings per hour:\n" + hour_tot.to_string())
print(f"\nTotal pings: {total:,}")
assert day_tot.sum() == total, (day_tot.sum(), total)
assert hour_tot.sum() == total, (hour_tot.sum(), total)

x = alt.X("hour:O", title="Hour (UTC)", scale=alt.Scale(domain=HOURS))
y = alt.Y("day:O", title="Day", scale=alt.Scale(domain=DAYS))

heat = (
    alt.Chart(cells)
    .mark_rect()
    .encode(
        x=x,
        y=y,
        color=alt.Color("n:Q", title="AIS pings", scale=alt.Scale(scheme="viridis")),
        tooltip=["day", "hour", alt.Tooltip("n:Q", format=",")],
    )
    .properties(width=W, height=H)
)

top = (
    alt.Chart(hour_tot.rename_axis("hour").reset_index())
    .mark_bar(color=GRAY)
    .encode(
        x=x.axis(None),
        y=alt.Y("n:Q", title="Pings"),
        tooltip=["hour", alt.Tooltip("n:Q", format=",")],
    )
    .properties(width=W, height=90)
)

right = (
    alt.Chart(day_tot.rename_axis("day").reset_index())
    .mark_bar(color=GRAY)
    .encode(
        y=y.axis(None),
        x=alt.X("n:Q", title="Pings"),
        tooltip=["day", alt.Tooltip("n:Q", format=",")],
    )
    .properties(width=120, height=H)
)

chart = alt.vconcat(top, alt.hconcat(heat, right, spacing=5), spacing=5).properties(
    title=f"AIS pings by day of week and hour ({total:,} pings)"
)
# Inline SVG favicon (2x2 viridis grid), so the page needs no icon file.
FAVICON = (
    '<link rel="icon" href="data:image/svg+xml,<svg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 32 32\'>'
    "<rect width='15' height='15' fill='%23440154'/><rect x='17' width='15' height='15' fill='%2321918c'/>"
    "<rect y='17' width='15' height='15' fill='%235ec962'/><rect x='17' y='17' width='15' height='15' fill='%23fde725'/>"
    '</svg>">'
)
html = chart.to_html()
assert "<head>" in html and "<body>" in html, "Altair HTML template changed; favicon or Home link not inserted"
out = Path(__file__).parent / "app" / "heatmap.html"  # served by serve.py next to the other apps
out.write_text(html.replace("<head>", "<head>\n  " + FAVICON, 1).replace("<body>", '<body>\n  <a href="./">← Home</a>', 1))
print(f"Wrote {out}")

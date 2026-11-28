// "A Week at Sea": the AIS week as a turn-based hex strategy map. Canvas 2D, no libraries.
// Board and activity come from build_game.py (app/game.json). One turn = one hour.
const G = await (await fetch("./game.json")).json();
const T = G.hours;
const TERRAIN = [
  ["Deep water", "#1d4f73"], ["Coastal water", "#3f8fa8"], ["Grassland", "#8fae5a"], ["Forest", "#4f7d3f"],
  ["Hills", "#a08a5c"], ["Desert", "#d8c38a"], ["Tundra", "#c9d3cf"],
];
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const canvas = document.getElementById("map"), ctx = canvas.getContext("2d");
const $ = (id) => document.getElementById(id);

// --- Board: Web Mercator coordinates (radians), centers, per-tile hourly pings.
const merc = (lon, lat) => [lon * Math.PI / 180, Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360))];
const N = G.tiles.length;
const verts = G.tiles.map(([, , v]) => { const a = []; for (let i = 0; i < v.length; i += 2) a.push(...merc(v[i], v[i + 1])); return a; });
const center = verts.map((a) => { let x = 0, y = 0; const k = a.length / 2; for (let i = 0; i < a.length; i += 2) { x += a[i]; y += a[i + 1]; } return [x / k, y / k]; });
const terr = G.tiles.map((t) => t[1]);
const series = new Array(N).fill(null);
for (const [i, ...s] of G.activity) series[i] = s;
const ping = (i, t) => (series[i] ? series[i][t] : 0);
const weekTotal = series.map((s) => (s ? s.reduce((a, b) => a + b, 0) : 0));

// Fog of war: a tile clears at the first turn a ship is on it or on a neighbor tile.
const firstShip = series.map((s) => { if (!s) return Infinity; const t = s.findIndex((n) => n > 0); return t < 0 ? Infinity : t; });
const spacing = (() => { // typical neighbor distance in mercator units, measured on the board
  const sorted = center.map((c) => c[0]).map((_, i) => i).slice(0, 200)
    .map((i) => Math.min(...center.map((c, j) => (j === i ? Infinity : Math.hypot(c[0] - center[i][0], c[1] - center[i][1])))));
  return sorted.sort((a, b) => a - b)[sorted.length >> 1];
})();
const cellKey = (x, y) => `${Math.floor(x / spacing)},${Math.floor(y / spacing)}`;
const grid = new Map();
center.forEach(([x, y], i) => { const k = cellKey(x, y); (grid.get(k) ?? grid.set(k, []).get(k)).push(i); });
function near(x, y, r) { // tile indexes with centers within r of (x, y)
  const out = [], gx = Math.floor(x / spacing), gy = Math.floor(y / spacing), n = Math.ceil(r / spacing);
  for (let a = gx - n; a <= gx + n; a++) for (let b = gy - n; b <= gy + n; b++)
    for (const i of grid.get(`${a},${b}`) ?? []) if (Math.hypot(center[i][0] - x, center[i][1] - y) <= r) out.push(i);
  return out;
}
const reveal = center.map(([x, y]) => Math.min(...near(x, y, spacing * 1.3).map((j) => firstShip[j])));
const waterTiles = terr.filter((k) => k < 2).length;

// Ports: city level 1..5 from pings so far in their tile, on a log scale of the busiest port's week total.
const ports = G.ports.map(([name, i]) => {
  const cum = [], s = series[i] ?? new Array(T).fill(0);
  s.reduce((a, n, t) => (cum[t] = a + n), 0);
  return { name, i, cum, s };
});
const maxPort = Math.max(...ports.map((p) => p.cum[T - 1]));
const level = (c) => Math.max(1, Math.min(5, 1 + Math.floor((4 * Math.log1p(c)) / Math.log1p(maxPort))));

// --- View: scale (px per mercator unit) and offset; fit the board on load.
let scale = 1, ox = 0, oy = 0, turn = 0, hover = -1, dpr = 1;
function fit() {
  const xs = center.map((c) => c[0]), ys = center.map((c) => c[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const w = canvas.clientWidth - (canvas.clientWidth > 900 ? 270 : 0); // keep the board left of the side panel
  scale = Math.min(w / (x1 - x0), canvas.clientHeight / (y1 - y0)) * 0.98;
  ox = w / 2 - ((x0 + x1) / 2) * scale;
  oy = canvas.clientHeight / 2 + ((y0 + y1) / 2) * scale;
}
const sx = (x) => ox + x * scale, sy = (y) => oy - y * scale;

// Fog texture: dark noise, made once.
const fog = (() => {
  const c = document.createElement("canvas"); c.width = c.height = 96;
  const g = c.getContext("2d"), img = g.createImageData(96, 96);
  for (let p = 0; p < img.data.length; p += 4) { const v = 26 + Math.random() * 22; img.data.set([v, v + 2, v + 6, 255], p); }
  g.putImageData(img, 0, 0);
  return ctx.createPattern(c, "repeat");
})();

function hexPath(path, i) {
  const a = verts[i];
  path.moveTo(sx(a[0]), sy(a[1]));
  for (let k = 2; k < a.length; k += 2) path.lineTo(sx(a[k]), sy(a[k + 1]));
  path.closePath();
}

function boat(x, y, s) { // original glyph: hull plus a single sail
  ctx.beginPath(); ctx.moveTo(x - s, y); ctx.lineTo(x + s, y); ctx.lineTo(x + s * 0.6, y + s * 0.55); ctx.lineTo(x - s * 0.6, y + s * 0.55); ctx.closePath();
  ctx.fillStyle = "#3a2a1a"; ctx.fill();
  ctx.beginPath(); ctx.moveTo(x, y - s * 1.3); ctx.lineTo(x, y - s * 0.05); ctx.lineTo(x + s * 0.85, y - s * 0.05); ctx.closePath();
  ctx.fillStyle = "#f3e6c4"; ctx.fill(); ctx.strokeStyle = "rgba(0,0,0,0.55)"; ctx.lineWidth = 1; ctx.stroke();
}

let units = [];
function draw() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = fog; ctx.fillRect(0, 0, w, h);
  const pad = spacing * scale, inView = (i) => { const x = sx(center[i][0]), y = sy(center[i][1]); return x > -pad && x < w + pad && y > -pad && y < h + pad; };
  // One path per fill style keeps the canvas state changes to a handful per frame.
  const buckets = TERRAIN.map(() => new Path2D()), fogPath = new Path2D(), heat = [0, 1, 2, 3, 4].map(() => new Path2D());
  const maxNow = Math.max(1, ...units.map((i) => ping(i, turn)));
  for (let i = 0; i < N; i++) {
    if (!inView(i)) continue;
    if (reveal[i] > turn) { hexPath(fogPath, i); continue; }
    hexPath(buckets[terr[i]], i);
    const n = ping(i, turn);
    if (n && terr[i] < 2) hexPath(heat[Math.min(4, Math.floor((5 * Math.log1p(n)) / Math.log1p(maxNow + 1)))], i);
  }
  buckets.forEach((p, k) => { ctx.fillStyle = TERRAIN[k][1]; ctx.fill(p); });
  heat.forEach((p, k) => { ctx.fillStyle = `rgba(175, 238, 255, ${0.12 + k * 0.1})`; ctx.fill(p); });
  if (scale * spacing > 9) { // tile borders only when tiles are big enough to read
    ctx.lineWidth = 1; ctx.strokeStyle = "rgba(10, 20, 30, 0.28)";
    buckets.forEach((p) => ctx.stroke(p));
  }
  ctx.fillStyle = fog; ctx.fill(fogPath);
  ctx.strokeStyle = "rgba(0, 0, 0, 0.35)"; ctx.lineWidth = 1; ctx.stroke(fogPath);
  if (hover >= 0) { const p = new Path2D(); hexPath(p, hover); ctx.strokeStyle = "#ffe9a8"; ctx.lineWidth = 2; ctx.stroke(p); }

  const s = Math.max(3, Math.min(14, spacing * scale * 0.3));
  for (const i of units) if (inView(i)) boat(sx(center[i][0]), sy(center[i][1]), s * (0.6 + 0.4 * Math.log10(ping(i, turn)) / Math.log10(maxNow + 1)));
  ctx.font = "bold 12px Palatino, Georgia, serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
  for (const p of ports) {
    if (reveal[p.i] > turn || !inView(p.i)) continue;
    const x = sx(center[p.i][0]), y = sy(center[p.i][1]), lv = level(p.cum[turn]);
    ctx.beginPath(); ctx.arc(x, y, 6 + lv * 1.5, 0, Math.PI * 2);
    ctx.fillStyle = "#7a2f2a"; ctx.fill(); ctx.strokeStyle = "#d9b45a"; ctx.lineWidth = 2; ctx.stroke();
    ctx.fillStyle = "#efe6cf"; ctx.fillText(lv, x, y + 0.5);
    const label = p.name, tw = ctx.measureText(label).width + 12;
    ctx.fillStyle = "rgba(18, 24, 33, 0.88)"; ctx.fillRect(x - tw / 2, y - 26 - lv * 1.5, tw, 16);
    ctx.strokeStyle = "#d9b45a"; ctx.lineWidth = 1; ctx.strokeRect(x - tw / 2, y - 26 - lv * 1.5, tw, 16);
    ctx.fillStyle = "#efe6cf"; ctx.fillText(label, x, y - 18 - lv * 1.5);
  }
}

let raf = 0;
const redraw = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(draw); };

function setTurn(t) {
  turn = Math.max(0, Math.min(T - 1, t));
  units = [];
  let pings = 0;
  for (let i = 0; i < N; i++) { const n = ping(i, turn); if (!n) continue; pings += n; if (terr[i] < 2) units.push(i); }
  units.sort((a, b) => ping(b, turn) - ping(a, turn)); units.length = Math.min(units.length, 60);
  const explored = terr.reduce((a, k, i) => a + (k < 2 && reveal[i] <= turn), 0);
  const top = ports.reduce((a, p) => (p.s[turn] > (a?.s[turn] ?? -1) ? p : a), null);
  const d = new Date(Date.parse(`${G.dates[0]}T00:00:00Z`) + turn * 3600e3);
  $("turn").textContent = `Turn ${turn + 1} / ${T} · ${DAYS[d.getUTCDay()]} ${d.toISOString().slice(0, 13).replace("T", " ")}:00 UTC`;
  $("slider").value = turn;
  $("s-pings").textContent = pings.toLocaleString();
  $("s-units").textContent = units.length;
  $("s-explored").textContent = `${((100 * explored) / waterTiles).toFixed(1)} %`;
  $("s-port").textContent = top && top.s[turn] ? `${top.name} (${top.s[turn].toLocaleString()})` : "–";
  redraw();
}

// --- Controls
let timer = 0;
function play(on) {
  clearInterval(timer); timer = 0;
  $("play").textContent = on ? "❚❚" : "▶"; $("play").setAttribute("aria-label", on ? "Pause" : "Play");
  if (on) timer = setInterval(() => (turn >= T - 1 ? play(false) : setTurn(turn + 1)), 250);
}
$("play").onclick = () => play(!timer);
$("prev").onclick = () => { play(false); setTurn(turn - 1); };
$("next").onclick = () => { play(false); setTurn(turn + 1); };
$("slider").max = T - 1;
$("slider").oninput = (e) => { play(false); setTurn(+e.target.value); };
$("legend").innerHTML = TERRAIN.map(([n, c]) => `<span><i style="background:${c}"></i>${n}</span>`).join("") +
  `<span><i style="background:rgb(175,238,255)"></i>Traffic now</span><span><i style="background:#2a2e35"></i>Unexplored</span>`;

let dragging = null;
canvas.addEventListener("pointerdown", (e) => { dragging = { x: e.clientX, y: e.clientY }; canvas.classList.add("drag"); canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener("pointerup", () => { dragging = null; canvas.classList.remove("drag"); });
canvas.addEventListener("pointermove", (e) => {
  if (dragging) { ox += e.clientX - dragging.x; oy += e.clientY - dragging.y; dragging = { x: e.clientX, y: e.clientY }; $("tip").hidden = true; redraw(); return; }
  const r = canvas.getBoundingClientRect(), mx = (e.clientX - r.left - ox) / scale, my = (oy - (e.clientY - r.top)) / scale;
  const c = near(mx, my, spacing).sort((a, b) => Math.hypot(center[a][0] - mx, center[a][1] - my) - Math.hypot(center[b][0] - mx, center[b][1] - my))[0] ?? -1;
  if (c !== hover) { hover = c; redraw(); }
  const tip = $("tip");
  if (c < 0) { tip.hidden = true; return; }
  const fogged = reveal[c] > turn;
  tip.innerHTML = fogged ? "Unexplored" : `<b>${TERRAIN[terr[c]][0]}</b> · H3 ${G.tiles[c][0]}<br>Pings this turn: ${ping(c, turn).toLocaleString()}<br>Pings this week: ${weekTotal[c].toLocaleString()}` +
    (Number.isFinite(firstShip[c]) ? `<br>First ship: turn ${firstShip[c] + 1}` : "");
  tip.hidden = false;
  tip.style.left = `${Math.min(e.clientX + 14, innerWidth - tip.offsetWidth - 8)}px`;
  tip.style.top = `${Math.min(e.clientY + 14, innerHeight - tip.offsetHeight - 8)}px`;
});
canvas.addEventListener("pointerleave", () => { $("tip").hidden = true; hover = -1; redraw(); });
canvas.addEventListener("wheel", (e) => {
  e.preventDefault();
  const r = canvas.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top, k = Math.exp(-e.deltaY * 0.0015);
  ox = px - (px - ox) * k; oy = py - (py - oy) * k; scale *= k; redraw();
}, { passive: false });

function resize() {
  dpr = devicePixelRatio || 1;
  canvas.width = canvas.clientWidth * dpr; canvas.height = canvas.clientHeight * dpr;
  redraw();
}
addEventListener("resize", resize);
resize(); fit(); setTurn(0);

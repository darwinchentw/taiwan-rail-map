// Road markings painted on Mapbox Standard's road surface.
//   Position and width: the Mapbox road layer (mapbox-streets-v8, the same lines the basemap draws, and the basemap's own line-width rule)
//   Crosswalks and signals: Mapbox `structure` / `road` points
//   Lane counts and turn arrows: OpenStreetMap, from data/roads
//   Taipei City: real crosswalks and red/yellow lines, from data/taipei (scripts/build-taipei.py). fit 'survey' (the default on the
//   map) keeps everything at the coordinates of the city's data, takes each road's width from the 銑鋪區塊 road surface
//   blocks and draws that surface; where there is no block, Mapbox's road and width stay. fit 'mapbox' moves the city's marks onto Mapbox's roads
//   In 'survey' fit, lane lines, centre lines, stop lines and arrows on a block that OpenStreetMap has lanes for follow the
//   block's own centre line (part l, scripts/taipei_lanes.py, worked out when the tiles are built), not Mapbox's line
//   Taipei City, where a block has a street-level imagery reading (docs/data/taipei-marks, scripts/taipei-marks.py): that block's lanes,
//   lines, arrows, stop line, zones and 標字 as read (characters from Noto Sans CJK TC Bold, scripts/taipei-glyphs.py);
//   elsewhere as worked out above
//   Taipei City street furniture, from the same tiles: parking bays (停管處), signalled junctions, street lamps and traffic
//   signs (交工處, 公燈處), all at their data's coordinates in 'survey' fit (in 'mapbox' fit bays move to the road edge and lamps
//   and signs to its kerb). Lamp arms and sign faces turn to the nearest road; signal poles are placed from the junction's roads,
//   as the data gives only the junction.
//   3D models: docs/models/taipei (scripts/furniture_models.py), facing north at rotation 0
//   Shapes: 道路交通標誌標線號誌設置規則
// They are normal map layers in the `middle` slot, so Mapbox drapes them on the same surface as its roads.

export const RULE = {
  dash: [4, 6], line: .10,               // 第181、182條 行車分向線／車道線：線段4公尺、間距6公尺、線寬10公分
  dbl: .10,                              // 第165、167條 分向限制線／禁止變換車道線：雙線，線寬10公分、間隔10公分
  edge: .15,                             // 第183條 路面邊線：線寬15公分
  stop: .40, stopGap: 2.5,               // 第170條 停止線：線寬30至40公分，距行人穿越道線2至3公尺
  bars: { len: 4, w: .4, gap: .6, set: 3 }, // 第185條 枕木紋：長2至8公尺、寬40公分、間隔40至80公分，距橫交路面邊緣3至5公尺
  zebra: { len: 4, line: .1, w: .4, gap: .4 }, // 第186條 斑馬紋：兩平行線間距3至8公尺、線寬10公分，斜紋40公分、間隔40公分、45度
  curb: .10, curbIn: .30,                             // 第168、169條 禁止停車線（黃）、禁止臨時停車線（紅）：線寬10公分，距路面邊緣30公分
  noChange: 30,
  busDiamond: { len: 2.5, w: 1, every: 45 },        // 第174條 車種專用車道標線：菱形對角線縱向250、橫向100公分，每隔30至60公尺一組
  arrow: { len: 5, w: .2, head: 1.2, headW: .75, r: .8, tip: 4, again: 30 }, // 第188條 指向線
  bay: .10, bayIn: .25,                  // 第191條 停車位標線：白色（卸貨、計程車黃色），線寬10公分；靠路面邊緣
  kerbOut: .45                           // 標誌、燈桿、號誌桿立於路面邊緣外約45公分
};
const bearing = (x, y) => (Math.atan2(x, y) * 180 / Math.PI + 360) % 360;
const MIN_ZOOM = 15.5;

// Basemap road width in pixels (Mapbox Standard layers roads / bridge-roads / bridge-motorway-trunk-2)
const group = c => c === 'motorway' || c === 'trunk' ? 0 : c === 'primary' ? 1 : c === 'secondary' || c === 'tertiary' ? 2
  : c === 'motorway_link' || c === 'trunk_link' ? 3 : c === 'street' || c === 'street_limited' ? 4 : /_link$/.test(c) ? 5 : -1;
const W12 = [3.2, 3, 2.2, .8, .5, .4], W18 = [30, 28, 26, 20, 20, 18], W22 = [300, 280, 260, 200, 200, 180];
export function surfacePx(cls, z) {
  const g = group(cls); if (g < 0) return 0;
  const [z0, z1, a, b] = z < 18 ? [12, 18, W12[g], W18[g]] : [18, 22, W18[g], W22[g]];
  const t = Math.max(0, Math.min(1, (1.5 ** (z - z0) - 1) / (1.5 ** (z1 - z0) - 1)));
  return a + (b - a) * t;
}
export const metresPerPx = (lat, z) => 40075016.686 * Math.cos(lat * Math.PI / 180) / (512 * 2 ** z);

// ---- geometry in local metres ----
const local = (lng0, lat0) => { const ky = 111132.95, kx = 111319.49 * Math.cos(lat0 * Math.PI / 180);
  return { to: ([x, y]) => [(x - lng0) * kx, (y - lat0) * ky], back: ([x, y]) => [+(x / kx + lng0).toFixed(8), +(y / ky + lat0).toFixed(8)] }; };
function path(pts) {
  const p = [pts[0]]; for (const q of pts) if (Math.hypot(q[0] - p[p.length - 1][0], q[1] - p[p.length - 1][1]) > .05) p.push(q);
  if (p.length < 2) return null;
  const cum = [0]; for (let i = 1; i < p.length; i++) cum.push(cum[i - 1] + Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]));
  return { p, cum, len: cum[cum.length - 1] };
}
function at(g, s) {
  let a = 0, b = g.cum.length - 1; while (b - a > 1) { const m = (a + b) >> 1; if (g.cum[m] <= s) a = m; else b = m; }
  const P = g.p[a], Q = g.p[b], L = g.cum[b] - g.cum[a], f = Math.max(0, Math.min(1, (s - g.cum[a]) / L)), dx = (Q[0] - P[0]) / L, dy = (Q[1] - P[1]) / L;
  return { x: P[0] + (Q[0] - P[0]) * f, y: P[1] + (Q[1] - P[1]) * f, dx, dy };
}
// Point `o` metres to the left of the line at distance s; normals are blended at bends so offset lines stay joined
function off(g, s, o) {
  const c = at(g, s), a = at(g, Math.max(0, s - 1)), b = at(g, Math.min(g.len, s + 1));
  let dx = a.dx + b.dx, dy = a.dy + b.dy; const l = Math.hypot(dx, dy); if (l < .2) { dx = c.dx; dy = c.dy; } else { dx /= l; dy /= l; }
  return [c.x - dy * o, c.y + dx * o];
}
export function cut(R, C) {
  let out = R;
  for (const [c0, c1] of C) { const nx = []; for (const [a, b] of out) { if (c1 <= a || c0 >= b) { nx.push([a, b]); continue; } if (c0 > a) nx.push([a, c0]); if (c1 < b) nx.push([c1, b]); } out = nx; }
  return out.filter(([a, b]) => b - a > .05);
}
const clip = (R, a, b) => R.map(([x, y]) => [Math.max(x, a), Math.min(y, b)]).filter(([x, y]) => y - x > .05);
class Grid {
  constructor(c = 40) { this.c = c; this.m = new Map(); }
  add(x0, y0, x1, y1, v) { const c = this.c; for (let i = Math.floor(Math.min(x0, x1) / c); i <= Math.floor(Math.max(x0, x1) / c); i++) for (let j = Math.floor(Math.min(y0, y1) / c); j <= Math.floor(Math.max(y0, y1) / c); j++) { const k = i * 100003 + j, a = this.m.get(k); a ? a.push(v) : this.m.set(k, [v]); } }
  near(x, y, r) { const c = this.c, S = new Set(); for (let i = Math.floor((x - r) / c); i <= Math.floor((x + r) / c); i++) for (let j = Math.floor((y - r) / c); j <= Math.floor((y + r) / c); j++) { const a = this.m.get(i * 100003 + j); if (a) for (const v of a) S.add(v); } return S; }
}
function project(S, x, y) {
  const vx = S.x1 - S.x0, vy = S.y1 - S.y0, f = Math.max(0, Math.min(1, ((x - S.x0) * vx + (y - S.y0) * vy) / (S.l * S.l)));
  return { d: Math.hypot(S.x0 + vx * f - x, S.y0 + vy * f - y), s: S.s + f * S.l, f };
}
function segsOf(grid, g, v) {
  for (let i = 1; i < g.p.length; i++) { const [x0, y0] = g.p[i - 1], [x1, y1] = g.p[i], l = g.cum[i] - g.cum[i - 1]; grid.add(x0, y0, x1, y1, { r: v, x0, y0, x1, y1, l, s: g.cum[i - 1], dx: (x1 - x0) / l, dy: (y1 - y0) / l }); }
}

// ---- build ----
const TURNK = { through: 'S', left: 'L', slight_left: 'L', sharp_left: 'L', right: 'R', slight_right: 'R', sharp_right: 'R', reverse: 'U' };
const swapDir = a => a && { lf: a.lb, lb: a.lf, tf: a.tb, tb: a.tf, nopass: a.nopass };

/**
 * roads/points: GeoJSON-like features from Mapbox; osm: list of {co:[[lng,lat]], one, lf, lb, tf, tb, nopass}
 * city: list of Taipei tiles { s: [[outer, ...holes]], l: [{ cls, one, lf, lb, w, tf, tb, co }], c: [[kind, bar angle, ring]], r: [line], y: [line], w: [[width, ring]],
 *   p: [{ c: cat, ll, ang, a, b } or { c, ring }], L: [{ k, h, ll }], g: [ll], n: [{ m, ll }] } in lng/lat, or empty
 * Returns GeoJSON { lines, fills, surface, walks, bays, objs, lens } in lng/lat.
 */
export function buildMarks({ roads, points, osm, city = [], fit = 'mapbox', cache = null, center, zoom, radius }) {
  const snap = fit !== 'survey', T = local(center[0], center[1]), mpp = metresPerPx(center[1], zoom), R = [], seen = new Set();
  for (const f of roads) {
    const p = f.properties, G = f.geometry; if (group(p.class) < 0 || p.structure === 'tunnel') continue;
    const parts = G.type === 'LineString' ? [G.coordinates] : G.type === 'MultiLineString' ? G.coordinates : [];
    for (const co of parts) {
      const key = co.length + '|' + co[0] + '|' + co[co.length - 1]; if (seen.has(key)) continue; seen.add(key);
      const pts = co.map(T.to); if (!pts.some(([x, y]) => Math.hypot(x, y) < radius)) { let hit = false; for (let i = 1; i < pts.length && !hit; i++) { const a = pts[i - 1], b = pts[i], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; hit = project({ x0: a[0], y0: a[1], x1: b[0], y1: b[1], l, s: 0 }, 0, 0).d < radius; } if (!hit) continue; }
      const g = path(pts); if (!g) continue;
      const br = p.structure === 'bridge';
      R.push({ ...g, key, cls: p.class, gr: group(p.class), one: String(p.oneway) === 'true', lv: br ? Math.max(1, +p.layer || 1) : 0, w: surfacePx(p.class, zoom) * mpp, paint: group(p.class) !== 4 });
    }
  }
  // Taipei, 'survey' fit: each surveyed block with lanes is a road of its own, on the block's centre line and at its width.
  // Mapbox's roads draw no lane lines, centre lines or stop lines where one of these covers them.
  const TCLS = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary'], TL = [], tGrid = new Grid();
  if (!snap) for (const t of city) for (const b of t.l || []) {
    let pts = b.co.map(T.to); if (!pts.some(([x, y]) => Math.hypot(x, y) < radius + 60)) continue;
    // the medial axis wanders by a metre or so on a straight block and bent its lane lines: within 1.6 m of straight is straight
    { const [ax, ay] = pts[0], [bx, by] = pts[pts.length - 1], l = Math.hypot(bx - ax, by - ay); if (l > 20 && pts.every(([x, y]) => Math.abs((x - ax) * (by - ay) - (y - ay) * (bx - ax)) / l < 1.6)) pts = [pts[0], pts[pts.length - 1]]; }
    const g = path(pts); if (!g || g.len < 6) continue;
    const cls = TCLS[b.cls] || 'tertiary';
    const r = { ...g, key: 'tl' + b.co[0], cls, gr: group(cls), one: b.one, lv: 0, w: b.w, c0: 0, city: true, paint: true,
      tp: { lf: b.lf, lb: b.one ? 0 : b.lb, tf: b.tf, tb: b.one ? null : b.tb, nopass: false }, bus: b.bus || 0, mk: b.mk || null };
    R.push(r); TL.push(r); segsOf(tGrid, r, r); }
  // Is this point (heading dx, dy) on one of those blocks' roads, or within m metres past its sides or ends?
  const covered = (x, y, dx, dy, m = 1.5) => { for (const S of tGrid.near(x, y, 20 + m)) { if (Math.abs(S.dx * dx + S.dy * dy) < .8) continue; if (project(S, x, y).d < S.r.w / 2 + m) return true; } return false; };
  const grid = new Grid(); for (const r of R) segsOf(grid, r, r);

  // Taipei: road shapes, crosswalks and lines in local metres
  const WK = [], S0 = [], XW = [], CL = { r: [], yl: [] }, sGrid = new Grid(), xGrid = new Grid();
  const inRing0 = (Q, x, y) => { let c = false; for (let i = 0, j = Q.length - 1; i < Q.length; j = i++) if ((Q[i][1] > y) !== (Q[j][1] > y) && x < (Q[j][0] - Q[i][0]) * (y - Q[i][1]) / (Q[j][1] - Q[i][1]) + Q[i][0]) c = !c; return c; };
  const GONE = []; for (const t of city) for (const q of t.j || []) if (q[0] === 'cx') GONE.push(T.to(q[1]));
  const MOVED = []; for (const t of city) for (const q of t.j || []) if (q[0] === 'wk') MOVED.push(T.to(q[2]));
  const close = (P, m) => P.some(([x, y]) => Math.hypot(x, y) < radius + m);
  for (const t of city) {
    for (const rings of t.s) { const L = rings.map(q => q.map(T.to)); if (!close(L[0], 60)) continue; const o = { ll: rings, L }; S0.push(o);
      let a = 1e9, b = 1e9, c = -1e9, d = -1e9; for (const [x, y] of L[0]) { a = Math.min(a, x); b = Math.min(b, y); c = Math.max(c, x); d = Math.max(d, y); } o.bb = [a, b, c, d]; sGrid.add(a, b, c, d, o); }
    for (const [kind, ang, ring] of [...t.c, ...(t.j || []).filter(q => q[0] === 'cw').map(q => q.slice(1))]) { const L = ring.map(T.to); if (!close(L, 0) || L.length < 3) continue;
      if (GONE.length && t.c.some(q => q[2] === ring) && GONE.some(([x, y]) => inRing0(L, x, y))) continue;      // replaced by a newer one read from street-level imagery
      const th = ang / 10 * Math.PI / 180, u = [Math.cos(th), Math.sin(th)], n = [-u[1], u[0]], pu = L.map(q => q[0] * u[0] + q[1] * u[1]), pn = L.map(q => q[0] * n[0] + q[1] * n[1]);
      const o = { kind, L, u, n, u0: Math.min(...pu), u1: Math.max(...pu), n0: Math.min(...pn), n1: Math.max(...pn), sig: false }; o.cu = (o.u0 + o.u1) / 2; XW.push(o);
      const cx = L.reduce((q, v) => q + v[0], 0) / L.length, cy = L.reduce((q, v) => q + v[1], 0) / L.length; o.x = cx; o.y = cy; xGrid.add(cx, cy, cx, cy, o); }
    for (const [w, ring] of t.w || []) { const L = ring.map(T.to); if (L.length > 2 && close(L, 0) && !MOVED.some(([x, y]) => inRing0(L, x, y))) WK.push({ w, ring, L }); }
    for (const [kind, ring] of t.j || []) if (kind === 'wk') { const L = ring.map(T.to); if (close(L, 0)) WK.push({ w: 300, ring, L }); }   // the city's painted walkway, where street-level imagery has it
    for (const [k, out] of [['r', 'r'], ['y', 'yl']]) for (const l of t[k]) if (Math.hypot(...T.to(l[0])) < radius || Math.hypot(...T.to(l[l.length - 1])) < radius) CL[out].push(l);
  }
  const inRing = (Q, x, y) => { let c = false; for (let i = 0, j = Q.length - 1; i < Q.length; j = i++) if ((Q[i][1] > y) !== (Q[j][1] > y) && x < (Q[j][0] - Q[i][0]) * (y - Q[i][1]) / (Q[j][1] - Q[i][1]) + Q[i][0]) c = !c; return c; };
  const paved = (x, y) => { for (const o of sGrid.near(x, y, 0)) if (x >= o.bb[0] && x <= o.bb[2] && y >= o.bb[1] && y <= o.bb[3] && inRing(o.L[0], x, y) && !o.L.slice(1).some(h => inRing(h, x, y))) return true; return false; };
  // Real width of a road: step out to the edge of the paved shape, or halfway to the carriageway running alongside
  if (S0.length && !snap) for (const r of R) {
    if (r.lv || r.tp) continue;
    const hitC = cache && cache.get(r.key); if (hitC !== undefined && cache) { if (hitC) Object.assign(r, hitC); continue; }
    if (cache && Math.min(...r.p.map(([x, y]) => Math.hypot(x, y))) < radius - r.len) cache.set(r.key, null);
    const st = r.len / Math.max(1, Math.round(r.len / 15)), l = [], rr = []; let n = 0, hit = 0;
    for (let s = st / 2; s < r.len; s += st) { const c = at(r, s); n++; if (!paved(c.x, c.y)) continue; hit++;
      const lim = [30, 30];
      for (const S of grid.near(c.x, c.y, 40)) { const o = S.r; if (o === r || o.lv || o.gr === 4 && r.gr !== 4 || Math.abs(c.dx * S.dy - c.dy * S.dx) > .3) continue; const q = project(S, c.x, c.y); if (q.f <= 0 || q.f >= 1 || q.d < 2) continue;
        const side = (S.x0 + (S.x1 - S.x0) * q.f - c.x) * -c.dy + (S.y0 + (S.y1 - S.y0) * q.f - c.y) * c.dx > 0 ? 0 : 1; lim[side] = Math.min(lim[side], q.d / 2); }
      const go = sg => { const m = lim[sg > 0 ? 0 : 1]; let d = 0; while (d + .5 <= m && paved(c.x - c.dy * sg * (d + .5), c.y + c.dx * sg * (d + .5))) d += .5; return Math.min(m, d + .25); };
      l.push(go(1)); rr.push(go(-1)); }
    if (hit < n * .6) continue;
    // Junction mouths read too wide, so take the lower-middle value
    const lo = a => a.sort((p, q) => p - q)[Math.floor((a.length - 1) * .4)], wl = lo(l), wr = lo(rr);
    if (wl + wr >= 2.5) { r.w = wl + wr; r.c0 = (wl - wr) / 2; r.city = true; if (cache && cache.has(r.key)) cache.set(r.key, { w: r.w, c0: r.c0, city: true }); }
  }
  const sig = [], cw = [], pt = new Set();
  for (const f of points) { if (f.geometry.type !== 'Point') continue; const c = f.properties.class; if (c !== 'crosswalk' && c !== 'traffic_signals') continue;
    const k = c + f.geometry.coordinates; if (pt.has(k)) continue; pt.add(k); const q = T.to(f.geometry.coordinates); if (Math.hypot(q[0], q[1]) < radius + 60) (c === 'crosswalk' ? cw : sig).push(q); }
  const JN = []; for (const t of city) for (const ll of t.g || []) { const q = T.to(ll); if (Math.hypot(q[0], q[1]) < radius + 60) { sig.push(q); JN.push(q); } }
  const sigGrid = new Grid(); for (const q of sig) sigGrid.add(q[0], q[1], q[0], q[1], q);
  const signal = (x, y, r) => { for (const q of sigGrid.near(x, y, r)) if (Math.hypot(q[0] - x, q[1] - y) <= r) return true; return false; };

  // Which road's surface owns a point: among roads on the same level, the one it lies deepest inside. Bridges are drawn as
  // decks at their height, so a road under one keeps its markings.
  const owns = (r, x, y) => {
    let mine = Infinity; const N = (r.tp ? tGrid : grid).near(x, y, 20);      // a surveyed block's road only gives way to another
    for (const S of N) if (S.r === r) { const d = project(S, x, y).d; if (d < mine) mine = d; }
    const rel = mine / r.w;
    for (const S of N) { const o = S.r; if (o === r || o.lv !== r.lv) continue; const d = project(S, x, y).d; if (d > o.w / 2) continue; if (d / o.w < rel - .02) return false; }
    return true;
  };

  // Junctions
  for (const a of R) {
    a.cuts = [];
    // A surveyed block runs from one junction block to the next: its junctions are its two ends, signalled if a signal is near
    if (a.tp) { const e0 = at(a, 0), e1 = at(a, a.len); a.cw = [];
      a.zones = [[-6, 0, signal(e0.x - e0.dx * 8, e0.y - e0.dy * 8, 30)], [a.len, a.len + 6, signal(e1.x + e1.dx * 8, e1.y + e1.dy * 8, 30)]]; continue; }
    const tested = new Set();
    for (let i = 1; i < a.p.length; i++) {
      const [x0, y0] = a.p[i - 1], [x1, y1] = a.p[i], l = a.cum[i] - a.cum[i - 1], dx = (x1 - x0) / l, dy = (y1 - y0) / l;
      const N = new Set(); for (let t = 0; t <= l; t += 20) for (const S of grid.near(x0 + dx * t, y0 + dy * t, 22)) N.add(S);
      for (const S of grid.near(x1, y1, 4)) N.add(S);
      for (const S of N) {
        const b = S.r; if (b === a || b.lv !== a.lv || b.tp) continue;      // Mapbox's roads keep their own junctions
        const sn = Math.abs(dx * S.dy - dy * S.dx); if (sn < .35) continue;
        const den = dx * S.dy - dy * S.dx, ex = S.x0 - x0, ey = S.y0 - y0, u = (ex * S.dy - ey * S.dx) / den, v = (ex * dy - ey * dx) / den;
        if (u < -1.5 || u > l + 1.5 || v < -1.5 || v > S.l + 1.5) continue;
        const s = a.cum[i - 1] + Math.max(0, Math.min(l, u)), k = Math.round(s) + '|' + R.indexOf(b); if (tested.has(k)) continue; tested.add(k);
        const px = x0 + dx * u, py = y0 + dy * u, sg = signal(px, py, 22);
        if (b.gr === 4 && a.gr !== 4 && !sg) continue;            // an unsignalled lane doesn't break the main road's lines
        const cs = Math.sqrt(Math.max(0, 1 - sn * sn)), half = Math.min(25, b.w / 2 / sn + cs / sn * a.w / 2) + .3;
        a.cuts.push([s - half, s + half, sg]);
      }
    }
    a.cuts.sort((p, q) => p[0] - q[0]);
    const M = []; for (const c of a.cuts) { const l = M[M.length - 1]; if (l && c[0] <= l[1] + 14) { l[1] = Math.max(l[1], c[1]); l[2] = l[2] || c[2]; } else M.push(c.slice()); }
    a.zones = M; a.cw = [];
  }

  // Crosswalks: snap each Mapbox point to the road it crosses
  const nearReal = (x, y) => { for (const o of xGrid.near(x, y, 25)) if (Math.hypot(o.x - x, o.y - y) < 25) return true; if (S0.length) for (let i = 0; i < 16; i++) { const a = i * Math.PI / 4, q = i < 8 ? 8 : 20; if (paved(x + q * Math.cos(a), y + q * Math.sin(a))) return true; } return false; };
  for (const [x, y] of cw) {
    if (city.length && (paved(x, y) || nearReal(x, y))) continue;      // the city's own crosswalks replace Mapbox's here
    let best = null;
    for (const S of grid.near(x, y, 12)) { const q = project(S, x, y); if (q.d > S.r.w / 2 + 3) continue; const v = q.d + (S.r.lv ? 4 : 0); if (!best || v < best.v) best = { v, r: S.r, s: q.s }; }
    if (!best) continue;
    const r = best.r, h = RULE.bars.len / 2; let s = best.s, ok = true;
    for (const [a, b] of r.zones) { if (s < a - RULE.bars.set - h || s > b + RULE.bars.set + h) continue;
      const left = s - a < b - s, e = left ? a - RULE.bars.set - h : b + RULE.bars.set + h; if (Math.abs(e - s) > 14) ok = false; else s = e; }
    if (!ok || s - h < 0 || s + h > r.len || r.cw.some(c => Math.abs(c.s - s) < h * 2 + 1)) continue;
    const c = at(r, s); r.cw.push({ s, ladder: r.zones.some(([a, b]) => s > a - 35 && s < b + 35) || signal(c.x, c.y, 30), sig: signal(c.x, c.y, 15) });
  }

  // Which roads each real crosswalk goes over, so stop lines and lane lines end in front of it
  for (const o of XW) { o.sig = signal(o.x, o.y, 22); const h = (o.n1 - o.n0) / 2 + 1, seenR = new Set();
    // a surveyed block can end short of its crosswalk (安和路二段-12-順: 11 m): its end pieces look on up to 18 m past it
    for (const S of grid.near(o.x, o.y, h + (snap ? 6 : 20))) { const r = S.r; if (r.lv || seenR.has(r) || Math.abs(S.dx * o.u[0] + S.dy * o.u[1]) < .8) continue;
      const pa = (S.x0 - o.x) * o.n[0] + (S.y0 - o.y) * o.n[1], ua = (S.x0 - o.x) * o.u[0] + (S.y0 - o.y) * o.u[1], du = S.dx * o.u[0] + S.dy * o.u[1], t = -ua / du; const x0 = S.r.tp && S.s < .01 ? 18 : .5, x1 = S.r.tp && S.s + S.l > S.r.len - .01 ? 18 : .5; if (t < -x0 || t > S.l + x1) continue;
      const side = pa + t * (S.dx * o.n[0] + S.dy * o.n[1]); if (Math.abs(side) > h + 3) continue;
      seenR.add(r); const hb = Math.max(1, Math.min(4, (o.u1 - o.u0) / 2)); if (snap && r.cw.some(c => Math.abs(c.s - S.s - t) < c.hb + hb + .5)) continue;
      // where the crosswalk's outline starts and ends along this road, within its lanes: a slanting one's whole extent is
      // longer than what the road meets, and put the stop line too far back
      let c0 = S.s + t, h0 = (o.u1 - o.u0) / 2;
      if (!snap) { let a = 1e9, b = -1e9; for (const k of [-.35, 0, .35]) { const X = S.x0 - S.dy * k * r.w, Y = S.y0 + S.dx * k * r.w;
          for (let i = 0; i < o.L.length; i++) { const P = o.L[i], Q = o.L[(i + 1) % o.L.length], ex = Q[0] - P[0], ey = Q[1] - P[1], den = S.dx * ey - S.dy * ex; if (Math.abs(den) < 1e-6) continue;
            const v = ((P[0] - X) * S.dy - (P[1] - Y) * S.dx) / den, q = ((P[0] - X) * ey - (P[1] - Y) * ex) / den; if (v >= 0 && v <= 1) { a = Math.min(a, q); b = Math.max(b, q); } } }
        if (b - a > 1 && b - a <= h0 * 2 + .5) { c0 = S.s + (a + b) / 2; h0 = (b - a) / 2; } }
      r.cw.push({ s: c0, kind: o.kind, hb: snap ? hb : h0, real: true, sig: o.sig, ladder: o.kind < 2 }); } }

  // Red and yellow lines: find the road each stretch runs along and which side it is on, to redraw it at that road's edge
  for (const r of R) { r.kerb = { r: [[], []], yl: [[], []], w: [[], []], ww: [[0, 0], [0, 0]] }; r.bays = [[], []]; }
  // Parking bays in local metres
  const BAY = [];
  for (const t of city) for (const b of t.p || []) { let L;
    if (b.ring) L = b.ring.map(T.to);
    else { const [x, y] = T.to(b.ll), h = b.ang * Math.PI / 180, u = [Math.cos(h) * b.a / 2, Math.sin(h) * b.a / 2], v = [-Math.sin(h) * b.b / 2, Math.cos(h) * b.b / 2];
      L = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => [x + i * u[0] + j * v[0], y + i * u[1] + j * v[1]]); }
    const x = L.reduce((q, p) => q + p[0], 0) / L.length, y = L.reduce((q, p) => q + p[1], 0) / L.length; if (Math.hypot(x, y) < radius) BAY.push({ c: b.c, L, x, y }); }
  // The road a point stands beside: nearest same-level stretch, side streets weighed as nearer (as for red/yellow lines)
  const beside = (x, y, r0 = 22, lv = 0) => { let best = null;
    for (const S of grid.near(x, y, r0)) { if (S.r.lv !== lv) continue; const p = project(S, x, y); if (p.d > r0 || p.f <= 0 || p.f >= 1) continue; const v = Math.max(0, p.d - S.r.w / 2) + p.d / (S.r.gr === 4 ? 6 : 12); if (!best || v < best.v) best = { v, S, s: p.s, d: (x - S.x0) * -S.dy + (y - S.y0) * S.dx }; }
    return best && !(best.S.r.gr === 4 && best.v > 9) ? best : null; };
  const looseBays = [];
  // In 'survey' fit a bay stays where it was surveyed and its road only learns where it is, so lane lines stop at it
  for (const b of BAY) { const m = beside(b.x, b.y); if (!m) { looseBays.push(b); continue; } const S = m.S, sd = m.d > 0 ? 0 : 1;
    const Q = b.L.map(([x, y]) => [S.s + (x - S.x0) * S.dx + (y - S.y0) * S.dy, (x - S.x0) * -S.dy + (y - S.y0) * S.dx]);
    if (snap) S.r.bays[sd].push({ c: b.c, Q: Q.map(([s, d]) => [s, Math.abs(d)]) }); else { looseBays.push(b); S.r.bays[sd].push({ c: b.c, Q }); } }
  const loose = [];                          // painted walkways with no Mapbox road beside them stay where they were surveyed
  const runs = []; for (const k of ['r', 'yl']) for (const l of CL[k]) runs.push({ k, L: l.map(T.to) });
  for (const o of WK) runs.push({ k: 'w', L: [...o.L, o.L[0]], o });
  if (snap) for (const { k, L, o } of runs) { let got = 0;
    for (let i = 1; i < L.length; i++) { const [x0, y0] = L[i - 1], [x1, y1] = L[i], len = Math.hypot(x1 - x0, y1 - y0); if (len < (o ? Math.max(2, o.w / 50) : .3)) continue; const dx = (x1 - x0) / len, dy = (y1 - y0) / len, n = Math.ceil(len / 5);
      for (let q = 0; q < n; q++) { const a = len * q / n, b = len * (q + 1) / n, x = x0 + dx * (a + b) / 2, y = y0 + dy * (a + b) / 2; let best = null;
        for (const S of grid.near(x, y, 22)) { if (S.r.lv || Math.abs(S.dx * dx + S.dy * dy) < .9) continue; const p = project(S, x, y); if (p.d > 22 || p.f <= 0 || p.f >= 1) continue; const v = p.d / (S.r.gr === 4 ? 1 : 2.2); if (!best || v < best.v) best = { v, S, s: p.s }; }
        if (!best || best.S.r.gr === 4 && best.v > 9) continue;
        const S = best.S, left = (x - S.x0) * -S.dy + (y - S.y0) * S.dx > 0 ? 0 : 1, h = (b - a) / 2 + .05; S.r.kerb[k][left].push([best.s - h, best.s + h]); got++; if (o) { const W = S.r.kerb.ww[left]; W[0] += o.w / 100; W[1]++; } } }
    if (o && !got) loose.push(o); }
  else loose.push(...WK);
  const merge = a => { a.sort((p, q) => p[0] - q[0]); const o = []; for (const [x, y] of a) { const l = o[o.length - 1]; if (l && x <= l[1] + 1.2) l[1] = Math.max(l[1], y); else o.push([x, y]); } return o.filter(([x, y]) => y - x > .8); };

  // 高架: deck height above the ground from OpenStreetMap bridge ways (scripts/build-roads.mjs: layer x 6 m, eased down at the ends)
  const bg = new Grid();
  for (const W of osm || []) { if (!W.h) continue; const P = W.co.map(T.to); if (!P.some(([x, y]) => Math.hypot(x, y) < radius + 300)) continue;
    for (let i = 1; i < P.length; i++) { const [x0, y0] = P[i - 1], [x1, y1] = P[i], l = Math.hypot(x1 - x0, y1 - y0) || 1; bg.add(x0, y0, x1, y1, { x0, y0, x1, y1, l, dx: (x1 - x0) / l, dy: (y1 - y0) / l, h0: W.h[i - 1] / 10, h1: W.h[i] / 10 }); } }
  const deckAt = (x, y, dx, dy) => { let best = null;
    for (const S of bg.near(x, y, 14)) { if (Math.abs(S.dx * dx + S.dy * dy) < .8) continue; const f = Math.max(0, Math.min(1, ((x - S.x0) * S.dx + (y - S.y0) * S.dy) / S.l)), d = Math.hypot(S.x0 + (S.x1 - S.x0) * f - x, S.y0 + (S.y1 - S.y0) * f - y);
      if (d < 14 && (!best || d < best.d)) best = { d, h: S.h0 + (S.h1 - S.h0) * f }; }
    return best ? best.h : null; };

  // Lane data from OpenStreetMap
  const og = new Grid();
  for (const W of osm || []) { if (W.lf == null) continue; const pts = W.co.map(T.to); if (!pts.some(([x, y]) => Math.hypot(x, y) < radius + 300)) continue; const g = path(pts); if (g) segsOf(og, g, W); }
  const laneAt = (r, s) => { const c = at(r, s); let best = null;
    for (const S of og.near(c.x, c.y, 14)) { const W = S.r; if (W.one !== r.one) continue; const dot = S.dx * c.dx + S.dy * c.dy; if (Math.abs(dot) < .94 || (r.one && dot < 0)) continue;
      const d = project(S, c.x, c.y).d; if (d < 14 && (!best || d < best.d)) best = { d, W, rev: dot < 0 }; }
    return best ? { id: best.W, rev: best.rev } : null; };
  // Runs of a road with one lane layout. Where OpenStreetMap has no count, l is null: no lane lines, centre line or arrows there.
  const COV = { id: {}, rev: false };           // a stretch a surveyed block's road draws instead
  const runsOf = r => { if (r.tp) return [{ a: 0, b: r.len, l: r.tp }];
    const st = Math.max(4, r.len / Math.max(1, Math.round(r.len / 12))), raw = [], out = [];
    for (let s = 0; s < r.len - .01; s += st) { const m = Math.min(r.len, s + st / 2), c = TL.length ? at(r, m) : null;
      raw.push({ a: s, b: Math.min(r.len, s + st), m: c && covered(c.x, c.y, c.dx, c.dy) ? COV : laneAt(r, m) }); }
    const same = (p, q) => p && q && p.id === q.id && p.rev === q.rev;
    // Bridge a matching gap of up to 24 m between two pieces of the same road
    for (let i = 1; i < raw.length; i++) if (!raw[i].m) { let k = i; while (k < raw.length && !raw[k].m) k++; if (raw[i - 1].m && raw[k] && same(raw[i - 1].m, raw[k].m) && raw[k].a - raw[i].a <= 24.5) for (let q = i; q < k; q++) raw[q].m = raw[i - 1].m; i = k; }
    for (const q of raw) { const l = out[out.length - 1]; if (l && (same(l.m, q.m) || (!l.m && !q.m))) l.b = q.b; else out.push({ ...q }); }
    for (const q of out) { let A = null; q.cov = !!q.m && q.m.id === COV.id; if (q.m && !q.cov) { const W = q.m.id; A = { lf: W.lf, lb: W.one ? 0 : W.lb || 0, tf: W.tf, tb: W.tb, nopass: W.nopass }; if (q.m.rev) A = swapDir(A); }
      q.l = A && A.lf && (r.one || A.lb) ? A : null; }
    // An unknown stretch of up to 30 m between two known ones (where one OpenStreetMap way hands over to the next) is split
    // between its neighbours, so the lines run on through it
    // A short stretch between two surveyed blocks is the junction between them: theirs too, so nothing is drawn there
    for (let i = 1; i < out.length - 1; i++) if (!out[i].cov && out[i - 1].cov && out[i + 1].cov && out[i].b - out[i].a <= 25) { out[i].cov = true; out[i].l = null; }
    for (let i = 1; i < out.length - 1; i++) if (!out[i].l && !out[i].cov && out[i - 1].l && out[i + 1].l && out[i].b - out[i].a <= 30) {
      const mid = (out[i].a + out[i].b) / 2; out[i - 1].b = mid; out[i + 1].a = mid; out.splice(i, 1); i--; }
    return out; };

  // Lane layout of every road's runs. On a surveyed road the kerbside parking bays are taken off the width first: where
  // a side of the run has any bays, the lanes end at the bays' inner edge (their median, from this road's middle).
  // The lanes share what is left, at most 3.5 m each; anything beyond that stays blank at the sides.
  const bayEdge = (r, run, sd) => { if (!r.city || snap) return null; const dir = sd ? -1 : 1, iv = [], dep = [];
    for (const { Q } of r.bays[sd]) { let s0 = 1e9, s1 = -1e9, inner = 1e9; for (const [s, d] of Q) { s0 = Math.min(s0, s); s1 = Math.max(s1, s); inner = Math.min(inner, dir * (d - (r.c0 || 0))); }
      const a = Math.max(s0, run.a), b = Math.min(s1, run.b); if (b > a && inner > 0) { iv.push([a, b]); dep.push(inner); } }
    if (!iv.length) return null;
    dep.sort((p, q) => p - q); return dep[dep.length >> 1]; };
  // 公車專用道 (part l's bus flags): a 3.5 m bus lane next to the middle (內側) or at the kerb (外側), on a one-way road its
  // left or right side. The general lanes share what is left, as many of OpenStreetMap's as fit at the 市區道路及附屬工程
  // 設計規範 minimum width. bus lists each bus lane: from a to b across, sep the side met by the general lanes, d its way.
  const MINW = { motorway: 3.25, trunk: 3, primary: 3, secondary: 3 }, BW = 3.5;
  const busLayout = (r, known, lf, lb, A0, A1) => { const W = A0 + A1, minW = MINW[r.cls] || 2.8, outer = r.bus & 16;
    if (!lb) { let n = lf; while (n > 1 && (W - BW) / n < minW) n--; const L = Math.min(3.5, Math.max(1, (W - BW) / n));
      const lo = outer ? -A1 + BW : A0 - BW - n * L, hi = lo + n * L;
      return { known, lf: n, lb: 0, lo, hi, L, yc: hi, fLo: lo, fHi: hi, bLo: hi, bus: [outer ? { a: -A1, b: -A1 + BW, sep: -A1 + BW, d: 1 } : { a: hi, b: hi + BW, sep: hi, d: 1 }] }; }
    const fB = r.bus & 128 ? 0 : BW, bB = r.bus & 64 ? 0 : BW, G = W - fB - bB; let nf = lf, nb = lb;
    while (nf + nb > 2 && G / (nf + nb) < minW) { if (nf >= nb) nf--; else nb--; }
    const L = Math.min(3.5, Math.max(1, G / (nf + nb))), used = fB + bB + (nf + nb) * L, s0 = (A0 - A1) / 2 - used / 2, bus = [];
    let fLo, fHi, yc, bLo;
    if (outer) { fLo = s0 + fB; fHi = fLo + nf * L; yc = fHi; bLo = yc; if (fB) bus.push({ a: s0, b: fLo, sep: fLo, d: 1 }); if (bB) bus.push({ a: bLo + nb * L, b: bLo + nb * L + bB, sep: bLo + nb * L, d: -1 }); }
    else { fLo = s0; fHi = s0 + nf * L; yc = fHi + fB; bLo = yc + bB; if (fB) bus.push({ a: fHi, b: yc, sep: fHi, d: 1 }); if (bB) bus.push({ a: yc, b: bLo, sep: bLo, d: -1 }); }
    return { known, lf: nf, lb: nb, lo: s0, hi: s0 + used, L, yc, fLo, fHi, bLo, bus, busIn: !outer }; };
  for (const r of R) { const full = Math.max(1, r.w - 2 * (RULE.edge + .1)); r.RS = r.paint ? runsOf(r) : [];
    r.LY = r.RS.map(run => { const known = run.l, { lf, lb } = known || { lf: 1, lb: r.one ? 0 : 1 }, n = lf + lb;
      let A0 = Math.min(full / 2, bayEdge(r, run, 0) ?? full / 2), A1 = Math.min(full / 2, bayEdge(r, run, 1) ?? full / 2);
      if (A0 + A1 < n * 2.5) A0 = A1 = full / 2;       // the bays can't really leave less than 2.5 m a lane: they belong elsewhere
      if (r.bus && known) return busLayout(r, known, lf, lb, A0, A1);
      const U = r.city ? Math.min(A0 + A1, n * 3.5) : full, mid = r.city ? (A0 - A1) / 2 : 0, lo = mid - U / 2, L = U / n;
      return { known, lf, lb, lo, hi: mid + U / 2, L, yc: lo + lf * L, fLo: lo, fHi: lo + lf * L, bLo: lo + lf * L, bus: [] }; }); }
  // Roads that run on into each other: this one's end meets the other's start (same way round) or its end (drawn backwards)
  for (const r of R) { if (!r.paint) continue;
    for (const [end, key] of [[true, 'next'], [false, 'prev']]) { const c = at(r, end ? r.len : 0), dx = end ? c.dx : -c.dx, dy = end ? c.dy : -c.dy; let best = null;
      for (const S of grid.near(c.x, c.y, 2)) { const q = S.r; if (q === r || !q.paint || q.lv !== r.lv || !q.tp !== !r.tp) continue;
        for (const qe of [false, true]) { const e = at(q, qe ? q.len : 0); if (Math.hypot(e.x - c.x, e.y - c.y) > 1.5) continue;
          const ox = qe ? -e.dx : e.dx, oy = qe ? -e.dy : e.dy; if (ox * dx + oy * dy < .9) continue;          // carries straight on
          if (end !== qe) { if (!best) best = { q, rev: false }; } else if (!best) best = { q, rev: true }; } }
      r[key] = best; } }
  // 高架 height profiles. Elevated pieces that run on into each other are chained into one viaduct; along it the deck height
  // (from OpenStreetMap, else 6 m a level) is cleaned of odd samples, held to a 4 % grade, and ends at the road it meets:
  // the ground where it comes down to a street, or the height of another viaduct it joins.
  { const B = R.filter(r => r.lv), GRADE = .04, STEP = 5;
    const ends = r => [0, r.len].map(s => { const c = at(r, s); return { x: c.x, y: c.y, dx: s ? c.dx : -c.dx, dy: s ? c.dy : -c.dy }; });
    for (const r of B) { r.bl = [null, null]; const E = ends(r);
      for (let k = 0; k < 2; k++) { const e = E[k];
        for (const S of grid.near(e.x, e.y, 2)) { const q = S.r; if (q === r || !q.lv) continue; const F = ends(q);
          for (let j = 0; j < 2; j++) if (Math.hypot(F[j].x - e.x, F[j].y - e.y) < 1.5 && -(F[j].dx * e.dx + F[j].dy * e.dy) > .7) r.bl[k] = { q, j }; } } }
    const rawAt = (x, y, dx, dy, lv) => { const h = deckAt(x, y, dx, dy); return h == null ? lv * 6 : h; };
    const seen = new Set();
    for (const r0 of B) { if (seen.has(r0)) continue;
      // walk back to the chain's first piece, then forward along it
      let r = r0, fromEnd = 0, guard = 0; while (r.bl[fromEnd] && !seen.has(r.bl[fromEnd].q) && r.bl[fromEnd].q !== r0 && guard++ < 200) { const { q, j } = r.bl[fromEnd]; r = q; fromEnd = 1 - j; }
      const chain = []; let at0 = 0; guard = 0;
      for (let cur = r, inEnd = fromEnd; cur && !seen.has(cur) && guard++ < 400;) { seen.add(cur); const rev = inEnd === 1; chain.push({ r: cur, rev, off: at0 }); at0 += cur.len;
        const nx = cur.bl[1 - inEnd]; if (!nx) break; cur = nx.q; inEnd = nx.j; }
      const L = at0, n = Math.max(2, Math.ceil(L / STEP) + 1), H = new Array(n);
      const where = t => { let c = chain[chain.length - 1]; for (const k of chain) if (t <= k.off + k.r.len) { c = k; break; } const sl = Math.max(0, Math.min(c.r.len, t - c.off)); return { c, s: c.rev ? c.r.len - sl : sl }; };
      for (let i = 0; i < n; i++) { const { c, s } = where(L * i / (n - 1)), p = at(c.r, s); H[i] = rawAt(p.x, p.y, p.dx, p.dy, c.r.lv); }
      // what each end of the viaduct meets: another viaduct (its height there) or a street (the ground)
      const anchor = k => { const c = k ? chain[chain.length - 1] : chain[0], s = (k ? !c.rev : c.rev) ? c.r.len : 0, p = at(c.r, s);
        for (const S of grid.near(p.x, p.y, 3)) { const q = S.r; if (!q.lv || chain.some(z => z.r === q)) continue; const pr = project(S, p.x, p.y); if (pr.d < q.w / 2 + 1) return rawAt(p.x, p.y, S.dx, S.dy, q.lv); }
        return 0; };
      const A0 = anchor(0), A1 = anchor(1);
      // odd samples out: the median of each 55 m
      const M = H.map((_, i) => { const w = H.slice(Math.max(0, i - 5), i + 6).sort((a, b) => a - b); return w[w.length >> 1]; });
      // ramps: no steeper than the grade from each end's anchor; then the grade both ways along the whole viaduct
      const g = GRADE * L / (n - 1);
      for (let i = 0; i < n; i++) M[i] = Math.min(M[i], A0 + g * i, A1 + g * (n - 1 - i));
      M[0] = A0; M[n - 1] = A1;
      for (let i = 1; i < n; i++) M[i] = Math.max(M[i - 1] - g, Math.min(M[i - 1] + g, M[i]));
      for (let i = n - 2; i >= 0; i--) M[i] = Math.max(M[i + 1] - g, Math.min(M[i + 1] + g, M[i]));
      for (let pass = 0; pass < 2; pass++) { const C = M.slice(); for (let i = 1; i < n - 1; i++) { let t = 0, w = 0; for (let k = -4; k <= 4; k++) { const j = i + k; if (j < 0 || j >= n) continue; t += C[j]; w++; } M[i] = t / w; } M[0] = A0; M[n - 1] = A1; }
      for (const c of chain) { const off = c.off, rev = c.rev, len = c.r.len;
        c.r.zProf = s => { const t = off + (rev ? len - s : s), f = Math.max(0, Math.min(n - 1, t / L * (n - 1))), i = Math.min(n - 2, Math.floor(f)); return M[i] + (M[i + 1] - M[i]) * (f - i); }; } } }
  const lines = [], fills = [], walks = [], bayFill = [], decks = [], deckMarks = [], deckBits = [];
  const ringLL = L => { const q = L.map(T.back); q.push(q[0]); return q; };
  const LB = { pk: [], pky: [] };              // bays drawn where they were surveyed
  for (const b of looseBays) { LB[b.c === 2 ? 'pky' : 'pk'].push(ringLL(b.L)); if (b.c === 3) bayFill.push({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ringLL(b.L)] } }); }
  for (const k in LB) if (LB[k].length) lines.push({ type: 'Feature', properties: { k }, geometry: { type: 'MultiLineString', coordinates: LB[k] } });
  let nBay = looseBays.length;
  for (const o of loose) walks.push({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[...o.ring, o.ring[0]]] } });
  let nWalk = loose.length, nKerb = 0, nArrow = 0, nStop = 0, nCw = 0;
  for (const r of R) {
    const H = r.w / 2, MW = { w: [], e: [], y: [], r: [], yl: [], pk: [], pky: [] }, PO = [], PY = [], BZ = [[], []];
    const c0 = r.c0 || 0, pos = (s, o) => off(r, s, o + c0), keep = (s, o) => { const [x, y] = pos(s, o); return owns(r, x, y); };
    // one solid piece, split so the parts under a bridge or on another road's surface are dropped; o is an offset, or a
    // function of s for a line that moves sideways (a lane change taper)
    const long = (kind, a, b, o) => {
      a = Math.max(0, a); b = Math.min(r.len, b); if (b - a < .1) return;
      const of = typeof o === 'function' ? o : () => o, n = Math.max(1, Math.ceil((b - a) / 4)); let cur = null; const bends = r.cum.filter(c => c > a && c < b);
      const flush = () => { if (!cur) return; const S = [cur[0], ...bends.filter(c => c > cur[0] + .05 && c < cur[1] - .05), cur[1]];
        if (typeof o === 'function') for (let x = Math.ceil(cur[0] / 2) * 2; x < cur[1]; x += 2) if (x > cur[0] + .05) S.push(x);
        S.sort((p, q) => p - q); MW[kind].push(S.map(s => T.back(pos(s, of(s))))); cur = null; };
      for (let i = 0; i < n; i++) { const p = a + (b - a) * i / n, q = a + (b - a) * (i + 1) / n; if (keep((p + q) / 2, of((p + q) / 2))) { if (cur) cur[1] = q; else cur = [p, q]; } else flush(); }
      flush(); };
    const solid = (kind, RR, o) => { for (const [a, b] of RR) long(kind, a, b, o); };
    const dashed = (kind, RR, o) => { const [on, gap] = RULE.dash, P = on + gap; for (const [a, b] of RR) for (let x = Math.floor(a / P) * P; x < b; x += P) { const p = Math.max(a, x), q = Math.min(b, x + on); if (q - p > .3) long(kind, p, q, o); } };
    const poly = Q => { const q = Q.map(T.back); let A = 0; for (let i = 0; i < Q.length; i++) { const a = Q[i], b = Q[(i + 1) % Q.length]; A += a[0] * b[1] - b[0] * a[1]; } if (A < 0) q.reverse(); q.push(q[0]); PO.push([q]); };
    const box = (a, b, o0, o1) => { if (a < 0 || b > r.len || o1 - o0 < .02 || !keep((a + b) / 2, (o0 + o1) / 2)) return; poly([pos(a, o0), pos(b, o0), pos(b, o1), pos(a, o1)]); };

    // 枕木紋／斑馬紋行人穿越道線
    for (const c of r.cw) { if (c.real && !snap) continue; const p0 = at(r, c.s); if (Math.hypot(p0.x, p0.y) > radius) continue; const n0 = PO.length;
      const Lh = c.hb || RULE.bars.len / 2; if (c.ladder) { const B = { ...RULE.bars, ...(c.real ? { gap: c.kind === 1 ? .8 : .4 } : {}) }, n = Math.floor((r.w + B.gap - .2) / (B.w + B.gap)), st = -(n * B.w + (n - 1) * B.gap) / 2; for (let i = 0; i < n; i++) { const o = st + i * (B.w + B.gap); box(c.s - Lh, c.s + Lh, o, o + B.w); } }
      else { const Z = RULE.zebra, u0 = c.s - (c.hb ? Math.max(1.5, c.hb) : Z.len / 2), u1 = c.s + (c.hb ? Math.max(1.5, c.hb) : Z.len / 2), a0 = u0 + Z.line, a1 = u1 - Z.line, per = (Z.w + Z.gap) * Math.SQRT2, sw = Z.w * Math.SQRT2, cl = v => Math.max(-H, Math.min(H, v));
        box(u0, a0, -H, H); box(a1, u1, -H, H);
        const n = 8; for (let v0 = -H - (a1 - a0) - sw; v0 < H; v0 += per) for (let j = 0; j < n; j++) { const ua = a0 + (a1 - a0) * j / n, ub = a0 + (a1 - a0) * (j + 1) / n, va = v0 + ua - a0, vb = v0 + ub - a0;
          if (Math.max(va, vb) >= H || Math.min(va, vb) + sw <= -H) continue; if (keep((ua + ub) / 2, cl((va + vb + sw) / 2))) poly([pos(ua, cl(va)), pos(ub, cl(vb)), pos(ub, cl(vb + sw)), pos(ua, cl(va + sw))]); } }
      if (PO.length > n0) nCw++; }

    // 禁止臨時停車線（紅）、禁止停車線（黃）：距路面邊緣30公分
    const kb = [[], []];
    if (!snap) for (const sd of [0, 1]) { const dir = sd ? -1 : 1;     // surveyed bays: how far in from this road's real middle they reach
      BZ[sd] = r.bays[sd].map(({ Q }) => { let s0 = 1e9, s1 = -1e9, inner = 1e9; for (const [s, d] of Q) { s0 = Math.min(s0, s); s1 = Math.max(s1, s); inner = Math.min(inner, dir * (d - (r.c0 || 0))); } return [s0 - .1, s1 + .1, Math.max(.3, inner)]; }); }
    if (snap) for (const sd of [0, 1]) { const dir = sd ? -1 : 1, o = dir * (H - RULE.curbIn), zc = r.zones.map(([a, b]) => [a, b]), red = cut(merge(r.kerb.r[sd]), zc), yel = cut(cut(merge(r.kerb.yl[sd]), red), zc); // 標線型人行道：綠色鋪面，靠車道側以15公分路面邊線分隔；該處紅黃線畫在人行道外側（車道側）
      const wk = cut(merge(r.kerb.w[sd]), zc), ws = r.kerb.ww[sd], ww = Math.min(ws[0] / (ws[1] || 1), r.w / 4);
      for (const [a, b] of wk) { const A = Math.max(0, a), E = Math.min(r.len, b), n = Math.max(1, Math.ceil((E - A) / 4)); for (let i = 0; i < n; i++) { const p = A + (E - A) * i / n, q = A + (E - A) * (i + 1) / n; if (!keep((p + q) / 2, dir * (H - ww / 2))) continue; const Q = [pos(p, dir * H), pos(q, dir * H), pos(q, dir * (H - ww)), pos(p, dir * (H - ww))].map(T.back); if (!sd) Q.reverse(); Q.push(Q[0]); walks.push({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [Q] } }); } nWalk++; }
      solid('e', wk, dir * (H - ww - RULE.edge / 2));
      const inner = dir * (H - ww - RULE.edge - .15);
      // 停車格: moved out to this road's edge (inside a painted walkway where there is one), keeping shape and angle.
      // Bays that touch along the road move as one block, so rows parked back to back keep their spacing instead of
      // landing on the same kerb line; a bay that would still cover one already drawn is left out.
      const bz = [], B = [];
      for (const b of r.bays[sd]) { let s0 = 1e9, s1 = -1e9, d0 = 1e9, d1 = -1e9; for (const [s, d] of b.Q) { s0 = Math.min(s0, s); s1 = Math.max(s1, s); d0 = Math.min(d0, d); d1 = Math.max(d1, d); }
        if (s1 >= 0 && s0 <= r.len) B.push({ b, s0, s1, d0, d1 }); }
      B.sort((p, q) => p.s0 - q.s0);
      for (let i = 0; i < B.length;) { let j = i, end = B[i].s1, out = B[i].d1;
        while (j + 1 < B.length && B[j + 1].s0 < end + .5) { j++; end = Math.max(end, B[j].s1); out = Math.max(out, B[j].d1); }
        for (let k = i; k <= j; k++) B[k].out = out; i = j + 1; }
      const drawn = [], hits = (a0, a1, e0, e1) => drawn.some(q => { const os = Math.min(a1, q[1]) - Math.max(a0, q[0]), od = Math.min(e1, q[3]) - Math.max(e0, q[2]); return os > 0 && od > 0 && os * od > .15 * Math.min((a1 - a0) * (e1 - e0), (q[1] - q[0]) * (q[3] - q[2])); });
      for (const { b, s0, s1, d0, d1, out } of B) {
        const inWalk = wk.some(([a, c]) => s1 > a && s0 < c), edge = H - (inWalk ? ww + RULE.edge + .1 : RULE.bayIn), sh = edge - out;
        if (d0 + sh < .3 || hits(s0, s1, d0 + sh, d1 + sh)) continue;      // no room on this road, or it would cover another bay
        const Q = b.Q.map(([s, d]) => [Math.max(0, Math.min(r.len, s)), dir * (d + sh)]);
        if (!keep((s0 + s1) / 2, dir * ((d0 + d1) / 2 + sh))) continue;
        drawn.push([s0, s1, d0 + sh, d1 + sh]);
        const ring = Q.map(([s, o]) => T.back(pos(s, o))); ring.push(ring[0]); MW[b.c === 2 ? 'pky' : 'pk'].push(ring);
        if (b.c === 3) bayFill.push({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [sd ? ring.slice().reverse() : ring] } });
        bz.push([s0 - .1, s1 + .1, Math.max(.3, d0 + sh)]); nBay++; }
      BZ[sd] = bz; const bayR = merge(bz.map(([a, b]) => [a, b]));
      for (const [k, L] of [['r', cut(red, bayR)], ['yl', cut(yel, bayR)]]) { solid(k, cut(L, wk), o); for (const [a, b] of wk) solid(k, clip(L, a, b), inner); }
      kb[sd] = [...red, ...yel, ...wk, ...bayR]; nKerb += red.length + yel.length; }
    // Lines that would run through a bay stop at it
    const bayCut = (RR, o) => { const z = BZ[o > 0 ? 0 : 1].filter(([, , d]) => Math.abs(o) > d - .25); return z.length ? cut(RR, z.map(([a, b]) => [a, b])) : RR; };
    const inBay = (o, a, b) => BZ[o > 0 ? 0 : 1].some(([x, y, d]) => Math.abs(o) > d - 1.5 && x < Math.max(a, b) && y > Math.min(a, b));

    if (r.paint) {
      // Where each direction stops: before the crosswalk on its side of a signalled junction, else 1 m before the junction
      const stops = [], hb = RULE.bars.len / 2;
      // a street-level imagery reading (docs/data/taipei-marks) gives the way's own distance from the stop line to the crosswalk
      const gapOf = d => { const M = r.mk && r.mk[d > 0 ? 'f' : 'b']; return M && M.s != null ? M.s : RULE.stopGap; };
      for (const [a, b, sg] of r.zones) { if (!sg) continue;
        for (const d of r.one ? [1] : [1, -1]) { const e = d > 0 ? a : b, own = r.tp && (d > 0 ? a >= r.len - .01 : b <= .01), c = r.cw.filter(c => (own || d * ((a + b) / 2 - c.s) > 0) && d * (e - c.s) >= (c.real ? r.tp ? -18 : -10 : 0) && d * (e - c.s) < 25).sort((p, q) => d * (p.s - q.s))[0];
          let s = c ? c.s - d * ((c.hb || hb) + gapOf(d)) : e - d; if (own && d * (s - e) > -1) s = e - d;   // never past the block's own end
          if (d > 0 ? s > 16 : s < r.len - 16) stops.push({ s, d, to: e }); } }
      for (const c of r.cw) if (c.sig && !r.zones.some(([a, b]) => c.s > a - 35 && c.s < b + 35)) for (const d of r.one ? [1] : [1, -1]) { const s = c.s - d * ((c.hb || hb) + RULE.stopGap); if (s > 4 && s < r.len - 4) stops.push({ s, d, to: c.s }); }
      // Traffic leaving a junction doesn't stop at the crosswalk right after it
      for (let i = stops.length - 1; i >= 0; i--) { const t = stops[i]; if (r.tp && r.one && r.mk && r.mk.f && r.mk.f.s != null && (r.mk.f.z || []).some(z => z[0] === 'MB') && t.to >= r.len - .01) continue;   // a short block with its stop line read
        if (r.zones.some(([a, b]) => { const q = t.d > 0 ? t.s - b : a - t.s; return q > -1 && q < 20; })) stops.splice(i, 1); }
      // A surveyed block's road draws its own stop lines; Mapbox's road doesn't add one at its mouth
      if (!r.tp && TL.length) for (let i = stops.length - 1; i >= 0; i--) { const c = at(r, stops[i].s); if (covered(c.x, c.y, c.dx, c.dy, 8)) stops.splice(i, 1); }
      const cross = [...r.zones.map(([a, b]) => [a, b]), ...r.cw.map(c => [c.s - (c.hb || hb) - .5, c.s + (c.hb || hb) + .5])];
      const RS = r.RS, LY = r.LY, in_ = RULE.edge + .1, full = Math.max(1, r.w - 2 * in_), c0r = r.c0 || 0;
      // Where the layout changes from one run to the next (or from this road to the one it runs on into), lines that carry
      // on move across over 30 m, 15 m each side of the join, where it moves by at most 1.5 m
      const TAPER = 15, ease = t => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);
      const fits = (p, q) => p && q && p.known && q.known && !p.lb === !q.lb;
      // the layout across a join to another road, as an offset in this road's frame
      const across = (J, end) => { if (!J) return null; const q = J.q, l = end ? q.LY[0] : q.LY[q.LY.length - 1], k = J.rev ? -1 : 1;
        if (!l) return null; const m = J.rev ? { known: l.known, lf: l.lb, lb: l.lf, lo: -l.hi, hi: -l.lo, L: l.L, yc: -l.yc, fLo: -(l.bLo + l.lb * l.L), fHi: -l.bLo, bLo: -l.fHi } : l, sh = k * (q.c0 || 0) - c0r;
        return { l: m, sh }; };
      const moving = (ri, val) => { const run = RS[ri], cur = val(LY[ri]);
        let pv = ri > 0 && RS[ri - 1].b === run.a && fits(LY[ri - 1], LY[ri]) ? val(LY[ri - 1]) : null, nv = ri < RS.length - 1 && RS[ri + 1].a === run.b && fits(LY[ri], LY[ri + 1]) ? val(LY[ri + 1]) : null;
        if (ri === 0 && run.a < .5) { const x = across(r.prev, false); if (x && fits(x.l, LY[ri])) pv = val(x.l) + x.sh; }
        if (ri === RS.length - 1 && run.b > r.len - .5) { const x = across(r.next, true); if (x && fits(LY[ri], x.l)) nv = val(x.l) + x.sh; }
        // a shift of more than 1.5 m is not one lane line drifting over but another road's layout: no swerve, the line just ends
        if (pv != null && Math.abs(pv - cur) > 1.5) pv = null; if (nv != null && Math.abs(nv - cur) > 1.5) nv = null;
        if ((pv == null || Math.abs(pv - cur) < .05) && (nv == null || Math.abs(nv - cur) < .05)) return cur;
        return s => { let v = cur; if (pv != null && s < run.a + TAPER) v = pv + (cur - pv) * ease((s - run.a + TAPER) / (2 * TAPER));
          if (nv != null && s > run.b - TAPER) v = cur + (nv - cur) * ease((s - run.b + TAPER) / (2 * TAPER)); return v; }; };
      const at0 = (o, run) => typeof o === 'function' ? o((run.a + run.b) / 2) : o;
      // A surveyed block with a street-level imagery reading (docs/data/taipei-marks, scripts/taipei-marks.py) is drawn from it.
      // Across: each way's lanes in the reading's order (1 = next to the centre line, or the left kerb of a one-way road),
      // a bus lane 3.5 m and the others sharing what is left of the block's surveyed width; a way with no reading keeps
      // OpenStreetMap's count. Along: the lines read are what is painted in the 40 m before the stop line; further back a
      // solid line between two general lanes (the no-change zone's) gives way to the dashed lane line. Zones (槽化線,
      // 機車停等區, 待轉區) are placed in metres from the stop line, upstream negative.
      const marked = (run, base) => {
        const MK = r.mk, two = !r.one && !!r.tp.lb, g2 = (RULE.line + RULE.dbl) / 2;
        const way = d => { const M = MK[d > 0 ? 'f' : 'b'], n = M ? M.n : (d > 0 ? r.tp.lf : r.tp.lb) || 0; return { M, n, k: M ? M.k : Array(n).fill('G') }; };
        const F = way(1), B = two ? way(-1) : { M: null, n: 0, k: [] }, all = [...F.k, ...B.k], nb = all.filter(k => k === 'B').length, no = all.length - nb;
        // the lanes across a width, centred `mid` metres left of the block's centre line
        const lay = (full, mid) => { const wo = no ? Math.max(2.2, Math.min(4, (full - BW * nb) / no)) : 0, bw = no ? BW : Math.min(BW, full / Math.max(1, nb)), wOf = k => k === 'B' ? bw : wo;
          const total = all.reduce((q, k) => q + wOf(k), 0), yc0 = mid + total / 2 - B.k.reduce((q, k) => q + wOf(k), 0);
          return { wOf, edge: (d, i) => { const k = d > 0 ? F.k : B.k; let o = yc0; for (let j = 0; j < i; j++) o += (d > 0 ? -1 : 1) * wOf(k[j]); return o; } }; };
        // A block's width is its average: at the stop line the island is often wider or the centre line off the middle. On a
        // one-way block the road surface is measured there (median of 4 places, each side at most half the average width)
        const LA = lay(full, 0), here = r.one && stops.find(t => t.d === 1 && t.s >= run.a - 1 && t.s <= run.b + 1), LN = (() => { if (!here) return LA;
          const go = (c, sg) => { let q = 0; while (q + .25 <= r.w / 2 && paved(c.x - c.dy * sg * (q + .25), c.y + c.dx * sg * (q + .25))) q += .25; return q; }, wl = [], wr = [];
          for (const back of [2, 6, 10, 14]) { const c = at(r, Math.max(0, here.s - back)); if (paved(c.x, c.y)) { wl.push(go(c, 1)); wr.push(go(c, -1)); } }
          if (wl.length < 3) return LA; const md = a => a.sort((p, q) => p - q)[a.length >> 1], a = md(wl), b = md(wr);
          return a + b < r.w * .5 || a + b > r.w * .97 ? LA : lay(a + b - 2 * in_, (a - b) / 2); })();
        const { wOf, edge } = LN;
        // further back than 40 m from the stop line the lanes ease over to the block's average layout, in 20 m
        const farO = (d, i, ref) => { const p = edge(d, i), q = LA.edge(d, i); return Math.abs(p - q) < .05 ? p : s => p + (q - p) * ease((Math.abs(s - ref) - 40) / 20); };
        const sh = (o, e) => typeof o === 'function' ? s => o(s) + e : o + e;
        const paint = (t, RR, o, outer, at = o) => { if (!RR.length) return; const c = bayCut(RR, at);
          if (t === 'D') dashed('w', c, o); else if (t === 'W') solid(outer ? 'e' : 'w', c, o);
          else if (t === 'WW') { solid('w', c, sh(o, -g2)); solid('w', c, sh(o, g2)); }
          else if (t === 'YY') { solid('y', RR, sh(o, -g2)); solid('y', RR, sh(o, g2)); } else if (t === 'Y') dashed('y', RR, o); };
        const thin = (a, b, o0, o1) => { const w = RULE.line / 2; box(a, b, o0 - w, o0 + w); box(a, b, o1 - w, o1 + w); };
        for (const [d, S] of [[1, F], [-1, B]]) { if (!S.n) continue;
          const mine = stops.filter(t => t.d === d), own = mine.filter(t => t.s >= run.a - 1 && t.s <= run.b + 1);
          // a long block can stop at several crossings: the reading belongs to the one its camera stood 35 m before
          const cam = S.M && S.M.cam && T.to(S.M.cam), miss = t => { if (!cam) return -d * t.s; const c = at(r, Math.max(0, Math.min(r.len, t.s - d * 35))); return Math.hypot(c.x - cam[0], c.y - cam[1]); };
          const st = own.sort((p, q) => miss(p) - miss(q))[0];
          const RR = cut(base, mine.map(t => d > 0 ? [t.s, Math.max(t.s, t.to)] : [Math.min(t.s, t.to), t.s]));
          const ref = st ? st.s : d > 0 ? run.b : run.a, near = d > 0 ? [ref - 40, ref] : [ref, ref + 40], nr = clip(RR, near[0], near[1]), far = cut(RR, [near]);
          const D = S.M && S.M.d, other = d > 0 ? B : F;
          // 機車停等區: lane lines inside it end at its back line, and its lanes' arrows stand upstream of it
          const MB = st ? ((S.M && S.M.z) || []).filter(z => z[0] === 'MB') : [];
          const mbCut = (RR, i) => cut(RR, MB.filter(([, la, lb]) => i >= la && i < lb).map(([, , , s0, s1]) => { const q0 = ref + d * s0, q1 = ref + d * s1; return [Math.min(q0, q1), Math.max(q0, q1)]; }));
          for (let i = 0; i <= S.n; i++) { if (i === 0 && d < 0 && F.M) continue;        // the centre line: the forward reading's
            let t = D ? D[i] : i === 0 ? (two ? (other.M ? other.M.d[0] : F.n >= 2 || B.n >= 2 ? 'YY' : 'Y') : 'E') : i === S.n ? 'E' : 'D';
            const o = edge(d, i), outer = (i === 0 && !two) || i === S.n, inner = i > 0 && i < S.n, bus = inner && (S.k[i - 1] === 'B' || S.k[i] === 'B');
            paint(t, mbCut(nr, i), o, outer); paint(inner && !bus && t === 'W' ? 'D' : t, far, farO(d, i, ref), outer, LA.edge(d, i)); }
          // 公車專用道: diamonds along the lane
          S.k.forEach((k, j) => { if (k !== 'B') return; const oc = (edge(d, j) + edge(d, j + 1)) / 2, DM = RULE.busDiamond;
            for (const [a, b] of bayCut(RR, oc)) for (let s = a + 12; s + DM.len / 2 < b - 6; s += DM.every) { const h = DM.len / 2, w = DM.w / 2, kk = w / h;
              long('w', s - h, s, x => oc + (x - s + h) * kk); long('w', s, s + h, x => oc + w - (x - s) * kk); long('w', s - h, s, x => oc - (x - s + h) * kk); long('w', s, s + h, x => oc - w + (x - s) * kk); } });
          if (!st) continue;
          // 停止線 across the way's lanes
          // the others too, but not the far crosswalk of the junction just entered
          for (const t of own) { if (t !== st && own.some(u => u !== t && d * (t.s - u.s) > 0 && d * (t.s - u.s) < 25)) continue;
            const [a, b] = d > 0 ? [t.s - RULE.stop, t.s] : [t.s, t.s + RULE.stop], e0 = edge(d, 0) + (two ? -d * .2 : 0), e1 = edge(d, S.n), o0 = Math.min(e0, e1), o1 = Math.max(e0, e1), k = Math.max(1, Math.round((o1 - o0) / 1.2)), n0 = PO.length;
            for (let i = 0; i < k; i++) box(a, b, o0 + (o1 - o0) * i / k, o0 + (o1 - o0) * (i + 1) / k); if (PO.length > n0) nStop++; }
          // 指向線: the reading's arrows, else OpenStreetMap's turn lanes where they match the count
          const osmT = (d > 0 ? r.tp.tf : r.tp.tb), sp = S.M ? S.M.a.map(v => v === '-' ? null : new Set(v.split(''))) : osmT && osmT.split('|').length === S.n ? osmT.split('|').map(v => new Set(v.split(';').map(x => TURNK[x]).filter(Boolean))) : [];
          sp.forEach((K, j) => { if (!K || !K.size) return; const o = (edge(d, j) + edge(d, j + 1)) / 2, A = RULE.arrow, q = Math.min(1, wOf(S.k[j]) / 2.6);
            const tip0 = Math.max(A.tip, ...MB.filter(([, la, lb]) => j + 1 >= la && j + 1 <= lb).map(z => 1 - Math.min(z[3], z[4])));
            for (const back of S.M ? S.M.pl && S.M.pl[j + 1] ? S.M.pl[j + 1].map(v => -v) : S.M.p ? S.M.p.map(v => -v) : [tip0] : [tip0, tip0 + A.again]) { const tip = st.s - d * back, tail = tip - d * A.len; if (Math.min(tip, tail) < run.a || Math.max(tip, tail) > run.b) continue;
              if (cross.some(([x, y]) => Math.max(x, Math.min(tip, tail)) < Math.min(y, Math.max(tip, tail))) || inBay(o, tip, tail) || !keep((tip + tail) / 2, o)) continue;
              for (const Q of arrow(K)) poly(Q.map(([u, w]) => pos(tail + d * u, o + d * w * q))); nArrow++; } });
          // 槽化線 (outline and 45° stripes 2 m apart), 機車停等區 and 待轉區 (outlines)
          for (const [kind, la, lb, s0, s1] of (S.M && S.M.z) || []) { const p0 = edge(d, la - 1), p1 = edge(d, lb), lo = Math.min(p0, p1), hi = Math.max(p0, p1);
            const A0 = Math.min(ref + d * s0, ref + d * s1), A1 = Math.max(ref + d * s0, ref + d * s1); if (A1 - A0 < .3) continue;
            thin(A0, A1, lo, hi); { const w = RULE.line / 2; box(A0 - w, A0 + w, lo, hi); box(A1 - w, A1 + w, lo, hi); }
            if (kind === 'CH') for (let v = A0 - (hi - lo); v < A1; v += 2) { const a = Math.max(v, A0), b = Math.min(v + hi - lo, A1); if (b - a > .2) long('w', a, b, x => lo + (x - v)); } }
          // symbols and small arrows in the 停等區
          for (const [kind, j, s0] of (S.M && S.M.i) || []) { const o = (edge(d, Math.floor(j) - 1) + edge(d, Math.floor(j))) / 2 + (edge(d, Math.floor(j)) - edge(d, Math.floor(j) - 1)) * (j - Math.floor(j));
            const at0 = ref + d * s0; if (!keep(at0, o)) continue;
            for (const Q of kind[0] === 'a' ? arrow(new Set(kind.slice(1).split(''))).map(Q => Q.map(([u, w]) => [u * .4, w * .6])) : symbol(kind)) poly(Q.map(([u, w]) => pos(at0 + d * u, o + d * w))); }
          // 標字 (第150條): 變體字, each character 2.5 m along by at most 1 m across unless the reading gives its length;
          // Chinese runs along the lane read from the far end, numerals stand side by side; 禁行機車 and numerals yellow
          const area = Q => { let A = 0; for (let i = 0; i < Q.length; i++) { const a = Q[i], b = Q[(i + 1) % Q.length]; A += a[0] * b[1] - b[0] * a[1]; } return A; };
          for (const [la, lb, text, s0, len0] of (S.M && S.M.t) || []) { const G = S.M.G || {}, ch = [...text], n = ch.length; if (!n) continue;
            const p0 = edge(d, la - 1), p1 = edge(d, lb), oc = (p0 + p1) / 2, span = Math.abs(p1 - p0), len = len0 || 2.5, gap = len * .2;
            const digits = /^\d+$/.test(text), out = digits || text === '禁行機車' ? PY : PO, near = ref + d * s0;
            // one character in its cell: u0 along from the text's near end, v0 the cell's left edge (driver's left positive), w its width
            const put = (g, u0, v0, w) => { if (!g || !keep(near + d * (u0 + len / 2), oc + d * (v0 - w / 2))) return;
              for (const P of g) { const rings = P.map(R => R.map(([x, y]) => pos(near + d * (u0 + y * len), oc + d * (v0 - x * w))));
                out.push(rings.map((Q, i) => { const q = (area(Q) > 0) === (i === 0) ? Q : Q.slice().reverse(), L = q.map(T.back); L.push(L[0]); return L; })); } };
            if (digits) { const w = Math.min(1, (span - .4) / n), g = w * .2, Wt = n * w + (n - 1) * g; ch.forEach((c, i) => put(G[c], 0, Wt / 2 - i * (w + g), w)); }
            else { const w = Math.min(1, len / 1.4, span - .4); ch.forEach((c, i) => put(G[c], (n - 1 - i) * (len + gap), w / 2, w)); } } }
      };
      for (let ri = 0; ri < RS.length; ri++) { const run = RS[ri]; if (run.cov) continue;
        const { known, lf, lb, lo, hi, L, yc, fLo, fHi, bLo, bus, busIn } = LY[ri], { tf, tb, nopass } = known || {}, yF = yc, yB = yc;
        const base = cut([[run.a, run.b]], cross).filter(([a, b]) => b - a > 10 || b - a > (run.b - run.a) * .9);
        if (r.mk) { marked(run, base); continue; }
        // 路面邊線
        if (!r.city) { const eb = cut([[run.a, run.b]], r.zones.map(([a, b]) => [a, b])); solid('e', cut(eb, kb[1]), lo - RULE.edge / 2); solid('e', cut(eb, kb[0]), hi + RULE.edge / 2); }
        // 行車分向線／分向限制線
        if (lb && known) { const g = (RULE.line + RULE.dbl) / 2, ym = moving(ri, l => l.yc);
          const off = d2 => typeof ym === 'function' ? s => ym(s) + d2 : ym + d2;
          if (lf >= 2 || lb >= 2 || nopass || busIn) { solid('y', bayCut(base, yc - g), off(-g)); solid('y', bayCut(base, yc + g), off(g)); } else dashed('y', bayCut(base, yc), off(0)); }
        for (const d of lb ? [1, -1] : [1]) {
          const m = d > 0 ? lf : lb, turn = d > 0 ? tf : tb, mine = stops.filter(t => t.d === d);
          let RR = cut(base, mine.map(t => d > 0 ? [t.s, Math.max(t.s, t.to)] : [Math.min(t.s, t.to), t.s]));
          const Z = m > 1 ? mine.map(t => d > 0 ? [t.s - RULE.noChange, t.s] : [t.s, t.s + RULE.noChange]) : [];
          for (let i = 1; i < m; i++) { const o0 = d > 0 ? fLo + i * L : bLo + i * L;
            // the same lane line in the next layout, if it has one, is met with a taper
            const o = moving(ri, l => (d > 0 ? i < l.lf : i < l.lb) ? (d > 0 ? l.fLo + i * l.L : l.bLo + i * l.L) : o0), oa = at0(o, run);
            dashed('w', bayCut(cut(RR, Z), oa), o);                                             // 車道線
            const g = (RULE.line + RULE.dbl) / 2; for (const z of Z) { const c = bayCut(clip(RR, z[0], z[1]), oa); solid('w', c, o0 - g); solid('w', c, o0 + g); } } // 禁止變換車道線
          // 第174條 公車專用車道線: double white line against the general lanes, white diamonds (250 x 100 cm) every 45 m
          for (const B of bus) { if (B.d !== d) continue; const g = (RULE.line + RULE.dbl) / 2, oc = (B.a + B.b) / 2, D = RULE.busDiamond;
            solid('w', bayCut(RR, B.sep), B.sep - g); solid('w', bayCut(RR, B.sep), B.sep + g);
            for (const [a, b] of bayCut(RR, oc)) for (let s = a + 12; s + D.len / 2 < b - 6; s += D.every) {
              const h = D.len / 2, w = D.w / 2, k = w / h;
              long('w', s - h, s, x => oc + (x - s + h) * k); long('w', s, s + h, x => oc + w - (x - s) * k);
              long('w', s - h, s, x => oc - (x - s + h) * k); long('w', s, s + h, x => oc - w + (x - s) * k); } }
          for (const t of mine) { if (t.s < run.a || t.s > run.b) continue;
            const [a, b] = d > 0 ? [t.s - RULE.stop, t.s] : [t.s, t.s + RULE.stop], e0 = r.city ? -full / 2 : lo, e1 = r.city ? full / 2 : hi, [o0, o1] = !lb ? [e0, e1] : d > 0 ? [e0, yF - .2] : [yB + .2, e1], k = Math.max(1, Math.round((o1 - o0) / 1.2)), n0 = PO.length;
            for (let i = 0; i < k; i++) box(a, b, o0 + (o1 - o0) * i / k, o0 + (o1 - o0) * (i + 1) / k);   // 停止線
            if (PO.length > n0) nStop++;
            const sp = turn ? turn.split('|') : null; if (!sp || sp.length !== m) continue;
            sp.forEach((v, j) => { const K = new Set(v.split(';').map(x => TURNK[x]).filter(Boolean)); if (!K.size) return; // 指向線
              const o = d > 0 ? fHi - (j + .5) * L : bLo + (j + .5) * L, A = RULE.arrow, q = Math.min(1, L / 2.6);
              for (const back of [A.tip, A.tip + A.again]) { const tip = t.s - d * back, tail = tip - d * A.len; if (Math.min(tip, tail) < run.a || Math.max(tip, tail) > run.b) continue;
                if (cross.some(([x, y]) => Math.max(x, Math.min(tip, tail)) < Math.min(y, Math.max(tip, tail))) || inBay(o, tip, tail) || !keep((tip + tail) / 2, o)) continue;
                for (const Q of arrow(K)) poly(Q.map(([u, w]) => pos(tail + d * u, o + d * w * q))); nArrow++; } }); }
        }
      }
    }
    if (r.lv) {          // 高架: the deck as a sloped ribbon along the viaduct's profile, its lines on it, arrows and stop lines as thin pieces
      const zAt = s => r.zProf ? r.zProf(s) : r.lv * 6;
      const zXY = (x, y) => { let best = null; for (const S of grid.near(x, y, 4)) if (S.r === r) { const q = project(S, x, y); if (!best || q.d < best.d) best = q; } return best ? zAt(best.s) : r.lv * 6; };
      // a line raised by z0 at its start and z1 at its end (line-z-offset follows line-progress), cut where the profile bends
      const raised = (P, props, out) => { for (let i = 1; i < P.length; i++) { const A = P[i - 1], B = P[i], n = Math.max(1, Math.ceil(Math.hypot(B[0] - A[0], B[1] - A[1]) / 12));
        for (let j = 0; j < n; j++) { const a = [A[0] + (B[0] - A[0]) * j / n, A[1] + (B[1] - A[1]) * j / n], b = [A[0] + (B[0] - A[0]) * (j + 1) / n, A[1] + (B[1] - A[1]) * (j + 1) / n], z0 = zXY(...a), z1 = zXY(...b);
          if (Math.max(z0, z1) < .3) continue; out.push({ type: 'Feature', properties: { ...props, z0, z1, e: Math.min(z0, z1) < .3 ? 1 : 0 }, geometry: { type: 'LineString', coordinates: [T.back(a), T.back(b)] } }); } } };
      const C = []; for (let x = 0; x < r.len; x += 6) C.push(pos(x, 0)); C.push(pos(r.len, 0));
      raised(C, { w: r.w }, decks);
      for (const k2 in MW) for (const l of MW[k2]) raised(l.map(T.to), { k: k2 }, deckMarks);
      for (const pg of PO) { const P = pg[0].map(T.to), cx = P.reduce((q, p) => q + p[0], 0) / P.length, cy = P.reduce((q, p) => q + p[1], 0) / P.length; deckBits.push({ type: 'Feature', properties: { z: zXY(cx, cy) }, geometry: { type: 'Polygon', coordinates: pg } }); }
      continue; }
    for (const k in MW) { const M = MW[k].filter(l => l.length > 1); if (M.length) lines.push({ type: 'Feature', properties: { k }, geometry: { type: 'MultiLineString', coordinates: M } }); }
    if (PO.length) fills.push({ type: 'Feature', properties: {}, geometry: { type: 'MultiPolygon', coordinates: PO } });
    if (PY.length) fills.push({ type: 'Feature', properties: { y: 1 }, geometry: { type: 'MultiPolygon', coordinates: PY } });
  }
  // Taipei's real crosswalks: 枕木紋 bars or 斑馬紋 stripes clipped to the surveyed outline
  const half = (P, nx, ny, d) => { const o = []; for (let i = 0; i < P.length; i++) { const a = P[i], b = P[(i + 1) % P.length], da = a[0] * nx + a[1] * ny - d, db = b[0] * nx + b[1] * ny - d; if (da >= 0) o.push(a); if (da >= 0 !== db >= 0) { const t = da / (da - db); o.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); } } return o; };
  const band = (P, n, a, b) => { const q = half(P, n[0], n[1], a); return q.length > 2 ? half(q, -n[0], -n[1], -b) : []; };
  if (!snap) for (const o of XW) { const PO = [], put = q => { if (q.length > 2) { const c = q.map(T.back); c.push(c[0]); PO.push([c]); } };
    if (o.kind < 2) { const w = RULE.bars.w, g = o.kind ? .8 : .4, W = o.n1 - o.n0, k = Math.max(1, Math.floor((W + g) / (w + g))), s0 = o.n0 + (W - k * w - (k - 1) * g) / 2; for (let i = 0; i < k; i++) put(band(o.L, o.n, s0 + i * (w + g), s0 + i * (w + g) + w)); }
    else { const c = Math.SQRT1_2, d = [(o.u[0] + o.n[0]) * c, (o.u[1] + o.n[1]) * c], pd = o.L.map(q => q[0] * d[0] + q[1] * d[1]), p1 = Math.max(...pd), Z = RULE.zebra; for (let v = Math.min(...pd); v < p1; v += Z.w + Z.gap) put(band(o.L, d, v, v + Z.w)); put(band(o.L, o.u, o.u0, o.u0 + Z.line)); put(band(o.L, o.u, o.u1 - Z.line, o.u1)); }
    if (PO.length) { fills.push({ type: 'Feature', properties: {}, geometry: { type: 'MultiPolygon', coordinates: PO } }); nCw++; } }
  // Junction marks read from street-level imagery (docs/data/taipei-marks/junctions.json), at their own coordinates:
  // lt 待轉區 [centre, heading, width across, depth along], gl 導引線 (dashed), wl 左彎待轉區 [lines from the right side to the left], bx 自行車穿越道 (two lines, a symbol at each
  // end), sy a symbol [near end, heading, kind], ar 指向線 away from any stop line [tip, heading, kinds], yb 網狀線 [corners, spacing],
  // wk 綠色鋪面 [outline, a point of the city's one it stands in for],
  // ch 槽化線 [outline, heading of the bars, [on, gap], 1 without its outline], ln a white line [points, width], tx 標字 [near end, heading, text, length, pitch or width, glyphs]
  if (!snap) { const PO = [], PY = [], put = (Q, out = PO) => { if (Q.length < 3) return; const c = Q.map(T.back); let A = 0; for (let i = 0; i < Q.length; i++) { const a = Q[i], b = Q[(i + 1) % Q.length]; A += a[0] * b[1] - b[0] * a[1]; } if (A < 0) c.reverse(); c.push(c[0]); out.push([c]); };
    const place = ([x, y], h) => { const r = h * Math.PI / 180, f = [Math.sin(r), Math.cos(r)]; return ([u, v]) => [x + f[0] * u - f[1] * v, y + f[1] * u + f[0] * v]; };
    for (const t of city) for (const [kind, ...a] of t.j || []) { if (kind === 'cw' || kind === 'cx' || kind === 'bl' || kind === 'wk') continue;
      const first = T.to('gl bx wl sl yb ch ln'.includes(kind) ? a[0][0] : a[0]); if (Math.hypot(...first) > radius) continue;
      if (kind === 'lt') { const f = place(first, a[1]), w = a[2] / 2, d = a[3] / 2; for (const Q of strokes([[-d, -w], [d, -w], [d, w], [-d, w], [-d, -w]], .15)) put(Q.map(f)); }
      else if (kind === 'sl') for (const q of strokes(a[0].map(T.to), RULE.stop)) put(q);
      else if (kind === 'gl') { const g = path(a[0].map(T.to)), [on, gap] = a[1] || [.5, .5]; if (g) for (let s = 0; s + on <= g.len; s += on + gap) { const P = at(g, s), Q = at(g, s + on); for (const q of strokes([[P.x, P.y], [Q.x, Q.y]], .1)) put(q); } }
      // 左彎待轉區: both sides dashed, a stop line across the far end
      else if (kind === 'wl') { const E = []; for (const l of a) { const g = path(l.map(T.to)); if (!g) continue; for (let s = 0; s + .5 <= g.len; s += 1) { const P = at(g, s), Q = at(g, s + .5); for (const q of strokes([[P.x, P.y], [Q.x, Q.y]], .1)) put(q); } const e = at(g, g.len); E.push([e.x, e.y]); }
        if (E.length > 1) for (const q of strokes([E[0], E[E.length - 1]], RULE.stop)) put(q); }
      else if (kind === 'bx') { const C = a[0].map(T.to), N = C.length - 1, w = a[1] / 2;
        const un = C.slice(1).map((q, i) => { const l = Math.hypot(q[0] - C[i][0], q[1] - C[i][1]); return [-(q[1] - C[i][1]) / l, (q[0] - C[i][0]) / l]; });
        // both edges, mitred where the crossing bends
        for (const s of [1, -1]) { const E = C.map((p, i) => { const m = un[Math.max(0, i - 1)], n = un[Math.min(N - 1, i)], k = w * s / (1 + m[0] * n[0] + m[1] * n[1]); return [p[0] + (m[0] + n[0]) * k, p[1] + (m[1] + n[1]) * k]; }); for (const q of strokes(E, .1)) put(q); }
        const hd = (P, Q) => Math.atan2(Q[0] - P[0], Q[1] - P[1]) * 180 / Math.PI, k = Math.min(1, (a[1] - .3) / 2);
        for (const [c, hh] of [[C[0], hd(C[0], C[1])], [C[N], hd(C[N], C[N - 1])]]) { const f = place(c, hh); for (const q of symbol('BI')) put(q.map(([u, v]) => f([1 + u * k, v * k]))); } }
      else if (kind === 'yb' || kind === 'ch') { const L = a[0].map(T.to), yb = kind === 'yb', out = yb ? PY : PO;
        const bars = (h, on, step) => { const n = [Math.cos(h), -Math.sin(h)], v = L.map(q => q[0] * n[0] + q[1] * n[1]), hi = Math.max(...v); for (let s = Math.min(...v) + step / 2; s < hi; s += step) put(band(L, n, s, s + on), out); };
        if (yb) { const h = Math.atan2(L[1][0] - L[0][0], L[1][1] - L[0][1]); for (const d of [1, -1]) bars(h + d * Math.PI / 4, .15, a[1]); }
        else bars(a[1] * Math.PI / 180, a[2][0], a[2][0] + a[2][1]);
        if (yb || !a[3]) for (const q of strokes([...L, L[0]], yb ? .2 : .15)) put(q, out); }
      else if (kind === 'ln') for (const q of strokes(a[0].map(T.to), a[1])) put(q);
      else if (kind === 'tx') { const f = place(first, a[1]), G = a[5] || {}, ch = [...a[2]], n = ch.length, num = /^[\d-]+$/.test(a[2]), out = a[2] === '禁行機車' || /^\d+$/.test(a[2]) ? PY : PO, len = a[3];
        const w = num ? a[4] / (n * 1.2 - .2) : Math.min(1, len / 1.4);
        ch.forEach((c, i) => { const u0 = num ? 0 : (n - 1 - i) * a[4], v0 = num ? a[4] / 2 - i * w * 1.2 : w / 2;
          for (const P of G[c] || []) out.push(P.map((R, k) => { const q = R.map(([x, y]) => T.back(f([u0 + y * len, v0 - x * w]))); let A = 0; q.forEach((p, m) => { const r = q[(m + 1) % q.length]; A += p[0] * r[1] - r[0] * p[1]; }); if ((A > 0) !== (k === 0)) q.reverse(); q.push(q[0]); return q; })); }); }
      else if (kind === 'sy') { const f = place(first, a[1]); for (const Q of symbol(a[2])) put(Q.map(([u, v]) => f([u, v]))); }
      else if (kind === 'ar') { const f = place(first, a[1]); for (const Q of arrow(new Set(a[2].split('')))) put(Q.map(([u, v]) => f([u - RULE.arrow.len, v]))); } }
    if (PO.length) fills.push({ type: 'Feature', properties: {}, geometry: { type: 'MultiPolygon', coordinates: PO } });
    if (PY.length) fills.push({ type: 'Feature', properties: { y: 1 }, geometry: { type: 'MultiPolygon', coordinates: PY } }); }
  if (!snap) for (const k of ['r', 'yl']) if (CL[k].length) lines.push({ type: 'Feature', properties: { k }, geometry: { type: 'MultiLineString', coordinates: CL[k] } });

  // ---- street furniture (3D models) ----
  const objs = [], lens = [], obj = (m, xy, rot, sc = 1, e = 0) => objs.push({ type: 'Feature', properties: { m, rot: [0, 0, Math.round(rot * 10) / 10], sc: typeof sc === 'number' ? [sc, sc, sc] : sc, e }, geometry: { type: 'Point', coordinates: T.back(xy) } });
  // Where a thing beside a road stands: on its kerb in 'mapbox' fit, where it was surveyed in 'survey' fit
  const kerbside = (x, y, out = RULE.kerbOut) => { const m = beside(x, y, 20); if (!m) return null; const r = m.S.r, c = at(r, m.s), sd = m.d > 0 ? 1 : -1;
    return { r, s: m.s, sd, t: [c.dx, c.dy], n: [-c.dy * sd, c.dx * sd], d: m.d, xy: snap ? off(r, m.s, sd * (r.w / 2 + out) + (r.c0 || 0)) : [x, y] }; };
  // 號誌: a pole on the far right corner of each approach, its arm over the approach lanes, the head facing the traffic
  let nSig = 0; const poles = [];
  for (const J of JN) { if (Math.hypot(J[0], J[1]) > radius) continue;
    for (const r of R) { if (r.lv || r.tp) continue;          // poles stand by Mapbox's roads, which run through the junction
      // all of this road's junction ranges at this junction as one span (a wide median makes one range per carriageway)
      const zs = r.zones.filter(([a, b]) => { const c = at(r, (a + b) / 2); return Math.hypot(c.x - J[0], c.y - J[1]) <= 35; });
      for (const [a, b] of zs.length ? [[Math.min(...zs.map(z => z[0])), Math.max(...zs.map(z => z[1]))]] : []) {
        for (const d of r.one ? [1] : [1, -1]) { if (d > 0 ? a < 8 : b > r.len - 8) continue;   // no road leading in from this side
          // On the far side of the junction (路口遠端). Roads are often split at the junction, so the line is carried on past its
          // end. With the surveyed surface, walk the right-hand kerb line across the junction: the pole stands where it first
          // comes back out onto the pavement on the far side.
          // With the surveyed surface: find the real right-hand kerb by stepping sideways from the centre line; inside the junction
          // there is none within reach (or it is far out), and the pole stands where it comes back, on the far side.
          const H = r.w / 2, c0 = r.c0 || 0;
          const ext = (t, o) => { const e = Math.max(0, Math.min(r.len, t)), q = at(r, e), P0 = off(r, e, o); return [P0[0] + q.dx * (t - e), P0[1] + q.dy * (t - e)]; };
          // the outer kerb: the last pavement before 8 m without any (a median or a gap between blocks is crossed)
          const kerbAt = t => { let last = 0; for (let k = .5; k <= 38; k += .5) { const [x, y] = ext(t, c0 - d * k); if (paved(x, y)) last = k; else if (k - last >= 8) return last ? last + .25 : null; } return null; };
          let s = d > 0 ? b + 1.5 : a - 1.5, out = H + RULE.kerbOut;
          if (S0.length) { const K0 = kerbAt(d > 0 ? a - 5 : b + 5);
            // the kerb has to stay back for 6 m running, so looking down a median from inside the junction is not taken for it
            if (K0) { let inside = false, run = 0, s1 = 0, K1 = 0; for (let k = 0; k < 90; k++) { const t = d > 0 ? a + k : b - k, K = kerbAt(t);
              if (K === null || K > K0 + 6) { inside = true; run = 0; } else if (inside) { if (!run) { s1 = t; K1 = K; } if (++run >= 6) { s = s1 + d; out = K1 + RULE.kerbOut; break; } } } } }
          const P = ext(s, c0 - d * out), q = at(r, Math.max(0, Math.min(r.len, s))), n = [-q.dy * d, q.dx * d];     // n: from the right kerb towards the road
          const L = Math.max(2.5, Math.min(11, (r.one ? Math.max(r.w, out * 1.2) * .6 : out * .85))), hd = [P[0] + n[0] * (L - .6), P[1] + n[1] * (L - .6)];
          const face = bearing(-q.dx * d, -q.dy * d), g = Math.abs(q.dx) > Math.abs(q.dy) ? 0 : 1;
          if (!poles.some(p => Math.hypot(p[0] - P[0], p[1] - P[1]) < 2.5)) { poles.push(P); obj('sig-pole', P, bearing(-n[0], -n[1])); }   // controller box to the pavement
          obj('sig-arm', P, bearing(n[0], n[1]) - 90, [L, 1, 1]); obj('sig-head', hd, face);
          for (const k of ['r', 'y', 'g']) lens.push({ type: 'Feature', properties: { k: k + g, m: 'sig-lens-' + k, rot: [0, 0, Math.round(face * 10) / 10] }, geometry: { type: 'Point', coordinates: T.back(hd) } });
          nSig++; } } } }
  // 路燈: arms reach over the road; a lamp in a wide road's middle is a median lamp with two arms
  let nLamp = 0; const lamps = [];
  for (const t of city) for (const l of t.L || []) { const P = T.to(l.ll); if (Math.hypot(P[0], P[1]) > radius) continue;
    const h = l.h || 6, m = beside(P[0], P[1], 20); let kind = l.k, xy = P, rot = 0;
    if (m) { const r = m.S.r, c = at(r, m.s);
      if (r.w > 12 && Math.abs(m.d - (r.c0 || 0)) < r.w * .22) { kind = kind ? 2 : 0; xy = snap ? off(r, m.s, r.c0 || 0) : P; rot = bearing(-c.dy, c.dx) - 90; }
      else { const k = kerbside(P[0], P[1], .6); xy = k.xy; rot = bearing(-k.n[0], -k.n[1]) - 90; } }   // k.n points from the road to the kerb; the arm points back
    lamps.push({ kind, xy, rot, h }); }
  for (const { kind, xy, rot, h } of lamps) { obj(kind === 0 ? 'lamp-post' : kind === 1 ? 'lamp-1' : 'lamp-2', xy, rot, h / (kind === 0 ? 3.5 : 8), 1); nLamp++; }
  // 標誌: on the kerb, facing the traffic on that side (against the flow on a one-way road)
  let nSign = 0;
  for (const t of city) for (const g of t.n || []) { const P = T.to(g.ll); if (Math.hypot(P[0], P[1]) > radius) continue;
    const k = kerbside(P[0], P[1]); let xy = P, rot = 0;
    if (k) { xy = k.xy; const f = k.r.one ? -1 : k.sd; rot = bearing(k.t[0] * f, k.t[1] * f); }
    obj(g.m, xy, rot); nSign++; }

  const surface = snap ? [] : S0.map(o => ({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: o.ll.map(q => [...q, q[0]]) } }));
  const fc = features => ({ type: 'FeatureCollection', features });
  return { lines: fc(lines), fills: fc(fills), surface: fc(surface), walks: fc(walks), bays: fc(bayFill), decks: fc(decks), deckMarks: fc(deckMarks), deckBits: fc(deckBits), objs: fc(objs), lens: fc(lens), stats: { bays: nBay, signals: nSig, lamps: nLamp, signs: nSign, walks: nWalk, roads: R.length, city: R.filter(r => r.city).length, shapes: S0.length, red: CL.r.length, yellow: CL.yl.length, kerb: nKerb, real: R.reduce((q, r) => q + r.cw.filter(c => c.real).length, 0), arrows: nArrow, stops: nStop, crosswalks: nCw } };
}

// 機車／自行車圖案 in停等區 and 自行車穿越道, as polygons in metres: u along travel (0 = near end), v to the left
const strokes = (P, w) => { const o = []; for (let i = 1; i < P.length; i++) { const [a, b] = P[i - 1], [c, d] = P[i], l = Math.hypot(c - a, d - b) || 1, x = -(d - b) / l * w / 2, y = (c - a) / l * w / 2; o.push([[a + x, b + y], [c + x, d + y], [c - x, d - y], [a - x, b - y]]); } return o; };
const ring = (u, v, r, w) => strokes(Array.from({ length: 17 }, (_, i) => [u + r * Math.cos(i * Math.PI / 8), v + r * Math.sin(i * Math.PI / 8)]), w);
export function symbol(kind) {
  // 自行車 on a shared lane: the bicycle at three quarters, with two chevrons ahead of it
  if (kind === 'SB') return [...symbol('BI').map(Q => Q.map(([u, v]) => [u * .75, v * .75])), ...[1.9, 2.3].flatMap(u => strokes([[u, .45], [u + .4, 0], [u, -.45]], .16))];
  if (kind === 'BI') { const A = [.45, .62], B = [.45, -.62], S = [1.0, .28], C = [.45, .05], H = [1.05, -.38];   // bicycle seen from the side, with a rider
    return [...ring(...A, .4, .13), ...ring(...B, .4, .13), ...strokes([A, S, C, A], .12), ...strokes([S, H, C], .12), ...strokes([B, H, [1.2, -.3]], .12), ...strokes([S, [1.62, .02], [1.2, -.3]], .16), Array.from({ length: 12 }, (_, i) => [1.88 + .16 * Math.cos(i * Math.PI / 6), -.12 + .16 * Math.sin(i * Math.PI / 6)])]; }
  // motorcycle and rider seen from above, 2.6 m long, traced from a rectified photo: helmet with its visor slit, body, arms,
  // handlebar, headlight, legs, tail
  const mir = P => [P, P.map(([u, v]) => [u, -v]).reverse()], arc = (a, b, f) => Array.from({ length: 9 }, (_, i) => f(a + (b - a) * i / 8));
  return [[...arc(0, Math.PI, t => [2.39 + .21 * Math.sin(t), .215 * Math.cos(t)]), ...arc(Math.PI, 0, t => [2.39 + .07 * Math.sin(t), .17 * Math.cos(t)])],
    [...arc(0, Math.PI, t => [2.36 - .22 * Math.sin(t), .215 * Math.cos(t)]), ...arc(Math.PI, 0, t => [2.36 - .07 * Math.sin(t), .17 * Math.cos(t)])],
    [[2.12, .21], [2.12, -.21], [1.5, -.14], [1.5, .14]], [[1.53, .38], [1.53, -.38], [1.49, -.42], [1.4, -.42], [1.36, -.38], [1.42, 0], [1.36, .38], [1.4, .42], [1.49, .42]],
    ...mir([[2.1, .25], [1.86, .46], [1.57, .36], [1.57, .23], [1.83, .31], [1.93, .24]]), Array.from({ length: 16 }, (_, i) => [1.2 + .165 * Math.cos(i * Math.PI / 8), .165 * Math.sin(i * Math.PI / 8)]),
    ...mir([[1.2, .22], [.76, .48], [.28, .27], [.28, .15], [.5, .15], [.7, .24], [1.04, .14]]), [[.97, .07], [.97, -.07], [.9, -.085], [0, -.085], [0, .085], [.9, .085]]];
}

// 指向線 as polygons: u along travel (0 = tail), v to the left
export function arrow(kinds) {
  const A = RULE.arrow, c = Math.SQRT1_2, out = [];
  const thick = P => { for (let i = 1; i < P.length; i++) { const a = P[i - 1], b = P[i], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy) || 1, nx = -dy / l * A.w / 2, ny = dx / l * A.w / 2, ex = dx / l * .02, ey = dy / l * .02;
    out.push([[a[0] - ex + nx, a[1] - ey + ny], [b[0] + ex + nx, b[1] + ey + ny], [b[0] + ex - nx, b[1] + ey - ny], [a[0] - ex - nx, a[1] - ey - ny]]); } };
  const head = (B, dx, dy) => { const h = A.headW / 2; out.push([[B[0] - dy * h, B[1] + dx * h], [B[0] + dx * A.head, B[1] + dy * A.head], [B[0] + dy * h, B[1] - dx * h]]); };
  const m = .2, a = A.len - (A.r * c + (m + A.head) * c), S = kinds.has('S');
  thick([[0, 0], [S ? A.len - A.head : Math.max(kinds.has('U') ? A.len * .55 : 0, kinds.has('L') || kinds.has('R') ? a : 0), 0]]);
  if (S) head([A.len - A.head, 0], 1, 0);
  for (const [k, sg] of [['L', 1], ['R', -1]]) if (kinds.has(k)) { const b0 = S ? a - 1.4 : a, P = [[b0, 0]];
    for (let i = 1; i <= 4; i++) { const t = Math.PI / 16 * i; P.push([b0 + A.r * Math.sin(t), sg * (A.r - A.r * Math.cos(t))]); }
    const E = P[4], B = [E[0] + m * c, E[1] + sg * m * c]; P.push(B); thick(P); head(B, c, sg * c); }
  if (kinds.has('U')) { const ru = .5, u = A.len * .55, P = []; for (let i = 0; i <= 8; i++) { const t = Math.PI * i / 8; P.push([u + ru * Math.sin(t), ru - ru * Math.cos(t)]); } const B = [u - .3, 2 * ru]; P.push(B); thick(P); head(B, -1, 0); }
  return out;
}

// ---- map ----
// One Taipei tile (scripts/build-taipei.py) to lng/lat
export function decodeCity(t, key, idx) { const K = idx.scale, pts = (e, x = 0, y = 0, i0 = 0) => { const o = []; for (let i = i0; i + 1 < e.length; i += 2) { x += e[i]; y += e[i + 1]; o.push([x / K, y / K]); } return o; };
    // chained items: each one's position is a delta from the previous one's, starting at the tile's corner
    const [tx, ty] = key.split('_').map(Number), chain = (A, n, f) => { let x = Math.round(tx * idx.tile * K), y = Math.round(ty * idx.tile * K); return (A || []).map(it => { x += it[n]; y += it[n + 1]; return f(it, [x / K, y / K], x, y); }); };
    return { s: (t.s || []).map(p => p.map(e => pts(e))), l: (t.l || []).map(([cls, f, lf, lb, w, tf, tb, e, code]) => ({ cls, one: !!(f & 1), bus: f & 216, lf, lb, w: w / 100, tf: tf || null, tb: tb || null, co: pts(e), code })), c: (t.c || []).map(([k, a, e]) => [k, a, pts(e)]), r: (t.r || []).map(e => pts(e)), y: (t.y || []).map(e => pts(e)), w: (t.w || []).map(([w, e]) => [w, pts(e)]),
      p: chain(t.p, 1, (it, ll, x, y) => it[0] < 10 ? { c: it[0], ll, ang: it[3] / 10, a: it[4] / 100, b: it[5] / 100 } : { c: it[0] - 10, ring: pts(it, x, y, 3) }),
      L: chain(t.L, 2, (it, ll) => ({ k: it[0], h: it[1] / 10, ll })), g: chain(t.g, 0, (it, ll) => ll), n: chain(t.n, 1, (it, ll) => ({ m: (idx.signs || [])[it[0]], ll })).filter(n => n.m) };
}

// Carriageways the tiles have no lanes for, read from street-level imagery (junctions.json 'bl'): [code, line, width, lanes]
// A sixth field names the tile's block it takes over from: that block then starts where this one ends.
export function addBlocks(v, J) { for (const [k, code, co, w, lf, from] of J || []) if (k === 'bl') {
    const all = from && from[0] === '!', o = from && v.l.find(b => b.code === (all ? from.slice(1) : from));   // '!code': stands in for the whole block
    if (o && all) v.l.splice(v.l.indexOf(o), 1);
    else if (o) {
      const D = (p, q) => (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2, A = co[0], Z = co[co.length - 1], n = o.co.length;
      // on the way in it stands in for the end of the block, on the way out for its start
      const inb = D(Z, o.co[n - 1]) < D(A, o.co[0]), E = inb || D(A, o.co[0]) > D(Z, o.co[0]) ? A : Z;   // a way in may also run against its block
      let i = 1, a, b, t; for (; ; i++) { a = o.co[i - 1]; b = o.co[i]; t = ((E[0] - a[0]) * (b[0] - a[0]) + (E[1] - a[1]) * (b[1] - a[1])) / D(a, b); if (t <= 1 || i === n - 1) break; }
      t = Math.max(.05, Math.min(.95, t)); const q = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]; o.co = inb ? [...o.co.slice(0, i), q] : [q, ...o.co.slice(i)]; }
    v.l.push({ cls: 2, one: true, bus: 0, lf, lb: 0, w, tf: null, tb: null, co, code }); } return v; }
export function attachRoadMarks({ map, on, osm, fit = 'survey', cityUrl, modelUrl = cityUrl && cityUrl.replace(/data\/taipei\/?$/, 'models/taipei/'), color, debug }) {
  const EMPTY = { type: 'FeatureCollection', features: [] };
  // Line width in metres, but never under about 0.7 px so a 10 cm line stays visible
  const metres = (m, min = .7) => { const at22 = m / metresPerPx(24, 22), z = 22 + Math.log2(min / at22); return ['interpolate', ['exponential', 2], ['zoom'], MIN_ZOOM, Math.min(min, 1), Math.min(17.5, z - .1), min, Math.min(21.9, z), min, 22, at22]; };
  map.addSource('rm-road', { type: 'vector', url: 'mapbox://mapbox.mapbox-streets-v8' });
  map.addSource('rm-lines', { type: 'geojson', data: EMPTY, maxzoom: 18, tolerance: .05, buffer: 8 });
  map.addSource('rm-fills', { type: 'geojson', data: EMPTY, maxzoom: 18, tolerance: .05, buffer: 8 });
  map.addSource('rm-surface', { type: 'geojson', data: EMPTY, maxzoom: 17, tolerance: .1, buffer: 8 });
  // Under Mapbox's roads, so bridges and footways it draws still show on top
  map.addLayer({ id: 'rm-surface', type: 'fill', source: 'rm-surface', slot: 'bottom', minzoom: MIN_ZOOM, paint: { 'fill-color': color() } });
  const before = map.getLayer('lines-case') ? 'lines-case' : undefined;
  const add = l => map.addLayer({ slot: 'middle', minzoom: MIN_ZOOM, ...l }, before);
  add({ id: 'rm-road', type: 'line', source: 'rm-road', 'source-layer': 'road', minzoom: 15, layout: { visibility: 'none' }, paint: { 'line-opacity': 0 } });
  const WHITE = '#f4f4f0', YELLOW = '#e8b923', RED = '#d0222e', glow = .55;
  map.addSource('rm-walks', { type: 'geojson', data: EMPTY, maxzoom: 18, tolerance: .05, buffer: 8 });
  add({ id: 'rm-walks', type: 'fill', source: 'rm-walks', paint: { 'fill-color': '#3f9b6b', 'fill-emissive-strength': .3 } });
  add({ id: 'rm-fills', type: 'fill', source: 'rm-fills', filter: ['!=', ['get', 'y'], 1], paint: { 'fill-color': WHITE, 'fill-emissive-strength': glow } });
  add({ id: 'rm-fills-y', type: 'fill', source: 'rm-fills', filter: ['==', ['get', 'y'], 1], paint: { 'fill-color': YELLOW, 'fill-emissive-strength': glow } });   // 黃色標字
  map.addSource('rm-bays', { type: 'geojson', data: EMPTY, maxzoom: 18, tolerance: .05, buffer: 8 });
  // Thin raised pieces. On terrain Mapbox gives a 'flat' extrusion a roof at least 2 m above the ground
  // (fill_extrusion shader: max(c_ele + height, ele + base + 2.0)), which turned them into walls; 'terrain' follows the ground.
  const LOW = { 'fill-extrusion-height-alignment': 'terrain', 'fill-extrusion-base-alignment': 'terrain' };
  // 高架: the deck is a ribbon raised along its profile (line-z-offset over line-progress, width in metres), with a darker,
  // wider ribbon 80 cm under it for its edge; lines on the deck the same way; arrows and stop lines as 3 cm pieces
  const zLine = d => ['+', d, ['interpolate', ['linear'], ['line-progress'], 0, ['get', 'z0'], 1, ['get', 'z1']]];
  // pieces join with round caps; the piece that lands on the street ends square
  const raisedL = (d, cap = 'round') => ({ 'line-elevation-reference': 'ground', 'line-z-offset': zLine(d), 'line-width-unit': 'meters', 'line-cap': cap, 'line-join': 'round' });
  for (const k of ['rm-decks', 'rm-deckmarks']) map.addSource(k, { type: 'geojson', data: EMPTY, lineMetrics: true, maxzoom: 18, tolerance: .02, buffer: 8 });
  map.addSource('rm-deckbits', { type: 'geojson', data: EMPTY, maxzoom: 18, tolerance: .02, buffer: 8 });
  for (const [sfx, cap, f] of [['', 'round', ['!=', ['get', 'e'], 1]], ['-end', 'butt', ['==', ['get', 'e'], 1]]]) {
    add({ id: 'rm-deckside' + sfx, type: 'line', source: 'rm-decks', minzoom: MIN_ZOOM, filter: ['all', f, ['>=', ['min', ['get', 'z0'], ['get', 'z1']], .8]], layout: raisedL(-.8, cap), paint: { 'line-color': '#3e4246', 'line-width': ['+', ['get', 'w'], .6], 'line-emissive-strength': .2 } });
    add({ id: 'rm-decks' + sfx, type: 'line', source: 'rm-decks', minzoom: MIN_ZOOM, filter: f, layout: raisedL(0, cap), paint: { 'line-color': color(), 'line-width': ['get', 'w'], 'line-emissive-strength': .3 } }); }
  add({ id: 'rm-deckmarks', type: 'line', source: 'rm-deckmarks', minzoom: MIN_ZOOM, layout: raisedL(.03), paint: { 'line-color': ['match', ['get', 'k'], ['y', 'yl', 'pky'], YELLOW, 'r', RED, WHITE],
    'line-width': ['match', ['get', 'k'], 'e', RULE.edge, ['r', 'yl'], RULE.curb, RULE.line], 'line-emissive-strength': glow } });
  add({ id: 'rm-deckbits', type: 'fill-extrusion', source: 'rm-deckbits', minzoom: MIN_ZOOM, paint: { 'fill-extrusion-color': WHITE, 'fill-extrusion-base': ['get', 'z'], 'fill-extrusion-height': ['+', ['get', 'z'], .03], 'fill-extrusion-emissive-strength': glow, ...LOW } });
  add({ id: 'rm-bays', type: 'fill', source: 'rm-bays', paint: { 'fill-color': '#2a62b8', 'fill-opacity': .85, 'fill-emissive-strength': .3 } });   // 身心障礙專用停車位
  for (const [k, col, w] of [['r', RED, RULE.curb], ['yl', YELLOW, RULE.curb], ['w', WHITE, RULE.line], ['e', WHITE, RULE.edge], ['y', YELLOW, RULE.line], ['pk', WHITE, RULE.bay], ['pky', YELLOW, RULE.bay]])
    add({ id: 'rm-' + k, type: 'line', source: 'rm-lines', filter: ['==', ['get', 'k'], k], paint: { 'line-color': col, 'line-width': metres(w, k === 'r' || k === 'yl' ? 2 : .7), 'line-emissive-strength': k === 'r' ? .9 : glow } });

  // Street furniture: Mapbox model layers, one model per kind of object (sign faces are loaded as they come into view)
  const MODELS = new Set(), url = f => new URL(modelUrl + f + '.glb', location.href).href;
  const model = id => { if (!modelUrl || MODELS.has(id)) return; MODELS.add(id); try { map.addModel(id, url(id)); } catch (e) { console.warn('model', id, e); } };
  for (const id of ['sig-pole', 'sig-arm', 'sig-head', 'sig-lens-r', 'sig-lens-y', 'sig-lens-g', 'lamp-post', 'lamp-1', 'lamp-2']) model(id);
  map.addSource('rm-obj', { type: 'geojson', data: EMPTY }); map.addSource('rm-lens', { type: 'geojson', data: EMPTY });
  const placed = { 'model-rotation': ['array', 'number', 3, ['get', 'rot']], 'model-cast-shadows': true, 'model-receive-shadows': true };
  map.addLayer({ id: 'rm-obj', type: 'model', source: 'rm-obj', slot: 'middle', minzoom: 16, layout: { 'model-id': ['get', 'm'] },
    paint: { ...placed, 'model-scale': ['array', 'number', 3, ['get', 'sc']], 'model-emissive-strength': ['get', 'e'] } });
  // Lit lenses: two signal groups (east-west and north-south approaches) on one 60-second cycle, 3 s amber, 2 s all-red
  map.addLayer({ id: 'rm-lens', type: 'model', source: 'rm-lens', slot: 'middle', minzoom: 16, layout: { 'model-id': ['get', 'm'] },
    filter: ['in', ['get', 'k'], ['literal', []]], paint: { ...placed, 'model-cast-shadows': false, 'model-emissive-strength': 1.6 } });
  const PHASES = [[27, ['g0', 'r1']], [30, ['y0', 'r1']], [32, ['r0', 'r1']], [57, ['r0', 'g1']], [60, ['r0', 'y1']]];
  let lit = '';
  setInterval(() => { if (active === false) return; const t = Date.now() / 1000 % 62, on = (PHASES.find(([e]) => t < e) || [0, ['r0', 'r1']])[1];
    if (on.join() === lit) return; lit = on.join(); map.setFilter('rm-lens', ['in', ['get', 'k'], ['literal', on]]); }, 500);

  // Mapbox's own crosswalk and one-way icons would double up with these. There is no public switch for them, so this is best-effort.
  const own = v => { try { for (const f of map.style.fragments) if (f.id === 'basemap') for (const { id } of f.style.stylesheet.layers) if (/^crosswalks$|oneway-arrow/.test(id)) f.style.setLayoutProperty(id, 'visibility', v ? 'visible' : 'none'); } catch (e) {} };

  // Mapbox's pedestrian roads (OSM sidewalks drawn as wide light bands) lie across the real road surface and markings, so
  // they are switched off while the markings show and switched back afterwards, unless something else has changed the
  // setting in between (index.html turns them on for 3D).
  let pedWas = null;
  const peds = act => { try { const cur = map.getConfigProperty('basemap', 'showPedestrianRoads');
    if (act && cur !== false) { pedWas = cur; map.setConfigProperty('basemap', 'showPedestrianRoads', false); }
    else if (!act && pedWas !== null) { if (cur === false) map.setConfigProperty('basemap', 'showPedestrianRoads', pedWas); pedWas = null; } } catch (e) {} };

  // Taipei tiles around the view
  const CITY = { idx: null, has: new Map() };
  // Street-level imagery readings (docs/data/taipei-marks, by district) are attached to the lane blocks they name, so the
  // tiles wait for them; without them the blocks keep the layout worked out from OpenStreetMap
  const MARKS = {}, JUNC = {}, marksUrl = cityUrl && cityUrl.replace(/taipei\/?$/, 'taipei-marks/');
  const decode = (t, key) => { const v = addBlocks(decodeCity(t, key, CITY.idx), JUNC[key]); for (const b of v.l) if (b.code && MARKS[b.code]) b.mk = MARKS[b.code]; v.j = JUNC[key] || []; return v; };
  const marksIn = !marksUrl ? Promise.resolve() : fetch(marksUrl + 'index.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : { files: [] })
    .then(j => Promise.all([fetch(marksUrl + 'glyphs.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : {}).catch(() => ({})),
      fetch(marksUrl + 'junctions.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : {}).then(m => Object.assign(JUNC, m)).catch(() => {}),
      ...(j.files || []).map(f => fetch(marksUrl + encodeURIComponent(f) + '.json', { cache: 'no-cache' }).then(r => r.ok ? r.json() : {}).then(m => Object.assign(MARKS, m)).catch(() => {}))]))
    // each way that writes 標字 carries the outlines of its characters
    .then(([G]) => { for (const ways of Object.values(MARKS)) for (const w of Object.values(ways)) if (w.t) { w.G = {}; for (const t of w.t) for (const c of t[2]) if (G[c]) w.G[c] = G[c]; }
      for (const its of Object.values(JUNC)) for (const it of its) if (it[0] === 'tx') it[6] = Object.fromEntries([...it[3]].filter(c => G[c]).map(c => [c, G[c]])); })
    .catch(() => {});
  if (cityUrl) marksIn.then(() => fetch(cityUrl + 'index.json', { cache: 'no-cache' })).then(r => r.ok ? r.json() : null).then(j => { if (j) { CITY.idx = j; CITY.keys = new Set(j.keys); refresh(); } }).catch(() => {});
  const cityTiles = (c, radius) => { if (!CITY.idx) return []; const t = CITY.idx.tile, dx = (radius + 100) / 101000 , dy = (radius + 100) / 111000, out = [];
    for (let x = Math.floor((c[0] - dx) / t); x <= Math.floor((c[0] + dx) / t); x++) for (let y = Math.floor((c[1] - dy) / t); y <= Math.floor((c[1] + dy) / t); y++) { const k = x + '_' + y; if (!CITY.keys.has(k)) continue;
      const v = CITY.has.get(k); if (v && v.s) out.push(v); else if (!v) { CITY.has.set(k, {}); fetch(cityUrl + k + '.json').then(r => { if (!r.ok) throw 0; return r.json(); }).then(j => { const v = decode(j, k); v._k = k; CITY.has.set(k, v); refresh(); }).catch(() => setTimeout(() => CITY.has.delete(k), 10000)); } }
    return out; };

  let built = null, timer = 0, active = null, shown = false, tint = '', nCity = 0; const widths = new Map();
  // The markings are built in a worker (roadmarks-worker.js) so the map never waits for them; if the browser can't run it,
  // they're built here as before.
  let worker = null, busy = false, again = false, seq = 0, osmSent = -1; const citySent = new Set(), tileSent = new Set();
  try {
    worker = new Worker(new URL('./roadmarks-worker.js', import.meta.url), { type: 'module' });
    worker.onerror = e => { console.warn('roadmarks worker unavailable, building on the main thread:', e.message || e); worker = null; busy = false; built = null; refresh(); };
    worker.onmessage = ({ data }) => {
      // A first, partial answer (the marks near the camera) shows at once; the full one follows from the same request
      if (data.partial) { if (built && built.id === data.id && shown) apply(data.J, data.models); return; }
      busy = false;
      if (data.error) { console.warn('roadmarks worker:', data.error); worker = null; built = null; refresh(); return; }
      if (built && built.id === data.id && shown) { apply(data.J, data.models); built.stats = data.stats; built.ms = data.ms; if (debug) debug(built); }
      if (again) { again = false; refresh(); } };
  } catch (e) { worker = null; }
  // New data goes to the map a few sources per frame, so no single frame carries all of it. From the worker each source
  // comes as JSON text, handed to Mapbox as a blob URL so Mapbox's own worker parses it; the URL a source used before is freed.
  let jobs = []; const urls = new Map();
  const apply = (M, models) => {
    if (models) for (const m of models) model(m); else for (const f of M.objs.features) model(f.properties.m);
    const fresh = [['rm-lines', M.lines], ['rm-fills', M.fills], ['rm-surface', M.surface], ['rm-walks', M.walks], ['rm-bays', M.bays], ['rm-decks', M.decks],
      ['rm-deckmarks', M.deckMarks], ['rm-deckbits', M.deckBits], ['rm-obj', M.objs], ['rm-lens', M.lens]];
    const running = jobs.length > 0; jobs = fresh;
    const step = () => { const t = performance.now();
      while (jobs.length && (performance.now() - t < 4)) { let [id, d] = jobs.shift();
        if (d instanceof ArrayBuffer || typeof d === 'string') { const u = URL.createObjectURL(new Blob([d], { type: 'application/json' })); const old = urls.get(id); urls.set(id, u); d = u; if (old) setTimeout(() => URL.revokeObjectURL(old), 10000); }
        map.getSource(id).setData(d); if (id === 'rm-lens') lit = ''; }
      if (jobs.length) requestAnimationFrame(step); };
    if (!running) step(); };
  const show = v => { if (v === active) return; active = v; for (const id of ['rm-road', 'rm-surface', 'rm-walks', 'rm-bays', 'rm-fills', 'rm-fills-y', 'rm-r', 'rm-yl', 'rm-w', 'rm-e', 'rm-y', 'rm-pk', 'rm-pky', 'rm-deckside', 'rm-decks', 'rm-deckside-end', 'rm-decks-end', 'rm-deckmarks', 'rm-deckbits', 'rm-obj', 'rm-lens']) map.setLayoutProperty(id, 'visibility', v ? 'visible' : 'none'); };
  function build() {
    timer = 0; show(on());
    const z = map.getZoom(), act = active && z >= MIN_ZOOM;
    if (shown === !act) own(!act); shown = act; peds(act);
    if (!act) { built = null; return; }
    const col = color(); if (col !== tint) { tint = col; map.setPaintProperty('rm-surface', 'fill-color', col); map.setPaintProperty('rm-decks', 'line-color', col); map.setPaintProperty('rm-decks-end', 'line-color', col); }
    const c = map.getCenter(), ctr = [c.lng, c.lat], radius = z > 17.5 ? 600 : 1000;
    let roads = map.querySourceFeatures('rm-road', { sourceLayer: 'road' }), points = map.querySourceFeatures('rm-road', { sourceLayer: 'structure' });
    // Only full-detail tiles; far tiles under a tilted camera hold simplified copies of the same roads
    const full = f => f._z === undefined || f._z >= 15; roads = roads.filter(full); points = points.filter(full);
    const O = osm(), city = cityTiles(ctr, radius), n = 'c' + city.length + '|' + roads.length + '|' + [...new Set(roads.map(f => f._z + '/' + f._x + '/' + f._y))].sort().join(), moved = built ? Math.hypot((ctr[0] - built.c[0]) * 101000, (ctr[1] - built.c[1]) * 111000) : 1e9;
    if (built && moved < radius * .25 && Math.abs(z - built.z) < .12 && n === built.n && O.length === built.o) return;
    if (worker) {
      if (busy) { again = true; return; }
      // Plain copies of what buildMarks reads (properties and geometry), grouped by map tile: a tile the worker already
      // has is not decoded or sent again, so the main thread's share of a rebuild stays small
      const plain = f => ({ properties: f.properties, geometry: f.geometry }), byTile = new Map();
      const tk = f => f._z === undefined ? null : f._z + '/' + f._x + '/' + f._y;
      // (a feature's geometry is decoded only for tiles being sent)
      const put = (f, isRoad) => { const k = tk(f) || 'x' + seq; let t = byTile.get(k); if (!t) byTile.set(k, t = { r: [], p: [], fresh: k[0] === 'x' || !tileSent.has(k) });
        if (!t.fresh) return; const q = plain(f); if (isRoad) { t.r.push(q); if (q.geometry.type === 'Point') t.p.push(q); } else t.p.push(q); };
      for (const f of roads) put(f, true); for (const f of points) put(f, false);
      const tileAdd = []; for (const [k, t] of byTile) if (t.fresh) { tileAdd.push([k, t.r, t.p]); if (k[0] !== 'x') tileSent.add(k); }
      let prune = false; if (tileSent.size > 600) { prune = true; for (const k of tileSent) if (!byTile.has(k)) tileSent.delete(k); }
      const cityAdd = []; for (const v of city) if (!citySent.has(v._k)) { citySent.add(v._k); cityAdd.push([v._k, v]); }
      const id = ++seq; busy = true;
      worker.postMessage({ id, tileAdd, tileKeys: [...byTile.keys()], prune, osm: O.length !== osmSent ? O : null, cityAdd, cityKeys: city.map(v => v._k),
        fit, center: ctr, zoom: Math.min(22, z), radius, near: 350 });
      osmSent = O.length;
      built = { id, c: ctr, z, n, o: O.length, stats: null, ms: 0 };
      return;
    }
    if (city.length !== nCity) { nCity = city.length; widths.clear(); }
    const pts = points.concat(roads.filter(f => f.geometry.type === 'Point'));
    const t = performance.now(), M = buildMarks({ roads, points: pts, osm: O, city, fit, cache: widths, center: ctr, zoom: Math.min(22, z), radius });
    apply(M);
    built = { c: ctr, z, n, o: O.length, stats: M.stats, ms: performance.now() - t }; if (debug) debug(built);
  }
  // Trailing throttle: keeps up during a follow-camera ride without rebuilding every frame
  const refresh = () => { if (!timer) timer = setTimeout(build, 300); };
  // Tiles that come back from Mapbox's cache raise no event, so look again after the view settles
  let s1 = 0, s2 = 0;
  // A move that ends on its own (a drag, a zoom) starts the rebuild right away; a camera that keeps moving (the follow
  // camera ends a move every frame) keeps the trailing throttle above.
  let lastEnd = 0;
  const moved = () => { const t = performance.now(), steady = t - lastEnd < 400; lastEnd = t;
    if (steady) refresh(); else { clearTimeout(timer); timer = setTimeout(build, 0); }
    clearTimeout(s1); clearTimeout(s2); s1 = setTimeout(refresh, 1200); s2 = setTimeout(refresh, 3500); };
  map.on('moveend', moved);
  map.on('sourcedata', e => { if (e.sourceId === 'rm-road' && e.tile) refresh(); });
  refresh();
  return { refresh, get built() { return built; } };
}

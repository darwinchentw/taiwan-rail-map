// Road markings painted on Mapbox Standard's road surface.
//   Position and width: the Mapbox road layer (mapbox-streets-v8, the same lines the basemap draws, and the basemap's own line-width rule)
//   Crosswalks and signals: Mapbox `structure` / `road` points
//   Lane counts and turn arrows: OpenStreetMap, from data/roads
//   Shapes: 道路交通標誌標線號誌設置規則
// They are normal map layers in the `middle` slot, so Mapbox drapes them on the same surface as its roads.

export const RULE = {
  dash: [4, 6], line: .10,               // 第181、182條 行車分向線／車道線：線段4公尺、間距6公尺、線寬10公分
  dbl: .10,                              // 第165、167條 分向限制線／禁止變換車道線：雙線，線寬10公分、間隔10公分
  edge: .15,                             // 第183條 路面邊線：線寬15公分
  stop: .40, stopGap: 2.5,               // 第170條 停止線：線寬30至40公分，距行人穿越道線2至3公尺
  bars: { len: 4, w: .4, gap: .6, set: 3 }, // 第185條 枕木紋：長2至8公尺、寬40公分、間隔40至80公分，距橫交路面邊緣3至5公尺
  zebra: { len: 4, line: .1, w: .4, gap: .4 }, // 第186條 斑馬紋：兩平行線間距3至8公尺、線寬10公分，斜紋40公分、間隔40公分、45度
  noChange: 30,
  arrow: { len: 5, w: .2, head: 1.2, headW: .75, r: .8, tip: 4, again: 30 } // 第188條 指向線
};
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
 * Returns GeoJSON { lines, fills } in lng/lat.
 */
export function buildMarks({ roads, points, osm, center, zoom, radius }) {
  const T = local(center[0], center[1]), mpp = metresPerPx(center[1], zoom), R = [], seen = new Set();
  for (const f of roads) {
    const p = f.properties, G = f.geometry; if (group(p.class) < 0 || p.structure === 'tunnel') continue;
    const parts = G.type === 'LineString' ? [G.coordinates] : G.type === 'MultiLineString' ? G.coordinates : [];
    for (const co of parts) {
      const key = co.length + '|' + co[0] + '|' + co[co.length - 1]; if (seen.has(key)) continue; seen.add(key);
      const pts = co.map(T.to); if (!pts.some(([x, y]) => Math.hypot(x, y) < radius)) { let hit = false; for (let i = 1; i < pts.length && !hit; i++) { const a = pts[i - 1], b = pts[i], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1; hit = project({ x0: a[0], y0: a[1], x1: b[0], y1: b[1], l, s: 0 }, 0, 0).d < radius; } if (!hit) continue; }
      const g = path(pts); if (!g) continue;
      const br = p.structure === 'bridge';
      R.push({ ...g, cls: p.class, gr: group(p.class), one: String(p.oneway) === 'true', lv: br ? Math.max(1, +p.layer || 1) : 0, w: surfacePx(p.class, zoom) * mpp, paint: group(p.class) !== 4 });
    }
  }
  const grid = new Grid(); for (const r of R) segsOf(grid, r, r);
  const sig = [], cw = [], pt = new Set();
  for (const f of points) { if (f.geometry.type !== 'Point') continue; const c = f.properties.class; if (c !== 'crosswalk' && c !== 'traffic_signals') continue;
    const k = c + f.geometry.coordinates; if (pt.has(k)) continue; pt.add(k); const q = T.to(f.geometry.coordinates); if (Math.hypot(q[0], q[1]) < radius + 60) (c === 'crosswalk' ? cw : sig).push(q); }
  const sigGrid = new Grid(); for (const q of sig) sigGrid.add(q[0], q[1], q[0], q[1], q);
  const signal = (x, y, r) => { for (const q of sigGrid.near(x, y, r)) if (Math.hypot(q[0] - x, q[1] - y) <= r) return true; return false; };

  // Which road's surface owns a point: a higher bridge covers it; at the same level the road it lies deepest inside wins
  const owns = (r, x, y) => {
    let mine = Infinity; const N = grid.near(x, y, 10);
    for (const S of N) if (S.r === r) { const d = project(S, x, y).d; if (d < mine) mine = d; }
    const rel = mine / r.w;
    for (const S of N) { const o = S.r; if (o === r || o.lv < r.lv) continue; const d = project(S, x, y).d; if (d > o.w / 2) continue; if (o.lv > r.lv || d / o.w < rel - .02) return false; }
    return true;
  };

  // Junctions
  for (const a of R) {
    a.cuts = [];
    const tested = new Set();
    for (let i = 1; i < a.p.length; i++) {
      const [x0, y0] = a.p[i - 1], [x1, y1] = a.p[i], l = a.cum[i] - a.cum[i - 1], dx = (x1 - x0) / l, dy = (y1 - y0) / l;
      const N = new Set(); for (let t = 0; t <= l; t += 20) for (const S of grid.near(x0 + dx * t, y0 + dy * t, 22)) N.add(S);
      for (const S of grid.near(x1, y1, 4)) N.add(S);
      for (const S of N) {
        const b = S.r; if (b === a || b.lv !== a.lv) continue;
        const sn = Math.abs(dx * S.dy - dy * S.dx); if (sn < .35) continue;
        const den = dx * S.dy - dy * S.dx, ex = S.x0 - x0, ey = S.y0 - y0, u = (ex * S.dy - ey * S.dx) / den, v = (ex * dy - ey * dx) / den;
        if (u < -1.5 || u > l + 1.5 || v < -1.5 || v > S.l + 1.5) continue;
        const s = a.cum[i - 1] + Math.max(0, Math.min(l, u)), k = Math.round(s) + '|' + R.indexOf(b); if (tested.has(k)) continue; tested.add(k);
        const px = x0 + dx * u, py = y0 + dy * u, sg = signal(px, py, 22);
        if (b.gr === 4 && a.gr !== 4 && !sg) continue;            // an unsignalled lane doesn't break the main road's lines
        const cs = Math.sqrt(1 - sn * sn), half = Math.min(25, b.w / 2 / sn + cs / sn * a.w / 2) + .3;
        a.cuts.push([s - half, s + half, sg]);
      }
    }
    a.cuts.sort((p, q) => p[0] - q[0]);
    const M = []; for (const c of a.cuts) { const l = M[M.length - 1]; if (l && c[0] <= l[1] + 14) { l[1] = Math.max(l[1], c[1]); l[2] = l[2] || c[2]; } else M.push(c.slice()); }
    a.zones = M; a.cw = [];
  }

  // Crosswalks: snap each Mapbox point to the road it crosses
  for (const [x, y] of cw) {
    let best = null;
    for (const S of grid.near(x, y, 12)) { const q = project(S, x, y); if (q.d > S.r.w / 2 + 3) continue; const v = q.d + (S.r.lv ? 4 : 0); if (!best || v < best.v) best = { v, r: S.r, s: q.s }; }
    if (!best) continue;
    const r = best.r, h = RULE.bars.len / 2; let s = best.s, ok = true;
    for (const [a, b] of r.zones) { if (s < a - RULE.bars.set - h || s > b + RULE.bars.set + h) continue;
      const left = s - a < b - s, e = left ? a - RULE.bars.set - h : b + RULE.bars.set + h; if (Math.abs(e - s) > 14) ok = false; else s = e; }
    if (!ok || s - h < 0 || s + h > r.len || r.cw.some(c => Math.abs(c.s - s) < h * 2 + 1)) continue;
    const c = at(r, s); r.cw.push({ s, ladder: r.zones.some(([a, b]) => s > a - 35 && s < b + 35) || signal(c.x, c.y, 30), sig: signal(c.x, c.y, 15) });
  }

  // Lane data from OpenStreetMap
  const og = new Grid();
  for (const W of osm || []) { if (W.lf == null) continue; const pts = W.co.map(T.to); if (!pts.some(([x, y]) => Math.hypot(x, y) < radius + 300)) continue; const g = path(pts); if (g) segsOf(og, g, W); }
  const laneAt = (r, s) => { const c = at(r, s); let best = null;
    for (const S of og.near(c.x, c.y, 14)) { const W = S.r; if (W.one !== r.one) continue; const dot = S.dx * c.dx + S.dy * c.dy; if (Math.abs(dot) < .94 || (r.one && dot < 0)) continue;
      const d = project(S, c.x, c.y).d; if (d < 14 && (!best || d < best.d)) best = { d, W, rev: dot < 0 }; }
    return best ? { id: best.W, rev: best.rev } : null; };
  const guess = r => r.one ? { lf: /_link$/.test(r.cls) ? 1 : 2, lb: 0 } : r.gr <= 1 ? { lf: 2, lb: 2 } : { lf: 1, lb: 1 };
  const runsOf = r => { const st = Math.max(4, r.len / Math.max(1, Math.round(r.len / 12))), out = []; let last = null;
    for (let s = 0; s < r.len - .01; s += st) { const m = laneAt(r, Math.min(r.len, s + st / 2)), e = Math.min(r.len, s + st);
      if (last && (!m || !last.m || (m.id === last.m.id && m.rev === last.m.rev))) { last.b = e; if (!last.m) last.m = m; } else out.push(last = { a: s, b: e, m }); }
    for (const q of out) { let A = null; if (q.m) { const W = q.m.id; A = { lf: W.lf, lb: W.one ? 0 : W.lb || 0, tf: W.tf, tb: W.tb, nopass: W.nopass }; if (q.m.rev) A = swapDir(A); }
      q.l = A && A.lf + A.lb > 0 ? A : guess(r); if (!r.one && (!q.l.lf || !q.l.lb)) q.l = { ...guess(r) }; }
    if (out.length) out[out.length - 1].b = r.len;
    return out; };

  const lines = [], fills = [];
  let nArrow = 0, nStop = 0, nCw = 0;
  for (const r of R) {
    const H = r.w / 2, MW = { w: [], e: [], y: [] }, PO = [];
    const keep = (s, o) => { const [x, y] = off(r, s, o); return owns(r, x, y); };
    const long = (kind, a, b, o) => { // one solid piece, split so the parts under a bridge or on another road's surface are dropped
      a = Math.max(0, a); b = Math.min(r.len, b); if (b - a < .1) return;
      const n = Math.max(1, Math.ceil((b - a) / 4)); let cur = null; const bends = r.cum.filter(c => c > a && c < b);
      const flush = () => { if (!cur) return; const S = [cur[0], ...bends.filter(c => c > cur[0] + .05 && c < cur[1] - .05), cur[1]]; MW[kind].push(S.map(s => T.back(off(r, s, o)))); cur = null; };
      for (let i = 0; i < n; i++) { const p = a + (b - a) * i / n, q = a + (b - a) * (i + 1) / n; if (keep((p + q) / 2, o)) { if (cur) cur[1] = q; else cur = [p, q]; } else flush(); }
      flush(); };
    const solid = (kind, RR, o) => { for (const [a, b] of RR) long(kind, a, b, o); };
    const dashed = (kind, RR, o) => { const [on, gap] = RULE.dash, P = on + gap; for (const [a, b] of RR) for (let x = Math.floor(a / P) * P; x < b; x += P) { const p = Math.max(a, x), q = Math.min(b, x + on); if (q - p > .3) long(kind, p, q, o); } };
    const poly = Q => { const q = Q.map(T.back); let A = 0; for (let i = 0; i < Q.length; i++) { const a = Q[i], b = Q[(i + 1) % Q.length]; A += a[0] * b[1] - b[0] * a[1]; } if (A < 0) q.reverse(); q.push(q[0]); PO.push([q]); };
    const box = (a, b, o0, o1) => { if (a < 0 || b > r.len || o1 - o0 < .02 || !keep((a + b) / 2, (o0 + o1) / 2)) return; poly([off(r, a, o0), off(r, b, o0), off(r, b, o1), off(r, a, o1)]); };

    // 枕木紋／斑馬紋行人穿越道線
    for (const c of r.cw) { const c0 = at(r, c.s); if (Math.hypot(c0.x, c0.y) > radius) continue; const n0 = PO.length;
      if (c.ladder) { const B = RULE.bars, n = Math.floor((r.w + B.gap - .2) / (B.w + B.gap)), st = -(n * B.w + (n - 1) * B.gap) / 2; for (let i = 0; i < n; i++) { const o = st + i * (B.w + B.gap); box(c.s - B.len / 2, c.s + B.len / 2, o, o + B.w); } }
      else { const Z = RULE.zebra, u0 = c.s - Z.len / 2, u1 = c.s + Z.len / 2, a0 = u0 + Z.line, a1 = u1 - Z.line, per = (Z.w + Z.gap) * Math.SQRT2, sw = Z.w * Math.SQRT2, cl = v => Math.max(-H, Math.min(H, v));
        box(u0, a0, -H, H); box(a1, u1, -H, H);
        const n = 8; for (let v0 = -H - (a1 - a0) - sw; v0 < H; v0 += per) for (let j = 0; j < n; j++) { const ua = a0 + (a1 - a0) * j / n, ub = a0 + (a1 - a0) * (j + 1) / n, va = v0 + ua - a0, vb = v0 + ub - a0;
          if (Math.max(va, vb) >= H || Math.min(va, vb) + sw <= -H) continue; if (keep((ua + ub) / 2, cl((va + vb + sw) / 2))) poly([off(r, ua, cl(va)), off(r, ub, cl(vb)), off(r, ub, cl(vb + sw)), off(r, ua, cl(va + sw))]); } }
      if (PO.length > n0) nCw++; }

    if (r.paint) {
      // Where each direction stops: before the crosswalk on its side of a signalled junction, else 1 m before the junction
      const stops = [], hb = RULE.bars.len / 2;
      for (const [a, b, sg] of r.zones) { if (!sg) continue;
        for (const d of r.one ? [1] : [1, -1]) { const e = d > 0 ? a : b, c = r.cw.filter(c => d * (e - c.s) >= 0 && d * (e - c.s) < 25).sort((p, q) => d * (p.s - q.s))[0];
          const s = c ? c.s - d * (hb + RULE.stopGap) : e - d; if (d > 0 ? s > 4 : s < r.len - 4) stops.push({ s, d, to: e }); } }
      for (const c of r.cw) if (c.sig && !r.zones.some(([a, b]) => c.s > a - 35 && c.s < b + 35)) for (const d of r.one ? [1] : [1, -1]) { const s = c.s - d * (hb + RULE.stopGap); if (s > 4 && s < r.len - 4) stops.push({ s, d, to: c.s }); }
      const cross = [...r.zones.map(([a, b]) => [a, b]), ...r.cw.map(c => [c.s - hb - .5, c.s + hb + .5])];
      for (const run of runsOf(r)) {
        const { lf, lb, tf, tb, nopass } = run.l, n = lf + lb, in_ = RULE.edge + .1, U = Math.max(1, r.w - 2 * in_), lo = -U / 2, hi = U / 2, L = U / n, yc = lo + lf * L;
        const base = cut([[run.a, run.b]], cross);
        // 路面邊線
        const eb = cut([[run.a, run.b]], r.zones.map(([a, b]) => [a, b])); solid('e', eb, lo - RULE.edge / 2); solid('e', eb, hi + RULE.edge / 2);
        // 行車分向線／分向限制線
        if (lb) { const g = (RULE.line + RULE.dbl) / 2; if (lf >= 2 || lb >= 2 || nopass) { solid('y', base, yc - g); solid('y', base, yc + g); } else dashed('y', base, yc); }
        for (const d of lb ? [1, -1] : [1]) {
          const m = d > 0 ? lf : lb, turn = d > 0 ? tf : tb, mine = stops.filter(t => t.d === d);
          let RR = cut(base, mine.map(t => d > 0 ? [t.s, Math.max(t.s, t.to)] : [Math.min(t.s, t.to), t.s]));
          const Z = m > 1 ? mine.map(t => d > 0 ? [t.s - RULE.noChange, t.s] : [t.s, t.s + RULE.noChange]) : [];
          for (let i = 1; i < m; i++) { const o = d > 0 ? lo + i * L : yc + i * L;
            dashed('w', cut(RR, Z), o);                                                         // 車道線
            const g = (RULE.line + RULE.dbl) / 2; for (const z of Z) { const c = clip(RR, z[0], z[1]); solid('w', c, o - g); solid('w', c, o + g); } } // 禁止變換車道線
          for (const t of mine) { if (t.s < run.a || t.s > run.b) continue;
            const [a, b] = d > 0 ? [t.s - RULE.stop, t.s] : [t.s, t.s + RULE.stop], [o0, o1] = !lb ? [lo, hi] : d > 0 ? [lo, yc - .2] : [yc + .2, hi], k = Math.max(1, Math.round((o1 - o0) / 1.2)), n0 = PO.length;
            for (let i = 0; i < k; i++) box(a, b, o0 + (o1 - o0) * i / k, o0 + (o1 - o0) * (i + 1) / k);   // 停止線
            if (PO.length > n0) nStop++;
            const sp = turn ? turn.split('|') : null; if (!sp || sp.length !== m) continue;
            sp.forEach((v, j) => { const K = new Set(v.split(';').map(x => TURNK[x]).filter(Boolean)); if (!K.size) return; // 指向線
              const o = !lb ? hi - (j + .5) * L : d > 0 ? yc - (j + .5) * L : yc + (j + .5) * L, A = RULE.arrow, q = Math.min(1, L / 2.6);
              for (const back of [A.tip, A.tip + A.again]) { const tip = t.s - d * back, tail = tip - d * A.len; if (Math.min(tip, tail) < run.a || Math.max(tip, tail) > run.b) continue;
                if (cross.some(([x, y]) => Math.max(x, Math.min(tip, tail)) < Math.min(y, Math.max(tip, tail))) || !keep((tip + tail) / 2, o)) continue;
                for (const Q of arrow(K)) poly(Q.map(([u, w]) => off(r, tail + d * u, o + d * w * q))); nArrow++; } }); }
        }
      }
    }
    for (const k in MW) { const M = MW[k].filter(l => l.length > 1); if (M.length) lines.push({ type: 'Feature', properties: { k }, geometry: { type: 'MultiLineString', coordinates: M } }); }
    if (PO.length) fills.push({ type: 'Feature', properties: {}, geometry: { type: 'MultiPolygon', coordinates: PO } });
  }
  const fc = features => ({ type: 'FeatureCollection', features });
  return { lines: fc(lines), fills: fc(fills), stats: { roads: R.length, arrows: nArrow, stops: nStop, crosswalks: nCw } };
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
export function attachRoadMarks({ map, on, osm, debug }) {
  const EMPTY = { type: 'FeatureCollection', features: [] };
  // Line width in metres, but never under about 0.7 px so a 10 cm line stays visible
  const metres = m => { const at22 = m / metresPerPx(24, 22), z = 22 + Math.log2(.7 / at22); return ['interpolate', ['exponential', 2], ['zoom'], Math.min(21.9, z), .7, 22, at22]; };
  map.addSource('rm-road', { type: 'vector', url: 'mapbox://mapbox.mapbox-streets-v8' });
  map.addSource('rm-lines', { type: 'geojson', data: EMPTY, maxzoom: 18, tolerance: .05, buffer: 8 });
  map.addSource('rm-fills', { type: 'geojson', data: EMPTY, maxzoom: 18, tolerance: .05, buffer: 8 });
  const before = map.getLayer('lines-case') ? 'lines-case' : undefined;
  const add = l => map.addLayer({ slot: 'middle', minzoom: MIN_ZOOM, ...l }, before);
  add({ id: 'rm-road', type: 'line', source: 'rm-road', 'source-layer': 'road', minzoom: 15, layout: { visibility: 'none' }, paint: { 'line-opacity': 0 } });
  const WHITE = '#f4f4f0', YELLOW = '#e8b923', glow = .55;
  add({ id: 'rm-fills', type: 'fill', source: 'rm-fills', paint: { 'fill-color': WHITE, 'fill-emissive-strength': glow } });
  for (const [k, col, w] of [['w', WHITE, RULE.line], ['e', WHITE, RULE.edge], ['y', YELLOW, RULE.line]])
    add({ id: 'rm-' + k, type: 'line', source: 'rm-lines', filter: ['==', ['get', 'k'], k], paint: { 'line-color': col, 'line-width': metres(w), 'line-emissive-strength': glow } });

  // Mapbox's own crosswalk and one-way icons would double up with these. There is no public switch for them, so this is best-effort.
  const own = v => { try { for (const f of map.style.fragments) if (f.id === 'basemap') for (const { id } of f.style.stylesheet.layers) if (/^crosswalks$|oneway-arrow/.test(id)) f.style.setLayoutProperty(id, 'visibility', v ? 'visible' : 'none'); } catch (e) {} };

  let built = null, timer = 0, active = null, shown = false;
  const show = v => { if (v === active) return; active = v; for (const id of ['rm-road', 'rm-fills', 'rm-w', 'rm-e', 'rm-y']) map.setLayoutProperty(id, 'visibility', v ? 'visible' : 'none'); };
  function build() {
    timer = 0; show(on());
    const z = map.getZoom(), act = active && z >= MIN_ZOOM;
    if (shown === !act) own(!act); shown = act;
    if (!act) { built = null; return; }
    const c = map.getCenter(), ctr = [c.lng, c.lat], radius = z > 17.5 ? 600 : 1000;
    let roads = map.querySourceFeatures('rm-road', { sourceLayer: 'road' }), points = map.querySourceFeatures('rm-road', { sourceLayer: 'structure' });
    // Only full-detail tiles; far tiles under a tilted camera hold simplified copies of the same roads
    const full = f => f._z === undefined || f._z >= 15; roads = roads.filter(full); points = points.filter(full);
    const O = osm(), n = roads.length + '|' + [...new Set(roads.map(f => f._z + '/' + f._x + '/' + f._y))].sort().join(), moved = built ? Math.hypot((ctr[0] - built.c[0]) * 101000, (ctr[1] - built.c[1]) * 111000) : 1e9;
    if (built && moved < radius * .25 && Math.abs(z - built.z) < .12 && n === built.n && O.length === built.o) return;
    const t = performance.now(), M = buildMarks({ roads, points: points.concat(roads.filter(f => f.geometry.type === 'Point')), osm: O, center: ctr, zoom: Math.min(22, z), radius });
    map.getSource('rm-lines').setData(M.lines); map.getSource('rm-fills').setData(M.fills);
    built = { c: ctr, z, n, o: O.length, stats: M.stats, ms: performance.now() - t }; if (debug) debug(built);
  }
  // Trailing throttle: keeps up during a follow-camera ride without rebuilding every frame
  const refresh = () => { if (!timer) timer = setTimeout(build, 300); };
  // Tiles that come back from Mapbox's cache raise no event, so look again after the view settles
  let s1 = 0, s2 = 0;
  const moved = () => { refresh(); clearTimeout(s1); clearTimeout(s2); s1 = setTimeout(refresh, 1200); s2 = setTimeout(refresh, 3500); };
  map.on('moveend', moved);
  map.on('sourcedata', e => { if (e.sourceId === 'rm-road' && e.tile) refresh(); });
  refresh();
  return { refresh, get built() { return built; } };
}

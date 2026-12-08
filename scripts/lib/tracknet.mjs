// Real track network: join every OpenStreetMap track at shared nodes (switches, end points),
// so trains can find paths on the real tracks; and compute track heights at every point from terrain, structure and grade limits

const KX = 111.32 * Math.cos(23.7 * Math.PI / 180), KY = 110.57; // Lat/lon → km
const km = (a, b) => Math.hypot((b[0] - a[0]) * KX, (b[1] - a[1]) * KY);
const unit = (a, b) => { const x = (b[0] - a[0]) * KX, y = (b[1] - a[1]) * KY, l = Math.hypot(x, y) || 1; return [x / l, y / l]; };
const ekey = (a, b) => a < b ? a + '-' + b : b + '-' + a;
const TURN = Math.cos(35 * Math.PI / 180); // At most 35 degrees of turn through a switch; no sharp turns or reversing

function heapPush(h, x) { h.push(x); let i = h.length - 1; while (i) { const p = (i - 1) >> 1; if (h[p][0] <= h[i][0]) break; [h[p], h[i]] = [h[i], h[p]]; i = p; } }
function heapPop(h) {
  const top = h[0], last = h.pop();
  if (h.length) { h[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < h.length && h[l][0] < h[m][0]) m = l; if (r < h.length && h[r][0] < h[m][0]) m = r; if (m === i) break; [h[m], h[i]] = [h[i], h[m]]; i = m; } }
  return top;
}

export class TrackNet {
  // ways: [type, structure, coordinates, track, gauge, node ids, layer]
  constructor(ways) {
    const pos = new Map(), adj = new Map(), info = new Map();
    for (const [ty, st, co, svc, gauge, nodes, layer, , srv] of ways) {
      if (!nodes || nodes.length !== co.length) continue;
      for (let i = 0; i < nodes.length; i++) { pos.set(nodes[i], co[i]); if (!adj.has(nodes[i])) adj.set(nodes[i], new Set()); }
      for (let i = 1; i < nodes.length; i++) {
        const a = nodes[i - 1], b = nodes[i]; if (a === b) continue;
        adj.get(a).add(b); adj.get(b).add(a); info.set(ekey(a, b), { st, layer: layer || 0, ty, svc, srv: srv || '' });
      }
    }
    this.links = []; this.ends = new Map(); this.grid = new Map(); this.pos = pos; this.nodeAt = new Map(); // Node → [link, distance along the link]
    const isJ = n => adj.get(n).size !== 2, seen = new Set();
    const walk = (s, nx) => { const nodes = [s, nx]; let prev = s, cur = nx; while (!isJ(cur) && cur !== s) { const nb = [...adj.get(cur)].find(x => x !== prev); prev = cur; cur = nb; nodes.push(cur); } return nodes; };
    const add = nodes => {
      for (let i = 1; i < nodes.length; i++) seen.add(ekey(nodes[i - 1], nodes[i]));
      const co = nodes.map(n => pos.get(n)), E = nodes.slice(1).map((n, i) => info.get(ekey(nodes[i], n)));
      const cum = [0]; for (let i = 1; i < co.length; i++) cum.push(cum[i - 1] + km(co[i - 1], co[i]));
      const L = { co, E, cum, len: cum[cum.length - 1], ty: E[0].ty, svc: E.filter(e => e.svc).length > E.length / 2 ? 1 : 0, cross: E.filter(e => e.srv === 'crossover').length > E.length / 2 ? 1 : 0, yard: E.filter(e => /yard|spur/.test(e.srv)).length > E.length / 2 ? 1 : 0, n0: nodes[0], n1: nodes[nodes.length - 1] };
      const id = this.links.length; this.links.push(L);
      nodes.forEach((n, i) => { if (!this.nodeAt.has(n) || (i > 0 && i < nodes.length - 1)) this.nodeAt.set(n, [id, cum[i]]); });
      for (const [n, end] of [[L.n0, 0], [L.n1, 1]]) { if (!this.ends.has(n)) this.ends.set(n, []); this.ends.get(n).push([id, end]); }
      // Spatial index: each segment cut into pieces of at most 50 m, placed in 100 m grid cells by midpoint
      for (let i = 1; i < co.length; i++) {
        const a = co[i - 1], b = co[i], n = Math.max(1, Math.ceil(km(a, b) / 0.05));
        for (let j = 0; j < n; j++) {
          const p = [a[0] + (b[0] - a[0]) * j / n, a[1] + (b[1] - a[1]) * j / n], q = [a[0] + (b[0] - a[0]) * (j + 1) / n, a[1] + (b[1] - a[1]) * (j + 1) / n];
          const k = Math.floor((p[0] + q[0]) / 2 * KX / 0.1) + ',' + Math.floor((p[1] + q[1]) / 2 * KY / 0.1);
          if (!this.grid.has(k)) this.grid.set(k, []);
          this.grid.get(k).push([id, i, p, q, cum[i - 1] + km(a, p)]);
        }
      }
    };
    for (const n of adj.keys()) if (isJ(n)) for (const m of adj.get(n)) if (!seen.has(ekey(n, m))) add(walk(n, m));
    for (const n of adj.keys()) for (const m of adj.get(n)) if (!seen.has(ekey(n, m))) add(walk(n, m)); // Loop track without switches
    // In OSM two tracks sometimes touch at their ends without a shared node: ends within 4 m of each other are treated as connected
    const eg = new Map(), ek = p => Math.floor(p[0] * KX / 0.01) + ',' + Math.floor(p[1] * KY / 0.01);
    for (const n of this.ends.keys()) { const k = ek(pos.get(n)); if (!eg.has(k)) eg.set(k, []); eg.get(k).push(n); }
    this.bridged = 0;
    for (const [n, list] of this.ends) {
      if (list.length !== 1) continue; // Only dead ends are handled
      const p = pos.get(n), [cx, cy] = ek(p).split(',').map(Number);
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const m of eg.get((cx + i) + ',' + (cy + j)) || []) {
        if (m === n || km(p, pos.get(m)) > 0.004) continue;
        const ml = this.ends.get(m), mine = list[0];
        for (const e of ml) if (!list.some(x => x[0] === e[0] && x[1] === e[1]) && e[0] !== mine[0]) { list.push(e); this.bridged++; }
        if (!ml.some(x => x[0] === mine[0] && x[1] === mine[1])) ml.push(mine); // Connect both directions
      }
    }
  }
  // Tangent at the end of a link along its direction of travel (dir +1 runs from start to end)
  // End tangents are taken over about 30 m, so small wiggles in OSM lines at their ends do not throw off the turn test
  far(L, fromEnd) { const lk = this.links[L], c = lk.co, n = c.length; if (!fromEnd) { let i = 1; while (i < n - 1 && lk.cum[i] < 0.03) i++; return c[i]; } let i = n - 2; while (i > 0 && lk.len - lk.cum[i] < 0.03) i--; return c[i]; }
  tanEnd(L, dir) { const c = this.links[L].co, n = c.length; return dir > 0 ? unit(this.far(L, 1), c[n - 1]) : unit(this.far(L, 0), c[0]); }
  tanStart(L, dir) { const c = this.links[L].co, n = c.length; return dir > 0 ? unit(c[0], this.far(L, 0)) : unit(c[n - 1], this.far(L, 1)); }
  // Find the track a train should use near a station: same type, parallel to the direction of travel; within the same group of parallel tracks (centres within 8 m),
  // pick the one furthest towards the running side (TRA and HSR left, metro right). Unaffected by the centre line being a metre or two off. Returns sorted candidates
  candidates(p, h, ty, side, alt, relax = false) {
    const x = p[0] * KX, y = p[1] * KY, cx = Math.floor(x / 0.1), cy = Math.floor(y / 0.1), per = new Map(), R = relax ? 3 : 2, MAXD = relax ? 0.28 : 0.15, MINDOT = relax ? 0.5 : 0.85;
    // Search radius 150 m (280 m when relaxed): TDX station coordinates are often at the station building, possibly a hundred metres or more from the track
    for (let i = -R; i <= R; i++) for (let j = -R; j <= R; j++) for (const [L, , a, b, s0] of this.grid.get((cx + i) + ',' + (cy + j)) || []) {
      const lk = this.links[L]; if (lk.ty !== ty && lk.ty !== alt) continue;
      const t = unit(a, b), dot = t[0] * h[0] + t[1] * h[1]; if (Math.abs(dot) < MINDOT) continue;
      const ax = a[0] * KX, ay = a[1] * KY, dx = b[0] * KX - ax, dy = b[1] * KY - ay, L2 = dx * dx + dy * dy;
      const u = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2)), px = ax + dx * u, py = ay + dy * u;
      const d = Math.hypot(px - x, py - y); if (d > MAXD) continue;
      const o = ((px - x) * -h[1] + (py - y) * h[0]) * 1000; // m, left positive
      const c = { L, s: s0 + Math.sqrt(L2) * u, dir: dot > 0 ? 1 : -1, o, d, alt: lk.ty !== ty };
      if (!per.has(L) || d < per.get(L).d) per.set(L, c);
    }
    const list = [...per.values()]; if (!list.length) return [];
    const mid = list.reduce((m, c) => Math.abs(c.o) < Math.abs(m.o) ? c : m).o; // The track closest to the centre stands for this group's position
    for (const c of list) c.score = (Math.abs(c.o - mid) > 25 ? 200 : 0) // Station tracks are often 10–20 m apart across platforms, so anything within 25 m counts as one group (the other main line is included)
      + 0 - c.o * side + (this.links[c.L].svc ? 40 : 0) + (c.alt ? 300 : 0) + c.d * 300;
    return list.sort((a, b) => a.score - b.score);
  }
  project(p, h, ty, side) { return this.candidates(p, h, ty, side)[0] || null; }
  // Path between two stations on the real tracks; returns null if none is found
  // Take the top three candidate tracks at each end, try them in order, and return the first that works
  // The other type is accepted too (HSR track in OSM may lack the highspeed tag, some metro is tagged as conventional rail), but scores worse
  // ---------------- Stop positions (following RailIsland: candidate stopping positions are OSM railway=stop nodes, one per track, at most 8 per station)
  // stops: [station name, lon, lat, node id] (when the node id is null, the coordinates are projected onto the nearest track)
  setStops(stops) {
    const norm = x => String(x || '').replaceAll('臺', '台').replace(/\s*[（(].*?[）)]/g, '').replace(/(火車站|車站)$/, '').replace(/-環島$/, '').trim();
    this.norm = norm; this.stops = [];
    for (const [name, lng, lat, node] of stops) {
      let L = null, s = 0, p = null;
      if (node != null && this.nodeAt.has(String(node))) { [L, s] = this.nodeAt.get(String(node)); p = this.pos.get(String(node)); }
      else if (lng != null) { const q = this.nearest([lng, lat], 0.005); if (q) { L = q.L; s = q.s; p = q.p; } }
      if (L == null) continue;
      this.stops.push({ name: norm(name), L, s, p, ty: this.links[L].ty, key: node != null ? 'N' + node : 'S' + L + ':' + s.toFixed(4) });
    }
  }
  // Nearest track position to point p (within maxKm)
  nearest(p, maxKm, ok = () => true) {
    const x = p[0] * KX, y = p[1] * KY, cx = Math.floor(x / 0.1), cy = Math.floor(y / 0.1); let best = null;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const [L, , a, b, s0] of this.grid.get((cx + i) + ',' + (cy + j)) || []) {
      if (!ok(L)) continue;
      const ax = a[0] * KX, ay = a[1] * KY, dx = b[0] * KX - ax, dy = b[1] * KY - ay, L2 = dx * dx + dy * dy || 1e-12;
      const u = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2)), d = Math.hypot(ax + dx * u - x, ay + dy * u - y);
      if (d <= maxKm && (!best || d < best.d)) best = { L, s: s0 + Math.sqrt(L2) * u, d, p: [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u] };
    }
    return best;
  }
  pointOn(L, s) { const lk = this.links[L]; let i = 1; while (i < lk.co.length - 1 && lk.cum[i] < s) i++; const f = Math.max(0, Math.min(1, (s - lk.cum[i - 1]) / ((lk.cum[i] - lk.cum[i - 1]) || 1))); return [lk.co[i - 1][0] + (lk.co[i][0] - lk.co[i - 1][0]) * f, lk.co[i - 1][1] + (lk.co[i][1] - lk.co[i - 1][1]) * f]; }
  // Tangent of link L at s (along the +1 direction)
  tanAt(L, s) { const lk = this.links[L]; let i = 1; while (i < lk.co.length - 1 && lk.cum[i] < s) i++; return unit(lk.co[i - 1], lk.co[i]); }
  // Candidate stop positions for a station: same-name stops within 500 m, unnamed stops within 300 m; only the nearest per track is kept, at most 8
  // Stations without stop positions: the nearest point on each same-type track within 250 m (excluding yards and crossovers)
  stopCandidates(name, p, ty, alt) {
    const nm = this.norm ? this.norm(name) : name, okTy = L => this.links[L].ty === ty || (alt && this.links[L].ty === alt), per = new Map();
    for (const st of this.stops || []) {
      if (!okTy(st.L)) continue;
      const d = km(st.p, p), named = !!st.name, match = st.name === nm;
      if (named && !match) continue; if (d > (match ? 0.5 : 0.3)) continue;
      if (!per.has(st.L)) per.set(st.L, []); per.get(st.L).push({ st, d });
    }
    // Several stop positions on one track (OSM often tags both ends of a platform): take the middle (following RailIsland: the whole train stops in the middle of the platform track)
    let list = [...per.entries()].map(([L, l]) => { const s = l.reduce((t, x) => t + x.st.s, 0) / l.length, k = l.slice().sort((a, b) => a.d - b.d)[0];
      return { L, s, p: this.pointOn(L, s), key: l.length > 1 ? 'M' + L + ':' + s.toFixed(4) : k.st.key, d: k.d, alt: this.links[L].ty !== ty }; });
    // Metro and light rail: OSM often tags stop positions on only one track (Taichung MRT Beitun Main Station, Jiushe), so the other track is never chosen and both directions crowd onto one track head-on.
    // When a station has stop positions, the nearest point on every other same-type track within 25 m without one also becomes a candidate
    if (list.length && ty === 'm') {
      // Same-name stop positions that belong to another line (Danhai LRT Hongshulin matching the Taipei Metro Hongshulin platform 132 m away): widen the search to 30 m closer than the nearest same-name stop
      const R = Math.min(0.15, Math.max(0.025, Math.min(...list.map(c => c.d)) - 0.03));
      const have = new Set(list.map(c => c.L)), x = p[0] * KX, y = p[1] * KY, cx = Math.floor(x / 0.1), cy = Math.floor(y / 0.1), add = new Map();
      for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) for (const [L, , a, b, s0] of this.grid.get((cx + i) + ',' + (cy + j)) || []) {
        if (have.has(L) || this.links[L].ty !== ty || this.links[L].yard || this.links[L].cross) continue;
        const ax = a[0] * KX, ay = a[1] * KY, dx = b[0] * KX - ax, dy = b[1] * KY - ay, L2 = dx * dx + dy * dy || 1e-12;
        const u = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2)), d = Math.hypot(ax + dx * u - x, ay + dy * u - y); if (d > R) continue;
        const s = s0 + Math.sqrt(L2) * u, old = add.get(L);
        if (!old || d < old.d) add.set(L, { L, s, p: [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u], key: 'S' + L + ':' + s.toFixed(4), d, alt: false });
      }
      list.push(...add.values());
    }
    if (!list.length) {
      const x = p[0] * KX, y = p[1] * KY, cx = Math.floor(x / 0.1), cy = Math.floor(y / 0.1);
      for (let i = -3; i <= 3; i++) for (let j = -3; j <= 3; j++) for (const [L, , a, b, s0] of this.grid.get((cx + i) + ',' + (cy + j)) || []) {
        if (!okTy(L) || this.links[L].yard || this.links[L].cross) continue;
        const ax = a[0] * KX, ay = a[1] * KY, dx = b[0] * KX - ax, dy = b[1] * KY - ay, L2 = dx * dx + dy * dy || 1e-12;
        const u = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2)), d = Math.hypot(ax + dx * u - x, ay + dy * u - y); if (d > 0.25) continue;
        const s = s0 + Math.sqrt(L2) * u, old = per.get(L);
        if (!old || d < old.d) per.set(L, { L, s, p: [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u], key: 'S' + L + ':' + s.toFixed(4), d, alt: this.links[L].ty !== ty });
      }
      list = [...per.values()];
    }
    return list.sort((a, b) => (a.alt - b.alt) || a.d - b.d).slice(0, 8);
  }
  // All candidate paths between two stations: shortest path from each stop position at station A to each at station B, plus one alternative found by blocking the middle (at most 115% of the shortest)
  // Preference score (lower is better, following RailIsland): when the origin/destination stop is on the side opposite the running side, offset (m) × 10; +2 per crossover piece
  // Each path records sk, gk = origin/destination stop + direction: the previous piece's gk must equal the next piece's sk to count as the same stop, continuing without reversing
  stationOptions(CA, hA, CB, hB, ty, side, maxKm, avoid = null, term = [false, false]) {
    if (!CA.length || !CB.length) return { fail: !CA.length ? 'no-start' : 'no-goal', nA: CA.length, nB: CB.length };
    this.rty = ty; this.avoid = null; this.turn = TURN; this.block = null; // avoid is only used for sorting (adding it to the route1 cost would push paths that detour onto the opposite main line past the distance limit and drop them)
    const dirAt = (c, h) => { const t = this.tanAt(c.L, c.s); return t[0] * h[0] + t[1] * h[1] >= 0 ? 1 : -1; };
    const mid = l => [l.reduce((t, c) => t + c.p[0], 0) / l.length, l.reduce((t, c) => t + c.p[1], 0) / l.length], mA = mid(CA), mB = mid(CB);
    const sideOf = (c, m, h) => ((c.p[1] - m[1]) * KY * h[0] - (c.p[0] - m[0]) * KX * h[1]) * 1000; // m, positive to the left of the direction of travel
    const out = [], seen = new Set();
    const lenOf = r => { let t = 0; for (let i = 1; i < r.co.length; i++) t += km(r.co[i - 1], r.co[i]); return t; };
    // Origin/destination directions are first judged from the line's overall direction; when no route is found for the whole stretch (e.g. Guandu → Zhuwei, where the track swings in a big curve so the straight-line direction does not match the track),
    // every origin/destination stop pair tries all four direction combinations and takes the shortest
    const HALF = { r: 0.08, h: 0.15, m: 0.06 }[ty] || 0.08, head = (c, dir) => Math.max(0, Math.min(this.links[c.L].len, c.s + dir * HALF));
    const tryPair = (a, b, da, db) => {
      // A stop position is the centre of the whole train while a path's end is the front: push forward half a train along the direction of travel (typical length; stop at the track end if it runs out)
      const sa = { L: a.L, s: head(a, da), dir: da }, gb = { L: b.L, s: head(b, db), dir: db };
      const tries = [];
      const r1 = this.route1(sa, gb, maxKm); if (!r1) return null; tries.push(r1);
      const midL = r1.links[Math.floor(r1.links.length / 2)];
      if (r1.links.length > 2) { this.block = new Set([midL]); const r2 = this.route1(sa, gb, lenOf(r1) * 1.15 + 0.1); this.block = null; if (r2) tries.push(r2); }
      return tries.map(r => { r.sa = sa; r.gb = gb; return r; });
    };
    const add = (a, b, tries) => {
      for (const r of tries) {
        const key = r.seq.map(x => x.join(':')).join(',') + '|' + a.key + '|' + b.key; if (seen.has(key)) continue; seen.add(key);
        const as = sideOf(a, mA, hA) * side, bs = sideOf(b, mB, hB) * side;
        r.sk = a.key + ':' + r.sa.dir; r.gk = b.key + ':' + r.gb.dir; r.ss = r.sa.s; r.gs = r.gb.s; r._len = lenOf(r); r.gside = bs; r.sside = as;
        // Terminals are the exception: trains turn back there and may switch to the other platform track (term: whether the origin/destination is a line end)
        // Metro and light-rail double track: stopping on the wrong-direction track at either end (more than 1.5 m towards the side opposite the running side) is heavily penalised, costlier than one conflicting cell:
        // better to hold at the previous station than to run the whole trip against traffic and block opposing trains (single track has only one candidate with zero offset, so it is unaffected)
        // Not applied to TRA: when tried, overlaps increased (large TRA stations often have platform tracks shared by both directions, and single-track passing loops need the other track)
        const WRONG = ty === 'm' ? 30000 : 0;
        r.pref = (Math.max(0, -as) + Math.max(0, -bs)) * 10 + (as < -1.5 && !term[0] ? WRONG : 0) + (bs < -1.5 && !term[1] ? WRONG : 0) + r.seq.filter(([L]) => this.links[L].cross).length * 2 + (a.alt || b.alt ? 300 : 0) + r.seq.filter(([L]) => this.links[L].yard).length * 50;
        delete r.sa; delete r.gb; out.push(r);
      }
    };
    // Each origin/destination stop pair is judged on its own: try all four directions only when the overall direction fails (not only when the whole stretch fails: at a sharply curving branch,
    // one track works with the overall direction and the other does not, and the failing one would be missed, e.g. Danhai LRT Binhai Shalun towards Danhai New Town)
    for (const a of CA) for (const b of CB) {
      const da0 = dirAt(a, hA), db0 = dirAt(b, hB), t0 = tryPair(a, b, da0, db0); if (t0) { add(a, b, t0); continue; }
      let best = null; for (const da of [1, -1]) for (const db of [1, -1]) { if (da === da0 && db === db0) continue; const t = tryPair(a, b, da, db); if (t && (!best || lenOf(t[0]) < lenOf(best[0]))) best = t; }
      if (best) { add(a, b, best); this.anyDir = (this.anyDir || 0) + 1; }
    }
    if (!out.length) return { fail: 'no-path', nA: CA.length, nB: CB.length, reach: this.lastReach };
    const m = Math.min(...out.map(r => r._len));
    const shared = r => avoid ? r.seq.reduce((t, [L]) => t + (avoid.has(L) ? this.links[L].len : 0), 0) * 100 : 0;
    const sorted = out.filter(r => r._len <= m * 1.5 + 0.3).sort((x, y) => (x.pref + shared(x)) - (y.pref + shared(y)));
    // Keep at least one path for every origin/destination stop pair (so consecutive pieces can connect); other alternatives are sorted after them
    const firsts = [], rest = [], pairs = new Set();
    for (const r of sorted) { const k = r.sk + '>' + r.gk; if (pairs.has(k)) rest.push(r); else { pairs.add(k); firsts.push(r); } }
    return [...firsts, ...rest];
  }
  route(A, hA, B, hB, ty, side, maxKm) {
    const alt = ty === 'h' ? 'r' : ty === 'm' ? 'r' : null; this.rty = ty;
    // Strict conditions first (within 150 m of the station, similar direction, at most 35 degrees through switches); relax if nothing is found (280 m, 55 degrees)
    let last = null;
    for (const relax of [false, true]) {
      const pen = c => (this.avoid && this.avoid.has(c.L) ? 150 : 0), srt = l => l.map(c => ({ ...c, score: c.score + pen(c) })).sort((a, b) => a.score - b.score);
      const SA = srt(this.candidates(A, hA, ty, side, alt, relax)).slice(0, 4), SB = srt(this.candidates(B, hB, ty, side, alt, relax)).slice(0, 4);
      if (!SA.length || !SB.length) { last = { fail: !SA.length ? 'no-start' : 'no-goal', nA: SA.length, nB: SB.length }; continue; }
      const pairs = []; for (const s of SA) for (const g of SB) pairs.push([s.score + g.score, s, g]);
      pairs.sort((a, b) => a[0] - b[0]);
      this.turn = relax ? Math.cos(55 * Math.PI / 180) : TURN;
      for (const [, s, g] of pairs) { const r = this.route1(s, g, maxKm); if (r) { r.relaxed = relax; return r; } }
      last = { fail: 'no-path', nA: SA.length, nB: SB.length, reach: this.lastReach };
    }
    return last;
  }
  // All feasible track paths for one stretch (station A → B, one running direction): take the top few candidate tracks at A and B and route between every pair
  // Each path records its origin/destination tracks (sk, gk = link id:direction); during dispatch consecutive pieces must join on the same track
  // avoid: tracks already used by the other direction (on double track each direction keeps to its own, cost × 3; single track still works)
  routeOptions(A, hA, B, hB, ty, side, maxKm, K = 3, avoid = null) {
    const alt = ty === 'h' ? 'r' : ty === 'm' ? 'r' : null; this.rty = ty; this.avoid = avoid;
    let last = null;
    for (const relax of [false, true]) {
      const SA = this.candidates(A, hA, ty, side, alt, relax).slice(0, K), SB = this.candidates(B, hB, ty, side, alt, relax).slice(0, K);
      if (!SA.length || !SB.length) { last = { fail: !SA.length ? 'no-start' : 'no-goal', nA: SA.length, nB: SB.length }; continue; }
      this.turn = relax ? Math.cos(55 * Math.PI / 180) : TURN;
      const out = [], seen = new Set();
      for (const a of SA) for (const b of SB) {
        const r = this.route1(a, b, maxKm); if (!r) continue;
        const key = r.seq.map(x => x.join(':')).join(','); if (seen.has(key)) continue; seen.add(key);
        r.sk = a.L + ':' + a.dir; r.gk = b.L + ':' + b.dir; r.ss = a.s; r.gs = b.s; r.pref = a.score + b.score; r.relaxed = relax; out.push(r);
      }
      if (out.length) {
        // Reject paths that are too roundabout (15% or more longer than the shortest)
        const lenOf = r => { if (r._len == null) { let t = 0; for (let i = 1; i < r.co.length; i++) t += km(r.co[i - 1], r.co[i]); r._len = t; } return r._len; }, /* Length actually travelled (only a short part of a long link is used, so not the whole link) */ m = Math.min(...out.map(lenOf));
        // Sort: candidate track score + length shared with the opposite direction (100 points per km); on double track prefer the path separate from the opposite direction
        const shared = r => avoid ? r.seq.reduce((t, [L]) => t + (avoid.has(L) ? this.links[L].len : 0), 0) * 100 : 0;
        return out.filter(r => lenOf(r) <= m * 1.15 + 0.1).sort((x, y) => (x.pref + shared(x)) - (y.pref + shared(y)));
      }
      last = { fail: 'no-path', nA: SA.length, nB: SB.length, reach: this.lastReach };
    }
    return last;
  }
  route1(s, g, maxKm) {
    const len = L => this.links[L].len, cost = L => len(L) * (this.links[L].svc ? 1.3 : 1) * (this.rty && this.links[L].ty !== this.rty ? 4 : 1) * (this.avoid && this.avoid.has(L) ? 3 : 1); // Prefer track of one's own type (HSR on HSR track); avoid reusing tracks already taken by the opposite direction (each direction on its own track on double track)
    let best = null, bestCost = Infinity;
    if (s.L === g.L && s.dir === g.dir && (g.s - s.s) * s.dir > 0) { best = [[s.L, s.dir]]; bestCost = Math.abs(g.s - s.s); }
    const dist = new Map(), prev = new Map(), h = [];
    const k0 = s.L + ':' + s.dir, c0 = s.dir > 0 ? len(s.L) - s.s : s.s;
    dist.set(k0, c0); heapPush(h, [c0, s.L, s.dir]);
    this.lastReach = 0;
    while (h.length) {
      const [c, L, dir] = heapPop(h); this.lastReach = Math.max(this.lastReach, c);
      if (c >= bestCost || c > maxKm) break;
      if (c > dist.get(L + ':' + dir)) continue;
      const lk = this.links[L], n = dir > 0 ? lk.n1 : lk.n0, t = this.tanEnd(L, dir);
      // Switches: the straight route adds no cost, diverging adds 60 m, to avoid zigzagging across several tracks inside a station for a tiny distance saving
      const nx = (this.ends.get(n) || []).filter(([L2, end2]) => !(L2 === L && (end2 === 1) === (dir > 0))).map(([L2, end2]) => { const d2 = end2 === 0 ? 1 : -1, t2 = this.tanStart(L2, d2); return [L2, end2, d2, t[0] * t2[0] + t[1] * t2[1]]; });
      const straight = nx.reduce((m, x) => Math.max(m, x[3]), -2);
      for (const [L2, end2, d2, dot] of nx) {
        if (dot < (this.turn ?? TURN)) continue;
        const sw = nx.length > 1 && dot < straight - 1e-4 ? 0.06 : 0;
        if (L2 === g.L && d2 === g.dir) {
          const tot = c + sw + (d2 > 0 ? g.s : len(L2) - g.s);
          if (tot < bestCost) { bestCost = tot; best = { end: [L2, d2], from: L + ':' + dir }; }
          continue;
        }
        if (this.block && this.block.has(L2)) continue;
        const k2 = L2 + ':' + d2, nc = c + sw + cost(L2);
        if (nc < (dist.get(k2) ?? Infinity)) { dist.set(k2, nc); prev.set(k2, L + ':' + dir); heapPush(h, [nc, L2, d2]); }
      }
    }
    if (!best) return null;
    let seq;
    if (Array.isArray(best)) seq = best;
    else { seq = [best.end]; for (let k = best.from; k; k = prev.get(k)) { const [L, d] = k.split(':').map(Number); seq.push([L, d]); if (k === k0) break; } seq.reverse(); }
    // Assemble the polyline with each vertex's structure and layer
    const co = [], st = [], layer = [];
    seq.forEach(([L, d], i) => {
      const lk = this.links[L], a = i === 0 ? s.s : (d > 0 ? 0 : lk.len), b = i === seq.length - 1 ? g.s : (d > 0 ? lk.len : 0);
      const pts = this.sub(L, a, b);
      for (let j = co.length ? 1 : 0; j < pts.length; j++) { co.push(pts[j].p); st.push(pts[j].e.st); layer.push(pts[j].e.layer); }
    });
    return co.length > 1 ? { co, st, layer, links: seq.map(x => x[0]), seq } : null;
  }
  // The piece of a link from a to b (km); a > b means the reverse direction
  sub(L, a, b) {
    const lk = this.links[L], out = [], at = s => { let i = 1; while (i < lk.cum.length - 1 && lk.cum[i] < s) i++; const f = (s - lk.cum[i - 1]) / ((lk.cum[i] - lk.cum[i - 1]) || 1), p = lk.co[i - 1], q = lk.co[i]; return { p: [p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f], e: lk.E[i - 1] }; };
    out.push(at(a));
    if (a < b) { for (let i = 0; i < lk.co.length; i++) if (lk.cum[i] > a && lk.cum[i] < b) out.push({ p: lk.co[i], e: lk.E[Math.min(i, lk.E.length - 1)] }); }
    else { for (let i = lk.co.length - 1; i >= 0; i--) if (lk.cum[i] < a && lk.cum[i] > b) out.push({ p: lk.co[i], e: lk.E[Math.max(0, i - 1)] }); }
    out.push(at(b));
    return out;
  }
}

// ---------------------------------------------------------------- Heights

const GRADE = { r: 0.025, h: 0.035, m: 0.04 }; // Grade limits (TRA, HSR, metro)
const ELEV_H = (st, layer) => st === 'k' ? 5 : layer >= 2 ? 15 : 8;                               // Urban viaduct height above ground
const DEPTH = layer => layer <= -3 ? 28 : layer === -2 ? 20 : 12;                                  // Urban underground depth

// A point every 20 m along the path, giving the track's height relative to the ground (m, negative underground)
// Urban viaduct/underground: ground height + a fixed height, with ramps at the grade limit before and after
// Mountain bridges/tunnels: the track runs straight between the ground heights at both ends (across valleys, through hills)
export function profile(path, dem, ty) {
  const P = [], C = [], LY = [], orig = [];
  for (let i = 0; i < path.co.length; i++) {
    if (i) { const a = path.co[i - 1], b = path.co[i], n = Math.max(1, Math.ceil(km(a, b) / 0.02)); for (let j = 1; j < n; j++) { P.push([a[0] + (b[0] - a[0]) * j / n, a[1] + (b[1] - a[1]) * j / n]); C.push(path.st[i - 1]); LY.push(path.layer[i - 1]); } }
    orig.push(P.length); P.push(path.co[i]); C.push(path.st[i]); LY.push(path.layer[i]);
  }
  const n = P.length, S = [0]; for (let i = 1; i < n; i++) S.push(S[i - 1] + km(P[i - 1], P[i]) * 1000);
  let G = P.map(p => dem ? dem.elev(p[0], p[1]) : null);
  if (G.every(v => v == null)) G = G.map(() => 0);
  let last = -1; for (let i = 0; i < n; i++) if (G[i] != null) { for (let j = last + 1; j < i; j++) G[j] = last < 0 ? G[i] : G[last] + (G[i] - G[last]) * (j - last) / (i - last); last = i; }
  for (let j = last + 1; j < n; j++) G[j] = G[last];
  G = G.map((_, i) => { let t = 0, c = 0; for (let k = Math.max(0, i - 5); k <= Math.min(n - 1, i + 5); k++) { t += G[k]; c++; } return t / c; }); // 100 m smoothing
  const Gl = G.map((_, i) => { let t = 0, c = 0; for (let k = Math.max(0, i - 25); k <= Math.min(n - 1, i + 25); k++) { t += G[k]; c++; } return t / c; });
  const g = GRADE[ty] || 0.03, T = G.slice(), urban = new Array(n).fill(false);
  for (let a = 0; a < n;) {
    let b = a; while (b + 1 < n && C[b + 1] === C[a]) b++;
    const c = C[a];
    if (c !== 'g') {
      const ly = Math.round(LY.slice(a, b + 1).reduce((x, y) => x + y, 0) / (b - a + 1));
      const H = c === 'u' ? -DEPTH(ly) : ELEV_H(c, ly);
      const A = a > 0 ? G[a - 1] : G[a] + H, B = b < n - 1 ? G[b + 1] : G[b] + H, sA = a > 0 ? S[a - 1] : S[a], sB = b < n - 1 ? S[b + 1] : S[b];
      const lin = i => A + (B - A) * (S[i] - sA) / ((sB - sA) || 1);
      let m = 0; for (let i = a; i <= b; i++) m += (lin(i) - G[i]); m /= (b - a + 1);
      const natural = c === 'u' ? m < -(DEPTH(ly) + 3) : m > ELEV_H(c, ly);             // Mountains: the straight line is already deeper/higher than the fixed height
      for (let i = a; i <= b; i++) {
        if (natural) T[i] = c === 'u' ? Math.min(lin(i), G[i] - 2) : Math.max(lin(i), G[i] + 3);
        else { T[i] = c === 'u' ? Math.min(Gl[i], G[i]) + H : Math.max(Gl[i] + H, G[i] + 3); urban[i] = true; } // Urban structures: use ground smoothed over about 1 km, so narrow valleys and rivers do not drag the deck down
      }
    }
    a = b + 1;
  }
  // Ramps of urban structures: the closer to an at-grade section, the closer the height is to the ground (never exceeding the grade limit)
  const up = new Array(n), dn = new Array(n);
  let lu = Infinity, ld = -Infinity;
  for (let i = 0; i < n; i++) { if (i) { lu += g * (S[i] - S[i - 1]); ld -= g * (S[i] - S[i - 1]); } if (C[i] === 'g') { lu = Math.min(lu, G[i]); ld = Math.max(ld, G[i]); } up[i] = lu; dn[i] = ld; }
  lu = Infinity; ld = -Infinity;
  for (let i = n - 1; i >= 0; i--) { if (i < n - 1) { lu += g * (S[i + 1] - S[i]); ld -= g * (S[i + 1] - S[i]); } if (C[i] === 'g') { lu = Math.min(lu, G[i]); ld = Math.max(ld, G[i]); } up[i] = Math.min(up[i], lu); dn[i] = Math.max(dn[i], ld); }
  const F = T.map((t, i) => !urban[i] ? t : Math.max(Math.min(t, up[i]), dn[i])); // Grade never exceeds the limit
  const Fs = F.map((_, i) => { let t = 0, c = 0; for (let k = Math.max(0, i - 2); k <= Math.min(n - 1, i + 2); k++) { t += F[k]; c++; } return t / c; });
  const h = Fs.map((f, i) => C[i] === 'g' && Math.abs(f - G[i]) < 0.3 ? 0 : Math.round((f - G[i]) * 10) / 10);
  return { co: P, h, st: C, orig, G: G.map(v => Math.round(v * 10) / 10) };
}

// Path compression: points within 0.5 m horizontal and 0.15 m vertical error can be dropped
// h2 (optional): a second set of heights (ground elevation); vertices with more than 1 m error there are kept too, so with terrain on a whole stretch does not cut straight through a hill
export function compress3(co, h, h2) {
  const n = co.length; if (n < 3) return { co, h, idx: co.map((_, i) => i) };
  const keep = new Uint8Array(n); keep[0] = keep[n - 1] = 1;
  const st = [[0, n - 1]];
  while (st.length) {
    const [a, b] = st.pop(); let worst = 0, wi = -1;
    const ax = co[a][0] * KX, ay = co[a][1] * KY, dx = co[b][0] * KX - ax, dy = co[b][1] * KY - ay, L2 = dx * dx + dy * dy, Lab = km(co[a], co[b]) || 1;
    let sAcc = 0;
    for (let i = a + 1; i < b; i++) {
      const px = co[i][0] * KX, py = co[i][1] * KY, t = L2 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L2)) : 0;
      const dxy = Math.hypot(px - ax - dx * t, py - ay - dy * t) * 1000 / 0.5, dh = Math.abs(h[i] - (h[a] + (h[b] - h[a]) * t)) / 0.15;
      const dg = h2 ? Math.abs(h2[i] - (h2[a] + (h2[b] - h2[a]) * t)) / 1 : 0;
      const e = Math.max(dxy, dh, dg); if (e > worst) { worst = e; wi = i; }
    }
    if (worst > 1) { keep[wi] = 1; st.push([a, wi], [wi, b]); }
  }
  const oc = [], oh = [], idx = []; for (let i = 0; i < n; i++) if (keep[i]) { oc.push(co[i]); oh.push(h[i]); idx.push(i); }
  return { co: oc, h: oh, idx };
}

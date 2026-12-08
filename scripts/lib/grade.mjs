// 軌道海拔求解：把全台 OSM 軌道當成一張網，一次算出每條軌道沿線的軌面海拔（公尺）。
// 想法：
//  1. 控制點＝每個 OSM 節點（分岔、交會處由共用節點自然相連）＋每 100 公尺一點＋與別條軌道立體交叉的位置。
//  2. 露天段（地面、路堤、高架）：目標高度＝地面＋結構高度（高架 8 公尺、雙層高架 15、路堤 4、地面 0）。
//     依各系統坡度上限，求「不低於目標的最平緩剖面」與「不高於目標的最平緩剖面」，取兩者中間，
//     再沿網路平滑（等於約 ±250 公尺的平均），最後抬到下限之上（高架至少離地 6 公尺、地面軌道不低於地表）。
//  3. 立體交叉：上方的軌道至少比下方高 7 公尺，只抬上方，抬升量往兩側依坡度遞減。
//  4. 隧道：洞口接在洞外軌道的高度上，洞內沿里程直線，但頭頂至少要有覆土（一般 8 公尺，都市多層地下 10／18／26 公尺），
//     坡度不超過上限；整段都在地下（沒有洞口）的就沿地面以下固定深度並平滑。
// 只是顯示用的估計，不是實測或設計標高。

const KX = 111.32 * Math.cos(23.7 * Math.PI / 180), KY = 110.57;
const mDist = (a, b) => Math.hypot((a[0] - b[0]) * KX, (a[1] - b[1]) * KY) * 1000;
// 坡度上限：台鐵 2.5%、高鐵 3%、捷運 5%（機場捷運爬林口台地的隧道段實測地形約 3.6～4.1%，軌島對機捷用 6%）
const GRADE = { r: 0.025, h: 0.03, m: 0.05 }, gradeOf = ty => GRADE[ty] ?? 0.04;
const STEP = 100, CLEAR = 6, GAP = 7, SMOOTH = 24, ROUNDS = 4, GB = 0.015;
// OSM 的 layer 只表示交叉時的上下順序，不代表高度：高架一律以離地 8 公尺為目標，上下疊的地方交給立體交叉處理
const LIFT = (st, layer) => st === 'e' ? 8 : st === 'k' ? 4 : 0;
const COVER = layer => layer <= -3 ? 20 : layer === -2 ? 14 : layer === -1 ? 10 : 8;

// 小型二元堆積（優先佇列）
class Heap {
  constructor(cmp) { this.a = []; this.cmp = cmp; }
  push(x) { const a = this.a; a.push(x); let i = a.length - 1; while (i) { const p = (i - 1) >> 1; if (this.cmp(a[i], a[p]) >= 0) break; [a[i], a[p]] = [a[p], a[i]]; i = p; } }
  pop() { const a = this.a, top = a[0], last = a.pop(); if (a.length) { a[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < a.length && this.cmp(a[l], a[m]) < 0) m = l; if (r < a.length && this.cmp(a[r], a[m]) < 0) m = r; if (m === i) break; [a[i], a[m]] = [a[m], a[i]]; i = m; } } return top; }
  get size() { return this.a.length; }
}
// 沿網路依坡度傳播包絡：up＝true 求 max(來源值－坡度×距離)，false 求 min(來源值＋坡度×距離)
function envelope(K, field, up, active = () => true) {
  const h = new Heap(up ? (a, b) => b[0] - a[0] : (a, b) => a[0] - b[0]);
  for (const k of K) if (active(k) && Number.isFinite(k[field])) h.push([k[field], k]);
  while (h.size) {
    const [v, k] = h.pop(); if (v !== k[field]) continue;
    for (const l of k.links) {
      const o = l.a === k ? l.b : l.a; if (!active(o)) continue;
      const w = up ? v - l.G * l.len : v + l.G * l.len;
      if (up ? w > o[field] + 1e-6 : w < o[field] - 1e-6) { o[field] = w; h.push([w, o]); }
    }
  }
}

// 兩線段交點（在兩段上的比例），沒有交點回傳 null
function cross(a, b, c, d) {
  const r = [(b[0] - a[0]) * KX, (b[1] - a[1]) * KY], s = [(d[0] - c[0]) * KX, (d[1] - c[1]) * KY], q = [(c[0] - a[0]) * KX, (c[1] - a[1]) * KY];
  const den = r[0] * s[1] - r[1] * s[0]; if (Math.abs(den) < 1e-12) return null;
  const t = (q[0] * s[1] - q[1] * s[0]) / den, u = (q[0] * r[1] - q[1] * r[0]) / den;
  return t > 1e-6 && t < 1 - 1e-6 && u > 1e-6 && u < 1 - 1e-6 ? [t, u] : null;
}

export function solveGrades(osm, dem, log = console.log) {
  // osm 的第 8 欄若有 [里程比例[], 軌面海拔[]]，就直接採用（軌島整理的高程），不再自己求解那一條
  const t0 = Date.now(), ground = p => (dem && dem.elev(p[0], p[1])) ?? 0;
  // 每條軌道：沿線累計距離
  const W = osm.map(([ty, st, co, svc, gauge, nodes, layer, prof], id) => {
    const d = [0]; for (let i = 1; i < co.length; i++) d.push(d[i - 1] + mDist(co[i - 1], co[i]));
    return { id, ty, st, co, gauge, prof: prof || null, nodes: nodes && nodes.length === co.length ? nodes : null, layer: layer || 0, d, len: d[d.length - 1], pins: [] };
  });
  const at = (w, s) => { let i = 1; while (i < w.d.length - 1 && w.d[i] < s) i++; const t = (s - w.d[i - 1]) / ((w.d[i] - w.d[i - 1]) || 1); return [w.co[i - 1][0] + (w.co[i][0] - w.co[i - 1][0]) * t, w.co[i - 1][1] + (w.co[i][1] - w.co[i - 1][1]) * t]; };
  // OSM 標成隧道、但沿線地面明顯低於兩端洞口連線（深谷）的，其實是橋：改當高架
  let fixU = 0;
  if (dem) for (const w of W) if (w.st === 'u' && !w.prof && w.len > 60) {
    const g0 = ground(w.co[0]), g1 = ground(w.co[w.co.length - 1]); let low = 0, n = 0;
    for (let s = 20; s < w.len - 20; s += 20) { const line = g0 + (g1 - g0) * s / w.len; n++; if (ground(at(w, s)) < line - 20) low++; }
    if (n && low / n > 0.5) { w.st = 'e'; fixU++; }
  }

  // 立體交叉：兩條軌道的線段相交、但沒有共用節點，而且看得出誰在上面（層數或結構不同）
  const rank = w => w.st === 'u' ? Math.min(-1, w.layer || -1) : w.st === 'e' ? Math.max(1, w.layer || 1) : w.layer;
  const grid = new Map(), C = 0.005;
  W.forEach(w => { for (let i = 1; i < w.co.length; i++) { const a = w.co[i - 1], b = w.co[i]; for (let x = Math.floor(Math.min(a[0], b[0]) / C); x <= Math.floor(Math.max(a[0], b[0]) / C); x++) for (let y = Math.floor(Math.min(a[1], b[1]) / C); y <= Math.floor(Math.max(a[1], b[1]) / C); y++) { const k = x + ',' + y; if (!grid.has(k)) grid.set(k, []); grid.get(k).push([w, i]); } } });
  const crossings = [], seenX = new Set();
  for (const list of grid.values()) for (let p = 0; p < list.length; p++) for (let q = p + 1; q < list.length; q++) {
    const [w1, i1] = list[p], [w2, i2] = list[q]; if (w1 === w2) continue;
    const r1 = rank(w1), r2 = rank(w2); if (r1 === r2) continue;
    const key = w1.id + ':' + i1 + '|' + w2.id + ':' + i2; if (seenX.has(key)) continue; seenX.add(key);
    const x = cross(w1.co[i1 - 1], w1.co[i1], w2.co[i2 - 1], w2.co[i2]); if (!x) continue;
    const s1 = w1.d[i1 - 1] + (w1.d[i1] - w1.d[i1 - 1]) * x[0], s2 = w2.d[i2 - 1] + (w2.d[i2] - w2.d[i2 - 1]) * x[1];
    const up = r1 > r2 ? [w1, s1] : [w2, s2], dn = r1 > r2 ? [w2, s2] : [w1, s1];
    up[0].pins.push(up[1]); dn[0].pins.push(dn[1]); crossings.push({ up, dn });
  }

  // 控制點與連線
  const knots = new Map(), links = [];
  const knot = (id, p) => { let k = knots.get(id); if (!k) knots.set(id, k = { id, p, links: [], n: 0, g: 0, t: 0, b: -Infinity, bb: -Infinity, tun: 0, out: 0, cover: 8 }); return k; };
  for (const w of W) {
    const G = w.gauge && w.gauge < 1000 ? 0.065 : gradeOf(w.ty), // 762 公釐窄軌（阿里山林業鐵路）最大坡度約 6.25%
          ss = new Set([0, w.len, ...w.d, ...w.pins]);
    for (let s = STEP; s < w.len; s += STEP) ss.add(s);
    const S = [...ss].sort((a, b) => a - b), node = new Map(w.d.map((s, i) => [s, i]));
    // 高架與路堤的目標高度用「沿線前後 250 公尺的平均地面」：橋面不會跟著底下地面的小起伏上下
    const GS = [], gs0 = []; for (let s = 0; s <= w.len + 20; s += 20) gs0.push(ground(at(w, Math.min(s, w.len))));
    const gAvg = s => { if (w.st === 'g' || w.st === 'u') return null; const i0 = Math.max(0, Math.floor((s - 250) / 20)), i1 = Math.min(gs0.length - 1, Math.ceil((s + 250) / 20)); let t = 0; for (let i = i0; i <= i1; i++) t += gs0[i]; return t / (i1 - i0 + 1); };
    w.knots = S.map(s => {
      const i = node.get(s), p = i != null ? w.co[i] : at(w, s);
      const id = i != null ? (w.nodes ? 'n' + w.nodes[i] : 'c' + Math.round(p[0] * 1e6) + ',' + Math.round(p[1] * 1e6)) : 'w' + w.id + ':' + s.toFixed(2);
      const k = knot(id, p), g = ground(p);
      k.n++; k.g += g;
      if (w.st === 'u') { k.tun++; k.cover = Math.max(k.cover, COVER(w.layer)); }
      else { const ga = gAvg(s); k.out++; k.t += (ga ?? g) + LIFT(w.st, w.layer); k.b = Math.max(k.b, g); if (w.st === 'e') k.bb = Math.max(k.bb, g + CLEAR); }
      return { s, k };
    });
    for (let i = 1; i < w.knots.length; i++) {
      const a = w.knots[i - 1], b = w.knots[i]; if (a.k === b.k) continue;
      const l = { a: a.k, b: b.k, len: Math.max(b.s - a.s, 0.5), G, tun: w.st === 'u', w }; links.push(l); a.k.links.push(l); b.k.links.push(l);
    }
  }
  const K = [...knots.values()];
  for (const k of K) { k.g /= k.n; if (k.out) k.t /= k.out; }

  // ── 露天段 ──
  const isOut = k => k.out > 0;
  const outLinks = k => k.links.filter(l => !l.tun);
  for (const k of K) if (isOut(k)) { k.U = k.t; k.L = k.t; k.B = k.b; k.BB = k.bb; }
  const outAct = k => isOut(k);
  // 包絡只沿露天連線傳播
  const sub = K.filter(isOut).map(k => ({ k, links: outLinks(k) }));
  const view = new Map(sub.map(x => [x.k, x]));
  const wrap = field => sub.map(x => Object.assign(x, { [field]: x.k[field] }));
  // 高架的下限（離地 6 公尺）用很緩的坡度（0.8%）往外傳：橋面不會因為底下地面的小起伏跟著上下波動
  for (const [f, up] of [['BB', true]]) {
    const V = wrap(f); for (const x of V) x.links = outLinks(x.k).map(l => ({ a: view.get(l.a), b: view.get(l.b), len: l.len, G: f === 'BB' ? Math.min(l.G, GB) : l.G }));
    envelope(V, f, up); for (const x of V) x.k[f] = x[f];
  }
  // 起始高度＝目標（地面＋結構高度），之後沿網路平滑；下限只看當地（地面軌道不低於地面、高架至少離地 6 公尺）
  // 坡度不再用「包絡線」從遠處傳過來：爬上台地的路線（例如機場捷運上林口）會把好幾公里外平地上的軌道一起抬到上百公尺
  // 高架下限用緩坡傳播只為了抹平地面的小起伏，最多比「當地地面＋6 公尺」再高 6 公尺
  for (const k of K) if (isOut(k)) { k.h = k.t; k.F = Math.max(k.b, k.bb > -Infinity ? Math.min(k.BB, k.bb + 2) : -Infinity); }
  // 平滑與下限交替幾輪：每輪沿網路平滑（以距離為權重），再抬回下限之上
  const OK = K.filter(isOut);
  for (const k of OK) { k.nb = []; for (const l of k.links) if (!l.tun) k.nb.push([l.a === k ? l.b : l.a, 1 / l.len]); }
  for (let r = 0; r < ROUNDS; r++) {
    for (let p = 0; p < SMOOTH; p++) {
      for (const k of OK) { let num = 0, den = 0; for (const [o, w] of k.nb) { num += o.h * w; den += w; } if (den) k.nx = k.h + 0.5 * (num / den - k.h); }
      for (const k of OK) if (k.nx !== undefined) { k.h = k.nx; k.nx = undefined; }
    }
    for (const k of OK) k.h = Math.max(k.h, k.F);
  }
  // 坡度限制：只在「相鄰兩點高差超過坡度上限」的地方，把兩端往中間各拉一半（逐段投影），
  // 只影響陡的那一段附近，不會像包絡線那樣從幾公里外的高地一路抬過來；每輪後再抬回下限
  const OL = links.filter(l => !l.tun);
  for (let it = 0; it < 300; it++) {
    let worst = 0;
    for (const l of OL) {
      const d = l.b.h - l.a.h, over = Math.abs(d) - l.G * l.len; if (over <= 0) continue;
      worst = Math.max(worst, over); const m = over / 2 * Math.sign(d); l.a.h += m; l.b.h -= m;
    }
    for (const k of OK) k.h = Math.max(k.h, k.F);
    if (worst < 0.01) break;
  }
  for (let p = 0; p < 4; p++) { for (const k of OK) { let num = 0, den = 0; for (const [o, w] of k.nb) { num += o.h * w; den += w; } if (den) k.nx = k.h + 0.3 * (num / den - k.h); } for (const k of OK) if (k.nx !== undefined) { k.h = Math.max(k.nx, k.F); k.nx = undefined; } }
  // 立體交叉：只抬上方（帳篷狀，沿坡度往外遞減）
  const kAt = (w, s) => { const x = w.knots.find(q => Math.abs(q.s - s) < 1e-6); return x && x.k; };
  const raise = (k0, target) => {
    const q = [[k0, 0]], seen = new Map([[k0, 0]]);
    while (q.length) { const [k, d] = q.shift(); if (target - d > k.h + 1e-6) k.h = target - d;
      for (const l of k.links) { if (l.tun) continue; const o = l.a === k ? l.b : l.a, dd = d + l.G * l.len; if (target - dd <= o.h + 1e-6 || (seen.get(o) ?? Infinity) <= dd) continue; seen.set(o, dd); q.push([o, dd]); } }
  };
  let tents = 0;
  for (let pass = 0; pass < 6; pass++) {
    let any = false;
    for (const c of crossings) { const ku = kAt(...c.up), kd = kAt(...c.dn); if (!ku || !kd || !isOut(ku)) continue;
      const low = isOut(kd) ? kd.h : kd.g - 8; if (low + GAP > ku.h + 0.01) { raise(ku, low + GAP); tents++; any = true; } }
    if (!any) break;
  }

  // ── 隧道 ──
  const isTun = k => k.tun > 0 && !isOut(k);
  // 洞口＝同時接著隧道與露天軌道的控制點，高度已經在上面算好，固定不動
  for (const k of K) { k.fix = isOut(k); if (isTun(k)) { k.hi = k.g - k.cover; k.h = k.hi; } }
  // 從洞口沿坡度上限往洞內傳播：R＝最多能降到多低、F＝最多能升到多高
  for (const k of K) { k.R = k.fix ? k.h : -Infinity; k.F = k.fix ? k.h : Infinity; }
  const tunV = K.filter(k => k.tun > 0).map(k => ({ k, R: k.R, F: k.F }));
  const tv = new Map(tunV.map(x => [x.k, x]));
  for (const x of tunV) x.links = x.k.links.filter(l => l.tun).map(l => ({ a: tv.get(l.a), b: tv.get(l.b), len: l.len, G: l.G }));
  envelope(tunV, 'R', true); envelope(tunV, 'F', false);
  for (const x of tunV) { x.k.R = x.R; x.k.F = x.F; }
  // 有洞口的隧道：洞口之間調和內插（沿里程直線）；沒有洞口的（整段地下）維持地面以下固定深度
  const T = K.filter(k => isTun(k) && Number.isFinite(k.R));
  const nb = k => k.links.filter(l => l.tun).map(l => [l.a === k ? l.b : l.a, 1 / l.len]);
  for (const k of T) k.nb = nb(k);
  for (let it = 0; it < 4000; it++) {
    let mv = 0;
    for (const k of T) { let num = 0, den = 0; for (const [o, w] of k.nb) { num += o.h * w; den += w; } if (!den) continue;
      const h = k.h + 1.8 * (num / den - k.h); mv = Math.max(mv, Math.abs(h - k.h)); k.h = h; }
    if (mv < 0.002) break;
  }
  // 覆土上限，但坡度上限優先（洞口太近、高差太大時照坡度走）
  for (const k of K) if (isTun(k)) {
    let h = Math.min(k.h, k.hi);
    if (k.R > k.F) h = (k.R + k.F) / 2; else h = Math.max(k.R, Math.min(k.F, h));
    k.h = h;
  }
  const TT = K.filter(isTun); for (const k of TT) if (!k.nb) k.nb = nb(k);
  for (let p = 0; p < 8; p++) for (const k of TT) { let num = 0, den = 0; for (const [o, w] of k.nb) { num += o.h * w; den += w; } if (den) k.h = Math.max(k.R, Math.min(k.F, Math.min(k.h + 0.3 * (num / den - k.h), Math.max(k.hi, k.R)))); }

  // 每條軌道的控制點高度 → 單調三次內插
  for (const w of W) {
    const S = w.knots.map(x => x.s), Hh = w.knots.map(x => x.k.h ?? x.k.g), n = S.length, m = new Array(n).fill(0);
    const sl = []; for (let i = 1; i < n; i++) sl.push((Hh[i] - Hh[i - 1]) / ((S[i] - S[i - 1]) || 1));
    for (let i = 1; i < n - 1; i++) m[i] = sl[i - 1] * sl[i] <= 0 ? 0 : 2 * sl[i - 1] * sl[i] / (sl[i - 1] + sl[i]);
    if (n > 1) { m[0] = sl[0]; m[n - 1] = sl[n - 2]; }
    w.H = s => { if (n === 1) return Hh[0]; let i = 1; while (i < n - 1 && S[i] < s) i++; const L = S[i] - S[i - 1] || 1, t = Math.max(0, Math.min(1, (s - S[i - 1]) / L)), t2 = t * t, t3 = t2 * t;
      return (2 * t3 - 3 * t2 + 1) * Hh[i - 1] + (t3 - 2 * t2 + t) * L * m[i - 1] + (-2 * t3 + 3 * t2) * Hh[i] + (t3 - t2) * L * m[i]; };
  }
  // 有現成高程的軌道：照里程比例線性內插
  let nFix = 0;
  for (const w of W) if (w.prof) { const [F, P] = w.prof, n = F.length; nFix++;
    w.H = s => { const f = s / (w.len || 1); if (f <= F[0]) return P[0]; let i = 1; while (i < n - 1 && F[i] < f) i++; const t = Math.max(0, Math.min(1, (f - F[i - 1]) / ((F[i] - F[i - 1]) || 1))); return P[i - 1] + (P[i] - P[i - 1]) * t; }; }
  // 每 20 公尺一點：座標、軌面海拔、地面海拔
  for (const w of W) {
    const co = [], h = [], g = [];
    for (let i = 0; i < w.co.length; i++) {
      if (i) { const a = w.d[i - 1], b = w.d[i], n = Math.max(1, Math.ceil((b - a) / 20)); for (let j = 1; j < n; j++) { const s = a + (b - a) * j / n, p = at(w, s); co.push(p); h.push(w.H(s)); g.push(ground(p)); } }
      co.push(w.co[i]); h.push(w.H(w.d[i])); g.push(ground(w.co[i]));
    }
    w.out = { co, h, g };
  }
  log(`軌道海拔：${K.length} 個控制點、${links.length} 段連線、${crossings.length} 處立體交叉（抬升 ${tents} 次；隧道改橋 ${fixU} 條；採用現成高程 ${nFix} 條），${((Date.now() - t0) / 1000).toFixed(1)} 秒`);

  // 查詢：某點、某方向、某類型軌道的軌面海拔（給列車路徑用，同一份高度）
  const sg = new Map(), CS = 0.0005;
  for (const w of W) { const o = w.out; for (let i = 1; i < o.co.length; i++) { const a = o.co[i - 1], b = o.co[i]; for (let x = Math.floor(Math.min(a[0], b[0]) / CS); x <= Math.floor(Math.max(a[0], b[0]) / CS); x++) for (let y = Math.floor(Math.min(a[1], b[1]) / CS); y <= Math.floor(Math.max(a[1], b[1]) / CS); y++) { const k = x + ',' + y; if (!sg.has(k)) sg.set(k, []); sg.get(k).push([w, i]); } } }
  function heightAt(p, dir, ty, tol = 1.5) {
    const cx = Math.floor(p[0] / CS), cy = Math.floor(p[1] / CS); let best = null, bd = tol;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const [w, k] of sg.get((cx + i) + ',' + (cy + j)) || []) {
      if (ty && w.ty !== ty) continue;
      const o = w.out, a = o.co[k - 1], b = o.co[k], dx = (b[0] - a[0]) * KX, dy = (b[1] - a[1]) * KY, L2 = dx * dx + dy * dy; if (!L2) continue;
      if (dir) { const L = Math.sqrt(L2); if (Math.abs((dx * dir[0] + dy * dir[1]) / L) < 0.8) continue; }
      const t = Math.max(0, Math.min(1, (((p[0] - a[0]) * KX) * dx + ((p[1] - a[1]) * KY) * dy) / L2));
      const d = Math.hypot((a[0] - p[0]) * KX + dx * t, (a[1] - p[1]) * KY + dy * t) * 1000;
      if (d < bd) { bd = d; best = { h: o.h[k - 1] + (o.h[k] - o.h[k - 1]) * t, g: o.g[k - 1] + (o.g[k] - o.g[k - 1]) * t, st: w.st }; }
    }
    return best;
  }
  // 同一點附近所有符合條件的軌道（每條軌道取最近的一點）：上下疊在一起的車站股道（例如古亭、中正紀念堂兩線上下層）會有好幾個
  function heightsAt(p, dir, ty, tol = 1.5) {
    const cx = Math.floor(p[0] / CS), cy = Math.floor(p[1] / CS), per = new Map();
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const [w, k] of sg.get((cx + i) + ',' + (cy + j)) || []) {
      if (ty && w.ty !== ty) continue;
      const o = w.out, a = o.co[k - 1], b = o.co[k], dx = (b[0] - a[0]) * KX, dy = (b[1] - a[1]) * KY, L2 = dx * dx + dy * dy; if (!L2) continue;
      if (dir) { const L = Math.sqrt(L2); if (Math.abs((dx * dir[0] + dy * dir[1]) / L) < 0.8) continue; }
      const t = Math.max(0, Math.min(1, (((p[0] - a[0]) * KX) * dx + ((p[1] - a[1]) * KY) * dy) / L2));
      const d = Math.hypot((a[0] - p[0]) * KX + dx * t, (a[1] - p[1]) * KY + dy * t) * 1000;
      if (d < tol && (!per.has(w) || d < per.get(w).d)) per.set(w, { d, h: o.h[k - 1] + (o.h[k] - o.h[k - 1]) * t, g: o.g[k - 1] + (o.g[k] - o.g[k - 1]) * t, st: w.st });
    }
    return [...per.values()];
  }
  return { ways: W, heightAt, heightsAt, ground };
}

// 實際軌道網：把 OpenStreetMap 的每一條軌道在共用節點（道岔、端點）接起來，
// 讓列車可以在真的軌道上找路徑；並依地形、結構、坡度上限算出每一點的軌道高度

const KX = 111.32 * Math.cos(23.7 * Math.PI / 180), KY = 110.57; // 經緯度→公里
const km = (a, b) => Math.hypot((b[0] - a[0]) * KX, (b[1] - a[1]) * KY);
const unit = (a, b) => { const x = (b[0] - a[0]) * KX, y = (b[1] - a[1]) * KY, l = Math.hypot(x, y) || 1; return [x / l, y / l]; };
const ekey = (a, b) => a < b ? a + '-' + b : b + '-' + a;
const TURN = Math.cos(35 * Math.PI / 180); // 經過道岔時最多轉 35 度，不能急轉或折返

function heapPush(h, x) { h.push(x); let i = h.length - 1; while (i) { const p = (i - 1) >> 1; if (h[p][0] <= h[i][0]) break; [h[p], h[i]] = [h[i], h[p]]; i = p; } }
function heapPop(h) {
  const top = h[0], last = h.pop();
  if (h.length) { h[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < h.length && h[l][0] < h[m][0]) m = l; if (r < h.length && h[r][0] < h[m][0]) m = r; if (m === i) break; [h[m], h[i]] = [h[i], h[m]]; i = m; } }
  return top;
}

export class TrackNet {
  // ways：[類型, 結構, 座標, 股道, 軌距, 節點編號, 層數]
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
    this.links = []; this.ends = new Map(); this.grid = new Map(); this.pos = pos; this.nodeAt = new Map(); // 節點 → [連結, 沿連結距離]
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
      // 空間索引：每段切成 50 公尺以內的小段，依中點放進 100 公尺格子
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
    for (const n of adj.keys()) for (const m of adj.get(n)) if (!seen.has(ekey(n, m))) add(walk(n, m)); // 沒有道岔的環狀軌道
    // OSM 有時兩條軌道在端點碰在一起卻沒有共用節點：端點相距 4 公尺內的，視為接在一起
    const eg = new Map(), ek = p => Math.floor(p[0] * KX / 0.01) + ',' + Math.floor(p[1] * KY / 0.01);
    for (const n of this.ends.keys()) { const k = ek(pos.get(n)); if (!eg.has(k)) eg.set(k, []); eg.get(k).push(n); }
    this.bridged = 0;
    for (const [n, list] of this.ends) {
      if (list.length !== 1) continue; // 只處理斷頭的端點
      const p = pos.get(n), [cx, cy] = ek(p).split(',').map(Number);
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const m of eg.get((cx + i) + ',' + (cy + j)) || []) {
        if (m === n || km(p, pos.get(m)) > 0.004) continue;
        const ml = this.ends.get(m), mine = list[0];
        for (const e of ml) if (!list.some(x => x[0] === e[0] && x[1] === e[1]) && e[0] !== mine[0]) { list.push(e); this.bridged++; }
        if (!ml.some(x => x[0] === mine[0] && x[1] === mine[1])) ml.push(mine); // 兩個方向都接上
      }
    }
  }
  // 沿連結的行進方向（dir +1 由起點往終點）在端點的切線
  // 端點切線取約 30 公尺的範圍，避免 OSM 線條在端點的小抖動讓轉角判斷出錯
  far(L, fromEnd) { const lk = this.links[L], c = lk.co, n = c.length; if (!fromEnd) { let i = 1; while (i < n - 1 && lk.cum[i] < 0.03) i++; return c[i]; } let i = n - 2; while (i > 0 && lk.len - lk.cum[i] < 0.03) i--; return c[i]; }
  tanEnd(L, dir) { const c = this.links[L].co, n = c.length; return dir > 0 ? unit(this.far(L, 1), c[n - 1]) : unit(this.far(L, 0), c[0]); }
  tanStart(L, dir) { const c = this.links[L].co, n = c.length; return dir > 0 ? unit(c[0], this.far(L, 0)) : unit(c[n - 1], this.far(L, 1)); }
  // 在車站附近找列車該走的軌道：同類型、和行進方向平行；在同一群平行軌道（中心 8 公尺內）裡，
  // 選最靠行車側的那條（台鐵、高鐵靠左，捷運靠右）。不受路線中心線偏一兩公尺影響。回傳排序後的候選
  candidates(p, h, ty, side, alt, relax = false) {
    const x = p[0] * KX, y = p[1] * KY, cx = Math.floor(x / 0.1), cy = Math.floor(y / 0.1), per = new Map(), R = relax ? 3 : 2, MAXD = relax ? 0.28 : 0.15, MINDOT = relax ? 0.5 : 0.85;
    // 搜尋範圍 150 公尺（放寬時 280 公尺）：TDX 車站座標常在站房，離軌道可能上百公尺
    for (let i = -R; i <= R; i++) for (let j = -R; j <= R; j++) for (const [L, , a, b, s0] of this.grid.get((cx + i) + ',' + (cy + j)) || []) {
      const lk = this.links[L]; if (lk.ty !== ty && lk.ty !== alt) continue;
      const t = unit(a, b), dot = t[0] * h[0] + t[1] * h[1]; if (Math.abs(dot) < MINDOT) continue;
      const ax = a[0] * KX, ay = a[1] * KY, dx = b[0] * KX - ax, dy = b[1] * KY - ay, L2 = dx * dx + dy * dy;
      const u = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2)), px = ax + dx * u, py = ay + dy * u;
      const d = Math.hypot(px - x, py - y); if (d > MAXD) continue;
      const o = ((px - x) * -h[1] + (py - y) * h[0]) * 1000; // 公尺，左正
      const c = { L, s: s0 + Math.sqrt(L2) * u, dir: dot > 0 ? 1 : -1, o, d, alt: lk.ty !== ty };
      if (!per.has(L) || d < per.get(L).d) per.set(L, c);
    }
    const list = [...per.values()]; if (!list.length) return [];
    const mid = list.reduce((m, c) => Math.abs(c.o) < Math.abs(m.o) ? c : m).o; // 最靠近中心的那條當作這群軌道的位置
    for (const c of list) c.score = (Math.abs(c.o - mid) > 25 ? 200 : 0) // 車站的股道常被月台隔開 10～20 公尺，25 公尺內都算同一群（另一條正線也在裡面）
      + 0 - c.o * side + (this.links[c.L].svc ? 40 : 0) + (c.alt ? 300 : 0) + c.d * 300;
    return list.sort((a, b) => a.score - b.score);
  }
  project(p, h, ty, side) { return this.candidates(p, h, ty, side)[0] || null; }
  // 兩站之間在實際軌道上的路徑；找不到回傳 null
  // 起點、終點各取前三名候選軌道，依序嘗試，回傳第一個走得通的
  // 另一種類型也接受（高鐵軌道在 OSM 可能沒標 highspeed、部分捷運標成一般鐵路），但分數較差
  // ---------------- 停車點（參考軌島：候選停車位置用 OSM railway=stop 節點，一條股道一個，一站最多 8 個）
  // stops：[站名, 經度, 緯度, 節點編號]（節點編號為 null 時用座標投影到最近的股道）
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
  // 點 p 最近的股道位置（maxKm 內）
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
  // 連結 L 在 s 處的切線（沿 +1 方向）
  tanAt(L, s) { const lk = this.links[L]; let i = 1; while (i < lk.co.length - 1 && lk.cum[i] < s) i++; return unit(lk.co[i - 1], lk.co[i]); }
  // 車站的候選停車點：同名停車點 500 公尺內、沒寫站名的停車點 300 公尺內；同一條股道只留最近的一個，最多 8 個
  // 沒有停車點的車站：250 公尺內同類型的股道（不含調車場、渡線）各取最近的一點
  stopCandidates(name, p, ty, alt) {
    const nm = this.norm ? this.norm(name) : name, okTy = L => this.links[L].ty === ty || (alt && this.links[L].ty === alt), per = new Map();
    for (const st of this.stops || []) {
      if (!okTy(st.L)) continue;
      const d = km(st.p, p), named = !!st.name, match = st.name === nm;
      if (named && !match) continue; if (d > (match ? 0.5 : 0.3)) continue;
      if (!per.has(st.L)) per.set(st.L, []); per.get(st.L).push({ st, d });
    }
    // 同一條股道上有好幾個停車點（OSM 常標在月台兩端）：取中間（參考軌島：整列車停在月台股道正中間）
    let list = [...per.entries()].map(([L, l]) => { const s = l.reduce((t, x) => t + x.st.s, 0) / l.length, k = l.slice().sort((a, b) => a.d - b.d)[0];
      return { L, s, p: this.pointOn(L, s), key: l.length > 1 ? 'M' + L + ':' + s.toFixed(4) : k.st.key, d: k.d, alt: this.links[L].ty !== ty }; });
    // 捷運、輕軌：OSM 常只在一股標停車點（台中捷運北屯總站、舊社），另一股就永遠不會被選到，兩個方向擠在同一股對撞。
    // 有停車點時，車站 25 公尺內其他沒有停車點的同類型股道也各取最近一點當候選
    if (list.length && ty === 'm') {
      // 同名但其實是別條線的停車點（淡海輕軌紅樹林配到北捷紅樹林的月台，132 公尺外）：搜尋範圍放大到比最近的同名停車點近 30 公尺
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
  // 兩站之間所有候選路徑：A 站每個停車點 → B 站每個停車點的最短路徑，再封掉中段算一條替代路徑（不超過最短的 115%）
  // 偏好分數（越小越好，參考軌島）：起訖停車點在行車側的反側時，偏離量（公尺）×10；經過渡線每段 +2
  // 每條路徑記 sk、gk＝起訖停車點＋方向：上一段的 gk 等於下一段的 sk，才算同一個停車點、不倒車地接續
  stationOptions(CA, hA, CB, hB, ty, side, maxKm, avoid = null, term = [false, false]) {
    if (!CA.length || !CB.length) return { fail: !CA.length ? 'no-start' : 'no-goal', nA: CA.length, nB: CB.length };
    this.rty = ty; this.avoid = null; this.turn = TURN; this.block = null; // avoid 只用來排序（加在 route1 成本上會讓繞到對向正線的路徑超過距離上限而被丟掉）
    const dirAt = (c, h) => { const t = this.tanAt(c.L, c.s); return t[0] * h[0] + t[1] * h[1] >= 0 ? 1 : -1; };
    const mid = l => [l.reduce((t, c) => t + c.p[0], 0) / l.length, l.reduce((t, c) => t + c.p[1], 0) / l.length], mA = mid(CA), mB = mid(CB);
    const sideOf = (c, m, h) => ((c.p[1] - m[1]) * KY * h[0] - (c.p[0] - m[0]) * KX * h[1]) * 1000; // 公尺，在行進方向左側為正
    const out = [], seen = new Set();
    const lenOf = r => { let t = 0; for (let i = 1; i < r.co.length; i++) t += km(r.co[i - 1], r.co[i]); return t; };
    // 起訖方向先依路線大方向判斷；整段都找不到路時（例如關渡→竹圍軌道繞一個大彎，直線方向和軌道方向對不上），
    // 每一組起訖停車點改成四種方向都試，取最短的一條
    const HALF = { r: 0.08, h: 0.15, m: 0.06 }[ty] || 0.08, head = (c, dir) => Math.max(0, Math.min(this.links[c.L].len, c.s + dir * HALF));
    const tryPair = (a, b, da, db) => {
      // 停車點是整列車的中心，路徑的端點是車頭：沿行進方向往前推半列（典型車長；超出股道就停在股道端）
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
        // 終點站例外：列車在終點折返，可以換到另一股月台（term：起、訖站是不是路線端點）
        // 捷運、輕軌雙線：起訖任一端停在逆向那一股（偏到行車側反側 1.5 公尺以上）重罰，比撞一格還貴：
        // 寧可在前一站待避，也不要整趟逆向開、把對向列車堵住（單線只有一個候選，偏移是 0，不受影響）
        // 台鐵也一樣（靠左行駛），但罰得輕一點：單線區間的車站，交會時對向列車本來就要進另一股
        const WRONG = ty === 'm' ? 30000 : ty === 'r' ? 15000 : 0;
        r.pref = (Math.max(0, -as) + Math.max(0, -bs)) * 10 + (as < -1.5 && !term[0] ? WRONG : 0) + (bs < -1.5 && !term[1] ? WRONG : 0) + r.seq.filter(([L]) => this.links[L].cross).length * 2 + (a.alt || b.alt ? 300 : 0) + r.seq.filter(([L]) => this.links[L].yard).length * 50;
        delete r.sa; delete r.gb; out.push(r);
      }
    };
    // 每一組起訖停車點各自判斷：照大方向走不通，才四種方向都試（不能只在整段都失敗時才試：分岔處彎得很大時，
    // 其中一股照大方向走得通、另一股走不通，走不通的那股會被漏掉，例如淡海輕軌濱海沙崙往淡海新市鎮）
    for (const a of CA) for (const b of CB) {
      const da0 = dirAt(a, hA), db0 = dirAt(b, hB), t0 = tryPair(a, b, da0, db0); if (t0) { add(a, b, t0); continue; }
      let best = null; for (const da of [1, -1]) for (const db of [1, -1]) { if (da === da0 && db === db0) continue; const t = tryPair(a, b, da, db); if (t && (!best || lenOf(t[0]) < lenOf(best[0]))) best = t; }
      if (best) { add(a, b, best); this.anyDir = (this.anyDir || 0) + 1; }
    }
    if (!out.length) return { fail: 'no-path', nA: CA.length, nB: CB.length, reach: this.lastReach };
    const m = Math.min(...out.map(r => r._len));
    const shared = r => avoid ? r.seq.reduce((t, [L]) => t + (avoid.has(L) ? this.links[L].len : 0), 0) * 100 : 0;
    const sorted = out.filter(r => r._len <= m * 1.5 + 0.3).sort((x, y) => (x.pref + shared(x)) - (y.pref + shared(y)));
    // 每一組起訖停車點都至少留一條（前後段才接得上），其餘的替代路徑排在後面
    const firsts = [], rest = [], pairs = new Set();
    for (const r of sorted) { const k = r.sk + '>' + r.gk; if (pairs.has(k)) rest.push(r); else { pairs.add(k); firsts.push(r); } }
    return [...firsts, ...rest];
  }
  route(A, hA, B, hB, ty, side, maxKm) {
    const alt = ty === 'h' ? 'r' : ty === 'm' ? 'r' : null; this.rty = ty;
    // 先用嚴格條件（車站附近 150 公尺、方向相近、道岔最多轉 35 度）；找不到再放寬（280 公尺、轉 55 度）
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
  // 一段路（車站 A → B，同一個行車方向）的所有可行股道路徑：A 站、B 站各取前幾條候選股道，兩兩找路
  // 每條路徑記下起訖股道（sk、gk＝連結編號:方向），派車時前後兩段要接在同一條股道上
  // avoid：另一個方向已經用掉的軌道（雙線區間各走各的，成本 ×3，單線區間仍走得通）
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
        // 太繞的路徑（比最短的長 15% 以上）不要
        const lenOf = r => { if (r._len == null) { let t = 0; for (let i = 1; i < r.co.length; i++) t += km(r.co[i - 1], r.co[i]); r._len = t; } return r._len; }, /* 實際走的長度（長連結只走一小段，不能算整條） */ m = Math.min(...out.map(lenOf));
        // 排序：候選股道分數＋和對向共用的長度（每公里 100 分）；雙線區間優先選跟對向分開的那條
        const shared = r => avoid ? r.seq.reduce((t, [L]) => t + (avoid.has(L) ? this.links[L].len : 0), 0) * 100 : 0;
        return out.filter(r => lenOf(r) <= m * 1.15 + 0.1).sort((x, y) => (x.pref + shared(x)) - (y.pref + shared(y)));
      }
      last = { fail: 'no-path', nA: SA.length, nB: SB.length, reach: this.lastReach };
    }
    return last;
  }
  route1(s, g, maxKm) {
    const len = L => this.links[L].len, cost = L => len(L) * (this.links[L].svc ? 1.3 : 1) * (this.rty && this.links[L].ty !== this.rty ? 4 : 1) * (this.avoid && this.avoid.has(L) ? 3 : 1); // 盡量走自己類型的軌道（高鐵走高鐵軌道）；反方向已經用掉的股道盡量不重複走（雙線各走各的）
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
      // 道岔：直進那一股不加成本，轉進側股加 60 公尺，避免為了一點點距離在站內連續跨越好幾股（之字形）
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
    // 組出折線與每個頂點的結構、層數
    const co = [], st = [], layer = [];
    seq.forEach(([L, d], i) => {
      const lk = this.links[L], a = i === 0 ? s.s : (d > 0 ? 0 : lk.len), b = i === seq.length - 1 ? g.s : (d > 0 ? lk.len : 0);
      const pts = this.sub(L, a, b);
      for (let j = co.length ? 1 : 0; j < pts.length; j++) { co.push(pts[j].p); st.push(pts[j].e.st); layer.push(pts[j].e.layer); }
    });
    return co.length > 1 ? { co, st, layer, links: seq.map(x => x[0]), seq } : null;
  }
  // 連結上從 a 到 b（公里）的一段，a>b 表示反方向
  sub(L, a, b) {
    const lk = this.links[L], out = [], at = s => { let i = 1; while (i < lk.cum.length - 1 && lk.cum[i] < s) i++; const f = (s - lk.cum[i - 1]) / ((lk.cum[i] - lk.cum[i - 1]) || 1), p = lk.co[i - 1], q = lk.co[i]; return { p: [p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f], e: lk.E[i - 1] }; };
    out.push(at(a));
    if (a < b) { for (let i = 0; i < lk.co.length; i++) if (lk.cum[i] > a && lk.cum[i] < b) out.push({ p: lk.co[i], e: lk.E[Math.min(i, lk.E.length - 1)] }); }
    else { for (let i = lk.co.length - 1; i >= 0; i--) if (lk.cum[i] < a && lk.cum[i] > b) out.push({ p: lk.co[i], e: lk.E[Math.max(0, i - 1)] }); }
    out.push(at(b));
    return out;
  }
}

// ---------------------------------------------------------------- 高度

const GRADE = { r: 0.025, h: 0.035, m: 0.04 }; // 坡度上限（台鐵、高鐵、捷運）
const ELEV_H = (st, layer) => st === 'k' ? 5 : layer >= 2 ? 15 : 8;                               // 都市高架離地高度
const DEPTH = layer => layer <= -3 ? 28 : layer === -2 ? 20 : 12;                                  // 都市地下深度

// 沿路徑每 20 公尺取一點，算出軌道離地的相對高度（公尺，地下為負）
// 都市高架／地下：地面高度＋固定高度，前後用坡度上限做坡道
// 山區橋梁／隧道：軌道用直線連接兩端的地面高度（跨過山谷、穿過山體）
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
  G = G.map((_, i) => { let t = 0, c = 0; for (let k = Math.max(0, i - 5); k <= Math.min(n - 1, i + 5); k++) { t += G[k]; c++; } return t / c; }); // 100 公尺平滑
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
      const natural = c === 'u' ? m < -(DEPTH(ly) + 3) : m > ELEV_H(c, ly);             // 山區：直線本身就已經比固定高度更深／更高
      for (let i = a; i <= b; i++) {
        if (natural) T[i] = c === 'u' ? Math.min(lin(i), G[i] - 2) : Math.max(lin(i), G[i] + 3);
        else { T[i] = c === 'u' ? Math.min(Gl[i], G[i]) + H : Math.max(Gl[i] + H, G[i] + 3); urban[i] = true; } // 都市結構：用約 1 公里平滑的地面，窄谷、河道不會讓橋面跟著陷下去
      }
    }
    a = b + 1;
  }
  // 都市結構的坡道：離地面段越近，高度越接近地面（坡度不超過上限）
  const up = new Array(n), dn = new Array(n);
  let lu = Infinity, ld = -Infinity;
  for (let i = 0; i < n; i++) { if (i) { lu += g * (S[i] - S[i - 1]); ld -= g * (S[i] - S[i - 1]); } if (C[i] === 'g') { lu = Math.min(lu, G[i]); ld = Math.max(ld, G[i]); } up[i] = lu; dn[i] = ld; }
  lu = Infinity; ld = -Infinity;
  for (let i = n - 1; i >= 0; i--) { if (i < n - 1) { lu += g * (S[i + 1] - S[i]); ld -= g * (S[i + 1] - S[i]); } if (C[i] === 'g') { lu = Math.min(lu, G[i]); ld = Math.max(ld, G[i]); } up[i] = Math.min(up[i], lu); dn[i] = Math.max(dn[i], ld); }
  const F = T.map((t, i) => !urban[i] ? t : Math.max(Math.min(t, up[i]), dn[i])); // 坡度不超過上限
  const Fs = F.map((_, i) => { let t = 0, c = 0; for (let k = Math.max(0, i - 2); k <= Math.min(n - 1, i + 2); k++) { t += F[k]; c++; } return t / c; });
  const h = Fs.map((f, i) => C[i] === 'g' && Math.abs(f - G[i]) < 0.3 ? 0 : Math.round((f - G[i]) * 10) / 10);
  return { co: P, h, st: C, orig, G: G.map(v => Math.round(v * 10) / 10) };
}

// 壓縮路徑：平面誤差 0.5 公尺、高度誤差 0.15 公尺以內的點可以省略
// h2（可省略）：第二組高度（地面海拔），誤差超過 1 公尺也要保留頂點，開啟地形時才不會整段直線穿過山丘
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

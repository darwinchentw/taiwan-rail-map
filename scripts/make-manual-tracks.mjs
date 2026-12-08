// 手動補的股道（OpenStreetMap 缺的實際軌道），存成 data/manual-tracks.json，格式和 data/railisland-tracks.json 的 ways 一樣
// build-data.mjs 讀軌島股道後會把這裡的股道加進去。只補實際存在、但 OSM 沒畫或畫得接不起來的軌道：
//
// 1. 台中捷運 北屯總站～舊社：實際是雙線，OSM 只畫了一條，另一條（OSM 第 2 股）在舊社前約 440 公尺斷頭。
//    從斷頭處沿著既有那一股、平行偏移到北屯總站，另加終點站前的剪式渡線（雙向各一條），列車可以在終點換月台折返
// 3. 高雄捷運橘線 大寮：兩股在進站前 420 公尺併成一股，補上第二股月台股道
// 2. 淡海輕軌 濱海沙崙：綠山線往淡海新市鎮的外側股道，只靠一段 36 公尺、轉角 50 幾度的連接線接到主線，
//    道岔轉角超過上限、路徑接不過去。補一條從主線（OSM 第 4680 段）平順分岔到該股道的轉轍線
//
// 用法：node scripts/make-manual-tracks.mjs（data/railisland-tracks.json 更新後重跑）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TrackNet } from './lib/tracknet.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RI = JSON.parse(fs.readFileSync(path.join(ROOT, 'data', 'railisland-tracks.json'), 'utf8'));
const T = new TrackNet(RI.ways);
const KX = 111.32 * Math.cos(23.7 * Math.PI / 180), KY = 110.57;
const km = (a, b) => Math.hypot((b[0] - a[0]) * KX, (b[1] - a[1]) * KY);
const R5 = x => Math.round(x * 1e5) / 1e5;

// 連結上的 OSM 節點（依沿線距離排序）
const nodesOf = L => [...T.nodeAt].filter(([, [l]]) => l === L).map(([n, [, s]]) => ({ n, s, p: T.pos.get(n) })).sort((a, b) => a.s - b.s);
// 某條連結的端點節點在哪一端：找出連結編號（用兩端座標，避免依賴編號）
const linkNear = (p, ty) => { let best = null; T.links.forEach((l, L) => { if (l.ty !== ty) return; for (const q of l.co) { const d = km(p, q); if (!best || d < best.d) best = { L, d }; } }); return best.L; };
const project = (L, p) => { const l = T.links[L]; let best = null; for (let i = 1; i < l.co.length; i++) { const a = l.co[i - 1], b = l.co[i], dx = (b[0] - a[0]) * KX, dy = (b[1] - a[1]) * KY, L2 = dx * dx + dy * dy || 1e-12; const u = Math.max(0, Math.min(1, (((p[0] - a[0]) * KX) * dx + ((p[1] - a[1]) * KY) * dy) / L2)), q = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u], d = km(p, q); if (!best || d < best.d) best = { s: l.cum[i - 1] + Math.sqrt(L2) * u, d, q, t: [dx / Math.sqrt(L2), dy / Math.sqrt(L2)] }; } return best; };
// 軌面海拔：取最近一條軌島股道的高程剖面（照里程比例內插）
function heightAt(p, ty) {
  let best = null;
  for (const w of RI.ways) { if (w[0] !== ty || !w[7]) continue; const co = w[2]; for (let i = 1; i < co.length; i++) { const a = co[i - 1], b = co[i], dx = (b[0] - a[0]) * KX, dy = (b[1] - a[1]) * KY, L2 = dx * dx + dy * dy || 1e-12, u = Math.max(0, Math.min(1, (((p[0] - a[0]) * KX) * dx + ((p[1] - a[1]) * KY) * dy) / L2)), d = Math.hypot((a[0] - p[0]) * KX + dx * u, (a[1] - p[1]) * KY + dy * u); if (!best || d < best.d) best = { d, w, i, u }; } }
  if (!best) return null; const { w, i, u } = best, co = w[2]; let tot = 0, at = 0; for (let k = 1; k < co.length; k++) { const L = km(co[k - 1], co[k]); if (k < i) at += L; if (k === i) at += L * u; tot += L; }
  const f = at / (tot || 1), [F, H] = w[7]; let k = 1; while (k < F.length - 1 && F[k] < f) k++; const t = Math.max(0, Math.min(1, (f - F[k - 1]) / ((F[k] - F[k - 1]) || 1))); return H[k - 1] + (H[k] - H[k - 1]) * t;
}
// 依座標串做出一條股道（含高程剖面）
function way(ty, st, co, nodes, gauge = 1435) {
  const d = [0]; for (let i = 1; i < co.length; i++) d.push(d[i - 1] + km(co[i - 1], co[i]));
  const L = d[d.length - 1] || 1, h = co.map(p => Math.round((heightAt(p, ty) ?? 0) * 10) / 10);
  return [ty, st, co.map(p => [R5(p[0]), R5(p[1])]), 0, gauge, nodes, 0, [d.map(x => +(x / L).toFixed(5)), h], 'manual'];
}
const out = [];

// ---------- 1. 台中捷運 北屯總站～舊社 第二股
{
  const deadEnd = [120.70292, 24.18219], terminal = [120.70872, 24.18916];
  const Lmain = linkNear(terminal, 'm'), main = T.links[Lmain];
  const Lstub = linkNear(deadEnd, 'm'), stubEndNode = km(T.pos.get(T.links[Lstub].n0), deadEnd) < km(T.pos.get(T.links[Lstub].n1), deadEnd) ? T.links[Lstub].n0 : T.links[Lstub].n1;
  const pj = project(Lmain, deadEnd), side = Math.sign(((deadEnd[0] - pj.q[0]) * KX) * -pj.t[1] + ((deadEnd[1] - pj.q[1]) * KY) * pj.t[0]), off = Math.max(0.0036, pj.d); // 偏移量＝斷頭處兩股的間距（至少 3.6 公尺）
  const sEnd = km(T.pos.get(main.n0), terminal) < 0.05 ? 0 : main.len; // 北屯總站在主股道的哪一端
  const MN = nodesOf(Lmain), xo = [0.223, 0.339].map(s => MN.reduce((a, b) => Math.abs(b.s - (sEnd ? main.len - s : s)) < Math.abs(a.s - (sEnd ? main.len - s : s)) ? b : a)); // 渡線兩端用主股道上離終點約 220、340 公尺的節點
  const S = []; for (let s = pj.s; Math.abs(s - sEnd) > 1e-6;) { S.push(s); const nx = sEnd > pj.s ? Math.min(sEnd, s + 0.02) : Math.max(sEnd, s - 0.02); s = nx; } S.push(sEnd);
  for (const x of xo) if (!S.some(s => Math.abs(s - x.s) < 1e-4)) S.push(x.s); S.sort((a, b) => sEnd > pj.s ? a - b : b - a);
  const offAt = s => { const p = T.pointOn(Lmain, s), t = T.tanAt(Lmain, s), sgn = side; return [p[0] + -t[1] * off * sgn / KX, p[1] + t[0] * off * sgn / KY]; };
  const co = [deadEnd], nodes = [stubEndNode], idOf = new Map();
  S.forEach((s, i) => { if (i === 0) return; const id = 'manual:tc2:' + i; co.push(offAt(s)); nodes.push(id); idOf.set(s.toFixed(5), id); });
  out.push(way('m', 'e', co, nodes));
  // 剪式渡線：新股道 220 公尺處 → 主股道 340 公尺處，新股道 340 公尺處 → 主股道 220 公尺處
  const [a, b] = xo;
  out.push(way('m', 'e', [offAt(a.s), b.p], [idOf.get(a.s.toFixed(5)), b.n]));
  out.push(way('m', 'e', [offAt(b.s), a.p], [idOf.get(b.s.toFixed(5)), a.n]));
  console.log(`台中捷運第二股：${co.length} 點，長 ${Math.round(Math.abs(sEnd - pj.s) * 1000)} 公尺，偏移 ${(off * 1000).toFixed(1)} 公尺；剪式渡線 2 條`);
}

// ---------- 2. 淡海輕軌 濱海沙崙 主線（4680 段）→ 綠山線外側股道（4683 段）
{
  // 用 OSM 節點挑股道（兩股平行只差 4 公尺，用座標找最近的容易挑錯）：
  //  主線：端點在分岔節點 5742593174、另一端在紅樹林；綠山線外側股道：端點在節點 4014839409、另一端往淡海新市鎮
  const Ljct = [121.43117, 25.19049];
  const byEnd = (node, far) => { const c = (T.ends.get(node) || []).map(([L]) => L).filter(L => T.links[L].len > 0.5); return c.reduce((x, y) => { const o = L => { const l = T.links[L]; return km(T.pos.get(l.n0 === node ? l.n1 : l.n0), far); }; return o(y) < o(x) ? y : x; }); };
  const LA = byEnd('5742593174', [121.4589, 25.1561]), LB = byEnd('4014839409', [121.4345, 25.2006]);
  console.log('  主線 L' + LA + '，綠山線外側股道 L' + LB);
  const A = T.links[LA], B = T.links[LB];
  const aEnd = km(T.pos.get(A.n1), Ljct) < km(T.pos.get(A.n0), Ljct) ? A.len : 0, NA = nodesOf(LA), NB = nodesOf(LB);
  const pa = NA.reduce((x, y) => Math.abs(Math.abs(y.s - aEnd) - 0.09) < Math.abs(Math.abs(x.s - aEnd) - 0.09) ? y : x); // 主線上離分岔點約 90 公尺的節點
  const bStart = km(T.pos.get(B.n0), Ljct) < km(T.pos.get(B.n1), Ljct) ? 0 : B.len;
  const pb = NB.reduce((x, y) => Math.abs(Math.abs(y.s - bStart) - 0.12) < Math.abs(Math.abs(x.s - bStart) - 0.12) ? y : x); // 綠山線股道上離分岔點約 120 公尺的節點
  const ta = T.tanAt(LA, pa.s), tb = T.tanAt(LB, pb.s), da = aEnd > pa.s ? 1 : -1, db = bStart < pb.s ? 1 : -1, L = km(pa.p, pb.p) / 3;
  const c1 = [pa.p[0] + ta[0] * da * L / KX, pa.p[1] + ta[1] * da * L / KY], c2 = [pb.p[0] - tb[0] * db * L / KX, pb.p[1] - tb[1] * db * L / KY];
  const bz = t => [0, 1].map(k => (1 - t) ** 3 * pa.p[k] + 3 * (1 - t) ** 2 * t * c1[k] + 3 * (1 - t) * t * t * c2[k] + t ** 3 * pb.p[k]);
  const co = [], nodes = []; for (let i = 0; i <= 12; i++) { co.push(bz(i / 12)); nodes.push(i === 0 ? pa.n : i === 12 ? pb.n : 'manual:dh:' + i); }
  out.push(way('m', 'g', co, nodes));
  const turn = Math.acos(Math.max(-1, Math.min(1, ta[0] * da * tb[0] * db + ta[1] * da * tb[1] * db))) * 180 / Math.PI;
  console.log(`淡海輕軌濱海沙崙轉轍線：${co.length} 點，長 ${Math.round(km(pa.p, pb.p) * 1000)} 公尺，兩端方向差 ${turn.toFixed(0)} 度（曲線分 12 段，每段轉角很小）`);
}

// ---------- 3. 高雄捷運橘線 大寮：OSM 兩股在大寮前 420 公尺併成一股進站，實際大寮站是兩股月台
//    從併股的節點分岔出第二股，前 60 公尺漸漸偏開到 4 公尺，之後平行到股道端
{
  const P = [120.38845, 22.62445], end = [120.39100, 22.62144];
  const L = linkNear([120.3897, 22.6230], 'm'), l = T.links[L];
  const n0 = km(T.pos.get(l.n0), P) < km(T.pos.get(l.n1), P) ? l.n0 : l.n1, s0 = n0 === l.n0 ? 0 : l.len, s1 = l.len - s0, dir = s1 > s0 ? 1 : -1;
  const side = 1, OFF = 0.004, co = [T.pos.get(n0)], nodes = [n0];
  for (let k = 1, d = 0.02; d <= l.len + 1e-6; k++, d += 0.02) { const s = s0 + dir * Math.min(d, l.len), p = T.pointOn(L, s), t = T.tanAt(L, s), o = OFF * Math.min(1, d / 0.06) * side; co.push([p[0] + -t[1] * o / KX, p[1] + t[0] * o / KY]); nodes.push('manual:dl:' + k); if (d >= l.len) break; }
  out.push(way('m', 'g', co, nodes));
  console.log(`高雄捷運大寮第二股：${co.length} 點，長 ${Math.round(l.len * 1000)} 公尺（L${L}）`);
}

fs.writeFileSync(path.join(ROOT, 'data', 'manual-tracks.json'), JSON.stringify({ note: '手動補的股道（OSM 缺的實際軌道），由 scripts/make-manual-tracks.mjs 產生；高程取自旁邊的軌島股道', ways: out }));
console.log(`→ data/manual-tracks.json（${out.length} 條）`);

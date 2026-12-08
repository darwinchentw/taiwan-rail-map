// Manually added tracks (real tracks missing from OpenStreetMap), saved as data/manual-tracks.json in the same format as the ways in data/railisland-tracks.json
// build-data.mjs adds these tracks after reading the RailIsland tracks. Only tracks that really exist but that OSM omits or draws unconnected are added:
//
// 1. Taichung MRT Beitun Main Station – Jiushe: actually double track; OSM draws only one, and the other (OSM track 2) dead-ends about 440 m before Jiushe.
//    From the dead end, run parallel to the existing track, offset, to Beitun Main Station, plus a scissors crossover before the terminus (one each way) so trains can switch platforms to turn back
// 3. Kaohsiung MRT Orange line Daliao: the two tracks merge into one 420 m before the station; add the second platform track
// 2. Danhai LRT Binhai Shalun: the outer track of the Green Mountain line towards Danhai New Town joins the main line only through a 36 m connector with a turn of over 50 degrees,
//    exceeding the switch turn limit, so no path gets through. Add a turnout that branches smoothly from the main line (OSM segment 4680) onto that track
//
// Usage: node scripts/make-manual-tracks.mjs (rerun after data/railisland-tracks.json is updated)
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

// OSM nodes on a link (sorted by distance along it)
const nodesOf = L => [...T.nodeAt].filter(([, [l]]) => l === L).map(([n, [, s]]) => ({ n, s, p: T.pos.get(n) })).sort((a, b) => a.s - b.s);
// Which end of a link an end node is at: find the link id (using the coordinates of both ends, to avoid relying on ids)
const linkNear = (p, ty) => { let best = null; T.links.forEach((l, L) => { if (l.ty !== ty) return; for (const q of l.co) { const d = km(p, q); if (!best || d < best.d) best = { L, d }; } }); return best.L; };
const project = (L, p) => { const l = T.links[L]; let best = null; for (let i = 1; i < l.co.length; i++) { const a = l.co[i - 1], b = l.co[i], dx = (b[0] - a[0]) * KX, dy = (b[1] - a[1]) * KY, L2 = dx * dx + dy * dy || 1e-12; const u = Math.max(0, Math.min(1, (((p[0] - a[0]) * KX) * dx + ((p[1] - a[1]) * KY) * dy) / L2)), q = [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u], d = km(p, q); if (!best || d < best.d) best = { s: l.cum[i - 1] + Math.sqrt(L2) * u, d, q, t: [dx / Math.sqrt(L2), dy / Math.sqrt(L2)] }; } return best; };
// Rail elevation: take the elevation profile of the nearest RailIsland track (interpolated by chainage ratio)
function heightAt(p, ty) {
  let best = null;
  for (const w of RI.ways) { if (w[0] !== ty || !w[7]) continue; const co = w[2]; for (let i = 1; i < co.length; i++) { const a = co[i - 1], b = co[i], dx = (b[0] - a[0]) * KX, dy = (b[1] - a[1]) * KY, L2 = dx * dx + dy * dy || 1e-12, u = Math.max(0, Math.min(1, (((p[0] - a[0]) * KX) * dx + ((p[1] - a[1]) * KY) * dy) / L2)), d = Math.hypot((a[0] - p[0]) * KX + dx * u, (a[1] - p[1]) * KY + dy * u); if (!best || d < best.d) best = { d, w, i, u }; } }
  if (!best) return null; const { w, i, u } = best, co = w[2]; let tot = 0, at = 0; for (let k = 1; k < co.length; k++) { const L = km(co[k - 1], co[k]); if (k < i) at += L; if (k === i) at += L * u; tot += L; }
  const f = at / (tot || 1), [F, H] = w[7]; let k = 1; while (k < F.length - 1 && F[k] < f) k++; const t = Math.max(0, Math.min(1, (f - F[k - 1]) / ((F[k] - F[k - 1]) || 1))); return H[k - 1] + (H[k] - H[k - 1]) * t;
}
// Build a track from a coordinate list (including its elevation profile)
function way(ty, st, co, nodes, gauge = 1435) {
  const d = [0]; for (let i = 1; i < co.length; i++) d.push(d[i - 1] + km(co[i - 1], co[i]));
  const L = d[d.length - 1] || 1, h = co.map(p => Math.round((heightAt(p, ty) ?? 0) * 10) / 10);
  return [ty, st, co.map(p => [R5(p[0]), R5(p[1])]), 0, gauge, nodes, 0, [d.map(x => +(x / L).toFixed(5)), h], 'manual'];
}
const out = [];

// ---------- 1. Taichung MRT Beitun Main Station – Jiushe, second track
{
  const deadEnd = [120.70292, 24.18219], terminal = [120.70872, 24.18916];
  const Lmain = linkNear(terminal, 'm'), main = T.links[Lmain];
  const Lstub = linkNear(deadEnd, 'm'), stubEndNode = km(T.pos.get(T.links[Lstub].n0), deadEnd) < km(T.pos.get(T.links[Lstub].n1), deadEnd) ? T.links[Lstub].n0 : T.links[Lstub].n1;
  const pj = project(Lmain, deadEnd), side = Math.sign(((deadEnd[0] - pj.q[0]) * KX) * -pj.t[1] + ((deadEnd[1] - pj.q[1]) * KY) * pj.t[0]), off = Math.max(0.0036, pj.d); // Offset = spacing between the two tracks at the dead end (at least 3.6 m)
  const sEnd = km(T.pos.get(main.n0), terminal) < 0.05 ? 0 : main.len; // Which end of the main track Beitun Main Station is at
  const MN = nodesOf(Lmain), xo = [0.223, 0.339].map(s => MN.reduce((a, b) => Math.abs(b.s - (sEnd ? main.len - s : s)) < Math.abs(a.s - (sEnd ? main.len - s : s)) ? b : a)); // Crossover ends use the nodes on the main track about 220 m and 340 m from the terminus
  const S = []; for (let s = pj.s; Math.abs(s - sEnd) > 1e-6;) { S.push(s); const nx = sEnd > pj.s ? Math.min(sEnd, s + 0.02) : Math.max(sEnd, s - 0.02); s = nx; } S.push(sEnd);
  for (const x of xo) if (!S.some(s => Math.abs(s - x.s) < 1e-4)) S.push(x.s); S.sort((a, b) => sEnd > pj.s ? a - b : b - a);
  const offAt = s => { const p = T.pointOn(Lmain, s), t = T.tanAt(Lmain, s), sgn = side; return [p[0] + -t[1] * off * sgn / KX, p[1] + t[0] * off * sgn / KY]; };
  const co = [deadEnd], nodes = [stubEndNode], idOf = new Map();
  S.forEach((s, i) => { if (i === 0) return; const id = 'manual:tc2:' + i; co.push(offAt(s)); nodes.push(id); idOf.set(s.toFixed(5), id); });
  out.push(way('m', 'e', co, nodes));
  // Scissors crossover: new track at 220 m → main track at 340 m, new track at 340 m → main track at 220 m
  const [a, b] = xo;
  out.push(way('m', 'e', [offAt(a.s), b.p], [idOf.get(a.s.toFixed(5)), b.n]));
  out.push(way('m', 'e', [offAt(b.s), a.p], [idOf.get(b.s.toFixed(5)), a.n]));
  console.log(`Taichung MRT second track: ${co.length} points, length ${Math.round(Math.abs(sEnd - pj.s) * 1000)} m, offset ${(off * 1000).toFixed(1)} m; 2 scissors crossover links`);
}

// ---------- 2. Danhai LRT Binhai Shalun main line (segment 4680) → Green Mountain line outer track (segment 4683)
{
  // Tracks are picked by OSM node (the two parallel tracks are only 4 m apart, so the nearest by coordinates is easily the wrong one):
  //  main line: one end at branch node 5742593174, the other at Hongshulin; Green Mountain outer track: one end at node 4014839409, the other towards Danhai New Town
  const Ljct = [121.43117, 25.19049];
  const byEnd = (node, far) => { const c = (T.ends.get(node) || []).map(([L]) => L).filter(L => T.links[L].len > 0.5); return c.reduce((x, y) => { const o = L => { const l = T.links[L]; return km(T.pos.get(l.n0 === node ? l.n1 : l.n0), far); }; return o(y) < o(x) ? y : x; }); };
  const LA = byEnd('5742593174', [121.4589, 25.1561]), LB = byEnd('4014839409', [121.4345, 25.2006]);
  console.log('  main line L' + LA + ', Green Mountain outer track L' + LB);
  const A = T.links[LA], B = T.links[LB];
  const aEnd = km(T.pos.get(A.n1), Ljct) < km(T.pos.get(A.n0), Ljct) ? A.len : 0, NA = nodesOf(LA), NB = nodesOf(LB);
  const pa = NA.reduce((x, y) => Math.abs(Math.abs(y.s - aEnd) - 0.09) < Math.abs(Math.abs(x.s - aEnd) - 0.09) ? y : x); // Node on the main line about 90 m from the branch point
  const bStart = km(T.pos.get(B.n0), Ljct) < km(T.pos.get(B.n1), Ljct) ? 0 : B.len;
  const pb = NB.reduce((x, y) => Math.abs(Math.abs(y.s - bStart) - 0.12) < Math.abs(Math.abs(x.s - bStart) - 0.12) ? y : x); // Node on the Green Mountain track about 120 m from the branch point
  const ta = T.tanAt(LA, pa.s), tb = T.tanAt(LB, pb.s), da = aEnd > pa.s ? 1 : -1, db = bStart < pb.s ? 1 : -1, L = km(pa.p, pb.p) / 3;
  const c1 = [pa.p[0] + ta[0] * da * L / KX, pa.p[1] + ta[1] * da * L / KY], c2 = [pb.p[0] - tb[0] * db * L / KX, pb.p[1] - tb[1] * db * L / KY];
  const bz = t => [0, 1].map(k => (1 - t) ** 3 * pa.p[k] + 3 * (1 - t) ** 2 * t * c1[k] + 3 * (1 - t) * t * t * c2[k] + t ** 3 * pb.p[k]);
  const co = [], nodes = []; for (let i = 0; i <= 12; i++) { co.push(bz(i / 12)); nodes.push(i === 0 ? pa.n : i === 12 ? pb.n : 'manual:dh:' + i); }
  out.push(way('m', 'g', co, nodes));
  const turn = Math.acos(Math.max(-1, Math.min(1, ta[0] * da * tb[0] * db + ta[1] * da * tb[1] * db))) * 180 / Math.PI;
  console.log(`Danhai LRT Binhai Shalun turnout: ${co.length} points, length ${Math.round(km(pa.p, pb.p) * 1000)} m, direction difference between ends ${turn.toFixed(0)} degrees (curve in 12 pieces, each with a small turn)`);
}

// ---------- 3. Kaohsiung MRT Orange line Daliao: in OSM the two tracks merge 420 m before Daliao and enter as one, but Daliao station actually has two platform tracks
//    Branch a second track off at the merge node, easing out to 4 m over the first 60 m, then running parallel to the end of the track
{
  const P = [120.38845, 22.62445], end = [120.39100, 22.62144];
  const L = linkNear([120.3897, 22.6230], 'm'), l = T.links[L];
  const n0 = km(T.pos.get(l.n0), P) < km(T.pos.get(l.n1), P) ? l.n0 : l.n1, s0 = n0 === l.n0 ? 0 : l.len, s1 = l.len - s0, dir = s1 > s0 ? 1 : -1;
  const side = 1, OFF = 0.004, co = [T.pos.get(n0)], nodes = [n0];
  for (let k = 1, d = 0.02; d <= l.len + 1e-6; k++, d += 0.02) { const s = s0 + dir * Math.min(d, l.len), p = T.pointOn(L, s), t = T.tanAt(L, s), o = OFF * Math.min(1, d / 0.06) * side; co.push([p[0] + -t[1] * o / KX, p[1] + t[0] * o / KY]); nodes.push('manual:dl:' + k); if (d >= l.len) break; }
  out.push(way('m', 'g', co, nodes));
  console.log(`Kaohsiung MRT Daliao second track: ${co.length} points, length ${Math.round(l.len * 1000)} m (L${L})`);
}

fs.writeFileSync(path.join(ROOT, 'data', 'manual-tracks.json'), JSON.stringify({ note: '手動補的股道（OSM 缺的實際軌道），由 scripts/make-manual-tracks.mjs 產生；高程取自旁邊的軌島股道', ways: out }));
console.log(`→ data/manual-tracks.json (${out.length} tracks)`);

// Import the physical tracks and rail elevations compiled by RailIsland, saved as data/railisland-tracks.json
//
// Source: the rail-3d/physical/ data files of https://github.com/siriushsu/taiwan-rail-live
//   network.json, metro-network.json: OpenStreetMap track geometry (© OpenStreetMap contributors, ODbL)
//   level-profiles.json, metro-display-profiles.json: rail elevation along the chainage; bridges and tunnels corrected with official NLSC data
//     (National Land Surveying and Mapping Center, Open Government Data License, version 1.0)
// Section 3 of RailIsland's licence states that these data files are not covered by its source code licence; each follows the licence of its original source.
// This file's output is likewise provided under ODbL. Only the data is taken, not RailIsland's code.
//
// Usage: node scripts/import-railisland.mjs [local path of the RailIsland repo]
//   Without a path, it downloads from GitHub.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'data', 'railisland-tracks.json');
const REPO = 'https://raw.githubusercontent.com/siriushsu/taiwan-rail-live/main/rail-3d/physical/';
const local = process.argv[2];

async function load(name) {
  if (local) return JSON.parse(await fs.readFile(path.join(local, 'rail-3d', 'physical', name), 'utf8'));
  const r = await fetch(REPO + name); if (!r.ok) throw new Error(`${name}: HTTP ${r.status}`);
  return r.json();
}

const [net, lv, met, mlv] = await Promise.all(['network.json', 'level-profiles.json', 'metro-network.json', 'metro-display-profiles.json'].map(load));
const R5 = x => Math.round(x * 1e5) / 1e5, R1 = x => Math.round(x * 10) / 10;
const KX = 111.32 * Math.cos(23.7 * Math.PI / 180), KY = 110.57;
// System → our type: r conventional rail, h high-speed rail, m metro/light rail
const TY = { tra_sched: 'r', afr_sched: 'r', thsr_sched: 'h' };
const ST = { bridge: 'e', tunnel: 'u', surface: 'g' };
const stOfTags = t => (t.tunnel && t.tunnel !== 'no') || t.location === 'underground' ? 'u' : (t.bridge && t.bridge !== 'no') ? 'e' : t.embankment === 'yes' ? 'k' : 'g';

const ways = [], cnt = {};
for (const [W, E] of [[net.ways, lv.entries], [met.ways, mlv.entries]]) for (const w of W) {
  const t = w.tags || {}, e = lv.entries[w.id] || E[w.id]; // level-profiles also includes metro (real bridge/tunnel elevations); metro-display-profiles is only for ground-hugging display
  const ty = TY[w.system] || 'm';
  const gauge = +t.gauge || (w.system === 'afr_sched' ? 762 : ty === 'r' ? 1067 : 1435);
  // Structure: the main network uses RailIsland's corrected types (official bridge/tunnel data), embankments keep the OSM tags; metro uses OSM tags
  let st = e?.kind ? ST[e.kind] : stOfTags(t);
  if (st === 'g' && t.embankment === 'yes') st = 'k';
  const co = w.coordinates.map(p => [R5(p[0]), R5(p[1])]);
  // Rail elevation along the chainage: one point roughly every 20 m, distance converted to a 0–1 ratio (the two sides measure distance slightly differently, so ratios are used to align them)
  let prof = null;
  const vals = e && (e.terrainValues || e.values), ds = e?.distances;
  if (vals && ds && ds.length === vals.length && ds.length > 1) {
    const L = ds[ds.length - 1] || 1, f = [], h = []; let last = -1e9;
    for (let i = 0; i < ds.length; i++) if (ds[i] - last >= 20 || i === ds.length - 1) { f.push(+(ds[i] / L).toFixed(5)); h.push(R1(vals[i])); last = ds[i]; }
    prof = [f, h];
  }
  ways.push([ty, st, co, t.service ? 1 : 0, gauge, w.nodes || null, parseInt(t.layer) || 0, prof, t.service || '']);
  const k = w.system + (t.service ? '_svc' : ''); let len = 0; for (let i = 1; i < co.length; i++) len += Math.hypot((co[i][0] - co[i - 1][0]) * KX, (co[i][1] - co[i - 1][1]) * KY);
  (cnt[k] ||= { n: 0, km: 0 }).n++; cnt[k].km += len;
}
// Stop positions: OSM nodes tagged railway=stop (stopping points beside platforms), plus the stop positions RailIsland estimated for stations without tagged stops
// Format: [station name, lon, lat, node id or null]
const stops = [], seenStop = new Set();
for (const net0 of [net, met]) for (const [id, t] of Object.entries(net0.nodeTags || {})) {
  if (t.railway !== 'stop' || seenStop.has(id)) continue; seenStop.add(id);
  const c = (net0.nodes && net0.nodes[id]) || null; stops.push([t.name || '', null, null, String(id)]);
}
for (const e of net.inferredStops || []) stops.push([String(e.station || '').replace(/^[a-z_]+:/, ''), R5(e.coordinate[0]), R5(e.coordinate[1]), null]);
// Switch nodes (railway=switch)
const switches = [];
for (const net0 of [net, met]) for (const [id, t] of Object.entries(net0.nodeTags || {})) if (t.railway === 'switch') switches.push(String(id));
const out = {
  license: 'ODbL 1.0',
  attribution: '© OpenStreetMap 貢獻者（ODbL）；橋隧結構：內政部國土測繪中心（政府資料開放授權條款第1版）',
  note: '軌面高程是顯示用估計，不是工程實測標高。',
  sources: { network: net.source || null, metro: met.source || null },
  imported: new Date().toISOString(),
  ways,
  stops,
  switches: [...new Set(switches)],
};
await fs.mkdir(path.dirname(OUT), { recursive: true });
await fs.writeFile(OUT, JSON.stringify(out));
console.log(`RailIsland tracks: ${ways.length} segments, with elevation ${ways.filter(w => w[7]).length} segments, stop positions ${stops.length}, switches ${out.switches.length} → ${path.relative(ROOT, OUT)} (${((await fs.stat(OUT)).size / 1e6).toFixed(1)} MB)`);
for (const [k, v] of Object.entries(cnt)) console.log(`  ${k.padEnd(16)} ${String(v.n).padStart(5)} segments ${v.km.toFixed(0).padStart(6)} km`);

// 匯入軌島（Rail Island）整理好的實體股道與軌面高程，存成 data/railisland-tracks.json
//
// 來源：https://github.com/siriushsu/taiwan-rail-live 的 rail-3d/physical/ 資料檔
//   network.json、metro-network.json：OpenStreetMap 股道幾何（© OpenStreetMap 貢獻者，ODbL）
//   level-profiles.json、metro-display-profiles.json：沿里程的軌面海拔；橋隧以國土測繪中心官方資料補正
//     （國土測繪中心，政府資料開放授權條款第1版）
// 軌島的授權條款第三節載明這些資料檔不受其原始碼授權涵蓋，各自適用原始來源授權。
// 本檔輸出同樣以 ODbL 提供。只取資料，不取軌島的程式碼。
//
// 用法：node scripts/import-railisland.mjs [軌島 repo 的本機路徑]
//   不給路徑時，從 GitHub 下載。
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
// 系統 → 我們的類型：r 一般鐵路、h 高鐵、m 捷運輕軌
const TY = { tra_sched: 'r', afr_sched: 'r', thsr_sched: 'h' };
const ST = { bridge: 'e', tunnel: 'u', surface: 'g' };
const stOfTags = t => (t.tunnel && t.tunnel !== 'no') || t.location === 'underground' ? 'u' : (t.bridge && t.bridge !== 'no') ? 'e' : t.embankment === 'yes' ? 'k' : 'g';

const ways = [], cnt = {};
for (const [W, E] of [[net.ways, lv.entries], [met.ways, mlv.entries]]) for (const w of W) {
  const t = w.tags || {}, e = lv.entries[w.id] || E[w.id]; // level-profiles 也含捷運（真實橋隧高程）；metro-display-profiles 只是貼地顯示用
  const ty = TY[w.system] || 'm';
  const gauge = +t.gauge || (w.system === 'afr_sched' ? 762 : ty === 'r' ? 1067 : 1435);
  // 結構：主網用軌島補正後的種類（官方橋隧資料），路堤沿用 OSM 標記；捷運用 OSM 標記
  let st = e?.kind ? ST[e.kind] : stOfTags(t);
  if (st === 'g' && t.embankment === 'yes') st = 'k';
  const co = w.coordinates.map(p => [R5(p[0]), R5(p[1])]);
  // 軌面海拔沿里程：每 20 公尺左右取一點，距離換成 0 到 1 的比例（兩邊量距方式略有不同，用比例對齊）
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
// 停車位置：OSM 上標成 railway=stop 的節點（月台旁的停車點），加上軌島在沒標停車點的車站推估的停車點
// 格式：[站名, 經度, 緯度, 節點編號或 null]
const stops = [], seenStop = new Set();
for (const net0 of [net, met]) for (const [id, t] of Object.entries(net0.nodeTags || {})) {
  if (t.railway !== 'stop' || seenStop.has(id)) continue; seenStop.add(id);
  const c = (net0.nodes && net0.nodes[id]) || null; stops.push([t.name || '', null, null, String(id)]);
}
for (const e of net.inferredStops || []) stops.push([String(e.station || '').replace(/^[a-z_]+:/, ''), R5(e.coordinate[0]), R5(e.coordinate[1]), null]);
// 道岔節點（railway=switch）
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
console.log(`軌島股道：${ways.length} 段，有高程 ${ways.filter(w => w[7]).length} 段，停車點 ${stops.length} 個，道岔 ${out.switches.length} 個 → ${path.relative(ROOT, OUT)}（${((await fs.stat(OUT)).size / 1e6).toFixed(1)} MB）`);
for (const [k, v] of Object.entries(cnt)) console.log(`  ${k.padEnd(16)} ${String(v.n).padStart(5)} 段 ${v.km.toFixed(0).padStart(6)} 公里`);

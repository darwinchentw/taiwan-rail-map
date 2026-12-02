#!/usr/bin/env node
// 從 TDX 抓台鐵／高鐵／捷運的靜態資料，轉成地圖頁使用的 docs/data/network.json 與 trips.json
//
// 用法：
//   node scripts/build-data.mjs            抓需要更新的資料（時刻表每天、其餘每 7 天）再轉檔
//   node scripts/build-data.mjs --full     全部重抓
//   node scripts/build-data.mjs --offline  不呼叫 TDX，只用 data/raw/ 裡已存的原始資料重新轉檔（不耗點數）
//
// 金鑰放在環境變數或專案根目錄的 .env：TDX_CLIENT_ID、TDX_CLIENT_SECRET
// 需要 Node.js 18 以上（內建 fetch）

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RAW = path.join(ROOT, 'data', 'raw');
const OUT = path.join(ROOT, 'docs', 'data');
const META = path.join(RAW, '_meta.json');
const ARGS = new Set(process.argv.slice(2));
const OFFLINE = ARGS.has('--offline');
const FULL = ARGS.has('--full');

await loadDotEnv();
const METRO = (process.env.METRO_OPERATORS || 'TRTC,KRTC').split(',').map(s => s.trim()).filter(Boolean);
// 基礎（免費）會員每把金鑰每分鐘 5 次，所以每次呼叫間隔 13 秒
const GAP_MS = +(process.env.TDX_GAP_MS || 13000);
const STATIC_MAX_AGE = 7 * 86400e3;

const OPN = { TRTC: '台北捷運', KRTC: '高雄捷運', TYMC: '桃園機場捷運', TMRT: '台中捷運', NTMC: '新北捷運', NTDLRT: '淡海輕軌', KLRT: '高雄輕軌', TRTCMG: '貓空纜車' };

// [檔名, 路徑, 更新頻率]
const EP = [
  ['tra-station', '/v3/Rail/TRA/Station', 'static'],
  ['tra-line', '/v3/Rail/TRA/Line', 'static'],
  ['tra-stationofline', '/v3/Rail/TRA/StationOfLine', 'static'],
  ['tra-shape', '/v3/Rail/TRA/Shape', 'static'],
  ['tra-timetable', '/v3/Rail/TRA/DailyTrainTimetable/Today', 'daily'],
  ['thsr-station', '/v2/Rail/THSR/Station', 'static'],
  ['thsr-shape', '/v2/Rail/THSR/Shape', 'static'],
  ['thsr-timetable', '/v2/Rail/THSR/DailyTimetable/Today', 'daily'],
  ...METRO.flatMap(op => [
    [`metro-${op}-station`, `/v2/Rail/Metro/Station/${op}`, 'static'],
    [`metro-${op}-line`, `/v2/Rail/Metro/Line/${op}`, 'static'],
    [`metro-${op}-stationofline`, `/v2/Rail/Metro/StationOfLine/${op}`, 'static'],
    [`metro-${op}-shape`, `/v2/Rail/Metro/Shape/${op}`, 'static'],
    [`metro-${op}-s2s`, `/v2/Rail/Metro/S2STravelTime/${op}`, 'static'],
    [`metro-${op}-frequency`, `/v2/Rail/Metro/Frequency/${op}`, 'static'],
  ]),
];

// ---------------------------------------------------------------- 抓資料

const sleep = ms => new Promise(r => setTimeout(r, ms));
const taipeiDate = d => new Date(d.getTime() + 8 * 3600e3).toISOString().slice(0, 10);

async function readJSON(f) { try { return JSON.parse(await fs.readFile(f, 'utf8')); } catch { return null; } }
async function writeJSON(f, v) { await fs.mkdir(path.dirname(f), { recursive: true }); await fs.writeFile(f, JSON.stringify(v)); }
async function exists(f) { try { await fs.access(f); return true; } catch { return false; } }

async function loadDotEnv() {
  try {
    for (const line of (await fs.readFile(path.join(ROOT, '.env'), 'utf8')).split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^['"]|['"]$/g, '');
    }
  } catch { /* 沒有 .env 就算了 */ }
}

async function getToken() {
  const id = process.env.TDX_CLIENT_ID, secret = process.env.TDX_CLIENT_SECRET;
  if (!id || !secret) throw new Error('缺少 TDX_CLIENT_ID 或 TDX_CLIENT_SECRET（請放在 .env 或環境變數）');
  const r = await fetch('https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: id, client_secret: secret }),
  });
  if (!r.ok) throw new Error(`取得 Access Token 失敗：HTTP ${r.status} ${await r.text()}`);
  return (await r.json()).access_token;
}

async function tdxGet(p, tok) {
  const url = 'https://tdx.transportdata.tw/api/basic' + p + (p.includes('?') ? '&' : '?') + '$format=JSON';
  for (let attempt = 1; ; attempt++) {
    const r = await fetch(url, { headers: { authorization: 'Bearer ' + tok.value, 'accept-encoding': 'gzip, br' } });
    if (r.ok) return r.json();
    if (r.status === 401 && attempt === 1) { tok.value = await getToken(); continue; }
    if (r.status === 429 && attempt <= 3) { console.warn(`  呼叫太頻繁（429），等 65 秒後重試`); await sleep(65000); continue; }
    const err = new Error(`HTTP ${r.status} ${(await r.text()).slice(0, 200)}`); err.status = r.status; throw err;
  }
}

// OpenStreetMap 鐵道（用來判斷隧道／橋梁），走 Overpass API，不耗 TDX 點數，每 7 天抓一次
// Overpass 是免費的公共服務，常常忙碌或逾時，所以準備多個伺服器輪流試
const OSM_URLS = (process.env.OVERPASS_URL ? [process.env.OVERPASS_URL] : []).concat([
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
]);
const OSM_QUERY = '[out:json][timeout:600][maxsize:536870912];way["railway"~"^(rail|subway|light_rail|monorail|narrow_gauge)$"][!"service"](21.8,119.9,25.4,122.05);out tags geom;';
async function fetchOSM(meta) {
  const at = meta['osm-rail-v2'];
  if (!FULL && at && Date.now() - at < STATIC_MAX_AGE && await exists(path.join(RAW, 'osm-rail-v2.json'))) return;
  console.log('抓 OpenStreetMap 鐵道資料（隧道／橋梁／路堤），約 1～3 分鐘…');
  for (let attempt = 0; attempt < OSM_URLS.length * 2; attempt++) {
    const url = OSM_URLS[attempt % OSM_URLS.length];
    try {
      const ac = new AbortController(), to = setTimeout(() => ac.abort(), 11 * 60e3);
      const r = await fetch(url, { method: 'POST', signal: ac.signal, headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'taiwan-rail-map build script' }, body: 'data=' + encodeURIComponent(OSM_QUERY) });
      clearTimeout(to);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json();
      if (j.remark && !(j.elements || []).length) throw new Error(j.remark.slice(0, 120));
      const ways = (j.elements || []).filter(e => e.type === 'way' && e.geometry?.length > 1).map(e => {
        const t = e.tags || {};
        // u 地下、e 高架（橋梁）、k 路堤（畫成較矮的高架）、g 地面
        const st = (t.tunnel && t.tunnel !== 'no') || t.location === 'underground' ? 'u' : (t.bridge && t.bridge !== 'no') ? 'e' : t.embankment === 'yes' ? 'k' : 'g';
        const ty = /^(subway|light_rail|monorail)$/.test(t.railway) ? 'm' : 'r';
        return [ty, st, e.geometry.map(g => [R5(g.lon), R5(g.lat)])];
      });
      if (ways.length < 100) throw new Error(`只取得 ${ways.length} 段，資料不完整`);
      const cnt = { g: 0, e: 0, k: 0, u: 0 }; for (const w of ways) cnt[w[1]]++;
      await writeJSON(path.join(RAW, 'osm-rail-v2.json'), ways);
      meta['osm-rail-v2'] = Date.now(); await writeJSON(META, meta);
      console.log(`  ✓ osm-rail（${ways.length} 段鐵道：地面 ${cnt.g}、橋梁 ${cnt.e}、路堤 ${cnt.k}、隧道 ${cnt.u}；來源 ${new URL(url).host}）`);
      return;
    } catch (e) {
      console.warn(`  ✗ osm-rail（${new URL(url).host}）：${e.name === 'AbortError' ? '逾時' : e.message}`);
      await sleep(15000);
    }
  }
  console.warn('  ✗ osm-rail：所有伺服器都失敗，沿用舊資料；沒有舊資料時全部視為地面');
}

async function fetchAll() {
  const meta = (await readJSON(META)) || {};
  await fetchOSM(meta);
  const today = taipeiDate(new Date());
  const need = [];
  for (const [k, p, kind] of EP) {
    const at = meta[k];
    const fresh = at && await exists(path.join(RAW, k + '.json')) &&
      (kind === 'daily' ? taipeiDate(new Date(at)) === today : Date.now() - at < STATIC_MAX_AGE);
    if (FULL || !fresh) need.push([k, p]);
  }
  if (!need.length) { console.log('原始資料都是最新的，不用呼叫 TDX'); return; }
  console.log(`需要呼叫 ${need.length} 個端點，間隔 ${GAP_MS / 1000} 秒，約 ${Math.ceil(need.length * GAP_MS / 60000)} 分鐘`);
  const tok = { value: await getToken() };
  for (let i = 0; i < need.length; i++) {
    const [k, p] = need[i];
    if (i) await sleep(GAP_MS);
    try {
      const data = await tdxGet(p, tok);
      await writeJSON(path.join(RAW, k + '.json'), data);
      meta[k] = Date.now();
      await writeJSON(META, meta);
      console.log(`  ✓ ${k}`);
    } catch (e) {
      if (e.status === 404) { await writeJSON(path.join(RAW, k + '.json'), []); meta[k] = Date.now(); await writeJSON(META, meta); }
      console.warn(`  ✗ ${k}：${e.message}（略過，沿用舊資料）`);
    }
  }
}

// ---------------------------------------------------------------- 幾何工具

const R1 = x => Math.round(x * 10) / 10;
const R5 = x => Math.round(x * 1e5) / 1e5;
const KX = 111.32 * Math.cos(23.7 * Math.PI / 180), KY = 110.57; // 台灣附近的經緯度→公里
const km = (a, b) => Math.hypot((b[0] - a[0]) * KX, (b[1] - a[1]) * KY);
const lengthOf = co => { let s = 0; for (let i = 1; i < co.length; i++) s += km(co[i - 1], co[i]); return s; };

function parseWKT(s) {
  if (typeof s !== 'string') return [];
  const out = [];
  for (const m of s.matchAll(/\(([^()]+)\)/g)) {
    const co = m[1].split(',').map(p => p.trim().split(/\s+/).map(Number)).filter(p => p.length >= 2 && isFinite(p[0]) && isFinite(p[1])).map(p => [p[0], p[1]]);
    if (co.length > 1) out.push(co);
  }
  return out;
}

function prepPoly(co) { const cum = [0]; for (let i = 1; i < co.length; i++) cum.push(cum[i - 1] + km(co[i - 1], co[i])); return { co, cum }; }

function project(p, P) {
  let best = { off: Infinity, along: 0 };
  for (let i = 1; i < P.co.length; i++) {
    const a = P.co[i - 1], b = P.co[i];
    const ax = (b[0] - a[0]) * KX, ay = (b[1] - a[1]) * KY, px = (p[0] - a[0]) * KX, py = (p[1] - a[1]) * KY;
    const L2 = ax * ax + ay * ay;
    const t = L2 ? Math.max(0, Math.min(1, (px * ax + py * ay) / L2)) : 0;
    const off = Math.hypot(px - ax * t, py - ay * t);
    if (off < best.off) best = { off, along: P.cum[i - 1] + Math.sqrt(L2) * t };
  }
  return best;
}

function pointAt(P, d) {
  let i = 1; while (i < P.cum.length - 1 && P.cum[i] < d) i++;
  const a = P.cum[i - 1], b = P.cum[i], f = b > a ? Math.max(0, Math.min(1, (d - a) / (b - a))) : 0;
  const p = P.co[i - 1], q = P.co[i];
  return [p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f];
}

function slice(P, d1, d2) {
  const lo = Math.min(d1, d2), hi = Math.max(d1, d2), out = [pointAt(P, lo)];
  for (let i = 0; i < P.co.length; i++) if (P.cum[i] > lo && P.cum[i] < hi) out.push(P.co[i]);
  out.push(pointAt(P, hi));
  return d1 <= d2 ? out : out.reverse();
}

function simplify(co, tol = 0.006) { // 公里
  if (co.length < 3) return co;
  const keep = new Uint8Array(co.length); keep[0] = keep[co.length - 1] = 1;
  const st = [[0, co.length - 1]];
  while (st.length) {
    const [s, e] = st.pop(); let md = 0, mi = -1;
    for (let i = s + 1; i < e; i++) { const d = project(co[i], prepPoly([co[s], co[e]])).off; if (d > md) { md = d; mi = i; } }
    if (md > tol) { keep[mi] = 1; st.push([s, mi], [mi, e]); }
  }
  return co.filter((_, i) => keep[i]);
}

// 圓滑化：限制切角距離的 Chaikin，轉角最多偏離原路線約 15～20 公尺，直線不動，起訖點固定
function smoothBounded(co) {
  for (const maxCut of [0.04, 0.02, 0.01, 0.005]) {
    if (co.length < 3) return co;
    const out = [co[0]];
    for (let i = 1; i < co.length - 1; i++) {
      const p = co[i - 1], c = co[i], n = co[i + 1];
      const ax = (c[0] - p[0]) * KX, ay = (c[1] - p[1]) * KY, bx = (n[0] - c[0]) * KX, by = (n[1] - c[1]) * KY;
      const la = Math.hypot(ax, ay), lb = Math.hypot(bx, by);
      if (!la || !lb) continue;
      const turn = Math.acos(Math.max(-1, Math.min(1, (ax * bx + ay * by) / (la * lb))));
      if (turn < 0.012) { out.push(c); continue; } // 小於約 0.7 度視為直線
      const ca = Math.min(la * 0.25, maxCut) / la, cb = Math.min(lb * 0.25, maxCut) / lb;
      out.push([c[0] + (p[0] - c[0]) * ca, c[1] + (p[1] - c[1]) * ca], [c[0] + (n[0] - c[0]) * cb, c[1] + (n[1] - c[1]) * cb]);
    }
    out.push(co[co.length - 1]);
    co = out;
  }
  return co;
}

function densify(co, step = 0.025) {
  const out = [co[0]];
  for (let i = 1; i < co.length; i++) {
    const a = co[i - 1], b = co[i], n = Math.ceil(km(a, b) / step);
    for (let j = 1; j < n; j++) out.push([a[0] + (b[0] - a[0]) * j / n, a[1] + (b[1] - a[1]) * j / n]);
    out.push(b);
  }
  return out;
}

// OSM 鐵道的空間索引：每段切成 50 公尺以內的小段，依中點放進 100 公尺的格子
class OsmIndex {
  constructor(ways) {
    this.g = new Map(); this.n = 0;
    for (const [ty, st, co] of ways) {
      const d = densify(co, 0.05);
      for (let i = 1; i < d.length; i++) {
        const a = [d[i - 1][0] * KX, d[i - 1][1] * KY], b = [d[i][0] * KX, d[i][1] * KY];
        const k = Math.floor((a[0] + b[0]) / 0.2) + ',' + Math.floor((a[1] + b[1]) / 0.2);
        if (!this.g.has(k)) this.g.set(k, []);
        this.g.get(k).push([a[0], a[1], b[0], b[1], ty, st]); this.n++;
      }
    }
  }
  near(p, ty) {
    const x = p[0] * KX, y = p[1] * KY, cx = Math.floor(x / 0.1), cy = Math.floor(y / 0.1);
    let best = null, bs = Infinity;
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const s of this.g.get((cx + i) + ',' + (cy + j)) || []) {
      const dx = s[2] - s[0], dy = s[3] - s[1], L2 = dx * dx + dy * dy;
      const t = L2 ? Math.max(0, Math.min(1, ((x - s[0]) * dx + (y - s[1]) * dy) / L2)) : 0;
      const d = Math.hypot(x - s[0] - dx * t, y - s[1] - dy * t);
      if (d > 0.04) continue;
      const score = d + (s[4] === ty ? 0 : 0.015);
      if (score < bs) { bs = score; best = s; }
    }
    return best ? best[5] : null;
  }
}

// 每個頂點標上 g 地面／e 高架／k 路堤／u 地下，再清掉太短的片段（短橋、地下道）
function assignStructure(co, osm, ty) {
  const n = co.length;
  if (!osm) return 'g'.repeat(n);
  let z = co.map(p => osm.near(p, ty));
  let last = null; for (let i = 0; i < n; i++) z[i] = z[i] ?? last, last = z[i];
  last = null; for (let i = n - 1; i >= 0; i--) z[i] = z[i] ?? last, last = z[i];
  z = z.map(c => c || 'g');
  const cum = [0]; for (let i = 1; i < n; i++) cum.push(cum[i - 1] + km(co[i - 1], co[i]));
  const runs = () => { const r = []; let s = 0; for (let i = 1; i <= n; i++) if (i === n || z[i] !== z[s]) { r.push([s, i - 1]); s = i; } return r; };
  for (const [a, b] of runs()) { const L = cum[b] - cum[a]; if (((z[a] === 'e' || z[a] === 'k') && L < 0.15) || (z[a] === 'u' && L < 0.06)) for (let i = a; i <= b; i++) z[i] = 'g'; }
  const r2 = runs();
  r2.forEach(([a, b], k) => {
    if (z[a] !== 'g' || k === 0 || k === r2.length - 1) return;
    const prev = z[r2[k - 1][0]], next = z[r2[k + 1][0]];
    if (prev === next && cum[b] - cum[a] < 0.05) for (let i = a; i <= b; i++) z[i] = prev;
  });
  return z.join('');
}

// 壓縮：同一種結構的連續頂點各自簡化，保留結構變換的位置
function compress(co, z) {
  const oc = [], oz = [];
  let s = 0;
  for (let i = 1; i <= co.length; i++) {
    if (i < co.length && z[i] === z[s]) continue;
    const part = simplify(co.slice(s, i), 0.0015);
    for (const p of part) { oc.push(p); oz.push(z[s]); }
    s = i;
  }
  return [oc, oz.join('')];
}

// ---------------------------------------------------------------- 路網

class Net {
  constructor(osm) { this.osm = osm; this.stations = []; this.idx = new Map(); this.segs = []; this.segIdx = new Map(); this.adj = new Map(); this.lines = []; this.rc = new Map(); }
  addLine(name, sys, c, cd) { this.lines.push({ name, sys, c, cd: cd || lighten(c) }); return this.lines.length - 1; }
  addStation(key, name, pos, sys, tier) {
    const lng = +pos?.PositionLon, lat = +pos?.PositionLat;
    if (this.idx.has(key) || !isFinite(lng) || !isFinite(lat) || !lng) return;
    this.idx.set(key, this.stations.length);
    this.stations.push({ name, lng, lat, sys, tier });
  }
  // 站序裡的支線常被接在主線最後（例如 淡水 → 新北投），所以不能直接把相鄰兩站連起來：
  // 1. 相鄰兩站距離遠大於這條線一般站距的，視為斷開
  // 2. 斷開後剩下的幾段，各自用「距離最近的兩站」接回主線（新北投 → 北投、小碧潭 → 七張）
  lineEdges(ids) {
    const pt = i => [this.stations[i].lng, this.stations[i].lat];
    const gaps = ids.slice(1).map((b, j) => km(pt(ids[j]), pt(b)));
    const sorted = gaps.slice().sort((x, y) => x - y), med = sorted[Math.floor(sorted.length / 2)] || 0;
    const lim = Math.max(med * 4, med + 3);
    const par = new Map(ids.map(i => [i, i]));
    const find = i => { while (par.get(i) !== i) { par.set(i, par.get(par.get(i))); i = par.get(i); } return i; };
    const edges = [];
    gaps.forEach((g, j) => { if (g <= lim) { edges.push([ids[j], ids[j + 1]]); par.set(find(ids[j]), find(ids[j + 1])); } });
    for (;;) {
      const groups = new Map();
      for (const i of ids) { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(i); }
      if (groups.size <= 1) break;
      const main = [...groups.values()].sort((x, y) => y.length - x.length)[0], inMain = new Set(main);
      let best = null;
      for (const u of main) for (const v of ids) if (!inMain.has(v)) { const d = km(pt(u), pt(v)); if (!best || d < best[2]) best = [u, v, d]; }
      edges.push([best[0], best[1]]); par.set(find(best[1]), find(best[0]));
    }
    return edges;
  }
  addPath(keys, polys, ln) {
    const P = polys.map(prepPoly);
    const ids = [...new Set(keys.map(k => this.idx.get(k)).filter(i => i != null))];
    for (const [a, b] of this.lineEdges(ids)) {
      if (a === b) continue;
      const k = a < b ? a + '-' + b : b + '-' + a;
      if (this.segIdx.has(k)) continue;
      const A = [this.stations[a].lng, this.stations[a].lat], B = [this.stations[b].lng, this.stations[b].lat];
      let co = [A, B], best = null;
      for (const poly of P) {
        const pa = project(A, poly), pb = project(B, poly), score = Math.max(pa.off, pb.off);
        if (!best || score < best.score) best = { poly, pa, pb, score };
      }
      if (best && best.score < 0.8 && Math.abs(best.pa.along - best.pb.along) > 0.02) {
        const s = slice(best.poly, best.pa.along, best.pb.along);
        if (lengthOf(s) < km(A, B) * 3 + 1) co = simplify([A, ...s.slice(1, -1), B], 0.003);
      }
      co = densify(smoothBounded(co));
      const [cc, zz] = compress(co, assignStructure(co, this.osm, this.lines[ln].sys === 'mrt' ? 'm' : 'r'));
      const seg = this.segs.length;
      this.segs.push({ a, b, l: ln, c: cc, z: zz, km: lengthOf(cc) });
      this.segIdx.set(k, seg);
      for (const [u, v, sign] of [[a, b, 1], [b, a, -1]]) {
        if (!this.adj.has(u)) this.adj.set(u, []);
        this.adj.get(u).push({ to: v, s: sign * (seg + 1), w: this.segs[seg].km });
      }
    }
  }
  // 兩站之間沿路網的最短路徑，回傳帶正負號的路段編號（+ 表示照路段原方向，編號從 1 起算）
  route(a, b) {
    if (a === b) return [];
    const ck = a + '-' + b;
    if (this.rc.has(ck)) return this.rc.get(ck);
    const dist = new Map([[a, 0]]), prev = new Map(), h = [[0, a]];
    while (h.length) {
      const [d, u] = heapPop(h);
      if (u === b) break;
      if (d > dist.get(u) || d > 800) continue;
      for (const e of this.adj.get(u) || []) {
        const nd = d + e.w;
        if (nd < (dist.get(e.to) ?? Infinity)) { dist.set(e.to, nd); prev.set(e.to, [u, e.s]); heapPush(h, [nd, e.to]); }
      }
    }
    let r = null;
    if (prev.has(b)) { r = []; for (let v = b; v !== a; v = prev.get(v)[0]) r.push(prev.get(v)[1]); r.reverse(); }
    this.rc.set(ck, r);
    return r;
  }
}

function heapPush(h, x) { h.push(x); let i = h.length - 1; while (i) { const p = (i - 1) >> 1; if (h[p][0] <= h[i][0]) break; [h[p], h[i]] = [h[i], h[p]]; i = p; } }
function heapPop(h) {
  const top = h[0], last = h.pop();
  if (h.length) { h[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < h.length && h[l][0] < h[m][0]) m = l; if (r < h.length && h[r][0] < h[m][0]) m = r; if (m === i) break; [h[m], h[i]] = [h[i], h[m]]; i = m; } }
  return top;
}

function lighten(hex, f = 0.3) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex || ''); if (!m) return hex;
  const n = parseInt(m[1], 16), ch = s => Math.round(((n >> s) & 255) + (255 - ((n >> s) & 255)) * f);
  return '#' + [16, 8, 0].map(s => ch(s).toString(16).padStart(2, '0')).join('');
}

// ---------------------------------------------------------------- 轉檔

const zh = n => (n && typeof n === 'object' ? (n.Zh_tw ?? n.Zh ?? n.En ?? '') : (n ?? '')) + '';
const arr = (x, key) => Array.isArray(x) ? x : (x && Array.isArray(x[key]) ? x[key] : []);
const bySeq = (a, b) => (+(a.StopSequence ?? a.Sequence) || 0) - (+(b.StopSequence ?? b.Sequence) || 0);
const hm = v => {
  if (typeof v === 'number') return v;
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(v || '');
  return m ? +m[1] * 60 + +m[2] + (+m[3] || 0) / 60 : null;
};
const cleanKind = s => s.replace(/[（(].*$/, '').trim();
const groupShapes = list => {
  const m = new Map();
  for (const s of list) { const k = s.LineID ?? s.LineNo ?? ''; if (!m.has(k)) m.set(k, []); m.get(k).push(...parseWKT(s.Geometry ?? s.geometry)); }
  return m;
};
const METRO_COL = {
  TRTC: { BR: '#c48c31', R: '#e3002c', G: '#008659', O: '#f8b61c', BL: '#0070bd', Y: '#ffdb00' },
  KRTC: { R: '#e20b65', O: '#f39a1e' },
  TYMC: { A: '#8246af' }, TMRT: { G: '#8cc540' }, NTDLRT: { V: '#e4007f' }, KLRT: { C: '#7cbd52' },
};
const normColor = (c, op, lineId) => {
  if (typeof c === 'string' && /^#?[0-9a-f]{6}$/i.test(c.trim())) return '#' + c.trim().replace('#', '').toLowerCase();
  return METRO_COL[op]?.[lineId] || METRO_COL[op]?.[String(lineId).replace(/\d+$/, '')] || '#7a7a7a';
};

function normalize(raw) {
  const net = new Net(raw['osm-rail']?.length ? new OsmIndex(raw['osm-rail']) : null), warn = [];

  // 台鐵
  const traLn = net.addLine('台鐵', 'tra', '#1c4f9c', '#7aa6f0');
  for (const s of arr(raw['tra-station'], 'Stations'))
    net.addStation('tra:' + s.StationID, zh(s.StationName), s.StationPosition, 'tra', ['0', '1'].includes(String(s.StationClass)) ? 1 : 2);
  const traShapes = groupShapes(arr(raw['tra-shape'], 'Shapes'));
  for (const sol of arr(raw['tra-stationofline'], 'StationOfLines'))
    net.addPath([...(sol.Stations || [])].sort(bySeq).map(s => 'tra:' + s.StationID), traShapes.get(sol.LineID) || [], traLn);

  // 高鐵：站代碼由北到南遞增
  const thLn = net.addLine('台灣高鐵', 'thsr', '#e2621b', '#ff8a4a');
  const thSt = arr(raw['thsr-station'], 'Stations').slice().sort((a, b) => String(a.StationID).localeCompare(String(b.StationID)));
  for (const s of thSt) net.addStation('thsr:' + s.StationID, zh(s.StationName), s.StationPosition, 'thsr', 2);
  net.addPath(thSt.map(s => 'thsr:' + s.StationID), [...groupShapes(arr(raw['thsr-shape'], 'Shapes')).values()].flat(), thLn);

  // 捷運
  const metroLn = new Map();
  for (const op of METRO) {
    const pre = `mrt:${op}:`;
    for (const s of arr(raw[`metro-${op}-station`], 'Stations')) net.addStation(pre + s.StationID, zh(s.StationName), s.StationPosition, 'mrt', 3);
    const lineInfo = new Map(arr(raw[`metro-${op}-line`], 'Lines').map(l => [l.LineID, l]));
    const shapes = groupShapes(arr(raw[`metro-${op}-shape`], 'Shapes'));
    const lineIdx = id => {
      const k = op + ':' + id;
      if (!metroLn.has(k)) { const L = lineInfo.get(id); metroLn.set(k, net.addLine(`${OPN[op] || op} ${zh(L?.LineName) || id}`, 'mrt', normColor(L?.LineColor, op, id))); }
      return metroLn.get(k);
    };
    for (const sol of arr(raw[`metro-${op}-stationofline`], 'StationOfLines'))
      net.addPath([...(sol.Stations || [])].sort(bySeq).map(s => pre + s.StationID), shapes.get(sol.LineID) || [], lineIdx(sol.LineID));
    raw[`_lineIdx_${op}`] = lineIdx;
  }

  // 班次
  const trips = [], paths = [], pk = new Map();
  const pathId = (a, b) => {
    const k = a + '-' + b; if (pk.has(k)) return pk.get(k);
    const r = net.route(a, b); let id = -1;
    if (r && r.length) { paths.push(r); id = paths.length - 1; }
    pk.set(k, id); return id;
  };
  let noPath = 0;
  const mkTrip = (y, k, n, d, t, ln, b, rawStops, v) => {
    const s = []; let last = -1, add = 0;
    for (const r of rawStops) {
      const i = net.idx.get(r.key); if (i == null) continue;
      let a = hm(r.arr), dep = hm(r.dep);
      if (a == null && dep == null) continue;
      a ??= dep; dep ??= a; a += add; dep += add;
      if (last >= 0 && a < last - 600) { add += 1440; a += 1440; dep += 1440; } // 跨午夜
      if (dep < a) dep += 1440;
      last = dep; s.push([i, R1(a), R1(dep)]);
    }
    if (s.length < 2) return;
    const h = s.slice(1).map((x, j) => pathId(s[j][0], x[0]));
    noPath += h.filter(x => x < 0).length;
    trips.push({ y, k, n: n ?? null, d, t: t || net.stations[s[s.length - 1][0]].name, ln, b, s, h, ...(v && v !== k ? { v } : {}) });
  };

  for (const tt of arr(raw['tra-timetable'], 'TrainTimetables')) {
    const I = tt.TrainInfo || {}, kind = cleanKind(zh(I.TrainTypeName)) || '台鐵';
    mkTrip('tra', kind, I.TrainNo, +I.Direction || 0, zh(I.EndingStationName), traLn, /區間/.test(kind) ? 0 : 1,
      [...(tt.StopTimes || [])].sort(bySeq).map(x => ({ key: 'tra:' + x.StationID, arr: x.ArrivalTime, dep: x.DepartureTime })),
      zh(I.TrainTypeName)); // 完整車種名稱，例如「自強(3000)(EMU3000 型電車)」，前端用來判斷車型
  }
  for (const it of arr(raw['thsr-timetable'], 'TrainTimetables')) {
    const I = it.DailyTrainInfo || it.TrainInfo || it.GeneralTimetable?.GeneralTrainInfo || {};
    const st = it.StopTimes || it.GeneralTimetable?.StopTimes || [];
    mkTrip('thsr', '高鐵', I.TrainNo, +I.Direction || 0, zh(I.EndingStationName), thLn, 1,
      [...st].sort(bySeq).map(x => ({ key: 'thsr:' + x.StationID, arr: x.ArrivalTime, dep: x.DepartureTime })));
  }

  // 捷運：用站間行駛時間＋班距推算班次
  const dow = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][new Date(Date.now() + 8 * 3600e3).getUTCDay()];
  for (const op of METRO) {
    const pre = `mrt:${op}:`, lineIdx = raw[`_lineIdx_${op}`];
    const freq = arr(raw[`metro-${op}-frequency`], 'Frequencies');
    const routes = [];
    for (const r of arr(raw[`metro-${op}-s2s`], 'S2STravelTimes')) {
      const tts = [...(r.TravelTimes || [])].sort(bySeq); if (!tts.length) continue;
      let t = 0; const stops = [{ key: pre + tts[0].FromStationID, a: 0, d: 0 }];
      for (const x of tts) { t += (+x.RunTime || 0) / 60; const a = t; t += (+x.StopTime || 0) / 60; stops.push({ key: pre + x.ToStationID, a, d: t }); }
      stops[stops.length - 1].d = stops[stops.length - 1].a;
      routes.push({ r, stops, dir: 0 });
    }
    const keyOf = st => st[0].key + '>' + st[st.length - 1].key, seen = new Set(routes.map(x => keyOf(x.stops)));
    for (const x of [...routes]) {
      const T = x.stops[x.stops.length - 1].d;
      const rev = x.stops.slice().reverse().map(s => ({ key: s.key, a: T - s.d, d: T - s.a }));
      rev[rev.length - 1].d = rev[rev.length - 1].a;
      if (!seen.has(keyOf(rev))) { routes.push({ r: x.r, stops: rev, dir: 1 }); seen.add(keyOf(rev)); }
    }
    for (const x of routes) {
      const cand = freq.filter(f => f.RouteID === x.r.RouteID); const fs = cand.length ? cand : freq.filter(f => f.LineID === x.r.LineID);
      const f = fs.find(f => f.ServiceDay && +f.ServiceDay[dow] === 1) || fs[0];
      const hw = (f?.Headways || []).map(h => ({ s: hm(h.StartTime), e: hm(h.EndTime), step: Math.max(2, ((+h.MinHeadwayMins || 0) + (+h.MaxHeadwayMins || +h.MinHeadwayMins || 6)) / 2) })).filter(h => h.s != null && h.e != null);
      if (!hw.length) { const ot = f?.OperationTime; hw.push({ s: hm(ot?.StartTime) ?? 360, e: hm(ot?.EndTime) ?? 1440, step: 6 }); warn.push(`${op} ${x.r.RouteID || x.r.LineID} 沒有班距資料，以 6 分鐘推算`); }
      for (const h of hw) {
        const e = h.e <= h.s ? h.e + 1440 : h.e;
        for (let t0 = h.s; t0 < e; t0 += h.step)
          mkTrip('mrt', '捷運', null, x.dir, '', lineIdx(x.r.LineID), 0, x.stops.map(s => ({ key: s.key, arr: t0 + s.a, dep: t0 + s.d })));
      }
    }
  }

  const counts = { tra: 0, thsr: 0, mrt: 0 }; for (const t of trips) counts[t.y]++;
  return { net, trips, paths, counts, noPath, warn };
}

// ---------------------------------------------------------------- 主程式

if (!OFFLINE) await fetchAll();
const raw = {};
for (const [k] of EP) raw[k] = await readJSON(path.join(RAW, k + '.json'));
raw['osm-rail'] = await readJSON(path.join(RAW, 'osm-rail-v2.json'));
if (!raw['osm-rail']) console.warn('沒有 OpenStreetMap 鐵道資料，所有路段視為地面');
const missing = EP.filter(([k]) => !raw[k]).map(([k]) => k);
if (missing.length) console.warn('缺少原始資料：' + missing.join('、'));

const { net, trips, paths, counts, noPath, warn } = normalize(raw);
if (!net.stations.length || !trips.length) { console.error('轉檔結果沒有車站或班次，不覆寫輸出檔。請檢查 data/raw/ 的內容與欄位名稱。'); process.exit(1); }

const traDate = raw['tra-timetable']?.TrainDate;
await writeJSON(path.join(OUT, 'network.json'), {
  generated: new Date().toISOString(), source: 'TDX 運輸資料流通服務',
  lines: net.lines,
  stations: net.stations.map(s => [s.name, R5(s.lng), R5(s.lat), s.sys, s.tier]),
  segs: net.segs.map(s => ({ a: s.a, b: s.b, l: s.l, c: s.c.map(p => [R5(p[0]), R5(p[1])]), z: s.z })),
});
await writeJSON(path.join(OUT, 'trips.json'), { generated: new Date().toISOString(), date: traDate || taipeiDate(new Date()), paths, trips });

for (const w of [...new Set(warn)].slice(0, 20)) console.warn('  注意：' + w);
const zc = { g: 0, e: 0, k: 0, u: 0 };
for (const s of net.segs) for (let i = 1; i < s.c.length; i++) zc[s.z[i]] += km(s.c[i - 1], s.c[i]);
console.log(`路段結構：地面 ${zc.g.toFixed(0)} 公里、高架 ${zc.e.toFixed(0)} 公里、路堤 ${zc.k.toFixed(0)} 公里、地下 ${zc.u.toFixed(0)} 公里`);
console.log(`完成：${net.stations.length} 站、${net.segs.length} 路段、${paths.length} 條路徑；班次 台鐵 ${counts.tra}、高鐵 ${counts.thsr}、捷運 ${counts.mrt}` +
  (noPath ? `；${noPath} 段找不到路網路徑，以直線代替` : ''));

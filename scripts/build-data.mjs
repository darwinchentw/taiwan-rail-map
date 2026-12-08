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
import fsSync from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEM } from './lib/dem.mjs';
import { TerrainDEM } from './lib/terrain.mjs';
import { solveGrades } from './lib/grade.mjs';

// 列車路徑的高度：每 20 公尺一點，到求解好的軌道上取軌面海拔（同類型、同方向、1.5 公尺內）
// 回傳格式和 profile() 一樣：h＝相對地面的高度、G＝地面海拔
// 股道路徑壓縮：座標存成 1e-5 度的差分整數、高度存 0.1 公尺整數，檔案約小三分之二（前端載入時還原）
// 一段路線上所有會用到的實際股道（兩個方向、各個候選路徑的聯集），每條股道只畫一次；給前端畫彩色路線
// 格式：[{e: 差分座標（1e-5 度）, z: 每一小段的結構字元}]
let TNET_FOR_UNION = null;
function trackUnion(s) {
  if (!TNET_FOR_UNION || !s.to) return null;
  if (s._tk !== undefined) return s._tk;
  const T = TNET_FOR_UNION, span = new Map();
  for (const os of s.to) if (os) for (const o of os) if (o && o.seq) o.seq.forEach(([L, d], i) => {
    const len = T.links[L].len, a = i === 0 ? o.ss : (d > 0 ? 0 : len), b = i === o.seq.length - 1 ? o.gs : (d > 0 ? len : 0);
    const lo = Math.min(a, b), hi = Math.max(a, b), q = span.get(L);
    span.set(L, q ? [Math.min(q[0], lo), Math.max(q[1], hi)] : [lo, hi]);
  });
  const out = [];
  for (const [L, [lo, hi]] of span) {
    if (hi - lo < 0.001) continue;
    const pts = T.sub(L, lo, hi), e = []; let x = 0, y = 0;
    for (const { p } of pts) { const X = Math.round(p[0] * 1e5), Y = Math.round(p[1] * 1e5); e.push(X - x, Y - y); x = X; y = Y; }
    out.push({ e, z: pts.slice(1).map(q => q.e?.st || 'g').join('') });
  }
  return (s._tk = out.length ? out : null);
}
function encPath(t) {
  const e = []; let x = 0, y = 0;
  for (const [lng, lat] of t.c) { const X = Math.round(lng * 1e5), Y = Math.round(lat * 1e5); e.push(X - x, Y - y); x = X; y = Y; }
  return { e, h: t.h.map(v => Math.round(v * 10)), g: t.g };
}
function gradeProfile(r, grades, ty, dem) {
  const KX_ = 111.32 * Math.cos(23.7 * Math.PI / 180), KY_ = 110.57, P = [], orig = [];
  for (let i = 0; i < r.co.length; i++) {
    if (i) { const a = r.co[i - 1], b = r.co[i], L = Math.hypot((b[0] - a[0]) * KX_, (b[1] - a[1]) * KY_), n = Math.max(1, Math.ceil(L / 0.02)); for (let j = 1; j < n; j++) P.push([a[0] + (b[0] - a[0]) * j / n, a[1] + (b[1] - a[1]) * j / n]); }
    orig.push(P.length); P.push(r.co[i]);
  }
  const H = [], G = []; let miss = 0;
  // 每一點列出附近所有軌道的高度，再用動態規劃挑一串前後連續的高度：
  // 上下疊在一起的股道（古亭、中正紀念堂這類兩線上下層的車站）如果每一點各自挑最近的，會在上下層之間跳來跳去
  // 成本＝離軌道的水平距離（公尺）＋高度跳動超過坡度允許的部分 × 5
  const C = P.map((p, i) => {
    const a = P[Math.max(0, i - 1)], b = P[Math.min(P.length - 1, i + 1)], dx = (b[0] - a[0]) * KX_, dy = (b[1] - a[1]) * KY_, L = Math.hypot(dx, dy) || 1, d = [dx / L, dy / L];
    let c = grades.heightsAt(P[i], d, ty); if (!c.length) c = grades.heightsAt(P[i], d, null, 3); return c;
  });
  const pick = new Array(P.length).fill(null);
  { let prev = null, prevI = -1; const back = [];
    for (let i = 0; i < P.length; i++) {
      const c = C[i]; if (!c.length) continue;
      const gap = prevI < 0 ? 0 : Math.hypot((P[i][0] - P[prevI][0]) * KX_, (P[i][1] - P[prevI][1]) * KY_) * 1000, allow = 1 + gap * 0.05;
      const cur = c.map(q => { if (!prev) return { q, cost: q.d, from: -1 };
        let best = Infinity, from = -1; prev.forEach((r, k) => { const v = r.cost + Math.max(0, Math.abs(q.h - r.q.h) - allow) * 5; if (v < best) { best = v; from = k; } });
        return { q, cost: best + q.d, from }; });
      back.push({ i, cur }); prev = cur; prevI = i;
    }
    if (back.length) { let k = 0; const last = back[back.length - 1].cur; last.forEach((r, j) => { if (r.cost < last[k].cost) k = j; });
      for (let m = back.length - 1; m >= 0 && k >= 0; m--) { const r = back[m].cur[k]; pick[back[m].i] = r.q; k = r.from; } }
  }
  for (let i = 0; i < P.length; i++) {
    const q = pick[i];
    if (q) { H.push(q.h); G.push(q.g); } else { H.push(null); G.push(grades.ground(P[i])); miss++; }
  }
  // 少數取不到的點（例如路徑在道岔處稍微離開軌道）用前後內插
  let last = -1; for (let i = 0; i < H.length; i++) if (H[i] != null) { for (let j = last + 1; j < i; j++) H[j] = last < 0 ? H[i] : H[last] + (H[i] - H[last]) * (j - last) / (i - last); last = i; }
  if (last < 0) for (let i = 0; i < H.length; i++) H[i] = G[i]; else for (let j = last + 1; j < H.length; j++) H[j] = H[last];
  return { co: P, h: H.map((h, i) => Math.round((h - G[i]) * 10) / 10), G: G.map(g => Math.round(g * 10) / 10), st: null, orig, miss };
}
import { TrackNet, profile, compress3 } from './lib/tracknet.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RAW = path.join(ROOT, 'data', 'raw');
// 軌島整理的實體股道與軌面高程（scripts/import-railisland.mjs 產生）；有這個檔就不再向 Overpass 抓 OSM、也不自己求解高度
const RI_TRACKS = await fs.readFile(path.join(ROOT, 'data', 'railisland-tracks.json'), 'utf8').then(JSON.parse).catch(() => null);
// 手動補的股道（OSM 缺的實際軌道，scripts/make-manual-tracks.mjs 產生）：台中捷運北屯總站第二股、淡海輕軌濱海沙崙轉轍線
const MANUAL_TRACKS = await fs.readFile(path.join(ROOT, 'data', 'manual-tracks.json'), 'utf8').then(JSON.parse).catch(() => null);
if (RI_TRACKS && MANUAL_TRACKS?.ways?.length) { RI_TRACKS.ways.push(...MANUAL_TRACKS.ways); console.log(`手動補的股道：${MANUAL_TRACKS.ways.length} 條`); }
const OUT = path.join(ROOT, 'docs', 'data');
const META = path.join(RAW, '_meta.json');
const ARGS = new Set(process.argv.slice(2));
const OFFLINE = ARGS.has('--offline');
const FULL = ARGS.has('--full');

await loadDotEnv();
// 台北、高雄、新北（環狀線、三鶯線）、淡海輕軌、安坑輕軌、桃園機場捷運、台中捷運、高雄輕軌
const METRO = (process.env.METRO_OPERATORS || 'TRTC,KRTC,NTMC,NTDLRT,NTALRT,TYMC,TMRT,KLRT').split(',').map(s => s.trim()).filter(Boolean);
// 基礎（免費）會員每把金鑰每分鐘 5 次，所以每次呼叫間隔 13 秒
const GAP_MS = +(process.env.TDX_GAP_MS || 13000);
const STATIC_MAX_AGE = 7 * 86400e3;

const OPN = { TRTC: '台北捷運', KRTC: '高雄捷運', TYMC: '桃園機場捷運', TMRT: '台中捷運', NTMC: '新北捷運', NTDLRT: '淡海輕軌', NTALRT: '安坑輕軌', KLRT: '高雄輕軌', TRTCMG: '貓空纜車' };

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
  // 淡海輕軌、安坑輕軌、高雄輕軌沒有班距（前兩個連站間行駛時間都沒有）：改抓各站時刻表
  // 台北捷運、高雄捷運也抓：用實際發車時刻取代班距推算，同一條線不同停站模式的間隔和實際一樣（每週一次）
  ...METRO.filter(op => ['NTDLRT', 'NTALRT', 'KLRT', 'TRTC', 'KRTC'].includes(op)).map(op => [`metro-${op}-stationtimetable`, `/v2/Rail/Metro/StationTimeTable/${op}`, 'static']),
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
// 連車站股道、側線（service）一起抓，畫出實際的軌道配置
// out body geom：連節點編號一起抓，才知道哪些軌道在道岔接在一起
const OSM_QUERY = '[out:json][timeout:600][maxsize:1073741824];way["railway"~"^(rail|subway|light_rail|monorail|narrow_gauge)$"](21.8,119.9,25.4,122.05);out body geom;';
const OSM_KEY = 'osm-rail-v4';
async function fetchOSM(meta) {
  const at = meta[OSM_KEY];
  if (!FULL && at && Date.now() - at < STATIC_MAX_AGE && await exists(path.join(RAW, OSM_KEY + '.json'))) return;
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
        // 類型：m 捷運輕軌、h 高鐵、r 一般鐵路；svc 1 表示車站股道或側線；軌距單位公釐
        const ty = /^(subway|light_rail|monorail)$/.test(t.railway) ? 'm' : t.highspeed === 'yes' ? 'h' : 'r';
        const svc = t.service ? 1 : 0;
        const gauge = +t.gauge || (ty === 'r' ? (t.railway === 'narrow_gauge' ? 762 : 1067) : 1435);
        return [ty, st, e.geometry.map(g => [R5(g.lon), R5(g.lat)]), svc, gauge, e.nodes || null, parseInt(t.layer) || 0];
      });
      if (ways.length < 100) throw new Error(`只取得 ${ways.length} 段，資料不完整`);
      const cnt = { g: 0, e: 0, k: 0, u: 0 }; for (const w of ways) cnt[w[1]]++;
      const nsvc = ways.filter(w => w[3]).length;
      await writeJSON(path.join(RAW, OSM_KEY + '.json'), ways);
      meta[OSM_KEY] = Date.now(); await writeJSON(META, meta);
      console.log(`  ✓ osm-rail（${ways.length} 段軌道，其中車站股道／側線 ${nsvc} 段：地面 ${cnt.g}、橋梁 ${cnt.e}、路堤 ${cnt.k}、隧道 ${cnt.u}；來源 ${new URL(url).host}）`);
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
  if (!RI_TRACKS) await fetchOSM(meta);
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
    for (const [ty, st, co, svc] of ways) {
      if (svc) continue; // 判斷隧道／高架只看正線，不看車站股道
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

// 實際軌道的走廊索引：找出某一點附近、和路線平行的正線軌道，回傳它們相對於路線的橫向位置
const dirOf = (a, b) => { const x = (b[0] - a[0]) * KX, y = (b[1] - a[1]) * KY, l = Math.hypot(x, y) || 1; return [x / l, y / l]; };
const offsetPt = (p, d, o) => [p[0] - d[1] * o / KX, p[1] + d[0] * o / KY];
class CorridorIndex {
  constructor(ways) {
    this.g = new Map();
    for (const [ty, , co, svc] of ways) {
      if (svc) continue;
      const d = densify(co, 0.05);
      for (let i = 1; i < d.length; i++) {
        const a = [d[i - 1][0] * KX, d[i - 1][1] * KY], b = [d[i][0] * KX, d[i][1] * KY], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (!L) continue;
        const k = Math.floor((a[0] + b[0]) / 0.2) + ',' + Math.floor((a[1] + b[1]) / 0.2);
        if (!this.g.has(k)) this.g.set(k, []);
        this.g.get(k).push([a[0], a[1], b[0], b[1], (b[0] - a[0]) / L, (b[1] - a[1]) / L, ty]);
      }
    }
  }
  // 回傳最靠近路線那一群平行軌道（軌道間距 7 公尺以內視為同一群）的 平均／最左／最右 橫向位置（公里）
  cluster(p, d, ty) {
    const x = p[0] * KX, y = p[1] * KY, cx = Math.floor(x / 0.1), cy = Math.floor(y / 0.1), nx = -d[1], ny = d[0];
    const offs = { same: [], other: [] };
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const s of this.g.get((cx + i) + ',' + (cy + j)) || []) {
      if (Math.abs(s[4] * d[0] + s[5] * d[1]) < 0.94) continue;               // 不平行（交叉的路線）
      const dx = s[2] - s[0], dy = s[3] - s[1], L2 = dx * dx + dy * dy;
      const t = ((x - s[0]) * dx + (y - s[1]) * dy) / L2;
      if (t < -0.05 || t > 1.05) continue;
      const px = s[0] + dx * t, py = s[1] + dy * t, o = (px - x) * nx + (py - y) * ny;
      if (Math.abs(o) > 0.03) continue;
      (s[6] === ty ? offs.same : offs.other).push(o);
    }
    let o = (offs.same.length ? offs.same : ty === 'm' ? [] : offs.other).sort((a, b) => a - b);
    if (!o.length) return null;
    o = o.filter((v, i) => i === 0 || v - o[i - 1] > 0.0005);                  // 同一條軌道的重複片段只算一次
    let c = 0; for (let i = 1; i < o.length; i++) if (Math.abs(o[i]) < Math.abs(o[c])) c = i;
    let lo = c, hi = c;
    while (lo > 0 && o[lo] - o[lo - 1] < 0.007) lo--;
    while (hi < o.length - 1 && o[hi + 1] - o[hi] < 0.007) hi++;
    const grp = o.slice(lo, hi + 1);
    return { mean: grp.reduce((a, b) => a + b, 0) / grp.length, lo: o[lo], hi: o[hi], n: grp.length };
  }
}
// 把路線中心線移到實際軌道群的正中間（兩端車站位置不動，位移做平滑避免抖動）
function snapLine(co, corr, ty, freeEnds = false) {
  const n = co.length, m = new Array(n).fill(null), ext = [], dirs = [];
  for (let i = 0; i < n; i++) {
    const d = dirOf(co[Math.max(0, i - 1)], co[Math.min(n - 1, i + 1)]); dirs.push(d);
    if ((i === 0 || i === n - 1) && !freeEnds) { m[i] = 0; continue; }
    const cl = corr.cluster(co[i], d, ty);
    if (cl && Math.abs(cl.mean) < 0.025) { m[i] = cl.mean; ext[i] = [cl.lo, cl.hi]; }
  }
  let found = 0; for (let i = 1; i < n - 1; i++) if (m[i] != null) found++;
  let last = 0;
  for (let i = 1; i < n; i++) if (m[i] != null) { for (let j = last + 1; j < i; j++) m[j] = m[last] + (m[i] - m[last]) * (j - last) / (i - last); last = i; }
  if (freeEnds) { if (m[0] == null) m[0] = 0; if (m[n - 1] == null) m[n - 1] = 0; }
  const sm = m.map((_, i) => { if ((i === 0 || i === n - 1) && !freeEnds) return 0; let t = 0, c = 0; for (let k = Math.max(0, i - 3); k <= Math.min(n - 1, i + 3); k++) { t += m[k]; c++; } return t / c; });
  const lo = [], hi = [];
  for (let i = 1; i < n - 1; i++) if (ext[i]) { lo.push(ext[i][0] - sm[i]); hi.push(ext[i][1] - sm[i]); }
  lo.sort((a, b) => a - b); hi.sort((a, b) => a - b);
  const w = lo.length > 3 ? [Math.round(lo[Math.floor(lo.length * 0.1)] * 1e4) / 10, Math.round(hi[Math.floor(hi.length * 0.9)] * 1e4) / 10] : null; // 公尺
  return { co: co.map((p, i) => offsetPt(p, dirs[i], sm[i])), cover: n > 2 ? found / (n - 2) : 0, w };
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
  constructor(osm, corr, tnet, dem, grades) { this.osm = osm; this.corr = corr; this.tnet = tnet; this.dem = dem; this.grades = grades; this.stations = []; this.idx = new Map(); this.segs = []; this.segIdx = new Map(); this.adj = new Map(); this.lines = []; this.rc = new Map(); }
  addLine(name, sys, c, cd) { this.lines.push({ name, sys, c, cd: cd || lighten(c) }); return this.lines.length - 1; }
  addStation(key, name, pos, sys, tier) {
    let lng = +pos?.PositionLon, lat = +pos?.PositionLat;
    if (this.idx.has(key) || !isFinite(lng) || !isFinite(lat) || !lng) return;
    // TDX 捷運車站座標偶爾放錯站（安坑輕軌台北小城的座標其實在耕莘安康院區）：OSM 同名停車點聚在一起（400 公尺內）、
    // 而且離 TDX 座標 300 公尺以上（3 公里內）時，改用停車點的中心
    if (sys === 'mrt' && this.tnet?.stops) {
      const nm = this.tnet.norm(name), S = this.tnet.stops.filter(x => x.ty === 'm' && x.name === nm);
      if (S.length) { const c = [S.reduce((t, x) => t + x.p[0], 0) / S.length, S.reduce((t, x) => t + x.p[1], 0) / S.length], spread = Math.max(...S.map(x => km(x.p, c))), d = km([lng, lat], c);
        if (spread < 0.4 && d > 0.3 && d < 3) { (this.posFixed ||= []).push(`${name} ${Math.round(d * 1000)} 公尺`); lng = c[0]; lat = c[1]; } }
    }
    // 「臺北-環島」這類票務用站名和本站是同一個車站：併成同一站，免得列車在兩個站名之間亂切股道、跟停在本站的車重疊
    const m = /^(.+)-環島$/.exec(name), base = m && this.stations.findIndex(x => x.sys === sys && x.name === m[1]);
    if (base != null && base >= 0) { this.idx.set(key, base); return; }
    this.idx.set(key, this.stations.length);
    this.stations.push({ name, lng, lat, sys, tier });
  }
  // 站序裡的支線常被接在主線最後（例如 淡水 → 新北投），所以不能直接把相鄰兩站連起來：
  // 1. 相鄰兩站距離遠大於這條線一般站距的，視為斷開
  // 2. 斷開後剩下的幾段，各自用「距離最近的兩站」接回主線（新北投 → 北投、小碧潭 → 七張）
  lineEdges(ids, known = null) {
    const pt = i => [this.stations[i].lng, this.stations[i].lat];
    const gaps = ids.slice(1).map((b, j) => km(pt(ids[j]), pt(b)));
    const sorted = gaps.slice().sort((x, y) => x - y), med = sorted[Math.floor(sorted.length / 2)] || 0;
    const lim = Math.max(med * 4, med + 3);
    const par = new Map(ids.map(i => [i, i]));
    const find = i => { while (par.get(i) !== i) { par.set(i, par.get(par.get(i))); i = par.get(i); } return i; };
    const edges = [];
    // 已知相鄰關係（TDX 站間行駛時間）：其中一站有已知的鄰站、這一對卻不在裡面，就不直接相連（例如淡海輕軌站序 崁頂 後面接 台北海洋大學，實際是從濱海沙崙分岔）
    const deg = new Map(); if (known) for (const k of known) for (const x of k.split('-')) deg.set(+x, (deg.get(+x) || 0) + 1);
    const allowed = (a, b) => { const k = Math.min(a, b) + '-' + Math.max(a, b); if (known?.cut?.has(k)) return false; if (known?.partial) return true; return !known || !known.size || known.has(k) || (!deg.get(a) && !deg.get(b)); };
    gaps.forEach((g, j) => { if (g <= lim && allowed(ids[j], ids[j + 1])) { edges.push([ids[j], ids[j + 1]]); par.set(find(ids[j]), find(ids[j + 1])); } });
    for (;;) {
      const groups = new Map();
      for (const i of ids) { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(i); }
      if (groups.size <= 1) break;
      const main = [...groups.values()].sort((x, y) => y.length - x.length)[0], inMain = new Set(main);
      let best = null;
      // 支線接回主線：TDX 站間行駛時間裡真的相鄰的兩站優先（小碧潭接七張、三重國小接大橋頭），沒有才取距離最近的兩站
      for (const u of main) for (const v of ids) if (!inMain.has(v)) { const d = km(pt(u), pt(v)) - (known && known.has(Math.min(u, v) + '-' + Math.max(u, v)) ? 1000 : 0); if (!best || d < best[2]) best = [u, v, d]; }
      edges.push([best[0], best[1]]); par.set(find(best[1]), find(best[0]));
    }
    return edges;
  }
  addPath(keys, polys, ln, loop = false, known = null) {
    const P = polys.map(prepPoly);
    const ids = [...new Set(keys.map(k => this.idx.get(k)).filter(i => i != null))];
    const E = this.lineEdges(ids, known); if (loop && ids.length > 2) E.push([ids[ids.length - 1], ids[0]]); // 環狀線：最後一站接回第一站
    for (const [a, b] of E) {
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
      const seg = this.segs.length;
      this.segs.push({ a, b, l: ln, c: co, km: lengthOf(co) }); // 結構與貼合實際軌道在 finish() 處理
      this.segIdx.set(k, seg);
      for (const [u, v, sign] of [[a, b, 1], [b, a, -1]]) {
        if (!this.adj.has(u)) this.adj.set(u, []);
        this.adj.get(u).push({ to: v, s: sign * (seg + 1), w: this.segs[seg].km });
      }
    }
  }
  // 所有路段建好後：車站與路線移到實際軌道上，再判斷隧道／高架並壓縮
  finish() {
    const tyOf = ln => ({ tra: 'r', thsr: 'h', mrt: 'm' })[this.lines[ln].sys], corr = this.corr;
    let moved = 0, covered = 0, routed = 0, tried = 0;
    const side = ln => this.lines[ln].sys === 'mrt' ? -1 : 1; // 行車側：台鐵、高鐵靠左，捷運靠右
    this.diag = [];
    // 1. 每個路段貼合實際軌道（兩端也一起移）
    for (const s of this.segs) {
      let co = s.c.slice(); co[0] = [this.stations[s.a].lng, this.stations[s.a].lat]; co[co.length - 1] = [this.stations[s.b].lng, this.stations[s.b].lat];
      if (corr) { let r = snapLine(co, corr, tyOf(s.l), true); r = snapLine(densify(r.co, 0.02), corr, tyOf(s.l), true); co = r.co; s.o = r.cover >= 0.6 ? 1 : 0; s.w = r.w; covered += s.o; }
      s._co = co;
    }
    // 2. 車站位置 = 兩側路段貼合後端點的平均（不會再出現路線拐去車站又折回來的 V 字）
    if (corr) {
      const acc = new Map(), add = (n, p) => { if (!acc.has(n)) acc.set(n, []); acc.get(n).push(p); };
      for (const s of this.segs) if (s.o) { add(s.a, s._co[0]); add(s.b, s._co[s._co.length - 1]); }
      for (const [n, ps] of acc) { const st = this.stations[n], lng = ps.reduce((t, p) => t + p[0], 0) / ps.length, lat = ps.reduce((t, p) => t + p[1], 0) / ps.length;
        if (km([st.lng, st.lat], [lng, lat]) < 0.3) { st.lng = lng; st.lat = lat; moved++; } }
      for (const s of this.segs) { s._co[0] = [this.stations[s.a].lng, this.stations[s.a].lat]; s._co[s._co.length - 1] = [this.stations[s.b].lng, this.stations[s.b].lat]; }
    }
    // 3. 結構、實際軌道路徑、高度、壓縮
    const mkOpt = (r, ty) => {
      const pf = this.grades ? gradeProfile(r, this.grades, ty, this.dem) : profile(r, this.dem, ty), cmp = compress3(pf.co, pf.h, pf.G);
      return { c: cmp.co.map(p => [R5(p[0]), R5(p[1])]), h: cmp.h, g: cmp.idx.map(i => Math.round(pf.G[i])), full: pf, sk: r.sk, gk: r.gk, ss: r.ss, gs: r.gs, pref: r.pref, gside: r.gside, seq: r.seq, len: lengthOf(r.co) };
    };
    // 3a. 每個路段、每個方向找出候選股道路徑
    for (const s of this.segs) {
      const co = s._co, ty = tyOf(s.l), n = co.length;
      if (this.tnet) {
        // 車站附近的行進方向取約 150 公尺的範圍，避免路線在車站附近的小彎讓方向判斷出錯
        const idxAt = (from, back) => { let d = 0, i = from; while (back ? i > 0 : i < n - 1) { const j = back ? i - 1 : i + 1; d += km(co[i], co[j]); i = j; if (d > 0.15) break; } return i; };
        const hA = dirOf(co[0], co[idxAt(0, false)]), hB = dirOf(co[idxAt(n - 1, true)], co[n - 1]), neg = d => [-d[0], -d[1]];
        const maxKm = lengthOf(co) * 2.5 + 1.5, nm = this.stations[s.a].name + '-' + this.stations[s.b].name;
        // 每個方向找出所有可行的股道路徑（起訖車站各取前 3 條候選股道），派車時再替每一班車挑一條
        let avoid = null; // 回程避開去程用的股道（雙線各走一條）
        s.to = [[co[0], hA, co[n - 1], hB], [co[n - 1], neg(hB), co[0], neg(hA)]].map(([A, ha, B, hb], dir) => {
          tried++;
          // 先用停車點到停車點（參考軌島）；車站找不到停車點或走不通時，退回原本「車站附近的平行股道」做法
          const alt = ty === 'h' ? 'r' : ty === 'm' ? 'r' : null, sa = dir ? s.b : s.a, sb = dir ? s.a : s.b;
          const cand = (i, p) => { const l = this.tnet.stopCandidates(this.stations[i].name, p, ty, alt); return l.some(c => !c.alt) ? l.filter(c => !c.alt) : l; };
          const term = i => this.segs.filter(x => x.l === s.l && (x.a === i || x.b === i)).length <= 1; // 路線端點（終點站）
          let rs = this.tnet.stops?.length ? this.tnet.stationOptions(cand(sa, A), ha, cand(sb, B), hb, ty, side(s.l), maxKm, avoid, [term(sa), term(sb)]) : null;
          if (Array.isArray(rs)) this.byStops = (this.byStops || 0) + 1;
          else rs = this.tnet.routeOptions(A, ha, B, hb, ty, side(s.l), maxKm, 3, avoid);
          if (Array.isArray(rs)) avoid = new Set(rs[0].links);
          if (process.env.DBGSEG && nm.includes(process.env.DBGSEG)) console.log('DBGSEG', nm, 'dir', dir, 'A', cand(sa, A).map(c => c.key + '/L' + c.L).join(' '), 'B', cand(sb, B).map(c => c.key + '/L' + c.L).join(' '), 'h', ha.map(v => v.toFixed(2)), hb.map(v => v.toFixed(2)), 'maxKm', maxKm.toFixed(1), Array.isArray(rs) ? rs.slice(0, 12).map(r => r.sk + '>' + r.gk + ' [' + r.links.join(',') + '] p' + r.pref.toFixed(0)).join(' | ') : rs);
          if (!Array.isArray(rs)) { const r = rs; this.diag.push({ seg: nm, sys: this.lines[s.l].sys, line: this.lines[s.l].name, dir, fail: r ? r.fail : 'none', nA: r?.nA, nB: r?.nB, reachKm: r?.reach ? Math.round(r.reach * 100) / 100 : undefined, lenKm: Math.round(lengthOf(co) * 100) / 100, A: A.map(R5), B: B.map(R5) }); return null; }
          routed++; if (rs[0].relaxed) this.relaxed = (this.relaxed || 0) + 1;
          return rs.slice(0, Math.max(16, new Set(rs.map(r => r.sk + '>' + r.gk)).size + 4)).slice(0, 72).map(r => mkOpt(r, ty)); // 每組起訖停車點都留
        });
      }
    }
    // 3b. 前後接得上：列車從上一段進站停在哪一股，下一段就要有一條從同一股出發的路徑（直接穿過車站不換股），
    //     否則派車時只能在站內斜切到別的股道，看起來就是車子跑一跑跨到旁邊的軌道
    // 3b'. 下一站沒有任何已知停車點接得到時（例如淡海輕軌紅樹林只有一股有 OSM 停車點，另一股的車開過去就得斜切）：
    //      沿著自己這一股開到下一站，在下一站附近 150 公尺內同類型的股道上找一點當新的停車點
    const nearOnTrack = (p, ty) => { const T = this.tnet, KX_ = 111.32 * Math.cos(23.7 * Math.PI / 180), KY_ = 110.57, x = p[0] * KX_, y = p[1] * KY_, cx = Math.floor(x / 0.1), cy = Math.floor(y / 0.1), per = new Map();
      for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) for (const [L, , a, b, s0] of T.grid.get((cx + i) + ',' + (cy + j)) || []) {
        const lk = T.links[L]; if (lk.ty !== ty || lk.yard || lk.cross) continue;
        const ax = a[0] * KX_, ay = a[1] * KY_, dx = b[0] * KX_ - ax, dy = b[1] * KY_ - ay, L2 = dx * dx + dy * dy || 1e-12;
        const u = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2)), d = Math.hypot(ax + dx * u - x, ay + dy * u - y); if (d > 0.15) continue;
        const sv = Math.min(lk.len, s0 + Math.sqrt(L2) * u), old = per.get(L); if (!old || d < old.d) per.set(L, { L, s: sv, d }); }
      return [...per.values()]; };
    if (this.tnet) for (let pass = 0; pass < 2; pass++) {
      const endsAt = new Map(); // 車站 → 進站路徑的終點股道 [L, dir, s]
      for (const s of this.segs) if (s.to) s.to.forEach((os, d) => { const st = d === 0 ? s.b : s.a; for (const o of os || []) { const [L, dir] = o.seq[o.seq.length - 1]; if (!endsAt.has(st)) endsAt.set(st, new Map()); endsAt.get(st).set(o.gk, { L, dir, s: o.gs, key: o.gk }); } });
      let added = 0;
      for (const s of this.segs) if (s.to) s.to.forEach((os, d) => {
        if (!os || !os.length) return;
        const st = d === 0 ? s.a : s.b, ends = endsAt.get(st); if (!ends) return;
        const ty = tyOf(s.l), starts = new Set(os.map(o => o.sk)), goals = [...new Map(os.map(o => [o.gk, o])).values()].slice(0, 4);
        this.tnet.rty = ty; this.tnet.avoid = null; this.tnet.turn = undefined;
        let extra = 0;
        for (const e of ends.values()) {
          if (extra >= 4) break;
          const key = e.key; if (starts.has(key)) continue;
          // 終點股道沿行進方向延伸出去，才算「同一股繼續走」
          let best = null;
          for (const g of goals) { const [gL, gd] = g.seq[g.seq.length - 1]; const r = this.tnet.route1({ L: e.L, dir: e.dir, s: e.s }, { L: gL, dir: gd, s: g.gs }, g.len * 1.3 + 0.3); if (r && lengthOf(r.co) <= g.len * 1.15 + 0.1 && (!best || lengthOf(r.co) < lengthOf(best.co))) { r.sk = key; r.gk = g.gk; r.ss = e.s; r.gs = g.gs; r.pref = g.pref + 1; best = r; } }
          if (!best && goals.length && this.lines[s.l].sys === 'mrt') {
            const stB = d === 0 ? s.b : s.a, ref = goals[0], lim = ref.len * 1.15 + 0.1;
            for (const c of nearOnTrack([this.stations[stB].lng, this.stations[stB].lat], ty)) for (const dir of [1, -1]) {
              const r = this.tnet.route1({ L: e.L, dir: e.dir, s: e.s }, { L: c.L, dir, s: c.s }, ref.len * 1.3 + 0.3);
              if (r && lengthOf(r.co) <= lim && (!best || lengthOf(r.co) < lengthOf(best.co))) { r.sk = key; r.gk = 'S' + c.L + ':' + c.s.toFixed(4) + ':' + dir; r.ss = e.s; r.gs = c.s; r.pref = ref.pref + 50; best = r; }
            }
            if (best) this.newStops = (this.newStops || 0) + 1;
          }
          if (best) { os.push(mkOpt(best, ty)); starts.add(key); extra++; added++; }
          else if (/淡海/.test(this.lines[s.l].name) && (this.contDiag ||= []).length < 300) this.contDiag.push({ st: this.stations[st].name, seg: this.stations[s.a].name + '-' + this.stations[s.b].name, d, key, L: e.L, dir: e.dir, s: +e.s.toFixed(4), goals: goals.map(g => g.gk + '@L' + g.seq[g.seq.length - 1][0]), starts: [...starts] });
        }
      });
      this.contAdded = (this.contAdded || 0) + added;
    }
    // 3c. 結構、高度、壓縮
    for (const s of this.segs) {
      const co = s._co; delete s._co;
      const ty = tyOf(s.l), zs = assignStructure(co, this.osm, ty), n = co.length;
      if (this.tnet && s.to) {
        this.options = (this.options || 0) + (s.to[0]?.length || 0) + (s.to[1]?.length || 0);
        s.tp = [s.to[0]?.[0] || null, s.to[1]?.[0] || null];
        if (s.tp[0] && s.tp[1]) { // 統計：兩個方向有一半以上走在同一條軌道上（多半是單線區間）
          const f = s.tp[0].c, b = s.tp[1].c, near = p => b.some(q => km(p, q) < 0.002); let same = 0; for (const p of f) if (near(p)) same++;
          if (same > f.length / 2) this.sameTrack = (this.sameTrack || 0) + 1;
        }
        if (!s.tp[0] && !s.tp[1]) s.tp = null;
      }
      let hz = null;
      if (s.tp) {
        // 路線中心線的高度：取兩個方向實際軌道路徑在附近的平均
        hz = co.map(p => { let t = 0, c = 0; for (const tp of s.tp) { if (!tp) continue; let bd = 0.015, bh = null; for (let i = 0; i < tp.full.co.length; i++) { const d = km(p, tp.full.co[i]); if (d < bd) { bd = d; bh = tp.full.h[i]; } } if (bh != null) { t += bh; c++; } } return c ? t / c : null; });
        let last = -1; for (let i = 0; i < hz.length; i++) if (hz[i] != null) { for (let j = last + 1; j < i; j++) hz[j] = last < 0 ? hz[i] : hz[last] + (hz[i] - hz[last]) * (j - last) / (i - last); last = i; }
        if (last < 0) hz = null; else for (let j = last + 1; j < hz.length; j++) hz[j] = hz[last];
        for (const os of s.to || []) for (const tp of os || []) delete tp.full;
      }
      // 沒有實際軌道路徑的路段：用同一套高度模型直接算路線中心線，讓橋面、軌道、列車的高度一致
      if (!hz && this.grades) {
        // 沒有實際路徑：路線中心線附近 25 公尺內有同類型的軌道，就用那條軌道的高度
        const got = co.map((p, i) => { const q = co[Math.min(n - 1, i + 1)], o = co[Math.max(0, i - 1)], d = dirOf(o, q); const r = this.grades.heightAt(p, [d[0], d[1]], ty, 25); return r ? r.h - r.g : null; });
        if (got.filter(v => v != null).length > n * 0.6) { let last = -1; hz = got.slice(); for (let i = 0; i < n; i++) if (hz[i] != null) { for (let j = last + 1; j < i; j++) hz[j] = last < 0 ? hz[i] : hz[last] + (hz[i] - hz[last]) * (j - last) / (i - last); last = i; } for (let j = last + 1; j < n; j++) hz[j] = hz[last]; }
      }
      if (!hz && this.dem) { const pf = profile({ co, st: zs.split(''), layer: co.map(() => 0) }, this.dem, ty); hz = pf.orig.map(i => pf.h[i]); }
      if (hz) {
        // 依結構分段壓縮，保留結構變換的位置
        const oc = [], oz = [], oh = []; let st0 = 0;
        for (let i = 1; i <= co.length; i++) { if (i < co.length && zs[i] === zs[st0]) continue; const part = compress3(co.slice(st0, i), hz.slice(st0, i)); for (let j = 0; j < part.co.length; j++) { oc.push(part.co[j]); oz.push(zs[st0]); oh.push(Math.round(part.h[j] * 10) / 10); } st0 = i; }
        s.c = oc; s.z = oz.join(''); s.hz = oh;
      } else { const [cc, zz] = compress(co, zs); s.c = cc; s.z = zz; }
    }
    // 4. 每個車站一個軌道高度（兩側路徑在車站端點的平均），讓列車經過車站時不會上下跳
    const nh = new Map(), addh = (n, h) => { if (!nh.has(n)) nh.set(n, []); nh.get(n).push(h); };
    for (const s of this.segs) if (s.tp) { const [f, b] = s.tp; if (f) { addh(s.a, f.h[0]); addh(s.b, f.h[f.h.length - 1]); } if (b) { addh(s.b, b.h[0]); addh(s.a, b.h[b.h.length - 1]); } }
    const H = n => { const l = nh.get(n); return l ? l.reduce((t, v) => t + v, 0) / l.length : null; };
    // 兩端接到車站高度：差距越大，漸變距離越長（坡度約 3.5%，至少 300 公尺，最多半段路長），不會在車站突然上下跳
    const blendEnds = (co, h, h0, h1, gg) => {
      const cum = [0]; for (let i = 1; i < co.length; i++) cum.push(cum[i - 1] + km(co[i - 1], co[i]) * 1000);
      const L = cum[cum.length - 1] || 1, C = co.slice(), Hh = h.slice(), Cu = cum.slice(), Gg = gg ? gg.slice() : null;
      const D0 = h0 == null ? 0 : Math.min(L / 2, Math.max(300, Math.abs(h0 - h[0]) / 0.035)), D1 = h1 == null ? 0 : Math.min(L / 2, Math.max(300, Math.abs(h1 - h[h.length - 1]) / 0.035));
      // 在漸變結束的位置補一個頂點，壓縮過的長直線段才不會整段跟著斜
      for (const at of [D0, L - D1]) { if (at <= 0 || at >= L) continue; const i = Cu.findIndex(c => c >= at); if (i <= 0 || Math.abs(Cu[i] - at) < 5 || Math.abs(Cu[i - 1] - at) < 5) continue;
        const t = (at - Cu[i - 1]) / (Cu[i] - Cu[i - 1]); C.splice(i, 0, [R5(C[i - 1][0] + (C[i][0] - C[i - 1][0]) * t), R5(C[i - 1][1] + (C[i][1] - C[i - 1][1]) * t)]); Hh.splice(i, 0, Hh[i - 1] + (Hh[i] - Hh[i - 1]) * t); if (Gg) Gg.splice(i, 0, Math.round(Gg[i - 1] + (Gg[i] - Gg[i - 1]) * t)); Cu.splice(i, 0, at); }
      const e0 = h0 == null ? 0 : h0 - Hh[0], e1 = h1 == null ? 0 : h1 - Hh[Hh.length - 1], sm = t => t * t * (3 - 2 * t);
      return { c: C, g: Gg, h: Hh.map((v, i) => Math.round((v + (D0 ? e0 * sm(Math.max(0, 1 - Cu[i] / D0)) : 0) + (D1 ? e1 * sm(Math.max(0, 1 - (L - Cu[i]) / D1)) : 0)) * 10) / 10) };
    };
    // 有軌道海拔求解時，列車路徑的高度直接取自求解（和軌道同一份），不再另外調整
    for (const s of this.segs) if (s.tp && !this.grades) {
      const [f, b] = s.tp, ha = H(s.a), hb = H(s.b);
      if (f) { const r = blendEnds(f.c, f.h, ha, hb, f.g); f.c = r.c; f.h = r.h; if (r.g) f.g = r.g; }
      if (b) { const r = blendEnds(b.c, b.h, hb, ha, b.g); b.c = r.c; b.h = r.h; if (r.g) b.g = r.g; }
      if (s.hz) { // 路線中心線也一起接到車站高度（不補頂點，只改高度）
        const r = blendEnds(s.c, s.hz, ha, hb), cum = [0]; for (let i = 1; i < r.c.length; i++) cum.push(cum[i - 1] + km(r.c[i - 1], r.c[i]));
        const c0 = [0]; for (let i = 1; i < s.c.length; i++) c0.push(c0[i - 1] + km(s.c[i - 1], s.c[i]));
        s.hz = c0.map(x => { let j = 1; while (j < cum.length - 1 && cum[j] < x) j++; const t = (x - cum[j - 1]) / ((cum[j] - cum[j - 1]) || 1); return Math.round((r.h[j - 1] + (r.h[j] - r.h[j - 1]) * Math.max(0, Math.min(1, t))) * 10) / 10; });
      }
    }
    let shortFixed = 0;
    for (const s of this.segs) {
      if (s.tp) continue;
      const A = [this.stations[s.a].lng, this.stations[s.a].lat], B = [this.stations[s.b].lng, this.stations[s.b].lat], L = lengthOf(s.c);
      const ha = H(s.a), hb = H(s.b);
      if (L < 0.1 && (ha != null || hb != null)) {
        // 很短的路段（例如「臺北」和「臺北-環島」這種同一位置的兩個站名）：直接用兩端車站的高度連成一條路徑
        const a = ha ?? hb, b = hb ?? ha;
        const ga = Math.round((this.dem && this.dem.elev(A[0], A[1])) ?? 0), gb = Math.round((this.dem && this.dem.elev(B[0], B[1])) ?? 0);
        s.tp = [{ c: [A.map(R5), B.map(R5)], h: [a, b], g: [ga, gb] }, { c: [B.map(R5), A.map(R5)], h: [b, a], g: [gb, ga] }];
        const cum = [0]; for (let i = 1; i < s.c.length; i++) cum.push(cum[i - 1] + km(s.c[i - 1], s.c[i]));
        s.hz = s.c.map((_, i) => Math.round((a + (b - a) * (L ? cum[i] / L : 0)) * 10) / 10);
        s.z = s.hz.map(h => h < -2 ? 'u' : h > 2 ? 'e' : 'g').join(''); shortFixed++;
      } else if (s.hz) {
        // 沒有實際路徑的路段：兩端 300 公尺內逐漸接到車站的軌道高度
        const cum = [0]; for (let i = 1; i < s.c.length; i++) cum.push(cum[i - 1] + km(s.c[i - 1], s.c[i]));
        const h0 = s.hz[0], h1 = s.hz[s.hz.length - 1];
        s.hz = s.hz.map((h, i) => { const wa = ha != null ? Math.max(0, 1 - cum[i] / 0.3) : 0, wb = hb != null ? Math.max(0, 1 - (L - cum[i]) / 0.3) : 0;
          return Math.round((h + (ha != null ? (ha - h0) * wa : 0) + (hb != null ? (hb - h1) * wb : 0)) * 10) / 10; });
      }
    }
    this.shortFixed = shortFixed;
    return { moved, covered, routed, tried };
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
  NTMC: { Y: '#fedb00', LB: '#7ec8e3' }, NTALRT: { K: '#c3b091' },
};
const normColor = (c, op, lineId) => {
  if (typeof c === 'string' && /^#?[0-9a-f]{6}$/i.test(c.trim())) return '#' + c.trim().replace('#', '').toLowerCase();
  return METRO_COL[op]?.[lineId] || METRO_COL[op]?.[String(lineId).replace(/\d+$/, '')] || '#7a7a7a';
};

function normalize(raw, dem, grades) {
  const osm = raw['osm-rail']?.length ? raw['osm-rail'] : null;
  const tnet = osm && osm.some(w => w[5]) ? new TrackNet(osm) : null;
  TNET_FOR_UNION = tnet;
  if (tnet && RI_TRACKS?.stops) tnet.setStops(RI_TRACKS.stops); // 車站候選停車點：OSM railway=stop 節點
  const net = new Net(osm ? new OsmIndex(osm) : null, osm ? new CorridorIndex(osm) : null, tnet, dem, grades), warn = [];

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
    // 桃園機捷（和高雄輕軌）的站名在 TDX 裡多了「站」字（例如「三重站」），去掉；「台北車站」「高鐵桃園站」這種本來就有站字的保留
    const stName = s => { const n = zh(s.StationName).trim(); return ['TYMC', 'KLRT'].includes(op) && /站$/.test(n) && !/車站$|^高鐵.+站$/.test(n) ? n.slice(0, -1) : n; };
    for (const s of arr(raw[`metro-${op}-station`], 'Stations')) net.addStation(pre + s.StationID, stName(s), s.StationPosition, 'mrt', 3);
    const lineInfo = new Map(arr(raw[`metro-${op}-line`], 'Lines').map(l => [l.LineID, l]));
    const shapes = groupShapes(arr(raw[`metro-${op}-shape`], 'Shapes'));
    const lineIdx = id => {
      const k = op + ':' + id;
      if (!metroLn.has(k)) { const L = lineInfo.get(id); metroLn.set(k, net.addLine(`${OPN[op] || op} ${zh(L?.LineName) || id}`, 'mrt', normColor(L?.LineColor, op, id))); }
      return metroLn.get(k);
    };
    // TDX 站間行駛時間裡相鄰的兩站（起訖矩陣的系統不算）；淡海輕軌沒有站間資料：藍海線在濱海沙崙（V09）分岔到台北海洋大學（V26）
    // known：TDX 站間資料裡完整的相鄰關係；淡海輕軌沒有站間資料，只手動修一處：站序裡 崁頂 後面接 台北海洋大學 不相連，台北海洋大學 從濱海沙崙分岔（用站名比對，TDX 站碼不固定）
    const ofOp = nm => { for (const [k, i] of net.idx) if (k.startsWith(pre) && net.stations[i].name === nm) return i; return null; };
    const known = new Set(), pk = (x, y) => { const a = ofOp(x), b = ofOp(y); return a != null && b != null ? Math.min(a, b) + '-' + Math.max(a, b) : null; };
    const FIX = { NTDLRT: { cut: [['崁頂', '台北海洋大學']], add: [['濱海沙崙', '台北海洋大學']] } }[op];
    if (FIX) { known.partial = true; known.cut = new Set(FIX.cut.map(x => pk(...x))); for (const x of FIX.add) known.add(pk(...x)); } for (const r of arr(raw[`metro-${op}-s2s`], 'S2STravelTimes')) { const all = r.TravelTimes || [];
      if (all.filter((x, i) => i && x.FromStationID === all[i - 1].FromStationID).length > all.length / 3) continue;
      for (const x of all) { const a = net.idx.get(pre + x.FromStationID), b = net.idx.get(pre + x.ToStationID); if (a != null && b != null && a !== b) known.add(Math.min(a, b) + '-' + Math.max(a, b)); } }
    for (const sol of arr(raw[`metro-${op}-stationofline`], 'StationOfLines'))
      net.addPath([...(sol.Stations || [])].sort(bySeq).map(s => pre + s.StationID), shapes.get(sol.LineID) || [], lineIdx(sol.LineID), op === 'KLRT' && sol.LineID === 'C', known); // 高雄環狀輕軌是一整圈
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
      if (s.length && s[s.length - 1][0] === i) { s[s.length - 1][2] = Math.max(s[s.length - 1][2], R1(dep)); last = dep; continue; } // 同一站的兩個站名：合併停靠時間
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
  const onToday = sd => sd && (sd[dow] === true || +sd[dow] === 1);
  // 有各站時刻表的系統（淡海輕軌、安坑輕軌、高雄輕軌）：直接用實際時刻重建每一班車
  // 同一條路線、同一方向、同一終點的各站時刻表，第 k 班就是每一站的第 k 個發車時刻；車站順序依各站平均比起點晚多久排
  const ttTrips = (op, pre, lineIdx, recs) => {
    let today = recs.filter(r => onToday(r.ServiceDay)); if (!today.length) today = recs.filter(r => onToday({ ...r.ServiceDay, [dow]: r.ServiceDay?.Monday }));
    const groups = new Map();
    for (const r of today) { const dest = r.DestinationStaionID ?? r.DestinationStationID, k = [r.RouteID, r.LineID, r.Direction, dest].join('|');
      if (!groups.has(k)) groups.set(k, { r, dest, st: new Map() });
      const ts = (r.Timetables || []).map(x => hm(x.DepartureTime ?? x.ArrivalTime)).filter(t => t != null).map(t => t < 180 ? t + 1440 : t).sort((a, b) => a - b);
      const G = groups.get(k).st; G.set(r.StationID, (G.get(r.StationID) || []).concat(ts).sort((a, b) => a - b)); }
    let made = 0, short = 0; const lines = new Set(); lines.served = new Set();
    const sol = new Map(arr(raw[`metro-${op}-stationofline`], 'StationOfLines').map(l => [l.LineID, [...(l.Stations || [])].sort(bySeq).map(x => x.StationID)]));
    // 沿路網從 a 到 b 經過的車站（net 的站號）與每段長度（公里）
    const along = (a, b) => { const ia = net.idx.get(pre + a), ib = net.idx.get(pre + b); if (ia == null || ib == null || ia === ib) return null;
      const r = net.route(ia, ib); if (!r || !r.length) return null; const out = [[ia, 0]]; for (const sg of r) { const g = net.segs[Math.abs(sg) - 1]; out.push([sg > 0 ? g.b : g.a, g.km || 0]); } return out; };
    for (const { r, dest, st } of groups.values()) {
      if (st.size < 2) continue;
      const LOOP = op === 'KLRT'; // 只有高雄環狀輕軌是環線
      if (!LOOP && dest && st.has(dest)) st.delete(dest); // 直線路線：終點站本身的時刻（到站或折返）不算這一組的發車
      if (st.size < 2) continue;
      const byIdx = new Map([...st.keys()].map(id => [net.idx.get(pre + id), id]));
      // 車站順序：往終點走的那一組，取離終點最遠的一站當起點，順著路網走到終點；
      // 環狀線（終點就是起點、而且自己也有發車）：用路線的站序，兩個方向都試，取接得起來比較多的
      const cands = [];
      if (!LOOP && dest) {
        let best = null; for (const id of st.keys()) { const p = along(id, dest); if (p && (!best || p.reduce((t, x) => t + x[1], 0) > best.reduce((t, x) => t + x[1], 0))) best = p; }
        if (best) cands.push(best);
      } else {
        const L = (sol.get(r.LineID) || []).filter(id => net.idx.has(pre + id)), o = dest && st.has(dest) ? dest : L[0], k = L.indexOf(o);
        if (k >= 0) for (const seq of [[...L.slice(k), ...L.slice(0, k)], [o, ...L.slice(0, k).reverse(), ...L.slice(k + 1).reverse()]]) {
          const out = [[net.idx.get(pre + seq[0]), 0]]; for (let j = 1; j < seq.length; j++) { const p = along(seq[j - 1], seq[j]); out.push([net.idx.get(pre + seq[j]), p ? p.reduce((t, x) => t + x[1], 0) : 1]); }
          out.loop = true; cands.push(out); }
      }
      let pick = null;
      for (const path of cands) {
        // 只留有發車時刻的站；預估站間時間：輕軌平均約 20 公里／時（每公里 3 分）加停站
        const order = []; let km = 0; for (const [ix, d] of path) { km += d; if (byIdx.has(ix)) { order.push([byIdx.get(ix), km]); km = 0; } }
        if (order.length < 2) continue;
        const res = []; let ok = 0; const used = new Map(order.map(([id]) => [id, new Set()]));
        const walk = (j0, t0) => {
          const stops = [{ key: pre + order[j0][0], t: t0 }]; used.get(order[j0][0]).add(t0); let t = t0, miss = 0, exp = 0;
          for (let j = j0 + 1; j < order.length && miss < 2; j++) {
            exp += order[j][1] * 3 + 0.5;
            const [id] = order[j], U = used.get(id), n = st.get(id).find(x => x >= t && !U.has(x) && x - t <= exp * 1.6 + 2);
            if (n == null) { miss++; continue; }
            U.add(n); stops.push({ key: pre + id, t: n }); t = n; miss = 0; exp = 0;
          }
          if (stops.length >= 2) { ok += stops.length; res.push(stops); }
        };
        order.forEach(([id], j) => { if (j < order.length - 1) for (const t of st.get(id)) if (!used.get(id).has(t)) walk(j, t); });
        if (!pick || ok > pick.ok) pick = { ok, res, order, loop: !!path.loop };
      }
      if (!pick) continue;
      const lastId = pick.order[pick.order.length - 1][0];
      for (const stops of pick.res) {
        if (stops.length < 3 && stops[0].key !== pre + pick.order[0][0]) { short++; continue; } // 中途冒出來只跑一站的零碎時刻：多半是對不上的資料，不畫
        if (dest && !st.has(dest) && stops[stops.length - 1].key === pre + lastId && net.idx.has(pre + dest)) stops.push({ key: pre + dest, t: stops[stops.length - 1].t + 2 });
        if (pick.loop && stops.length > 2 && stops[stops.length - 1].key === pre + lastId && stops[0].key !== pre + pick.order[0][0]) {} // 中途出發的車不繞回起點
        else if (pick.loop && stops.length > 2 && stops[stops.length - 1].key === pre + lastId) stops.push({ key: pre + pick.order[0][0], t: stops[stops.length - 1].t + 2 }); // 環狀線：最後一站開回起點
        // 淡海輕軌：經過台北海洋大學、沙崙、淡水漁人碼頭的是藍海線，其餘是綠山線
        const kind = op === 'NTDLRT' ? (stops.some(x => /台北海洋大學|沙崙$|漁人碼頭/.test(net.stations[net.idx.get(x.key)]?.name || '') && !/濱海沙崙/.test(net.stations[net.idx.get(x.key)]?.name || '')) ? '藍海線' : '綠山線') : '捷運';
        mkTrip('mrt', kind, null, +r.Direction || 0, '', lineIdx(r.LineID), 0, stops.map((x, j) => ({ key: x.key, arr: j ? x.t - 0.3 : x.t, dep: x.t })));
        made++; lines.add(r.LineID); for (const x of stops) lines.served.add(x.key);
      }
    }
    console.log(`  ${op} 依各站時刻表重建 ${made} 班（路線 ${[...lines].join('、')}，${groups.size} 組路線方向${short ? `，${short} 段零碎時刻略過` : ''}）`);
    return lines;
  };
  for (const op of METRO) {
    const pre = `mrt:${op}:`, lineIdx = raw[`_lineIdx_${op}`];
    const stt = arr(raw[`metro-${op}-stationtimetable`], 'StationTimeTables');
    const ttLines = stt.length ? ttTrips(op, pre, lineIdx, stt) : new Set(); // 有各站時刻表的路線，不再用班距推算
    const freq = arr(raw[`metro-${op}-frequency`], 'Frequencies');
    const routes = [];
    const lineOrder = new Map(arr(raw[`metro-${op}-stationofline`], 'StationOfLines').map(l => [l.LineID, [...(l.Stations || [])].sort(bySeq).map(x => x.StationID)]));
    // 一筆 S2S 的 TravelTimes 可能把好幾條路線（普通車、直達車、兩個方向）接在一起（桃園機捷、高雄輕軌）：
    // 照原本順序走，上一段的終點不是下一段的起點、或車站重複出現，就切成另一條路線；完全一樣的路線只留一條
    const rkeys = new Set();
    for (const r of arr(raw[`metro-${op}-s2s`], 'S2STravelTimes')) {
      const all = r.TravelTimes || []; if (!all.length) continue;
      // 起訖矩陣（桃園機捷、高雄輕軌）：每一筆是「從某站到某站」的累計行駛時間，不是相鄰兩站
      // 每個方向挑往那個方向資料最多的車站當起點，照路線順序排出這個車種停靠的車站
      if (all.filter((x, i) => i && x.FromStationID === all[i - 1].FromStationID).length > all.length / 3) {
        const order = lineOrder.get(r.LineID) || [], pos = id => order.indexOf(id), froms = [...new Set(all.map(x => x.FromStationID))].filter(id => pos(id) >= 0);
        for (const sg of [1, -1]) {
          const toward = f => all.filter(x => x.FromStationID === f && pos(x.ToStationID) >= 0 && Math.sign(pos(x.ToStationID) - pos(f)) === sg);
          let o = null, oc = 0; for (const f of froms) { const c = toward(f).length; if (c > oc || (c && c === oc && (pos(f) - pos(o)) * sg < 0)) { o = f; oc = c; } }
          if (!o) continue;
          const stops = [{ key: pre + o, a: 0, d: 0 }];
          for (const x of toward(o).sort((a, b) => (pos(a.ToStationID) - pos(b.ToStationID)) * sg)) { const a = (+x.RunTime || 0) / 60; if (a < stops[stops.length - 1].d) continue; stops.push({ key: pre + x.ToStationID, a, d: a + Math.min(1, (+x.StopTime || 0) / 60) }); }
          stops[stops.length - 1].d = stops[stops.length - 1].a;
          const rk = stops.map(s => s.key).join('>'); if (stops.length < 2 || rkeys.has(rk)) continue; rkeys.add(rk);
          routes.push({ r, stops, dir: sg > 0 ? 0 : 1, tt: r.TrainType });
        }
        continue;
      }
      const chains = []; let cur = null;
      for (const x of all) {
        if (!cur || x.FromStationID !== cur[cur.length - 1].ToStationID || cur.some(y => y.FromStationID === x.ToStationID)) chains.push(cur = []);
        cur.push(x);
      }
      for (const tts of chains) {
        let t = 0; const stops = [{ key: pre + tts[0].FromStationID, a: 0, d: 0 }];
        for (const x of tts) { t += (+x.RunTime || 0) / 60; const a = t; t += (+x.StopTime || 0) / 60; stops.push({ key: pre + x.ToStationID, a, d: t }); }
        stops[stops.length - 1].d = stops[stops.length - 1].a;
        const rk = stops.map(s => s.key).join('>'); if (rkeys.has(rk)) continue; rkeys.add(rk);
        routes.push({ r, stops, dir: 0, tt: r.TrainType });
      }
    }
    if (routes.length) console.log(`  ${op} 路線：${routes.map(x => `${net.stations[net.idx.get(x.stops[0].key)]?.name}→${net.stations[net.idx.get(x.stops[x.stops.length - 1].key)]?.name} ${x.stops.length} 站 ${Math.round(x.stops[x.stops.length - 1].a)} 分${x.tt != null ? '（車種 ' + x.tt + '）' : ''}`).join('、')}`);
    const keyOf = st => st.map(s => s.key).join('>'), seen = new Set(routes.map(x => keyOf(x.stops)));
    for (const x of [...routes]) {
      const T = x.stops[x.stops.length - 1].d;
      const rev = x.stops.slice().reverse().map(s => ({ key: s.key, a: T - s.d, d: T - s.a }));
      rev[rev.length - 1].d = rev[rev.length - 1].a;
      if (!seen.has(keyOf(rev))) { routes.push({ r: x.r, stops: rev, dir: 1 }); seen.add(keyOf(rev)); }
    }
    // 機場捷運：中間有跳過車站的是直達車，其餘是普通車（只開一段的區間車也算普通車）
    const full = new Map(); for (const x of routes) if (!full.has(x.r.LineID) || x.stops.length > full.get(x.r.LineID).length) full.set(x.r.LineID, x.stops.map(s => s.key));
    const skips = x => { const F = full.get(x.r.LineID), I = x.stops.map(s => F.indexOf(s.key)); return I.some((v, j) => j && v >= 0 && I[j - 1] >= 0 && Math.abs(v - I[j - 1]) > 1); };
    const kindOf = x => op === 'TYMC' ? (x.tt === 2 || (x.tt == null && skips(x)) ? '直達車' : '普通車') : '捷運';
    // 同一條線、同一方向有好幾種停站模式（板南線往頂埔／亞東醫院、機捷普通車／直達車、中和新蘆線迴龍／蘆洲）：
    // 班距推算出來的發車時刻會全部擠在同一分鐘，兩列車同時從同一個月台出發，只好一列走到對向的股道、一路逆向開到底。
    // 改成錯開：在兩種模式第一個共同經過的車站，第 k 種比第一種晚 k／m 個班距
    const grp = new Map(); for (const x of routes) { const k = x.r.LineID + '|' + x.dir; if (!grp.has(k)) grp.set(k, []); grp.get(k).push(x); }
    for (const G of grp.values()) { G.sort((a, b) => b.stops.length - a.stops.length); const ref = G[0], m = G.length;
      G.forEach((x, k) => { x.phase = k / m; x.lag = 0; if (!k) return; const sh = x.stops.find(s => ref.stops.some(t => t.key === s.key)); if (sh) x.lag = sh.a - ref.stops.find(t => t.key === sh.key).a; }); }
    // 單線區間的穿梭支線（台北捷運小碧潭支線，七張～小碧潭只有一股）：同一列車來回跑，
    // 往小碧潭到站後折返 1.5 分鐘開回七張，下一班要等它回來才能發車（班距至少一個來回）
    const shuttleEnd = new Set(['小碧潭']), nameOf = k => net.stations[net.idx.get(k)]?.name;
    const isShuttle = x => x.stops.length === 2 && (shuttleEnd.has(nameOf(x.stops[1].key)) || shuttleEnd.has(nameOf(x.stops[0].key)));
    for (const x of routes) {
      if (ttLines.has(x.r.LineID) && x.stops.every(s => ttLines.served.has(s.key))) continue; // 時刻表已經涵蓋這條路線的每一站（小碧潭支線時刻表沒有，照班距推算成穿梭車）
      if (isShuttle(x) && shuttleEnd.has(nameOf(x.stops[0].key))) continue; // 回程跟著去程一起排
      const cand = freq.filter(f => f.RouteID === x.r.RouteID); const fs = cand.length ? cand : freq.filter(f => f.LineID === x.r.LineID);
      const f = fs.find(f => f.ServiceDay && +f.ServiceDay[dow] === 1) || fs[0];
      const hw = (f?.Headways || []).map(h => ({ s: hm(h.StartTime), e: hm(h.EndTime), step: Math.max(2, ((+h.MinHeadwayMins || 0) + (+h.MaxHeadwayMins || +h.MinHeadwayMins || 6)) / 2) })).filter(h => h.s != null && h.e != null);
      if (!hw.length) { const ot = f?.OperationTime; hw.push({ s: hm(ot?.StartTime) ?? 360, e: hm(ot?.EndTime) ?? 1440, step: 6 }); warn.push(`${op} ${x.r.RouteID || x.r.LineID} 沒有班距資料，以 6 分鐘推算`); }
      // 各時段的班距可能重疊（全天一段、尖峰另一段更密）：合成一條連續的發車序列，任何時刻用涵蓋那一刻的時段裡最短的班距，
      // 不會在時段交界兩列車幾秒內接連發車，也不會漏掉尖峰加密的班次
      const W = hw.map(h => ({ s: h.s, e: h.e <= h.s ? h.e + 1440 : h.e, step: h.step })).sort((a, b) => a.s - b.s);
      const stepAt = t => { let m = Infinity; for (const w of W) if (w.s <= t + 1e-9 && t < w.e - 1e-9) m = Math.min(m, w.step); return m; };
      const offOf = step => (((x.phase || 0) * step - (x.lag || 0)) % step + step) % step;
      let t0 = W.length ? W[0].s + offOf(W[0].step) : Infinity; const END = Math.max(...W.map(w => w.e));
      for (let guard = 0; t0 < END && guard < 2000; guard++) {
        let st = stepAt(t0);
        if (isFinite(st) && isShuttle(x)) { const T1 = x.stops[1].a, turn = 1.5; st = Math.max(st, 2 * T1 + 2 * turn);
          mkTrip('mrt', kindOf(x), null, 1 - x.dir, '', lineIdx(x.r.LineID), 0, [{ key: x.stops[1].key, arr: t0 + T1 + turn, dep: t0 + T1 + turn }, { key: x.stops[0].key, arr: t0 + 2 * T1 + turn, dep: t0 + 2 * T1 + turn }]); }
        if (!isFinite(st)) { const nx = W.find(w => w.s > t0); if (!nx) break; t0 = nx.s + offOf(nx.step); continue; } // 兩個時段中間沒有班距資料：跳到下一個時段
        mkTrip('mrt', kindOf(x), null, x.dir, '', lineIdx(x.r.LineID), 0, x.stops.map(s => ({ key: s.key, arr: t0 + s.a, dep: t0 + s.d })));
        t0 += st;
      }
    }
  }

  const counts = { tra: 0, thsr: 0, mrt: 0 }; for (const t of trips) counts[t.y]++;
  const fin = net.finish();
  fin.dispatch = dispatch(net, trips, paths);
  return { net, trips, paths, counts, noPath, warn, fin };
}

// 派車：替每一班車在每一段挑一條股道路徑（s.to 裡的其中一條）
//  · 前後兩段要接在同一條股道上（上一段的終點股道＝下一段的起點股道），列車進出站不會橫跳
//  · 依出發時間先後排，避開已經排好的車：同一時間同一段軌道上不能有對向列車、停靠中的股道不能有別的車進來或停靠
//  · 其餘偏好：照行車方向靠邊、少走道岔
// 只是依時刻表推估的合理安排，不是實際的運轉計畫
// 做法（參考軌島的派軌：整列車身佔用＋道岔接續＋待避）：
//  1. 時間模型和網頁畫車完全一樣：站與站之間依車型加減速（prof），算出車頭到達路徑上每一點的時刻
//  2. 佔用資源：每條股道切成 100 公尺一格，整列車身（車長一半＋餘裕）壓到這一格的時段就算佔用，不分方向
//  3. 接續：上一段停在哪一股、下一段就從那一股出發（gk === sk），沒有就盡量少換
//  4. 一班一班依出發時刻排：每段挑不衝突的股道；怎麼挑都會撞到時，在前一個停靠站延後發車（待避，最多 10 分鐘）
const DYN = { thsr: [.72, .9], emu3000: [.75, .8], puyuma: [.8, .85], taroko: [.8, .85], pp: [.5, .7], tze: [.6, .75], chu: [.35, .6], fu: [.35, .6], local: [.9, .9], mrt: [1, 1], wenhu: [1, 1.1], circ: [1, 1], krtc: [1, 1], lrt: [.9, 1], tymc: [.9, 1], tmrt: [1, 1], sanying: [1, 1] };
function trainType(T, lineName) {
  if (T.y === 'thsr') return 'thsr';
  if (T.y === 'tra') { const v = T.v || T.k || ''; return /3000/.test(v) ? 'emu3000' : /普悠瑪/.test(v) ? 'puyuma' : /太魯閣/.test(v) ? 'taroko' : /推拉/.test(v) ? 'pp' : /自強/.test(v) ? 'tze' : /莒光/.test(v) ? 'chu' : /復興/.test(v) ? 'fu' : 'local'; }
  return /文湖/.test(lineName) ? 'wenhu' : /輕軌/.test(lineName) ? 'lrt' : /環狀/.test(lineName) ? 'circ' : /三鶯/.test(lineName) ? 'sanying' : /機場/.test(lineName) ? 'tymc' : /台中|臺中/.test(lineName) ? 'tmrt' : /高雄/.test(lineName) ? 'krtc' : 'mrt';
}
// 和網頁 prof() 同一條公式：行駛 t 秒後走了全程的幾成
function profFrac(ty, D, Ts, t) {
  if (D <= 0 || Ts <= 0) return 1;
  const [a, b] = DYN[ty] || [.8, .8], k = (1 / a + 1 / b) / 2, disc = Ts * Ts - 4 * k * D;
  if (disc < 0) { const f = Math.max(0, Math.min(1, t / Ts)); return f * f * (3 - 2 * f); }
  const v = (Ts - Math.sqrt(disc)) / (2 * k), ta = v / a, tb = v / b;
  const d = t < ta ? a * t * t / 2 : t > Ts - tb ? D - b * (Ts - t) ** 2 / 2 : v * v / (2 * a) + v * (t - ta); return Math.max(0, Math.min(1, d / D));
}
function dispatch(net, trips, paths) {
  const t0 = Date.now(), CELL = 0.1, PAD = 0.1, TB = 30; // 格子 100 公尺、時間餘裕 6 秒（派車和網頁用同一條行車曲線，可以抓緊一點） // 格子 100 公尺；時間餘裕 15 秒；時間索引每 5 分鐘一桶
  // 車長（公里）：和網頁 TYPES 的編組一致（節數 × 每節長）
  const LEN = { thsr: 0.3, emu3000: 0.24, puyuma: 0.16, taroko: 0.16, pp: 0.28, tze: 0.18, chu: 0.2, fu: 0.14, local: 0.16, mrt: 0.141, wenhu: 0.055, circ: 0.088, krtc: 0.066, lrt: 0.034, tymc: 0.11, tmrt: 0.045, sanying: 0.04 };
  const segLen = net.segs.map(s => lengthOf(s.c));
  const res = new Map(); // 'L:格' → [{a, b, ti}]
  // 終點到站（end）和起點發車（start）在同一格重疊不算撞：多半是同一列車折返接下一班
  // 佔用索引：格子＋每 30 分鐘一桶，只比對時間相近的佔用
  const turn = () => false; // 終點折返也算佔用（參考軌島：只有林鐵排定的折返交接例外，台鐵高鐵捷運要分開停）
  // 捷運終點折返：到站的車（end）和之後從同一股發車的車（start）其實是同一列車，不算撞（台鐵、高鐵照舊要分開停）
  const mrtTurn = (ti, kind, a, ej) => trips[ti].y === 'mrt' && trips[ej.ti].y === 'mrt' && ((kind === 'start' && ej.kind === 'end' && ej.a <= b0(a)) || (kind === 'end' && ej.kind === 'start' && a <= ej.b));
  const b0 = x => x + 1; // 發車時段 [發車前 1 分, 發車]：到站時刻不晚於發車就是折返
  const overlapList = (key, a, b, ti, kind) => { const out = [], seen = new Set(); for (let k = Math.floor(a / TB); k <= Math.floor(b / TB); k++) for (const e of res.get(key * 1e3 + k) || []) { if (seen.has(e) || e.dead) continue; seen.add(e); if (e.ti !== ti && e.a < b && e.b > a && !turn(kind, e.kind) && !mrtTurn(ti, kind, a, e)) out.push(e); } return out; };
  const overlaps = (key, a, b, ti, kind) => overlapList(key, a, b, ti, kind).length;
  const bookIt = (key, a, b, ti, kind) => { const e = { a, b, ti, kind, keys: [] }; for (let k = Math.floor(a / TB); k <= Math.floor(b / TB); k++) { const kk = key * 1e3 + k; if (!res.has(kk)) res.set(kk, []); res.get(kk).push(e); e.keys.push(kk); } return e; };
  const unbook = e => { for (const kk of e.keys) { const l = res.get(kk); if (!l) continue; const i = l.indexOf(e); if (i >= 0) { l[i] = l[l.length - 1]; l.pop(); } if (!l.length) res.delete(kk); } };
  let nSteps = 0, conflicts = 0, jumps = 0, holds = 0, holdMin = 0, maxHold = 0;
  const diag = { conflict: {}, jump: {}, hold: {} }, tally = (m, k) => { m[k] = (m[k] || 0) + 1; }; // 除錯：各系統、各車站的衝突／換股／待避次數
  const spans = o => o.seq.map(([L, d], i) => { const len = net.tnet.links[L].len; let a = 0, b = len; if (i === 0) { if (d > 0) a = o.ss; else b = o.ss; } if (i === o.seq.length - 1) { if (d > 0) b = o.gs; else a = o.gs; } return [L, d, Math.min(a, b), Math.max(a, b)]; });
  // 一個選項在這段路上壓到的格子：[格子, 沿路徑的起點, 終點]（公里，沿這條選項路徑量）
  const cellsOf = o => {
    if (o._cells) return o._cells;
    o.sp ??= spans(o); const out = []; let pos = 0;
    for (const [L, d, a, b] of o.sp) {
      for (let c = Math.floor(a / CELL); c * CELL < b - 1e-6; c++) {
        const lo = Math.max(a, c * CELL), hi = Math.min(b, (c + 1) * CELL);
        out.push([L * 1e5 + c, d > 0 ? pos + lo - a : pos + b - hi, d > 0 ? pos + hi - a : pos + b - lo]); // 格子編號用數字（比字串省很多記憶體）
      }
      pos += b - a;
    }
    o._plen = pos || 1; return (o._cells = out);
  };
  // 停車時車身壓到的格子：車頭在 at（沿行進方向 dir），車身往後延伸 len
  const stopCells = (L, at, half, dir = 1) => { const lk = net.tnet.links[L].len, a = dir > 0 ? at - 2 * half : at, b = dir > 0 ? at : at + 2 * half, out = []; for (let c = Math.floor(Math.max(0, a) / CELL); c * CELL < Math.min(lk, b); c++) out.push(L * 1e5 + c); return out; };
  const order = trips.map((T, i) => i).sort((x, y) => trips[x].s[0][2] - trips[y].s[0][2]);
  const S0 = trips.map(T => T.s.map(x => x.slice())), REC = new Array(trips.length).fill(null);
  // 派車快照（參考軌島 dispatch.json）：上次的安排存在 data/dispatch-cache.json；
  // 今天的班次跟上次站序、時刻完全一樣時，沿用上次的股道與待避（不撞就不動），同一班車每天走同一股
  const CACHE_FILE = path.join(ROOT, 'data', 'dispatch-cache.json'), VER = (RI_TRACKS?.imported || '') + ':v2';
  let CACHE = {}; try { const c = JSON.parse(fsSync.readFileSync(CACHE_FILE, 'utf8')); if (c.version === VER) CACHE = c.trips || {}; } catch (e) {}
  const tripKey = ti => { const T = trips[ti]; return T.y + ':' + (T.n ?? '') + ':' + S0[ti].map(x => x.join(',')).join(';'); };
  const sigOf = o => o.sk + '>' + o.gk + '|' + o.seq.map(x => x[0]).join('.');
  const cacheHit = new Set();
  // 排一班車：挑股道、必要時待避，訂下佔用；回傳這班的結果（重排時先撤銷舊的佔用）
  const planTrip = ti => {
    const T = trips[ti], ty = trainType(T, net.lines[T.ln]?.name || ''), carLen = LEN[ty] || 0.2, half = carLen / 2 + 0.003; // 車身一半＋3 公尺
    // 這班車的行駛段：每一段屬於哪一個站間（hop）、在站間的哪個位置
    const steps = [];
    T.h.forEach((pid, k) => {
      if (pid < 0) return;
      // 長度用實際股道路徑（和網頁畫車的站間長度一致），沒有路徑才用路線中心線
      const P = paths[pid], lenOf = sg => { const os = net.segs[Math.abs(sg) - 1].to?.[sg > 0 ? 0 : 1]; return os?.length ? os[0].len : segLen[Math.abs(sg) - 1]; };
      const D = P.reduce((t, sg) => t + lenOf(sg), 0) || 1; let acc = 0;
      P.forEach((sg, j) => { const si = Math.abs(sg) - 1, L = lenOf(sg); steps.push({ si, d: sg > 0 ? 0 : 1, k, x0: acc, L, D, last: j === P.length - 1, first: k === 0 && j === 0, end: k === T.h.length - 1 && j === P.length - 1 }); acc += L; });
    });
    if (!steps.length) { T.o = []; return null; }
    const opts = steps.map(st => net.segs[st.si].to?.[st.d] || null);
    const cached = CACHE[tripKey(ti)];
    if (cached && cached.o?.length === steps.length) { cacheHit.add(ti);
      const h = cached.h || []; T.s = S0[ti].map((x, i) => [x[0], x[1] + (i ? h[i - 1] || 0 : 0) / 60, x[2] + (h[i] || 0) / 60]); }
    const keep = (j, o) => cached && cached.o?.[j] === sigOf(o) ? -3000 : 0; // 和上次同一條路徑：加分
    // 站間 k 的「車頭走到第 x 公里」的時刻（分）：用查表反推加減速曲線
    const tabs = new Map();
    const timeAt = (k, D, x) => {
      const dep = T.s[k][2], arr = T.s[k + 1][1], Ts = (arr - dep) * 60;
      if (x <= 0) return dep; if (x >= D) return arr;
      let tb = tabs.get(k); if (!tb || tb.dep !== dep || tb.arr !== arr) { tb = { dep, arr, f: [] }; for (let i = 0; i <= 64; i++) tb.f.push(profFrac(ty, D * 1000, Ts, Ts * i / 64)); tabs.set(k, tb); }
      const f = x / D; let i = 1; while (i < 64 && tb.f[i] < f) i++; const u = (f - tb.f[i - 1]) / ((tb.f[i] - tb.f[i - 1]) || 1);
      return dep + (arr - dep) * (i - 1 + Math.max(0, Math.min(1, u))) / 64;
    };
    // 選項在某段的佔用時段：[格子, 起, 迄]；包含停靠站（到站～發車）車身壓到的格子
    const occ = (st, o) => {
      const out = [];
      for (const [key, p0, p1] of cellsOf(o)) {
        const x0 = st.x0 + p0 / o._plen * st.L, x1 = st.x0 + p1 / o._plen * st.L;
        out.push([key, timeAt(st.k, st.D, x0 - half) - PAD, timeAt(st.k, st.D, x1 + half) + PAD, null, st.k, st.k]); // 最後兩欄：起、迄時刻跟著哪一站的待避移動
      }
      const gL = o.seq[o.seq.length - 1][0], sL = o.seq[0][0];
      if (st.last) { const s1 = T.s[st.k + 1]; for (const key of stopCells(gL, o.gs, half, o.seq[o.seq.length - 1][1])) out.push([key, s1[1] - PAD, Math.max(s1[2], s1[1] + 0.5) + PAD, st.end ? 'end' : null, st.k, st.k + 1]); }
      if (st.first) for (const key of stopCells(sL, o.ss, half, o.seq[0][1])) out.push([key, T.s[0][2] - 1, T.s[0][2] + PAD, 'start', 0, 0]);
      return out;
    };
    // 捷運、輕軌也做佔用檢查：同一時間同一段股道只能有一列車（對向、同向都算），撞到就換一條接得上的股道路徑，還是撞就在前一站待避（最多 3 分鐘）
    // isM 只用來把捷運排除在 CP-SAT 與派車快照之外（班次多，放進去模型太大）
    const isM = T.y === 'mrt', noOcc = false;
    const memo = new Map(); // 同一段、同一條路徑、時刻沒變就不重算
    const clash = (st, o) => { if (noOcc) return 0; const mk = steps.indexOf(st) + ':' + opts[steps.indexOf(st)].indexOf(o) + ':' + T.s[st.k][2] + ':' + T.s[st.k + 1][1] + ':' + T.s[st.k + 1][2];
      let c = memo.get(mk); if (c != null) return c; c = 0; for (const [key, a, b, kind] of occ(st, o)) c += overlaps(key, a, b, ti, kind); memo.set(mk, c); return c; };
    // 高鐵車站規則（參考軌島）：有側線的車站，停站的車停側線、通過的車走正線；台鐵通過車站也盡量走正線
    const rule = (st, o) => {
      const gL = o.seq[o.seq.length - 1][0], svc = net.tnet.links[gL].svc, stopsHere = st.last;
      if (T.y === 'thsr') { if (!stopsHere && svc) return 5000; if (stopsHere && !svc && (opts[steps.indexOf(st)] || []).some(x => net.tnet.links[x.seq[x.seq.length - 1][0]].svc)) return 5000; if (stopsHere && svc && (o.gside ?? 0) < -2) return 5000; } // 高鐵只停行進方向左側的月台
      if (T.y === 'tra' && !stopsHere && svc) return 200;
      return 0;
    };
    // 動態規劃：成本＝衝突格數×10000＋換股（先不准，待避也解不開才放寬成 25000）＋偏好
    const plan = (JC = 1e7) => {
      const C = [], BK = [], CL = [];
      steps.forEach((st, j) => {
        const O = opts[j], P = j ? C[j - 1] : null, PO = j ? opts[j - 1] : null;
        if (!O || !O.length) { const m = P ? Math.min(...P) : 0; C.push([m]); BK.push([P ? P.indexOf(m) : -1]); CL.push([0]); return; }
        const cur = [], bk = [], cl = [];
        for (const o of O) {
          let best = 0, arg = -1;
          if (P) { best = Infinity; P.forEach((pc, a) => { const t = pc + (PO && PO.length && PO[a].gk !== o.sk ? JC : 0); if (t < best) { best = t; arg = a; } }); } // 換股（跳軌）先當成不准：寧可待避也不在站內斜切
          const c = clash(st, o); cur.push(best + c * 10000 + (o.pref || 0) * 0.5 + rule(st, o) + keep(j, o)); bk.push(arg); cl.push(c);
        }
        C.push(cur); BK.push(bk); CL.push(cl);
      });
      const pick = new Array(steps.length).fill(-1);
      let b = C[steps.length - 1].indexOf(Math.min(...C[steps.length - 1]));
      for (let j = steps.length - 1; j >= 0; j--) { pick[j] = opts[j]?.length ? b : -1; b = BK[j][b] ?? -1; if (b < 0 && j) b = C[j - 1].indexOf(Math.min(...C[j - 1])); }
      const bad = steps.map((st, j) => pick[j] >= 0 ? CL[j][pick[j]] : 0);
      return { pick, bad, total: bad.reduce((t, v) => t + v, 0) };
    };
    // 從第 k 站起所有時刻往後延 h 分
    // 待避可以在後面的停站時間補回來（參考軌島：停站超過 30 秒的部分可以吸收延誤）
    const shift = (k, h) => { T.s[k][2] += h; let rem = h;
      for (let i = k + 1; i < T.s.length && rem > 1e-9; i++) { T.s[i][1] += rem; const need = T.s[i][1] + 0.5; if (i === T.s.length - 1) { T.s[i][2] = Math.max(T.s[i][2], T.s[i][1]); break; } if (T.s[i][2] >= need) rem = 0; else { rem = need - T.s[i][2]; T.s[i][2] = need; } } };
    let best = plan(); const hl = [];
    // 待避：還會撞的話，在衝突那段之前的停靠站延後發車（捷運最多 3 分鐘），最多試 3 處
    const HMAX = T.y === 'mrt' ? (/機場/.test(net.lines[T.ln]?.name || '') ? 10 : 3) : 10; // 捷運班距短，最多只延 3 分鐘；機場捷運普通車要在有側線的車站讓直達車先過，最多 10 分鐘
    for (let round = 0; round < 3 && best.total > 0 && !noOcc; round++) {
      const j = best.bad.findIndex(v => v > 0), k = steps[j].k, snap = T.s.map(x => x.slice()); let done = false;
      for (let h = 0.5; h <= HMAX && !done; h += 0.5) {
        shift(k, 0.5); const r = plan();
        if (r.bad.slice(0, j + 1).every(v => v === 0)) { hl.push([k, h]); best = r; done = true; }
      }
      if (!done) { for (let i = 0; i < T.s.length; i++) T.s[i] = snap[i]; best = plan(); break; } // 延 10 分鐘也避不開：不待避，照原時刻
    }
    // 接續是硬性規定（參考軌島）：不拿換股來換掉衝突；只有整串真的接不起來的地方才會換股
    const pick = best.pick, entries = [], jmp = [];
    steps.forEach((st, j) => {
      const o = opts[j]?.[pick[j]]; if (!o) return;
      if (best.bad[j] > 0 && process.env.DBG && stepName(st).includes(process.env.DBG)) { const ex = occ(st, o).filter(([key, a, b, kind]) => overlaps(key, a, b, ti, kind)).slice(0, 2).map(([key, a, b, kind]) => key + ' ' + a.toFixed(2) + '~' + b.toFixed(2) + ' 撞 ' + overlapList(key, a, b, ti, kind).map(e => trips[e.ti].n + '[' + e.a.toFixed(2) + '~' + e.b.toFixed(2) + (e.kind || '') + ' ' + (e.o ? e.o.sk + '>' + e.o.gk : '') + ']').join(',')); console.log('DBG', stepName(st), T.n, 'step', j, 'opts', opts[j].length, 'pick', o.sk + '>' + o.gk, 'last', st.last, ex.join(' | ')); }
      if (j && opts[j - 1]?.[pick[j - 1]] && opts[j - 1][pick[j - 1]].gk !== o.sk) jmp.push(j);
      if (!noOcc) for (const [key, a, b, kind] of occ(st, o)) { const e = bookIt(key, a, b, ti, kind); entries.push(e); if (process.env.DBG) e.o = o; }
    });
    T.o = pick; memo.clear(); tabs.clear(); // 排完就丟掉暫存（記錄會留著到最後，不清會吃掉好幾 GB 記憶體）
    return { ti, steps, opts, pick, bad: best.bad, jmp, hl, entries, occ, isM, partners: () => { const P = new Set(); steps.forEach((st, j) => { const o = opts[j]?.[pick[j]]; if (!o || !(best.bad[j] > 0)) return; for (const [key, a, b, kind] of occ(st, o)) for (const e of overlapList(key, a, b, ti, kind)) P.add(e.ti); }); return P; } };
  };
  // ---------------- OR-Tools CP-SAT 全天求解（參考軌島：解一次 → 掃出實際重疊 → 加約束 → 再解，直到零重疊）
  // 沒有安裝 ortools 時跳過，沿用上面的結果
  function cpsat() {
    const R = REC.filter(r => r && !r.isM); if (!R.length) return;
    const holdOf = r => S0[r.ti].map((x, i) => Math.max(0, Math.round((trips[r.ti].s[i][2] - x[2]) * 60)));
    const applySol = (r, pick, h) => { const T = trips[r.ti]; T.s = S0[r.ti].map((x, i) => [x[0], x[1] + (i ? h[i - 1] : 0) / 60, x[2] + h[i] / 60]); T.s[T.s.length - 1][2] = Math.max(T.s[T.s.length - 1][2], T.s[T.s.length - 1][1]); r.pick = pick; r.h = h; };
    // 目前安排下所有實際重疊的佔用對，並把每班每段的重疊數記回 r.bad
    const scan = () => {
      const cells = new Map();
      for (const r of R) { const T = trips[r.ti], h = r.h || holdOf(r); r.bad = r.steps.map(() => 0);
        r.steps.forEach((st, j) => { const o = r.opts[j]?.[r.pick[j]]; if (!o) return;
          for (const [key, a, b, kind, rs, re] of r.occ(st, o)) { if (!cells.has(key)) cells.set(key, []); cells.get(key).push({ r, j, p: r.pick[j], a, b, kind, sb: Math.floor(a * 60) - h[rs], eb: Math.ceil(b * 60) - h[re], ss: rs, es: re }); } }); }
      const pairs = new Map(); let n = 0;
      for (const list of cells.values()) {
        list.sort((x, y) => x.a - y.a); const act = [];
        for (const e of list) {
          for (let i = act.length - 1; i >= 0; i--) if (act[i].b <= e.a) act.splice(i, 1);
          for (const f of act) { if (f.r === e.r || turn(f.kind, e.kind) || !(f.a < e.b && f.b > e.a)) continue; n++; f.r.bad[f.j]++; e.r.bad[e.j]++;
            let [A, B] = f.r.ti < e.r.ti ? [f, e] : [e, f]; const k = [A.r.ti, A.j, A.p, A.ss, A.es, B.r.ti, B.j, B.p, B.ss, B.es].join(',');
            const q = pairs.get(k); if (q) { q.a.sb = Math.min(q.a.sb, A.sb); q.a.eb = Math.max(q.a.eb, A.eb); q.b.sb = Math.min(q.b.sb, B.sb); q.b.eb = Math.max(q.b.eb, B.eb); }
            else pairs.set(k, { a: { r: A.r, j: A.j, p: A.p, sb: A.sb, eb: A.eb, ss: A.ss, es: A.es }, b: { r: B.r, j: B.j, p: B.p, sb: B.sb, eb: B.eb, ss: B.ss, es: B.es } }); }
          act.push(e);
        }
      }
      return { n, pairs: [...pairs.values()] };
    };
    // 前後段可接的組合；整串接不起來的地方（從前面一路接過來沒有任何可行選項）就不限制那一段，模型才不會無解
    const allowOf = r => { let reach = null; return r.opts.map((O, j) => {
      if (!O?.length) { reach = null; return null; }
      const P = j ? r.opts[j - 1] : null; if (!P?.length) { reach = new Set(O.map((_, i) => i)); return null; }
      const al = []; P.forEach((a, ai) => { if (reach && !reach.has(ai)) return; O.forEach((b, bi) => { if (a.gk === b.sk) al.push([ai, bi]); }); });
      if (!al.length) { reach = new Set(O.map((_, i) => i)); return null; }
      reach = new Set(al.map(x => x[1])); return al; }); };
    for (const r of R) { r.h = holdOf(r); r.bad0 = r.bad; }
    let cur = scan(), ran = false, tries = 0; const t0c = Date.now(), cons = new Map();
    const idx = new Map(R.map((r, i) => [r, i]));
    console.log(`  CP-SAT 派車：起始 ${cur.n} 組重疊`);
    let best = { n: cur.n, sol: R.map(r => [r.pick.slice(), r.h.slice()]) };
    const tmp = path.join(RAW, 'cpsat-input.json'), LIM = +(process.env.CPSAT_MINUTES || 20) * 60e3;
    // 防爆：約束越加越多、重疊卻沒變少時，模型會一路變大，最後把 runner 的記憶體吃光（Actions 顯示失去連線）
    const MAXCONS = +(process.env.CPSAT_MAX_CONS || 20000), MAXSTALE = +(process.env.CPSAT_MAX_STALE || 2);
    let stale = 0;
    for (let round = 0; round < 40 && cur.n > 0 && Date.now() - t0c < LIM; round++) {
      for (const c of cur.pairs) { const k = [c.a.r.ti, c.a.j, c.a.p, c.a.ss, c.a.es, c.b.r.ti, c.b.j, c.b.p, c.b.ss, c.b.es].join(','); const q = cons.get(k);
        if (q) { q.a.sb = Math.min(q.a.sb, c.a.sb); q.a.eb = Math.max(q.a.eb, c.a.eb); q.b.sb = Math.min(q.b.sb, c.b.sb); q.b.eb = Math.max(q.b.eb, c.b.eb); } else cons.set(k, c); }
      if (cons.size > MAXCONS) { console.warn(`  CP-SAT 約束已有 ${cons.size} 組（上限 ${MAXCONS}），模型太大，停在目前最好的安排`); break; }
      const left = (LIM - (Date.now() - t0c)) / 1e3; if (left < 45) break; // 剩下的時間不夠解一輪
      const sec = Math.max(30, Math.floor(Math.min(Math.min(240, 60 + round * 20) * (tries + 1), left - 15)));
      const focus = new Set(); for (const c of cons.values()) { focus.add(c.a.r); focus.add(c.b.r); }
      const input = { maxHold: 600, seconds: sec, memoryMB: +(process.env.CPSAT_MEMORY_MB || 4000),
        trains: R.map(r => !focus.has(r) ? { fixed: true, n: r.opts.map(() => 1), hint: r.pick.map(() => 0), hold: r.h, slack: r.h.map(() => 0) } : ({ n: r.opts.map(o => o?.length || 1),
          allow: allowOf(r),
          pref: r.opts.map(O => O?.length ? O.map(o => Math.max(0, Math.round(o.pref || 0))) : [0]),
          fixed: !focus.has(r), hint: r.pick.map(p => p < 0 ? 0 : p), hold: r.h, slack: S0[r.ti].map(x => Math.max(0, Math.round((x[2] - x[1]) * 60) - 30)) })),
        cons: [...cons.values()].map(c => ({ a: { t: idx.get(c.a.r), j: c.a.j, p: c.a.p, sb: c.a.sb, eb: c.a.eb, ss: c.a.ss, es: c.a.es }, b: { t: idx.get(c.b.r), j: c.b.j, p: c.b.p, sb: c.b.sb, eb: c.b.eb, ss: c.b.ss, es: c.b.es } })) };
      fsSync.writeFileSync(tmp, JSON.stringify(input));
      // 建模加求解超過時限太多就直接砍掉，整個步驟不會卡住
      const out = spawnSync(process.env.PYTHON || 'python3', [path.join(ROOT, 'scripts', 'dispatch_cpsat.py'), tmp], { encoding: 'utf8', maxBuffer: 1 << 30, timeout: (sec + 180) * 1e3, killSignal: 'SIGKILL' });
      if (out.error?.code === 'ETIMEDOUT' || out.signal) { console.warn(`  CP-SAT 第 ${round + 1} 輪被中止（${out.signal || '逾時'}，約束 ${cons.size} 組），停在目前最好的安排`); break; }
      if (out.error || out.status !== 0) { console.warn('  CP-SAT 無法執行（沒有安裝 ortools？），沿用逐班排的結果：' + (out.error?.message || (out.stderr || '').trim().split('\n').pop())); break; }
      let res; try { res = JSON.parse(out.stdout.trim().split('\n').pop()); } catch (e) { console.warn('  CP-SAT 輸出無法解析'); break; }
      if (!res.p) { if (res.status === 'UNKNOWN' && tries < 2) { tries++; round--; console.warn('  CP-SAT 時間內沒找到解，延長時間重試'); continue; } console.warn('  CP-SAT 沒有找到解：' + res.status); break; }
      tries = 0;
      ran = true;
      R.forEach((r, i) => { if (!focus.has(r)) return; applySol(r, res.p[i].map((p, j) => r.opts[j]?.length ? p : -1), res.h[i]); }); // 固定的班次照舊
      cur = scan();
      console.log(`  CP-SAT 第 ${round + 1} 輪（${res.status}，${sec} 秒）：約束 ${cons.size} 組，剩 ${cur.n} 組重疊，待避共 ${Math.round(R.reduce((t, r) => t + r.h.reduce((u, v, k) => u + Math.max(0, v - (k ? r.h[k - 1] : 0)), 0), 0) / 60)} 分，記憶體 ${Math.round(process.memoryUsage().rss / 2 ** 20)} MB`);
      if (cur.n < best.n) { best = { n: cur.n, sol: R.map(r => [r.pick.slice(), r.h.slice()]) }; stale = 0; }
      else if (++stale >= MAXSTALE) { console.warn(`  CP-SAT 連續 ${stale} 輪沒有比最好的 ${best.n} 組少，停止`); R.forEach((r, i) => applySol(r, best.sol[i][0], best.sol[i][1])); break; }
      else { // 變差了：新掃到的重疊照樣加成約束，但下一輪從目前最好的安排出發
        const learned = cur.pairs; R.forEach((r, i) => applySol(r, best.sol[i][0], best.sol[i][1])); cur = { n: best.n, pairs: learned }; }
    }
    try { fsSync.unlinkSync(tmp); } catch (e) {}
    if (!ran) { for (const r of R) r.bad = r.bad0; return; } // 求解器沒跑成功：保留逐班排的安排
    R.forEach((r, i) => applySol(r, best.sol[i][0], best.sol[i][1])); scan();
    // 換股與待避統計改用最後的安排
    for (const r of R) { const T = trips[r.ti]; T.o = r.pick; r.jmp = []; r.steps.forEach((st, j) => { const o = r.opts[j]?.[r.pick[j]]; if (j && o && r.opts[j - 1]?.[r.pick[j - 1]] && r.opts[j - 1][r.pick[j - 1]].gk !== o.sk) r.jmp.push(j); });
      r.hl = r.h.map((v, k) => [k, (v - (k ? r.h[k - 1] : 0)) / 60]).filter(([, v]) => v > 0); } // 每站新增的待避（扣掉從前一站帶過來的）
  }
  const stepName = st => (net.stations[net.segs[st.si][st.d ? 'b' : 'a']]?.name || '?') + '→' + (net.stations[net.segs[st.si][st.d ? 'a' : 'b']]?.name || '?');
  const unplan = ti => { const r = REC[ti]; if (!r) return; for (const e of r.entries) unbook(e); REC[ti] = null; trips[ti].s = S0[ti].map(x => x.slice()); };
  // 第一輪：依出發時刻一班一班排
  for (const ti of order) REC[ti] = planTrip(ti);
  // 修補（參考軌島反覆加約束直到零重疊的精神）：還撞的車連同撞到的那幾班一起撤銷重排；
  // 重排時已經看得到全天其他列車，先排的車也會讓開。最多 4 輪
  const badOf = () => REC.filter(r => r && (r.bad.some(v => v > 0) || r.jmp.length));
  for (let pass = 0; pass < (process.env.NOREPAIR ? 0 : 4); pass++) {
    const B = badOf(); if (!B.length) break;
    const R = new Set(); for (const r of B) { R.add(r.ti); for (const p of r.partners()) R.add(p); }
    const list = [...R];
    for (const ti of list) unplan(ti);
    // 撞到別人的那班（較晚排的）先排，原本先排的讓它
    list.sort((x, y) => (B.some(r => r.ti === y) - B.some(r => r.ti === x)) || trips[x].s[0][2] - trips[y].s[0][2]);
    for (const ti of list) REC[ti] = planTrip(ti);
    console.log(`  派車修補第 ${pass + 1} 輪：重排 ${list.length} 班，剩 ${badOf().length} 班有衝突或換股`);
  }
  if (!process.env.NOCPSAT) cpsat();
  for (const r of REC) {
    if (!r) continue; const T = trips[r.ti]; nSteps += r.steps.length;
    r.steps.forEach((st, j) => { const o = r.opts[j]?.[r.pick[j]]; if (!o) return; o.used = (o.used || 0) + 1; const nm = T.y + ' ' + stepName(st);
      if (r.bad[j] > 0) { conflicts++; tally(diag.conflict, nm);
        if ((diag.conflictEx ||= []).filter(x => x.nm === nm).length < 2 && diag.conflictEx.filter(x => x.nm.slice(0, 3) === nm.slice(0, 3)).length < 70) { const ln = t => net.lines[trips[t].ln]?.name + ' ' + (trips[t].k || '') + ' 往' + net.stations[trips[t].s[trips[t].s.length - 1][0]]?.name + ' ' + fmtT(trips[t].s[0][2]);
          const ov = []; for (const [key, a, b, kind] of r.occ(st, o)) for (const e of overlapList(key, a, b, r.ti, kind)) if (ov.length < 3) ov.push({ other: ln(e.ti), cell: key, me: [fmtT(a), fmtT(b), kind], it: [fmtT(e.a), fmtT(e.b), e.kind] });
          diag.conflictEx.push({ nm, me: ln(r.ti), ov }); } } if (r.jmp.includes(j)) { jumps++; tally(diag.jump, nm); const P = r.opts[j - 1]?.[r.pick[j - 1]]; if ((diag.jumpEx ||= []).length < 40 && !diag.jumpEx.some(x => x.nm === nm && x.prev === P?.gk)) diag.jumpEx.push({ nm, prev: P?.gk, prevSeg: stepName(r.steps[j - 1]), sk: o.sk, avail: [...new Set((r.opts[j] || []).map(x => x.sk))] }); } });
    for (const [k, h] of r.hl) { holds++; holdMin += h; maxHold = Math.max(maxHold, h); tally(diag.hold, T.y + ' ' + (net.stations[T.s[k][0]]?.name || '?')); }
  }
  for (const s of net.segs) for (const os of s.to || []) for (const o of os || []) { delete o._cells; delete o.sp; }
  // 沒有任何班次用到的路徑刪掉（第一條保留給路線中心線用），重新編號
  for (const s of net.segs) {
    if (!s.to) continue;
    s._map = s.to.map(os => { if (!os) return null; const m = new Map(); const keep = os.filter((o, i) => i === 0 || o.used); keep.forEach((o, i) => m.set(os.indexOf(o), i)); return { keep, m }; });
  }
  for (const T of trips) {
    if (!T.o) continue; let j = 0;
    T.h.forEach(pid => { if (pid < 0) return; for (const sg of paths[pid]) { const s = net.segs[Math.abs(sg) - 1], d = sg > 0 ? 0 : 1; if (T.o[j] >= 0 && s._map?.[d]) T.o[j] = s._map[d].m.get(T.o[j]) ?? 0; j++; } });
  }
  let kept = 0;
  for (const s of net.segs) {
    if (!s.to) continue;
    s._tk = trackUnion({ to: s._map.map(x => x ? x.keep : null) }); // 彩色路線：有列車用到的股道聯集（要在丟掉路徑細節前算）
    s.to = s._map.map(x => x ? x.keep.map(o => { kept++; return { c: o.c, h: o.h, g: o.g }; }) : null); delete s._map;
    s.tp = [s.to[0]?.[0] || null, s.to[1]?.[0] || null];
  }
  { const out = {}; for (const r of REC) { if (!r || r.isM) continue; const T = trips[r.ti];
      out[tripKey(r.ti)] = { o: r.steps.map((st, j) => { const o = r.opts[j]?.[r.pick[j]]; return o ? sigOf(o) : ''; }), h: S0[r.ti].map((x, i) => Math.max(0, Math.round((T.s[i][2] - x[2]) * 60))) }; }
    try { fsSync.writeFileSync(CACHE_FILE, JSON.stringify({ version: VER, generated: new Date().toISOString(), trips: out })); } catch (e) { console.warn('  派車快照寫入失敗：' + e.message); }
    console.log(`  派車快照：沿用上次安排 ${cacheHit.size} 班，存下 ${Object.keys(out).length} 班`); }
  const top = m => Object.entries(m).sort((a, b) => b[1] - a[1]).slice(0, 80);
  function fmtT(t) { t = ((t % 1440) + 1440) % 1440; return String(Math.floor(t / 60)).padStart(2, '0') + ':' + (t % 60).toFixed(1).padStart(4, '0'); }
  const bySys = m => Object.entries(m).reduce((o, [k, v]) => (o[k.split(' ')[0]] = (o[k.split(' ')[0]] || 0) + v, o), {});
  return { steps: nSteps, conflicts, jumps, kept, holds, holdMin, maxHold, sec: (Date.now() - t0) / 1000, diag: { conflictBySys: bySys(diag.conflict), jumpBySys: bySys(diag.jump), holdBySys: bySys(diag.hold), conflict: top(diag.conflict), jump: top(diag.jump), hold: top(diag.hold), jumpEx: diag.jumpEx || [], conflictEx: diag.conflictEx || [] } };
}

// ---------------------------------------------------------------- 主程式

if (!OFFLINE) await fetchAll();
const raw = {};
for (const [k] of EP) raw[k] = await readJSON(path.join(RAW, k + '.json'));
raw['osm-rail'] = RI_TRACKS ? RI_TRACKS.ways : await readJSON(path.join(RAW, OSM_KEY + '.json'));
if (RI_TRACKS) console.log(`軌道：採用 data/railisland-tracks.json（${RI_TRACKS.ways.length} 段，${RI_TRACKS.attribution}）`);
// 標準軌（1435 mm）的一般鐵路在台灣就是高鐵（OSM 上台北、板橋地下段常沒標 highspeed），歸成高鐵軌道，高鐵列車才不會跑到台鐵軌道上
if (raw['osm-rail']) for (const w of raw['osm-rail']) if (w[0] === 'r' && w[4] === 1435) w[0] = 'h';
if (!raw['osm-rail']) console.warn('沒有 OpenStreetMap 鐵道資料，所有路段視為地面');
const missing = EP.filter(([k]) => !raw[k]).map(([k]) => k);
if (missing.length) console.warn('缺少原始資料：' + missing.join('、'));

// 地形高度：下載鐵路經過的地形圖磚（已下載過的不重抓）
let dem = null, grades = null;
const TERRAIN = path.join(ROOT, 'docs', 'terrain');
if (raw['osm-rail']?.length) {
  const pts = []; for (const w of raw['osm-rail']) for (let i = 0; i < w[2].length; i += 2) pts.push(w[2][i]);
  if (TerrainDEM.available(TERRAIN)) {
    // 和網頁顯示的地形同一份（docs/terrain，Mapterhorn），軌道、橋墩、隧道口才會和畫面上的山坡對齊
    dem = new TerrainDEM(TERRAIN); await dem.fetchAll(dem.keysFor(pts));
  } else {
    console.warn('  ⚠ 還沒有 docs/terrain 地形圖磚（執行 node scripts/fetch-terrain.mjs 下載），暫用 AWS 地形，開啟地形時可能對不齊');
    dem = new DEM(path.join(RAW, 'dem'));
    if (!OFFLINE) { try { await dem.fetchAll(dem.keysFor(pts)); } catch (e) { console.warn('  ✗ 地形圖磚：' + e.message + '（略過，高度只用相對值）'); } }
  }
  // 全台軌道一次求出軌面海拔；列車路徑、軌道檔都從這一份取高度
  grades = solveGrades(raw['osm-rail'], dem);
}
const { net, trips, paths, counts, noPath, warn, fin } = normalize(raw, dem, grades);
if (!net.stations.length || !trips.length) { console.error('轉檔結果沒有車站或班次，不覆寫輸出檔。請檢查 data/raw/ 的內容與欄位名稱。'); process.exit(1); }

const traDate = raw['tra-timetable']?.TrainDate;
await writeJSON(path.join(OUT, 'network.json'), {
  generated: new Date().toISOString(), source: 'TDX 運輸資料流通服務',
  lines: net.lines,
  stations: net.stations.map(s => [s.name, R5(s.lng), R5(s.lat), s.sys, s.tier]),
  segs: net.segs.map(s => ({ a: s.a, b: s.b, l: s.l, c: s.c.map(p => [R5(p[0]), R5(p[1])]), z: s.z, ...(trackUnion(s) ? { tk: trackUnion(s) } : {}), ...(s.o ? { o: 1 } : {}), ...(s.w ? { w: s.w } : {}), ...(s.hz ? { hz: s.hz } : {}), ...(s.to && (s.to[0] || s.to[1]) ? { to: s.to.map(os => os && os.map(encPath)) } : {}) })),
});
await writeJSON(path.join(OUT, 'trips.json'), { generated: new Date().toISOString(), date: traDate || taipeiDate(new Date()), paths, trips });

// 實際軌道：切成 0.05 度（約 5 公里）見方的小區塊，網頁放大到哪裡才載入哪裡
// 格式：{w:[[類型, 結構, 股道, 軌距mm, [x0,y0,dx,dy,…]]]}，座標單位 1e-5 度、差分編碼
const TILE = 0.05, TDIR = path.join(OUT, 'tracks');
await fs.rm(TDIR, { recursive: true, force: true });
let nTiles = 0, nTrk = 0;
const osm = raw['osm-rail']?.length ? raw['osm-rail'] : null;
if (osm) {
  const tiles = new Map(), key = p => Math.floor(p[0] / TILE) + '_' + Math.floor(p[1] / TILE);
  // 軌道高度：全台求解的軌面海拔（和列車路徑同一份），每 20 公尺一點後壓縮
  // 存相對高度（軌面－地面，0.1 公尺）和地面海拔（公尺）：不開地形時用相對高度，開地形時兩者相加就是海拔
  osm.forEach(([ty, st, co0, svc, gauge], wi) => {
    nTrk++;
    if (grades && grades.ways[wi].st) st = grades.ways[wi].st; // 隧道改橋的修正也要反映在畫面上
    const o = grades ? grades.ways[wi].out : { co: co0, h: co0.map(() => ({ e: 8, k: 5, u: -12, g: 0 })[st]), g: co0.map(() => 0) };
    const rel = o.h.map((h, i) => h - o.g[i]), cmp = compress3(o.co, rel, o.g), co = cmp.co;
    const hd = cmp.h.map(h => Math.round(h * 10)), gd = cmp.idx.map(i => Math.round(o.g[i]));
    let cur = null, ck = null;
    for (let i = 0; i < co.length; i++) {
      const k = key(co[i]);
      if (k !== ck) { if (cur) { cur.push(co[i]); cur.h.push(hd[i]); cur.g.push(gd[i]); } ck = k; cur = [co[i]]; cur.h = [hd[i]]; cur.g = [gd[i]]; if (!tiles.has(k)) tiles.set(k, []); tiles.get(k).push([ty, st, svc, gauge, cur]); } // 跨區塊那一小段只放在前一塊
      else { cur.push(co[i]); cur.h.push(hd[i]); cur.g.push(gd[i]); }
    }
  });
  for (const [k, list] of tiles) {
    const w = list.filter(x => x[4].length > 1).map(([ty, st, svc, gauge, co]) => {
      const e = []; let px = 0, py = 0;
      for (const p of co) { const x = Math.round(p[0] * 1e5), y = Math.round(p[1] * 1e5); e.push(x - px, y - py); px = x; py = y; }
      return [ty, st, svc, gauge, e, co.h, co.g]; // 高度單位 0.1 公尺；地面海拔單位 1 公尺（開啟地形時用）
    });
    if (w.length) { await writeJSON(path.join(TDIR, k + '.json'), { w }); nTiles++; }
  }
  await writeJSON(path.join(TDIR, 'index.json'), { tile: TILE, keys: [...tiles.keys()].sort() });
}
if (net.posFixed?.length) console.log(`捷運車站座標改用 OSM 停車點：${net.posFixed.join('、')}`);
if (fin) console.log(`貼合實際軌道：${fin.moved} 個車站移到軌道上，${fin.covered}／${net.segs.length} 個路段有對應的 OSM 軌道，${fin.routed}／${fin.tried} 個行車方向在實際軌道網上找到路徑（其中 ${net.relaxed || 0} 個放寬條件才找到，${net.shortFixed || 0} 個極短路段直接連接，${net.sameTrack || 0} 個路段兩方向共用同一條軌道（單線或找不到另一條），${net.tnet?.bridged || 0} 處斷開的軌道端點接起來，補了 ${net.contAdded || 0} 條讓前後段同股直通的路徑，其中 ${net.newStops || 0} 條停在原本沒有停車點的股道）；軌道檔 ${nTiles} 塊（${nTrk} 段軌道）`);
// 找不到實際軌道路徑的區間，寫成診斷檔，方便除錯
if (net.diag) {
  await writeJSON(path.join(OUT, 'debug', 'routing.json'), { generated: new Date().toISOString(), failures: net.diag, continuity: net.contDiag || [] });
  // 除錯：新加的捷運系統原始資料長什麼樣子（各取前幾筆）
  { const smp = {}; const cut = v => Array.isArray(v) ? v.slice(0, 3).map(cut) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cut(x)])) : v;
    for (const op of METRO) if (!['TRTC', 'KRTC'].includes(op)) for (const k of ['s2s', 'frequency', 'stationtimetable', 'stationofline']) { const v = raw[`metro-${op}-${k}`]; if (v) smp[`${op}-${k}`] = { n: Array.isArray(v) ? v.length : null, sample: cut(v) }; }
    await writeJSON(path.join(OUT, 'debug', 'metro-raw-sample.json'), smp); }
  if (fin.dispatch?.diag) await writeJSON(path.join(OUT, 'debug', 'dispatch.json'), { generated: new Date().toISOString(), ...fin.dispatch.diag });
  const by = {}; for (const d of net.diag) { const k = d.sys + ' ' + d.fail; by[k] = (by[k] || 0) + 1; }
  if (net.diag.length) console.log('找不到路徑的原因：' + Object.entries(by).map(([k, v]) => `${k} ${v}`).join('、') + '（詳細列表在 docs/data/debug/routing.json）');
}
if (dem) console.log(`地形高度：${dem.tiles.size - dem.missing.size} 塊地形圖磚可用${dem.missing.size ? `，${dem.missing.size} 塊缺少（那些地方高度只用相對值）` : ''}`);

for (const w of [...new Set(warn)].slice(0, 20)) console.warn('  注意：' + w);
const zc = { g: 0, e: 0, k: 0, u: 0 };
for (const s of net.segs) for (let i = 1; i < s.c.length; i++) zc[s.z[i]] += km(s.c[i - 1], s.c[i]);
console.log(`路段結構：地面 ${zc.g.toFixed(0)} 公里、高架 ${zc.e.toFixed(0)} 公里、路堤 ${zc.k.toFixed(0)} 公里、地下 ${zc.u.toFixed(0)} 公里`);
if (fin.dispatch) { const D = fin.dispatch; console.log(`派車：${D.steps} 個行駛段，保留 ${D.kept} 條股道路徑；${D.conflicts} 段無法避開別的列車（${Object.entries(D.diag?.conflictBySys || {}).map(([k, v]) => k + ' ' + v).join('、') || '無'}）、${D.jumps} 處前後股道接不上、待避 ${D.holds} 次（共 ${D.holdMin} 分，最長 ${D.maxHold} 分），${D.sec.toFixed(1)} 秒`); }
console.log(`完成：${net.stations.length} 站、${net.segs.length} 路段、${paths.length} 條路徑；班次 台鐵 ${counts.tra}、高鐵 ${counts.thsr}、捷運 ${counts.mrt}` +
  (noPath ? `；${noPath} 段找不到路網路徑，以直線代替` : ''));

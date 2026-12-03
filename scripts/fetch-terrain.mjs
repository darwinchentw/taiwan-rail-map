// 下載台灣範圍的 Mapterhorn 地形圖磚（z0–12，terrarium 編碼、512 像素 WebP），存到 docs/terrain/{z}/{x}/{y}.webp
// 網頁顯示的地形和建資料時算軌道高度用的是「同一份」圖磚，兩邊才會完全對齊
// 只需要跑一次（之後地形不會變）：node scripts/fetch-terrain.mjs
// 資料來源：Mapterhorn（https://mapterhorn.com/attribution/），以 PMTiles 格式公開；這裡自己實作 PMTiles v3 的讀取，用 HTTP Range 只抓需要的部分

import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'docs', 'terrain');
const SRC = process.env.TERRAIN_PMTILES || 'https://download.mapterhorn.com/planet.pmtiles';
// 台灣本島鐵路範圍（含少許邊界），經度、緯度
const BBOX = [119.9, 21.85, 122.1, 25.35], MAXZ = 12;

async function range(offset, length) {
  for (let t = 0; t < 5; t++) {
    try {
      const r = await fetch(SRC, { headers: { Range: `bytes=${offset}-${offset + length - 1}` } });
      if (r.status !== 206 && r.status !== 200) throw new Error('HTTP ' + r.status);
      const b = Buffer.from(await r.arrayBuffer());
      if (r.status === 200) return b.subarray(offset, offset + length); // 伺服器不支援 Range 時回整個檔（不太可能）
      return b;
    } catch (e) { if (t === 4) throw e; await new Promise(r => setTimeout(r, 2000 * (t + 1))); }
  }
}
const u64 = (b, o) => Number(b.readBigUInt64LE(o));
function decompress(buf, c) {
  if (c === 1 || c === 0) return buf;
  if (c === 2) return zlib.gunzipSync(buf);
  if (c === 3) return zlib.brotliDecompressSync(buf);
  throw new Error('不支援的壓縮格式 ' + c);
}
function readVarint(b, st) { let v = 0, s = 1, x; do { x = b[st.p++]; v += (x & 0x7f) * s; s *= 128; } while (x & 0x80); return v; }
function parseDir(b) {
  const st = { p: 0 }, n = readVarint(b, st), E = [];
  let last = 0;
  for (let i = 0; i < n; i++) { last += readVarint(b, st); E.push({ id: last }); }
  for (let i = 0; i < n; i++) E[i].run = readVarint(b, st);
  for (let i = 0; i < n; i++) E[i].len = readVarint(b, st);
  for (let i = 0; i < n; i++) { const v = readVarint(b, st); E[i].off = v === 0 && i > 0 ? E[i - 1].off + E[i - 1].len : v - 1; }
  return E;
}
// z/x/y → PMTiles 的 tile id（希爾伯特曲線順序）
function tileId(z, x, y) {
  let acc = 0; for (let i = 0; i < z; i++) acc += 4 ** i;
  let d = 0; const p = [x, y];
  for (let s = 2 ** (z - 1); s >= 1; s /= 2) {
    const rx = (p[0] & s) > 0 ? 1 : 0, ry = (p[1] & s) > 0 ? 1 : 0;
    d += s * s * ((3 * rx) ^ ry);
    if (ry === 0) { if (rx === 1) { p[0] = s - 1 - p[0]; p[1] = s - 1 - p[1]; } const t = p[0]; p[0] = p[1]; p[1] = t; }
  }
  return acc + d;
}
const lon2x = (lon, z) => Math.floor((lon + 180) / 360 * 2 ** z);
const lat2y = (lat, z) => { const r = lat * Math.PI / 180; return Math.floor((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2 * 2 ** z); };

const H = await range(0, 127);
if (H.toString('ascii', 0, 7) !== 'PMTiles' || H[7] !== 3) throw new Error('不是 PMTiles v3');
const hdr = { rootOff: u64(H, 8), rootLen: u64(H, 16), leafOff: u64(H, 40), dataOff: u64(H, 56), ic: H[97], tc: H[98], type: H[99] };
if (hdr.type !== 4 && hdr.type !== 2) console.log('注意：圖磚格式代碼', hdr.type, '（4＝WebP）');
const dirCache = new Map();
async function dir(off, len) { const k = off + ':' + len; if (!dirCache.has(k)) dirCache.set(k, parseDir(decompress(await range(off, len), hdr.ic))); return dirCache.get(k); }
async function find(id) {
  let D = await dir(hdr.rootOff, hdr.rootLen);
  for (let depth = 0; depth < 4; depth++) {
    let lo = 0, hi = D.length - 1, e = null;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (D[m].id <= id) { e = D[m]; lo = m + 1; } else hi = m - 1; }
    if (!e) return null;
    if (e.run === 0) { D = await dir(hdr.leafOff + e.off, e.len); continue; } // 指向下一層目錄
    return id < e.id + e.run ? e : null;
  }
  return null;
}

const jobs = [];
for (let z = 0; z <= MAXZ; z++) for (let x = lon2x(BBOX[0], z); x <= lon2x(BBOX[2], z); x++) for (let y = lat2y(BBOX[3], z); y <= lat2y(BBOX[1], z); y++) jobs.push([z, x, y]);
console.log(`地形圖磚：z0–${MAXZ} 共 ${jobs.length} 塊（${SRC}）`);
let i = 0, ok = 0, skip = 0, none = 0, bytes = 0;
async function worker() {
  while (i < jobs.length) {
    const [z, x, y] = jobs[i++], f = path.join(OUT, String(z), String(x), y + '.webp');
    try { await fs.access(f); skip++; continue; } catch {}
    const e = await find(tileId(z, x, y));
    if (!e) { none++; continue; }
    const data = decompress(await range(hdr.dataOff + e.off, e.len), hdr.tc);
    await fs.mkdir(path.dirname(f), { recursive: true }); await fs.writeFile(f, data); ok++; bytes += data.length;
    if ((ok + skip) % 200 === 0) console.log(`  ${ok + skip}／${jobs.length}`);
  }
}
await Promise.all(Array.from({ length: 6 }, worker));
await fs.writeFile(path.join(OUT, 'meta.json'), JSON.stringify({ source: SRC, attribution: 'Mapterhorn https://mapterhorn.com/attribution/', bounds: BBOX, minzoom: 0, maxzoom: MAXZ, encoding: 'terrarium', tileSize: 512, format: 'webp' }));
console.log(`完成：新下載 ${ok} 塊（${(bytes / 1e6).toFixed(1)} MB）、已存在 ${skip} 塊、來源沒有 ${none} 塊`);

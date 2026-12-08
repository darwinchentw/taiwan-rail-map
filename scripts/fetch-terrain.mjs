// Download Mapterhorn terrain tiles for Taiwan (z0–12, terrarium encoding, 512 px WebP) into docs/terrain/{z}/{x}/{y}.webp
// The terrain shown on the web page and the tiles used for track heights when building data are the same set, so the two line up exactly
// Only needs to run once (terrain does not change afterwards): node scripts/fetch-terrain.mjs
// Source: Mapterhorn (https://mapterhorn.com/attribution/), published as PMTiles; PMTiles v3 reading is implemented here, using HTTP Range to fetch only the parts needed

import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'docs', 'terrain');
const SRC = process.env.TERRAIN_PMTILES || 'https://download.mapterhorn.com/planet.pmtiles';
// Bounding box of the railways on Taiwan's main island (with a little margin), longitude and latitude
const BBOX = [119.9, 21.85, 122.1, 25.35], MAXZ = 12;

async function range(offset, length) {
  for (let t = 0; t < 5; t++) {
    try {
      const r = await fetch(SRC, { headers: { Range: `bytes=${offset}-${offset + length - 1}` } });
      if (r.status !== 206 && r.status !== 200) throw new Error('HTTP ' + r.status);
      const b = Buffer.from(await r.arrayBuffer());
      if (r.status === 200) return b.subarray(offset, offset + length); // Server does not support Range and returns the whole file (unlikely)
      return b;
    } catch (e) { if (t === 4) throw e; await new Promise(r => setTimeout(r, 2000 * (t + 1))); }
  }
}
const u64 = (b, o) => Number(b.readBigUInt64LE(o));
function decompress(buf, c) {
  if (c === 1 || c === 0) return buf;
  if (c === 2) return zlib.gunzipSync(buf);
  if (c === 3) return zlib.brotliDecompressSync(buf);
  throw new Error('Unsupported compression ' + c);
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
// z/x/y → PMTiles tile id (Hilbert curve order)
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
if (H.toString('ascii', 0, 7) !== 'PMTiles' || H[7] !== 3) throw new Error('Not PMTiles v3');
const hdr = { rootOff: u64(H, 8), rootLen: u64(H, 16), leafOff: u64(H, 40), dataOff: u64(H, 56), ic: H[97], tc: H[98], type: H[99] };
if (hdr.type !== 4 && hdr.type !== 2) console.log('Note: tile format code', hdr.type, ' (4 = WebP)');
const dirCache = new Map();
async function dir(off, len) { const k = off + ':' + len; if (!dirCache.has(k)) dirCache.set(k, parseDir(decompress(await range(off, len), hdr.ic))); return dirCache.get(k); }
async function find(id) {
  let D = await dir(hdr.rootOff, hdr.rootLen);
  for (let depth = 0; depth < 4; depth++) {
    let lo = 0, hi = D.length - 1, e = null;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (D[m].id <= id) { e = D[m]; lo = m + 1; } else hi = m - 1; }
    if (!e) return null;
    if (e.run === 0) { D = await dir(hdr.leafOff + e.off, e.len); continue; } // Points to the next directory level
    return id < e.id + e.run ? e : null;
  }
  return null;
}

const jobs = [];
for (let z = 0; z <= MAXZ; z++) for (let x = lon2x(BBOX[0], z); x <= lon2x(BBOX[2], z); x++) for (let y = lat2y(BBOX[3], z); y <= lat2y(BBOX[1], z); y++) jobs.push([z, x, y]);
console.log(`Terrain tiles: z0–${MAXZ}, ${jobs.length} tiles (${SRC})`);
let i = 0, ok = 0, skip = 0, none = 0, bytes = 0;
async function worker() {
  while (i < jobs.length) {
    const [z, x, y] = jobs[i++], f = path.join(OUT, String(z), String(x), y + '.webp');
    try { await fs.access(f); skip++; continue; } catch {}
    const e = await find(tileId(z, x, y));
    if (!e) { none++; continue; }
    const data = decompress(await range(hdr.dataOff + e.off, e.len), hdr.tc);
    await fs.mkdir(path.dirname(f), { recursive: true }); await fs.writeFile(f, data); ok++; bytes += data.length;
    if ((ok + skip) % 200 === 0) console.log(`  ${ok + skip}/${jobs.length}`);
  }
}
await Promise.all(Array.from({ length: 6 }, worker));
await fs.writeFile(path.join(OUT, 'meta.json'), JSON.stringify({ source: SRC, attribution: 'Mapterhorn https://mapterhorn.com/attribution/', bounds: BBOX, minzoom: 0, maxzoom: MAXZ, encoding: 'terrarium', tileSize: 512, format: 'webp' }));
console.log(`Done: ${ok} newly downloaded (${(bytes / 1e6).toFixed(1)} MB), ${skip} already present, ${none} missing at the source`);

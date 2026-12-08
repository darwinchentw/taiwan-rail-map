// Digital elevation model (terrain height): AWS Terrain Tiles (terrarium PNG, free and public, about 30 m resolution in Taiwan)
// Only tiles the railways pass through are downloaded, stored in data/raw/dem/, and not refetched afterwards
// Includes a tiny built-in PNG decoder, so no extra packages are needed

import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';

const URL_TMPL = process.env.DEM_URL || 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';

function decodePNG(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('Not a PNG');
  let off = 8, w = 0, h = 0, depth = 0, ctype = 0;
  const idat = [];
  while (off < buf.length) {
    const len = buf.readUInt32BE(off), type = buf.toString('ascii', off + 4, off + 8), data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') { w = data.readUInt32BE(0); h = data.readUInt32BE(4); depth = data[8]; ctype = data[9]; }
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  if (depth !== 8 || (ctype !== 2 && ctype !== 6)) throw new Error(`Unsupported PNG format (depth ${depth}, color ${ctype})`);
  const bpp = ctype === 2 ? 3 : 4, stride = w * bpp, raw = zlib.inflateSync(Buffer.concat(idat)), out = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)), row = y * stride, prev = row - stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[row + x - bpp] : 0, b = y ? out[prev + x] : 0, c = x >= bpp && y ? out[prev + x - bpp] : 0;
      let v = src[x];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      out[row + x] = v & 255;
    }
  }
  const el = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) el[i] = out[i * bpp] * 256 + out[i * bpp + 1] + out[i * bpp + 2] / 256 - 32768;
  return { w, h, el };
}

export class DEM {
  constructor(dir, z = 12) { this.dir = dir; this.z = z; this.n = 2 ** z; this.tiles = new Map(); this.missing = new Set(); }
  px(lng, lat) {
    const x = (lng + 180) / 360 * this.n * 256, s = Math.sin(lat * Math.PI / 180);
    const y = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * this.n * 256;
    return [x, y];
  }
  keysFor(points) {
    const k = new Set();
    for (const [lng, lat] of points) { const [x, y] = this.px(lng, lat); k.add(Math.floor(x / 256) + '_' + Math.floor(y / 256)); }
    return k;
  }
  async fetchAll(keys, log = console.log) {
    await fs.mkdir(this.dir, { recursive: true });
    const need = [];
    for (const k of keys) { try { await fs.access(path.join(this.dir, k + '.png')); } catch { need.push(k); } }
    if (!need.length) return 0;
    log(`Downloading ${need.length} terrain tiles (${keys.size - need.length} already present)…`);
    let i = 0, ok = 0, fail = 0;
    const worker = async () => {
      while (i < need.length) {
        const k = need[i++], [x, y] = k.split('_');
        const url = URL_TMPL.replace('{z}', this.z).replace('{x}', x).replace('{y}', y);
        for (let t = 0; t < 3; t++) {
          try { const r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status); await fs.writeFile(path.join(this.dir, k + '.png'), Buffer.from(await r.arrayBuffer())); ok++; break; }
          catch (e) { if (t === 2) fail++; else await new Promise(r => setTimeout(r, 2000)); }
        }
      }
    };
    await Promise.all(Array.from({ length: 8 }, worker));
    log(`  Terrain tiles: ${ok} succeeded, ${fail} failed`);
    return ok;
  }
  tile(k) {
    if (this.tiles.has(k)) return this.tiles.get(k);
    let t = null;
    try { t = decodePNG(readFileSync(path.join(this.dir, k + '.png'))); } catch { this.missing.add(k); }
    this.tiles.set(k, t); return t;
  }
  // Bilinear interpolation; returns null when there is no tile
  elev(lng, lat) {
    const [x, y] = this.px(lng, lat), fx = x - 0.5, fy = y - 0.5, x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
    const at = (gx, gy) => { const t = this.tile(Math.floor(gx / 256) + '_' + Math.floor(gy / 256)); if (!t) return null; return t.el[((gy % 256) + 256) % 256 * 256 + ((gx % 256) + 256) % 256]; };
    const a = at(x0, y0), b = at(x0 + 1, y0), c = at(x0, y0 + 1), d = at(x0 + 1, y0 + 1);
    if (a == null || b == null || c == null || d == null) return null;
    return a * (1 - tx) * (1 - ty) + b * tx * (1 - ty) + c * (1 - tx) * ty + d * tx * ty;
  }
}


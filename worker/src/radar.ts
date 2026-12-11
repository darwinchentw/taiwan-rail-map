// Live radar for the rain layer: CWA 雷達整合回波格點 (O-A0059-001, QPESUMS), every 10 minutes.
// The full grid is 921 x 881 points 0.0125 deg apart from 115.0E 18.0N (TWD67), listed west to east, then south to north,
// as comma-separated dBZ (-99 / -999 for no data). The page only needs Taiwan, Penghu, Kinmen and Matsu,
// so the Worker crops it and sends one byte per cell: 0 = no echo, otherwise the rounded dBZ (1-100).
import { cached, type CacheEnv } from './cache';

export interface RadarEnv extends CacheEnv {
  CWA_API_KEY?: string;
}

export interface RadarGrid {
  /** Observation time, ISO 8601 with +08:00. */
  time: string;
  /** South-west corner of the first cell, degrees (WGS84). */
  lon0: number;
  lat0: number;
  /** Cell size, degrees. */
  res: number;
  nx: number;
  ny: number;
  /** Strongest echo in the crop, dBZ (for checking). */
  max: number;
  /** The first few values with echo as written by CWA (for checking the number format). */
  sample: string[];
  /** nx * ny bytes, west to east, then south to north, base64. */
  data: string;
}

export const RADAR_TTL_SEC = 600;
const TWD67_TO_WGS84 = { lon: 0.0082, lat: -0.0019 };
const URL_BASE = 'https://opendata.cwa.gov.tw/fileapi/v1/opendataapi/O-A0059-001';
// Crop: Kinmen (118.2E) to east of Lanyu (122.4E), south of Eluanbi (21.8N) to Matsu (26.4N).
export const CROP = { west: 118.0, east: 122.5, south: 21.75, north: 26.5 };
const DEFAULT = { lon0: 115.0, lat0: 18.0, res: 0.0125, nx: 921, ny: 881 };

export const hasCwa = (env: RadarEnv): boolean => !!env.CWA_API_KEY;

/**
 * Find the grid text and the named fields without JSON.parse: parsing ~5 MB costs most of a Worker's CPU budget.
 * Fields come either as "Key": value or as {"parameterName": "Key", "parameterValue": "value"}.
 */
function fields(text: string): { meta: Map<string, string>; content: [number, number] | null } {
  const meta = new Map<string, string>();
  let content: [number, number] | null = null;
  // The grid: the longest "content" string.
  const re = /"content"\s*:\s*"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const start = m.index + m[0].length, end = text.indexOf('"', start);
    if (end < 0) break;
    if (end - start > 10000 && (!content || end - start > content[1] - content[0])) content = [start, end];
    re.lastIndex = end + 1;
  }
  const rest = content ? text.slice(0, content[0]) + text.slice(content[1]) : text;
  for (const p of rest.matchAll(/"parameterName"\s*:\s*"([^"]+)"\s*,\s*"parameterValue"\s*:\s*"?([^",}]+)/g)) meta.set(p[1].toLowerCase(), p[2].trim());
  for (const p of rest.matchAll(/"([A-Za-z]+)"\s*:\s*"?([^",{}\[\]]+)"?\s*[,}]/g)) {
    const k = p[1].toLowerCase();
    if (!meta.has(k)) meta.set(k, p[2].trim());
  }
  return { meta, content };
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
/** Base64 straight from bytes (btoa over a binary string costs several ms for this size). */
function base64(b: Uint8Array): string {
  const parts: string[] = [];
  let line = '';
  let i = 0;
  for (; i + 2 < b.length; i += 3) {
    const n = (b[i] << 16) | (b[i + 1] << 8) | b[i + 2];
    line += B64[n >> 18] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63];
    if (line.length >= 4096) { parts.push(line); line = ''; }
  }
  if (i < b.length) {
    const n = (b[i] << 16) | ((b[i + 1] ?? 0) << 8);
    line += B64[n >> 18] + B64[(n >> 12) & 63] + (i + 1 < b.length ? B64[(n >> 6) & 63] : '=') + '=';
  }
  parts.push(line);
  return parts.join('');
}

const num = (m: Map<string, string>, key: string, d: number): number => {
  const v = parseFloat(m.get(key.toLowerCase()) ?? '');
  return Number.isFinite(v) ? v : d;
};

/** Parse the CWA document and crop it. Exported for tests. */
export function parseRadar(text: string): RadarGrid {
  const { meta, content } = fields(text);
  if (!content) throw new Error('radar: no content');
  const lon0 = num(meta, 'StartPointLongitude', DEFAULT.lon0);
  const lat0 = num(meta, 'StartPointLatitude', DEFAULT.lat0);
  const res = num(meta, 'GridResolution', DEFAULT.res);
  const NX = Math.round(num(meta, 'GridDimensionX', DEFAULT.nx));
  const NY = Math.round(num(meta, 'GridDimensionY', DEFAULT.ny));
  const time = meta.get('datetime') ?? '';

  const x0 = Math.max(0, Math.floor((CROP.west - lon0) / res));
  const x1 = Math.min(NX, Math.ceil((CROP.east - lon0) / res));
  const y0 = Math.max(0, Math.floor((CROP.south - lat0) / res));
  const y1 = Math.min(NY, Math.ceil((CROP.north - lat0) / res));
  const nx = x1 - x0, ny = y1 - y0;
  if (nx <= 0 || ny <= 0) throw new Error('radar: crop outside grid');
  const out = new Uint8Array(nx * ny);

  // One pass over the text without splitting it: the full grid is ~800k numbers (~5 MB).
  const s = text;
  const n = content[1];
  let i = content[0], idx = 0, max = 0;
  const sample: string[] = [];
  const last = y1 * NX; // nothing after the last cropped row is needed
  while (i < n && idx < last) {
    let c = s.charCodeAt(i);
    while (c === 32 || c === 10 || c === 13 || c === 9) c = s.charCodeAt(++i);
    const y = (idx / NX) | 0, x = idx - y * NX;
    if (c === 45 || y < y0 || x < x0 || x >= x1) {
      // negative (no data / no echo) or outside the crop: skip to the next comma
      i = s.indexOf(',', i);
      if (i < 0) break;
    } else {
      // A value with echo. parseFloat, not a hand parser: the file may write numbers like 2.75E+01.
      // Only cells with echo inside the crop get here, so this costs little.
      const j = s.indexOf(',', i);
      const tok = s.slice(i, j < 0 ? n : j);
      const v = parseFloat(tok);
      if (v >= 0.5) {
        out[(y - y0) * nx + (x - x0)] = Math.min(100, Math.round(v));
        if (v > max) max = v;
        if (sample.length < 5) sample.push(tok.trim());
      }
      i = j;
      if (i < 0) break;
    }
    i++; // comma
    idx++;
  }

  // Grid points are cell centres in TWD67: move to the cell's south-west corner and to WGS84
  // (main-island shift: +0.0082 deg longitude, -0.0019 deg latitude).
  return {
    time,
    lon0: lon0 + (x0 - 0.5) * res + TWD67_TO_WGS84.lon,
    lat0: lat0 + (y0 - 0.5) * res + TWD67_TO_WGS84.lat,
    res, nx, ny,
    max: Math.round(max * 10) / 10,
    sample,
    data: base64(out),
  };
}

export async function handleRadar(env: RadarEnv, ctx: ExecutionContext | null): Promise<RadarGrid> {
  if (!hasCwa(env)) throw new Error('CWA_API_KEY is missing');
  // A new grid comes only every 10 minutes, so fetching more often gains nothing. Each grid is ~5 MB of the
  // CWA daily allowance (一般會員: 2 GB/day for file downloads); 10 minutes means at most 144 fetches, ~0.7 GB.
  return cached(env, ctx, 'radar:O-A0059-001', RADAR_TTL_SEC, async () => {
    const res = await fetch(`${URL_BASE}?Authorization=${encodeURIComponent(env.CWA_API_KEY ?? '')}&format=JSON`, {
      headers: { accept: 'application/json' },
      cf: { cacheTtl: RADAR_TTL_SEC },
    });
    if (!res.ok) throw new Error(`radar: CWA HTTP ${res.status}`);
    return parseRadar(await res.text());
  });
}

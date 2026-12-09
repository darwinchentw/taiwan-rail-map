// Small, dependency-free geodesy helpers shared by worker + frontend.

export const EARTH_R = 6_371_008.8;
export const DEG = Math.PI / 180;
export const FT_TO_M = 0.3048;
export const KT_TO_MPS = 0.514444;
export const NM_TO_M = 1852;

export function haversine(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const dLat = (lat2 - lat1) * DEG;
  const dLon = (lon2 - lon1) * DEG;
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * DEG) * Math.cos(lat2 * DEG) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Initial bearing from point 1 to point 2, degrees clockwise from true north (0..360). */
export function bearing(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const y = Math.sin((lon2 - lon1) * DEG) * Math.cos(lat2 * DEG);
  const x =
    Math.cos(lat1 * DEG) * Math.sin(lat2 * DEG) -
    Math.sin(lat1 * DEG) * Math.cos(lat2 * DEG) * Math.cos((lon2 - lon1) * DEG);
  return (Math.atan2(y, x) / DEG + 360) % 360;
}

/** Move a point by `dist` meters along `brg` degrees (flat-earth approximation, fine for < 50 km steps). */
export function offset(lat: number, lon: number, brg: number, dist: number): [number, number] {
  const dLat = (dist * Math.cos(brg * DEG)) / EARTH_R / DEG;
  const dLon = (dist * Math.sin(brg * DEG)) / (EARTH_R * Math.cos(lat * DEG)) / DEG;
  return [lat + dLat, lon + dLon];
}

/** Signed smallest difference b - a in degrees, in (-180, 180]. */
export function angleDiff(a: number, b: number): number {
  let d = ((b - a) % 360 + 540) % 360 - 180;
  if (d === -180) d = 180;
  return d;
}

export function wrap360(a: number): number {
  return ((a % 360) + 360) % 360;
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

// ---------------------------------------------------------------- time (Asia/Taipei, UTC+8, no DST)

export const TAIPEI_OFFSET_MS = 8 * 3600_000;

export function taipeiDate(now: number): string {
  return new Date(now + TAIPEI_OFFSET_MS).toISOString().slice(0, 10);
}

/** "HH:mm" on a Taipei calendar date → epoch ms. */
export function taipeiTimeToEpoch(date: string, hhmm: string): number {
  return Date.parse(`${date}T${hhmm.slice(0, 5)}:00+08:00`);
}

/** Normalise TDX local timestamps ("2026-12-09T13:25" or with seconds/offset) to ISO with +08:00. */
export function normalizeTaipeiIso(s: string | null | undefined): string | null {
  if (!s) return null;
  const t = s.trim();
  if (!t) return null;
  if (/[zZ]|[+-]\d\d:?\d\d$/.test(t)) return t;
  const withSec = /T\d\d:\d\d$/.test(t) ? `${t}:00` : t;
  return `${withSec}+08:00`;
}

export function epochToTaipeiIso(ms: number): string {
  return new Date(ms + TAIPEI_OFFSET_MS).toISOString().slice(0, 19) + '+08:00';
}

// Defensive limits for untrusted upstream data (adsb.lol, TDX).

/** Read a JSON response body, refusing anything larger than `maxBytes`. */
export async function readJsonCapped<T>(res: Response, maxBytes: number, what: string): Promise<T> {
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > maxBytes) throw new Error(`${what}: response too large (${declared} B)`);
  const text = await res.text();
  if (text.length > maxBytes) throw new Error(`${what}: response too large (${text.length} B)`);
  return JSON.parse(text) as T;
}

/** Trim a string field to a sane length; non-strings become null. */
export function clip(v: unknown, max = 64): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
}

export const LIMITS = {
  /** adsb.lol 250 NM query is normally < 1 MB */
  adsbBytes: 8 * 1024 * 1024,
  adsbAircraft: 4000,
  /** TDX bulk FIDS / name tables */
  tdxBytes: 24 * 1024 * 1024,
  fidsRows: 20000,
  tokenBytes: 64 * 1024,
};

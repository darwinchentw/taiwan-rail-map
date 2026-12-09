// TDX (Transport Data eXchange, 交通部運輸資料流通服務) OAuth2 client with token caching.

import { cached, type CacheEnv } from './cache';
import { LIMITS, readJsonCapped } from './limits';

export interface TdxEnv extends CacheEnv {
  TDX_CLIENT_ID?: string;
  TDX_CLIENT_SECRET?: string;
}

const TOKEN_URL = 'https://tdx.transportdata.tw/auth/realms/TDXConnect/protocol/openid-connect/token';
export const TDX_BASE = 'https://tdx.transportdata.tw/api/basic';

export function hasTdx(env: TdxEnv): boolean {
  return !!(env.TDX_CLIENT_ID && env.TDX_CLIENT_SECRET);
}

let memToken: { token: string; expires: number } | null = null;

async function fetchToken(env: TdxEnv): Promise<{ token: string; expires: number }> {
  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: env.TDX_CLIENT_ID ?? '',
    client_secret: env.TDX_CLIENT_SECRET ?? '',
  });
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  });
  if (!res.ok) throw new Error(`TDX token ${res.status}`);
  const j = await readJsonCapped<{ access_token: string; expires_in: number }>(res, LIMITS.tokenBytes, 'TDX token');
  if (typeof j.access_token !== 'string' || typeof j.expires_in !== 'number') throw new Error('TDX token: malformed');
  return { token: j.access_token, expires: Date.now() + (j.expires_in - 120) * 1000 };
}

export async function tdxToken(env: TdxEnv, ctx: ExecutionContext | null): Promise<string> {
  if (memToken && memToken.expires > Date.now()) return memToken.token;
  // TDX tokens live ~24 h; cache in the edge layers just under their lifetime.
  const t = await cached(env, ctx, 'tdx:token', 6 * 3600, () => fetchToken(env));
  if (t.expires <= Date.now()) {
    memToken = await fetchToken(env);
    return memToken.token;
  }
  memToken = t;
  return t.token;
}

export async function tdxGet<T>(env: TdxEnv, ctx: ExecutionContext | null, path: string): Promise<T> {
  const token = await tdxToken(env, ctx);
  const url = path.startsWith('http') ? path : TDX_BASE + path;
  const res = await fetch(url, {
    headers: { authorization: `Bearer ${token}`, 'accept-encoding': 'br,gzip' },
  });
  if (res.status === 401) {
    memToken = null;
  }
  if (!res.ok) throw new Error(`TDX ${path} → ${res.status}`);
  return readJsonCapped<T>(res, LIMITS.tdxBytes, `TDX ${path}`);
}

export interface TdxName {
  Zh_tw?: string;
  En?: string;
}

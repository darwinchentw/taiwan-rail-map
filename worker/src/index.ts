// Cloudflare Worker entry: unified, edge-cached JSON API for the Taiwan airspace map.
//
//   GET /api/flights            live ADS-B + TDX FIDS enrichment            (8 s)
//   GET /api/fids?airport=TPE   per-airport departures / arrivals board     (90 s)
//   GET /api/health             liveness check
//
// Hardening:
//   - CORS allow-list (ALLOWED_ORIGINS); browser requests from other origins get 403
//   - per-IP rate limit via the optional API_LIMITER binding
//   - upstream error details are logged, never returned to clients
//   - only GET / OPTIONS, fixed routes, airport parameter validated against the 17 codes

import { TW_AIRPORT_BY_IATA } from '../../airspace/shared/reference';
import { handleFids, handleFlights } from './flights';
import type { TdxEnv } from './tdx';

/** Cloudflare Workers Rate Limiting binding (configured in wrangler.toml). */
interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env extends TdxEnv {
  /** Comma-separated list of allowed browser origins. "*" allows any (not recommended in production). */
  ALLOWED_ORIGINS?: string;
  API_LIMITER?: RateLimiter;
}

function allowedOrigins(env: Env): string[] {
  return (env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** null = request carries an Origin that is not allowed. */
function corsHeaders(req: Request, env: Env): Record<string, string> | null {
  const allowed = allowedOrigins(env);
  const origin = req.headers.get('origin');
  const base = {
    'access-control-allow-methods': 'GET, OPTIONS',
    'access-control-allow-headers': 'content-type',
    'access-control-max-age': '86400',
    vary: 'origin',
  };
  if (allowed.includes('*')) return { ...base, 'access-control-allow-origin': '*' };
  if (!origin) return base; // same-origin / non-browser request: no CORS headers needed
  if (allowed.includes(origin)) return { ...base, 'access-control-allow-origin': origin };
  return null;
}

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
};

function json(data: unknown, cors: Record<string, string>, maxAge: number, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': maxAge > 0 ? `public, max-age=${maxAge}` : 'no-store',
      ...SECURITY_HEADERS,
      ...cors,
    },
  });
}

export default {
  async fetch(req: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const cors = corsHeaders(req, env);
    if (!cors) return json({ error: 'origin not allowed' }, {}, 0, 403);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method !== 'GET') return json({ error: 'method not allowed' }, cors, 0, 405);

    if (env.API_LIMITER) {
      const ip = req.headers.get('cf-connecting-ip') ?? 'unknown';
      const { success } = await env.API_LIMITER.limit({ key: ip });
      if (!success) return json({ error: 'rate limited' }, { ...cors, 'retry-after': '60' }, 0, 429);
    }

    const url = new URL(req.url);
    try {
      switch (url.pathname) {
        case '/api/flights':
          return json(await handleFlights(env, ctx), cors, 4);
        case '/api/fids': {
          const airport = (url.searchParams.get('airport') ?? '').toUpperCase();
          if (!TW_AIRPORT_BY_IATA[airport]) return json({ error: 'unknown airport' }, cors, 0, 400);
          return json(await handleFids(env, ctx, airport), cors, 30);
        }
        case '/api/health':
          return json({ ok: true }, cors, 0);
        default:
          return json({ error: 'not found' }, cors, 0, 404);
      }
    } catch (err) {
      // Details go to Workers logs only; clients get a generic message.
      console.error('[api]', url.pathname, err instanceof Error ? err.message : err);
      return json({ error: 'upstream unavailable' }, cors, 0, 502);
    }
  },
} satisfies ExportedHandler<Env>;

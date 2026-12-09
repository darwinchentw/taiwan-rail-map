// Three-tier edge cache: isolate memory → Cache API (caches.default) → optional KV.
// - Memory dedupes concurrent requests inside one isolate (stampede protection).
// - Cache API shares results across isolates in the same colo (no-op on *.workers.dev).
// - KV (optional binding EDGE_KV) shares long-lived entries (TTL ≥ 60 s) globally.
// On upstream failure the last good value is served (stale-if-error).

export interface CacheEnv {
  EDGE_KV?: KVNamespace;
}

interface MemEntry {
  value: unknown;
  expires: number;
}

const mem = new Map<string, MemEntry>();
const inflight = new Map<string, Promise<unknown>>();

const CACHE_ORIGIN = 'https://edge-cache.taiwan-rail-map-airspace.internal/';

export async function cached<T>(
  env: CacheEnv,
  ctx: ExecutionContext | null,
  key: string,
  ttlSec: number,
  fetcher: () => Promise<T>,
): Promise<T> {
  const now = Date.now();
  const hit = mem.get(key);
  if (hit && hit.expires > now) return hit.value as T;

  const running = inflight.get(key);
  if (running) return running as Promise<T>;

  const p = (async () => {
    // Cache API
    const req = new Request(CACHE_ORIGIN + encodeURIComponent(key));
    try {
      const res = await caches.default.match(req);
      if (res) {
        const exp = Number(res.headers.get('x-expires') ?? 0);
        if (exp > Date.now()) {
          const value = (await res.json()) as T;
          mem.set(key, { value, expires: exp });
          return value;
        }
      }
    } catch {
      /* Cache API unavailable (local dev / workers.dev) */
    }
    // KV for long TTLs
    if (env.EDGE_KV && ttlSec >= 60) {
      try {
        const kv = await env.EDGE_KV.get<{ v: T; e: number }>(key, 'json');
        if (kv && kv.e > Date.now()) {
          mem.set(key, { value: kv.v, expires: kv.e });
          return kv.v;
        }
      } catch {
        /* ignore */
      }
    }

    try {
      const value = await fetcher();
      const expires = Date.now() + ttlSec * 1000;
      mem.set(key, { value, expires });
      const body = JSON.stringify(value);
      const store = async () => {
        try {
          await caches.default.put(
            req,
            new Response(body, {
              headers: {
                'content-type': 'application/json',
                'cache-control': `public, max-age=${ttlSec}`,
                'x-expires': String(expires),
              },
            }),
          );
        } catch {
          /* ignore */
        }
        if (env.EDGE_KV && ttlSec >= 60) {
          try {
            await env.EDGE_KV.put(key, JSON.stringify({ v: value, e: expires }), { expirationTtl: Math.max(60, ttlSec) });
          } catch {
            /* ignore */
          }
        }
      };
      if (ctx) ctx.waitUntil(store());
      else await store();
      return value;
    } catch (err) {
      if (hit) return hit.value as T; // stale-if-error
      throw err;
    }
  })();

  inflight.set(key, p);
  try {
    return await p;
  } finally {
    inflight.delete(key);
  }
}

import { test } from 'node:test';
import assert from 'node:assert/strict';

// Minimal Workers runtime shims: no Cache API storage, upstream always fails.
(globalThis as Record<string, unknown>).caches = { default: { match: async () => undefined, put: async () => {} } };
globalThis.fetch = async () => {
  throw new Error('secret-upstream-detail https://tdx.transportdata.tw/...');
};
const { default: worker } = await import('../src/index');

const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
const env = { ALLOWED_ORIGINS: 'https://map.example.com' };
const call = (path: string, init: RequestInit = {}, e: object = env) =>
  worker.fetch(new Request('https://api.example.com' + path, init), e as never, ctx);

test('allowed origin gets CORS headers', async () => {
  const res = await call('/api/health', { headers: { origin: 'https://map.example.com' } });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), 'https://map.example.com');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
});

test('foreign browser origin is rejected', async () => {
  const res = await call('/api/flights', { headers: { origin: 'https://evil.example' } });
  assert.equal(res.status, 403);
  assert.equal(res.headers.get('access-control-allow-origin'), null);
});

test('non-GET methods are refused', async () => {
  const res = await call('/api/flights', { method: 'POST' });
  assert.equal(res.status, 405);
});

test('airport parameter is validated', async () => {
  const res = await call('/api/fids?airport=../../etc');
  assert.equal(res.status, 400);
});

test('rate limiter blocks with 429', async () => {
  const limiter = { limit: async () => ({ success: false }) };
  const res = await call('/api/health', {}, { ...env, API_LIMITER: limiter });
  assert.equal(res.status, 429);
});

test('upstream failures fall back to demo data and never leak details', async () => {
  const res = await call('/api/flights');
  const body = await res.text();
  assert.equal(res.status, 200);
  assert.ok(!body.includes('secret-upstream-detail'));
  assert.ok(!body.includes('TDX_CLIENT'));
});

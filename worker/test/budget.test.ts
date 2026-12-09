import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadFids, refreshFidsSnapshot, taipeiDay, tdxCallsToday, _resetSnapshotMemo } from '../src/flights';

// Minimal in-memory KV.
function fakeKV() {
  const m = new Map<string, string>();
  return {
    m,
    async get(k: string, type?: string) {
      const v = m.get(k);
      if (v == null) return null;
      return type === 'json' ? JSON.parse(v) : v;
    },
    async put(k: string, v: string) {
      m.set(k, v);
    },
  };
}

const dep = { AirlineID: 'CI', FlightNumber: '101', DepartureAirportID: 'TPE', ArrivalAirportID: 'NRT', ScheduleDepartureTime: '2026-12-09T08:00', DepartureRemark: '準時' };
const arr = { AirlineID: 'BR', FlightNumber: '198', DepartureAirportID: 'NRT', ArrivalAirportID: 'TPE', ScheduleArrivalTime: '2026-12-09T13:00', ArrivalRemark: '已抵達' };

let tdxApiCalls = 0;
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.includes('/token')) return new Response(JSON.stringify({ access_token: 't', expires_in: 86400 }), { status: 200 });
  tdxApiCalls++;
  if (url.includes('FIDS/Airport/Departure')) return new Response(JSON.stringify([dep]), { status: 200 });
  if (url.includes('FIDS/Airport/Arrival')) return new Response(JSON.stringify([arr]), { status: 200 });
  return new Response('[]', { status: 200 });
}) as typeof fetch;
// Cache API isn't available under node; the code treats that as a miss.
(globalThis as { caches?: unknown }).caches = { default: { match: async () => undefined, put: async () => undefined } };

const keys = { TDX_CLIENT_ID: 'id', TDX_CLIENT_SECRET: 'secret' };

test('Taipei day rolls over at Taipei midnight', () => {
  assert.equal(taipeiDay(Date.parse('2026-12-09T15:59:00Z')), '2026-12-09');
  assert.equal(taipeiDay(Date.parse('2026-12-09T16:00:00Z')), '2026-12-10');
});

test('without keys or KV the cron does nothing and the boards are demo data', async () => {
  tdxApiCalls = 0;
  assert.equal(await refreshFidsSnapshot({}), 'no-tdx');
  assert.equal(await refreshFidsSnapshot({ ...keys }), 'no-kv');
  assert.equal(tdxApiCalls, 0);
  _resetSnapshotMemo();
  assert.equal((await loadFids({ ...keys }, null)).source, 'mock');
});

test('cron stores a snapshot that requests read without calling TDX', async () => {
  const kv = fakeKV();
  const env = { ...keys, EDGE_KV: kv as unknown as KVNamespace, TDX_DAILY_LIMIT: '50' };
  tdxApiCalls = 0;
  assert.equal(await refreshFidsSnapshot(env), 'ok');
  assert.equal(tdxApiCalls, 4); // 2 name tables (first run) + 2 boards
  assert.equal(await tdxCallsToday(env), 4);
  _resetSnapshotMemo();
  for (let i = 0; i < 100; i++) {
    const f = await loadFids(env, null);
    assert.equal(f.source, 'tdx');
    assert.equal(f.entries.length, 2);
  }
  assert.equal(tdxApiCalls, 4, 'visitor requests never reach TDX');
  assert.equal(await refreshFidsSnapshot(env), 'ok');
  assert.equal(tdxApiCalls, 6, 'names are reused; later runs cost 2 calls');
});

test('the daily limit is never exceeded', async () => {
  const kv = fakeKV();
  const env = { ...keys, EDGE_KV: kv as unknown as KVNamespace, TDX_DAILY_LIMIT: '50' };
  tdxApiCalls = 0;
  const results: string[] = [];
  for (let i = 0; i < 40; i++) results.push(await refreshFidsSnapshot(env));
  assert.ok(tdxApiCalls <= 50, `used ${tdxApiCalls}`);
  assert.equal(await tdxCallsToday(env), tdxApiCalls);
  assert.equal(results.filter((r) => r === 'ok').length, 24); // (50 − 2 for names) / 2
  assert.equal(results.at(-1), 'over-budget');
});

test('a stale snapshot falls back to demo boards', async () => {
  const kv = fakeKV();
  const env = { ...keys, EDGE_KV: kv as unknown as KVNamespace };
  await kv.put('tdx:fids:snapshot', JSON.stringify({ at: Date.now() - 7 * 3600_000, entries: [] }));
  _resetSnapshotMemo();
  assert.equal((await loadFids(env, null)).source, 'mock');
});

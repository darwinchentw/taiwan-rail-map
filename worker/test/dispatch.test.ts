import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DATA_CRON, dispatchDataUpdate } from '../src/dispatch';
import { readFileSync } from 'node:fs';

type Call = { url: string; init: RequestInit };
const fake = (statuses: number[]) => {
  const calls: Call[] = [];
  const f = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(null, { status: statuses[Math.min(calls.length - 1, statuses.length - 1)] });
  }) as unknown as typeof fetch;
  return { f, calls };
};

test('no token: does nothing', async () => {
  const { f, calls } = fake([204]);
  const r = await dispatchDataUpdate({}, f, 0);
  assert.equal(r.ok, false);
  assert.equal(calls.length, 0);
});

test('starts update-data.yml on main, asking it to skip if already up to date', async () => {
  const { f, calls } = fake([204]);
  const r = await dispatchDataUpdate({ GH_DISPATCH_TOKEN: 't0k' }, f, 0);
  assert.deepEqual([r.ok, r.attempts], [true, 1]);
  assert.equal(calls[0].url, 'https://api.github.com/repos/darwinchentw/taiwan-rail-map/actions/workflows/update-data.yml/dispatches');
  assert.equal((calls[0].init.headers as Record<string, string>).authorization, 'Bearer t0k');
  assert.deepEqual(JSON.parse(calls[0].init.body as string), { ref: 'main', inputs: { only_if_stale: 'true' } });
});

test('retries GitHub errors, not a rejected token', async () => {
  const a = fake([502, 204]);
  assert.deepEqual((await dispatchDataUpdate({ GH_DISPATCH_TOKEN: 't' }, a.f, 0)).attempts, 2);
  const b = fake([401]);
  const r = await dispatchDataUpdate({ GH_DISPATCH_TOKEN: 't' }, b.f, 0);
  assert.deepEqual([r.ok, r.status, b.calls.length], [false, 401, 1]);
});

test('the cron in wrangler.toml matches DATA_CRON (04:25 Asia/Taipei)', () => {
  const toml = readFileSync(new URL('../wrangler.toml', import.meta.url), 'utf8');
  assert.ok(toml.includes(`"${DATA_CRON}"`));
  assert.equal(DATA_CRON, '25 20 * * *');
});

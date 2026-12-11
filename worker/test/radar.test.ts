import { test } from 'node:test';
import assert from 'node:assert/strict';

(globalThis as Record<string, unknown>).caches = { default: { match: async () => undefined, put: async () => {} } };
const { parseRadar, CROP } = await import('../src/radar');

// A full-size grid in the CWA layout: west to east, then south to north, -99 for no data.
function cwaDoc(set: (lon: number, lat: number) => number) {
  const NX = 921, NY = 881, vals: string[] = new Array(NX * NY);
  for (let y = 0; y < NY; y++) for (let x = 0; x < NX; x++) vals[y * NX + x] = String(set(115 + x * 0.0125, 18 + y * 0.0125));
  return {
    cwaopendata: {
      dataset: {
        datasetInfo: {
          parameterSet: {
            parameter: [
              { parameterName: 'StartPointLongitude', parameterValue: '115.0' },
              { parameterName: 'StartPointLatitude', parameterValue: '18.0' },
              { parameterName: 'GridResolution', parameterValue: '0.0125' },
              { parameterName: 'GridDimensionX', parameterValue: '921' },
              { parameterName: 'GridDimensionY', parameterValue: '881' },
            ],
          },
          DateTime: '2026-12-11T15:40:00+08:00',
        },
        contents: { contentDescription: 'dBZ', content: vals.join(',') },
      },
    },
  };
}

const bytes = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

test('crops to Taiwan and keeps the south-to-north row order', () => {
  // Echo only over Taipei (121.5E 25.05N); -99 elsewhere.
  const g = parseRadar(JSON.stringify(cwaDoc((lon, lat) => (Math.abs(lon - 121.5) < 0.02 && Math.abs(lat - 25.05) < 0.02 ? 42.4 : -99))));
  assert.equal(g.time, '2026-12-11T15:40:00+08:00');
  assert.ok(g.lon0 <= CROP.west + 0.02 && g.lon0 + g.nx * g.res >= CROP.east);
  assert.ok(g.lat0 <= CROP.south + 0.02 && g.lat0 + g.ny * g.res >= CROP.north - 0.02);
  const d = bytes(g.data);
  assert.equal(d.length, g.nx * g.ny);
  // Grid points are TWD67 cell centres; the page gets WGS84 corners (+0.0082 lon, -0.0019 lat).
  const x = Math.floor((121.5 + 0.0082 - g.lon0) / g.res), y = Math.floor((25.05 - 0.0019 - g.lat0) / g.res);
  assert.equal(d[y * g.nx + x], 42);
  assert.equal(g.max, 42.4);
  // Mirrored row (wrong order) must be empty.
  assert.equal(d[(g.ny - 1 - y) * g.nx + x], 0);
  assert.equal(d.reduce((a, v) => a + (v ? 1 : 0), 0), 9);
});

test('scientific notation is read as dBZ, not as its first digit', () => {
  const doc = JSON.stringify(cwaDoc((lon, lat) => (Math.abs(lon - 121.5) < 0.02 && Math.abs(lat - 25.05) < 0.02 ? 1 : -99)))
    .replace(/(?<=[",])1(?=[,"])/g, '3.75E+01');
  const g = parseRadar(doc);
  assert.equal(g.max, 37.5);
  assert.deepEqual(g.sample[0], '3.75E+01');
  assert.ok(bytes(g.data).includes(38));
});

test('missing values and weak echo become 0, strong echo is capped', () => {
  const g = parseRadar(JSON.stringify(cwaDoc((lon) => (lon < 120 ? -999 : lon < 121 ? 0.2 : 130))));
  const d = bytes(g.data);
  assert.equal(d[0], 0);
  const x = Math.floor((121.5 - g.lon0) / g.res);
  assert.equal(d[x], 100);
  assert.equal(g.max, 130);
});

test('route answers 503 when no CWA key is set', async () => {
  const { default: worker } = await import('../src/index');
  const ctx = { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext;
  const res = await worker.fetch(new Request('https://api.example.com/api/radar'), { ALLOWED_ORIGINS: '*' } as never, ctx);
  assert.equal(res.status, 503);
});

// Logic tests for the simulation layer (no WebGL needed). Run: npx tsx --test test/*.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mockFlights } from '../shared/mock';
import { haversine } from '../shared/geo';
import { TW_AIRPORT_BY_IATA } from '../shared/reference';
import type { FlightsResponse } from '../shared/types';
import { FlightSim, landingThreshold } from '../src/sim/flightSim';
import { LocalFrame } from '../src/three/frame';

test('local frame is metric at the origin', () => {
  const f = new LocalFrame(120.95, 23.75);
  const o = { x: 0, y: 0, z: 0 };
  f.toLocal(23.75, 120.95, 0, o);
  assert.ok(Math.abs(o.x) < 1e-6 && Math.abs(o.y) < 1e-6);
  f.toLocal(23.75 + 1000 / 111_195, 120.95, 100, o);
  assert.ok(Math.abs(o.y - 1000) < 5, `north 1 km → ${o.y}`);
  assert.ok(Math.abs(o.z - 100) < 0.01);
});

test('flight dead reckoning glides without snapping', () => {
  const sim = new FlightSim();
  const t0 = Date.parse('2026-12-09T13:00:00+08:00');
  sim.ingest(mockFlights(t0), t0);
  const n = sim.aircraft.size;
  assert.ok(n > 10);
  // Run 8 s of frames at 60 fps
  for (let i = 1; i <= 480; i++) sim.update(t0 + (i * 1000) / 60, 1 / 60);
  const before = new Map([...sim.aircraft].map(([k, s]) => [k, { lat: s.dLat, lon: s.dLon }]));
  const t1 = t0 + 8000;
  sim.ingest(mockFlights(t1), t1);
  for (const [k, s] of sim.aircraft) {
    const b = before.get(k);
    if (!b) continue;
    // Displayed position is unchanged by the poll (offset absorbs the correction)
    assert.ok(haversine(b.lat, b.lon, s.dLat, s.dLon) < 1, `${k} snapped`);
  }
  // ... and converges to the authoritative position within a few seconds
  for (let i = 1; i <= 360; i++) sim.update(t1 + (i * 1000) / 60, 1 / 60);
  for (const s of sim.aircraft.values()) {
    assert.ok(Math.hypot(s.offLat, s.offLon) * 111_000 < 50, 'offset decays');
  }
});

test('offshore blind spot: DAC D228 into KYD keeps flying to the threshold', () => {
  const kyd = TW_AIRPORT_BY_IATA.KYD;
  const thr = landingThreshold(kyd, 22.3, 121.2);
  const sim = new FlightSim();
  const t0 = Date.parse('2026-12-09T13:00:00+08:00');
  // Aircraft ~3.5 km out at 1,000 ft, en route to KYD
  const resp = (present: boolean): FlightsResponse => ({
    generatedAt: t0,
    adsbSource: 'live',
    fidsSource: 'tdx',
    aircraft: present
      ? [
          {
            ...mockFlights(t0).aircraft[0],
            hex: 'dac001',
            callsign: 'DAC7511',
            flightNo: 'DA7511',
            lat: thr.lat - 0.03,
            lon: thr.lon - 0.012,
            altMeters: 300,
            onGround: false,
            speedMps: 60,
            trackDeg: 20,
            verticalRateFpm: -500,
            category: 'commuter',
            aircraftType: 'D228',
            originIata: 'TTT',
            destIata: 'KYD',
            statusEn: 'On Time',
            positionAgeSec: 0,
          },
        ]
      : [],
  });
  sim.ingest(resp(true), t0);
  sim.update(t0 + 16, 0.016);
  sim.ingest(resp(false), t0 + 8000); // signal lost
  const s = sim.aircraft.get('dac001')!;
  assert.ok(s.ghost, 'ghost approach started');
  let t = t0 + 8000;
  let touchdown: { lat: number; lon: number; alt: number; at: number } | null = null;
  while (sim.aircraft.has('dac001') && t < t0 + 8000 + 200_000) {
    t += 1000 / 60;
    sim.update(t, 1 / 60);
    const g = sim.aircraft.get('dac001');
    if (g?.ghost?.landedAt && !touchdown) touchdown = { lat: g.dLat, lon: g.dLon, alt: g.dAlt, at: t - t0 - 8000 };
  }
  assert.ok(touchdown, 'reached the runway');
  assert.ok(touchdown!.at < 180_000, 'within the 3-minute ghost window');
  assert.ok(haversine(touchdown!.lat, touchdown!.lon, kyd.lat, kyd.lon) < 1500, 'touched down at Lanyu');
  assert.ok(Math.abs(touchdown!.alt - kyd.elevationM) < 20, 'at field elevation');
  // After the 3-minute limit it must be gone
  for (let i = 0; i < 60 * 30; i++) {
    t += 1000 / 60;
    sim.update(t, 1 / 60);
  }
  assert.equal(sim.aircraft.has('dac001'), false, 'despawned');
});

test('follow-camera geometry: aircraft stays on the line of sight', async () => {
  const { AirFollow } = await import('../src/ui/followCam');
  const { DEG, haversine } = await import('../shared/geo');
  let last: { center?: [number, number]; zoom?: number; pitch?: number; bearing?: number } = {};
  const canvas = { clientHeight: 900, parentElement: null } as unknown as HTMLCanvasElement;
  const map = {
    z: 8, p: 0, b: 0,
    getZoom() { return this.z; }, getPitch() { return this.p; }, getBearing() { return this.b; },
    getMaxPitch: () => 82, getMinZoom: () => 5.5, getMaxZoom: () => 20,
    getCanvas: () => canvas,
    jumpTo(o: typeof last) { last = o; if (o.zoom !== undefined) this.z = o.zoom; if (o.pitch !== undefined) this.p = o.pitch; if (o.bearing !== undefined) this.b = o.bearing; },
  };
  const f = new AirFollow(map as never);
  f.set('chase');
  const t = { lat: 24, lon: 121, height: 10_000, heading: 90, sizeM: 70 };
  for (let i = 0; i < 600; i++) f.update(t, i * 16, 1 / 60); // converge
  const pitch = last.pitch!;
  const shift = haversine(t.lat, t.lon, last.center![1], last.center![0]);
  assert.ok(pitch > 65 && pitch <= 70, `pitch ${pitch}`);
  // centre is h·tan(pitch) ahead of the aircraft, along the heading (east)
  assert.ok(Math.abs(shift - 10_000 * Math.tan(pitch * DEG)) < 300, `shift ${shift}`);
  assert.ok(last.center![0] > t.lon, 'centre ahead (east) of the aircraft');
  // camera distance (1.5 × viewport height in px) exceeds the distance down the line of sight to the aircraft
  const mpp = (40_075_016.686 * Math.cos(t.lat * DEG)) / (512 * 2 ** last.zoom!);
  const camDist = 1.5 * 900 * mpp;
  assert.ok(camDist > 10_000 / Math.cos(pitch * DEG), 'camera is behind and above the aircraft');
});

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

  for (let i = 1; i <= 480; i++) sim.update(t0 + (i * 1000) / 60, 1 / 60);
  const before = new Map([...sim.aircraft].map(([k, s]) => [k, { lat: s.dLat, lon: s.dLon }]));
  const t1 = t0 + 8000;
  sim.ingest(mockFlights(t1), t1);
  for (const [k, s] of sim.aircraft) {
    const b = before.get(k);
    if (!b) continue;

    assert.ok(haversine(b.lat, b.lon, s.dLat, s.dLon) < 1, `${k} snapped`);
  }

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
  sim.ingest(resp(false), t0 + 8000);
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

  for (let i = 0; i < 60 * 30; i++) {
    t += 1000 / 60;
    sim.update(t, 1 / 60);
  }
  assert.equal(sim.aircraft.has('dac001'), false, 'despawned');
});

test('lost over Taipei north of Songshan: lands on the runway, never circles at rooftop height', async () => {
  const { offset } = await import('../shared/geo');
  const tsa = TW_AIRPORT_BY_IATA.TSA;
  for (const [brg, dist, agl, trk] of [[0, 2500, 60, 250], [0, 5000, 40, 0], [0, 9000, 150, 90], [315, 14000, 450, 180]] as const) {
    const [lat, lon] = offset(tsa.lat, tsa.lon, brg, dist);
    const sim = new FlightSim();
    const t0 = Date.parse('2026-12-11T16:30:00+08:00');
    const ac = { ...mockFlights(t0).aircraft[0], hex: 'uia861', lat, lon, altMeters: tsa.elevationM + agl, onGround: false, speedMps: 60,
      trackDeg: trk, verticalRateFpm: -600, category: 'turboprop' as const, destIata: 'TSA', statusEn: 'On Time', positionAgeSec: 0 };
    const resp = (present: boolean): FlightsResponse => ({ generatedAt: t0, adsbSource: 'live', fidsSource: 'tdx', aircraft: present ? [ac] : [] });
    sim.ingest(resp(true), t0);
    sim.update(t0 + 16, 0.016);
    sim.ingest(resp(false), t0 + 8000);
    const g0 = sim.aircraft.get('uia861')!.ghost!;
    assert.ok(g0, 'ghost approach started');
    let t = t0 + 8000, landed: { lat: number; lon: number } | null = null, lowFar = 0;
    while (sim.aircraft.has('uia861') && !landed) {
      t += 50;
      sim.update(t, 0.05);
      const s = sim.aircraft.get('uia861');
      if (!s) break;
      if (s.ghost?.landedAt) landed = { lat: s.dLat, lon: s.dLon };
      else if (s.dAlt - tsa.elevationM < 15 && haversine(s.dLat, s.dLon, g0.targetLat, g0.targetLon) > 1500) lowFar += 0.05;
    }
    assert.ok(landed, `${brg}/${dist}: touched down before the ghost gave up`);
    assert.ok(haversine(landed!.lat, landed!.lon, tsa.lat, tsa.lon) < 1500, `${brg}/${dist}: on the airfield`);
    assert.ok(lowFar < 2, `${brg}/${dist}: ${lowFar.toFixed(1)} s at rooftop height away from the runway`);
  }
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
  for (let i = 0; i < 600; i++) f.update(t, i * 16, 1 / 60);
  const pitch = last.pitch!;
  const shift = haversine(t.lat, t.lon, last.center![1], last.center![0]);
  assert.ok(pitch > 65 && pitch <= 70, `pitch ${pitch}`);

  assert.ok(Math.abs(shift - 10_000 * Math.tan(pitch * DEG)) < 300, `shift ${shift}`);
  assert.ok(last.center![0] > t.lon, 'centre ahead (east) of the aircraft');

  const mpp = (40_075_016.686 * Math.cos(t.lat * DEG)) / (512 * 2 ** last.zoom!);
  const camDist = 1.5 * 900 * mpp;
  assert.ok(camDist > 10_000 / Math.cos(pitch * DEG), 'camera is behind and above the aircraft');
});

test('aircraft never go below the terrain', () => {
  const t0 = Date.parse('2026-12-09T13:00:00+08:00');
  const rmq = TW_AIRPORT_BY_IATA.RMQ;
  const resp = (over: object): FlightsResponse => ({
    generatedAt: t0,
    adsbSource: 'live',
    fidsSource: 'tdx',
    aircraft: [{ ...mockFlights(t0).aircraft[0], hex: 'abc001', lat: rmq.lat, lon: rmq.lon, positionAgeSec: 0, speedMps: 60, altMeters: 230, onGround: false, verticalRateFpm: -800, ...over }],
  });
  const sim = new FlightSim();
  sim.ground = () => 203;
  sim.ingest(resp({}), t0);
  const s = sim.aircraft.get('abc001')!;
  const run = (from: number, sec: number) => {
    for (let i = 1; i <= sec * 60; i++) {
      sim.update(from + (i * 1000) / 60, 1 / 60);
      assert.ok(s.dAlt >= 203, `underground at ${s.dAlt} m`);
    }
  };
  run(t0, 1);
  assert.ok(s.dAlt > 203 && s.dAlt < 230, 'still descending above the runway');
  run(t0 + 1000, 14); // late poll: the descent is extrapolated past the runway
  sim.ingest(resp({ altMeters: 0, onGround: true, speedMps: 20, verticalRateFpm: 0 }), t0 + 15_000);
  run(t0 + 15_000, 10);
  assert.equal(s.dAlt, 203, 'on the runway after landing');

  sim.ground = () => null; // terrain tile not loaded: keep the last height
  sim.update(t0 + 26_000, 1 / 60);
  assert.equal(s.dAlt, 203);

  sim.ground = () => 0; // terrain off
  sim.update(t0 + 27_000, 1 / 60);
  assert.ok(s.dAlt < 1);
});

test('high aircraft are not moved by the terrain', () => {
  const t0 = Date.parse('2026-12-09T13:00:00+08:00');
  const sim = new FlightSim();
  sim.ground = () => 3900;
  sim.ingest({ generatedAt: t0, adsbSource: 'live', fidsSource: 'tdx', aircraft: [{ ...mockFlights(t0).aircraft[0], altMeters: 9000, verticalRateFpm: 0, positionAgeSec: 0 }] }, t0);
  sim.update(t0 + 16, 0.016);
  assert.equal([...sim.aircraft.values()][0].dAlt, 9000);
});

test('the same cached fix twice does not pull the aircraft back', () => {
  const t0 = Date.parse('2026-12-10T10:00:00+08:00');
  const r: FlightsResponse = { generatedAt: t0, adsbSource: 'live', fidsSource: 'tdx',
    aircraft: [{ ...mockFlights(t0).aircraft[0], hex: 'abc002', onGround: false, speedMps: 230, trackDeg: 90, altMeters: 9000, verticalRateFpm: 0, positionAgeSec: 1 }] };
  const sim = new FlightSim();
  sim.ingest(r, t0);
  let t = t0;
  for (let i = 0; i < 8 * 60; i++) { t += 1000 / 60; sim.update(t, 1 / 60); }
  const s = sim.aircraft.get('abc002')!;
  const before = s.dLon;
  sim.ingest(r, t); // the Worker's cache served the same reply again
  for (let i = 0; i < 60; i++) { t += 1000 / 60; sim.update(t, 1 / 60); }
  assert.ok(s.dLon > before, 'kept flying east instead of sliding back');
});

test('position age counts the time the reply sat in the Worker cache', () => {
  const t0 = Date.parse('2026-12-10T10:00:00+08:00');
  const fixAt = t0 - 12_000; // recorded 12 s before the reply was sent
  const sim = new FlightSim();
  sim.ingest({ generatedAt: fixAt, servedAt: t0, adsbSource: 'live', fidsSource: 'tdx',
    aircraft: [{ ...mockFlights(t0).aircraft[0], hex: 'abc003', lat: 24, lon: 121, onGround: false, speedMps: 200, trackDeg: 0, altMeters: 9000, verticalRateFpm: 0, positionAgeSec: 0, positionAt: fixAt }] }, t0);
  const s = sim.aircraft.get('abc003')!;
  const moved = haversine(24, 121, s.lat, s.lon);
  assert.ok(Math.abs(moved - 2400) < 50, `predicted ${moved.toFixed(0)} m ahead (12 s × 200 m/s)`);
});

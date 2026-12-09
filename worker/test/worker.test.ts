import { test } from 'node:test';
import assert from 'node:assert/strict';
import { callsignToFlightNo, fidsFlightNo, categorize, translateStatus, TW_AIRPORTS } from '../../airspace/shared/reference';
import { mockFlights, mockFidsAll, fidsForAirport } from '../../airspace/shared/mock';
import { parseAdsb, normalizeFids, enrich } from '../src/flights';
import { clip, readJsonCapped } from '../src/limits';

test('17 Taiwan civil airports are present', () => {
  const codes = TW_AIRPORTS.map((a) => a.iata).sort();
  assert.deepEqual(codes, ['CMJ', 'CYI', 'GNI', 'HCN', 'HUN', 'KHH', 'KNH', 'KYD', 'LZN', 'MFK', 'MZG', 'RMQ', 'TNN', 'TPE', 'TSA', 'TTT', 'WOT']);
});

test('callsign → IATA flight number', () => {
  assert.equal(callsignToFlightNo('CAL101')?.flightNo, 'CI101');
  assert.equal(callsignToFlightNo('EVA0198')?.flightNo, 'BR198');
  assert.equal(callsignToFlightNo('SJX802')?.flightNo, 'JX802');
  assert.equal(callsignToFlightNo('DAC7511')?.flightNo, 'DA7511');
  assert.equal(callsignToFlightNo('MDA391 ')?.flightNo, 'AE391');
  assert.equal(callsignToFlightNo('UIA8603')?.flightNo, 'B78603');
  assert.equal(callsignToFlightNo('TTW200')?.flightNo, 'IT200');
  assert.equal(callsignToFlightNo('B18908'), null);
  assert.equal(fidsFlightNo('CI', '0101'), 'CI101');
  assert.equal(fidsFlightNo('DA', 'DA7511'), 'DA7511');
  assert.equal(fidsFlightNo('B7', '8603'), 'B78603');
});

test('aircraft type categories', () => {
  assert.equal(categorize('B77W'), 'widebody');
  assert.equal(categorize('A359'), 'widebody');
  assert.equal(categorize('A21N'), 'narrowbody');
  assert.equal(categorize('B738'), 'narrowbody');
  assert.equal(categorize('AT76'), 'turboprop');
  assert.equal(categorize('D228'), 'commuter');
  assert.equal(categorize('S76'), 'helicopter');
  assert.equal(categorize('X', 'A7'), 'helicopter');
  assert.equal(categorize('E295'), 'narrowbody');
  assert.equal(categorize('F16'), 'military');
});

test('status translation', () => {
  assert.equal(translateStatus('已飛DEPARTED').en, 'Departed');
  assert.equal(translateStatus('延誤 DELAYED').en, 'Delayed');
  assert.equal(translateStatus('抵達').en, 'Arrived');
});

test('ADS-B parsing converts units', () => {
  const [a] = parseAdsb([
    { hex: 'ABC123', flight: 'CAL101  ', lat: 25, lon: 121, alt_baro: 10000, gs: 100, track: 90, baro_rate: -500, t: 'A359' },
  ]);
  assert.equal(a.flightNo, 'CI101');
  assert.ok(Math.abs(a.altMeters - 3048) < 0.01);
  assert.ok(Math.abs(a.speedMps - 51.4444) < 0.01);
  assert.equal(a.verticalRateFpm, -500);
  assert.equal(a.category, 'widebody');
  const [g] = parseAdsb([{ hex: '8991ab', lat: 25, lon: 121, alt_baro: 'ground' }]);
  assert.equal(g.onGround, true);
});

test('FIDS normalisation + enrichment', () => {
  const names = { airlines: {}, cities: {} };
  const fids = normalizeFids(
    [{ FlightNumber: '7511', AirlineID: 'DA', DepartureAirportID: 'TTT', ArrivalAirportID: 'KYD', ScheduleDepartureTime: '2026-12-09T10:00', DepartureRemark: '已飛' }],
    [{ FlightNumber: '7511', AirlineID: 'DA', DepartureAirportID: 'TTT', ArrivalAirportID: 'KYD', ScheduleArrivalTime: '2026-12-09T10:30', ArrivalRemark: '準時', Gate: '1' }],
    names,
  );
  assert.equal(fids.length, 2);
  assert.equal(fids[0].scheduledTime, '2026-12-09T10:00:00+08:00');
  const now = Date.parse('2026-12-09T10:15:00+08:00');
  const [ac] = enrich(parseAdsb([{ hex: '8991a1', flight: 'DAC7511', lat: 22.4, lon: 121.3, alt_baro: 3000 }]), fids, now);
  assert.equal(ac.originIata, 'TTT');
  assert.equal(ac.destIata, 'KYD');
  assert.equal(ac.destCityZh, '蘭嶼');
  assert.equal(ac.airlineZh, '德安航空');
  assert.equal(ac.timeKind, 'arrival');
  assert.equal(ac.gate, '1');
});

test('mock generators produce data around midday', () => {
  const now = Date.parse('2026-12-09T13:00:00+08:00');
  const f = mockFlights(now);
  assert.ok(f.aircraft.length > 10, `flights ${f.aircraft.length}`);
  assert.ok(f.aircraft.some((a) => a.category === 'commuter'));
  const board = fidsForAirport(mockFidsAll(now), 'TTT', now, 'mock');
  assert.ok(board.departures.length > 0 && board.arrivals.length > 0);
});

test('untrusted ADS-B records are validated and clipped', () => {
  const out = parseAdsb([
    { hex: 'not-hex', lat: 25, lon: 121 },
    { hex: '8991a1', lat: 999, lon: 121 },
    { hex: '8991a2', lat: 25, lon: 121, flight: 'X'.repeat(500), t: '<script>' + 'y'.repeat(50) },
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].callsign.length, 12);
  assert.ok((out[0].aircraftType ?? '').length <= 8);
});

test('malformed FIDS rows are dropped', () => {
  const rows = normalizeFids(
    [{ FlightNumber: '1', AirlineID: 'not an id', DepartureAirportID: 'TPE', ArrivalAirportID: 'NRT' } as never],
    [],
    { airlines: {}, cities: {} },
  );
  assert.equal(rows.length, 0);
});

test('oversized upstream bodies are refused', async () => {
  const big = new Response('x'.repeat(2000), { headers: { 'content-type': 'application/json' } });
  await assert.rejects(readJsonCapped(big, 1000, 'test'), /too large/);
  assert.equal(clip('  abc  ', 2), 'ab');
  assert.equal(clip(42), null);
});

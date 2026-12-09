// Deterministic, time-driven mock data. Used by the Worker when TDX secrets / ADS-B are
// unavailable, and by the frontend when no Worker is reachable (pure static demo mode).
// Everything is a pure function of `now`, so repeated polls produce continuous motion.

import type { Aircraft, FidsEntry, FidsResponse, FlightsResponse } from './types';
import { FT_TO_M, bearing, epochToTaipeiIso, haversine, taipeiDate, taipeiTimeToEpoch } from './geo';
import { AIRLINE_BY_IATA, CITY_BY_IATA, TW_AIRPORT_BY_IATA, categorize } from './reference';

// ---------------------------------------------------------------- flights

interface MockRoute {
  airline: string; // IATA
  icao: string;
  num: string;
  type: string;
  from: string;
  to: string;
  cruiseFt: number;
  speedKt: number;
  /** minutes between successive departures on this route */
  everyMin: number;
  /** staggers routes so they are not all synchronised */
  phaseMin: number;
}

// Off-map endpoints are real airport coordinates; the 250 NM ADS-B radius clips them anyway.
const FOREIGN_POS: Record<string, [number, number]> = {
  NRT: [35.772, 140.393], HKG: [22.308, 113.918], ICN: [37.46, 126.44], MNL: [14.508, 121.02],
  PVG: [31.144, 121.808], OKA: [26.196, 127.646], BKK: [13.69, 100.75], SIN: [1.364, 103.991],
  LAX: [33.942, -118.409], KIX: [34.427, 135.244], MFM: [22.149, 113.592], SGN: [10.819, 106.652],
};

// prettier-ignore
const ROUTES: MockRoute[] = [
  { airline: 'CI', icao: 'CAL', num: '100', type: 'A359', from: 'TPE', to: 'NRT', cruiseFt: 37000, speedKt: 470, everyMin: 90, phaseMin: 0 },
  { airline: 'BR', icao: 'EVA', num: '198', type: 'B77W', from: 'NRT', to: 'TPE', cruiseFt: 39000, speedKt: 480, everyMin: 110, phaseMin: 20 },
  { airline: 'JX', icao: 'SJX', num: '802', type: 'A21N', from: 'TPE', to: 'MFM', cruiseFt: 36000, speedKt: 450, everyMin: 120, phaseMin: 35 },
  { airline: 'CX', icao: 'CPA', num: '465', type: 'A333', from: 'HKG', to: 'TPE', cruiseFt: 35000, speedKt: 460, everyMin: 60, phaseMin: 5 },
  { airline: 'CI', icao: 'CAL', num: '903', type: 'A321', from: 'TPE', to: 'HKG', cruiseFt: 34000, speedKt: 440, everyMin: 75, phaseMin: 50 },
  { airline: 'BR', icao: 'EVA', num: '12', type: 'B789', from: 'LAX', to: 'TPE', cruiseFt: 40000, speedKt: 490, everyMin: 240, phaseMin: 70 },
  { airline: 'IT', icao: 'TTW', num: '200', type: 'A320', from: 'TPE', to: 'OKA', cruiseFt: 32000, speedKt: 430, everyMin: 180, phaseMin: 15 },
  { airline: 'KE', icao: 'KAL', num: '691', type: 'B738', from: 'ICN', to: 'TPE', cruiseFt: 36000, speedKt: 450, everyMin: 150, phaseMin: 90 },
  { airline: 'PR', icao: 'PAL', num: '891', type: 'A321', from: 'MNL', to: 'TPE', cruiseFt: 35000, speedKt: 440, everyMin: 180, phaseMin: 40 },
  { airline: 'CI', icao: 'CAL', num: '751', type: 'A333', from: 'KHH', to: 'SGN', cruiseFt: 36000, speedKt: 450, everyMin: 200, phaseMin: 25 },
  { airline: 'MU', icao: 'CES', num: '5005', type: 'A320', from: 'PVG', to: 'TSA', cruiseFt: 33000, speedKt: 440, everyMin: 160, phaseMin: 60 },
  { airline: 'JX', icao: 'SJX', num: '820', type: 'A339', from: 'TPE', to: 'KIX', cruiseFt: 38000, speedKt: 470, everyMin: 180, phaseMin: 100 },
  { airline: 'SQ', icao: 'SIA', num: '878', type: 'B78X', from: 'SIN', to: 'TPE', cruiseFt: 39000, speedKt: 480, everyMin: 240, phaseMin: 130 },
  // Domestic
  { airline: 'B7', icao: 'UIA', num: '8603', type: 'AT76', from: 'TSA', to: 'MZG', cruiseFt: 15000, speedKt: 260, everyMin: 50, phaseMin: 10 },
  { airline: 'AE', icao: 'MDA', num: '1271', type: 'AT76', from: 'TSA', to: 'KNH', cruiseFt: 17000, speedKt: 270, everyMin: 60, phaseMin: 30 },
  { airline: 'B7', icao: 'UIA', num: '9091', type: 'AT76', from: 'TSA', to: 'LZN', cruiseFt: 13000, speedKt: 250, everyMin: 120, phaseMin: 45 },
  { airline: 'AE', icao: 'MDA', num: '391', type: 'AT76', from: 'TSA', to: 'TTT', cruiseFt: 16000, speedKt: 260, everyMin: 110, phaseMin: 5 },
  { airline: 'B7', icao: 'UIA', num: '8691', type: 'AT76', from: 'TSA', to: 'HUN', cruiseFt: 12000, speedKt: 250, everyMin: 150, phaseMin: 70 },
  { airline: 'AE', icao: 'MDA', num: '781', type: 'AT76', from: 'RMQ', to: 'MZG', cruiseFt: 11000, speedKt: 240, everyMin: 90, phaseMin: 20 },
  { airline: 'B7', icao: 'UIA', num: '8721', type: 'AT76', from: 'KHH', to: 'KNH', cruiseFt: 17000, speedKt: 270, everyMin: 80, phaseMin: 55 },
  { airline: 'AE', icao: 'MDA', num: '369', type: 'AT76', from: 'TNN', to: 'KNH', cruiseFt: 16000, speedKt: 260, everyMin: 180, phaseMin: 35 },
  { airline: 'AE', icao: 'MDA', num: '7911', type: 'AT76', from: 'CYI', to: 'MZG', cruiseFt: 9000, speedKt: 230, everyMin: 180, phaseMin: 80 },
  { airline: 'B7', icao: 'UIA', num: '9051', type: 'AT76', from: 'TSA', to: 'MFK', cruiseFt: 13000, speedKt: 250, everyMin: 200, phaseMin: 15 },
  // Daily Air Dornier 228 island hops (the offshore blind-spot case)
  { airline: 'DA', icao: 'DAC', num: '7511', type: 'D228', from: 'TTT', to: 'KYD', cruiseFt: 5000, speedKt: 170, everyMin: 70, phaseMin: 0 },
  { airline: 'DA', icao: 'DAC', num: '7512', type: 'D228', from: 'KYD', to: 'TTT', cruiseFt: 5000, speedKt: 170, everyMin: 70, phaseMin: 35 },
  { airline: 'DA', icao: 'DAC', num: '7301', type: 'D228', from: 'TTT', to: 'GNI', cruiseFt: 3500, speedKt: 160, everyMin: 60, phaseMin: 20 },
  { airline: 'DA', icao: 'DAC', num: '7011', type: 'D228', from: 'KHH', to: 'CMJ', cruiseFt: 6000, speedKt: 170, everyMin: 120, phaseMin: 40 },
  { airline: 'DA', icao: 'DAC', num: '7013', type: 'D228', from: 'KHH', to: 'WOT', cruiseFt: 6000, speedKt: 170, everyMin: 150, phaseMin: 95 },
  { airline: 'DA', icao: 'DAC', num: '7021', type: 'D228', from: 'MZG', to: 'CMJ', cruiseFt: 3000, speedKt: 150, everyMin: 90, phaseMin: 60 },
];

const ISLAND_STRIPS = new Set(['KYD', 'GNI', 'CMJ', 'WOT']);

function endpoint(iata: string): { lat: number; lon: number; elev: number } {
  const tw = TW_AIRPORT_BY_IATA[iata];
  if (tw) return { lat: tw.lat, lon: tw.lon, elev: tw.elevationM };
  const f = FOREIGN_POS[iata] ?? [25, 121];
  return { lat: f[0], lon: f[1], elev: 0 };
}

function hex6(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (0x890000 | ((h >>> 0) & 0xffff)).toString(16);
}

interface MockLeg {
  route: MockRoute;
  depart: number; // epoch ms (wheels-up)
  arrive: number; // epoch ms (touchdown)
  lengthM: number;
}

function legsAround(now: number, route: MockRoute, before: number, after: number): MockLeg[] {
  const a = endpoint(route.from);
  const b = endpoint(route.to);
  const lengthM = haversine(a.lat, a.lon, b.lat, b.lon);
  const dur = (lengthM / (route.speedKt * 0.514444)) * 1000 + 6 * 60_000;
  const every = route.everyMin * 60_000;
  const dayStart = taipeiTimeToEpoch(taipeiDate(now), '00:00');
  const legs: MockLeg[] = [];
  const kStart = Math.floor((now - before - dayStart - route.phaseMin * 60_000) / every);
  const kEnd = Math.ceil((now + after - dayStart - route.phaseMin * 60_000) / every);
  for (let k = kStart; k <= kEnd; k++) {
    const depart = dayStart + route.phaseMin * 60_000 + k * every;
    legs.push({ route, depart, arrive: depart + dur, lengthM });
  }
  return legs;
}

function flightNo(r: MockRoute): string {
  return r.airline + r.num;
}

function legStatus(leg: MockLeg, now: number): { zh: string; en: string } {
  if (now < leg.depart - 30 * 60_000) return { zh: '準時', en: 'On Time' };
  if (now < leg.depart) return { zh: '登機', en: 'Boarding' };
  if (now < leg.arrive) return { zh: '已飛', en: 'Departed' };
  return { zh: '抵達', en: 'Arrived' };
}

function gateFor(r: MockRoute, iata: string): { terminal: string | null; gate: string } {
  const n = parseInt(r.num, 10) || 1;
  if (iata === 'TPE') return { terminal: n % 2 ? '1' : '2', gate: `${n % 2 ? 'A' : 'D'}${(n % 9) + 1}` };
  if (iata === 'TSA' || iata === 'KHH') return { terminal: TW_AIRPORT_BY_IATA[r.to] && TW_AIRPORT_BY_IATA[r.from] ? '2' : '1', gate: `${(n % 8) + 1}` };
  return { terminal: null, gate: `${(n % 4) + 1}` };
}

export function mockFlights(now: number): FlightsResponse {
  const aircraft: Aircraft[] = [];
  for (const route of ROUTES) {
    for (const leg of legsAround(now, route, 12 * 3600_000, 0)) {
      if (now < leg.depart || now > leg.arrive) continue;
      const a = endpoint(route.from);
      const b = endpoint(route.to);
      const frac = (now - leg.depart) / (leg.arrive - leg.depart);
      const lat = a.lat + (b.lat - a.lat) * frac;
      const lon = a.lon + (b.lon - a.lon) * frac;
      const dFrom = frac * leg.lengthM;
      const dTo = (1 - frac) * leg.lengthM;
      const cruise = route.cruiseFt * FT_TO_M;
      const climb = a.elev + dFrom * 0.08;
      const descent = b.elev + dTo * 0.0524; // 3° glide path
      const alt = Math.max(0, Math.min(cruise, climb, descent));
      const gs = route.speedKt * 0.514444 * (alt < 1000 ? 0.6 : 1);
      let vr = 0;
      if (alt === climb && climb < cruise) vr = gs * 0.08;
      else if (alt === descent && descent < cruise) vr = -gs * 0.0524;
      // Simulated offshore blind spot: low-level island approaches drop out of ADS-B coverage.
      if (ISLAND_STRIPS.has(route.to) && alt < 1000 * FT_TO_M && dTo < 15 * 1852) continue;
      // Outside the 250 NM receiver radius → not reported.
      if (haversine(lat, lon, 23.75, 120.95) > 250 * 1852) continue;
      const al = AIRLINE_BY_IATA[route.airline];
      const twDest = !!TW_AIRPORT_BY_IATA[route.to];
      const g = gateFor(route, twDest ? route.to : route.from);
      const st = legStatus(leg, now);
      aircraft.push({
        hex: hex6(flightNo(route) + leg.depart),
        callsign: route.icao + route.num,
        flightNo: flightNo(route),
        registration: null,
        lat,
        lon,
        altMeters: alt,
        onGround: alt < 5,
        speedMps: gs,
        trackDeg: bearing(lat, lon, b.lat, b.lon),
        verticalRateFpm: (vr / FT_TO_M) * 60,
        aircraftType: route.type,
        category: categorize(route.type),
        positionAgeSec: 0,
        airlineIcao: route.icao,
        airlineIata: route.airline,
        airlineZh: al?.zh ?? null,
        airlineEn: al?.en ?? null,
        airlineColor: al?.color ?? null,
        originIata: route.from,
        originCityZh: CITY_BY_IATA[route.from]?.zh ?? null,
        originCityEn: CITY_BY_IATA[route.from]?.en ?? null,
        destIata: route.to,
        destCityZh: CITY_BY_IATA[route.to]?.zh ?? null,
        destCityEn: CITY_BY_IATA[route.to]?.en ?? null,
        terminal: g.terminal,
        gate: g.gate,
        scheduledTime: epochToTaipeiIso(twDest ? leg.arrive : leg.depart),
        estimatedTime: epochToTaipeiIso(twDest ? leg.arrive : leg.depart),
        statusZh: st.zh,
        statusEn: st.en,
        timeKind: twDest ? 'arrival' : 'departure',
      });
    }
  }
  return { generatedAt: now, adsbSource: 'mock', fidsSource: 'mock', aircraft };
}

export function mockFidsAll(now: number): FidsEntry[] {
  const out: FidsEntry[] = [];
  for (const route of ROUTES) {
    const al = AIRLINE_BY_IATA[route.airline];
    for (const leg of legsAround(now, route, 3 * 3600_000, 5 * 3600_000)) {
      const st = legStatus(leg, now);
      const base = {
        flightNo: flightNo(route),
        airlineIata: route.airline,
        airlineZh: al?.zh ?? null,
        airlineEn: al?.en ?? null,
        isCargo: false,
      };
      if (TW_AIRPORT_BY_IATA[route.from] && Math.abs(leg.depart - now) < 4 * 3600_000) {
        const g = gateFor(route, route.from);
        out.push({
          ...base,
          direction: 'departure',
          airport: route.from,
          otherIata: route.to,
          otherCityZh: CITY_BY_IATA[route.to]?.zh ?? null,
          otherCityEn: CITY_BY_IATA[route.to]?.en ?? null,
          scheduledTime: epochToTaipeiIso(leg.depart),
          estimatedTime: epochToTaipeiIso(leg.depart),
          actualTime: now > leg.depart ? epochToTaipeiIso(leg.depart) : null,
          terminal: g.terminal,
          gate: g.gate,
          statusZh: st.zh === '抵達' ? '已飛' : st.zh,
          statusEn: st.en === 'Arrived' ? 'Departed' : st.en,
        });
      }
      if (TW_AIRPORT_BY_IATA[route.to] && Math.abs(leg.arrive - now) < 4 * 3600_000) {
        const g = gateFor(route, route.to);
        const arrived = now > leg.arrive;
        out.push({
          ...base,
          direction: 'arrival',
          airport: route.to,
          otherIata: route.from,
          otherCityZh: CITY_BY_IATA[route.from]?.zh ?? null,
          otherCityEn: CITY_BY_IATA[route.from]?.en ?? null,
          scheduledTime: epochToTaipeiIso(leg.arrive),
          estimatedTime: epochToTaipeiIso(leg.arrive),
          actualTime: arrived ? epochToTaipeiIso(leg.arrive) : null,
          terminal: g.terminal,
          gate: g.gate,
          statusZh: arrived ? '抵達' : '準時',
          statusEn: arrived ? 'Arrived' : 'On Time',
        });
      }
    }
  }
  return out;
}

export function fidsForAirport(all: FidsEntry[], airport: string, now: number, source: FidsResponse['source']): FidsResponse {
  const key = (e: FidsEntry) => e.scheduledTime ?? '';
  const rows = all.filter((e) => e.airport === airport).sort((a, b) => key(a).localeCompare(key(b)));
  return {
    generatedAt: now,
    source,
    airport,
    departures: rows.filter((e) => e.direction === 'departure'),
    arrivals: rows.filter((e) => e.direction === 'arrival'),
  };
}

// GET /api/flights  — adsb.lol live state vectors fused with TDX bulk FIDS (all 17 airports).
// GET /api/fids?airport=XXX — per-airport arrival/departure board from the same bulk cache.

import type { Aircraft, DataSource, FidsEntry, FidsResponse, FlightsResponse } from '../../airspace/shared/types';
import { FT_TO_M, KT_TO_MPS, normalizeTaipeiIso } from '../../airspace/shared/geo';
import {
  AIRLINE_BY_IATA,
  CITY_BY_IATA,
  TW_AIRPORT_BY_IATA,
  callsignToFlightNo,
  categorize,
  fidsFlightNo,
  translateStatus,
} from '../../airspace/shared/reference';
import { fidsForAirport, mockFidsAll, mockFlights } from '../../airspace/shared/mock';
import { cached } from './cache';
import { LIMITS, clip, readJsonCapped } from './limits';
import { hasTdx, tdxGet, type TdxEnv, type TdxName } from './tdx';

export const ADSB_URL = 'https://api.adsb.lol/v2/point/23.75/120.95/250';

// ---------------------------------------------------------------- ADS-B

interface AdsbAc {
  hex: string;
  flight?: string;
  r?: string;
  t?: string;
  category?: string;
  lat?: number;
  lon?: number;
  alt_baro?: number | 'ground';
  alt_geom?: number;
  gs?: number;
  track?: number;
  true_heading?: number;
  baro_rate?: number;
  geom_rate?: number;
  seen_pos?: number;
  dbFlags?: number;
}

export function parseAdsb(list: AdsbAc[]): Aircraft[] {
  const out: Aircraft[] = [];
  for (const a of list.slice(0, LIMITS.adsbAircraft)) {
    if (typeof a.hex !== 'string' || !/^~?[0-9a-fA-F]{6}$/.test(a.hex)) continue;
    if (typeof a.lat !== 'number' || typeof a.lon !== 'number') continue;
    if (Math.abs(a.lat) > 90 || Math.abs(a.lon) > 180) continue;
    if ((a.seen_pos ?? 0) > 60) continue;
    const onGround = a.alt_baro === 'ground';
    const altFt = onGround ? 0 : typeof a.alt_geom === 'number' ? a.alt_geom : typeof a.alt_baro === 'number' ? a.alt_baro : 0;
    const callsign = clip(a.flight, 12) ?? clip(a.r, 12) ?? a.hex.toUpperCase();
    const fn = callsignToFlightNo(callsign);
    const airline = fn?.iata ? AIRLINE_BY_IATA[fn.iata] : undefined;
    out.push({
      hex: a.hex.toLowerCase(),
      callsign,
      flightNo: fn?.flightNo ?? null,
      registration: clip(a.r, 12),
      lat: a.lat,
      lon: a.lon,
      altMeters: Math.max(0, altFt * FT_TO_M),
      onGround,
      speedMps: (a.gs ?? 0) * KT_TO_MPS,
      trackDeg: a.track ?? a.true_heading ?? 0,
      verticalRateFpm: a.geom_rate ?? a.baro_rate ?? 0,
      aircraftType: clip(a.t, 8),
      category: categorize(a.t, a.category, ((a.dbFlags ?? 0) & 1) === 1),
      positionAgeSec: a.seen_pos ?? 0,
      airlineIcao: fn?.icao ?? null,
      airlineIata: fn?.iata ?? null,
      airlineZh: airline?.zh ?? null,
      airlineEn: airline?.en ?? null,
      airlineColor: airline?.color ?? null,
      originIata: null,
      originCityZh: null,
      originCityEn: null,
      destIata: null,
      destCityZh: null,
      destCityEn: null,
      terminal: null,
      gate: null,
      scheduledTime: null,
      estimatedTime: null,
      statusZh: null,
      statusEn: null,
      timeKind: null,
    });
  }
  return out;
}

async function fetchAdsb(): Promise<Aircraft[]> {
  const res = await fetch(ADSB_URL, {
    headers: { 'user-agent': 'taiwan-rail-map airspace (Cloudflare Worker)', accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`adsb.lol ${res.status}`);
  const j = await readJsonCapped<{ ac?: AdsbAc[] }>(res, LIMITS.adsbBytes, 'adsb.lol');
  return parseAdsb(Array.isArray(j.ac) ? j.ac : []);
}

// ---------------------------------------------------------------- TDX FIDS

interface TdxFidsDeparture {
  FlightDate?: string;
  FlightNumber: string;
  AirlineID: string;
  DepartureAirportID: string;
  ArrivalAirportID: string;
  ScheduleDepartureTime?: string;
  ActualDepartureTime?: string;
  EstimatedDepartureTime?: string;
  DepartureRemark?: string;
  Terminal?: string;
  Gate?: string;
  IsCargo?: boolean;
}

interface TdxFidsArrival {
  FlightDate?: string;
  FlightNumber: string;
  AirlineID: string;
  DepartureAirportID: string;
  ArrivalAirportID: string;
  ScheduleArrivalTime?: string;
  ActualArrivalTime?: string;
  EstimatedArrivalTime?: string;
  ArrivalRemark?: string;
  Terminal?: string;
  Gate?: string;
  IsCargo?: boolean;
}

interface TdxAirline {
  AirlineID: string;
  AirlineName?: TdxName;
}

interface TdxAirport {
  AirportID: string;
  AirportName?: TdxName;
  AirportCityName?: TdxName;
}

interface NameTables {
  airlines: Record<string, { zh: string | null; en: string | null }>;
  cities: Record<string, { zh: string | null; en: string | null }>;
}

function cityOf(iata: string, names: NameTables): { zh: string | null; en: string | null } {
  return CITY_BY_IATA[iata] ?? names.cities[iata] ?? { zh: null, en: null };
}

function airlineOf(iata: string, names: NameTables): { zh: string | null; en: string | null } {
  const ref = AIRLINE_BY_IATA[iata];
  if (ref) return { zh: ref.zh, en: ref.en };
  return names.airlines[iata] ?? { zh: null, en: null };
}

export function normalizeFids(deps: TdxFidsDeparture[], arrs: TdxFidsArrival[], names: NameTables): FidsEntry[] {
  const out: FidsEntry[] = [];
  const okRow = (r: { AirlineID?: unknown; FlightNumber?: unknown; DepartureAirportID?: unknown; ArrivalAirportID?: unknown }) =>
    typeof r.AirlineID === 'string' && /^[A-Z0-9]{2,3}$/.test(r.AirlineID) &&
    (typeof r.FlightNumber === 'string' || typeof r.FlightNumber === 'number') && String(r.FlightNumber).length <= 8 &&
    typeof r.DepartureAirportID === 'string' && /^[A-Z]{3}$/.test(r.DepartureAirportID) &&
    typeof r.ArrivalAirportID === 'string' && /^[A-Z]{3}$/.test(r.ArrivalAirportID);
  for (const d of (Array.isArray(deps) ? deps : []).slice(0, LIMITS.fidsRows)) {
    if (!okRow(d) || !TW_AIRPORT_BY_IATA[d.DepartureAirportID]) continue;
    const st = translateStatus(clip(d.DepartureRemark, 40));
    const al = airlineOf(d.AirlineID, names);
    const city = cityOf(d.ArrivalAirportID, names);
    out.push({
      flightNo: fidsFlightNo(d.AirlineID, d.FlightNumber),
      airlineIata: d.AirlineID,
      airlineZh: al.zh,
      airlineEn: al.en,
      direction: 'departure',
      airport: d.DepartureAirportID,
      otherIata: d.ArrivalAirportID,
      otherCityZh: city.zh,
      otherCityEn: city.en,
      scheduledTime: normalizeTaipeiIso(d.ScheduleDepartureTime),
      estimatedTime: normalizeTaipeiIso(d.EstimatedDepartureTime),
      actualTime: normalizeTaipeiIso(d.ActualDepartureTime),
      terminal: clip(d.Terminal, 8),
      gate: clip(d.Gate, 8),
      statusZh: st.zh,
      statusEn: st.en,
      isCargo: !!d.IsCargo,
    });
  }
  for (const a of (Array.isArray(arrs) ? arrs : []).slice(0, LIMITS.fidsRows)) {
    if (!okRow(a) || !TW_AIRPORT_BY_IATA[a.ArrivalAirportID]) continue;
    const st = translateStatus(clip(a.ArrivalRemark, 40));
    const al = airlineOf(a.AirlineID, names);
    const city = cityOf(a.DepartureAirportID, names);
    out.push({
      flightNo: fidsFlightNo(a.AirlineID, a.FlightNumber),
      airlineIata: a.AirlineID,
      airlineZh: al.zh,
      airlineEn: al.en,
      direction: 'arrival',
      airport: a.ArrivalAirportID,
      otherIata: a.DepartureAirportID,
      otherCityZh: city.zh,
      otherCityEn: city.en,
      scheduledTime: normalizeTaipeiIso(a.ScheduleArrivalTime),
      estimatedTime: normalizeTaipeiIso(a.EstimatedArrivalTime),
      actualTime: normalizeTaipeiIso(a.ActualArrivalTime),
      terminal: clip(a.Terminal, 8),
      gate: clip(a.Gate, 8),
      statusZh: st.zh,
      statusEn: st.en,
      isCargo: !!a.IsCargo,
    });
  }
  return out;
}

// ---------------------------------------------------------------- TDX budget
//
// The free TDX plan allows only ~50 API calls a day, so visitors' requests never call TDX.
// A Cron Trigger (see wrangler.toml) fetches both bulk boards on a fixed timetable and stores
// one snapshot in KV; every request reads that snapshot. A per-day counter in KV refuses any
// call that would pass TDX_DAILY_LIMIT, so traffic and retries can't exceed the quota.

const SNAPSHOT_KEY = 'tdx:fids:snapshot';
const NAMES_KEY = 'tdx:names:v2';
const SNAPSHOT_MAX_AGE_MS = 6 * 3600_000; // older boards are worse than none
const SNAPSHOT_RELOAD_MS = 60_000; // KV reads per isolate: at most one a minute
const DEFAULT_DAILY_LIMIT = 50;
const NAMES_TTL_S = 7 * 24 * 3600;

interface FidsSnapshot {
  at: number;
  entries: FidsEntry[];
}

export interface BudgetEnv extends TdxEnv {
  TDX_DAILY_LIMIT?: string;
}

/** Taipei calendar day (UTC+8, no DST), e.g. 2026-12-09: the quota resets at Taipei midnight. */
export function taipeiDay(now: number): string {
  return new Date(now + 8 * 3600_000).toISOString().slice(0, 10);
}

function dailyLimit(env: BudgetEnv): number {
  const n = Number(env.TDX_DAILY_LIMIT);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : DEFAULT_DAILY_LIMIT;
}

/** Reserve `n` calls for today; false (and nothing reserved) if that would pass the limit. */
async function reserveCalls(env: BudgetEnv, n: number, now: number): Promise<boolean> {
  const kv = env.EDGE_KV;
  if (!kv) return false;
  const key = `tdx:calls:${taipeiDay(now)}`;
  const used = Number((await kv.get(key)) ?? 0) || 0;
  if (used + n > dailyLimit(env)) return false;
  // Counted before calling: a failed call still used quota on TDX's side.
  await kv.put(key, String(used + n), { expirationTtl: 3 * 24 * 3600 });
  return true;
}

export async function tdxCallsToday(env: BudgetEnv, now = Date.now()): Promise<number | null> {
  if (!env.EDGE_KV) return null;
  return Number((await env.EDGE_KV.get(`tdx:calls:${taipeiDay(now)}`)) ?? 0) || 0;
}

async function namesForRefresh(env: BudgetEnv, now: number): Promise<NameTables> {
  const kv = env.EDGE_KV!;
  const stored = await kv.get<NameTables>(NAMES_KEY, 'json').catch(() => null);
  if (stored) return stored;
  const empty: NameTables = { airlines: {}, cities: {} };
  if (!(await reserveCalls(env, 2, now))) return empty; // reference tables still cover the common names
  const [airlines, airports] = await Promise.all([
    tdxGet<TdxAirline[]>(env, null, '/v2/Air/Airline?$format=JSON').catch(() => [] as TdxAirline[]),
    tdxGet<TdxAirport[]>(env, null, '/v2/Air/Airport?$format=JSON').catch(() => [] as TdxAirport[]),
  ]);
  const t: NameTables = { airlines: {}, cities: {} };
  for (const a of Array.isArray(airlines) ? airlines : []) {
    if (typeof a.AirlineID === 'string') t.airlines[a.AirlineID] = { zh: clip(a.AirlineName?.Zh_tw, 40), en: clip(a.AirlineName?.En, 60) };
  }
  for (const a of Array.isArray(airports) ? airports : []) {
    if (typeof a.AirportID !== 'string') continue;
    const n = a.AirportCityName ?? a.AirportName;
    t.cities[a.AirportID] = { zh: clip(n?.Zh_tw, 40), en: clip(n?.En, 60) };
  }
  // Stored even when empty (a failed lookup), so it isn't retried every run; empty retries after a day.
  const found = Object.keys(t.airlines).length + Object.keys(t.cities).length > 0;
  await kv.put(NAMES_KEY, JSON.stringify(t), { expirationTtl: found ? NAMES_TTL_S : 24 * 3600 });
  return t;
}

/**
 * Cron job: fetch both bulk FIDS boards (2 TDX calls) and store the snapshot.
 * Returns what happened, for logs and tests.
 */
export async function refreshFidsSnapshot(env: BudgetEnv, now = Date.now()): Promise<'ok' | 'no-tdx' | 'no-kv' | 'over-budget' | 'failed'> {
  if (!hasTdx(env)) return 'no-tdx';
  if (!env.EDGE_KV) return 'no-kv';
  const names = await namesForRefresh(env, now);
  if (!(await reserveCalls(env, 2, now))) return 'over-budget';
  try {
    const [deps, arrs] = await Promise.all([
      tdxGet<TdxFidsDeparture[]>(env, null, '/v2/Air/FIDS/Airport/Departure?$format=JSON'),
      tdxGet<TdxFidsArrival[]>(env, null, '/v2/Air/FIDS/Airport/Arrival?$format=JSON'),
    ]);
    const snap: FidsSnapshot = { at: now, entries: normalizeFids(deps, arrs, names) };
    await env.EDGE_KV.put(SNAPSHOT_KEY, JSON.stringify(snap), { expirationTtl: 24 * 3600 });
    memSnap = { snap, loadedAt: Date.now() };
    return 'ok';
  } catch (err) {
    console.error('[cron] TDX refresh failed:', err instanceof Error ? err.message : err);
    return 'failed';
  }
}

let memSnap: { snap: FidsSnapshot | null; loadedAt: number } | null = null;

async function readSnapshot(env: BudgetEnv): Promise<FidsSnapshot | null> {
  if (!env.EDGE_KV) return null;
  if (memSnap && Date.now() - memSnap.loadedAt < SNAPSHOT_RELOAD_MS) return memSnap.snap;
  let snap: FidsSnapshot | null = null;
  try {
    const v = await env.EDGE_KV.get<FidsSnapshot>(SNAPSHOT_KEY, 'json');
    if (v && typeof v.at === 'number' && Array.isArray(v.entries)) snap = v;
  } catch {
    snap = memSnap?.snap ?? null; // keep the last good one if KV hiccups
  }
  memSnap = { snap, loadedAt: Date.now() };
  return snap;
}

/** For tests: forget the in-memory snapshot. */
export function _resetSnapshotMemo(): void {
  memSnap = null;
}

/** Request path: reads the cron snapshot only. Never calls TDX. */
export async function loadFids(env: BudgetEnv, _ctx: ExecutionContext | null): Promise<{ source: DataSource; entries: FidsEntry[]; updatedAt: number | null }> {
  if (hasTdx(env)) {
    const snap = await readSnapshot(env);
    if (snap && Date.now() - snap.at < SNAPSHOT_MAX_AGE_MS) return { source: 'tdx', entries: snap.entries, updatedAt: snap.at };
  }
  return { source: 'mock', entries: mockFidsAll(Date.now()), updatedAt: null };
}

// ---------------------------------------------------------------- fusion

function timeOf(e: FidsEntry): number {
  const s = e.estimatedTime ?? e.scheduledTime;
  return s ? Date.parse(s) : NaN;
}

/** Pick the FIDS rows that most plausibly describe the leg an airborne aircraft is flying now. */
export function enrich(aircraft: Aircraft[], fids: FidsEntry[], now: number): Aircraft[] {
  const byFlight = new Map<string, FidsEntry[]>();
  for (const e of fids) {
    const list = byFlight.get(e.flightNo);
    if (list) list.push(e);
    else byFlight.set(e.flightNo, [e]);
  }
  const closest = (rows: FidsEntry[] | undefined, dir: FidsEntry['direction']) => {
    let best: FidsEntry | null = null;
    let bestD = Infinity;
    for (const r of rows ?? []) {
      if (r.direction !== dir) continue;
      const t = timeOf(r);
      // Departures: prefer recent past; arrivals: prefer near future.
      const d = Number.isNaN(t) ? 1e12 : dir === 'departure' ? Math.abs(now - t - 30 * 60_000) : Math.abs(t - now - 30 * 60_000);
      if (d < bestD) {
        bestD = d;
        best = r;
      }
    }
    return bestD < 14 * 3600_000 ? best : null;
  };

  return aircraft.map((ac) => {
    if (!ac.flightNo) return ac;
    const rows = byFlight.get(ac.flightNo);
    if (!rows) return ac;
    const dep = closest(rows, 'departure');
    const arr = closest(rows, 'arrival');
    const originIata = dep?.airport ?? arr?.otherIata ?? null;
    const destIata = arr?.airport ?? dep?.otherIata ?? null;
    // Airborne & arriving in Taiwan → arrival leg info is the interesting one.
    const lead = arr && (!dep || !ac.onGround) ? arr : dep;
    const o = originIata ? CITY_BY_IATA[originIata] : undefined;
    const d = destIata ? CITY_BY_IATA[destIata] : undefined;
    return {
      ...ac,
      airlineZh: ac.airlineZh ?? lead?.airlineZh ?? null,
      airlineEn: ac.airlineEn ?? lead?.airlineEn ?? null,
      originIata,
      originCityZh: o?.zh ?? (dep ? null : arr?.otherCityZh ?? null),
      originCityEn: o?.en ?? (dep ? null : arr?.otherCityEn ?? null),
      destIata,
      destCityZh: d?.zh ?? (arr ? null : dep?.otherCityZh ?? null),
      destCityEn: d?.en ?? (arr ? null : dep?.otherCityEn ?? null),
      terminal: lead?.terminal ?? null,
      gate: lead?.gate ?? null,
      scheduledTime: lead?.scheduledTime ?? null,
      estimatedTime: lead?.estimatedTime ?? lead?.actualTime ?? null,
      statusZh: lead?.statusZh ?? null,
      statusEn: lead?.statusEn ?? null,
      timeKind: lead?.direction ?? null,
    };
  });
}

export async function handleFlights(env: TdxEnv, ctx: ExecutionContext): Promise<FlightsResponse> {
  return cached(env, ctx, 'api:flights', 8, async () => {
    const now = Date.now();
    let aircraft: Aircraft[];
    let adsbSource: DataSource = 'live';
    try {
      aircraft = await cached(env, ctx, 'adsb:point', 8, fetchAdsb);
    } catch {
      const m = mockFlights(now);
      return { ...m, fidsSource: 'mock' as DataSource };
    }
    const fids = await loadFids(env, ctx);
    if (fids.source === 'mock') {
      // Mock FIDS can't describe real aircraft: return live telemetry un-enriched.
      return { generatedAt: now, adsbSource, fidsSource: 'unavailable', aircraft };
    }
    aircraft = enrich(aircraft, fids.entries, now);
    adsbSource = 'live';
    return { generatedAt: now, adsbSource, fidsSource: fids.source, aircraft };
  });
}

export async function handleFids(env: TdxEnv, ctx: ExecutionContext, airport: string): Promise<FidsResponse> {
  const fids = await loadFids(env, ctx);
  return fidsForAirport(fids.entries, airport, Date.now(), fids.source);
}

import type { Aircraft, AirportInfo, FlightsResponse } from '../../shared/types';
import { DEG, FT_TO_M, NM_TO_M, angleDiff, bearing, clamp, haversine, offset, wrap360 } from '../../shared/geo';
import { TW_AIRPORT_BY_IATA } from '../../shared/reference';
import { TRAIL_SECONDS } from '../config';

export interface TrailPoint {
  t: number;
  lat: number;
  lon: number;
  alt: number;
}

export interface Ghost {
  startedAt: number;
  airport: AirportInfo;
  targetLat: number;
  targetLon: number;
  targetAlt: number;
  runwayHeading: number;
  glideSlope: number;
  landedAt: number | null;
  prevDist: number;
}

export interface SimAircraft {
  data: Aircraft;

  lat: number;
  lon: number;
  alt: number;
  track: number;
  turnRate: number;
  gs: number;
  vs: number;

  offLat: number;
  offLon: number;
  offAlt: number;

  dLat: number;
  dLon: number;
  dAlt: number;
  groundAlt: number; // last known terrain height below the aircraft (m)
  heading: number;
  pitch: number;
  roll: number;

  lastPollAt: number;
  lastPollTrack: number;
  missingSince: number | null;
  ghost: Ghost | null;
  trail: TrailPoint[];
  lastTrailAt: number;
}

const OFFSET_TAU = 1.4;
const MISSING_TIMEOUT_MS = 25_000;
const GHOST_MAX_MS = 180_000;
const GHOST_ALT_M = 1500 * FT_TO_M;
const GHOST_RADIUS_M = 15 * NM_TO_M;
/** Above Taiwan's highest peak (3,952 m) no terrain lookup is needed. */
const TERRAIN_MAX_M = 4200;
const G = 9.81;

function landed(status: string | null): boolean {
  return !!status && /arriv|landed|cancel/i.test(status);
}

export function landingThreshold(ap: AirportInfo, fromLat: number, fromLon: number): { lat: number; lon: number; heading: number } {
  const rwy = ap.runways[0];
  const brgIn = bearing(fromLat, fromLon, ap.lat, ap.lon);
  const h1 = rwy?.headingDeg ?? brgIn;
  const h2 = wrap360(h1 + 180);
  const heading = Math.abs(angleDiff(brgIn, h1)) <= Math.abs(angleDiff(brgIn, h2)) ? h1 : h2;
  const half = (rwy?.lengthM ?? 1000) / 2;

  const [lat, lon] = offset(ap.lat, ap.lon, heading + 180, half * 0.85);
  return { lat, lon, heading };
}

export class FlightSim {
  readonly aircraft = new Map<string, SimAircraft>();

  meta: Pick<FlightsResponse, 'adsbSource' | 'fidsSource' | 'generatedAt'> | null = null;

  /** Terrain height (m above sea level; 0 with terrain off), or null while it is still loading. */
  ground: (lat: number, lon: number) => number | null = () => 0;

  ingest(resp: FlightsResponse, now: number): void {
    this.meta = { adsbSource: resp.adsbSource, fidsSource: resp.fidsSource, generatedAt: resp.generatedAt };
    const seen = new Set<string>();
    for (const ac of resp.aircraft) {
      seen.add(ac.hex);
      const s = this.aircraft.get(ac.hex);

      // The same fix again (the Worker serves positions from short caches): keep flying the current estimate.
      // Re-ingesting it would pull the aircraft back to where it was seconds ago.
      const d0 = s?.data;
      if (s && d0 && !s.ghost && d0.positionAt === ac.positionAt && d0.positionAgeSec === ac.positionAgeSec &&
          d0.lat === ac.lat && d0.lon === ac.lon && d0.altMeters === ac.altMeters && d0.onGround === ac.onGround &&
          d0.speedMps === ac.speedMps && d0.trackDeg === ac.trackDeg) {
        s.data = ac;
        s.missingSince = null;
        continue;
      }

      // How old the position is now: with positionAt and servedAt both on the Worker's clock, cache time is counted exactly;
      // an older Worker only gives the age when its reply was generated, so add the time since then.
      const age = clamp(
        ac.positionAt != null && resp.servedAt != null
          ? (resp.servedAt - ac.positionAt) / 1000
          : ac.positionAgeSec + Math.max(0, (now - resp.generatedAt) / 1000),
        0,
        30,
      );
      const [pLat, pLon] = age > 0 ? offset(ac.lat, ac.lon, ac.trackDeg, ac.speedMps * age) : [ac.lat, ac.lon];
      const vs = (ac.verticalRateFpm * FT_TO_M) / 60;
      const pAlt = Math.max(0, ac.altMeters + vs * age);
      if (!s) {
        this.aircraft.set(ac.hex, {
          data: ac,
          lat: pLat,
          lon: pLon,
          alt: pAlt,
          track: ac.trackDeg,
          turnRate: 0,
          gs: ac.speedMps,
          vs,
          offLat: 0,
          offLon: 0,
          offAlt: 0,
          dLat: pLat,
          dLon: pLon,
          dAlt: pAlt,
          groundAlt: 0,
          heading: ac.trackDeg,
          pitch: Math.atan2(vs, Math.max(ac.speedMps, 30)),
          roll: 0,
          lastPollAt: now,
          lastPollTrack: ac.trackDeg,
          missingSince: null,
          ghost: null,
          trail: [{ t: now, lat: pLat, lon: pLon, alt: pAlt }],
          lastTrailAt: now,
        });
        continue;
      }
      const dtPoll = (now - s.lastPollAt) / 1000;

      if (dtPoll > 2 && dtPoll < 40 && ac.speedMps > 30 && !ac.onGround) {
        s.turnRate = clamp(angleDiff(s.lastPollTrack, ac.trackDeg) / dtPoll, -6, 6);
      } else {
        s.turnRate = 0;
      }

      const jump = haversine(s.dLat, s.dLon, pLat, pLon);
      if (jump > 30_000) {
        s.offLat = s.offLon = s.offAlt = 0;
      } else {
        s.offLat = s.dLat - pLat;
        s.offLon = s.dLon - pLon;
        s.offAlt = s.dAlt - pAlt;
      }
      s.data = ac;
      s.lat = pLat;
      s.lon = pLon;
      s.alt = pAlt;
      s.track = ac.trackDeg;
      s.gs = ac.speedMps;
      s.vs = vs;
      s.lastPollAt = now;
      s.lastPollTrack = ac.trackDeg;
      s.missingSince = null;
      s.ghost = null;
    }

    for (const s of this.aircraft.values()) {
      if (seen.has(s.data.hex) || s.missingSince !== null) continue;
      s.missingSince = now;
      this.maybeGhost(s, now);
    }
  }

  private maybeGhost(s: SimAircraft, now: number): void {
    const d = s.data;
    if (!d.destIata || landed(d.statusEn)) return;
    const ap = TW_AIRPORT_BY_IATA[d.destIata];
    if (!ap) return;
    // ADS-B coverage often ends low over the sea near outlying islands; finish the approach from the last fix.
    if (s.dAlt - ap.elevationM > GHOST_ALT_M) return;
    const dist = haversine(s.dLat, s.dLon, ap.lat, ap.lon);
    if (dist > GHOST_RADIUS_M) return;
    const thr = landingThreshold(ap, s.dLat, s.dLon);
    const dThr = Math.max(500, haversine(s.dLat, s.dLon, thr.lat, thr.lon));
    s.ghost = {
      startedAt: now,
      airport: ap,
      targetLat: thr.lat,
      targetLon: thr.lon,
      targetAlt: ap.elevationM,
      runwayHeading: thr.heading,
      glideSlope: Math.max(0, s.dAlt - ap.elevationM) / dThr,
      landedAt: null,
      prevDist: Infinity,
    };
    s.gs = Math.max(35, s.gs);
  }

  update(now: number, dtSec: number): void {
    const dt = clamp(dtSec, 0, 0.25);
    const decay = Math.exp(-dt / OFFSET_TAU);
    for (const s of this.aircraft.values()) {
      if (s.ghost) {
        if (this.stepGhost(s, now, dt)) {
          this.aircraft.delete(s.data.hex);
          continue;
        }
      } else {
        if (s.missingSince !== null && now - s.missingSince > MISSING_TIMEOUT_MS) {
          this.aircraft.delete(s.data.hex);
          continue;
        }
        if (!s.data.onGround || s.gs > 3) {
          s.track = wrap360(s.track + s.turnRate * dt);
          const [la, lo] = offset(s.lat, s.lon, s.track, s.gs * dt);
          s.lat = la;
          s.lon = lo;
          s.alt = Math.max(0, s.alt + s.vs * dt);
        }

        if (now - s.lastPollAt > 12_000) s.turnRate *= Math.exp(-dt / 6);
      }
      s.offLat *= decay;
      s.offLon *= decay;
      s.offAlt *= decay;
      s.dLat = s.lat + s.offLat;
      s.dLon = s.lon + s.offLon;
      // Grounded aircraft report altitude 0 and a descent can be extrapolated too far: never go below the terrain.
      const alt = s.alt + s.offAlt;
      if (alt < TERRAIN_MAX_M) s.groundAlt = this.ground(s.dLat, s.dLon) ?? s.groundAlt;
      s.dAlt = Math.max(0, s.groundAlt, alt);

      const kH = 1 - Math.exp(-dt / 0.5);
      s.heading = wrap360(s.heading + angleDiff(s.heading, s.track) * kH);
      const pitchT = s.data.onGround ? 0 : Math.atan2(s.vs, Math.max(s.gs, 30));
      const rollT = s.data.onGround ? 0 : clamp(Math.atan((s.gs * s.turnRate * DEG) / G), -0.6, 0.6);
      const kA = 1 - Math.exp(-dt / 0.9);
      s.pitch += (pitchT - s.pitch) * kA;
      s.roll += (rollT - s.roll) * kA;

      if (now - s.lastTrailAt >= 1000) {
        s.trail.push({ t: now, lat: s.dLat, lon: s.dLon, alt: s.dAlt });
        s.lastTrailAt = now;
        const cutoff = now - TRAIL_SECONDS * 1000;
        while (s.trail.length && s.trail[0].t < cutoff) s.trail.shift();
      }
    }
  }

  private stepGhost(s: SimAircraft, now: number, dt: number): boolean {
    const g = s.ghost!;
    if (now - g.startedAt > GHOST_MAX_MS) return true;
    if (g.landedAt !== null) {

      s.gs = Math.max(0, s.gs - 4 * dt);
      s.track = wrap360(s.track + angleDiff(s.track, g.runwayHeading) * (1 - Math.exp(-dt / 2)));
      const [la, lo] = offset(s.lat, s.lon, s.track, s.gs * dt);
      s.lat = la;
      s.lon = lo;
      s.alt = g.targetAlt;
      s.vs = 0;
      s.turnRate = 0;
      return now - g.landedAt > 25_000;
    }
    const dist = haversine(s.lat, s.lon, g.targetLat, g.targetLon);

    if (dist < Math.max(120, s.gs * dt * 1.5) || (dist < 600 && dist > g.prevDist)) {
      g.landedAt = now;
      return false;
    }
    g.prevDist = dist;

    const back = dist > 1500 ? Math.min(dist * 0.45, 3000) : 0;
    const [aimLat, aimLon] = back > 0 ? offset(g.targetLat, g.targetLon, g.runwayHeading + 180, back) : [g.targetLat, g.targetLon];
    const desired = bearing(s.lat, s.lon, aimLat, aimLon);
    const err = angleDiff(s.track, desired);
    s.turnRate = clamp(err * 1.0, -5, 5);
    s.track = wrap360(s.track + s.turnRate * dt);

    const vApp = s.data.category === 'commuter' ? 46 : s.data.category === 'turboprop' ? 58 : 72;
    s.gs += (vApp - s.gs) * (1 - Math.exp(-dt / 20));
    const [la, lo] = offset(s.lat, s.lon, s.track, s.gs * dt);
    s.lat = la;
    s.lon = lo;
    const targetAltNow = g.targetAlt + g.glideSlope * Math.max(0, dist - s.gs * dt);
    s.vs = (targetAltNow - s.alt) / Math.max(dt, 1e-3);
    s.vs = clamp(s.vs, -8, 2);
    s.alt = Math.max(g.targetAlt, s.alt + s.vs * dt);
    return false;
  }
}

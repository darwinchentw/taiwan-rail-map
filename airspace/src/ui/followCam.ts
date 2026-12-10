import { DEG, angleDiff, clamp, offset, wrap360 } from '../../shared/geo';
import type { MapLike } from '../host';

export type AirFollowMode = 'off' | 'position' | 'chase' | 'top' | 'orbit';

export const AIR_FMODES: [AirFollowMode, string][] = [
  ['off', '不跟機'],
  ['position', '跟機（自由視角）'],
  ['chase', '機尾追蹤'],
  ['top', '正上方俯視'],
  ['orbit', '環繞'],
];

export interface FollowTarget {
  lat: number;
  lon: number;

  height: number;
  heading: number;
  sizeM: number;
}

const EARTH_CIRC = 40_075_016.686;

function zoomForDistance(map: MapLike, lat: number, distM: number): number {
  const H = map.getCanvas().clientHeight || 800;
  const z = Math.log2((EARTH_CIRC * Math.cos(lat * DEG) * 1.5 * H) / (512 * Math.max(distM, 1)));
  return clamp(z, map.getMinZoom?.() ?? 0, map.getMaxZoom?.() ?? 20);
}

function distanceForZoom(map: MapLike, lat: number, z: number): number {
  const H = map.getCanvas().clientHeight || 800;
  return (EARTH_CIRC * Math.cos(lat * DEG) * 1.5 * H) / (512 * Math.pow(2, z));
}

export class AirFollow {
  mode: AirFollowMode = 'off';
  private bearing = 0;
  private t0 = 0;
  private b0 = 0;

  private distScale = 1;

  constructor(private map: MapLike) {
    map.getCanvas().parentElement?.addEventListener(
      'wheel',
      (e) => {
        if (this.mode === 'chase' || this.mode === 'top' || this.mode === 'orbit') {
          this.distScale = clamp(this.distScale * Math.exp(e.deltaY * 0.0015), 0.25, 30);
        }
      },
      { passive: true },
    );
  }

  set(mode: AirFollowMode): void {
    this.mode = mode;
    this.bearing = this.map.getBearing();
    this.t0 = performance.now();
    this.b0 = this.bearing;
    this.distScale = 1;
  }

  update(t: FollowTarget, now: number, dt: number): void {
    if (this.mode === 'off') return;
    const map = this.map;
    const maxPitch = map.getMaxPitch?.() ?? 80;
    const k = 1 - Math.pow(1 - 0.08, dt * 60);
    const h = Math.max(0, t.height);
    const z0 = map.getZoom();
    const p0 = map.getPitch();
    let pitch = p0;
    let bearing = map.getBearing();
    let zoom = z0;

    if (this.mode === 'position') {

      const minD = h / Math.cos(pitch * DEG) + t.sizeM * 6;
      zoom = Math.min(z0, zoomForDistance(map, t.lat, minD));
    } else {
      this.bearing = wrap360(this.bearing + angleDiff(this.bearing, t.heading) * (1 - Math.pow(1 - 0.04, dt * 60)));
      let target = p0;
      let dist = 0;
      if (this.mode === 'chase') {
        target = Math.min(70, maxPitch);
        bearing = this.bearing;
        dist = Math.max(t.sizeM * 7, 120) * this.distScale;
      } else if (this.mode === 'top') {
        target = 0;
        bearing = this.bearing;
        dist = Math.max(t.sizeM * 30, 900) * this.distScale;
      } else {
        target = Math.min(60, maxPitch);
        bearing = wrap360(this.b0 + (now - this.t0) / 300);
        dist = Math.max(t.sizeM * 12, 250) * this.distScale;
      }
      pitch = p0 + (target - p0) * k;
      const want = zoomForDistance(map, t.lat, h / Math.cos(pitch * DEG) + dist);
      zoom = z0 + (want - z0) * k;
      bearing = this.mode === 'orbit' ? bearing : wrap360(map.getBearing() + angleDiff(map.getBearing(), bearing) * 0.5);
    }

    // No centre elevation in MapLibre 4: centre on the ground point the camera looks through the aircraft at.
    const shift = Math.min(h * Math.tan(pitch * DEG), distanceForZoom(map, t.lat, zoom) * 0.95);
    const [cLat, cLon] = offset(t.lat, t.lon, bearing, shift);
    map.jumpTo({ center: [cLon, cLat], zoom, pitch, bearing });
  }
}

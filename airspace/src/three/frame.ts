// Local metric frame for Three.js, anchored at a fixed Web-Mercator origin.
//
// Rendering every object in raw Mercator units (0..1) loses float32 precision at street zoom,
// so the scene works in "origin meters": x east, y north, z up, where one unit equals one
// meter *at the origin latitude*. Positions are converted exactly through Mercator, and
// heights / model sizes are corrected by the local Mercator scale factor.
//
//   clip = mainMatrix · T(originMerc) · S(u0, −u0, u0) · local

import { DEG } from '../../shared/geo';

const EARTH_CIRC = 2 * Math.PI * 6_371_008.8;

export function mercX(lon: number): number {
  return (180 + lon) / 360;
}

export function mercY(lat: number): number {
  return (180 - (180 / Math.PI) * Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))) / 360;
}

export class LocalFrame {
  readonly x0: number;
  readonly y0: number;
  /** Mercator units per meter at the origin latitude. */
  readonly u0: number;
  private readonly cosLat0: number;

  constructor(readonly lon0: number, readonly lat0: number) {
    this.x0 = mercX(lon0);
    this.y0 = mercY(lat0);
    this.cosLat0 = Math.cos(lat0 * DEG);
    this.u0 = 1 / (EARTH_CIRC * this.cosLat0);
  }

  /** Scale factor converting true meters at `lat` into local units. */
  k(lat: number): number {
    return this.cosLat0 / Math.cos(lat * DEG);
  }

  toLocal(lat: number, lon: number, altM: number, out: { x: number; y: number; z: number }): void {
    out.x = (mercX(lon) - this.x0) / this.u0;
    out.y = -(mercY(lat) - this.y0) / this.u0;
    out.z = altM * this.k(lat);
  }

  /** Column-major 4×4 matrix: local → Mercator. */
  localToMercator(): number[] {
    const u = this.u0;
    return [u, 0, 0, 0, 0, -u, 0, 0, 0, 0, u, 0, this.x0, this.y0, 0, 1];
  }

  /** Local units per CSS pixel at the given zoom (MapLibre world = 512·2^z px per Mercator unit). */
  unitsPerPixel(zoom: number): number {
    return 1 / (this.u0 * 512 * Math.pow(2, zoom));
  }
}

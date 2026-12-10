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

  readonly u0: number;
  private readonly cosLat0: number;

  constructor(readonly lon0: number, readonly lat0: number) {
    this.x0 = mercX(lon0);
    this.y0 = mercY(lat0);
    this.cosLat0 = Math.cos(lat0 * DEG);
    this.u0 = 1 / (EARTH_CIRC * this.cosLat0);
  }

  k(lat: number): number {
    return this.cosLat0 / Math.cos(lat * DEG);
  }

  toLocal(lat: number, lon: number, altM: number, out: { x: number; y: number; z: number }): void {
    out.x = (mercX(lon) - this.x0) / this.u0;
    out.y = -(mercY(lat) - this.y0) / this.u0;
    out.z = altM * this.k(lat);
  }

  localToMercator(): number[] {
    const u = this.u0;
    return [u, 0, 0, 0, 0, -u, 0, 0, 0, 0, u, 0, this.x0, this.y0, 0, 1];
  }

  unitsPerPixel(zoom: number): number {
    return 1 / (this.u0 * 512 * Math.pow(2, zoom));
  }
}

// Flight data client. With an apiBase it calls the airspace Worker (live ADS-B + TDX FIDS);
// without one, or when the Worker is unreachable, it uses the built-in demo flights so the
// page still works as a pure static site.

import type { FidsResponse, FlightsResponse } from '../shared/types';
import { fidsForAirport, mockFidsAll, mockFlights } from '../shared/mock';

export type Connection = 'worker' | 'demo' | 'worker-down';

export class AirApi {
  connection: Connection;
  private failures = 0;

  constructor(private base: string) {
    this.base = base.replace(/\/$/, '');
    this.connection = this.base ? 'worker' : 'demo';
  }

  private async get<T>(path: string): Promise<T> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 7000);
    try {
      const res = await fetch(this.base + path, { signal: ctl.signal, headers: { accept: 'application/json' } });
      if (!res.ok) throw new Error(`${path} → HTTP ${res.status}`);
      if (!(res.headers.get('content-type') ?? '').includes('json')) throw new Error(`${path} → not JSON`);
      const j = (await res.json()) as T;
      this.failures = 0;
      this.connection = 'worker';
      return j;
    } finally {
      clearTimeout(timer);
    }
  }

  private async withFallback<T>(path: string, demo: () => T): Promise<T> {
    if (!this.base) return demo();
    // After repeated failures keep using demo data, but retry the Worker every few polls.
    if (this.failures >= 3 && this.failures % 6 !== 0) {
      this.failures++;
      return demo();
    }
    try {
      return await this.get<T>(path);
    } catch (err) {
      this.failures++;
      this.connection = 'worker-down';
      console.warn('[airspace] using demo data:', err);
      return demo();
    }
  }

  flights(): Promise<FlightsResponse> {
    return this.withFallback('/api/flights', () => mockFlights(Date.now()));
  }

  fids(airport: string): Promise<FidsResponse> {
    return this.withFallback(`/api/fids?airport=${encodeURIComponent(airport)}`, () =>
      fidsForAirport(mockFidsAll(Date.now()), airport, Date.now(), 'mock'),
    );
  }
}

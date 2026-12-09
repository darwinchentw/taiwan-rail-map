// Airspace settings.

/** Worker poll interval (the Worker caches ADS-B for 8 s). */
export const POLL_FLIGHTS_MS = 8_000;

/** Origin of the local Three.js frame (centre of Taiwan). */
export const ORIGIN_LNG = 120.95;
export const ORIGIN_LAT = 23.75;

/** Minimum on-screen size of an aircraft, in CSS pixels. */
export const MIN_AIRCRAFT_PX = 26;

export const TRAIL_SECONDS = 120;

/** Vertical altitude line from each aircraft down to the ground (off, as in the plane map). */
export const SHOW_DROP_LINES = false;

/** Colour of airports and the aviation tab (purple: distinct from TRA blue, HSR orange, metro red). */
export const AIR_COLOR = { light: '#5b4fc4', dark: '#a89cff' };

/** Altitude bands for trail colouring; two palettes so trails read on light and dark maps. */
export const ALT_BANDS: { maxM: number; light: string; dark: string; label: string }[] = [
  { maxM: 300, light: '#1f9d55', dark: '#30D158', label: '< 1,000 ft' },
  { maxM: 1500, light: '#0f8fb3', dark: '#64D2FF', label: '1–5k ft' },
  { maxM: 4500, light: '#1c64d6', dark: '#0A84FF', label: '5–15k ft' },
  { maxM: 9000, light: '#8a3fc9', dark: '#BF5AF2', label: '15–30k ft' },
  { maxM: Infinity, light: '#d97706', dark: '#FF9F0A', label: '> 30k ft' },
];

export function altColor(m: number, dark: boolean): string {
  for (const b of ALT_BANDS) if (m < b.maxM) return dark ? b.dark : b.light;
  const last = ALT_BANDS[ALT_BANDS.length - 1];
  return dark ? last.dark : last.light;
}

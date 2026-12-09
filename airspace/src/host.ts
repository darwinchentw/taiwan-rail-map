// What the airspace module needs from the page that hosts it (docs/index.html).
// The page may run on Mapbox GL JS v3 or MapLibre GL JS v4, so only methods that both
// engines share are used.

export interface LngLatLike {
  lng: number;
  lat: number;
}

export interface CameraOpts {
  center?: [number, number];
  zoom?: number;
  pitch?: number;
  bearing?: number;
  duration?: number;
}

export interface MapLike {
  getZoom(): number;
  isMoving?(): boolean;
  getPitch(): number;
  getBearing(): number;
  getCenter(): LngLatLike;
  getMaxPitch?(): number;
  getMinZoom?(): number;
  getMaxZoom?(): number;
  getCanvas(): HTMLCanvasElement;
  triggerRepaint(): void;
  jumpTo(o: CameraOpts): unknown;
  easeTo(o: CameraOpts): unknown;
  flyTo(o: CameraOpts): unknown;
  addLayer(layer: unknown, beforeId?: string): unknown;
  getLayer(id: string): unknown;
  addSource(id: string, source: unknown): unknown;
  getSource(id: string): unknown;
  setFilter(id: string, filter: unknown): unknown;
  setLayoutProperty(id: string, name: string, value: unknown): unknown;
  setPaintProperty(id: string, name: string, value: unknown): unknown;
  queryRenderedFeatures(geometry: unknown, options?: { layers?: string[] }): { properties?: Record<string, unknown> | null }[];
  queryTerrainElevation?(lngLat: [number, number]): number | null | undefined;
  getTerrain?(): unknown;
  on(type: string, listener: (e: { originalEvent?: unknown; point?: { x: number; y: number } }) => void): unknown;
}

export interface Host {
  map: MapLike;
  /** The page's info card element (#card). */
  card: HTMLElement;
  /** Base URL of the airspace Worker; empty = built-in demo flights. */
  apiBase: string;
  /** true when the page runs on Mapbox GL JS (fonts / slots differ). */
  isMapbox: boolean;
  dark(): boolean;
  /** Whether planes and airports belong to the current system tab. */
  visible(): boolean;
  /** Called before the airspace module takes over the card (page clears its own selection / follow). */
  onOpen(): void;
  /** The page's own close action (hides the card, then calls deselect()). */
  close(): void;
  toast(msg: string): void;
  is3d(): boolean;
}

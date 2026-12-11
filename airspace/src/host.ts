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
  transform?: { elevation?: number };
  on(type: string, listener: (e: { originalEvent?: unknown; point?: { x: number; y: number } }) => void): unknown;
}

export interface Host {
  map: MapLike;

  card: HTMLElement;

  apiBase: string;

  isMapbox: boolean;
  dark(): boolean;

  visible(): boolean;

  onOpen(): void;

  close(): void;
  toast(msg: string): void;
  is3d(): boolean;
  /**
   * Ask the page to repaint within `ms`. The page merges the requests of all its layers into one repaint, so
   * trains, aircraft and rain moving at once cost one map redraw, not three. Without it, the layer repaints itself.
   */
  requestPaint?(ms: number): void;
}

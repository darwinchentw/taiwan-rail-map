// Airspace layer for the Taiwan train map: live aircraft over Taiwan's 17 civil airports,
// drawn in 3D on the page's own map (Mapbox GL JS v3 or MapLibre GL JS v4).
//
// Usage from docs/index.html:
//   const m = await import('./airspace/airspace.js');
//   const AIR = m.attachAirspace({ map, card, apiBase, isMapbox, online, dark, visible, onOpen, close, toast, is3d });

import type { AirportInfo } from '../shared/types';
import { TW_AIRPORTS, TW_AIRPORT_BY_IATA } from '../shared/reference';
import { AirApi } from './api';
import { ORIGIN_LAT, ORIGIN_LNG, POLL_FLIGHTS_MS } from './config';
import type { Host } from './host';
import { FlightSim, type SimAircraft } from './sim/flightSim';
import { ThreeLayer } from './three/ThreeLayer';
import { addAirportLayers, pickAirport, setAirportsVisible, setSelectedAirport, themeAirports } from './ui/airportLayers';
import { renderAirportCard, renderAircraftCard, setFollowSelect, tickAircraftCard, type AirportCardState } from './ui/cards';
import { AirFollow, type AirFollowMode } from './ui/followCam';
import { AirSearch, type SearchPick } from './ui/search';
import { injectStyles } from './ui/styles';

export interface AirspaceHost extends Host {
  /** true when online base-map tiles (and glyphs for labels) are available */
  online: boolean;
}

export interface Airspace {
  /** Handle a map click; returns true when an aircraft or airport was picked. */
  click(point: { x: number; y: number }): boolean;
  /** Clear the airspace selection (the page calls this when it closes or reuses the card). */
  deselect(): void;
  /** Aircraft currently shown. */
  count(): number;
  /** Re-apply colours after the page's theme changes. */
  theme(): void;
  /** Re-apply visibility after the page's system tab changes. */
  refresh(): void;
}

type Sel = { kind: 'aircraft'; id: string } | { kind: 'airport'; id: string } | null;

const SIZE_M: Record<string, number> = { widebody: 70, narrowbody: 40, turboprop: 27, commuter: 17, helicopter: 14, military: 15, other: 24 };

export function attachAirspace(host: AirspaceHost): Airspace {
  injectStyles();
  const { map } = host;
  const api = new AirApi(host.apiBase);
  const sim = new FlightSim();
  const follow = new AirFollow(map);
  let sel: Sel = null;
  let shown = host.visible();
  const airportCard: AirportCardState = { tab: 'departures', data: null };
  let fidsTimer = 0;

  // ---- terrain-aware ground height (cached on a ~500 m grid)
  const elev = new Map<string, number>();
  const ground = (lat: number, lon: number): number => {
    if (!map.getTerrain?.() || !map.queryTerrainElevation) return 0;
    const key = `${Math.round(lat * 200)},${Math.round(lon * 200)}`;
    const hit = elev.get(key);
    if (hit !== undefined) return hit;
    const v = map.queryTerrainElevation([lon, lat]);
    if (v === null || v === undefined) return 0;
    if (elev.size > 40_000) elev.clear();
    elev.set(key, Math.max(0, v));
    return Math.max(0, v);
  };

  const selectedHex = () => (sel?.kind === 'aircraft' ? sel.id : null);
  const layer = new ThreeLayer(
    sim,
    {
      aircraftVisible: (s) => s.data.hex === selectedHex() || shown,
      selectedAircraft: selectedHex,
      groundElevation: ground,
      dark: () => host.dark(),
    },
    ORIGIN_LNG,
    ORIGIN_LAT,
  );

  addAirportLayers(host, TW_AIRPORTS, host.online);
  map.addLayer(layer);
  setAirportsVisible(host, shown);

  // ---- footer note: data source
  const note = document.querySelector('.bar .note');
  const srcEl = document.createElement('span');
  srcEl.id = 'asrc';
  note?.appendChild(srcEl);
  const setSource = () => {
    const m = sim.meta;
    srcEl.textContent =
      api.connection === 'demo'
        ? '航班：示範資料（尚未設定航班 API）'
        : api.connection === 'worker-down'
          ? '航班：暫時無法連線，改顯示示範資料'
          : m?.fidsSource === 'tdx'
            ? '航班：ADS-B（adsb.lol, ODbL）＋ 交通部 TDX'
            : '航班：ADS-B（adsb.lol, ODbL）';
  };

  // ---- selection
  function deselect(): void {
    sel = null;
    follow.set('off');
    setSelectedAirport(host, null);
    clearInterval(fidsTimer);
  }

  function setMode(m: AirFollowMode): void {
    follow.set(m);
    setFollowSelect(host, m);
  }

  function openAircraft(hex: string, fly: boolean): boolean {
    const s = sim.aircraft.get(hex);
    if (!s) return false;
    host.onOpen();
    deselect();
    sel = { kind: 'aircraft', id: hex };
    renderAircraftCard(host, s, api.connection !== 'worker', follow.mode, setMode);
    if (fly) map.easeTo({ center: [s.dLon, s.dLat], zoom: Math.max(map.getZoom(), 9), duration: 900 });
    return true;
  }

  async function loadFids(ap: AirportInfo): Promise<void> {
    const res = await api.fids(ap.iata);
    if (sel?.kind !== 'airport' || sel.id !== ap.iata) return;
    airportCard.data = res;
    drawAirport(ap);
  }

  function drawAirport(ap: AirportInfo): void {
    renderAirportCard(host, ap, airportCard, () => drawAirport(ap), (flightNo) => {
      for (const s of sim.aircraft.values()) {
        if (s.data.flightNo === flightNo || s.data.callsign === flightNo) return openAircraft(s.data.hex, true);
      }
      return false;
    });
  }

  function openAirport(iata: string, fly: boolean): void {
    const ap = TW_AIRPORT_BY_IATA[iata];
    if (!ap) return;
    host.onOpen();
    deselect();
    sel = { kind: 'airport', id: iata };
    airportCard.data = null;
    setSelectedAirport(host, iata);
    drawAirport(ap);
    void loadFids(ap);
    fidsTimer = window.setInterval(() => void loadFids(ap), 60_000);
    if (fly) map.flyTo({ center: [ap.lon, ap.lat], zoom: Math.max(map.getZoom(), 11), duration: 1200 });
  }

  new AirSearch(
    sim,
    (p: SearchPick) => {
      if (p.kind === 'airport') openAirport(p.id, true);
      else openAircraft(p.id, true);
    },
    () => shown,
  );

  // ---- interaction
  map.on('dragstart', (e) => {
    if (follow.mode !== 'off' && e.originalEvent) setMode('off');
  });
  let lastHover = 0;
  let pointer = false;
  map.getCanvas().addEventListener('mousemove', (ev) => {
    const t = performance.now();
    if (t - lastHover < 60) return;
    lastHover = t;
    const r = map.getCanvas().getBoundingClientRect();
    const p = { x: ev.clientX - r.left, y: ev.clientY - r.top };
    const hit = shown && (!!layer.pick(p.x, p.y) || !!pickAirport(host, p));
    if (hit) map.getCanvas().style.cursor = 'pointer';
    else if (pointer) map.getCanvas().style.cursor = '';
    pointer = hit;
  });

  // ---- data polling
  async function poll(): Promise<void> {
    try {
      sim.ingest(await api.flights(), Date.now());
      setSource();
    } catch (err) {
      console.warn('[airspace] poll failed', err);
    } finally {
      setTimeout(() => void poll(), POLL_FLIGHTS_MS);
    }
  }
  void poll();

  // ---- frame loop: dead reckoning every frame; repaint rate depends on zoom (like the trains)
  let last = performance.now();
  let lastPaint = 0;
  let lastUi = 0;
  const frame = (now: number) => {
    const dt = Math.min(0.25, (now - last) / 1000);
    last = now;
    sim.update(Date.now(), dt);
    const vis = host.visible();
    if (vis !== shown) {
      shown = vis;
      setAirportsVisible(host, shown);
    }
    let target: SimAircraft | undefined;
    if (sel?.kind === 'aircraft') {
      target = sim.aircraft.get(sel.id);
      if (!target) {
        host.close();
        host.toast('這架航空器已離開資料範圍');
      }
    }
    if (target && follow.mode !== 'off') {
      follow.update(
        {
          lat: target.dLat,
          lon: target.dLon,
          height: target.dAlt - ground(target.dLat, target.dLon),
          heading: target.heading,
          sizeM: SIZE_M[target.data.category] ?? 30,
        },
        now,
        dt,
      );
    }
    if (target && now - lastUi > 250) {
      tickAircraftCard(host, target);
      lastUi = now;
    }
    // Repaint only as often as the fastest aircraft (~250 m/s) moves about one screen pixel: island-wide that is
    // about once a second, close up every frame. Every repaint redraws the whole map (terrain, buildings, rail),
    // so this is what keeps an idle map cool. While the map is moving it repaints anyway, so nothing is added.
    let iv = 0;
    if (follow.mode === 'off') {
      const z = map.getZoom();
      const mpp = (40075016.7 * Math.cos((map.getCenter().lat * Math.PI) / 180)) / (512 * 2 ** z);
      iv = Math.max(0, Math.min(1000, (mpp * 1000) / 250));
    }
    const moving = typeof map.isMoving === 'function' && map.isMoving();
    if ((shown || sel) && !moving && now - lastPaint >= iv) {
      map.triggerRepaint();
      lastPaint = now;
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  return {
    click(point) {
      if (!shown) return false;
      const hit = layer.pick(point.x, point.y);
      if (hit) return openAircraft(hit.id, false);
      const iata = pickAirport(host, point);
      if (iata) {
        openAirport(iata, false);
        return true;
      }
      return false;
    },
    deselect,
    count: () => sim.aircraft.size,
    theme() {
      themeAirports(host);
      if (sel?.kind === 'aircraft') {
        const s = sim.aircraft.get(sel.id);
        if (s) renderAircraftCard(host, s, api.connection !== 'worker', follow.mode, setMode);
      }
    },
    refresh() {
      shown = host.visible();
      setAirportsVisible(host, shown);
      map.triggerRepaint();
    },
  };
}

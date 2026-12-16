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

  online: boolean;
}

export interface Airspace {

  click(point: { x: number; y: number }): boolean;

  deselect(): void;

  count(): number;

  theme(): void;

  refresh(): void;

  /** Stop polling and drawing (the page's management modes). Planes, cards and follow camera are put away. */
  pause(): void;

  /** Start again. After more than 10 s away the old estimates are dropped and every aircraft starts afresh at its
   *  current fix, as on page load, instead of gliding or jumping across from where it was when paused. */
  resume(): void;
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

  // MapLibre measures heights from the terrain at the map centre; Mapbox from sea level.
  const centerElevation = (): number => (host.isMapbox || !map.getTerrain?.() ? 0 : (map.transform?.elevation ?? 0));
  // Not cached: the answer gets finer as terrain tiles load.
  const ground = (lat: number, lon: number): number | null => {
    if (!map.getTerrain?.() || !map.queryTerrainElevation) return 0;
    const v = map.queryTerrainElevation([lon, lat]);
    if (v === null || v === undefined || !Number.isFinite(v)) return null;
    return Math.max(0, v + centerElevation());
  };
  sim.ground = ground;

  const selectedHex = () => (sel?.kind === 'aircraft' ? sel.id : null);
  const layer = new ThreeLayer(
    sim,
    {
      aircraftVisible: (s) => s.data.hex === selectedHex() || shown,
      selectedAircraft: selectedHex,
      groundElevation: (lat, lon) => ground(lat, lon) ?? 0,
      centerElevation,
      dark: () => host.dark(),
    },
    ORIGIN_LNG,
    ORIGIN_LAT,
  );

  addAirportLayers(host, TW_AIRPORTS, host.online);
  map.addLayer(layer);
  setAirportsVisible(host, shown);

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
    fidsTimer = window.setInterval(() => {
      if (!document.hidden) void loadFids(ap);
    }, 60_000);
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

  // Polls only while the page is visible: a background tab can't show the planes, and each poll is a Worker request.
  // Coming back polls at once, so the planes are current the moment the page shows again.
  let pollTimer = 0;
  let polling = false;
  let paused = false;
  let pausedAt = 0;
  async function poll(): Promise<void> {
    if (polling) return;
    polling = true;
    window.clearTimeout(pollTimer);
    try {
      sim.ingest(await api.flights(), Date.now());
      setSource();
    } catch (err) {
      console.warn('[airspace] poll failed', err);
    } finally {
      polling = false;
      if (!document.hidden && !paused) pollTimer = window.setTimeout(() => void poll(), POLL_FLIGHTS_MS);
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !paused) void poll();
  });
  void poll();

  let last = performance.now();
  let lastPaint = 0;
  let lastUi = 0;
  const frame = (now: number) => {
    if (paused) return;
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
          height: target.dAlt - target.groundAlt,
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

    // Each repaint redraws the whole map: repaint about once per half pixel of aircraft movement (10-60 fps).
    let iv = 0;
    if (follow.mode === 'off') {
      const z = map.getZoom();
      const mpp = (40075016.7 * Math.cos((map.getCenter().lat * Math.PI) / 180)) / (512 * 2 ** z);
      iv = Math.max(16, Math.min(100, (mpp * 500) / 250));
    }
    const moving = typeof map.isMoving === 'function' && map.isMoving();
    if ((shown || sel) && !moving) {
      if (host.requestPaint) host.requestPaint(iv);
      else if (now - lastPaint >= iv) {
        map.triggerRepaint();
        lastPaint = now;
      }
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
    pause() {
      if (paused) return;
      paused = true;
      pausedAt = Date.now();
      window.clearTimeout(pollTimer);
      deselect();
      shown = false;
      setAirportsVisible(host, false);
      map.triggerRepaint();
    },
    resume() {
      if (!paused) return;
      paused = false;
      if (Date.now() - pausedAt > 10_000) sim.aircraft.clear();
      last = performance.now();
      shown = host.visible();
      setAirportsVisible(host, shown);
      void poll();
      requestAnimationFrame(frame);
    },
  };
}

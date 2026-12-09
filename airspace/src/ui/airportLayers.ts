// Airport pins + labels, styled like the rail map's station circles (white dot, coloured ring).

import type { AirportInfo } from '../../shared/types';
import { AIR_COLOR } from '../config';
import type { Host } from '../host';

const SRC = 'air-airports';
export const AIRPORT_LAYERS = ['air-apt-halo', 'air-apt', 'air-apt-sel', 'air-apt-lbl'];
const PICK_LAYERS = ['air-apt', 'air-apt-halo'];

export function addAirportLayers(host: Host, airports: AirportInfo[], online: boolean): void {
  const { map } = host;
  const dk = host.dark();
  const c = dk ? AIR_COLOR.dark : AIR_COLOR.light;
  map.addSource(SRC, {
    type: 'geojson',
    data: {
      type: 'FeatureCollection',
      features: airports.map((a) => ({
        type: 'Feature',
        properties: { iata: a.iata, label: `${a.cityZh} ${a.iata}`, tier: a.tier === 'major' ? 1 : a.tier === 'domestic' ? 2 : 3 },
        geometry: { type: 'Point', coordinates: [a.lon, a.lat] },
      })),
    },
  });
  const slot = host.isMapbox ? { slot: 'top' } : {};
  const r = (big: number, mid: number, small: number) => ['match', ['get', 'tier'], 1, big, 2, mid, small];
  map.addLayer({
    id: 'air-apt-halo',
    type: 'circle',
    source: SRC,
    ...slot,
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 6, r(9, 7.5, 6), 12, r(16, 13, 11)],
      'circle-color': c,
      'circle-opacity': 0.14,
      'circle-stroke-width': 0,
    },
  });
  map.addLayer({
    id: 'air-apt',
    type: 'circle',
    source: SRC,
    ...slot,
    paint: {
      'circle-radius': ['interpolate', ['linear'], ['zoom'], 6, r(4.5, 3.8, 3.2), 12, r(7, 6, 5)],
      'circle-color': dk ? '#18242a' : '#ffffff',
      'circle-stroke-color': c,
      'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 6, 2, 12, 3],
    },
  });
  map.addLayer({
    id: 'air-apt-sel',
    type: 'circle',
    source: SRC,
    ...slot,
    filter: ['==', ['get', 'iata'], '__none__'],
    paint: { 'circle-radius': 17, 'circle-color': 'rgba(0,0,0,0)', 'circle-stroke-color': c, 'circle-stroke-width': 2.5 },
  });
  if (online) {
    map.addLayer({
      id: 'air-apt-lbl',
      type: 'symbol',
      source: SRC,
      ...slot,
      layout: {
        'text-field': ['get', 'label'],
        'text-font': host.isMapbox ? ['DIN Pro Medium', 'Arial Unicode MS Regular'] : ['Noto Sans Regular'],
        'text-size': ['match', ['get', 'tier'], 1, 13, 12],
        'text-anchor': 'left',
        'text-offset': [0.9, 0],
        'text-padding': 3,
        'text-optional': true,
      },
      paint: { 'text-color': c, 'text-halo-color': dk ? '#0b161b' : '#ffffff', 'text-halo-width': 1.6 },
    });
  }
}

export function themeAirports(host: Host): void {
  const { map } = host;
  const dk = host.dark();
  const c = dk ? AIR_COLOR.dark : AIR_COLOR.light;
  if (!map.getLayer('air-apt')) return;
  map.setPaintProperty('air-apt-halo', 'circle-color', c);
  map.setPaintProperty('air-apt', 'circle-color', dk ? '#18242a' : '#ffffff');
  map.setPaintProperty('air-apt', 'circle-stroke-color', c);
  map.setPaintProperty('air-apt-sel', 'circle-stroke-color', c);
  if (map.getLayer('air-apt-lbl')) {
    map.setPaintProperty('air-apt-lbl', 'text-color', c);
    map.setPaintProperty('air-apt-lbl', 'text-halo-color', dk ? '#0b161b' : '#ffffff');
  }
}

export function setAirportsVisible(host: Host, on: boolean): void {
  for (const id of AIRPORT_LAYERS) if (host.map.getLayer(id)) host.map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
}

export function setSelectedAirport(host: Host, iata: string | null): void {
  if (host.map.getLayer('air-apt-sel')) host.map.setFilter('air-apt-sel', ['==', ['get', 'iata'], iata ?? '__none__']);
}

export function pickAirport(host: Host, p: { x: number; y: number }): string | null {
  const layers = PICK_LAYERS.filter((id) => host.map.getLayer(id));
  if (!layers.length) return null;
  const box = [
    [p.x - 8, p.y - 8],
    [p.x + 8, p.y + 8],
  ];
  const f = host.map.queryRenderedFeatures(box, { layers });
  const iata = f[0]?.properties?.iata;
  return typeof iata === 'string' ? iata : null;
}

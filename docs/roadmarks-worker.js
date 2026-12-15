// Builds the road markings off the main thread, so the map keeps drawing at full rate while they are rebuilt
// (a rebuild takes 200–400 ms of work around Taipei, which used to freeze the follow camera every few seconds).
// roadmarks.js sends Mapbox's road features for the view; the OSM ways and Taipei tiles are sent once and kept here.
import { buildMarks } from './roadmarks.js';

const city = new Map(), widths = new Map();
let osm = [], nCity = 0;

onmessage = ({ data: d }) => {
  if (d.osm) osm = d.osm;
  if (d.cityAdd) for (const [k, v] of d.cityAdd) city.set(k, v);
  const C = [];
  for (const k of d.cityKeys) { const v = city.get(k); if (v) C.push(v); }
  // Same rule as before: the cached road widths hold while the set of Taipei tiles is the same size
  if (C.length !== nCity) { nCity = C.length; widths.clear(); }
  const t = performance.now();
  try {
    const M = buildMarks({ roads: d.roads, points: d.points, osm, city: C, fit: d.fit, cache: widths, center: d.center, zoom: d.zoom, radius: d.radius });
    postMessage({ id: d.id, M, ms: performance.now() - t });
  } catch (e) {
    postMessage({ id: d.id, error: String(e && e.stack || e) });
  }
};

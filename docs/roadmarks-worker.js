// Builds the road markings off the main thread, so the map keeps drawing at full rate while they are rebuilt
// (a rebuild takes 200–400 ms of work around Taipei, which used to freeze the follow camera every few seconds).
// roadmarks.js sends Mapbox's road features for the view; the OSM ways and Taipei tiles are sent once and kept here.
//
// Each request is answered twice when the area is large: first the marks within `near` metres of the centre, joined
// with the previous result outside that circle, so what is close to the camera shows quickly; then the full area.
import { buildMarks } from './roadmarks.js';

const city = new Map(), widths = new Map();
let osm = [], nCity = 0, prev = null;

const KEYS = ['lines', 'fills', 'surface', 'walks', 'bays', 'decks', 'deckMarks', 'deckBits', 'objs', 'lens'];

// Does any point of the geometry lie within r metres of c?
function near(g, c, r) {
  const kx = 111320 * Math.cos(c[1] * Math.PI / 180), ky = 110540, r2 = r * r;
  const hit = p => { const dx = (p[0] - c[0]) * kx, dy = (p[1] - c[1]) * ky; return dx * dx + dy * dy < r2; };
  const walk = a => typeof a[0] === 'number' ? hit(a) : a.some(walk);
  return g && g.coordinates ? walk(g.coordinates) : false;
}

// The new marks near the centre, and the previous marks that lie wholly outside that circle
function join(N, P, c, r) {
  const out = { stats: N.stats };
  for (const k of KEYS) {
    const keep = P && P[k] ? P[k].features.filter(f => !near(f.geometry, c, r)) : [];
    out[k] = { type: 'FeatureCollection', features: N[k].features.concat(keep) };
  }
  return out;
}

// The result goes back as JSON text: the page wraps it in a blob URL for Mapbox, whose own worker parses it, so the
// main thread neither unpacks nor repacks the features. The model ids are sent alongside, since the page loads models.
function pack(M) {
  const J = {}; for (const k of KEYS) J[k] = JSON.stringify(M[k]);
  const models = [...new Set(M.objs.features.map(f => f.properties.m))];
  return { J, models, stats: M.stats };
}

onmessage = ({ data: d }) => {
  if (d.osm) osm = d.osm;
  if (d.cityAdd) for (const [k, v] of d.cityAdd) city.set(k, v);
  const C = [];
  for (const k of d.cityKeys) { const v = city.get(k); if (v) C.push(v); }
  // Same rule as before: the cached road widths hold while the set of Taipei tiles is the same size
  if (C.length !== nCity) { nCity = C.length; widths.clear(); }
  const args = { roads: d.roads, points: d.points, osm, city: C, fit: d.fit, cache: widths, center: d.center, zoom: d.zoom };
  try {
    if (d.near && prev && d.near < d.radius * .7) {
      const N = buildMarks({ ...args, radius: d.near });
      postMessage({ id: d.id, ...pack(join(N, prev, d.center, d.near)), partial: true });
    }
    const t = performance.now(), M = buildMarks({ ...args, radius: d.radius });
    prev = M;
    postMessage({ id: d.id, ...pack(M), ms: performance.now() - t });
  } catch (e) {
    postMessage({ id: d.id, error: String(e && e.stack || e) });
  }
};

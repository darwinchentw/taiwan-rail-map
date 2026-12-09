// Lane lines for the 3D view, from OpenStreetMap via the Overpass API (Greater Taipei for now)
// (Deck heights are still worked out and stored, but the page no longer draws raised roads.)
// Output: docs/data/roads/<tile>.json + index.json, in the same 0.05° tiles as the tracks; the web page loads them in 3D only.
// Raw Overpass data is kept in data/raw and refetched at most every 7 days (ROADS_FULL=1 forces a refetch).
//
// Heights: OSM has no road heights, so an elevated road (layer ≥ 1) is drawn at layer × 6 m above the ground.
// Where an elevated road meets a road on a lower level, it slopes down over up to 120 m (found through shared OSM nodes),
// so viaducts that are split into many OSM ways stay level, and only real ramps slope.
// Lane lines: from lanes / lanes:forward / lanes:backward; roads without a lane count get none.
//
// Each tile record: [class, flags, lanes forward, lanes backward, coords (delta-encoded 1e-5°), deck height above ground (0.1 m) or 0, ground elevation (m)]
// flags: 1 one-way, 2 link/ramp road, 4 tagged bridge

import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TerrainDEM } from './lib/terrain.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RAW = path.join(ROOT, 'data', 'raw'), OUT = process.env.ROADS_OUT || path.join(ROOT, 'docs', 'data', 'roads'), TERRAIN = path.join(ROOT, 'docs', 'terrain');
const META = path.join(RAW, 'roads-meta.json'), KEY = 'osm-road-v1', MAX_AGE = 7 * 86400e3;
const BBOX = (process.env.ROAD_BBOX || '24.90,121.35,25.22,121.70').split(',').map(Number); // south, west, north, east: Taipei + New Taipei core
const CLS = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary'];
const LEVEL = 6, RAMP = 120, TILE = 0.05, STEP = 20; // m per OSM layer, longest ramp (m), tile size (°), densify step on decks (m)
const QUERY = `[out:json][timeout:600][maxsize:536870912];way["highway"~"^(${CLS.join('|')})(_link)?$"](${BBOX.join(',')});out body geom;`;
const URLS = (process.env.OVERPASS_URL ? [process.env.OVERPASS_URL] : []).concat([
  'https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter']);

const readJSON = f => fs.readFile(f, 'utf8').then(JSON.parse).catch(() => null);
const writeJSON = async (f, v) => { await fs.mkdir(path.dirname(f), { recursive: true }); await fs.writeFile(f, JSON.stringify(v)); };
const R5 = v => Math.round(v * 1e5) / 1e5;
const hav = (a, b) => { const R = 6371008.8, r = Math.PI / 180, dLa = (b[1] - a[1]) * r, dLo = (b[0] - a[0]) * r, s = Math.sin(dLa / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLo / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(s)); };

// 1. OpenStreetMap ways (cached)
async function fetchWays() {
  if (process.env.ROADS_INPUT) return (await readJSON(process.env.ROADS_INPUT)).elements; // local test file in Overpass JSON format
  const meta = await readJSON(META) || {}, rawFile = path.join(RAW, KEY + '.json');
  if (!process.env.ROADS_FULL && meta[KEY] && Date.now() - meta[KEY] < MAX_AGE) { const c = await readJSON(rawFile); if (c) return c; }
  console.log('Fetching OpenStreetMap roads (Greater Taipei)…');
  for (let attempt = 0; attempt < URLS.length * 2; attempt++) {
    const url = URLS[attempt % URLS.length];
    try {
      const ac = new AbortController(), to = setTimeout(() => ac.abort(), 11 * 60e3);
      const r = await fetch(url, { method: 'POST', signal: ac.signal, headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'taiwan-rail-map build script' }, body: 'data=' + encodeURIComponent(QUERY) });
      clearTimeout(to);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json(), els = (j.elements || []).filter(e => e.type === 'way' && e.geometry?.length > 1);
      if (els.length < 500) throw new Error(`only ${els.length} ways${j.remark ? ': ' + j.remark.slice(0, 100) : ''}`);
      const slim = els.map(e => ({ nodes: e.nodes, geometry: e.geometry.map(g => ({ lat: R5(g.lat), lon: R5(g.lon) })), tags: e.tags || {} }));
      await writeJSON(rawFile, slim); meta[KEY] = Date.now(); await writeJSON(META, meta);
      console.log(`  ✓ ${slim.length} road ways (source ${new URL(url).host})`);
      return slim;
    } catch (e) { console.warn(`  ✗ ${new URL(url).host}: ${e.name === 'AbortError' ? 'timed out' : e.message}`); await new Promise(r => setTimeout(r, 5000)); }
  }
  const old = await readJSON(rawFile);
  if (old) { console.warn('  All Overpass servers failed; keeping the previous road data'); return old; }
  throw new Error('No road data (all Overpass servers failed and nothing cached)');
}

// 2. Tags → road records
const num = v => { const n = parseInt(v, 10); return Number.isFinite(n) && n > 0 ? n : null; };
function parse(e) {
  const t = e.tags, m = /^(\w+?)(_link)?$/.exec(t.highway || ''); if (!m || !CLS.includes(m[1])) return null;
  if ((t.tunnel && t.tunnel !== 'no') || t.covered === 'yes' || (parseInt(t.layer, 10) || 0) < 0) return null; // tunnels and underpasses: not drawn
  let co = e.geometry.map(g => [g.lon, g.lat]), nodes = e.nodes ? e.nodes.slice() : null;
  let one = /^(yes|1|true)$/.test(t.oneway || '') ? 1 : t.oneway === '-1' ? -1 : 0;
  if (!one && t.oneway !== 'no' && (m[1] === 'motorway' || /^(roundabout|circular)$/.test(t.junction || ''))) one = 1;
  if (one === -1) { co.reverse(); if (nodes) nodes.reverse(); }
  const L = num(t.lanes); let lf = num(t['lanes:forward']), lb = num(t['lanes:backward']);
  if (one) { lf = L ?? lf; lb = 0; }
  else if (lf == null || lb == null) { if (L) { lf = lf ?? Math.ceil(L / 2); lb = lb ?? Math.max(0, L - lf); } else lf = lb = null; }
  const layer = Math.max(0, parseInt(t.layer, 10) || 0), bridge = !!t.bridge && t.bridge !== 'no';
  return { cls: CLS.indexOf(m[1]), link: !!m[2], one: !!one, lf, lb, co, nodes, H: layer * LEVEL, bridge };
}

// 3. Deck heights: level where elevated ways continue, sloping down where they meet a lower road
function heights(R) {
  const at = new Map(); // node id → [[road, H]]
  R.forEach(r => { if (r.nodes) for (const n of [r.nodes[0], r.nodes[r.nodes.length - 1]]) { if (!at.has(n)) at.set(n, []); at.get(n).push(r); } });
  // Also count ways that touch an end node with one of their middle nodes (a ramp joining a road mid-way)
  const ends = new Set(at.keys());
  R.forEach(r => { if (r.nodes) for (let i = 1; i < r.nodes.length - 1; i++) if (ends.has(r.nodes[i])) at.get(r.nodes[i]).push(r); });
  for (const r of R) {
    if (!r.H) { r.h = null; continue; }
    // densify so ramps have enough points
    const co = [r.co[0]], nd = [r.nodes ? r.nodes[0] : null];
    for (let i = 1; i < r.co.length; i++) {
      const a = r.co[i - 1], b = r.co[i], k = Math.max(1, Math.ceil(hav(a, b) / STEP));
      for (let j = 1; j <= k; j++) { co.push(j === k ? b : [R5(a[0] + (b[0] - a[0]) * j / k), R5(a[1] + (b[1] - a[1]) * j / k)]); nd.push(j === k && r.nodes ? r.nodes[i] : null); }
    }
    r.co = co;
    const cum = [0]; for (let i = 1; i < co.length; i++) cum.push(cum[i - 1] + hav(co[i - 1], co[i]));
    const len = cum[cum.length - 1], ramp = Math.min(RAMP, len * 0.45);
    const target = n => { const o = (at.get(n) || []).filter(x => x !== r); if (!o.length) return 0; return Math.min(r.H, Math.max(...o.map(x => x.H))); };
    const t0 = nd[0] != null ? target(nd[0]) : 0, t1 = nd[nd.length - 1] != null ? target(nd[nd.length - 1]) : 0;
    const ease = x => x >= 1 ? 1 : x * x * (3 - 2 * x);
    r.h = cum.map(d => { let h = r.H; if (t0 < r.H && ramp > 0) h = Math.min(h, t0 + (r.H - t0) * ease(d / ramp)); if (t1 < r.H && ramp > 0) h = Math.min(h, t1 + (r.H - t1) * ease((len - d) / ramp)); return h; });
  }
}

// 4. Tiles
async function main() {
  const els = await fetchWays();
  const R = els.map(parse).filter(Boolean);
  heights(R);
  const keep = R.filter(r => r.lf != null && (r.lf + (r.lb || 0) >= 2 || (r.lf >= 1 && r.lb >= 1)));  // roads with lane lines to draw
  let dem = null;
  if (TerrainDEM.available(TERRAIN)) {
    try { dem = new TerrainDEM(TERRAIN); const pts = []; for (const r of keep) for (const p of r.co) pts.push(p); await dem.fetchAll(dem.keysFor(pts)); }
    catch (e) { console.warn('  ⚠ Terrain heights unavailable (' + e.message + '); roads use 0 m ground'); dem = null; }
  }
  const tiles = new Map(), key = p => Math.floor(p[0] / TILE) + '_' + Math.floor(p[1] / TILE);
  let decks = 0, laned = 0, km = 0;
  for (const r of keep) {
    const n = r.co.length, hd = r.h ? r.h.map(h => Math.round(h * 10)) : null, gd = r.co.map(p => Math.round((dem && dem.elev(p[0], p[1])) ?? 0));
    if (r.H) decks++; if (r.lf != null) laned++; for (let i = 1; i < n; i++) km += hav(r.co[i - 1], r.co[i]) / 1000;
    // split at tile borders, sharing the border vertex so pieces join
    let cur = null, ck = null;
    for (let i = 0; i < n; i++) {
      const k = key(r.co[i]);
      if (k !== ck) { if (cur) { cur.co.push(r.co[i]); cur.h.push(hd ? hd[i] : 0); cur.g.push(gd[i]); } ck = k; cur = { co: [r.co[i]], h: [hd ? hd[i] : 0], g: [gd[i]] }; if (!tiles.has(k)) tiles.set(k, []); tiles.get(k).push(cur); }
      else { cur.co.push(r.co[i]); cur.h.push(hd ? hd[i] : 0); cur.g.push(gd[i]); }
      cur.r = r;
    }
  }
  await fs.rm(OUT, { recursive: true, force: true });
  let bytes = 0;
  for (const [k, list] of tiles) {
    const w = list.filter(p => p.co.length > 1).map(p => {
      const e = []; let x = 0, y = 0; for (const [lng, lat] of p.co) { const X = Math.round(lng * 1e5), Y = Math.round(lat * 1e5); e.push(X - x, Y - y); x = X; y = Y; }
      const r = p.r, flags = (r.one ? 1 : 0) | (r.link ? 2 : 0) | (r.bridge ? 4 : 0);
      return [r.cls, flags, r.lf ?? -1, r.lb ?? -1, e, p.h.some(v => v) ? p.h : 0, p.g];
    });
    if (!w.length) { tiles.delete(k); continue; }
    const s = JSON.stringify({ w }); bytes += s.length; await fs.mkdir(OUT, { recursive: true }); await fs.writeFile(path.join(OUT, k + '.json'), s);
  }
  await writeJSON(path.join(OUT, 'index.json'), { tile: TILE, keys: [...tiles.keys()].sort(), bbox: BBOX });
  console.log(`Roads: ${keep.length} of ${R.length} ways kept (${decks} elevated, ${laned} with lane counts, ${km.toFixed(0)} km), ${tiles.size} tiles, ${(bytes / 1e6).toFixed(1)} MB${dem ? '' : ', ground 0 m (no terrain)'}`);
}
main().catch(e => { console.error('Road data failed:', e.message); process.exit(1); });

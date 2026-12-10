import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { TerrainDEM } from './lib/terrain.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RAW = path.join(ROOT, 'data', 'raw'), OUT = process.env.ROADS_OUT || path.join(ROOT, 'docs', 'data', 'roads'), TERRAIN = path.join(ROOT, 'docs', 'terrain');
const META = path.join(RAW, 'roads-meta.json'), KEY = 'osm-road-v2', MAX_AGE = 7 * 86400e3;
const BBOX = (process.env.ROAD_BBOX || '24.90,121.35,25.22,121.70').split(',').map(Number);
const CLS = ['motorway', 'trunk', 'primary', 'secondary', 'tertiary'];
const MINOR = ['residential', 'unclassified', 'living_street'];
const LEVEL = 6, RAMP = 120, TILE = 0.05, STEP = 20;
const LANE = 3.3;

const QUERY = `[out:json][timeout:600][maxsize:536870912];way["highway"~"^(${CLS.join('|')})(_link)?$"](${BBOX.join(',')})->.r;.r out body geom;` +
  `node(w.r)->.n;node.n["highway"~"^(traffic_signals|crossing|stop)$"];out body;way(bn.n)["highway"~"^(${MINOR.join('|')})$"];out body;`;
const URLS = (process.env.OVERPASS_URL ? [process.env.OVERPASS_URL] : []).concat([
  'https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter', 'https://maps.mail.ru/osm/tools/overpass/api/interpreter']);

const readJSON = f => fs.readFile(f, 'utf8').then(JSON.parse).catch(() => null);
const writeJSON = async (f, v) => { await fs.mkdir(path.dirname(f), { recursive: true }); await fs.writeFile(f, JSON.stringify(v)); };
const R5 = v => Math.round(v * 1e5) / 1e5;
const hav = (a, b) => { const R = 6371008.8, r = Math.PI / 180, dLa = (b[1] - a[1]) * r, dLo = (b[0] - a[0]) * r, s = Math.sin(dLa / 2) ** 2 + Math.cos(a[1] * r) * Math.cos(b[1] * r) * Math.sin(dLo / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(s)); };

const split = els => {
  const ways = [], minor = [], nodes = new Map();
  for (const e of els) {
    if (e.type === 'node') nodes.set(e.id, e.tags || {});
    else if (e.type === 'way' && e.geometry?.length > 1) ways.push(e);
    else if (e.type === 'way' && e.nodes?.length > 1) minor.push(e);
  }
  return { ways, minor, nodes };
};
async function fetchWays() {
  if (process.env.ROADS_INPUT) return split((await readJSON(process.env.ROADS_INPUT)).elements);
  const meta = await readJSON(META) || {}, rawFile = path.join(RAW, KEY + '.json');
  if (!process.env.ROADS_FULL && meta[KEY] && Date.now() - meta[KEY] < MAX_AGE) { const c = await readJSON(rawFile); if (c) return split(c); }
  console.log('Fetching OpenStreetMap roads (Greater Taipei)…');
  for (let attempt = 0; attempt < URLS.length * 2; attempt++) {
    const url = URLS[attempt % URLS.length];
    try {
      const ac = new AbortController(), to = setTimeout(() => ac.abort(), 11 * 60e3);
      const r = await fetch(url, { method: 'POST', signal: ac.signal, headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'taiwan-rail-map build script' }, body: 'data=' + encodeURIComponent(QUERY) });
      clearTimeout(to);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const j = await r.json(), els = j.elements || [], main = els.filter(e => e.type === 'way' && e.geometry?.length > 1);
      if (main.length < 500) throw new Error(`only ${main.length} ways${j.remark ? ': ' + j.remark.slice(0, 100) : ''}`);
      const slim = els.map(e => e.type === 'node' ? { type: 'node', id: e.id, tags: e.tags || {} }
        : e.geometry ? { type: 'way', nodes: e.nodes, geometry: e.geometry.map(g => ({ lat: R5(g.lat), lon: R5(g.lon) })), tags: e.tags || {} }
        : { type: 'way', nodes: e.nodes, tags: { highway: e.tags?.highway, lanes: e.tags?.lanes, oneway: e.tags?.oneway } });
      await writeJSON(rawFile, slim); meta[KEY] = Date.now(); await writeJSON(META, meta);
      const s = split(slim);
      console.log(`  ✓ ${s.ways.length} road ways, ${s.minor.length} side streets, ${s.nodes.size} signal/crossing nodes (source ${new URL(url).host})`);
      return s;
    } catch (e) { console.warn(`  ✗ ${new URL(url).host}: ${e.name === 'AbortError' ? 'timed out' : e.message}`); await new Promise(r => setTimeout(r, 5000)); }
  }
  const old = await readJSON(rawFile);
  if (old) { console.warn('  All Overpass servers failed; keeping the previous road data'); return split(old); }
  throw new Error('No road data (all Overpass servers failed and nothing cached)');
}

const num = v => { const n = parseInt(v, 10); return Number.isFinite(n) && n > 0 ? n : null; };
function parse(e) {
  const t = e.tags, m = /^(\w+?)(_link)?$/.exec(t.highway || ''); if (!m || !CLS.includes(m[1])) return null;
  if ((t.tunnel && t.tunnel !== 'no') || t.covered === 'yes' || (parseInt(t.layer, 10) || 0) < 0) return null;
  let co = e.geometry.map(g => [g.lon, g.lat]), nodes = e.nodes ? e.nodes.slice() : null;
  let one = /^(yes|1|true)$/.test(t.oneway || '') ? 1 : t.oneway === '-1' ? -1 : 0;
  if (!one && t.oneway !== 'no' && (m[1] === 'motorway' || /^(roundabout|circular)$/.test(t.junction || ''))) one = 1;
  if (one === -1) { co.reverse(); if (nodes) nodes.reverse(); }

  const turn = v => (typeof v === 'string' && v.includes('|') || /^[a-z_;]+$/.test(v || '')) ? v : null;
  let tf = turn(one ? t['turn:lanes'] ?? t['turn:lanes:forward'] : t['turn:lanes:forward']), tb = one ? null : turn(t['turn:lanes:backward']);
  const cnt = v => v ? v.split('|').length : null;
  const L = num(t.lanes); let lf = num(t['lanes:forward']), lb = num(t['lanes:backward']);
  if (one) { lf = L ?? lf ?? cnt(tf); lb = 0; }
  else if (lf == null || lb == null) { if (L) { lf = lf ?? cnt(tf) ?? Math.ceil(L / 2); lb = lb ?? Math.max(0, L - lf); } else if (tf && tb) { lf = cnt(tf); lb = cnt(tb); } else lf = lb = null; }
  if (tf && cnt(tf) !== lf) tf = null; if (tb && cnt(tb) !== lb) tb = null;
  // A two-way road with an odd total doesn't say which side has the extra lane: treat it as unknown instead of guessing
  if (!one && L > 1 && L % 2 && !num(t['lanes:forward']) && !num(t['lanes:backward']) && !tf && !tb) lf = lb = null;
  const layer = Math.max(0, parseInt(t.layer, 10) || 0), bridge = !!t.bridge && t.bridge !== 'no';
  return { cls: CLS.indexOf(m[1]), link: !!m[2], one: !!one, rev: one === -1, lf, lb, tf, tb, nopass: t.overtaking === 'no', co, nodes, H: layer * LEVEL, bridge };
}

function heights(R) {
  const at = new Map();
  R.forEach(r => { if (r.nodes) for (const n of [r.nodes[0], r.nodes[r.nodes.length - 1]]) { if (!at.has(n)) at.set(n, []); at.get(n).push(r); } });

  const ends = new Set(at.keys());
  R.forEach(r => { if (r.nodes) for (let i = 1; i < r.nodes.length - 1; i++) if (ends.has(r.nodes[i])) at.get(r.nodes[i]).push(r); });
  for (const r of R) {
    if (!r.H) { r.h = null; continue; }

    const co = [r.co[0]], nd = [r.nodes ? r.nodes[0] : null];
    for (let i = 1; i < r.co.length; i++) {
      const a = r.co[i - 1], b = r.co[i], k = Math.max(1, Math.ceil(hav(a, b) / STEP));
      for (let j = 1; j <= k; j++) { co.push(j === k ? b : [R5(a[0] + (b[0] - a[0]) * j / k), R5(a[1] + (b[1] - a[1]) * j / k)]); nd.push(j === k && r.nodes ? r.nodes[i] : null); }
    }
    r.co = co; r.nd = nd;
    const cum = [0]; for (let i = 1; i < co.length; i++) cum.push(cum[i - 1] + hav(co[i - 1], co[i]));
    const len = cum[cum.length - 1], ramp = Math.min(RAMP, len * 0.45);
    const target = n => { const o = (at.get(n) || []).filter(x => x !== r); if (!o.length) return 0; return Math.min(r.H, Math.max(...o.map(x => x.H))); };
    const t0 = nd[0] != null ? target(nd[0]) : 0, t1 = nd[nd.length - 1] != null ? target(nd[nd.length - 1]) : 0;
    const ease = x => x >= 1 ? 1 : x * x * (3 - 2 * x);
    r.h = cum.map(d => { let h = r.H; if (t0 < r.H && ramp > 0) h = Math.min(h, t0 + (r.H - t0) * ease(d / ramp)); if (t1 < r.H && ramp > 0) h = Math.min(h, t1 + (r.H - t1) * ease((len - d) / ramp)); return h; });
  }
}

const halfW = r => r.lf == null ? LANE : r.one ? r.lf * LANE / 2 : Math.max(r.lf, r.lb || 0) * LANE;
const dirOf = (v, rev) => v === 'forward' ? (rev ? 2 : 1) : v === 'backward' ? (rev ? 1 : 2) : 0;
function marks(R, minor, nodes) {

  const at = new Map(), add = (n, e) => { if (!at.has(n)) at.set(n, []); at.get(n).push(e); };
  for (const r of R) if (r.nodes) r.nodes.forEach((n, i) => add(n, { r, i }));
  for (const w of minor) { const L = num(w.tags?.lanes), side = { lf: L ?? 2, lb: 0, one: true }; for (const n of w.nodes) add(n, { r: side, i: -1 }); }
  const ang = (r, i) => { const a = r.co[Math.max(0, i - 1)], b = r.co[Math.min(r.co.length - 1, i + 1)]; return Math.atan2(b[1] - a[1], (b[0] - a[0]) * Math.cos(a[1] * Math.PI / 180)); };
  const parallel = (a, b) => { let d = Math.abs(a - b) % Math.PI; d = Math.min(d, Math.PI - d); return d < Math.PI / 6; };
  let nj = 0, ns = 0, nc = 0;
  for (const r of R) {
    if (!r.nodes) continue;
    r.mk = new Map();
    const put = (n, code, val) => { if (!r.mk.has(n)) r.mk.set(n, []); r.mk.get(n).push([code, val]); };
    r.nodes.forEach((n, i) => {

      const a = ang(r, i), cross = (at.get(n) || []).filter(e => e.r !== r && (e.i < 0 || !parallel(a, ang(e.r, e.i))));
      if (cross.length) { put(n, 1, Math.round((Math.max(...cross.map(e => halfW(e.r))) + 1) * 10)); nj++; }
      const t = nodes.get(n); if (!t) return;
      if (t.highway === 'traffic_signals') { put(n, 2, dirOf(t['traffic_signals:direction'] || t.direction, r.rev)); ns++; }
      if (t.highway === 'stop') { put(n, 4, dirOf(t.direction, r.rev)); ns++; }
      const cr = t.crossing, mkg = t['crossing:markings'];
      const marked = (t.highway === 'crossing' || t.crossing) && !/^(no|unmarked|informal)$/.test(cr || '') && mkg !== 'no' &&
        (/^(zebra|marked|traffic_signals|uncontrolled)$/.test(cr || '') || (mkg && mkg !== 'no') || t.crossing_ref === 'zebra');
      if (marked) { put(n, 3, cr === 'traffic_signals' || t['crossing:signals'] === 'yes' ? 2 : 1); nc++; }
    });
  }
  console.log(`  Marks: ${nj} intersection points, ${ns} signals/stop signs, ${nc} marked crossings`);
}

// Lane counts for the rest of Taiwan: only ways that carry lane tags, position and counts only
const TW = [[21.85, 119.95, 23.0, 121.65], [23.0, 119.95, 24.0, 121.75], [24.0, 120.3, 25.35, 122.05], [23.15, 119.3, 23.85, 119.75], [24.38, 118.2, 24.52, 118.5], [25.93, 119.9, 26.26, 120.02]];
async function fetchTaiwan() {
  const meta = await readJSON(META) || {}, K = 'osm-lanes-tw-v1', rawFile = path.join(RAW, K + '.json');
  if (process.env.LANES_INPUT) return readJSON(process.env.LANES_INPUT);
  if (process.env.ROADS_INPUT) return null;
  if (!process.env.ROADS_FULL && meta[K] && Date.now() - meta[K] < MAX_AGE) { const c = await readJSON(rawFile); if (c) return c; }
  console.log('Fetching OpenStreetMap lane counts (all Taiwan)…');
  const out = new Map();
  try {
    for (const [i, b] of TW.entries()) {
      const f = `["highway"~"^(${CLS.join('|')})(_link)?$"]`, q = `[out:json][timeout:300][maxsize:536870912];(` + ['lanes', 'lanes:forward', 'turn:lanes'].map(k => `way${f}["${k}"](${b.join(',')});`).join('') + ');out tags geom;';
      let ok = false;
      for (let n = 0; n < URLS.length * 2 && !ok; n++) {
        const url = URLS[n % URLS.length], ac = new AbortController(), to = setTimeout(() => ac.abort(), 6 * 60e3);
        try {
          const r = await fetch(url, { method: 'POST', signal: ac.signal, headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'taiwan-rail-map build script' }, body: 'data=' + encodeURIComponent(q) });
          if (!r.ok) throw new Error('HTTP ' + r.status);
          const j = await r.json(); if (j.remark) throw new Error(j.remark.slice(0, 100));
          if (i < 3 && j.elements.length < 200) throw new Error(`only ${j.elements.length} ways`);
          for (const e of j.elements) if (e.geometry) out.set(e.id, { type: 'way', geometry: e.geometry.map(g => ({ lat: R5(g.lat), lon: R5(g.lon) })), tags: Object.fromEntries(Object.entries(e.tags).filter(([k]) => /^(highway|oneway|junction|lanes|lanes:forward|lanes:backward|turn:lanes.*|overtaking|tunnel|covered|layer|bridge)$/.test(k))) });
          ok = true;
        } catch (e) { console.warn(`  ✗ part ${i + 1}, ${new URL(url).host}: ${e.name === 'AbortError' ? 'timed out' : e.message}`); await new Promise(r => setTimeout(r, 5000)); }
        finally { clearTimeout(to); }
      }
      if (!ok) throw new Error(`part ${i + 1} failed on every server`);
    }
  } catch (e) { const c = await readJSON(rawFile); console.warn('  ⚠ All-Taiwan lane counts: ' + e.message + (c ? '; using the cached copy' : '')); return c; }
  const els = [...out.values()]; await writeJSON(rawFile, els); meta[K] = Date.now(); await writeJSON(META, meta);
  console.log(`  ✓ ${els.length} ways with lane counts`);
  return els;
}

async function main() {
  const { ways, minor, nodes } = await fetchWays();
  const R = ways.map(parse).filter(Boolean);
  marks(R, minor, nodes);
  heights(R);
  const keep = R.filter(r => r.lf != null && (r.lf + (r.lb || 0) >= 2 || (r.lf >= 1 && r.lb >= 1)));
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

    const ids = r.nd || r.nodes, mk = i => (ids && r.mk && r.mk.get(ids[i])) || null;
    const push = (p, i) => { p.co.push(r.co[i]); p.h.push(hd ? hd[i] : 0); p.g.push(gd[i]); const m = mk(i); if (m) for (const [c, v] of m) p.m.push(p.co.length - 1, c, v); };
    let cur = null, ck = null;
    for (let i = 0; i < n; i++) {
      const k = key(r.co[i]);
      if (k !== ck) { if (cur) push(cur, i); ck = k; cur = { co: [], h: [], g: [], m: [], r }; push(cur, i); if (!tiles.has(k)) tiles.set(k, []); tiles.get(k).push(cur); }
      else push(cur, i);
    }
  }
  // Rest of Taiwan (flag 32). If it can't be fetched, carry over what the last build had.
  const extra = new Map(), tw = await fetchTaiwan(), inBox = ([x, y]) => y >= BBOX[0] && y <= BBOX[2] && x >= BBOX[1] && x <= BBOX[3];
  let nTw = 0;
  if (tw) for (const el of tw) {
    const r = parse(el); if (!r || r.lf == null || r.lf + (r.lb || 0) < 2 || r.co.some(inBox)) continue;
    nTw++; let cur = null, ck = null;
    for (let i = 0; i < r.co.length; i++) { const k = key(r.co[i]); if (k !== ck) { if (cur) cur.push(r.co[i]); cur = [r.co[i]]; ck = k; if (!extra.has(k)) extra.set(k, []); extra.get(k).push({ r, co: cur }); } else cur.push(r.co[i]); }
  } else for (const f of await fs.readdir(OUT).catch(() => [])) { const j = f !== 'index.json' && await readJSON(path.join(OUT, f)), old = j && j.w.filter(w => w[1] & 32); if (old && old.length) extra.set(f.slice(0, -5), old); }
  await fs.rm(OUT, { recursive: true, force: true });
  for (const k of extra.keys()) if (!tiles.has(k)) tiles.set(k, []);
  let bytes = 0;
  for (const [k, list] of tiles) {
    const w = list.filter(p => p.co.length > 1).map(p => {
      const e = []; let x = 0, y = 0; for (const [lng, lat] of p.co) { const X = Math.round(lng * 1e5), Y = Math.round(lat * 1e5); e.push(X - x, Y - y); x = X; y = Y; }
      const r = p.r, flags = (r.one ? 1 : 0) | (r.link ? 2 : 0) | (r.bridge ? 4 : 0) | (r.nopass ? 8 : 0);
      return [r.cls, flags, r.lf ?? -1, r.lb ?? -1, e, p.h.some(v => v) ? p.h : 0, p.g, r.tf || 0, r.tb || 0, p.m.length ? p.m : 0];
    });
    for (const p of extra.get(k) || []) {
      if (Array.isArray(p)) { w.push(p); continue; } if (p.co.length < 2) continue;
      const e = []; let x = 0, y = 0; for (const [lng, lat] of p.co) { const X = Math.round(lng * 1e5), Y = Math.round(lat * 1e5); e.push(X - x, Y - y); x = X; y = Y; }
      const r = p.r; w.push([r.cls, (r.one ? 1 : 0) | (r.link ? 2 : 0) | (r.bridge ? 4 : 0) | (r.nopass ? 8 : 0) | 32, r.lf, r.lb ?? 0, e, 0, 0, r.tf || 0, r.tb || 0, 0]);
    }
    if (!w.length) { tiles.delete(k); continue; }
    const s = JSON.stringify({ w }); bytes += s.length; await fs.mkdir(OUT, { recursive: true }); await fs.writeFile(path.join(OUT, k + '.json'), s);
  }
  await writeJSON(path.join(OUT, 'index.json'), { tile: TILE, keys: [...tiles.keys()].sort(), bbox: BBOX });
  if (nTw) console.log(`Rest of Taiwan: ${nTw} ways with lane counts`);
  console.log(`Roads: ${keep.length} of ${R.length} ways kept (${decks} elevated, ${laned} with lane counts, ${km.toFixed(0)} km), ${tiles.size} tiles, ${(bytes / 1e6).toFixed(1)} MB${dem ? '' : ', ground 0 m (no terrain)'}`);
}
main().catch(e => { console.error('Road data failed:', e.message); process.exit(1); });

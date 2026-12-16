// Management modes. 停車管理: the parking checks in data/audit/parking*.json (scripts/build-audit.py). 道路設施管理: F1, the
// attributes of whatever is clicked (data/taipei-attr, scripts/build-taipei-attr.py), and F4, crosswalks by age
// (data/audit/facility.json). The page loads this module the first time a management mode opens. Marks ("已確認" etc.)
// stay in this browser only.

const fmtM = d => d < 10 ? d.toFixed(1) + ' m' : Math.round(d) + ' m';
const years = f => (Math.floor(f.raw / 365.25 * 10) / 10).toFixed(1);   // floored, so 19.99 years shows 19.9 like its class
const CHECKS = {
  P1: { name: '消防栓 5 公尺內', short: '消防栓', law: '安全規則 111-1-2', rule: '道路交通安全規則第 111 條第 1 項第 2 款：消防栓、消防車出入口 5 公尺內不得臨時停車（第 112 條：不得臨時停車處所也不得停車）。',
        dist: f => f.dist === 0 ? '消防栓在格位內' : `距消防栓 ${fmtM(f.dist)}` },
  P2: { name: '公車站 10 公尺內', short: '公車站', law: '安全規則 111-1-2', rule: '道路交通安全規則第 111 條第 1 項第 2 款：公共汽車招呼站 10 公尺內不得臨時停車。交通部函釋以站牌為中心，前後各算 10 公尺。',
        dist: f => f.dist === 0 ? '站位點在格位內' : `距站位 ${fmtM(f.dist)}` },
  P4: { name: '壓到斑馬線或人行道', short: '標線', law: '安全規則 111-1-1', rule: '道路交通安全規則第 111 條第 1 項第 1 款：人行道、行人穿越道不得臨時停車。',
        dist: f => `重疊 ${f.area.toFixed(1)} m²` },
  P5: { name: '身障車位比例', short: '身障比例', law: '身權法 56、管理辦法 2', tiers: ['≥50 格', '<50 格'], cats: ['汽車', '機車'],
        rule: '身心障礙者權益保障法第 56 條：公共停車場應保留 2% 停車位為身障專用，未滿 50 個至少 1 個；身心障礙者專用停車位設置管理辦法第 2 條：路邊停車場屬公共停車場，比率汽車、機車分別計算。這裡以路段碼為一個停車場計算，是本系統的假設。',
        dist: f => `身障 ${f.ref.dis}／應 ${f.ref.need} 格 · 共 ${f.ref.n}` },
  P6: { name: '身障車位尺寸', short: '身障尺寸', law: '設置規則 190、管理辦法 4', cats: ['汽車', '機車'], tiers: ['高', '中', '資料可疑'], tierc: ['#ff3b30', '#ff9500', '#8e8e93'],
        rule: '道路交通標誌標線號誌設置規則第 190 條：身障停車位除平行停車外，寬度應在 3.3 公尺以上；身心障礙者專用停車位設置管理辦法第 4 條：身障機車位寬 2.3 公尺以上、長 2 公尺以上。平行與否以格位長邊和所在道路區塊方向判斷。',
        dist: f => f.cat ? `寬 ${f.ref.w} × 長 ${f.ref.l} m · 應 ${f.ref.need}` : `寬 ${f.ref.w} m · 應 ≥${f.ref.need}` },
  P7: { name: '停車格在紅黃線上', short: '紅黃線', law: '設置規則 168、169', tiers: ['紅線', '黃線', '格位過大'], tierc: ['#ff3b30', '#ff9500', '#8e8e93'],
        rule: '道路交通標誌標線號誌設置規則第 169 條：紅線（禁止臨時停車）全日禁止；第 168 條：黃線（禁止停車）每日 7 時至 20 時禁止。格位內有超過 1 公尺的紅黃線即列出。',
        dist: f => `${f.tier === 1 ? '黃線' : '紅線'}穿過 ${fmtM(f.dist)}` },
  F2: { name: '車道寬度', short: '車道寬', cats: ['快速', '主次要', '其他'], law: '設計規範 2.2.1', tiers: ['差 ≥0.3 m', '略低', '資料不符'], tierc: ['#ff3b30', '#ff9500', '#8e8e93'],
        rule: '市區道路及附屬工程設計規範 2.2.1：快速道路每車道 3.25 公尺以上，主要及次要道路不得小於 3.0 公尺，服務道路不得小於 2.8 公尺。道路等級取自 OpenStreetMap，路寬為整個路面平分，標出的是連全寬都不夠的路段。',
        dist: f => `每車道 ${f.ref.per} m · 應 ≥${f.ref.th}` },
  F3: { name: '標線型人行道寬度', short: '人行道寬', cats: ['路寬≤12', '路寬>12'], law: '設計規範 6.1', tiers: ['<0.9 m', '略窄', '形狀可疑'], tierc: ['#ff3b30', '#ff9500', '#8e8e93'],
        rule: '市區道路及附屬工程設計規範 6.1：人行道淨寬一般不得小於 1.5 公尺；道路寬度 12 公尺以下者不得小於 1.2 公尺，受現況限制經主管機關同意者不得小於 0.9 公尺。寬度由標線外框面積推算。',
        dist: f => `寬 ${f.ref.w} m · 應 ≥${f.ref.th}` },
  F5: { name: '消防栓旁無紅線', short: '消防栓', cats: ['型態1', '型態2', '其他'], law: '安全規則 111、消防水源計畫', tiers: ['路緣 ≤1 m', '1–3 m'],
        rule: '道路交通安全規則第 111 條：消防栓 5 公尺內不得臨時停車；臺北市消防水源充實維護管理計畫：無法劃設紅色禁停標線時，由北水處召開消防栓遷移會勘。列出路緣旁、5 公尺內沒有紅線的使用中消防栓。',
        dist: f => `5 m 內無紅線 · 距路緣 ${f.ref.edge} m` },
  F4: { name: '斑馬線設置年份', short: '年份', tiers: ['≥20 年', '10–19 年', '5–9 年', '<5 年', '無日期'], tierc: ['#ff3b30', '#ff9500', '#ffcc00', '#34c759', '#8e8e93'], cats: ['枕木 40', '枕木 80', '斑馬'], law: '無法定重劃週期', rule: '道路交通標誌標線號誌設置規則沒有規定標線的重劃週期；依設置日期（rddate）分級，只供養護排程參考。',
        dist: f => f.tier === 4 ? '無設置日期' : `${years(f)} 年` },
};
const MODES = {
  parking: { title: '停車管理', files: { main: 'parking', extra: 'parking-moto' }, extraCat: 1, checks: ['P1', 'P2', 'P4', 'P5', 'P6', 'P7'], first: 'P1', furniture: true,
    tiers: ['高', '中'], tierc: ['#ff3b30', '#ff9500'], cats: ['汽車', '機車', '裝卸', '身障'], catsOn: [true, false, true, true], csv: '停車檢核',
    note: '依圖資計算的疑似項目，不代表違規：圖資有誤差，主管機關也可能另行規定，需現場確認。標記只存在這個瀏覽器。' },
  facility: { title: '道路設施管理', files: { main: 'facility', also: ['facility-checks'] }, checks: ['F1', 'F2', 'F3', 'F4', 'F5'], first: 'F1', furniture: true,
    tiers: ['高', '中'], tierc: ['#ff3b30', '#ff9500'], cats: [], catsOn: [], csv: '斑馬線年份', note: '依設置日期分級，只供養護排程參考。標記只存在這個瀏覽器。' },
};
const F1 = { short: '清冊', name: '設施清冊：點選地圖上的設施查看原始屬性' };
const ICON = { info: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v6"/><path d="M12 7.5v.01"/></svg>',
  dl: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true" style="width:16px;height:16px"><path d="M12 4v11"/><path d="M7 10l5 5 5-5"/><path d="M5 20h14"/></svg>',
  zoom: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21"/><path d="M10.5 7.5v6M7.5 10.5h6"/></svg>',
  tap: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 11V5.5a1.5 1.5 0 0 1 3 0V11"/><path d="M12 10.5a1.5 1.5 0 0 1 3 0V12"/><path d="M15 11.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-.5a6 6 0 0 1-4.9-2.5L4 15a1.5 1.5 0 0 1 2.4-1.8L9 15"/></svg>' };
const MARKS = { ok: '已確認', fp: '誤判', site: '待現勘' };
const INSPECT_Z = 17;
// How far from a click each kind of thing is still picked (metres); polygons are picked from inside or within 0.8 m
const NEAR = { sg: 20, lp: 3, ts: 4, ry: 1.5 };
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = { get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} } };
const street = ll => `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${ll[1].toFixed(6)},${ll[0].toFixed(6)}`;

export function attachAudit({ map, panel, isMapbox, toast, onCheck }) {
  const EMPTY = { type: 'FeatureCollection', features: [] };
  const ST = {}; for (const [m, c] of Object.entries(MODES)) ST[m] = { check: c.first, f: {}, status: 'all', sel: null, shown: 300 };
  // Grades and kinds are each check's own (falling back to the mode's), and so are their on/off states
  const tiersOf = k => (CHECKS[k] && CHECKS[k].tiers) || C.tiers, tiercOf = k => (CHECKS[k] && CHECKS[k].tierc) || C.tierc;
  const catsOf = k => (CHECKS[k] && CHECKS[k].cats) || C.cats, usesModeCats = k => !(CHECKS[k] && CHECKS[k].cats);
  const F = k => S.f[k] ||= { tiers: tiersOf(k).map(() => true), cats: usesModeCats(k) ? [...C.catsOn] : catsOf(k).map(() => true) };
  const DATA = {}; const LOADING = {};
  let mode = null, S = null, C = null, LIST = [];
  let marks = store.get('audit-marks') || {};
  const INS = { idx: null, tiles: new Map(), kinds: null, on: null, hit: null };

  // Layers sit on top of everything, road marks included
  const slot = isMapbox ? { slot: 'top' } : {};
  map.addSource('au-bays', { type: 'geojson', data: EMPTY });
  map.addSource('au-sel', { type: 'geojson', data: EMPTY });
  map.addLayer({ id: 'au-fill', type: 'fill', source: 'au-bays', minzoom: 15, ...slot, paint: { 'fill-color': ['get', 'c'], 'fill-opacity': .45 } });
  map.addLayer({ id: 'au-edge', type: 'line', source: 'au-bays', minzoom: 15, ...slot, paint: { 'line-color': ['get', 'c'], 'line-width': 1.5 } });
  map.addLayer({ id: 'au-pt', type: 'circle', source: 'au-bays', maxzoom: 16.5, ...slot, filter: ['in', ['geometry-type'], ['literal', ['Point', 'Polygon', 'MultiPolygon']]],
    paint: { 'circle-color': ['get', 'c'], 'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, 2, 16, 5], 'circle-stroke-color': '#fff', 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 11, .5, 16, 1.5],
      'circle-opacity': ['interpolate', ['linear'], ['zoom'], 15, 1, 16.5, 0], 'circle-stroke-opacity': ['interpolate', ['linear'], ['zoom'], 15, 1, 16.5, 0] } });
  map.addLayer({ id: 'au-sel-bay', type: 'line', source: 'au-sel', filter: ['==', ['get', 'k'], 'bay'], ...slot, paint: { 'line-color': '#0a84ff', 'line-width': 4 } });
  map.addLayer({ id: 'au-sel-link', type: 'line', source: 'au-sel', filter: ['==', ['get', 'k'], 'link'], ...slot, paint: { 'line-color': '#0a84ff', 'line-width': 2.5, 'line-dasharray': [1.5, 1] } });
  map.addLayer({ id: 'au-sel-ref', type: 'circle', source: 'au-sel', filter: ['==', ['get', 'k'], 'ref'], ...slot,
    paint: { 'circle-color': ['get', 'c'], 'circle-radius': 7, 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
  if (map.getStyle().glyphs) map.addLayer({ id: 'au-sel-lbl', type: 'symbol', source: 'au-sel', filter: ['==', ['get', 'k'], 'link'], ...slot,
    layout: { 'symbol-placement': 'line-center', 'text-field': ['get', 'd'], 'text-size': 13, 'text-offset': [0, -.9], 'text-allow-overlap': true },
    paint: { 'text-color': '#0a84ff', 'text-halo-color': '#fff', 'text-halo-width': 2 } });
  // P5: a section's own bays at street level, from bay tiles: every bay outlined in the finding's colour, the disabled
  // ones filled, the selected section's bays in blue
  map.addSource('au-p5', { type: 'geojson', data: EMPTY });
  map.addLayer({ id: 'au-p5-fill', type: 'fill', source: 'au-p5', minzoom: 16, filter: ['==', ['get', 'dis'], 1], ...slot, paint: { 'fill-color': ['get', 'c'], 'fill-opacity': .85 } });
  map.addLayer({ id: 'au-p5-line', type: 'line', source: 'au-p5', minzoom: 16, ...slot, paint: { 'line-color': ['get', 'c'], 'line-width': ['interpolate', ['linear'], ['zoom'], 16, .8, 19, 1.6] } });
  map.addLayer({ id: 'au-p5-sel', type: 'line', source: 'au-p5', minzoom: 16, filter: ['==', ['get', 'g'], ''], ...slot, paint: { 'line-color': '#0a84ff', 'line-width': ['interpolate', ['linear'], ['zoom'], 16, 1.5, 19, 3] } });
  // Management modes: every hydrant and bus stop as a 3D model at street level (zoom 16 and up, as the road marks'
  // lamps and signals), at true size and with no marker dots. Mapbox only: the MapLibre fallback has no model layers.
  map.addSource('au-furn', { type: 'geojson', data: EMPTY });
  if (isMapbox && map.addModel) try {
    const url = n => new URL(`models/taipei/${n}.glb`, location.href).href;
    map.addModel('au-hydrant', url('hydrant')); map.addModel('au-bus-stop', url('bus-stop'));
    map.addLayer({ id: 'au-furn-3d', type: 'model', source: 'au-furn', minzoom: 16, slot: 'middle', layout: { 'model-id': ['match', ['get', 'm'], 'hydrant', 'au-hydrant', 'au-bus-stop'] },
      paint: { 'model-rotation': ['array', 'number', 3, ['get', 'rot']], 'model-scale': ['array', 'number', 3, ['get', 'sc']], 'model-cast-shadows': true, 'model-receive-shadows': true } });
  } catch (e) { console.warn('3D hydrants and bus stops unavailable', e); }
  const FURN = ['au-furn-3d'];
  let furnP = null;
  const furniture = on => {
    for (const id of FURN) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    if (on && !furnP) furnP = fetch('data/audit/furniture.json').then(r => r.json()).then(j => map.getSource('au-furn').setData({ type: 'FeatureCollection', features: [
      ...j.hy.map(([x, y, no]) => ({ type: 'Feature', properties: { m: 'hydrant', no, rot: [0, 0, 0], sc: [1, 1, 1] }, geometry: { type: 'Point', coordinates: [x / 1e6, y / 1e6] } })),
      // a stop's bearing is the buses' direction of travel: the panel faces the buses coming in
      ...j.st.map(([x, y, name, b]) => ({ type: 'Feature', properties: { m: 'stop', name, rot: [0, 0, b < 0 ? 0 : (b + 180) % 360], sc: [1, 1, 1] }, geometry: { type: 'Point', coordinates: [x / 1e6, y / 1e6] } }))] }))
      .catch(e => { furnP = null; console.warn('furniture', e); });
  };
  furniture(false);
  const IDS = ['au-fill', 'au-edge', 'au-pt', 'au-sel-bay', 'au-sel-link', 'au-sel-ref', 'au-sel-lbl', 'au-p5-fill', 'au-p5-line', 'au-p5-sel'];
  const showLayers = on => { for (const id of IDS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'); };
  showLayers(false);
  for (const id of ['au-fill', 'au-pt', 'au-p5-line', 'au-p5-fill']) {
    map.on('mouseenter', id, () => { if (mode && S.check !== 'F1') map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', id, () => { map.getCanvas().style.cursor = ''; });
  }
  map.on('zoomend', () => { if (mode === 'facility' && S.check === 'F1') render(); });
  map.on('moveend', () => { if (mode && S.check === 'P5') paintBays(); });

  // One finding: [id, check, tier, kind, lon, lat, outline deltas, distance cm (F4: age days), ref index, overlap dm2]
  const unpack = (f, refs) => {
    const dec = D => { const R = []; let x = f[4], y = f[5]; for (let i = 0; i + 1 < D.length; i += 2) { x += D[i]; y += D[i + 1]; R.push([x / 1e6, y / 1e6]); } return R; };
    const multi = f[6].length && Array.isArray(f[6][0]), rings = multi ? f[6].map(dec) : null, ring = multi ? rings[0] : dec(f[6]);
    const r = refs[f[8]];
    return { id: f[0], check: f[1], tier: f[2], cat: f[3], ll: [f[4] / 1e6, f[5] / 1e6], ring, rings, raw: f[7], dist: f[7] / 100, area: f[9] / 100,
      ref: { ...r, ll: [r.ll[0] / 1e6, r.ll[1] / 1e6] } };
  };
  const load = (m, part) => {
    if (part === 'main' && MODES[m].files.also) return Promise.all([load(m, 'main0'), ...MODES[m].files.also.map(n => load(m, n))]).then(r => (mode === m ? DATA[m + ':main'] = r[0] : r[0]));
    const key = m + ':' + part; if (DATA[key]) return Promise.resolve(DATA[key]);
    const file = part === 'main0' ? MODES[m].files.main : MODES[m].files[part] || part;
    const p = LOADING[key] ||= fetch(`data/audit/${file}.json`).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(j => { const d = { ...j, items: j.items.map(f => unpack(f, j.refs)) }; if (LOADING[key] === p) DATA[key] = d; return d; });
    return p;
  };
  const main = () => DATA[mode + ':main'];
  const extraOn = k => C.files.extra && usesModeCats(k) && F(k).cats[C.extraCat];
  const base = () => [...(main() ? main().items : []), ...(C.files.also || []).flatMap(n => DATA[mode + ':' + n] ? DATA[mode + ':' + n].items : [])];
  const pool = (k = S.check) => [...base(), ...(extraOn(k) && DATA[mode + ':extra'] ? DATA[mode + ':extra'].items : [])];
  const passes = f => { const q = F(f.check); return q.tiers[f.tier] && q.cats[f.cat]; };
  function filtered() {
    if (S.check === 'F1') return [];
    return pool().filter(f => f.check === S.check && passes(f) &&
      (S.status === 'all' || (S.status === 'open' ? !marks[f.id] : marks[f.id] === S.status)));
  }
  function counts() {
    const n = {}; for (const k of C.checks) for (const f of pool(k)) if (f.check === k && passes(f)) n[k] = (n[k] || 0) + 1;
    return n;
  }
  // An item's outline: one ring, or several (a road section's band in pieces)
  const shapeOf = f => f.rings ? { type: 'MultiPolygon', coordinates: f.rings.map(R => [[...R, R[0]]]) }
    : f.ring.length > 2 ? { type: 'Polygon', coordinates: [[...f.ring, f.ring[0]]] } : { type: 'Point', coordinates: f.ll };
  function paintMap() {
    map.getSource('au-bays').setData({ type: 'FeatureCollection', features: LIST.map((f, i) => ({ type: 'Feature', id: i,
      properties: { i, c: marks[f.id] === 'fp' ? '#8e8e93' : tiercOf(f.check)[f.tier] },
      geometry: shapeOf(f) })) });
    paintBays();
  }

  const P5 = { idxP: null, keys: null, tile: .01, tiles: new Map(), seq: 0 };
  function bayTile(k) {
    if (P5.tiles.has(k)) return P5.tiles.get(k);
    const p = fetch(`data/audit/p5/${k}.json`).then(r => r.ok ? r.json() : { g: [], b: [] }).then(t => {
      const [a, b] = k.split('_').map(Number), x0 = Math.round(a * P5.tile * 1e6), y0 = Math.round(b * P5.tile * 1e6);
      return t.b.map(([gi, dis, ...co]) => { const R = []; let x = x0, y = y0;
        for (let i = 0; i + 1 < co.length; i += 2) { x += co[i]; y += co[i + 1]; R.push([x / 1e6, y / 1e6]); }
        R.push(R[0]); return { g: t.g[gi], dis, R }; }); }).catch(() => []);
    P5.tiles.set(k, p); if (P5.tiles.size > 48) P5.tiles.delete(P5.tiles.keys().next().value);
    return p;
  }
  // The bays of the listed sections in view (street level only), plus all of the selected one's
  async function paintBays() {
    const src = map.getSource('au-p5'), seq = ++P5.seq; if (!src) return;   // only the latest call paints
    if (!mode || S.check !== 'P5') { src.setData(EMPTY); return; }
    P5.idxP ||= fetch('data/audit/p5/index.json').then(r => r.json()).then(j => { P5.tile = j.tile; P5.keys = new Set(j.keys); }).catch(() => { P5.keys = new Set(); });
    await P5.idxP; if (seq !== P5.seq) return;
    const sel = S.sel != null && LIST[S.sel], T = P5.tile, keys = new Set();
    const add = (w, s_, e, n) => { for (let a = Math.floor(w / T); a <= Math.floor(e / T); a++) for (let b = Math.floor(s_ / T); b <= Math.floor(n / T); b++) if (P5.keys.has(a + '_' + b)) keys.add(a + '_' + b); };
    if (map.getZoom() >= 15.5) { const B = map.getBounds(); add(B.getWest(), B.getSouth(), B.getEast(), B.getNorth()); }
    if (sel && sel.ref.bb) { const q = sel.ref.bb.map(v => v / 1e6); add(...q); }
    if (keys.size > 30) { src.setData(EMPTY); return; }        // never more than a street view's worth
    const at = new Map(LIST.map((f, i) => [f.id, i])), check = S.check, tiles = await Promise.all([...keys].map(bayTile));
    if (seq !== P5.seq || !mode || S.check !== check) return;
    const feats = [];
    for (const L of tiles) for (const b of L) { const i = at.get(b.g); if (i == null) continue; const f = LIST[i];
      feats.push({ type: 'Feature', properties: { i, g: b.g, dis: b.dis, c: marks[f.id] === 'fp' ? '#8e8e93' : tiercOf('P5')[f.tier] }, geometry: { type: 'Polygon', coordinates: [b.R] } }); }
    src.setData({ type: 'FeatureCollection', features: feats });
    map.setFilter('au-p5-sel', ['==', ['get', 'g'], sel ? sel.id : '']);
  }

  // The nearest point of the bay's outline to the hydrant / stop, for the measured line
  function nearest(f) {
    const [rx, ry] = f.ref.ll, k = Math.cos(ry * Math.PI / 180); let best = null, bd = Infinity;
    const R = f.ring.length > 2 ? f.ring : [f.ll];
    for (let i = 0; i < R.length; i++) {
      const a = R[i], b = R[(i + 1) % R.length], ax = (a[0] - rx) * k, ay = a[1] - ry, bx = (b[0] - rx) * k, by = b[1] - ry, dx = bx - ax, dy = by - ay;
      const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / ((dx * dx + dy * dy) || 1))), px = ax + dx * t, py = ay + dy * t, d = px * px + py * py;
      if (d < bd) { bd = d; best = [rx + px / k, ry + py]; }
    }
    return best;
  }
  const pad = () => innerWidth >= 700 ? { left: panel.offsetWidth + 24, top: 80, right: 70, bottom: 20 } : { left: 10, top: 80, right: 70, bottom: panel.offsetHeight + 24 };
  function select(i, fly = true) {
    S.sel = i; const f = LIST[i];
    if (!f) { map.getSource('au-sel').setData(EMPTY); render(); if (S.check === 'P5') paintBays(); return; }
    const feats = [];
    if (!['xw', 'seg', 'lane', 'walk', 'bay'].includes(f.ref.k)) feats.push({ type: 'Feature', properties: { k: 'ref', c: f.ref.k === 'hydrant' ? '#ff3b30' : f.ref.k === 'stop' ? '#34c759' : '#af52de' }, geometry: { type: 'Point', coordinates: f.ref.ll } });
    if (f.rings || f.ring.length > 2) feats.push({ type: 'Feature', properties: { k: 'bay' }, geometry: shapeOf(f) });
    if ((f.check === 'P1' || f.check === 'P2') && f.dist > 0) feats.push({ type: 'Feature', properties: { k: 'link', d: fmtM(f.dist) }, geometry: { type: 'LineString', coordinates: [f.ref.ll, nearest(f)] } });
    map.getSource('au-sel').setData({ type: 'FeatureCollection', features: feats });
    render(); if (f.check === 'P5') paintBays();
    if (fly && f.ref.bb) { const q = f.ref.bb.map(v => v / 1e6), cam = map.cameraForBounds([[q[0], q[1]], [q[2], q[3]]], { padding: pad(), maxZoom: 18.5 });
      map.easeTo({ center: cam ? cam.center : f.ll, zoom: Math.max(16.3, cam ? cam.zoom : 17), bearing: map.getBearing(), pitch: map.getPitch(), padding: pad(), duration: 800 }); }
    else if (fly) map.easeTo({ center: f.ll, zoom: Math.max(map.getZoom(), 19.2), padding: pad(), duration: 800 });
    const ul = panel.querySelector('.alist'), row = panel.querySelector(`li[data-i="${i}"]`), det = panel.querySelector('.adet');
    if (innerWidth < 700 && det) panel.scrollTop = det.offsetTop - 6;
    else if (ul && row) { const y = row.offsetTop - ul.offsetTop; if (y < ul.scrollTop || y + row.offsetHeight > ul.scrollTop + ul.clientHeight) ul.scrollTop = y - ul.clientHeight / 2; }
  }
  function mark(id, v) {
    if (v) marks[id] = v; else delete marks[id];
    store.set('audit-marks', marks); refreshList(true);
  }
  function csv() {
    const m = main(), F = S.check === 'F4';
    const rows = [F ? ['編號', '檢核', '分級', '種類', '經度', '緯度', '設置日期', '年數', '對象', '標記', '街景']
                    : ['編號', '檢核', '等級', '種類', '經度', '緯度', '說明', '對象', '對象編號或地址', '標記', '街景']];
    for (const f of LIST) rows.push(F
      ? [f.id, CHECKS[f.check].name, tiersOf('F4')[f.tier], catsOf('F4')[f.cat], f.ll[0].toFixed(6), f.ll[1].toFixed(6), f.ref.date || '', f.tier === 4 ? '' : years(f), f.ref.label, MARKS[marks[f.id]] || '', street(f.ll)]
      : [f.id, CHECKS[f.check].name, tiersOf(f.check)[f.tier], catsOf(f.check)[f.cat] || '', f.ll[0].toFixed(6), f.ll[1].toFixed(6), CHECKS[f.check].dist(f), f.ref.label, f.ref.no || f.ref.addr || '', MARKS[marks[f.id]] || '', street(f.ll)]);
    const text = '﻿' + rows.map(r => r.map(v => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v).join(',')).join('\r\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
    a.download = `${C.csv}_${S.check}_${m.built.slice(0, 10)}.csv`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }

  function refreshList(keepSel = true) {
    const prev = keepSel && S.sel != null ? LIST[S.sel] && LIST[S.sel].id : null;
    LIST = filtered(); S.sel = prev ? (i => i < 0 ? null : i)(LIST.findIndex(f => f.id === prev)) : null;
    paintMap(); if (S.sel == null && S.check !== 'F1') map.getSource('au-sel').setData(EMPTY); render();
  }

  // ---- F1: attributes of what is clicked --------------------------------------------------------------------------
  const loadIndex = () => INS.idxP ||= fetch('data/taipei-attr/index.json').then(r => r.json()).then(j => { INS.idx = j; INS.keys = new Set(j.keys); INS.kinds = j.kinds; INS.on ||= j.kinds.map(() => true); return j; });
  function loadTile(k) {
    if (INS.tiles.has(k)) return INS.tiles.get(k);
    const p = fetch(`data/taipei-attr/${k}.json`).then(r => r.ok ? r.json() : { s: [], f: [] }).then(t => {
      const [a, b] = k.split('_').map(Number), x0 = Math.round(a * INS.idx.tile * 1e6), y0 = Math.round(b * INS.idx.tile * 1e6);
      t.items = t.f.map(([kind, shp, co, vals]) => { const P = []; let x = x0, y = y0;
        for (let i = 0; i + 1 < co.length; i += 2) { x += co[i]; y += co[i + 1]; P.push([x / 1e6, y / 1e6]); }
        return { kind, shp, ref: P[0], geo: shp === 0 ? P : P.slice(1), vals }; });
      return t; });
    INS.tiles.set(k, p); if (INS.tiles.size > 40) INS.tiles.delete(INS.tiles.keys().next().value);
    return p;
  }
  async function inspect(ll) {
    await loadIndex(); const T = INS.idx.tile, fx = Math.floor(ll[0] / T), fy = Math.floor(ll[1] / T), keys = [];
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) { const k = `${fx + i}_${fy + j}`; if (INS.keys.has(k)) keys.push(k); }
    const tiles = await Promise.all(keys.map(loadTile));
    const kx = 111320 * Math.cos(ll[1] * Math.PI / 180), ky = 110574, to = p => [(p[0] - ll[0]) * kx, (p[1] - ll[1]) * ky];
    let best = null;
    for (const t of tiles) for (const it of t.items) {
      if (!INS.on[it.kind]) continue;
      const id = INS.kinds[it.kind].id, r0 = to(it.ref); if (Math.abs(r0[0]) > 400 || Math.abs(r0[1]) > 400) continue;
      let d, lim, area = 0;
      if (it.shp === 0) { d = Math.hypot(...r0); lim = NEAR[id] || 3; }
      else {
        const P = it.geo.map(to); let m = Infinity, inside = false;
        for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
          const a = it.shp === 2 ? P[j] : P[i - 1 < 0 ? 0 : i - 1], b = P[i]; if (it.shp === 1 && i === 0) continue;
          const dx = b[0] - a[0], dy = b[1] - a[1], u = Math.max(0, Math.min(1, -(a[0] * dx + a[1] * dy) / ((dx * dx + dy * dy) || 1)));
          m = Math.min(m, Math.hypot(a[0] + dx * u, a[1] + dy * u));
          if (it.shp === 2 && (a[1] > 0) !== (b[1] > 0) && 0 < (b[0] - a[0]) * (0 - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside;
        }
        if (it.shp === 2) { for (let i = 0, j = P.length - 1; i < P.length; j = i++) area += (P[j][0] + P[i][0]) * (P[j][1] - P[i][1]); area = Math.abs(area / 2); }
        d = inside ? 0 : m; lim = it.shp === 2 ? .8 : NEAR[id] || 1.5;
      }
      if (d > lim) continue;
      const score = d / lim;                       // inside a polygon scores 0; among those the smallest wins
      if (!best || score < best.score - 1e-9 || (Math.abs(score - best.score) < 1e-9 && area < best.area)) best = { score, area, it, t };
    }
    INS.hit = best && { kind: INS.kinds[best.it.kind], it: best.it, vals: best.it.vals.map(v => v < 0 ? '' : best.t.s[v]) };
    const feats = [];
    if (best) { const it = best.it;
      if (it.shp === 0) feats.push({ type: 'Feature', properties: { k: 'ref', c: '#0a84ff' }, geometry: { type: 'Point', coordinates: it.geo[0] } });
      else feats.push({ type: 'Feature', properties: { k: 'bay' }, geometry: it.shp === 2 ? { type: 'Polygon', coordinates: [[...it.geo, it.geo[0]]] } : { type: 'LineString', coordinates: it.geo } }); }
    map.getSource('au-sel').setData({ type: 'FeatureCollection', features: feats });
    render();
  }
  function renderInspector() {
    const z = map.getZoom() >= INSPECT_Z, h = INS.hit;
    const kinds = INS.kinds ? `<div class="chips">${INS.kinds.map((k, i) => `<button class="chip" data-kind="${i}" aria-pressed="${INS.on[i]}">${esc(k.name)}</button>`).join('')}</div>` : '';
    const card = h ? `<section class="adet">
        <div class="arow"><b>${esc(h.kind.name)}</b><span class="mute"></span><button class="ax" data-close aria-label="關閉">×</button></div>
        <dl>${h.kind.fields.map((l, i) => h.vals[i] ? `<dt>${esc(l)}</dt><dd>${/^https?:/.test(h.vals[i]) ? `<a href="${esc(h.vals[i])}" target="_blank" rel="noopener">PDF ↗</a>` : esc(h.vals[i])}</dd>` : '').join('')}
          <dt>位置</dt><dd>${h.it.ref[1].toFixed(6)}, ${h.it.ref[0].toFixed(6)} · <a href="${street(h.it.ref)}" target="_blank" rel="noopener">街景 ↗</a></dd></dl>
      </section>` : `<div class="ahint">${z ? ICON.tap + '<span>點選地圖上的設施</span>' : ICON.zoom + '<span>放大到街道層級</span>'}</div>`;
    return `${kinds}${card}`;
  }

  function render() {
    if (!mode) return;
    const m = main(), isF1 = S.check === 'F1';
    const n = counts();
    const seg = `<div class="seg" role="group" aria-label="檢核項目">${C.checks.map(k => { const c = k === 'F1' ? F1 : CHECKS[k];
      return `<button data-check="${k}" aria-pressed="${k === S.check}" title="${esc(c.name)}">${esc(c.short)}<small>${k === 'F1' ? (INS.kinds ? INS.kinds.length + ' 類' : '…') : n[k] ?? (m ? 0 : '…')}</small></button>`; }).join('')}</div>`;
    const head = `<div class="ah"><h2>${C.title}</h2><span class="n">${isF1 ? '' : m ? LIST.length + ' 筆' : '…'}</span><button class="ib" title="${esc((m ? '資料計算於 ' + m.built + '\n' : '') + (isF1 ? '設施屬性取自臺北市政府開放資料原始檔，不含承辦人、陳情人姓名與地址。' : C.note))}" aria-label="說明">${ICON.info}</button></div>`;
    if (isF1) { panel.innerHTML = head + seg + renderInspector(); return; }
    if (!m) { panel.innerHTML = head + seg; return; }
    const f = S.sel != null ? LIST[S.sel] : null, K = CHECKS[S.check];
    const chip = (grp, i, label, on, dot) => `<button class="chip" data-${grp}="${i}" aria-pressed="${on}">${dot ? `<i style="background:${dot}"></i>` : ''}${label}</button>`;
    const loadingExtra = C.files.extra && LOADING[mode + ':extra'] && !DATA[mode + ':extra'];
    const T = tiersOf(S.check), TC = tiercOf(S.check), CA = catsOf(S.check), q = F(S.check);
    const badge = f => `<span class="tier" style="background:${TC[f.tier]}${f.tier === 2 && S.check === 'F4' ? ';color:#1d1d1f' : ''}">${esc(T[f.tier])}</span>`;
    const detail = f ? `<section class="adet">
        <div class="arow">${badge(f)}<b>${esc(CA[f.cat] || '')}</b><span class="mute">${esc(K.dist(f))}</span>
          <button class="ax" data-close aria-label="關閉">×</button></div>
        <dl><dt>對象</dt><dd>${esc(f.ref.label)}${f.ref.addr ? ' · ' + esc(f.ref.addr) : ''}</dd>
          ${f.ref.k === 'hydrant' ? `<dt>代碼</dt><dd>${esc(f.ref.id)} · 型態 ${esc(f.ref.form)} · 狀態 ${esc(f.ref.ds)}</dd>` : ''}
          ${f.ref.k === 'xw' ? `<dt>設置日期</dt><dd>${esc(f.ref.date || '—')}</dd>` : ''}
          <dt>依據</dt><dd><abbr title="${esc(K.rule)}">${esc(K.law)}</abbr></dd>
          <dt>位置</dt><dd>${f.ll[1].toFixed(6)}, ${f.ll[0].toFixed(6)} · <a href="${street(f.ll)}" target="_blank" rel="noopener">街景 ↗</a></dd></dl>
        <div class="amark" role="group" aria-label="標記">${Object.entries(MARKS).map(([k, v]) => `<button data-mark="${k}" aria-pressed="${marks[f.id] === k}">${v}</button>`).join('')}</div>
        <div class="anav"><button data-step="-1" aria-label="上一筆" ${S.sel > 0 ? '' : 'disabled'}>‹</button><span>${S.sel + 1} / ${LIST.length}</span><button data-step="1" aria-label="下一筆" ${S.sel < LIST.length - 1 ? '' : 'disabled'}>›</button></div>
      </section>` : '';
    const rows = LIST.slice(0, S.shown).map((f, i) => `<li data-i="${i}" class="${i === S.sel ? 'cur' : ''}${marks[f.id] ? ' m-' + marks[f.id] : ''}">
        <i style="background:${TC[f.tier]}"></i><span><span><b>${esc(CA[f.cat] || '')}</b> · ${esc(f.ref.label)}</span><small>${esc(K.dist(f))}${f.ref.date ? ' · ' + esc(f.ref.date) : ''}</small></span>${marks[f.id] ? `<em>${MARKS[marks[f.id]]}</em>` : ''}</li>`).join('');
    panel.innerHTML = `${head}${seg}
      <div class="chips">${T.map((t, i) => chip('tier', i, t, q.tiers[i], TC[i])).join('')}${CA.map((c, i) => chip('cat', i, c + (usesModeCats(S.check) && i === C.extraCat && loadingExtra ? '…' : ''), q.cats[i])).join('')}</div>
      <div class="tools"><select data-status aria-label="標記狀態">${[['all', '全部'], ['open', '未標記'], ...Object.entries(MARKS)].map(([k, v]) => `<option value="${k}" ${k === S.status ? 'selected' : ''}>${v}</option>`).join('')}</select>
        <span class="sp"></span><button class="csv" data-csv ${LIST.length ? '' : 'disabled'}>${ICON.dl}CSV</button></div>
      ${detail}
      <ul class="alist">${rows || '<li class="empty">—</li>'}${LIST.length > S.shown ? `<li class="more"><button data-more>+300</button></li>` : ''}</ul>`;
  }

  function useCheck(k) {
    S.check = k; S.shown = 300; S.sel = null;
    map.getSource('au-sel').setData(EMPTY); INS.hit = null;
    if (k === 'F1') { LIST = []; paintMap(); render(); loadIndex().then(render).catch(() => toast('設施屬性資料載入失敗')); }
    else { render(); load(mode, 'main').then(() => refreshList(false)).catch(() => toast('檢核資料載入失敗')); }
  }

  panel.addEventListener('click', e => {
    const t = e.target.closest('button,li[data-i]'); if (!t || t.disabled || t.classList.contains('ib')) return;
    if (t.dataset.kind != null) { INS.on[+t.dataset.kind] = !INS.on[+t.dataset.kind]; render(); return; }
    if (t.dataset.tier != null || t.dataset.cat != null) {
      const q = F(S.check);
      if (t.dataset.tier != null) q.tiers[+t.dataset.tier] = !q.tiers[+t.dataset.tier];
      else { const i = +t.dataset.cat; q.cats[i] = !q.cats[i];
        if (extraOn(S.check) && i === C.extraCat && !DATA[mode + ':extra']) { const m0 = mode; load(m0, 'extra').then(() => { if (mode === m0) refreshList(); }).catch(() => toast('資料載入失敗')); } }
      S.shown = 300; refreshList(); return;
    }
    if (t.dataset.check) { useCheck(t.dataset.check); onCheck && onCheck(S.check); }
    else if (t.dataset.mark) { const f = LIST[S.sel]; if (f) mark(f.id, marks[f.id] === t.dataset.mark ? null : t.dataset.mark); }
    else if (t.dataset.step) select(S.sel + +t.dataset.step);
    else if ('close' in t.dataset) { if (S.check === 'F1') { INS.hit = null; map.getSource('au-sel').setData(EMPTY); render(); } else select(null); }
    else if ('csv' in t.dataset) csv();
    else if ('more' in t.dataset) { S.shown += 300; render(); }
    else if (t.dataset.i != null) select(+t.dataset.i);
  });
  panel.addEventListener('change', e => {
    const t = e.target;
    if (!('status' in t.dataset)) return;
    S.status = t.value; S.shown = 300; refreshList();
  });

  return {
    show(m, check) {
      const again = m === mode; mode = m; S = ST[m]; C = MODES[m]; panel.hidden = false; showLayers(true); furniture(!!C.furniture);
      const k = check && C.checks.includes(check) ? check : S.check;
      if (!again || k !== S.check || !LIST.length) useCheck(k); else render();
    },
    // Back in live mode nothing of this module should stay behind: the panel's list, the map sources and the parsed
    // findings are dropped (a later visit reads them again from the browser's cache).
    hide() {
      mode = null; panel.hidden = true; panel.innerHTML = ''; showLayers(false); furniture(false);
      LIST = []; INS.hit = null; INS.tiles.clear(); P5.tiles.clear(); furnP = null;
      for (const k in DATA) delete DATA[k]; for (const k in LOADING) delete LOADING[k];
      for (const id of ['au-bays', 'au-sel', 'au-furn', 'au-p5']) if (map.getSource(id)) map.getSource(id).setData(EMPTY);
    },
    click(point) {
      if (!mode) return false;
      if (S.check === 'F1') { if (map.getZoom() < INSPECT_Z) return false; const p = map.unproject(point); inspect([p.lng, p.lat]); return true; }
      const hit = map.queryRenderedFeatures([[point.x - 6, point.y - 6], [point.x + 6, point.y + 6]], { layers: ['au-fill', 'au-pt', 'au-p5-fill', 'au-p5-line'].filter(id => map.getLayer(id)) });
      if (!hit.length) return false; select(hit[0].properties.i, false); return true;
    },
    // Select one finding by id (switching to its check and widening the filters if needed)
    focus(id) {
      const f = pool().find(x => x.id === id) || Object.values(DATA).flatMap(d => d.items).find(x => x.id === id);
      if (!f) return false;
      S.check = f.check; F(f.check).tiers[f.tier] = true; F(f.check).cats[f.cat] = true; S.status = 'all'; refreshList(false);
      const i = LIST.findIndex(x => x.id === id); if (i < 0) return false;
      S.shown = Math.max(S.shown, i + 1); select(i); return true;
    },
    inspect,
    get hit() { return INS.hit; },
    get check() { return S && S.check; },
    get items() { return main() ? main().items : []; },
  };
}

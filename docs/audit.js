// Management modes: the parking checks from data/audit (scripts/build-audit.py) and the road-facility checks still to come.
// The page loads this module the first time a management mode opens. Marks ("已確認" etc.) stay in this browser only.

const CHECKS = {
  P1: { name: '消防栓 5 公尺內', short: '消防栓', law: '安全規則 111-1-2', rule: '道路交通安全規則第 111 條第 1 項第 2 款：消防栓、消防車出入口 5 公尺內不得臨時停車（第 112 條：不得臨時停車處所也不得停車）。',
        dist: d => d === 0 ? '消防栓在格位內' : `距消防栓 ${fmtM(d)}` },
  P2: { name: '公車站 10 公尺內', short: '公車站', law: '安全規則 111-1-2', rule: '道路交通安全規則第 111 條第 1 項第 2 款：公共汽車招呼站 10 公尺內不得臨時停車。交通部函釋以站牌為中心，前後各算 10 公尺。',
        dist: d => d === 0 ? '站位點在格位內' : `距站位 ${fmtM(d)}` },
  P4: { name: '壓到斑馬線或人行道', short: '標線', law: '安全規則 111-1-1', rule: '道路交通安全規則第 111 條第 1 項第 1 款：人行道、行人穿越道不得臨時停車。',
        dist: (d, a) => `重疊 ${a.toFixed(1)} m²` },
};
const TIER = ['高', '中'], TIERC = ['#ff3b30', '#ff9500'], CATS = ['汽車', '機車', '裝卸', '身障'];
const ICON = { info: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v6"/><path d="M12 7.5v.01"/></svg>',
  dl: '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true" style="width:16px;height:16px"><path d="M12 4v11"/><path d="M7 10l5 5 5-5"/><path d="M5 20h14"/></svg>' };
const NOTE = '依圖資計算的疑似項目，不代表違規：圖資有誤差，主管機關也可能另行規定，需現場確認。標記只存在這個瀏覽器。';
const MARKS = { ok: '已確認', fp: '誤判', site: '待現勘' };
const FACILITY = [
  ['F1', '設施清冊', '點選標線、號誌、標誌、停車格查看屬性', '圖磚要補上編號與屬性'],
  ['F2', '車道寬度不足', '依市區道路及附屬工程設計規範，單車道最小 2.8 公尺', '重算先前的 288 個區塊'],
  ['F3', '標誌與路緣距離', '設置規則第 18 條：牌面邊緣距路緣 0.5 至 2 公尺', '要先抽查標誌座標精度'],
  ['F4', '斑馬線年份', '沒有法定重劃週期，只作參考', ''],
  ['F5', '資料本身的問題', '「D」標記、重複、代碼不明', ''],
];
const fmtM = d => d < 10 ? d.toFixed(1) + ' m' : Math.round(d) + ' m';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = { get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} } };

export function attachAudit({ map, panel, isMapbox, toast, onCheck }) {
  const EMPTY = { type: 'FeatureCollection', features: [] };
  const S = { mode: null, check: 'P1', tiers: [true, true], cats: [true, false, true, true], status: 'all', sel: null, shown: 300 };
  const DATA = { main: null, moto: null, loading: {} };
  let marks = store.get('audit-marks') || {};
  let LIST = [];

  // Layers sit on top of everything, road marks included
  const slot = isMapbox ? { slot: 'top' } : {};
  map.addSource('au-bays', { type: 'geojson', data: EMPTY });
  map.addSource('au-sel', { type: 'geojson', data: EMPTY });
  map.addLayer({ id: 'au-fill', type: 'fill', source: 'au-bays', minzoom: 15, ...slot, paint: { 'fill-color': ['get', 'c'], 'fill-opacity': .45 } });
  map.addLayer({ id: 'au-edge', type: 'line', source: 'au-bays', minzoom: 15, ...slot, paint: { 'line-color': ['get', 'c'], 'line-width': 1.5 } });
  map.addLayer({ id: 'au-pt', type: 'circle', source: 'au-bays', maxzoom: 16.5, ...slot, filter: ['==', ['geometry-type'], 'Polygon'],
    paint: { 'circle-color': ['get', 'c'], 'circle-radius': ['interpolate', ['linear'], ['zoom'], 11, 2, 16, 5], 'circle-stroke-color': '#fff', 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 11, .5, 16, 1.5],
      'circle-opacity': ['interpolate', ['linear'], ['zoom'], 15, 1, 16.5, 0], 'circle-stroke-opacity': ['interpolate', ['linear'], ['zoom'], 15, 1, 16.5, 0] } });
  map.addLayer({ id: 'au-sel-bay', type: 'line', source: 'au-sel', filter: ['==', ['get', 'k'], 'bay'], ...slot, paint: { 'line-color': '#1c4f9c', 'line-width': 4 } });
  map.addLayer({ id: 'au-sel-link', type: 'line', source: 'au-sel', filter: ['==', ['get', 'k'], 'link'], ...slot, paint: { 'line-color': '#1c4f9c', 'line-width': 2.5, 'line-dasharray': [1.5, 1] } });
  map.addLayer({ id: 'au-sel-ref', type: 'circle', source: 'au-sel', filter: ['==', ['get', 'k'], 'ref'], ...slot,
    paint: { 'circle-color': ['get', 'c'], 'circle-radius': 7, 'circle-stroke-color': '#fff', 'circle-stroke-width': 2 } });
  if (map.getStyle().glyphs) map.addLayer({ id: 'au-sel-lbl', type: 'symbol', source: 'au-sel', filter: ['==', ['get', 'k'], 'link'], ...slot,
    layout: { 'symbol-placement': 'line-center', 'text-field': ['get', 'd'], 'text-size': 13, 'text-offset': [0, -.9], 'text-allow-overlap': true },
    paint: { 'text-color': '#1c4f9c', 'text-halo-color': '#fff', 'text-halo-width': 2 } });
  const IDS = ['au-fill', 'au-edge', 'au-pt', 'au-sel-bay', 'au-sel-link', 'au-sel-ref', 'au-sel-lbl'];
  const showLayers = on => { for (const id of IDS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none'); };
  showLayers(false);
  for (const id of ['au-fill', 'au-pt']) {
    map.on('mouseenter', id, () => { if (S.mode === 'parking') map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', id, () => { map.getCanvas().style.cursor = ''; });
  }

  // One finding from the file: [id, check, tier, kind, lon, lat, outline deltas, distance cm, ref index, overlap dm2]
  const unpack = (f, refs) => {
    const ring = []; let x = f[4], y = f[5];
    for (let i = 0; i + 1 < f[6].length; i += 2) { x += f[6][i]; y += f[6][i + 1]; ring.push([x / 1e6, y / 1e6]); }
    const r = refs[f[8]];
    return { id: f[0], check: f[1], tier: f[2], cat: f[3], ll: [f[4] / 1e6, f[5] / 1e6], ring, dist: f[7] / 100, area: f[9] / 100,
      ref: { ...r, ll: [r.ll[0] / 1e6, r.ll[1] / 1e6] } };
  };
  const load = name => {
    if (DATA[name]) return Promise.resolve(DATA[name]);
    return DATA.loading[name] ||= fetch(`data/audit/${name === 'main' ? 'parking' : 'parking-moto'}.json`).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); })
      .then(j => { DATA[name] = { ...j, items: j.items.map(f => unpack(f, j.refs)) }; return DATA[name]; });
  };

  const meta = () => DATA.main;
  function filtered() {
    const all = [...(DATA.main ? DATA.main.items : []), ...(S.cats[1] && DATA.moto ? DATA.moto.items : [])];
    return all.filter(f => f.check === S.check && S.tiers[f.tier] && S.cats[f.cat] &&
      (S.status === 'all' || (S.status === 'open' ? !marks[f.id] : marks[f.id] === S.status)));
  }
  function counts() {
    const all = [...(DATA.main ? DATA.main.items : []), ...(S.cats[1] && DATA.moto ? DATA.moto.items : [])], n = {};
    for (const f of all) if (S.tiers[f.tier] && S.cats[f.cat]) n[f.check] = (n[f.check] || 0) + 1;
    return n;
  }
  function paintMap() {
    map.getSource('au-bays').setData({ type: 'FeatureCollection', features: LIST.map((f, i) => ({ type: 'Feature', id: i,
      properties: { i, c: marks[f.id] === 'fp' ? '#8a8f93' : TIERC[f.tier] },
      geometry: f.ring.length > 2 ? { type: 'Polygon', coordinates: [[...f.ring, f.ring[0]]] } : { type: 'Point', coordinates: f.ll } })) });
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
  function select(i, fly = true) {
    S.sel = i; const f = LIST[i];
    if (!f) { map.getSource('au-sel').setData(EMPTY); render(); return; }
    const feats = [{ type: 'Feature', properties: { k: 'ref', c: f.ref.k === 'hydrant' ? '#d92d20' : f.ref.k === 'stop' ? '#1c7f3c' : '#6b4fbb' }, geometry: { type: 'Point', coordinates: f.ref.ll } }];
    if (f.ring.length > 2) feats.push({ type: 'Feature', properties: { k: 'bay' }, geometry: { type: 'Polygon', coordinates: [[...f.ring, f.ring[0]]] } });
    if (f.check !== 'P4' && f.dist > 0) feats.push({ type: 'Feature', properties: { k: 'link', d: fmtM(f.dist) }, geometry: { type: 'LineString', coordinates: [f.ref.ll, nearest(f)] } });
    map.getSource('au-sel').setData({ type: 'FeatureCollection', features: feats });
    render();
    // Keep the bay clear of the panel: beside it on a wide screen, above it on a phone
    const wide = innerWidth >= 700, pad = wide ? { left: panel.offsetWidth + 24, top: 80, right: 70, bottom: 20 } : { left: 10, top: 80, right: 70, bottom: panel.offsetHeight + 24 };
    if (fly) map.easeTo({ center: f.ll, zoom: Math.max(map.getZoom(), 19.2), padding: pad, duration: 800 });
    const ul = panel.querySelector('.alist'), row = panel.querySelector(`li[data-i="${i}"]`), det = panel.querySelector('.adet');
    if (!wide && det) panel.scrollTop = det.offsetTop - 6;
    else if (ul && row) { const y = row.offsetTop - ul.offsetTop; if (y < ul.scrollTop || y + row.offsetHeight > ul.scrollTop + ul.clientHeight) ul.scrollTop = y - ul.clientHeight / 2; }
  }
  function mark(id, v) {
    if (v) marks[id] = v; else delete marks[id];
    store.set('audit-marks', marks); refreshList(true);
  }
  function csv() {
    const m = meta(), rows = [['編號', '檢核', '等級', '格位種類', '經度', '緯度', '距離或重疊', '對象', '對象編號或地址', '標記', '街景']];
    for (const f of LIST) rows.push([f.id, CHECKS[f.check].name, TIER[f.tier], m.cats[f.cat], f.ll[0].toFixed(6), f.ll[1].toFixed(6),
      CHECKS[f.check].dist(f.dist, f.area), f.ref.label, f.ref.no || f.ref.addr || '', MARKS[marks[f.id]] || '', street(f)]);
    const text = '﻿' + rows.map(r => r.map(v => /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v).join(',')).join('\r\n');
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
    a.download = `停車檢核_${S.check}_${m.built.slice(0, 10)}.csv`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  const street = f => `https://www.google.com/maps/@?api=1&map_action=pano&viewpoint=${f.ll[1].toFixed(6)},${f.ll[0].toFixed(6)}`;

  function refreshList(keepSel = true) {
    const prev = keepSel && S.sel != null ? LIST[S.sel] && LIST[S.sel].id : null;
    LIST = filtered(); S.sel = prev ? (i => i < 0 ? null : i)(LIST.findIndex(f => f.id === prev)) : null;
    paintMap(); if (S.sel == null) map.getSource('au-sel').setData(EMPTY); render();
  }

  function renderFacility() {
    panel.innerHTML = `<div class="ah"><h2>道路設施管理</h2><span class="n">${FACILITY.length}</span><button class="ib" title="檢核功能開發中" aria-label="說明">${ICON.info}</button></div>
      <ul class="alist plan">${FACILITY.map(([k, n, d, t]) => `<li title="${esc(d + (t ? '。' + t : ''))}"><b>${k}</b><strong>${esc(n)}</strong><em aria-label="開發中"></em></li>`).join('')}</ul>`;
  }

  function render() {
    if (S.mode === 'facility') return renderFacility();
    const m = meta();
    if (!m) { panel.innerHTML = '<div class="ah"><h2>停車管理</h2><span class="n">…</span></div>'; return; }
    const n = counts(), f = S.sel != null ? LIST[S.sel] : null, C = CHECKS[S.check];
    const chk = Object.entries(CHECKS).map(([k, c]) => `<button data-check="${k}" aria-pressed="${k === S.check}" title="${esc(c.name)}">${esc(c.short)}<small>${n[k] || 0}</small></button>`).join('');
    const chip = (grp, i, label, on, dot) => `<button class="chip" data-${grp}="${i}" aria-pressed="${on}">${dot ? `<i style="background:${dot}"></i>` : ''}${label}</button>`;
    const moto = DATA.loading.moto && !DATA.moto;
    const detail = f ? `<section class="adet">
        <div class="arow"><span class="tier t${f.tier}">${TIER[f.tier]}</span><b>${esc(CATS[f.cat])}</b><span class="mute">${esc(C.dist(f.dist, f.area))}</span>
          <button class="ax" data-close aria-label="關閉">×</button></div>
        <dl><dt>對象</dt><dd>${esc(f.ref.label)}${f.ref.addr ? ' · ' + esc(f.ref.addr) : ''}</dd>
          ${f.ref.k === 'hydrant' ? `<dt>代碼</dt><dd>${esc(f.ref.id)} · 型態 ${esc(f.ref.form)} · 狀態 ${esc(f.ref.ds)}</dd>` : ''}
          <dt>依據</dt><dd><abbr title="${esc(C.rule)}">${esc(C.law)}</abbr></dd>
          <dt>位置</dt><dd>${f.ll[1].toFixed(6)}, ${f.ll[0].toFixed(6)} · <a href="${street(f)}" target="_blank" rel="noopener">街景 ↗</a></dd></dl>
        <div class="amark" role="group" aria-label="標記">${Object.entries(MARKS).map(([k, v]) => `<button data-mark="${k}" aria-pressed="${marks[f.id] === k}">${v}</button>`).join('')}</div>
        <div class="anav"><button data-step="-1" aria-label="上一筆" ${S.sel > 0 ? '' : 'disabled'}>‹</button><span>${S.sel + 1} / ${LIST.length}</span><button data-step="1" aria-label="下一筆" ${S.sel < LIST.length - 1 ? '' : 'disabled'}>›</button></div>
      </section>` : '';
    const rows = LIST.slice(0, S.shown).map((f, i) => `<li data-i="${i}" class="${i === S.sel ? 'cur' : ''}${marks[f.id] ? ' m-' + marks[f.id] : ''}">
        <i style="background:${TIERC[f.tier]}"></i><span><span><b>${esc(CATS[f.cat])}</b> · ${esc(f.ref.label)}</span><small>${esc(C.dist(f.dist, f.area))}</small></span>${marks[f.id] ? `<em>${MARKS[marks[f.id]]}</em>` : ''}</li>`).join('');
    panel.innerHTML = `<div class="ah"><h2>停車管理</h2><span class="n">${LIST.length} 筆</span><button class="ib" title="${esc('資料計算於 ' + m.built + '\n' + NOTE)}" aria-label="說明">${ICON.info}</button></div>
      <div class="seg" role="group" aria-label="檢核項目">${chk}</div>
      <div class="chips">${chip('tier', 0, '高', S.tiers[0], TIERC[0])}${chip('tier', 1, '中', S.tiers[1], TIERC[1])}${CATS.map((c, i) => chip('cat', i, c + (i === 1 && moto ? '…' : ''), S.cats[i])).join('')}</div>
      <div class="tools"><select data-status aria-label="標記狀態">${[['all', '全部'], ['open', '未標記'], ...Object.entries(MARKS)].map(([k, v]) => `<option value="${k}" ${k === S.status ? 'selected' : ''}>${v}</option>`).join('')}</select>
        <span class="sp"></span><button class="csv" data-csv ${LIST.length ? '' : 'disabled'}>${ICON.dl}CSV</button></div>
      ${detail}
      <ul class="alist">${rows || '<li class="empty">—</li>'}${LIST.length > S.shown ? `<li class="more"><button data-more>+300</button></li>` : ''}</ul>`;
  }

  panel.addEventListener('click', e => {
    const t = e.target.closest('button,li[data-i]'); if (!t || t.disabled || t.classList.contains('ib')) return;
    if (t.dataset.tier != null || t.dataset.cat != null) {
      if (t.dataset.tier != null) S.tiers[+t.dataset.tier] = !S.tiers[+t.dataset.tier];
      else { const i = +t.dataset.cat; S.cats[i] = !S.cats[i];
        if (i === 1 && S.cats[1] && !DATA.moto) load('moto').then(() => refreshList()).catch(() => toast('機車格資料載入失敗')); }
      S.shown = 300; refreshList(); return;
    }
    if (t.dataset.check) { S.check = t.dataset.check; S.shown = 300; refreshList(false); onCheck && onCheck(S.check); }
    else if (t.dataset.mark) { const f = LIST[S.sel]; if (f) mark(f.id, marks[f.id] === t.dataset.mark ? null : t.dataset.mark); }
    else if (t.dataset.step) select(S.sel + +t.dataset.step);
    else if ('close' in t.dataset) select(null);
    else if ('csv' in t.dataset) csv();
    else if ('more' in t.dataset) { S.shown += 300; render(); }
    else if (t.dataset.i != null) select(+t.dataset.i);
  });
  panel.addEventListener('change', e => {
    const t = e.target;
    if (!('status' in t.dataset)) return;
    S.status = t.value;
    S.shown = 300; refreshList();
  });

  return {
    show(mode, check) {
      S.mode = mode; panel.hidden = false;
      if (check && CHECKS[check]) S.check = check;
      showLayers(mode === 'parking');
      if (mode === 'parking') { render(); load('main').then(() => refreshList()).catch(() => { panel.innerHTML = '<div class="ah"><h2>停車管理</h2><p>檢核資料載入失敗，請重新整理。</p></div>'; }); }
      else render();
    },
    hide() { S.mode = null; panel.hidden = true; showLayers(false); },
    click(point) {
      if (S.mode !== 'parking') return false;
      const hit = map.queryRenderedFeatures([[point.x - 6, point.y - 6], [point.x + 6, point.y + 6]], { layers: ['au-fill', 'au-pt'] });
      if (!hit.length) return false; select(hit[0].properties.i, false); return true;
    },
    // Select one finding by id (switching to its check and widening the filters if needed)
    focus(id) {
      const all = [...(DATA.main ? DATA.main.items : []), ...(DATA.moto ? DATA.moto.items : [])], f = all.find(x => x.id === id);
      if (!f) return false;
      S.check = f.check; S.tiers[f.tier] = true; S.cats[f.cat] = true; S.status = 'all'; refreshList(false);
      const i = LIST.findIndex(x => x.id === id); if (i < 0) return false;
      S.shown = Math.max(S.shown, i + 1); select(i); return true;
    },
    get check() { return S.check; },
    get items() { return DATA.main ? DATA.main.items : []; },
  };
}

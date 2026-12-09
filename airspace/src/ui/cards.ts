// Aircraft and airport cards rendered into the rail map's #card, using its own classes
// (.ch header with colour band, .veh facts list, .st status row, .list rows).

import type { AirportInfo, FidsEntry, FidsResponse } from '../../shared/types';
import { AIRLINE_BY_IATA, CITY_BY_IATA } from '../../shared/reference';
import { AIR_COLOR, ALT_BANDS } from '../config';
import type { Host } from '../host';
import type { SimAircraft } from '../sim/flightSim';
import { AIR_FMODES, type AirFollowMode } from './followCam';
import { CATEGORY_NAMES, esc, hhmm, minutesBetween, n0, statusTone, statusZh } from './format';

const airColor = (host: Host) => (host.dark() ? AIR_COLOR.dark : AIR_COLOR.light);

function header(color: string, title: string, sub: string): string {
  return `<div class="ch"><span class="band" style="background:${esc(color)}"></span>
  <h2>${title}</h2><p>${sub}</p><button class="x" aria-label="關閉">×</button></div>`;
}

// ------------------------------------------------------------------ aircraft

export function renderAircraftCard(host: Host, s: SimAircraft, demo: boolean, mode: AirFollowMode, onMode: (m: AirFollowMode) => void): void {
  const d = s.data;
  const color = d.airlineColor ?? airColor(host);
  const title = esc(d.flightNo && d.flightNo !== d.callsign ? `${d.flightNo}` : d.callsign);
  const sub = [d.airlineZh, d.aircraftType && `${d.aircraftType} ${CATEGORY_NAMES[d.category] ?? ''}`].filter(Boolean).map((x) => esc(x)).join(' · ') || '航空器';
  const o = d.originIata;
  const t = d.destIata;
  const route =
    o || t
      ? `<div class="air-route"><b>${esc(o ?? '—')}</b><span>${esc(d.originCityZh ?? (o ? CITY_BY_IATA[o]?.zh : '') ?? '')}</span><i aria-hidden="true">→</i><b>${esc(t ?? '—')}</b><span>${esc(d.destCityZh ?? (t ? CITY_BY_IATA[t]?.zh : '') ?? '')}</span></div>`
      : `<div class="air-route muted">沒有對應的航班資料</div>`;
  host.card.innerHTML = `${header(color, title, sub)}
  ${route}
  <dl class="veh" id="aveh"></dl>
  <div class="st"><span id="astat"></span><select id="afm" aria-label="跟機鏡頭">${AIR_FMODES.map(([k, n]) => `<option value="${k}"${k === mode ? ' selected' : ''}>${n}</option>`).join('')}</select></div>
  <div class="air-leg" aria-label="軌跡顏色：高度">${ALT_BANDS.map((b) => `<span><i style="background:${host.dark() ? b.dark : b.light}"></i>${b.label}</span>`).join('')}</div>
  ${demo ? '<p class="air-demo">示範資料：尚未連上航班 API</p>' : ''}`;
  host.card.hidden = false;
  host.card.querySelector('.x')!.addEventListener('click', () => host.close());
  const sel = host.card.querySelector<HTMLSelectElement>('#afm')!;
  sel.addEventListener('change', () => onMode(sel.value as AirFollowMode));
  tickAircraftCard(host, s);
}

export function setFollowSelect(host: Host, mode: AirFollowMode): void {
  const sel = host.card.querySelector<HTMLSelectElement>('#afm');
  if (sel) sel.value = mode;
}

export function tickAircraftCard(host: Host, s: SimAircraft): void {
  const dl = host.card.querySelector('#aveh');
  const st = host.card.querySelector('#astat');
  if (!dl || !st) return;
  const d = s.data;
  const ft = s.dAlt / 0.3048;
  const vs = (s.vs / 0.3048) * 60;
  const kind = d.timeKind === 'arrival' ? '抵達' : '出發';
  const delay = minutesBetween(d.scheduledTime, d.estimatedTime);
  const rows: [string, string][] = [
    ['呼號', esc(d.callsign) + (d.registration ? ` · ${esc(d.registration)}` : '')],
    ['航空公司', esc(d.airlineZh ?? d.airlineEn ?? '—')],
    ['高度', d.onGround ? '地面' : `${n0(ft)} ft（${n0(s.dAlt)} m）`],
    ['地速', `${n0(s.gs / 0.514444)} kt（${n0(s.gs * 3.6)} km/h）`],
    ['垂直速率', Math.abs(vs) < 50 ? '平飛' : `${vs > 0 ? '爬升' : '下降'} ${n0(Math.abs(vs))} ft/min`],
    ['航向', `${String(Math.round(s.heading)).padStart(3, '0')}°`],
  ];
  if (d.scheduledTime || d.estimatedTime) {
    rows.push([`表定${kind}`, hhmm(d.scheduledTime)]);
    rows.push([`預計${kind}`, hhmm(d.estimatedTime) + (delay && delay > 0 ? ` <span class="air-warn">晚 ${delay} 分</span>` : '')]);
  }
  if (d.terminal || d.gate) rows.push(['航廈／登機門', `${esc(d.terminal ? `第${d.terminal}航廈` : '—')} · ${esc(d.gate ?? '—')}`]);
  const html = rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('');
  // Compare with the last string written (reading innerHTML back re-serialises and can differ in escaping).
  const el = dl as HTMLElement;
  if (el.dataset.h !== html) {
    el.dataset.h = html;
    el.innerHTML = html;
  }
  const stat = s.ghost
    ? `ADS-B 訊號中斷 · 推算進場 ${s.ghost.airport.cityZh}`
    : d.statusZh || d.statusEn
      ? statusZh(d.statusZh, d.statusEn)
      : d.onGround
        ? '地面'
        : '飛行中';
  if (st.textContent !== stat) st.textContent = stat;
}

// ------------------------------------------------------------------ airport

export interface AirportCardState {
  tab: 'departures' | 'arrivals';
  data: FidsResponse | null;
}

export function renderAirportCard(host: Host, ap: AirportInfo, st: AirportCardState, onTab: () => void, onFlight: (flightNo: string) => boolean): void {
  const color = airColor(host);
  const rows = st.data ? st.data[st.tab] : null;
  resetFidsMarker();
  const src = st.data ? (st.data.source === 'tdx' ? '交通部 TDX' : '示範資料') : '';
  host.card.innerHTML = `${header(color, `${esc(ap.nameZh)}`, `${esc(ap.iata)} · ${esc(ap.icao)} · ${esc(ap.nameEn)}`)}
  <div class="st"><span class="air-tabs" role="group" aria-label="航班">
   <button data-tab="departures" aria-pressed="${st.tab === 'departures'}">出發</button>
   <button data-tab="arrivals" aria-pressed="${st.tab === 'arrivals'}">抵達</button></span>
   <span style="color:var(--mute);font-size:13px">${esc(src)}</span></div>
  ${
    rows === null
      ? '<p class="empty">載入航班中…</p>'
      : rows.length === 0
        ? '<p class="empty">目前沒有航班</p>'
        : `<ol class="list air-fids">${rows.map((r) => fidsRow(r, st.tab)).join('')}</ol>`
  }`;
  host.card.hidden = false;
  host.card.querySelector('.x')!.addEventListener('click', () => host.close());
  host.card.querySelectorAll<HTMLButtonElement>('.air-tabs button').forEach((b) =>
    b.addEventListener('click', () => {
      st.tab = b.dataset.tab as AirportCardState['tab'];
      onTab();
    }),
  );
  host.card.querySelectorAll<HTMLLIElement>('.air-fids li').forEach((li) =>
    li.addEventListener('click', () => {
      if (!onFlight(li.dataset.f!)) {
        li.classList.add('past');
        host.toast('這個航班目前不在空中');
      }
    }),
  );
  // Scroll to the first flight that hasn't left / landed yet.
  const list = host.card.querySelector<HTMLElement>('.air-fids');
  const cur = list?.querySelector<HTMLElement>('li.cur');
  if (list && cur) list.scrollTop = cur.offsetTop - list.offsetTop - 40;
}

let curMarked = false;
function fidsRow(e: FidsEntry, tab: AirportCardState['tab']): string {
  const al = AIRLINE_BY_IATA[e.airlineIata];
  const c = al?.color ?? '#888';
  const done = /depart|arrived|cancel/i.test(e.statusEn ?? '');
  let cls = done ? 'past' : '';
  if (!done && !curMarked) {
    cls = 'cur';
    curMarked = true;
  }
  const est = e.estimatedTime && e.scheduledTime && hhmm(e.estimatedTime) !== hhmm(e.scheduledTime) ? `→${hhmm(e.estimatedTime)}` : '';
  const where = `${tab === 'departures' ? '往' : '自'} ${e.otherCityZh ?? e.otherIata}`;
  const gate = [e.terminal && `T${e.terminal}`, e.gate].filter(Boolean).join(' ');
  const tone = statusTone(e.statusEn);
  return `<li class="${cls}" style="--c:${esc(c)}" data-f="${esc(e.flightNo)}"><i></i><span>${esc(e.flightNo)}<span class="tag">${esc(where)}${gate ? ' · ' + esc(gate) : ''}</span>
   <span class="air-st ${tone}">${esc(statusZh(e.statusZh, e.statusEn))}</span></span><time>${hhmm(e.scheduledTime)}${est ? `<small class="air-warn">${est}</small>` : ''}</time></li>`;
}

export function resetFidsMarker(): void {
  curMarked = false;
}

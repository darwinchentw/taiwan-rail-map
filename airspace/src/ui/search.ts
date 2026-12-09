// Flight / airport search: a magnifier button in the map's button column opens a small panel.

import { TW_AIRPORTS } from '../../shared/reference';
import type { FlightSim } from '../sim/flightSim';
import { esc } from './format';

export type SearchPick = { kind: 'aircraft'; id: string } | { kind: 'airport'; id: string };

const ICON =
  '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21"/></svg>';

export class AirSearch {
  private panel: HTMLElement;
  private input: HTMLInputElement;
  private list: HTMLOListElement;
  private results: { pick: SearchPick; title: string; sub: string }[] = [];
  private active = 0;

  constructor(
    private sim: FlightSim,
    private onPick: (p: SearchPick) => void,
    private enabled: () => boolean,
  ) {
    const btn = document.createElement('button');
    btn.id = 'asearch-btn';
    btn.setAttribute('aria-label', '搜尋航班或機場');
    btn.title = '搜尋航班／機場';
    btn.innerHTML = ICON;
    const col = document.querySelector('.zoom');
    const north = document.getElementById('north');
    if (col) col.insertBefore(btn, north ?? null);

    this.panel = document.createElement('div');
    this.panel.className = 'pnl air-search';
    this.panel.hidden = true;
    this.panel.innerHTML = `<input type="search" placeholder="航班、呼號、機型或機場（例：CI101、D228、KYD）" aria-label="搜尋航班或機場" autocomplete="off" spellcheck="false"><ol class="list"></ol>`;
    document.body.appendChild(this.panel);
    this.input = this.panel.querySelector('input')!;
    this.list = this.panel.querySelector('ol')!;

    btn.addEventListener('click', () => (this.panel.hidden ? this.open() : this.close()));
    this.input.addEventListener('input', () => this.refresh());
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (!this.results.length) return;
        this.active = (this.active + (e.key === 'ArrowDown' ? 1 : -1) + this.results.length) % this.results.length;
        this.render();
      } else if (e.key === 'Enter') {
        const r = this.results[this.active];
        if (r) this.choose(r.pick);
      } else if (e.key === 'Escape') {
        e.stopPropagation();
        this.close();
      }
    });
    document.addEventListener('pointerdown', (e) => {
      if (!this.panel.hidden && !this.panel.contains(e.target as Node) && !btn.contains(e.target as Node)) this.close();
    });
  }

  private open(): void {
    if (!this.enabled()) {
      this.list.innerHTML = '<li class="empty">切換到「全部」或「航空」分頁即可搜尋航班</li>';
    }
    this.panel.hidden = false;
    this.input.focus();
    this.input.select();
    this.refresh();
  }

  close(): void {
    this.panel.hidden = true;
  }

  private choose(p: SearchPick): void {
    this.close();
    this.onPick(p);
  }

  private refresh(): void {
    const raw = this.input.value.trim();
    const q = raw.toUpperCase().replace(/\s+/g, '');
    const out: typeof this.results = [];
    const fuzzyAirports: typeof this.results = [];
    if (q) {
      // Exact airport codes first, then aircraft, then other airport name matches.
      for (const a of TW_AIRPORTS) {
        const item = { pick: { kind: 'airport' as const, id: a.iata }, title: `${a.nameZh}`, sub: `${a.iata} · 出發／抵達看板` };
        if (a.iata === q || a.icao === q) out.push(item);
        else if (a.iata.includes(q) || a.icao.includes(q) || a.nameZh.includes(raw) || a.cityZh.includes(raw) || a.nameEn.toUpperCase().includes(q)) fuzzyAirports.push(item);
      }
      for (const s of this.sim.aircraft.values()) {
        const d = s.data;
        if ([d.callsign, d.flightNo, d.registration, d.aircraftType].some((v) => !!v && v.toUpperCase().includes(q))) {
          out.push({
            pick: { kind: 'aircraft', id: d.hex },
            title: d.flightNo && d.flightNo !== d.callsign ? `${d.flightNo}（${d.callsign}）` : d.callsign,
            sub: [d.airlineZh, d.aircraftType, d.originIata && d.destIata ? `${d.originIata}→${d.destIata}` : ''].filter(Boolean).join(' · '),
          });
        }
        if (out.length >= 30) break;
      }
      out.push(...fuzzyAirports);
    }
    this.results = out.slice(0, 10);
    this.active = 0;
    this.render();
  }

  private render(): void {
    if (!this.input.value.trim()) {
      this.list.innerHTML = '';
      return;
    }
    if (!this.results.length) {
      this.list.innerHTML = '<li class="empty">找不到符合的航班或機場</li>';
      return;
    }
    this.list.innerHTML = this.results
      .map(
        (r, i) =>
          `<li class="${i === this.active ? 'cur' : ''}" data-i="${i}" style="--c:var(--air)"><i></i><span>${esc(r.title)}<span class="tag">${esc(r.sub)}</span></span></li>`,
      )
      .join('');
    this.list.querySelectorAll<HTMLLIElement>('li[data-i]').forEach((li) =>
      li.addEventListener('click', () => this.choose(this.results[Number(li.dataset.i)].pick)),
    );
  }
}

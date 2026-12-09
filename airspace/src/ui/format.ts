export const CATEGORY_NAMES: Record<string, string> = {
  widebody: '廣體客機',
  narrowbody: '窄體客機',
  turboprop: '螺旋槳客機',
  commuter: '小型通勤機',
  helicopter: '直升機',
  military: '軍機',
  other: '其他',
};

export function esc(s: string | null | undefined): string {
  return (s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

const fmtInt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
export const n0 = (v: number) => fmtInt.format(Math.round(v));

/** "13:25" (Taiwan time) from an ISO string. */
export function hhmm(v: string | null | undefined): string {
  if (!v) return '—';
  const ms = Date.parse(v);
  if (Number.isNaN(ms)) return '—';
  return new Date(ms + 8 * 3600_000).toISOString().slice(11, 16);
}

export function minutesBetween(a: string | null, b: string | null): number | null {
  if (!a || !b) return null;
  const d = (Date.parse(b) - Date.parse(a)) / 60_000;
  return Number.isNaN(d) ? null : Math.round(d);
}

/** Chinese status label; TDX remarks are already Chinese, the demo / fallback ones are mapped. */
export function statusZh(zh: string | null, en: string | null): string {
  if (zh) return zh;
  const m: Record<string, string> = {
    'On Time': '準時',
    Delayed: '延誤',
    Cancelled: '取消',
    Departed: '已飛',
    Arrived: '抵達',
    Boarding: '登機',
    'Final Call': '最後登機',
    'Schedule Change': '時間更改',
  };
  return (en && m[en]) || en || '—';
}

export function statusTone(en: string | null | undefined): 'good' | 'warn' | 'bad' | '' {
  if (!en) return '';
  if (/cancel/i.test(en)) return 'bad';
  if (/delay|change/i.test(en)) return 'warn';
  if (/on time|arrived|departed|early|boarding|final/i.test(en)) return 'good';
  return '';
}

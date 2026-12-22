#!/usr/bin/env python3
"""One number for every sign, marking and piece of road furniture in Taipei, that names that one thing and nothing else.

  XW-44819  WK-610  RY-1590  PK-1034734  LP-28681   the city's own number (keyid, SerialNumber) after the kind's code
  RY-1590-2                                         the second piece that the city keeps under one number
  SG-221  SG-I5L1R                                  a signalled junction: its 流水號, or its 路口編號 where it has none
  TS-0001                                           a traffic sign: the city gives none, so it is numbered here
  公園凱達格蘭-BX02                                  a mark inside a junction (data/taipei-sv/junctions.txt, taipei-sv-marks.py)
  中正-071-AR01                                     a mark on the way into a junction (data/taipei-sv/readings)

A number never changes and is never used again. What cannot be worked out from the source alone is kept in two lists,
which are read back on every run, so a number stays with its thing; what is gone stays listed as 停用:
  data/taipei-ids/市府設施編號.csv    signs, signalled junctions, and the pieces that share a city number
  data/taipei-ids/進入側標線.csv      every mark of the readings
Commit them with the data. Don't edit them by hand.

  python3 scripts/taipei-ids.py city     number docs/data/taipei-attr and the crosswalks of audit/facility.json
                                         (build-taipei-attr.py runs it; running it again changes nothing)
  python3 scripts/taipei-ids.py entry    number the marks of the readings (taipei-marks.py runs it)
  python3 scripts/taipei-ids.py check    is every number there, and there once
  python3 scripts/taipei-ids.py find ID  what and where it is
"""
import sys, os, csv, json, math, glob, collections, importlib.util

HERE = os.path.dirname(os.path.abspath(__file__)); ROOT = os.path.join(HERE, '..')
ATTR = os.path.join(ROOT, 'docs', 'data', 'taipei-attr'); F4 = os.path.join(ROOT, 'docs', 'data', 'audit', 'facility.json')
SV = os.path.join(ROOT, 'data', 'taipei-sv'); DIR = os.path.join(ROOT, 'data', 'taipei-ids')
CITY, ENTRY = os.path.join(DIR, '市府設施編號.csv'), os.path.join(DIR, '進入側標線.csv')
CODE = {'xw': 'XW', 'wk': 'WK', 'ry': 'RY', 'pk': 'PK', 'sg': 'SG', 'lp': 'LP', 'ts': 'TS'}
ON, OFF = '使用中', '停用'
CITY_H = '編號 類別 內容 緯度 經度 狀態'.split()
ENTRY_H = '編號 進入側 類型 車道 內容 離停止線 緯度 經度 狀態'.split()
SAME, NEAR = 30, 5      # metres: how far a thing may be from where it was, with the same content and with another
KINDS = {'AR': '箭頭', 'LL': '車道線', 'SL': '停止線', 'MB': '機車停等區', 'LT': '待轉區', 'CH': '槽化線', 'SY': '圖案', 'TX': '標字'}
SIGN = {'MO': '機車', 'BI': '自行車', 'SB': '自行車＋»', 'aS': '直行小箭頭', 'aL': '左轉小箭頭', 'aR': '右轉小箭頭'}
LINE = {'D': '白虛線', 'W': '白實線', 'WW': '雙白線', 'YY': '雙黃線', 'Y': '黃虛線'}


def load(path): return list(csv.DictReader(open(path, encoding='utf-8-sig', newline=''))) if os.path.exists(path) else []
def store(path, head, R):
    os.makedirs(DIR, exist_ok=True)
    with open(path, 'w', encoding='utf-8-sig', newline='') as f: w = csv.DictWriter(f, head, lineterminator='\n'); w.writeheader(); w.writerows(R)
def module(name):
    s = importlib.util.spec_from_file_location(name.replace('-', '_'), os.path.join(HERE, name + '.py')); m = importlib.util.module_from_spec(s); s.loader.exec_module(m); return m
def metres(a, b): return math.hypot((a[0] - b[0]) * 111320 * math.cos(math.radians(a[1])), (a[1] - b[1]) * 110574)


def pair(old, new, cost):
    """old index -> new index, cheapest first, each used once; cost gives None where the two cannot be the same thing"""
    C = sorted((c, i, j) for i, o in enumerate(old) for j, n in enumerate(new) if (c := cost(o, n)) is not None); P, used = {}, set()
    for c, i, j in C:
        if i not in P and j not in used: P[i] = j; used.add(j)
    return P


# ---- the city's records ---------------------------------------------------------------------------------------------
class Tile:
    def __init__(self, key):
        self.path = os.path.join(ATTR, key + '.json'); self.d = json.load(open(self.path, encoding='utf-8')); self.o = [int(v) * 10000 for v in key.split('_')]
        self.at = {v: i for i, v in enumerate(self.d['s'])}
    def text(self, i): return self.d['s'][i] if i >= 0 else ''
    def put(self, v):
        if v not in self.at: self.at[v] = len(self.d['s']); self.d['s'].append(v)
        return self.at[v]
    def save(self):
        """drop the strings that nothing uses any more"""
        s, at = [], {}
        for f in self.d['f']:
            for n, i in enumerate(f[3]):
                if i < 0: continue
                v = self.d['s'][i]
                if v not in at: at[v] = len(s); s.append(v)
                f[3][n] = at[v]
        self.d['s'] = s
        open(self.path, 'w', encoding='utf-8').write(json.dumps(self.d, ensure_ascii=False, separators=(',', ':')))


def records(index):
    """(tile, record, kind, (lng, lat), {field: value}) of every record"""
    for k in index['keys']:
        t = Tile(k)
        for f in t.d['f']:
            kd = index['kinds'][f[0]]
            yield t, f, kd['id'], ((t.o[0] + f[2][0]) / 1e6, (t.o[1] + f[2][1]) / 1e6), dict(zip(kd['fields'], map(t.text, f[3])))


def city():
    ip = os.path.join(ATTR, 'index.json'); index = json.load(open(ip, encoding='utf-8'))
    if all('code' in k for k in index['kinds']): print('taipei-attr: numbered already'); return
    REG = load(CITY); byk = collections.defaultdict(list)
    for r in REG: byk[r['類別']].append(r)
    R = [(t, f, k, p, v) for t, f, k, p, v in records(index)]; num = [None] * len(R); name = {k['id']: k['name'] for k in index['kinds']}
    what = lambda v: '｜'.join(' '.join(x.split()) for l, x in v.items() if x and l not in ('編號', '資料更新', '時制計畫'))
    pos = lambda r: (float(r['經度']), float(r['緯度']))
    row = lambda n, i: {'編號': n, '類別': name[R[i][2]], '內容': what(R[i][4]), '緯度': f'{R[i][3][1]:.6f}', '經度': f'{R[i][3][0]:.6f}', '狀態': ON}
    made = collections.Counter()

    def settle(old, idx, fresh):
        """give idx (records) the numbers of old (rows) that are the same things, and fresh() to the rest"""
        def cost(o, i):
            d = metres(pos(o), R[i][3]); same = o['內容'] == what(R[i][4])
            return d if same and d <= SAME else 1000 + d if d <= NEAR else None
        P = pair(old, idx, cost); got = set(P.values())
        for a, o in enumerate(old):
            if a in P: num[idx[P[a]]] = o['編號']; o.update(row(o['編號'], idx[P[a]]))
            else: o['狀態'] = OFF
        for j, i in enumerate(idx):
            if j in got: continue
            num[i] = fresh(i); r = row(num[i], i); REG.append(r); old.append(r); made[R[i][2]] += 1

    group = collections.defaultdict(list)
    for i, (t, f, k, p, v) in enumerate(R): group[k, v['編號'] if k not in ('sg', 'ts') else ''].append(i)
    # signs: all of them against all the numbers given so far, tile by tile
    S = group.pop(('ts', ''), []); old = byk[name['ts']]; last = max([int(r['編號'][3:]) for r in old] or [0]); cell = lambda p: (int(p[0] * 1000), int(p[1] * 1000))
    near = collections.defaultdict(list); C = []
    for a, o in enumerate(old): near[cell(pos(o))].append(a)
    for i in S:
        x, y = cell(R[i][3])
        for a in (a for dx in (-1, 0, 1) for dy in (-1, 0, 1) for a in near.get((x + dx, y + dy), ())):
            d = metres(pos(old[a]), R[i][3]); same = old[a]['內容'] == what(R[i][4])
            if d <= (SAME if same else NEAR): C.append((d if same else 1000 + d, a, i))
    P, used = {}, set()
    for c, a, i in sorted(C):
        if a not in used and i not in P: P[i] = a; used.add(a)
    for a, o in enumerate(old):
        if a not in used: o['狀態'] = OFF
    for i in S:
        if i in P: o = old[P[i]]; num[i] = o['編號']; o.update(row(num[i], i))
        else: last += 1; num[i] = f'TS-{last:04d}'; REG.append(row(num[i], i)); made['ts'] += 1
    # signalled junctions: the number it was given first stays, also when the other one turns up later
    S = group.pop(('sg', ''), []); old = byk[name['sg']]; taken = {o['編號'] for o in old}
    own = lambda i: [f'SG-{R[i][4][l]}' for l in ('流水號', '路口編號') if R[i][4][l]]
    def cost(o, i):
        d = metres(pos(o), R[i][3]); return d if o['編號'] in own(i) and d <= 200 else 1000 + d if d <= SAME else None
    P = {j: a for a, j in pair(old, S, cost).items()} if old else {}
    for a, o in enumerate(old):
        if a not in P.values(): o['狀態'] = OFF
    for j, i in enumerate(S):
        if j in P: num[i] = old[P[j]]['編號']; old[P[j]].update(row(num[i], i)); continue
        b = own(i)[0]; n, c = b, 2
        while n in taken: n = f'{b}-{c}'; c += 1
        taken.add(n); num[i] = n; REG.append(row(n, i)); made['sg'] += 1
    # the rest go by the city's number; only those it uses more than once are listed
    shared = collections.defaultdict(list)
    for r in REG:
        q = r['編號'].split('-')
        if q[0] not in ('TS', 'SG'): shared[q[0], q[1]].append(r)
    for (k, no), idx in group.items():
        if not no: sys.exit(f'{name[k]} without a number at {R[idx[0]][3]}')
        b = f'{CODE[k]}-{no}'; old = shared.pop((CODE[k], no), [])
        if len(idx) == 1 and not old: num[idx[0]] = b; continue
        def fresh(i, b=b, old=old):
            n = max([int(q[2]) if len(q := r['編號'].split('-')) > 2 else 1 for r in old] or [0]) + 1; return b if n == 1 else f'{b}-{n}'
        settle(old, idx, fresh)
    for v in shared.values():
        for r in v: r['狀態'] = OFF
    if None in num or len(set(num)) != len(num): sys.exit('a number is missing or given twice')

    at = {}
    for (t, f, k, p, v), n in zip(R, num):
        if k in ('sg', 'ts'): f[3].insert(0, t.put(n))
        else: f[3][0] = t.put(n)
        if k == 'xw': at[v['編號'], round(p[0] * 1e6), round(p[1] * 1e6)] = n
    for k in index['kinds']:
        k['code'] = CODE[k['id']]
        if k['id'] in ('sg', 'ts'): k['fields'].insert(0, '編號')
    if os.path.exists(F4):
        d = json.load(open(F4, encoding='utf-8'))
        for r in d['refs']:
            n = at.get((r.get('no'), *r['ll']))
            if n: r['no'] = n; r['label'] = n
        json.dump(d, open(F4, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
    for t in {id(r[0]): r[0] for r in R}.values(): t.save()
    json.dump(index, open(ip, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
    order = {c: i for i, c in enumerate(('TS', 'SG', 'RY', 'LP', 'XW', 'WK', 'PK'))}
    REG.sort(key=lambda r: (order[r['編號'][:2]], [(0, int(q), '') if q.isdigit() else (1, 0, q) for q in r['編號'].split('-')[1:]]))
    store(CITY, CITY_H, REG)
    print(f"taipei-attr: {len(num)} records numbered; new in {os.path.basename(CITY)}: {dict(made)}; 停用 {sum(r['狀態'] == OFF for r in REG)}")


# ---- the marks on the ways into the junctions -------------------------------------------------------------------------
def readings():
    m = module('taipei-marks'); R = {}
    for f in sorted(glob.glob(os.path.join(SV, 'readings', '*.txt'))):
        r, e = m.parse(open(f, encoding='utf-8').read()); R.update(r)
        if e: sys.exit('\n'.join(e))
    return {i: r for i, r in R.items() if r.get('n')}


def marks(r, left):
    """(type, lane as text, lane as a number, content, metres from the stop line or None) of each mark of a reading"""
    n = r['n']; M = []; span = lambda a, b: (str(a) if a == b else f'{a}-{b}', (a + b) / 2); z = r.get('z', [])
    if 's' in r: M.append(('SL', *span(1, n), '停止線', 0))
    for j, a in enumerate(r['a'], 1):
        if a == '-': continue
        back = min([0] + [min(q[3], q[4]) for q in z if q[0] == 'MB' and q[1] <= j <= q[2]])
        for s in (r.get('pl') or {}).get(str(j)) or r.get('p') or [back - 1 if back else -4]: M.append(('AR', *span(j, j), a, s))
    for i, d in enumerate(r['d']):
        # the line across the middle belongs to both ways: it is counted once, with the way that comes first
        if d in LINE and (i or left): M.append(('LL', f'{i}|{i + 1}' if 0 < i < n else '左緣' if not i else '右緣', i + .5, LINE[d], None))
    for k, a, b, s0, s1 in z: M.append((k, *span(a, b), KINDS[k], s0))
    for k, j, s in r.get('i', []): M.append(('SY', f'{j:g}', j, SIGN[k], s))
    for a, b, t, s, _ in r.get('t', []): M.append(('TX', *span(a, b), t, s))
    return M


def entry():
    T = {t['id']: t for f in glob.glob(os.path.join(SV, '*區.json')) for t in json.load(open(f, encoding='utf-8'))}
    R = readings(); REG = load(ENTRY); by = collections.defaultdict(list); new = gone = 0; middle = {}
    for r in REG: by[r['進入側']].append(r)
    for i in sorted(R):
        if R[i]['d'][0] in LINE: middle.setdefault(T[i]['key'], i)
    out = []
    for i in sorted(set(R) | set(by)):
        old = by.get(i, []); M = []
        if i in R:
            t = T[i]; h = math.radians(t['heading']); n = R[i]['n']; w = 3.2
            for k, lane, j, what, s in marks(R[i], middle.get(t['key']) == i):
                a, c = 35 + (-15 if s is None else s), (j - (n + 1) / 2) * w      # the camera is 35 m back, in the middle of the way
                la = t['cam'][1] + (a * math.cos(h) - c * math.sin(h)) / 110574
                lo = t['cam'][0] + (a * math.sin(h) + c * math.cos(h)) / (111320 * math.cos(math.radians(la)))
                M.append({'進入側': i, '類型': KINDS[k], '車道': lane, '內容': what, '離停止線': '' if s is None else f'{s:g}', '緯度': f'{la:.6f}', '經度': f'{lo:.6f}', '狀態': ON})
        def cost(o, m):
            if o['類型'] != m['類型']: return None
            gap = 0 if o['車道'] == m['車道'] else 1 + metres((float(o['經度']), float(o['緯度'])), (float(m['經度']), float(m['緯度']))) / 10
            return (o['狀態'] == OFF) * 1000 + (o['內容'] != m['內容']) * 100 + gap * 10 + abs(float(o['離停止線'] or 0) - float(m['離停止線'] or 0)) / 10
        P = pair(old, M, cost); got = set(P.values()); used = collections.Counter()
        code = {v: k for k, v in KINDS.items()}
        for a, o in enumerate(old):
            used[o['類型']] = max(used[o['類型']], int(o['編號'].rsplit('-', 1)[1][2:]))
            if a in P: o.update(M[P[a]])
            else: gone += o['狀態'] == ON; o['狀態'] = OFF
        for j, m in enumerate(M):
            if j in got: continue
            used[m['類型']] += 1; m['編號'] = f"{i}-{code[m['類型']]}{used[m['類型']]:02d}"; old.append(m); new += 1
        out += sorted(old, key=lambda r: (list(KINDS.values()).index(r['類型']), r['編號']))
    store(ENTRY, ENTRY_H, out)
    print(f"{os.path.basename(ENTRY)}: {sum(r['狀態'] == ON for r in out)} marks on {len(R)} ways, {new} new, {gone} 停用 this time")


# ---- all of them together -----------------------------------------------------------------------------------------------
def everything():
    """(number, kind, content, lat, lng, state)"""
    index = json.load(open(os.path.join(ATTR, 'index.json'), encoding='utf-8')); name = {k['id']: k['name'] for k in index['kinds']}
    for t, f, k, p, v in records(index): yield v.get('編號', ''), name[k], '｜'.join(' '.join(x.split()) for l, x in v.items() if x and l != '編號'), f'{p[1]:.6f}', f'{p[0]:.6f}', ON
    for r in load(os.path.join(SV, '路口標線清單.csv')): yield r['編號'], r['類型'], r['內容'], r['緯度'], r['經度'], ON
    for r in load(ENTRY): yield r['編號'], r['類型'], f"車道 {r['車道']}｜{r['內容']}", r['緯度'], r['經度'], r['狀態']
    for r in load(CITY):
        if r['狀態'] == OFF: yield r['編號'], r['類別'], r['內容'], r['緯度'], r['經度'], OFF


def check():
    n, E, seen = collections.Counter(), [], set()
    for r in everything():
        if not r[0]: E.append(f'no number: {r}')
        elif r[0] in seen: E.append(f'{r[0]} used twice')
        seen.add(r[0]); n[r[1], r[5]] += 1
    live = {r[0] for r in everything() if r[5] == ON}
    E += [f"{r['編號']} is in {os.path.basename(CITY)} but not in the data" for r in load(CITY) if r['狀態'] == ON and r['編號'] not in live]
    for (k, s), c in sorted(n.items(), key=lambda x: -x[1]): print(f'{c:>8}  {k}' + (f'（{OFF}）' if s == OFF else ''))
    print(f'{len(seen):>8}  numbers'); print('\n'.join(E[:20]) or 'ok'); return 1 if E else 0


def main():
    a = sys.argv[1:]
    if a == ['city']: city()
    elif a == ['entry']: entry()
    elif a == ['check']: sys.exit(check())
    elif len(a) == 2 and a[0] == 'find':
        R = [r for r in everything() if r[0] == a[1]]; print('\n'.join('｜'.join(r) for r in R) or f'no such number: {a[1]}'); sys.exit(not R)
    else: sys.exit(__doc__)


if __name__ == '__main__': main()

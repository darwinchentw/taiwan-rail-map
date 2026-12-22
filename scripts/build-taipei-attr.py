#!/usr/bin/env python3
"""Attributes of Taipei's road furniture for the 道路設施管理 mode -> docs/data/taipei-attr and docs/data/audit/facility.json
(run by hand with the same FOLDER as build-taipei.py, after it).

  pip install pyshp pyproj shapely
  python3 scripts/build-taipei-attr.py FOLDER

The map tiles (docs/data/taipei) keep only shapes. This writes, per 0.01° tile, each source record's outline, line or
point with the fields listed in KINDS below, so the page can show a record's attributes where it is clicked; the page
loads these only in the facility mode at street level. Shapes are read exactly as build-taipei.py reads them.

Only the fields named in KINDS are written. The sources also hold names of staff, petitioners and councillors,
addresses, and petition records (editby, pkpern, pkaply, pkadrs, pkgoup, rpfrom, rparea, rplocation, rpdate, memo …):
none of those is ever copied.

At the end scripts/taipei-ids.py gives every record its own number (編號: XW-44819, TS-0001 …), in place of the city's bare one.
Its list data/taipei-ids/市府設施編號.csv keeps the numbers the same from one build to the next: commit it with the tiles.

Tile format (integers are 1e-6 degrees): {"s": [strings], "f": [[kind, shape, coords, values]]}
  kind     index into index.json "kinds"
  shape    0 point, 1 line, 2 polygon; coords: first point from the tile's south-west corner, then deltas
  values   one per field of the kind, index into "s" (-1 empty)

facility.json: F4, each crosswalk (as drawn on the map, repeats removed) with its 設置日期 (rddate), in the parking
audit's item format (see scripts/build-audit.py): [id, 'F4', age class, kind, lon, lat, outline, age days, ref, 0].
"""
import sys, os, re, glob, json, math, shutil, collections, csv, datetime, hashlib
import shapefile
from pyproj import Transformer
from shapely.geometry import shape
from shapely.strtree import STRtree

SRC = sys.argv[1]
HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'docs', 'data', 'taipei-attr'); AUDIT = os.path.join(HERE, '..', 'docs', 'data', 'audit')
TILE, K = 0.01, 1e6
LL = Transformer.from_crs(3826, 4326, always_xy=True).transform
find = lambda p: sorted(glob.glob(os.path.join(SRC, '**', p), recursive=True))
read = lambda f: [(x.shape, x.record.as_dict()) for x in shapefile.Reader(f, encoding='utf-8').iterShapeRecords()]
geom = lambda s: shape(s.__geo_interface__).buffer(0)
key_ll = lambda a, b: f'{math.floor(a / TILE)}_{math.floor(b / TILE)}'
TODAY = datetime.date.today()

XW_KIND = {'08': 0, 'A8': 0, '18': 1, 'B8': 1, '09': 2, 'A9': 2}
LICODE = {'08': '枕木紋（間隔 40 cm）', 'A8': '枕木紋（間隔 40 cm）', '18': '枕木紋（間隔 80 cm）', 'B8': '枕木紋（間隔 80 cm）',
          '09': '斑馬紋', 'A9': '斑馬紋', '21': '標線型人行道'}

def roc(v):
    """'104/10/28' (民國) or '2015-10-28' -> '2015-10-28'; anything else as it is."""
    v = str(v or '').strip()
    if v in ('', 'None', '0'): return ''
    m = re.fullmatch(r'(\d{2,3})[/.-](\d{1,2})[/.-](\d{1,2})', v)
    if m: return f'{int(m[1]) + 1911:04d}-{int(m[2]):02d}-{int(m[3]):02d}'
    return v[:10]
def day(v):
    try: d = datetime.date.fromisoformat(roc(v))
    except ValueError: return None
    return d if d.year >= 1950 else None     # 1899-12-30 is a spreadsheet's empty date, not a real one
num = lambda v: str(v).strip() if str(v).strip() not in ('', 'None', '0', '0.0') else ''
metres = lambda v: (f'{float(v):g} m' if num(v) else '')

# kind: (name, [(label, value from record)])
KINDS = {
    'xw': ('斑馬線', [('編號', lambda r: r['keyid']), ('種類', lambda r: LICODE.get(r['licode'], r['licode'])), ('設置日期', lambda r: day(r['rddate']) and roc(r['rddate'])),
                     ('路口碼', lambda r: num(r['rditcd'])), ('路段碼', lambda r: r['rdcode']), ('長', lambda r: metres(r['rdlblg'])), ('寬', lambda r: metres(r['rdlbwt'])),
                     ('工程', lambda r: r['proj_name']), ('工程編號', lambda r: r['proj_no']), ('資料更新', lambda r: roc(r['edittime']))]),
    'wk': ('標線型人行道', [('編號', lambda r: r['keyid']), ('設置日期', lambda r: roc(r['rddate'])), ('路段碼', lambda r: r['rdcode']),
                       ('狀態碼', lambda r: r['walkerstat']), ('工程', lambda r: r['proj_name']), ('資料更新', lambda r: roc(r['edittime']))]),
    'ry': ('紅黃線', [('編號', lambda r: r['keyid']), ('種類', lambda r: {'01': '紅線（禁止臨時停車）', '02': '黃線（禁止停車）'}[r['patype']]),
                    ('劃設日期', lambda r: roc(r['padate'])), ('長度', lambda r: metres(r['parlen'])), ('路口碼', lambda r: num(r['rditcd'])),
                    ('路段碼', lambda r: r['rdcode']), ('資料更新', lambda r: roc(r['edittime']))]),
    'pk': ('停車格', [('編號', lambda r: r['keyid']), ('格位編號', lambda r: num(r['pkid'])), ('車種', lambda r: r['pktype1']), ('格數', lambda r: num(r['pknum'])),
                    ('路名', lambda r: r['roadname'] or r['pkroad']), ('行政區', lambda r: r['area_name']), ('里', lambda r: r['village_na']),
                    ('設置日期', lambda r: roc(r['pkdate'])), ('劃設', lambda r: r['pkchk']), ('費率', lambda r: r['pkrate']), ('收費時段', lambda r: r['pktime']),
                    ('路段碼', lambda r: r['rdcode']), ('資料更新', lambda r: roc(r['edittime']))]),
    'sg': ('號誌路口', [('路口', lambda r: r.get('地點') or r.get('路口名稱', '')), ('行政區', lambda r: r.get('行政區', '')), ('流水號', lambda r: r.get('流水號', '')),
                     ('路口編號', lambda r: r.get('icid', '')), ('設備編號', lambda r: r.get('設備編號', '')), ('時制群組', lambda r: r.get('群組', '')),
                     ('時制計畫', lambda r: r.get('url', ''))]),
    'lp': ('路燈', [('編號', lambda r: r['SerialNumber']), ('行政區', lambda r: r['Dist']), ('燈數', lambda r: r['Quantity']), ('燈具', lambda r: r['LightKind1']),
                  ('瓦數', lambda r: f"{r['LightWatt1']} W" if num(r['LightWatt1']) else ''), ('燈高', lambda r: metres(r['LightHeight'])),
                  ('設置年', lambda r: f"民國 {r['LightYear']} 年" if num(r['LightYear']) else ''), ('資料更新', lambda r: r['UpdDate'][:10])]),
    'ts': ('交通標誌', [('路口', lambda r: r['路口名稱']), ('方向', lambda r: r.get('方向', '')), ('型式', lambda r: r['標誌型式']),
                      ('內容', lambda r: PUA.sub('', r['標誌內容']).strip()), ('附牌', lambda r: r.get('附牌', '')), ('標誌代碼', lambda r: r.get('SignKind', '')),
                      ('圖示名稱', lambda r: r.get('圖示名稱', ''))]),
}
PUA = re.compile('[-]')
ORDER = list(KINDS)

# Some free-text fields hold names anyway (a 承辦人 typed into 劃設 or 費率, "新設-○○○議員"). Every value written is
# checked: it is dropped if it names a role or contains a name found in the sources' staff and applicant fields, and
# 費率, 收費時段 and 劃設 keep only values that look like a rate, a time or one of the usual entries.
ROLE = re.compile('議員|里長|委員|市長|先生|小姐|女士|陳情|長官|立委')
PLACE = re.compile('[街路段巷弄區里號組隊處科室]$')
STAFF = set()
def staff_from(f, fields):
    for r in shapefile.Reader(f, encoding='utf-8').records():
        d = r.as_dict()
        for k in fields:
            v = str(d.get(k) or '').strip()
            if 3 <= len(v) <= 4 and not PLACE.search(v) and not re.search(r'[\dA-Za-z/]', v): STAFF.add(v)
for pat, fields in (('grapline_*.shp', ('editby',)), ('noparkin_*.shp', ('editby',)), ('park01_*.shp', ('editby', 'pkpern', 'pkaply', 'pkadrs', 'pkgoup', 'pkwork'))):
    for f in find(pat)[-1:]: staff_from(f, fields)
STAFF -= {'駐點人員'}
RATE = re.compile(r'^[0-9０-９元計次/小時每分鐘半免費~～:：\-\s,.、()（）]+$')
TIME = re.compile(r'^[0-9０-９:：~～\-、,\s()（）時分至日假週一二三四五六平例外上下午晚間全天]+$')
USUAL = {}
def clean(label, v):
    if ROLE.search(v) or any(n in v for n in STAFF): return ''
    if label == '費率' and not RATE.match(v): return ''
    if label == '收費時段' and not TIME.match(v): return ''
    if label == '劃設' and v not in USUAL.get('劃設', ()): return ''
    return v
tiles = collections.defaultdict(lambda: {'s': [], 'f': [], '_s': {}})
cnt = collections.Counter()

def put(kind, shp, pts, rec):
    """pts in lng/lat; the record goes to the tile of its first point (crosswalks, bays: the centre)"""
    k = key_ll(*pts[0]); t = tiles[k]; a, b = map(int, k.split('_')); px, py = round(a * TILE * K), round(b * TILE * K); co = []
    for x, y in pts: X, Y = round(x * K), round(y * K); co += [X - px, Y - py]; px, py = X, Y
    vals = []
    for label, f in KINDS[kind][1]:
        try: v = clean(label, str(f(rec) or '').strip())
        except (KeyError, ValueError, TypeError): v = ''
        if v in ('', 'None'): vals.append(-1); continue
        if v not in t['_s']: t['_s'][v] = len(t['s']); t['s'].append(v)
        vals.append(t['_s'][v])
    t['f'].append([ORDER.index(kind), shp, co, vals]); cnt[kind] += 1

def ring_ll(g, tol): return [LL(x, y) for x, y in g.simplify(tol).exterior.coords[:-1]]

# Crosswalks and painted walkways: the newest grapline_YYYYMMDDHHMM.shp, repeats removed as in build-taipei.py
F4 = []
dated = [f for f in find('grapline_*.shp') if len(os.path.basename(f)) > 20]
if find('grapline_*.shp'):
    CW = []
    for f in (dated[-1:] or find('grapline_*.shp')):
        for s, r in read(f):
            code = r['licode']; g = geom(s)
            if g.is_empty or g.area < 3 or (code != '21' and code not in XW_KIND): continue
            if hasattr(g, 'geoms'): g = max(g.geoms, key=lambda p: p.area)
            if code == '21':
                p = g.representative_point(); pts = ring_ll(g, .08); put('wk', 2, [LL(p.x, p.y)] + pts, r); continue
            CW.append((g, r, str(r.get('edittime') or '')))
    CW.sort(key=lambda c: c[2], reverse=True)
    T = STRtree([c[0] for c in CW]); drop = set()
    for i, (g, *_) in enumerate(CW):
        if i in drop: continue
        for j in T.query(g):
            if j > i and g.intersection(CW[j][0]).area > .6 * min(g.area, CW[j][0].area): drop.add(j)
    for i, (g, r, _) in enumerate(CW):
        if i in drop: continue
        c = g.centroid; cl = LL(c.x, c.y); pts = ring_ll(g, .15)
        put('xw', 2, [cl] + pts, r)
        d = day(r['rddate']); age = (TODAY - d).days if d else -1
        cls = 4 if age < 0 else 0 if age >= 20 * 365.25 else 1 if age >= 10 * 365.25 else 2 if age >= 5 * 365.25 else 3
        lo, la = round(cl[0] * K), round(cl[1] * K); dl = []; qx, qy = lo, la
        for x, y in pts: X, Y = round(x * K), round(y * K); dl += [X - qx, Y - qy]; qx, qy = X, Y
        ref = {'k': 'xw', 'll': [lo, la], 'label': f"編號 {r['keyid']}", 'no': str(r['keyid']), 'date': roc(r['rddate']) if d else ''}
        F4.append([hashlib.sha1(f"F4|{r['keyid']}|{lo}|{la}".encode()).hexdigest()[:10], 'F4', cls, XW_KIND[r['licode']], lo, la, dl, max(age, 0), ref, 0])

# Red and yellow lines: each record's parts, as the map draws them
if find('noparkin_*.shp'):
    for s, r in read(find('noparkin_*.shp')[0]):
        if r['patype'] not in ('01', '02') or len(s.points) < 2: continue
        ends = list(s.parts) + [len(s.points)]
        for a, b in zip(ends, ends[1:]):
            if b - a < 2: continue
            from shapely.geometry import LineString
            l = LineString(s.points[a:b]).simplify(.08)
            if l.length < .5: continue
            m = l.interpolate(.5, normalized=True); put('ry', 1, [LL(m.x, m.y)] + [LL(x, y) for x, y in l.coords], r)

# Parking bays: one record (a bay, or a strip of pknum bays) as its outline
if find('park01_*.shp'):
    PK = read(find('park01_*.shp')[-1])
    USUAL['劃設'] = {v for v, n in collections.Counter(str(r['pkchk'] or '').strip() for _, r in PK).items() if n >= 100 and v}
    for s, r in PK:
        if len(s.points) < 4: continue
        g = geom(s)
        if g.is_empty or g.area < .5: continue
        if hasattr(g, 'geoms'): g = max(g.geoms, key=lambda p: p.area)
        c = g.centroid; put('pk', 2, [LL(c.x, c.y)] + ring_ll(g, .05), r)

def table(f):
    b = open(f, 'rb').read()
    for e in ('utf-8-sig', 'cp950', 'big5'):
        try: t = b.decode(e); break
        except UnicodeDecodeError: continue
    head = t.split('\n', 1)[0]
    R = list(csv.reader(t.splitlines(), delimiter='\t' if head.count('\t') > head.count(',') else ','))
    h = [c.strip() for c in R[0]]; return [dict(zip(h, [c.strip() for c in r])) for r in R[1:] if len(r) >= len(h) - 1]
CSV = [(f, table(f)) for f in find('*.csv')]
fnum = lambda v: float(v) if v not in (None, '') else None

# Signalled junctions: the same points as build-taipei.py, each with its 號誌位置 row and the nearest timing-plan row
G = [r for f, rows in CSV if rows and 'WGS經度座標' in rows[0] for r in rows]
TP = [r for f, rows in CSV if rows and 'icid' in rows[0] and '經度' in rows[0] for r in rows]
ok = lambda a, b: a and b and 121 < a < 122.2 and 24.5 < b < 25.5
def tp_pos(r):
    v = [float(c) for c in r.values() if c and re.fullmatch(r'12[01]\.\d+|2[45]\.\d+', c)]
    return (v[0], v[1]) if len(v) >= 2 and ok(v[0], v[1]) else None
def tp_rec(r):
    url = next((c for c in r.values() if c and c.startswith('http')), '')
    return {'路口名稱': r.get('路口名稱', ''), 'icid': r.get('icid', ''), '設備編號': r.get('設備編號', ''), '群組': r.get('群組', ''), 'url': url}
TPP = [(tp_pos(r), r) for r in TP if not any('測試' in c for c in r.values() if c)]
TPP = [(p, r) for p, r in TPP if p]
near = lambda a, b, p: math.hypot((a - p[0]) * 101000, (b - p[1]) * 111000)
pts = []
for r in G:
    a, b = fnum(r['WGS經度座標']), fnum(r['WGS緯度座標'])
    if ok(a, b): pts.append((a, b, dict(r)))
for a, b, r in pts:
    best = min(TPP, key=lambda q: near(a, b, q[0]), default=None)
    if best and near(a, b, best[0]) < 30: r.update(tp_rec(best[1]))
for p, r in TPP:   # junctions only in the timing-plan list, as build-taipei.py adds them
    if not any(near(p[0], p[1], (a, b)) < 30 for a, b, _ in pts): pts.append((p[0], p[1], tp_rec(r)))
for a, b, r in pts: put('sg', 0, [(a, b)], r)

# Street lamps
for r in (r for f, rows in CSV if rows and 'LightHeight' in rows[0] for r in rows):
    x, y = fnum(r['TWD97X']), fnum(r['TWD97Y'])
    if x and y and x > 2e5: put('lp', 0, [LL(x, y)], r)

# Traffic signs
for r in (r for f, rows in CSV if rows and '標誌內容' in rows[0] and ('經度座標X-WGS84' in rows[0] or '座標X-TWD97' in rows[0]) for r in rows):
    a, b = fnum(r.get('經度座標X-WGS84')), fnum(r.get('緯度座標Y-WGS84'))
    if not a or not b:
        X_, Y_ = fnum(r.get('座標X-TWD97')), fnum(r.get('座標Y-TWD97'))
        if not X_ or not Y_: continue
        a, b = LL(X_, Y_)
    put('ts', 0, [(a, b)], r)

shutil.rmtree(OUT, ignore_errors=True); os.makedirs(OUT); size = 0
for k, t in tiles.items():
    j = json.dumps({'s': t['s'], 'f': t['f']}, ensure_ascii=False, separators=(',', ':')); size += len(j.encode())
    open(os.path.join(OUT, k + '.json'), 'w', encoding='utf-8').write(j)
json.dump({'tile': TILE, 'scale': K, 'built': TODAY.isoformat(), 'keys': sorted(tiles),
           'kinds': [{'id': k, 'name': KINDS[k][0], 'fields': [l for l, _ in KINDS[k][1]]} for k in ORDER]},
          open(os.path.join(OUT, 'index.json'), 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))

# F4
F4.sort(key=lambda f: (f[2], -f[7], f[0]))
used = []; idx = {}
for f in F4:
    s = json.dumps(f[8], ensure_ascii=False, sort_keys=True)
    if s not in idx: idx[s] = len(used); used.append(f[8])
    f[8] = idx[s]
os.makedirs(AUDIT, exist_ok=True)
json.dump({'built': datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8))).strftime('%Y-%m-%d %H:%M'),
           'sources': {'crosswalks': {'name': '臺北市標線型人行道（含行穿線）', 'by': '臺北市交通管制工程處', 'file': os.path.basename((dated or find('grapline_*.shp'))[-1])}},
           'cats': ['枕木紋 40', '枕木紋 80', '斑馬紋'], 'refs': used, 'items': F4},
          open(os.path.join(AUDIT, 'facility.json'), 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
import subprocess; subprocess.run([sys.executable, os.path.join(HERE, 'taipei-ids.py'), 'city'], check=True)   # one number per record
ac = collections.Counter(f[2] for f in F4)
print(f"劃設 kept: {sorted(USUAL.get('劃設', ()))}; staff names screened: {len(STAFF)}")
print(f"{dict(cnt)}; {len(tiles)} tiles, {size / 1e6:.1f} MB; F4 crosswalks {len(F4)} by age class {dict(sorted(ac.items()))} "
      f"(0 >=20 y, 1 10-19, 2 5-9, 3 <5, 4 no date); facility.json {os.path.getsize(os.path.join(AUDIT, 'facility.json')) / 1e6:.1f} MB")

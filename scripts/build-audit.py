#!/usr/bin/env python3
"""Parking checks for the management mode -> docs/data/audit (run by hand after build-taipei.py, or when the inputs change).

  pip install shapely pyproj
  python3 scripts/build-audit.py HYDRANTS.xml STOPS.gz
      HYDRANTS.xml  臺北市公共管線圖資_自來水系統消防栓 (工務局, data.gov.tw/dataset/146006), GML in TWD97 (EPSG:3826)
      STOPS.gz      臺北市公車站位資訊 GetStopLocation.gz (公運處, https://tcgbusfs.blob.core.windows.net/blobbus/GetStopLocation.gz)

The parking bays, crosswalks and painted walkways come from the tiles build-taipei.py wrote to docs/data/taipei, so they
are checked at exactly the place the map draws them.

Checks (道路交通安全規則第 111 條第 1 項; findings are leads to look at, not violations: the road authority may set
parking inside these distances itself, and every source here is marked as reference-only by its publisher):
  P1  bay within 5 m of an in-use hydrant          high: the hydrant is inside the bay, or a car / loading / disabled bay
                                                   mid:  a motorcycle bay (written to parking-moto.json, shown on request)
  P2  bay within 10 m of a bus stop                mid:  car / loading / disabled bay; motorcycle bays -> parking-moto.json
  P4  bay painted over a crosswalk                 high (all bay kinds)
      bay painted over a painted walkway           mid:  car / loading / disabled; motorcycle bays -> parking-moto.json
Distances are measured from the hydrant or stop point to the nearest edge of the bay (0 when the point is inside it).
"""
import sys, os, json, math, gzip, glob, hashlib, collections, datetime
import xml.etree.ElementTree as ET
from shapely.geometry import Point, Polygon
from shapely.strtree import STRtree
from pyproj import Transformer

HYD, STOPS = sys.argv[1], sys.argv[2]
HERE = os.path.dirname(os.path.abspath(__file__))
TILES = os.path.join(HERE, '..', 'docs', 'data', 'taipei'); OUT = os.path.join(HERE, '..', 'docs', 'data', 'audit')
IDX = json.load(open(os.path.join(TILES, 'index.json'))); K, TILE = IDX['scale'], IDX['tile']

# Local metres around Taipei (equirectangular; under 0.2 % error across the city, far below the data's own accuracy)
LAT0 = 25.05; KX = 111320 * math.cos(math.radians(LAT0)); KY = 110574
loc = lambda lo, la: ((lo - 121.5) * KX, (la - LAT0) * KY)
back = lambda x, y: (x / KX + 121.5, y / KY + LAT0)

def pts(e, x=0, y=0, i0=0):
    o = []
    for i in range(i0, len(e) - 1, 2): x += e[i]; y += e[i + 1]; o.append((x / K, y / K))
    return o

# Bays, crosswalks and walkways from the tiles (same decoding as decodeCity in docs/roadmarks.js)
BAYS, XW, WK = [], [], []
for f in sorted(glob.glob(os.path.join(TILES, '*_*.json'))):
    key = os.path.basename(f)[:-5]; tx, ty = map(int, key.split('_')); t = json.load(open(f))
    x, y = round(tx * TILE * K), round(ty * TILE * K)
    for it in t.get('p', []):
        x += it[1]; y += it[2]; cx, cy = loc(x / K, y / K)
        if it[0] < 10:
            a = math.radians(it[3] / 10); hl, hw = it[4] / 200, it[5] / 200; u = (math.cos(a), math.sin(a)); v = (-u[1], u[0])
            ring = [(cx + s * hl * u[0] + w * hw * v[0], cy + s * hl * u[1] + w * hw * v[1]) for s, w in ((1, 1), (1, -1), (-1, -1), (-1, 1))]
        else:
            ring = [loc(*p) for p in pts(it, x, y, 3)]
        if len(ring) < 3: continue
        P = Polygon(ring)
        if not P.is_valid: P = P.buffer(0)
        BAYS.append({'cat': it[0] % 10, 'P': P, 'c': (cx, cy), 'll': (x / K, y / K)})
    for kind, ang, e in t.get('c', []):
        r = [loc(*p) for p in pts(e)]
        if len(r) > 2: XW.append(Polygon(r).buffer(0))
    for w, e in t.get('w', []):
        r = [loc(*p) for p in pts(e)]
        if len(r) > 2: WK.append(Polygon(r).buffer(0))
BT = STRtree([b['P'] for b in BAYS])
CAT = ['汽車', '機車', '裝卸／計程車', '身心障礙']

# Hydrants (GML, TWD97)
tr = Transformer.from_crs(3826, 4326, always_xy=True)
NS = {'u': 'https://standards.moi.gov.tw/schema/utilityex', 'gml': 'http://www.opengis.net/gml'}
HY, hcount = [], collections.Counter()
for el in ET.parse(HYD).getroot().iterfind('gml:featureMember/u:UTL_消防栓', NS):
    g = lambda k: (el.findtext('u:' + k, '', NS) or '').strip()
    hcount['all'] += 1
    if g('使用狀態') != '0': hcount['not in use'] += 1; continue
    X, Y = map(float, el.findtext('u:geometry/gml:Point/gml:coordinates', '', NS).split()[:2])
    lo, la = tr.transform(X, Y)
    HY.append({'no': g('消防栓編號'), 'id': g('識別碼'), 'form': g('消防栓型態'), 'ds': g('資料狀態'), 'll': (lo, la), 'p': Point(*loc(lo, la))})

# Bus stops
SJ = json.load(gzip.open(STOPS)); ST = []
for b in SJ['BusInfo']:
    lo, la = float(b['lon']), float(b['lat'])
    ST.append({'name': b['name'], 'addr': b.get('address', ''), 'nid': b.get('nid', ''), 'll': (lo, la), 'p': Point(*loc(lo, la))})

items = {}  # (check, bay index) -> finding; the nearest source point wins
def hit(check, j, tier, dist, ref):
    k = (check, j); o = items.get(k)
    if o is None or dist < o['dist']: items[k] = {'check': check, 'j': j, 'tier': tier, 'dist': dist, 'ref': ref}

for h in HY:
    for j in BT.query(h['p'].buffer(5)):
        b = BAYS[j]; d = b['P'].distance(h['p'])
        if d > 5: continue
        tier = 'high' if d == 0 or b['cat'] != 1 else 'mid'
        hit('P1', j, tier, d, {'k': 'hydrant', 'll': h['ll'], 'label': f"消防栓 {h['no']}", 'no': h['no'], 'id': h['id'], 'form': h['form'], 'ds': h['ds']})
for s in ST:
    for j in BT.query(s['p'].buffer(10)):
        b = BAYS[j]; d = b['P'].distance(s['p'])
        if d <= 10: hit('P2', j, 'mid', d, {'k': 'stop', 'll': s['ll'], 'label': f"公車站 {s['name']}", 'addr': s['addr'], 'nid': s['nid']})
for kind, polys, tier0 in (('crosswalk', XW, 'high'), ('walkway', WK, 'mid')):
    for P in polys:
        for j in BT.query(P):
            b = BAYS[j]; a = b['P'].intersection(P).area
            if a < .5: continue  # touching edges and survey noise
            c = P.centroid; lo, la = back(c.x, c.y)
            o = items.get(('P4', j)); tier = tier0
            if o and o['tier'] == 'high': continue
            items[('P4', j)] = {'check': 'P4', 'j': j, 'tier': tier, 'dist': 0, 'area': a,
                                'ref': {'k': kind, 'll': (lo, la), 'label': '斑馬線／行人穿越道' if kind == 'crosswalk' else '標線型人行道'}}

REFS, RIDX = [], {}
def ref_index(r):
    r = dict(r); r['ll'] = [round(r['ll'][0] * 1e6), round(r['ll'][1] * 1e6)]
    k = json.dumps(r, ensure_ascii=False, sort_keys=True)
    if k not in RIDX: RIDX[k] = len(REFS); REFS.append(r)
    return RIDX[k]

# One finding: [id, check, tier 0 high / 1 mid, bay kind, lon, lat (1e-6 degrees), bay outline as deltas from the
# centre (1e-6 degrees), distance cm, index into refs, overlap area dm2 or 0]
def out(o):
    b = BAYS[o['j']]; lo, la = round(b['ll'][0] * 1e6), round(b['ll'][1] * 1e6)
    ring = [back(*p) for p in list(b['P'].exterior.coords)[:-1]] if b['P'].geom_type == 'Polygon' else []
    d = []; px, py = lo, la
    for x, y in ring: X, Y = round(x * 1e6), round(y * 1e6); d += [X - px, Y - py]; px, py = X, Y
    sid = hashlib.sha1(f"{o['check']}|{lo}|{la}".encode()).hexdigest()[:10]
    return [sid, o['check'], 0 if o['tier'] == 'high' else 1, b['cat'], lo, la, d, round(o['dist'] * 100), ref_index(o['ref']), round(o.get('area', 0) * 100)]

main, moto = [], []
for o in items.values():
    moto_only = BAYS[o['j']]['cat'] == 1 and o['tier'] != 'high'
    (moto if moto_only else main).append(out(o))
for L in (main, moto): L.sort(key=lambda f: (f[1], f[2], f[7], -f[9], f[0]))

meta = {
    'built': datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8))).strftime('%Y-%m-%d %H:%M'),
    'sources': {
        'hydrants': {'name': '臺北市公共管線圖資_自來水系統消防栓', 'by': '臺北市政府工務局（管理單位：臺北自來水事業處）', 'url': 'https://data.gov.tw/dataset/146006',
                     'count': hcount['all'], 'used': len(HY), 'note': '只計使用狀態為 0 的消防栓；圖資僅供參考，確切位置以管線機構為準'},
        'stops': {'name': '臺北市公車站位資訊', 'by': '臺北市公共運輸處', 'url': 'https://tcgbusfs.blob.core.windows.net/blobbus/GetStopLocation.gz',
                  'count': len(ST), 'updated': SJ['EssentialInfo'].get('UpdateTime', '')},
        'bays': {'name': '臺北市路邊停車格位', 'by': '臺北市停車管理工程處', 'url': 'https://data.gov.tw/dataset/128288', 'count': len(BAYS)},
        'crosswalks': {'name': '臺北市標線型人行道（含行穿線）', 'by': '臺北市交通管制工程處', 'count': len(XW) + len(WK)},
    },
    'cats': CAT,
}
os.makedirs(OUT, exist_ok=True)
for name, L in (('parking', main), ('parking-moto', moto)):
    used = sorted({f[8] for f in L}); remap = {o: n for n, o in enumerate(used)}
    for f in L: f[8] = remap[f[8]]
    json.dump({**meta, 'refs': [REFS[i] for i in used], 'items': L}, open(os.path.join(OUT, name + '.json'), 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
cnt = collections.Counter((f[1], 'high' if f[2] == 0 else 'mid', CAT[f[3]]) for f in main)
print(f"bays {len(BAYS)}, crosswalks {len(XW)}, walkways {len(WK)}, hydrants {len(HY)}/{hcount['all']} in use, stops {len(ST)}")
for k in sorted(cnt): print(' ', *k, cnt[k])
print(f"main {len(main)}, motorcycle-only {len(moto)}; " + ', '.join(f"{n}.json {os.path.getsize(os.path.join(OUT, n + '.json')) / 1e6:.1f} MB" for n in ('parking', 'parking-moto')))

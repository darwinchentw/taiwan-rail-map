#!/usr/bin/env python3
"""Parking checks for the management mode -> docs/data/audit (run by hand after build-taipei.py, or when the inputs change).

  pip install shapely pyproj
  python3 scripts/build-audit.py HYDRANTS.xml STOPS.gz [FOLDER]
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

With FOLDER (the unpacked sources of build-taipei.py: park01_*.shp, noparkin_*.shp, grapline_*.shp, road_pave.shp):
  P5  路段 (路段碼) whose disabled bays fall short of 身心障礙者權益保障法 §56: 2 % of the bays, at least one under 50,
      cars and motorcycles counted apart (身心障礙者專用停車位設置管理辦法 §2)
                                                   high: 50 bays or more; mid: fewer than 50 and none at all
  P6  disabled bays under size: car 3.3 m wide unless parallel to the road (設置規則 §190), motorcycle 2.3 m wide and
      2 m long (管理辦法 §4); parallel = the bay's long side within 30° of its road block's long axis
                                                   high: car under 3.0 m / motorcycle under 2.0 m wide; mid: the rest
  P7  bays crossed by a red or yellow line (more than 1 m of line inside the bay, 20 cm in from its edges)
                                                   high: red (禁止臨時停車, all day); mid: yellow (禁止停車 7-20); a third grade for "bays" over 12 m long
  For P6, F2 and F3 a third grade holds measurements no real bay, lane or walkway has (under 1.2 m, under 2 m a lane,
  under 0.5 m): drawing errors or lane counts that belong to another road, listed last.
and docs/data/audit/facility-checks.json:
  F2  lane width under 市區道路及附屬工程設計規範 2.2.1 for the road's class (OpenStreetMap class: motorway / trunk
      3.25 m, primary / secondary 3.0 m, tertiary 2.8 m), from the lane blocks in docs/data/taipei (part l); the whole
      surveyed width is shared out, so a flag means even that is not enough   high: 0.3 m or more short; mid: less
  F3  painted walkways narrower than 規範 6.1 (1.5 m, or 1.2 m where the road is 12 m wide or less)
                                                   high: under 0.9 m; mid: the rest
  F5  in-use hydrants at the kerb (within 3 m of the surveyed road edge, not out in the carriageway) with no red line
      within 5 m                                   high: within 1 m of the edge; mid: 1-3 m
Every list is a set of leads from the city's data, to be checked on site.
Also writes the hydrants and bus stops drawn in 3D in the parking mode (furniture.json, models/taipei/{hydrant,bus-stop}.glb).
"""
import shutil, sys, os, json, math, gzip, glob, hashlib, collections, datetime
import xml.etree.ElementTree as ET
from shapely.geometry import Point, Polygon
from shapely.strtree import STRtree
from pyproj import Transformer

HYD, STOPS = sys.argv[1], sys.argv[2]; SRC = sys.argv[3] if len(sys.argv) > 3 else None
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

# ---- checks that read the sources themselves (FOLDER) ----
import shapefile
from shapely.geometry import LineString, MultiPoint, shape as gshape
from shapely.ops import unary_union
def item(check, tier, cat, c, ring, raw, ref, area=0, key=''):
    """c, ring in local metres; ref['ll'] in lng/lat"""
    lo, la = (round(v * 1e6) for v in back(*c))
    def enc(R):
        d = []; px, py = lo, la
        for x, y in R:
            X, Y = (round(v * 1e6) for v in back(x, y)); d += [X - px, Y - py]; px, py = X, Y
        return d
    d = [enc(R) for R in ring] if ring and isinstance(ring[0][0], (list, tuple)) else enc(ring)   # several rings: a list of them
    sid = hashlib.sha1(f"{check}|{lo}|{la}|{key}".encode()).hexdigest()[:10]
    return [sid, check, tier, cat, lo, la, d, round(raw), ref_index(ref), round(area * 100)]
def ring_of(g, tol=.1):
    g = g.simplify(tol)
    if g.geom_type != 'Polygon': g = max(getattr(g, 'geoms', [g]), key=lambda q: q.area)
    return list(g.exterior.coords)[:-1]
TW = lambda x, y: loc(*tr.transform(x, y))
def src_read(pat):
    fs = sorted(glob.glob(os.path.join(SRC, '**', pat), recursive=True)) if SRC else []
    dated = [f for f in fs if len(os.path.basename(f)) > 20]
    f = (dated or fs)[-1:] 
    for x in (shapefile.Reader(f[0], encoding='utf-8').iterShapeRecords() if f else []):
        if x.shape.shapeType == 0 or len(x.shape.points) < 2: continue
        yield x.shape, x.record.as_dict()
def local_geom(s_):
    gj = s_.__geo_interface__
    def conv(c):
        if isinstance(c[0], (int, float)): return TW(c[0], c[1])
        return [conv(q) for q in c]
    gj = dict(gj); gj['coordinates'] = conv(gj['coordinates']); return gshape(gj)
FAC = []
if SRC:
    PAVE = []
    for s_, r in src_read('road_pave.shp'):
        if len(s_.points) < 3: continue
        g = local_geom(s_).buffer(0)
        if g.is_empty: continue
        m = list(g.minimum_rotated_rectangle.exterior.coords); e = [(m[1][0] - m[0][0], m[1][1] - m[0][1]), (m[2][0] - m[1][0], m[2][1] - m[1][1])]
        e.sort(key=lambda v: -math.hypot(*v)); ratio = math.hypot(*e[0]) / max(.1, math.hypot(*e[1]))
        PAVE.append({'g': g, 'w': r['WIDTH'] or 0, 'road': r['ROAD'] or '', 'junction': str(r['NFCL_CODE']).endswith('路口'),
                     'axis': math.degrees(math.atan2(e[0][1], e[0][0])) % 180 if ratio > 1.5 else None})
    PT = STRtree([p['g'] for p in PAVE])
    def block(pt, within=10):
        best = None
        for j in PT.query(pt.buffer(within)):
            d = PAVE[j]['g'].distance(pt)
            if d <= within and (best is None or d < best[0] or (d == 0 and PAVE[j]['junction'] is False)): best = (d, PAVE[j])
        return best and best[1]
    adiff = lambda a, b: min(abs(a - b) % 180, 180 - abs(a - b) % 180)

    # P5, P6 from the parking records
    groups = collections.defaultdict(lambda: {'n': [0, 0], 'd': [0, 0], 'pts': [], 'bays': [], 'road': ''}); PKR = []; P5B = {}
    for s_, r in src_read('park01_*.shp'):
        if len(s_.points) < 4: continue
        g = local_geom(s_).buffer(0)
        if g.is_empty or g.area < .5: continue
        if hasattr(g, 'geoms'): g = max(g.geoms, key=lambda q: q.area)
        t, lab = str(r['pktype']), str(r['pktype1'] or '')
        R = g.minimum_rotated_rectangle; m = list(R.exterior.coords)
        e0, e1 = (m[1][0] - m[0][0], m[1][1] - m[0][1]), (m[2][0] - m[1][0], m[2][1] - m[1][1])
        if math.hypot(*e0) < math.hypot(*e1): e0, e1 = e1, e0
        L, W = math.hypot(*e0), math.hypot(*e1)
        if L > 40 or W > 8 or W < .3: continue
        try: n = max(1, int(r['pknum'] or 1))
        except ValueError: n = 1
        l1 = L / n if n > 1 and L / n > .5 else L
        a_, b_ = max(l1, W), min(l1, W)
        dis = t in ('03', '04') or any(w in lab for w in ('身心', '殘障', '博愛', '身障'))
        load = not dis and (t in ('07', '08', '21', '70') or any(w in lab for w in ('裝卸', '卸貨', '計程')))
        ismoto = (t == '04' or '機' in lab) if dis else (a_ < 2.6 and b_ < 1.25)
        if load: continue
        c = g.centroid; code = str(r['rdcode'] or '').strip(); name = str(r['roadname'] or r['pkroad'] or '').strip()
        if code or name: PKR.append((code, name, 1 if ismoto else 0, n, dis, (c.x, c.y), ring_of(g, .05)))
        if dis:
            ang = math.degrees(math.atan2(e0[1], e0[0])) % 180
            if ismoto:
                if b_ >= 2.3 and a_ >= 2.0: continue
                tier = 2 if b_ < 1.2 else 0 if b_ < 2.0 else 1          # under 1.2 m is a drawing error, not a bay
            else:
                bl = block(c, 5)
                if not bl or bl['junction'] or bl['axis'] is None: continue        # no road direction to tell parallel from not
                if adiff(ang, bl['axis']) < 30 or b_ >= 3.3: continue               # parallel bays are exempt
                tier = 2 if b_ < 1.2 else 0 if b_ < 3.0 else 1
            FAC.append(('parking', item('P6', tier, 1 if ismoto else 0, (c.x, c.y), ring_of(g, .05), b_ * 100,
                       {'k': 'bay', 'll': back(c.x, c.y), 'label': f"身障{'機車' if ismoto else '汽車'}格 {r['pkid'] or r['keyid']}", 'w': round(b_, 2), 'l': round(a_, 2),
                        'need': '2.3 × 2.0' if ismoto else '3.3'}, key=str(r['keyid']))))
    # A road section (路段碼) is one car park. Bays with no section code are grouped by road name, and a name is split
    # into separate groups wherever its bays are more than 60 m apart, so one name across the city is not one car park.
    byname = collections.defaultdict(list)
    for code, name, v, n, dis, p, ring in PKR:
        if code: G = groups[code]; G['road'] = G['road'] or name
        else: byname[name].append((v, n, dis, p, ring)); continue
        G['n'][v] += n; G['d'][v] += n if dis else 0; G['pts'].append(p); G['bays'].append((v, dis, p, ring))
    for name, L in byname.items():
        P = [Point(*q[3]) for q in L]; TT = STRtree(P); comp = [-1] * len(L); k = 0
        for i in range(len(L)):
            if comp[i] >= 0: continue
            comp[i] = k; stack = [i]
            while stack:
                a = stack.pop()
                for b in TT.query(P[a].buffer(60)):
                    if comp[b] < 0 and P[a].distance(P[b]) <= 60: comp[b] = k; stack.append(b)
            k += 1
        for (v, n, dis, p, ring), c_ in zip(L, comp):
            G = groups[f'{name}#{c_ + 1}' if k > 1 else name]; G['road'] = name; G['n'][v] += n; G['d'][v] += n if dis else 0; G['pts'].append(p)
            G['bays'].append((v, dis, p, ring))
    for key, G in groups.items():
        for v in (0, 1):
            n, d = G['n'][v], G['d'][v]
            if n == 0: continue
            need = 1 if n < 50 else math.ceil(n * .02)
            if d >= need: continue
            tier = 0 if n >= 50 else 1
            # The section is drawn as its own bays (true outlines, from map tiles at street level); the finding itself is
            # one point, on the bay nearest the middle of the section
            B = [b for b in G['bays'] if b[0] == v]
            mx, my = sum(b[2][0] for b in B) / len(B), sum(b[2][1] for b in B) / len(B)
            c = Point(min((b[2] for b in B), key=lambda q: (q[0] - mx) ** 2 + (q[1] - my) ** 2))
            xs = [x for b in B for x, _ in b[3]]; ys = [y for b in B for _, y in b[3]]
            bb = [round(q * 1e6) for q in (*back(min(xs), min(ys)), *back(max(xs), max(ys)))]
            label = (G['road'] or '路段') + ('' if key == G['road'] else ' ' + key.split('#')[0] if '#' not in key else ' 第 ' + key.split('#')[1] + ' 段')
            it = item('P5', tier, v, (c.x, c.y), [], n,
                      {'k': 'seg', 'll': back(c.x, c.y), 'label': label, 'n': n, 'dis': d, 'need': need, 'bb': bb}, key=f'{key}|{v}')
            FAC.append(('parking', it)); P5B[it[0]] = B

    # P7: bays (as drawn) crossed by red / yellow lines
    LN = []
    for s_, r in src_read('noparkin_*.shp'):
        k = {'01': 0, '02': 1}.get(r['patype'])
        if k is None: continue
        ends = list(s_.parts) + [len(s_.points)]
        for a, b in zip(ends, ends[1:]):
            if b - a >= 2: LN.append((LineString([TW(*p) for p in s_.points[a:b]]), k))
    LT = STRtree([l for l, _ in LN])
    REDS = [l for l, k in LN if k == 0]; RT = STRtree(REDS)
    for j, bay in enumerate(BAYS):
        inner = bay['P'].buffer(-.2)
        if inner.is_empty: continue
        best = None
        for i in LT.query(inner):
            l, k = LN[i]; x = l.intersection(inner); ln = x.length
            if ln >= 1 and (best is None or (k, -ln) < (best[0], -best[1])): best = (k, ln, x)
        if not best: continue
        k, ln, x = best
        R_ = bay['P'].minimum_rotated_rectangle.exterior.coords; big = max(math.dist(R_[0], R_[1]), math.dist(R_[1], R_[2])) > 12
        if big: k = 2                                     # a "bay" over 12 m long is an area outline, not one bay
        m = x.interpolate(.5, normalized=True) if x.geom_type == 'LineString' else x.centroid
        ring = list(bay['P'].exterior.coords)[:-1]
        FAC.append(('parking-moto' if bay['cat'] == 1 else 'parking', item('P7', k, bay['cat'], bay['c'], ring, ln * 100,
                   {'k': 'line', 'll': back(m.x, m.y), 'label': '紅線（禁止臨時停車）' if k == 0 else '黃線（禁止停車）'}, key=str(j))))

    # F2: lanes on the surveyed blocks (docs/data/taipei part l)
    LIM = lambda cls: 3.25 if cls <= 1 else 3.0 if cls <= 3 else 2.8
    for f in sorted(glob.glob(os.path.join(TILES, '*_*.json'))):
        for it in json.load(open(f)).get('l', []):
            cls, flags, lf, lb, wcm = it[:5]; lanes = lf + lb; w = wcm / 100
            if not lanes or not w: continue
            per = w / lanes; th = LIM(cls)
            if per >= th: continue
            line = LineString([loc(*p) for p in pts(it[-1])])
            if line.length < 5: continue
            c = line.interpolate(.5, normalized=True); bl = block(c, 3)
            FAC.append(('facility', item('F2', 2 if per < 2 else 0 if per < th - .3 else 1, 0 if cls <= 1 else 1 if cls <= 3 else 2, (c.x, c.y), ring_of(line.buffer(w / 2, cap_style=2), .5), per * 100,
                       {'k': 'lane', 'll': back(c.x, c.y), 'label': f"{(bl or {}).get('road', '') or '路段'} · {lanes} 車道", 'w': round(w, 1), 'per': round(per, 2), 'th': th})))

    # F3: painted walkways (標線型人行道, licode 21) against the width of their road
    for s_, r in src_read('grapline_*.shp'):
        if r['licode'] != '21' or len(s_.points) < 3: continue
        g = local_geom(s_).buffer(0)
        if g.is_empty or g.area < 2: continue
        if hasattr(g, 'geoms'): g = max(g.geoms, key=lambda q: q.area)
        h = g.length / 2; w = (h - math.sqrt(max(0, h * h - 4 * g.area))) / 2
        c = g.representative_point(); bl = block(c, 6); rw = bl['w'] if bl else 0
        th = 1.2 if rw and rw <= 12 else 1.5
        if w >= th: continue
        FAC.append(('facility', item('F3', 2 if w < .5 else 0 if w < .9 else 1, 0 if rw and rw <= 12 else 1, (c.x, c.y), ring_of(g, .08), w * 100,
                   {'k': 'walk', 'll': back(c.x, c.y), 'label': f"{(bl or {}).get('road', '') or '標線型人行道'} {r['keyid']}", 'w': round(w, 2), 'th': th, 'rw': rw})))

    # F5: hydrants at the kerb with no red line within 5 m (road edge from the surveyed surface, docs/data/taipei part s)
    SURF = []
    for f in sorted(glob.glob(os.path.join(TILES, '*_*.json'))):
        for rings in json.load(open(f)).get('s', []):
            R0 = [[loc(*p) for p in pts(e)] for e in rings]
            if len(R0[0]) > 2: SURF.append(Polygon(R0[0], [h for h in R0[1:] if len(h) > 2]).buffer(0))
    STT = STRtree(SURF)
    for h in HY:
        p = h['p']; near = [SURF[j] for j in STT.query(p.buffer(3))]
        if not near: continue
        inside = any(q.contains(p) for q in near); edge = min(q.boundary.distance(p) for q in near)
        if (inside and edge > 1) or edge > 3: continue
        if any(REDS[i].distance(p) <= 5 for i in RT.query(p.buffer(5))): continue
        FAC.append(('facility', item('F5', 0 if edge <= 1 else 1, 0 if h['form'] == '1' else 1 if h['form'] == '2' else 2, (p.x, p.y), ring_of(p.buffer(5, 8), .05), edge * 100,
                   {'k': 'hydrant', 'll': h['ll'], 'label': f"消防栓 {h['no']}", 'no': h['no'], 'id': h['id'], 'form': h['form'], 'ds': h['ds'], 'edge': round(edge, 1)})))

    for where, f in FAC:
        (main if where == 'parking' else moto if where == 'parking-moto' else []).append(f)
    for L in (main, moto): L.sort(key=lambda f: (f[1], f[2], -f[7] if f[1] in ('P5', 'P7') else f[7], -f[9], f[0]))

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
FCH = sorted((f for w, f in FAC if w == 'facility'), key=lambda f: (f[1], f[2], f[7], f[0])) if SRC else []
if FCH:
    used = sorted({f[8] for f in FCH}); remap = {o: n for n, o in enumerate(used)}
    for f in FCH: f[8] = remap[f[8]]
    json.dump({'built': meta['built'], 'cats': {'F2': ['快速', '主次要', '其他'], 'F3': ['路寬≤12', '路寬>12'], 'F5': ['型態1', '型態2', '其他']},
               'refs': [REFS[i] for i in used], 'items': FCH}, open(os.path.join(OUT, 'facility-checks.json'), 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
# The bays of each P5 section, per 0.01° tile (as docs/data/taipei-attr): {g: [finding ids], b: [[g index, disabled,
# first point from the tile's south-west corner then deltas, 1e-6°]]}; read by the map at street level only
if P5B:
    PT = 0.01; tiles = collections.defaultdict(lambda: {'g': [], 'gi': {}, 'b': []})
    for sid, B in P5B.items():
        for v, dis, p, ring in B:
            lo, la = back(*p); a, b_ = math.floor(lo / PT), math.floor(la / PT); T = tiles[f'{a}_{b_}']
            gi = T['gi'].setdefault(sid, len(T['g']));
            if gi == len(T['g']): T['g'].append(sid)
            px, py = round(a * PT * 1e6), round(b_ * PT * 1e6); co = []
            for x, y in ring:
                X, Y = (round(q * 1e6) for q in back(x, y)); co += [X - px, Y - py]; px, py = X, Y
            T['b'].append([gi, 1 if dis else 0, *co])
    D5 = os.path.join(OUT, 'p5'); shutil.rmtree(D5, ignore_errors=True); os.makedirs(D5)
    for k, T in tiles.items():
        json.dump({'g': T['g'], 'b': T['b']}, open(os.path.join(D5, k + '.json'), 'w'), separators=(',', ':'))
    json.dump({'tile': PT, 'keys': sorted(tiles)}, open(os.path.join(D5, 'index.json'), 'w'), separators=(',', ':'))
    print(f"P5 bays: {sum(len(T['b']) for T in tiles.values())} in {len(tiles)} tiles, "
          f"{sum(os.path.getsize(os.path.join(D5, k + '.json')) for k in tiles) / 1e6:.1f} MB")
# Hydrants and bus stops for the 3D layer of the parking mode
BEAR = {'N': 0, 'NE': 45, 'E': 90, 'SE': 135, 'S': 180, 'SW': 225, 'W': 270, 'NW': 315}
json.dump({'hy': [[round(h['ll'][0] * 1e6), round(h['ll'][1] * 1e6), h['no']] for h in HY],
           'st': [[round(float(b['lon']) * 1e6), round(float(b['lat']) * 1e6), b['name'], BEAR.get(b.get('bearing', ''), -1)] for b in SJ['BusInfo']]},
          open(os.path.join(OUT, 'furniture.json'), 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
sys.path.insert(0, HERE); import furniture_models as FM
MD = os.path.join(HERE, '..', 'docs', 'models', 'taipei'); os.makedirs(MD, exist_ok=True)
for k, m in (('hydrant', FM.hydrant()), ('bus-stop', FM.bus_stop())): open(os.path.join(MD, k + '.glb'), 'wb').write(m.glb())
cnt = collections.Counter((f[1], 'high' if f[2] == 0 else 'mid', CAT[f[3]]) for f in main)
print(f"bays {len(BAYS)}, crosswalks {len(XW)}, walkways {len(WK)}, hydrants {len(HY)}/{hcount['all']} in use, stops {len(ST)}")
for k in sorted(cnt): print(' ', *k, cnt[k])
print('facility checks', dict(collections.Counter((f[1], f[2]) for f in FCH)))
print('new parking checks', dict(collections.Counter((f[1], f[2]) for f in main + moto if f[1] in ('P5', 'P6', 'P7'))))
print(f"main {len(main)}, motorcycle-only {len(moto)}; " + ', '.join(f"{n}.json {os.path.getsize(os.path.join(OUT, n + '.json')) / 1e6:.1f} MB" for n in ('parking', 'parking-moto')))

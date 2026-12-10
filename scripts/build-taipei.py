#!/usr/bin/env python3
"""Taipei's surveyed roads, crosswalks and red/yellow lines -> docs/data/taipei (run by hand when the city publishes new files).

  pip install pyshp pyproj shapely
  python3 scripts/build-taipei.py FOLDER     FOLDER holds the unpacked shapefiles (any depth):
      Road.shp         臺北市寬度超過8公尺道路GIS圖資   (工務局新建工程處)
      grapline_*.shp   臺北市標線型人行道（含行穿線）   (交通管制工程處); the newest grapline_YYYYMMDDHHMM.shp wins,
                       else the separate 臺北市行穿線 files
      noparkin_*.shp   臺北市禁停紅黃線路段分布圖       (交通管制工程處)
Only shapes and line types are kept; the staff and petitioner names in the source tables are never copied.
"""
import sys, os, glob, json, math, shutil, collections
import shapefile, shapely
from pyproj import Transformer
from shapely.geometry import shape, Polygon, LineString
from shapely.strtree import STRtree

SRC = sys.argv[1]
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'docs', 'data', 'taipei')
TILE, K = 0.01, 1e6
LL = Transformer.from_crs(3826, 4326, always_xy=True).transform
find = lambda p: sorted(glob.glob(os.path.join(SRC, '**', p), recursive=True))
read = lambda f: [(x.shape, x.record.as_dict()) for x in shapefile.Reader(f, encoding='utf-8').iterShapeRecords()]
geom = lambda s: shape(s.__geo_interface__).buffer(0)
tiles = collections.defaultdict(lambda: {'s': [], 'c': [], 'r': [], 'y': [], 'w': []})
def tile(x, y):
    a, b = LL(x, y); return tiles[f'{math.floor(a / TILE)}_{math.floor(b / TILE)}']
def enc(pts):
    out, px, py = [], 0, 0
    for x, y in pts:
        a, b = LL(x, y); X, Y = round(a * K), round(b * K); out += [X - px, Y - py]; px, py = X, Y
    return out

# Road surface: the shapes cover building line to building line, so take the recorded sidewalk area off the outer edge
A = [(geom(s), r) for s, r in read(find('Road.shp')[0])]; A = [(g, r) for g, r in A if not g.is_empty]
U = shapely.unary_union([g for g, _ in A]); B = U.boundary
segs = []
for l in (B.geoms if hasattr(B, 'geoms') else [B]):
    c = list(l.coords); segs += [LineString(c[i:i + 2]) for i in range(len(c) - 1)]
T = STRtree(segs); ns = 0; P = []
for g, r in A:
    near = g.buffer(.05); parts = [segs[j].intersection(near) for j in T.query(near)]; ob = sum(p.length for p in parts)
    P.append([parts, min(8, r['SWALK_AREA'] / ob) if ob > 5 else 0])
TA = STRtree([g for g, _ in A])
for i, (g, r) in enumerate(A):
    parts, d = P[i]
    if str(r['TT']) == '1':             # a junction's corners: the sidewalk is as deep as on the streets that meet there
        q = [P[j][1] for j in TA.query(g.buffer(.5)) if j != i and str(A[j][1]['TT']) == '0' and A[j][0].distance(g) < .5]
        if q: d = max(d, sum(q) / len(q))
    c = g.difference(shapely.unary_union(parts).buffer(d, cap_style='round')) if d > .15 else g
    c = c.buffer(-.6, join_style='mitre').buffer(.6, join_style='mitre')    # drop slivers at the seams
    c = c.buffer(.1, join_style='mitre').simplify(.1)
    for p in (c.geoms if hasattr(c, 'geoms') else [c]):
        if p.is_empty or p.area < 4: continue
        m = p.representative_point(); tile(m.x, m.y)['s'].append([enc(p.exterior.coords[:-1])] + [enc(h.coords[:-1]) for h in p.interiors if Polygon(h).area > 1]); ns += 1

# Crosswalks. 08/A8 枕木紋 40 cm gaps, 18/B8 枕木紋 80 cm gaps, 09/A9 斑馬紋; 08 and 18 run east-west, A8 and B8 north-south
CW = []
dated = [f for f in find('grapline_*.shp') if len(os.path.basename(f)) > 20]
KIND = {'08': 0, 'A8': 0, '18': 1, 'B8': 1, '09': 2, 'A9': 2}; nw = 0
for f in (dated[-1:] or find('grapline_*.shp')):
    for s, r in read(f):
        code = r['licode']; g = geom(s)
        if g.is_empty or g.area < 3 or (code != '21' and code not in KIND): continue
        if hasattr(g, 'geoms'): g = max(g.geoms, key=lambda p: p.area)
        if code == '21':                # 標線型人行道: width from area and perimeter of the strip
            h, p = g.length / 2, g.representative_point(); w = (h - math.sqrt(max(0, h * h - 4 * g.area))) / 2
            tile(p.x, p.y)['w'].append([round(max(.8, min(3, w)) * 100), enc(g.simplify(.08).exterior.coords[:-1])]); nw += 1
            continue
        CW.append((g, code, KIND[code], str(r.get('edittime') or '')))
CW.sort(key=lambda c: c[3], reverse=True)
T = STRtree([c[0] for c in CW]); drop = set(); cnt = collections.Counter()
for i, (g, *_) in enumerate(CW):     # the same crosswalk is often recorded twice: keep the newest
    if i in drop: continue
    for j in T.query(g):
        if j > i and g.intersection(CW[j][0]).area > .6 * min(g.area, CW[j][0].area): drop.add(j)
for i, (g, code, kind, _) in enumerate(CW):
    if i in drop: continue
    m = list(g.minimum_rotated_rectangle.exterior.coords); e = [(m[k + 1][0] - m[k][0], m[k + 1][1] - m[k][1]) for k in (0, 1)]; e.sort(key=lambda v: math.hypot(*v))
    short, long = e
    if math.hypot(*long) / math.hypot(*short) < 1.4 and kind != 2:
        ew = code in ('08', '18')
        if (abs(long[0]) >= abs(long[1])) != ew: short, long = long, short
    q = g.simplify(.15); n = len(q.exterior.coords) - 1; u = short
    if n == 4:                          # a skewed crosswalk: bars follow its end edges, which run with the traffic
        c = list(q.exterior.coords); E = [(c[k + 1][0] - c[k][0], c[k + 1][1] - c[k][1]) for k in range(4)]; L = math.hypot(*long)
        par = [abs(v[0] * long[0] + v[1] * long[1]) / (math.hypot(*v) * L) for v in E]; ends = sorted(range(4), key=lambda k: par[k])[:2]
        if abs(ends[0] - ends[1]) == 2:
            a, b = E[ends[0]], E[ends[1]]; v = (a[0] - b[0], a[1] - b[1])
            if math.hypot(*v) > .5: u = v
    p = g.centroid; tile(p.x, p.y)['c'].append([kind, round(math.degrees(math.atan2(u[1], u[0])) * 10), enc(q.exterior.coords[:-1])]); cnt[kind] += 1

# Red (01, 禁止臨時停車線) and yellow (02, 禁止停車線)
seen = set(); nl = collections.Counter()
for s, r in read(find('noparkin_*.shp')[0]):
    k = {'01': 'r', '02': 'y'}.get(r['patype'])
    if not k or len(s.points) < 2: continue
    ends = list(s.parts) + [len(s.points)]
    for a, b in zip(ends, ends[1:]):
        if b - a < 2: continue
        l = LineString(s.points[a:b]).simplify(.08)
        if l.length < .5 or l.wkb in seen: continue
        seen.add(l.wkb); m = l.interpolate(.5, normalized=True); tile(m.x, m.y)[k].append(enc(l.coords)); nl[k] += 1

shutil.rmtree(OUT, ignore_errors=True); os.makedirs(OUT); size = 0
for k, t in tiles.items():
    j = json.dumps(t, separators=(',', ':')); size += len(j); open(os.path.join(OUT, k + '.json'), 'w').write(j)
json.dump({'tile': TILE, 'scale': K, 'keys': sorted(tiles)}, open(os.path.join(OUT, 'index.json'), 'w'), separators=(',', ':'))
print(f'{ns} road shapes, crosswalks {dict(cnt)} ({len(drop)} repeats removed), lines {dict(nl)}, {nw} painted walkways, {len(tiles)} tiles, {size / 1e6:.1f} MB')

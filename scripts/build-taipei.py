#!/usr/bin/env python3
"""Taipei's surveyed roads, road markings and street furniture -> docs/data/taipei and docs/models/taipei
(run by hand when the city publishes new files).

  pip install pyshp pyproj shapely pillow numpy
  python3 scripts/build-taipei.py FOLDER     FOLDER holds the unpacked files (any depth):
      Road.shp         臺北市寬度超過8公尺道路GIS圖資   (工務局新建工程處)                      -> s, k, md
      road_pave.shp    臺北市道路銑鋪區塊圖資           (工務局新建工程處): the blocks outside Road.shp,
                       i.e. the lanes and alleys under 8 m                                          -> a
      grapline_*.shp   臺北市標線型人行道（含行穿線）   (交通管制工程處); the newest grapline_YYYYMMDDHHMM.shp wins,
                       else the separate 臺北市行穿線 files                                         -> c, w
      noparkin_*.shp   臺北市禁停紅黃線路段分布圖       (交通管制工程處)                        -> r, y
      park01_*.shp     臺北市路邊停車格位               (停車管理工程處)                        -> p
      *.csv            told apart by their header row:
                       臺北市號誌位置 (流水號,地點,…,WGS經度座標)   (交通管制工程處)             -> g
                       臺北市路燈位置分布圖 (…,LightHeight,…,TWD97X) (公園路燈工程管理處)       -> L
                       臺北市標誌資料 (…,標誌內容,附牌,…)           (交通管制工程處), any number  -> n
                       (the …_含圖示.csv versions name each sign's icon: 圖示檔名,SignKind,對應方式,牌面數值)
                       標誌對應表 (標誌內容,圖示檔名,SignKind,對應方式,牌面數值): which real sign each 標誌內容 is,
                       with the icons (禁18.png, …) anywhere in FOLDER; names zipped as #Uxxxx are read too
Every part is optional: a part whose files are missing keeps what docs/data/taipei already holds.
Parking bays win over red and yellow lines: the stretch of a line that runs through a bay is dropped.
Only shapes, types and sizes are kept; the staff and petitioner names in the source tables are never copied.

Tile format, per 0.01° tile (integers are 1e-6 degrees; "chained" means each item's first point is a delta from the
previous item's, starting at the tile's south-west corner):
  s [[outer ring, holes...]]   a [[outer ring, holes...]] lane and alley surfaces   k [[outer ring, holes...]] sidewalks   md [[width cm, ring]] centre medians
  c [[kind, bar angle*10, ring]]   w [[width cm, ring]]   r, y [line]   (rings and lines delta-coded)
  p [cat, dx, dy, angle*10, length cm, width cm]   chained bay centres; angle of the long side, from east, anticlockwise
    [cat + 10, dx, dy, ...]                          a bay that is not a rectangle: its corners, delta-coded on from the centre
    cat 0 car, 1 motorcycle, 2 loading/taxi (yellow), 3 disabled (blue)
  L [kind, height dm, dx, dy]  chained; kind 0 post-top lantern, 1 one arm, 2 two arms; height 0 = not recorded
  g [dx, dy]                   chained signalled junctions
  n [model, dx, dy]            chained; model indexes index.json "signs"
"""
import sys, os, glob, json, math, shutil, collections, csv
import shapefile, shapely, shapely.ops
from pyproj import Transformer
from shapely.geometry import shape, Polygon, LineString
from shapely.strtree import STRtree

SRC = sys.argv[1]
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
import furniture_models as F
OUT = os.path.join(HERE, '..', 'docs', 'data', 'taipei'); MODELS = os.path.join(HERE, '..', 'docs', 'models', 'taipei')
TILE, K = 0.01, 1e6
LL = Transformer.from_crs(3826, 4326, always_xy=True).transform; XY = Transformer.from_crs(4326, 3826, always_xy=True).transform
find = lambda p: sorted(glob.glob(os.path.join(SRC, '**', p), recursive=True))
read = lambda f: [(x.shape, x.record.as_dict()) for x in shapefile.Reader(f, encoding='utf-8').iterShapeRecords()]
geom = lambda s: shape(s.__geo_interface__).buffer(0)
PARTS = ('s', 'a', 'k', 'md', 'c', 'w', 'r', 'y', 'p', 'L', 'g', 'n')
tiles = collections.defaultdict(lambda: {k: [] for k in PARTS})
old = {}
if os.path.exists(os.path.join(OUT, 'index.json')):           # start from what is published, part by part
    old = json.load(open(os.path.join(OUT, 'index.json')))
    for k in old['keys']: tiles[k].update(json.load(open(os.path.join(OUT, k + '.json'))))
def fresh(*parts):
    for t in tiles.values():
        for k in parts: t[k] = []
key_ll = lambda a, b: f'{math.floor(a / TILE)}_{math.floor(b / TILE)}'
def tile(x, y): return tiles[key_ll(*LL(x, y))]
def enc(pts):
    out, px, py = [], 0, 0
    for x, y in pts:
        a, b = LL(x, y); X, Y = round(a * K), round(b * K); out += [X - px, Y - py]; px, py = X, Y
    return out
def unenc(e):                    # delta-coded lng/lat integers back to TWD97 metres
    o, x, y = [], 0, 0
    for i in range(0, len(e), 2): x += e[i]; y += e[i + 1]; o.append(XY(x / K, y / K))
    return o
def chain(part, items):
    """items: (lng, lat, fields before dx dy, fields after) -> each tile's `part`, sorted and chained from the tile corner."""
    by = collections.defaultdict(list)
    for it in items: by[key_ll(it[0], it[1])].append(it)
    for k, L in by.items():
        a, b = map(int, k.split('_')); px, py = round(a * TILE * K), round(b * TILE * K); out = tiles[k][part]
        for lng, lat, pre, post in sorted(L, key=lambda it: (round(it[1] * 2000), it[0])):
            X, Y = round(lng * K), round(lat * K); out.append(pre + [X - px, Y - py] + post); px, py = X, Y
def unchain(k, part, npre):
    a, b = map(int, k.split('_')); px, py = round(a * TILE * K), round(b * TILE * K)
    for it in tiles[k][part]: px += it[npre]; py += it[npre + 1]; yield px / K, py / K, it
log = []

# Road surface: the shapes cover building line to building line, so take the recorded sidewalk area off the outer edge
if find('Road.shp'):
    fresh('s', 'k', 'md'); ns = nk = nm = 0
    A = [(geom(s), r) for s, r in read(find('Road.shp')[0])]; A = [(g, r) for g, r in A if not g.is_empty]
    U = shapely.unary_union([g for g, _ in A]); B = U.boundary
    segs = []
    for l in (B.geoms if hasattr(B, 'geoms') else [B]):
        c = list(l.coords); segs += [LineString(c[i:i + 2]) for i in range(len(c) - 1)]
    T = STRtree(segs); P = []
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
        # 人行道: what the carriageway left of the shape, building line to kerb
        if d > .15:
            sw = g.difference(c).buffer(-.15, join_style='mitre').buffer(.15, join_style='mitre').simplify(.1)
            for p in (sw.geoms if hasattr(sw, 'geoms') else [sw]):
                if p.is_empty or p.area < 3 or p.area / max(p.length, 1) < .35: continue
                m = p.representative_point(); tile(m.x, m.y)['k'].append([enc(p.exterior.coords[:-1])] + [enc(h.coords[:-1]) for h in p.interiors if Polygon(h).area > 1]); nk += 1
        # 中央分隔島: CEN_MEDIAN is its area, so area / length is its width; it runs down the middle of the carriageway,
        # found by slicing the carriageway across its long axis. It stops 6 m short of each end, where the junction is.
        L0 = float(r['ROADLENGHT'] or 0); wm = float(r['CEN_MEDIAN'] or 0) / L0 if L0 > 20 else 0
        if str(r['TT']) == '0' and .3 <= wm <= 12 and not c.is_empty:
            cc = max(c.geoms, key=lambda q: q.area) if hasattr(c, 'geoms') else c
            R_ = list(cc.minimum_rotated_rectangle.exterior.coords); e0 = (R_[1][0] - R_[0][0], R_[1][1] - R_[0][1]); e1 = (R_[2][0] - R_[1][0], R_[2][1] - R_[1][1])
            ax = e0 if math.hypot(*e0) >= math.hypot(*e1) else e1; la = math.hypot(*ax); ux, uy = ax[0] / la, ax[1] / la; ctr = cc.centroid
            mids = []
            for t in [i * 3 - la / 2 for i in range(int(la / 3) + 1)]:
                cx, cy = ctr.x + ux * t, ctr.y + uy * t; cut = LineString([(cx - uy * 60, cy + ux * 60), (cx + uy * 60, cy - ux * 60)]).intersection(cc)
                parts = [q for q in (cut.geoms if hasattr(cut, 'geoms') else [cut]) if q.geom_type == 'LineString' and q.length > wm + 4]
                if parts: q = max(parts, key=lambda q: q.length); mids.append(q.interpolate(.5, normalized=True).coords[0])
            if len(mids) >= 3:
                mids = [mids[0]] + [tuple(sum(q[j] for q in mids[i - 1:i + 2]) / 3 for j in (0, 1)) for i in range(1, len(mids) - 1)] + [mids[-1]]   # smooth slice jitter
                cl = LineString(mids)
                if cl.length > 16:
                    cl = shapely.ops.substring(cl, 6, cl.length - 6); md = cl.buffer(wm / 2, cap_style='flat').intersection(cc.buffer(-1))
                    for q in (md.geoms if hasattr(md, 'geoms') else [md]):
                        if q.geom_type == 'Polygon' and q.area > 2: m = q.representative_point(); tile(m.x, m.y)['md'].append([round(wm * 100), enc(q.simplify(.08).exterior.coords[:-1])]); nm += 1
    log.append(f'{ns} road shapes, {nk} sidewalks, {nm} centre medians')

# Lanes and alleys: 銑鋪區塊 (one block per stretch of carriageway, its WIDTH matches its shape) where Road.shp has no road.
# Road.shp shapes run building line to building line; one from this run, else the published carriageways widened a little.
if find('road_pave.shp'):
    fresh('a'); na = 0
    if find('Road.shp'): R8 = [geom(s) for s, _ in read(find('Road.shp')[0])]
    else: R8 = [Polygon(unenc(p[0])).buffer(4) for t in tiles.values() for p in t['s']]
    R8 = [g for g in R8 if not g.is_empty]; T8 = STRtree(R8)
    for s, r in read(find('road_pave.shp')[0]):
        if s.shapeType == 0 or len(s.points) < 3: continue
        g = geom(s)
        if g.is_empty or g.area < 4: continue
        near = [R8[j] for j in T8.query(g)]
        if near:
            if sum(g.intersection(h).area for h in near) > .5 * g.area: continue          # Road.shp has this road
            g = g.difference(shapely.unary_union(near))
        g = g.buffer(-.3, join_style='mitre').buffer(.3, join_style='mitre').simplify(.1)
        for p in (g.geoms if hasattr(g, 'geoms') else [g]):
            if p.geom_type != 'Polygon' or p.area < 4: continue
            m = p.representative_point(); tile(m.x, m.y)['a'].append([enc(p.exterior.coords[:-1])] + [enc(h.coords[:-1]) for h in p.interiors if Polygon(h).area > 1]); na += 1
    log.append(f'{na} lane and alley surfaces')

# Crosswalks. 08/A8 枕木紋 40 cm gaps, 18/B8 枕木紋 80 cm gaps, 09/A9 斑馬紋; 08 and 18 run east-west, A8 and B8 north-south
if find('grapline_*.shp'):
    fresh('c', 'w'); CW = []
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
    log.append(f'crosswalks {dict(cnt)} ({len(drop)} repeats removed), {nw} painted walkways')

# Red (01, 禁止臨時停車線) and yellow (02, 禁止停車線)
if find('noparkin_*.shp'):
    fresh('r', 'y'); seen = set(); nl = collections.Counter()
    for s, r in read(find('noparkin_*.shp')[0]):
        k = {'01': 'r', '02': 'y'}.get(r['patype'])
        if not k or len(s.points) < 2: continue
        ends = list(s.parts) + [len(s.points)]
        for a, b in zip(ends, ends[1:]):
            if b - a < 2: continue
            l = LineString(s.points[a:b]).simplify(.08)
            if l.length < .5 or l.wkb in seen: continue
            seen.add(l.wkb); m = l.interpolate(.5, normalized=True); tile(m.x, m.y)[k].append(enc(l.coords)); nl[k] += 1
    log.append(f'lines {dict(nl)}')

# Roadside parking bays. Most records are one bay; a record with pknum > 1 is a strip of bays side by side.
def rect_of(x, y, ang, a, b):
    h = math.radians(ang); du, dv = (math.cos(h) * a / 2, math.sin(h) * a / 2), (-math.sin(h) * b / 2, math.cos(h) * b / 2)
    return Polygon([(x + s1 * du[0] + s2 * dv[0], y + s1 * du[1] + s2 * dv[1]) for s1, s2 in ((-1, -1), (1, -1), (1, 1), (-1, 1))])
BAYS = []                        # bay outlines in TWD97, for the red/yellow trim below
if find('park01_*.shp'):
    fresh('p'); items = []; cnt = collections.Counter()
    for s, r in read(find('park01_*.shp')[-1]):
        if len(s.points) < 4: continue
        g = geom(s)
        if g.is_empty or g.area < .5: continue
        if hasattr(g, 'geoms'): g = max(g.geoms, key=lambda p: p.area)
        t, lab = str(r['pktype']), str(r['pktype1'] or '')
        cat = 3 if t in ('03', '04') or any(w in lab for w in ('身心', '殘障', '博愛')) else 2 if t in ('07', '08', '21', '70') or any(w in lab for w in ('裝卸', '卸貨', '計程')) else -1
        R = g.minimum_rotated_rectangle; m = list(R.exterior.coords)
        e0, e1 = (m[1][0] - m[0][0], m[1][1] - m[0][1]), (m[2][0] - m[1][0], m[2][1] - m[1][1])
        if math.hypot(*e0) < math.hypot(*e1): e0, e1 = e1, e0
        L, W = math.hypot(*e0), math.hypot(*e1)
        if L > 40 or W > 8 or W < .3: continue
        try: n = int(r['pknum'] or 1)
        except ValueError: n = 1
        rect = g.area > .9 * R.area; c = R.centroid; ux, uy = e0[0] / L, e0[1] / L; ang = math.degrees(math.atan2(uy, ux)) % 180
        # a strip of n bays: split along its long side, each cell keeps the strip's depth
        cells = [(c.x + ux * L * ((i + .5) / n - .5), c.y + uy * L * ((i + .5) / n - .5), L / n, W) for i in range(n)] if rect and 1 < n <= 30 and L / n > .5 else [(c.x, c.y, L, W)]
        for x, y, l, w in cells:
            a_, b_, an = (l, w, ang) if l >= w else (w, l, (ang + 90) % 180)
            k = cat if cat >= 0 else 1 if a_ < 2.6 and b_ < 1.25 else 0
            lng, lat = LL(x, y)
            if rect:
                items.append((lng, lat, [k], [round(an * 10), round(a_ * 100), round(b_ * 100)])); BAYS.append(rect_of(x, y, an, a_, b_))
            else:
                q = g.simplify(.05); ring = []; px, py = round(lng * K), round(lat * K)
                for qx, qy in q.exterior.coords[:-1]:
                    A_, B_ = LL(qx, qy); X, Y = round(A_ * K), round(B_ * K); ring += [X - px, Y - py]; px, py = X, Y
                items.append((lng, lat, [k + 10], ring)); BAYS.append(q)
            cnt[k] += 1
    chain('p', items); log.append(f'parking bays {dict(sorted(cnt.items()))} (0 car, 1 motorcycle, 2 loading/taxi, 3 disabled)')
elif any(t['p'] for t in tiles.values()):        # bays already published: rebuild their outlines for the trim
    for k in list(tiles):
        for lng, lat, it in unchain(k, 'p', 1):
            x, y = XY(lng, lat)
            if it[0] < 10: BAYS.append(rect_of(x, y, it[3] / 10, it[4] / 100, it[5] / 100)); continue
            ring, px, py = [], round(lng * K), round(lat * K)
            for i in range(3, len(it) - 1, 2): px += it[i]; py += it[i + 1]; ring.append(XY(px / K, py / K))
            if len(ring) > 2: BAYS.append(Polygon(ring))

# Bays win: drop the stretch of a red or yellow line that runs within 30 cm of a bay
if BAYS:
    TB = STRtree(BAYS); cut = collections.Counter(); lines = []
    for t in tiles.values():
        for k in ('r', 'y'): lines += [(k, unenc(e)) for e in t[k]]; t[k] = []
    for k, pts in lines:
        l = LineString(pts); near = [BAYS[i] for i in TB.query(l.buffer(.3))]
        if near:
            rest = l.difference(shapely.unary_union(near).buffer(.3)); cut[k] += 1
            parts = [g for g in (rest.geoms if hasattr(rest, 'geoms') else [rest]) if g.geom_type == 'LineString' and g.length >= .5]
        else: parts = [l]
        for g in parts: m = g.interpolate(.5, normalized=True); tile(m.x, m.y)[k].append(enc(g.coords))
    log.append(f'red/yellow lines trimmed at bays: {dict(cut)}')

def table(f):
    b = open(f, 'rb').read()
    for e in ('utf-8-sig', 'cp950', 'big5'):
        try: t = b.decode(e); break
        except UnicodeDecodeError: continue
    head = t.split('\n', 1)[0]
    R = list(csv.reader(t.splitlines(), delimiter='\t' if head.count('\t') > head.count(',') else ','))
    h = [c.strip() for c in R[0]]; return [dict(zip(h, [c.strip() for c in r])) for r in R[1:] if len(r) >= len(h) - 1]
CSV = [(f, table(f)) for f in find('*.csv')]
num = lambda v: float(v) if v not in (None, '') else None

# Signalled junctions
G = [rows for f, rows in CSV if rows and 'WGS經度座標' in rows[0]]
if G:
    fresh('g'); items = []
    for r in (x for rows in G for x in rows):
        a, b = num(r['WGS經度座標']), num(r['WGS緯度座標'])
        if a and b and 121 < a < 122.2 and 24.5 < b < 25.5: items.append((a, b, [], []))
    chain('g', items); log.append(f'{len(items)} signalled junctions')

# Street lamps
Lm = [rows for f, rows in CSV if rows and 'LightHeight' in rows[0]]
if Lm:
    fresh('L'); items = []; cnt = collections.Counter()
    for r in (x for rows in Lm for x in rows):
        x, y = num(r['TWD97X']), num(r['TWD97Y'])
        if not x or not y or x < 2e5: continue
        h = num(r['LightHeight']) or 0; q = int(num(r['Quantity']) or 1)
        kind = 0 if 0 < h <= 4.8 else 2 if q >= 2 else 1
        a, b = LL(x, y); items.append((a, b, [kind, round(min(h, 25) * 10)], [])); cnt[kind] += 1
    chain('L', items); log.append(f'street lamps {dict(sorted(cnt.items()))} (0 lantern, 1 one arm, 2 two arms)')

# Traffic signs: one model per sign face (with its 附牌) that occurs
located = lambda r: '經度座標X-WGS84' in r or '座標X-TWD97' in r
Sg = [rows for f, rows in CSV if rows and '標誌內容' in rows[0] and located(rows[0])]
import re
PNG = {re.sub(r'#U([0-9a-fA-F]{4})', lambda m: chr(int(m.group(1), 16)), os.path.basename(f)): f for f in find('*.png')}
ICON = {}                                     # 標誌內容 (without the private-use type mark) -> icon
for f, rows in CSV:
    if rows and '圖示檔名' in rows[0] and not located(rows[0]):
        for r in rows:
            if r['圖示檔名'] in PNG: ICON[F.PUA.sub('', r['標誌內容']).strip()] = {'path': PNG[r['圖示檔名']], 'kind': r['SignKind'], 'mode': r['對應方式'], 'value': r.get('牌面數值') or None}
            else: print('icon not found:', r['圖示檔名'])
signs = old.get('signs', [])
os.makedirs(MODELS, exist_ok=True)
if Sg:
    fresh('n'); items = []; faces = {}; signs = []
    for r in (x for rows in Sg for x in rows):
        a, b = num(r.get('經度座標X-WGS84')), num(r.get('緯度座標Y-WGS84'))
        if not a or not b:
            X_, Y_ = num(r.get('座標X-TWD97')), num(r.get('座標Y-TWD97'))
            if not X_ or not Y_: continue
            a, b = LL(X_, Y_)
        plate = r.get('附牌', '') if F.CJK.search(r.get('附牌', '')) else ''; form = r.get('標誌型式', '')
        icon = ({'path': PNG[r['圖示檔名']], 'kind': r['SignKind'], 'mode': r.get('對應方式', ''), 'value': r.get('牌面數值') or None} if r.get('圖示檔名') in PNG
                else ICON.get(F.PUA.sub('', r['標誌內容']).strip()))      # the row's own icon (…_含圖示.csv), else the 標誌對應表
        sk = F.sign_key(r['標誌內容'], plate, form, icon)
        if sk not in faces:
            faces[sk] = len(signs); signs.append(sk)
            open(os.path.join(MODELS, sk + '.glb'), 'wb').write(F.sign_model(r['標誌內容'], plate, form, icon).glb())
        items.append((a, b, [faces[sk]], []))
    chain('n', items); log.append(f'{len(items)} traffic signs, {len(signs)} different faces, {sum(1 for r in (x for rows in Sg for x in rows) if r.get("圖示檔名") in PNG or F.PUA.sub("", r["標誌內容"]).strip() in ICON)} drawn from real sign icons')

# Signal and lamp models; drop sign models nothing uses any more
for k, m in F.statics().items(): open(os.path.join(MODELS, k + '.glb'), 'wb').write(m.glb())
keep = set(signs) | set(F.statics())
for f in glob.glob(os.path.join(MODELS, '*.glb')):
    if os.path.basename(f)[:-4] not in keep: os.remove(f)

shutil.rmtree(OUT, ignore_errors=True); os.makedirs(OUT); size = 0; keys = []
for k, t in sorted(tiles.items()):
    t = {p: t[p] for p in PARTS if t.get(p)}
    if not t: continue
    j = json.dumps(t, separators=(',', ':')); size += len(j); open(os.path.join(OUT, k + '.json'), 'w').write(j); keys.append(k)
json.dump({'tile': TILE, 'scale': K, 'keys': keys, 'signs': signs}, open(os.path.join(OUT, 'index.json'), 'w'), separators=(',', ':'))
print(', '.join(log) + f', {len(keys)} tiles, {size / 1e6:.1f} MB')

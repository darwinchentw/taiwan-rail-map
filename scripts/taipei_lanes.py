#!/usr/bin/env python3
"""Prototype: lane counts from OpenStreetMap on Taipei's surveyed road blocks (臺北市道路銑鋪區塊圖資).

  Used by build-taipei.py (part l of docs/data/taipei). On its own, for checking the matches:
  python3 scripts/taipei_lanes.py road_pave.shp OUT.geojson [AREACODE ...]

Each 銑鋪區塊 is one stretch of carriageway between two cross streets (junctions are blocks of their own, NFCL_CODE
ending -路口). For every non-junction block:
  1. its centre line is the longest path through the block's medial axis (Voronoi of the densified outline), with the
     corner-to-corner spurs at both ends replaced by a straight run to the block's edge;
  2. OpenStreetMap ways with lane counts (docs/data/roads, built by scripts/build-roads.mjs) vote along that line: at
     every 3 m, each way that runs parallel (within ~25°) and passes inside the block counts once, with its direction
     relative to the line. A two-way way that covers 40 % of the line gives both counts; one-way ways in each direction
     give a one-way road or, when both directions lie inside one block, a divided road drawn as one;
  3. where the survey splits one carriageway into a 順 and a 逆 block side by side, the two are matched as one block
     first (all_lanes), so a two-way way along them gives one road with its centre line where they meet;
  4. a match whose lanes cannot fit (more than 1 lane per 2.6 m of WIDTH) is kept but flagged.
Only the geometry and lane counts come out; nothing from OpenStreetMap is moved onto the block or the other way round.
"""
import sys, os, json, glob, math, heapq, collections
import shapefile
import shapely, shapely.ops
from shapely.geometry import shape, LineString, Point, MultiPoint
from shapely.strtree import STRtree
from pyproj import Transformer

HERE = os.path.dirname(os.path.abspath(__file__))
ROADS = os.path.join(HERE, '..', 'docs', 'data', 'roads')
XY = Transformer.from_crs(4326, 3826, always_xy=True).transform
LL = Transformer.from_crs(3826, 4326, always_xy=True).transform
STEP, MINCOS, SHARE = 3.0, 0.9, 0.4


def centreline(g, width=None):
    """Longest path through the medial axis of polygon g, ends run straight to the edge. None if it isn't a strip."""
    if g.geom_type != 'Polygon' or g.area < 20: return None
    whole = g
    # Side streets open into the block as bulges that pull the medial axis sideways: shave them off first (an opening
    # by 40 % of the width takes away anything narrower than 80 % of the road)
    est = 2 * g.area / max(1, g.length)                    # mean width of a long strip; WIDTH can be the whole road's
    k = min(6.0, 0.4 * min(width if width and width > 1 else est, est))
    o = g.buffer(-k).buffer(k)
    if not o.is_empty:
        o = max(getattr(o, 'geoms', [o]), key=lambda p: p.area)
        if o.area > .6 * g.area: g = o
    step = max(1.5, min(3.0, (width or 6) / 5))          # outline points for the Voronoi: finer on narrow strips
    edge = shapely.segmentize(g.exterior, step)
    pts = shapely.multipoints(shapely.get_coordinates(edge)[:-1])
    V = shapely.voronoi_polygons(pts, only_edges=True)
    inner = g.buffer(-.05)
    E = [e for e in getattr(V, 'geoms', [V]) if inner.contains(e)]
    if not E: return None
    adj = collections.defaultdict(list)
    key = lambda p: (round(p[0], 3), round(p[1], 3))
    for e in E:
        for l in getattr(e, 'geoms', [e]):
            c = l.coords
            for a, b in zip(c, c[1:]):
                A, B = key(a), key(b); d = math.dist(a, b); adj[A].append((B, d)); adj[B].append((A, d))
    def far(src):
        D, P, Q = {src: 0}, {src: None}, [(0, src)]
        while Q:
            d, u = heapq.heappop(Q)
            if d > D[u]: continue
            for v, w in adj[u]:
                if d + w < D.get(v, 1e18): D[v] = d + w; P[v] = u; heapq.heappush(Q, (d + w, v))
        t = max(D, key=D.get); return t, P
    a, _ = far(next(iter(adj)))
    b, P = far(a)
    path = [b]
    while P[path[-1]] is not None: path.append(P[path[-1]])
    line = LineString(path)
    if line.length < 4: return None
    # half the strip's width: the medial axis bends into the corners for about that far at each end
    w = width if width and width > 1 else 2 * g.area / max(1, g.length)
    trim = min(line.length * .3, max(1.5, w * .75))
    core = shapely.ops.substring(line, trim, line.length - trim)
    # Where a side street opens into the block the strip is wider and the medial axis swerves into the mouth: drop the
    # points where the strip is clearly wider than usual and run straight across (a bend keeps its width, so it stays)
    if core.length > 8:
        n = max(2, int(core.length))
        P = [core.interpolate(i * core.length / n) for i in range(n + 1)]
        r = [whole.exterior.distance(q) for q in P]
        med = sorted(r)[len(r) // 2]
        wide = [d > med * 1.1 + .2 for d in r]
        wide = [any(wide[max(0, i - 4):i + 5]) for i in range(len(wide))]      # and 4 m either side, where it starts to swerve
        keep = [q for q, w in zip(P, wide) if not w]
        if len(keep) >= 2 and keep[0] is P[0] and keep[-1] is P[-1]: core = LineString([(q.x, q.y) for q in keep])
        elif len(keep) >= 2: core = LineString([(P[0].x, P[0].y)] * (keep[0] is not P[0]) + [(q.x, q.y) for q in keep] + [(P[-1].x, P[-1].y)] * (keep[-1] is not P[-1]))
    core = core.simplify(.3)
    c = list(core.coords)
    if len(c) < 2: return None
    def extend(p, q):                                         # from q through p, out to the block's edge
        dx, dy = p[0] - q[0], p[1] - q[1]; l = math.hypot(dx, dy) or 1
        ray = LineString([p, (p[0] + dx / l * 80, p[1] + dy / l * 80)])
        hit = ray.intersection(whole.exterior)
        if hit.is_empty: return p
        pts = [hit] if hit.geom_type == 'Point' else [x for x in getattr(hit, 'geoms', []) if x.geom_type == 'Point']
        if not pts: return p
        h = min(pts, key=lambda x: x.distance(Point(p))); return (h.x, h.y)
    d = min(6.0, core.length / 3)                             # the end's heading, from a few metres in
    a, b = core.interpolate(d), core.interpolate(core.length - d)
    c = [extend(c[0], (a.x, a.y))] + c + [extend(c[-1], (b.x, b.y))]
    return LineString(c)


def osm_segments(bbox):
    """Laned OpenStreetMap ways near bbox (TWD97), as segments with their lane data."""
    x0, y0, x1, y1 = bbox; (a0, b0), (a1, b1) = LL(x0, y0), LL(x1, y1)
    idx = json.load(open(os.path.join(ROADS, 'index.json'))); T = idx['tile']
    segs = []
    for k in idx['keys']:
        i, j = map(int, k.split('_'))
        if (i + 1) * T < a0 or i * T > a1 or (j + 1) * T < b0 or j * T > b1: continue
        for w in json.load(open(os.path.join(ROADS, k + '.json')))['w']:
            cls, fl, lf, lb, e = w[:5]
            if fl & 32 or lf is None or lf < 0: continue
            x = y = 0; P = []
            for n in range(0, len(e), 2): x += e[n]; y += e[n + 1]; P.append(XY(x / 1e5, y / 1e5))
            W = {'cls': cls, 'one': bool(fl & 1), 'lf': lf, 'lb': max(0, lb or 0), 'tf': w[7] or None, 'tb': w[8] or None}
            W['sig'] = (W['one'], W['lf'], W['lb'], W['tf'], W['tb'])
            for p, q in zip(P, P[1:]):
                l = math.dist(p, q)
                if l > .1: segs.append((LineString([p, q]), ((q[0] - p[0]) / l, (q[1] - p[1]) / l), W))
    return segs


class Others:
    """The survey's other carriageway blocks: does a point lie on one of them, apart from the block(s) being matched?"""
    def __init__(self, blocks):
        self.g = [g for g, x in blocks if not (x['NFCL_CODE'] or '').endswith('路口') and (x['WIDTH'] or 0) >= 2.5]
        self.t = STRtree(self.g)

    def on(self, p, own):
        return any(self.g[i].contains(p) and self.g[i].representative_point().distance(own) > .5 for i in self.t.query(p))


def match(g, line, tree, segs, others=None):
    """Lane layout of the block from the OpenStreetMap ways along its centre line, in the line's direction.
    First only ways that pass inside the block count; if none of them carries the block, ways up to 4 m outside it
    (OpenStreetMap is often drawn a few metres off the survey) may, but then only the nearest one, never a divided pair, and never a way that runs on another block
    (安和路二段-13-逆 has no way of its own and used to take the southbound one of -12-順, direction and all)."""
    for loose in (False, True):
        m = vote(g, line, tree, segs, g.buffer(4 if loose else 1.5), loose, others if loose else None)
        if m: return m
    return None


def vote(g, line, tree, segs, near, loose, others=None):
    n = max(2, int(line.length / STEP)); votes = collections.Counter(); dist = collections.Counter(); ref = {}
    for k in range(n):
        s = (k + .5) * line.length / n; p = line.interpolate(s)
        q = line.interpolate(min(line.length, s + .5)); o = line.interpolate(max(0, s - .5))
        tx, ty = q.x - o.x, q.y - o.y; tl = math.hypot(tx, ty) or 1; tx /= tl; ty /= tl
        seen = {}
        for i in tree.query(p.buffer(30)):
            L, (dx, dy), W = segs[i]
            dot = dx * tx + dy * ty
            if abs(dot) < MINCOS: continue
            f = L.project(p); foot = L.interpolate(f)          # where this way passes level with p
            if f <= 0 or f >= L.length or not near.contains(foot): continue
            if others and others.on(foot, g): continue
            v = (W['sig'], 1 if dot > 0 else -1); d = foot.distance(p)
            if v not in seen or d < seen[v]: seen[v] = d; ref[v[0]] = W
        for v, d in seen.items(): votes[v] += 1; dist[v] += d
    if not votes: return None
    ok = {v: c for v, c in votes.items() if c >= SHARE * n}
    if not ok: return None
    if loose:                                     # only the way nearest the centre line
        v = min(ok, key=lambda v: dist[v] / votes[v]); W = ref[v[0]]
        if W['one']: return dict(one=True, lf=W['lf'], lb=0, tf=W['tf'], tb=None, cls=W['cls'], reverse=v[1] < 0, loose=True)
        return orient(W, v[1], loose=True)
    two = [v for v in ok if not v[0][0]]
    if two: v = max(two, key=lambda v: votes[v]); return orient(ref[v[0]], v[1])
    F = max((v for v in ok if v[1] > 0), default=None, key=lambda v: votes[v])
    B = max((v for v in ok if v[1] < 0), default=None, key=lambda v: votes[v])
    if F and B:                                   # both carriageways of a divided road inside one block
        a, b = ref[F[0]], ref[B[0]]
        return dict(one=False, lf=a['lf'], lb=b['lf'], tf=a['tf'], tb=b['tf'], cls=min(a['cls'], b['cls']), divided=True)
    v = F or B; W = ref[v[0]]
    return dict(one=True, lf=W['lf'], lb=0, tf=W['tf'], tb=None, cls=W['cls'], reverse=v is B)


def orient(W, d, **kw):
    return dict(one=False, lf=W['lf'], lb=W['lb'], tf=W['tf'], tb=W['tb'], cls=W['cls'], **kw) if d > 0 else \
           dict(one=False, lf=W['lb'], lb=W['lf'], tf=W['tb'], tb=W['tf'], cls=W['cls'], **kw)


def lanes(g, x, tree, segs, others=None):
    """(kind, centre line, lane layout) for one block; kind is junction / narrow / none / odd / lanes / tight.
    Blocks with no laned OpenStreetMap way within 10 m are 'none' without computing their centre line."""
    if x['NFCL_CODE'].endswith('路口'): return 'junction', None, None
    if (x['WIDTH'] or 0) < 2.5: return 'narrow', None, None        # kerb strips and medians, not carriageway
    near = g.buffer(4)                                             # a laned way must run at least 6 m inside or beside it
    if not any(segs[i][0].intersection(near).length > 1 for i in tree.query(near)) or \
       sum(segs[i][0].intersection(near).length for i in tree.query(near)) < 6: return 'none', None, None
    # WIDTH is sometimes far too small for the block's own shape (福國路-07-順 says 3.14 m on a 14 m carriageway, the
    # width of the lane next to it). The centre line's ends are trimmed by the width, so a wrong one leaves the kerb's
    # corner on the line: where the block's area over the long side of its rectangle is over 1.5 times WIDTH, use that
    W = x['WIDTH'] or 0; R = list(g.minimum_rotated_rectangle.exterior.coords)
    long = max(math.dist(R[0], R[1]), math.dist(R[1], R[2]))
    if long and g.area / long > 1.5 * W: W = round(g.area / long, 2)
    line = centreline(g, W)
    if line is None: return 'odd', None, None
    m = match(g, line, tree, segs, others)
    if not m: return 'none', line, None
    if m.pop('reverse', False): line = LineString(list(line.coords)[::-1])
    gw = g.area / max(line.length, 1)                              # and once more over the centre line's own length
    if gw > 1.5 * (x['WIDTH'] or 0): W = round(gw, 2)
    m['w'] = W
    return ('tight' if (m['lf'] + m['lb']) * 2.6 > W + .5 else 'lanes'), line, m


def pairs(blocks):
    """Blocks that are the two halves of one carriageway: the survey often splits a road down its centre line into a
    順 block and a 逆 block of the same road. They share a long edge (at least half the shorter block's length)."""
    by = collections.defaultdict(list)
    for i, (g, x) in enumerate(blocks):
        c = x['NFCL_CODE'] or ''
        if c.endswith('順') or c.endswith('逆'): by[x['ROAD']].append(i)
    cand = []
    for ids in by.values():
        for a in range(len(ids)):
            for b in range(a + 1, len(ids)):
                i, j = ids[a], ids[b]; (gi, xi), (gj, xj) = blocks[i], blocks[j]
                if xi['NFCL_CODE'][-1] == xj['NFCL_CODE'][-1] or gi.distance(gj) > .8: continue
                li = gi.area / max(xi['WIDTH'] or 1, 1); lj = gj.area / max(xj['WIDTH'] or 1, 1)
                shared = gi.boundary.intersection(gj.buffer(.8)).length
                if shared >= .5 * min(li, lj): cand.append((shared, i, j))
    used, out = set(), []
    for _, i, j in sorted(cand, reverse=True):
        if i in used or j in used: continue
        used |= {i, j}; out.append((i, j))
    return out


def all_lanes(blocks, tree, segs):
    """(block, record, kind, centre line, lane layout) for every block. The two halves of a split carriageway are tried
    as one road first, at their combined width: a two-way OpenStreetMap way along them then gives one centre line where
    they meet, and a one-way way (杭州南路一段: 6 lanes over two 8 m halves) its lanes across the whole width, instead
    of the whole road drawn on each half. Halves that OpenStreetMap maps as two carriageways, or that don't match as
    one, stay on their own."""
    done, others, rest = set(), Others(blocks), []
    for i, j in pairs(blocks):
        (gi, xi), (gj, xj) = blocks[i], blocks[j]
        g = shapely.ops.unary_union([gi.buffer(.4), gj.buffer(.4)]).buffer(-.4)
        if g.geom_type == 'MultiPolygon':                         # a seam that doesn't quite close leaves slivers
            big = max(g.geoms, key=lambda p: p.area); g = big if big.area >= .9 * g.area else g
        if g.geom_type != 'Polygon': continue
        x = dict(xi, WIDTH=(xi['WIDTH'] or 0) + (xj['WIDTH'] or 0), NFCL_CODE=xi['NFCL_CODE'] + '+' + xj['NFCL_CODE'], KEY=xi['KEY'] + '+' + xj['KEY'])
        kind, line, m = lanes(g, x, tree, segs, others)
        # only where one OpenStreetMap way carries both halves; where OpenStreetMap maps the two carriageways as ways of
        # their own (南京東路, 忠孝東路: a bus lane runs between them) each half stays the one-way road it is
        if not m or m.get('divided'): continue
        done |= {i, j}; yield g, x, kind, line, m
    for k, (g, x) in enumerate(blocks):
        if k not in done: rest.append((g, x) + lanes(g, x, tree, segs, others))
    yield from opposite(rest)


def opposite(rows):
    """A 順 or 逆 block with no way of its own beside a one-way block of the same road with the other suffix is taken as the
    other carriageway: the opposite direction, its neighbour's lane count (at most what fits at 2.6 m) and 'guess' set, so
    that taipei-sv-targets.py asks for its direction to be checked. The suffix alone never decides a direction: both sides
    of a one-way street carry one."""
    by = collections.defaultdict(list)
    for r in rows:
        if r[4] and r[4]['one'] and (r[1]['NFCL_CODE'] or '')[-1:] in ('順', '逆'): by[r[1]['ROAD']].append(r)
    for g, x, kind, line, m in rows:
        c = x['NFCL_CODE'] or ''
        if kind == 'none' and c[-1:] in ('順', '逆'):
            line = line or centreline(g, x['WIDTH'])
            mid = line and line.interpolate(.5, normalized=True)
            near = [r for r in by[x['ROAD']] if r[1]['NFCL_CODE'][-1] != c[-1] and r[3].distance(mid) < 30] if line else []
            if near:
                r = min(near, key=lambda r: r[3].distance(mid)); (ax, ay), (bx, by_) = line.coords[0], line.coords[-1]
                L, n = r[3], r[4]; s = L.project(mid); p, q = L.interpolate(max(0, s - 5)), L.interpolate(min(L.length, s + 5))
                dot = ((bx - ax) * (q.x - p.x) + (by_ - ay) * (q.y - p.y)) / (math.hypot(bx - ax, by_ - ay) * math.hypot(q.x - p.x, q.y - p.y) or 1)
                if abs(dot) > .9:
                    if dot > 0: line = LineString(list(line.coords)[::-1])
                    lf = max(1, min(n['lf'], int(x['WIDTH'] / 2.6)))
                    kind, m = 'lanes', dict(one=True, lf=lf, lb=0, tf=None, tb=None, cls=n['cls'], w=x['WIDTH'], guess=True)
        yield g, x, kind, line, m


def bus_routes(path):
    """公車專用道 (臺北市交通管制工程處, KML): one line along the road's middle for each route, with 布設方式 (內側 or
    外側快車道) and 行駛方向. [(road-name prefixes, outer?, directions, line)], directions a set of 'S', 'N', 'E', 'W'
    or None for both ways; 全車道 routes are left out (the whole road is the bus lane)."""
    import re
    k = open(path, encoding='utf-8').read(); out = []
    for pm in re.findall(r'<Placemark>(.*?)</Placemark>', k, re.S):
        f = dict(re.findall(r'<SimpleData name="(.*?)">(.*?)</SimpleData>', pm))
        lay, way, nm = f.get('布設方式', ''), f.get('行駛方向', ''), f.get('路段', '').replace('延伸段', '')
        if '外側' not in lay and '內側' not in lay: continue
        names = [nm.replace('南北路', '南路'), nm.replace('南北路', '北路')] if '南北路' in nm else [nm]
        dirs = None if '雙向' in way or '、' in way else {c for c, w in (('S', '南'), ('N', '北'), ('E', '東'), ('W', '西')) if w in way}
        co = [XY(*map(float, c.split(',')[:2])) for c in re.search(r'<coordinates>(.*?)</coordinates>', pm, re.S).group(1).split()]
        out.append((names, '外側' in lay, dirs or None, LineString(co)))
    return out


def bus_flags(line, x, m, routes):
    """Flag bits for a block's lane layout from the bus routes along it: 8 a bus lane, 16 at the kerb (else next to the
    middle; on a one-way road that is its left side, as traffic keeps right), 64 / 128 on a two-way road, only the
    forward / backward way has one. 0 where no route runs along the block."""
    road = x.get('ROAD') or ''
    for names, outer, dirs, R in routes:
        if not any(road.startswith(n) for n in names): continue
        ok = True
        for f in (.15, .5, .85):
            p = line.interpolate(f, normalized=True); q = line.interpolate(min(1, f + .05), normalized=True)
            if R.distance(p) > 60: ok = False; break
            t = R.project(p); a = R.interpolate(max(0, t - 5)); b = R.interpolate(min(R.length, t + 5))
            u = (q.x - p.x, q.y - p.y); v = (b.x - a.x, b.y - a.y); lu, lv = math.hypot(*u), math.hypot(*v)
            if not lu or not lv or abs(u[0] * v[0] + u[1] * v[1]) / lu / lv < .9: ok = False; break
        if not ok: continue
        p = line.interpolate(.5, normalized=True); q = line.interpolate(.55, normalized=True)
        tx, ty = q.x - p.x, q.y - p.y
        head = 'E' if abs(tx) > abs(ty) and tx > 0 else 'W' if abs(tx) > abs(ty) else 'N' if ty > 0 else 'S'
        back = {'E': 'W', 'W': 'E', 'N': 'S', 'S': 'N'}[head]
        f = 8 | (16 if outer else 0)
        if m['one']:
            if dirs and head not in dirs: continue
            return f
        if dirs: f |= 64 if head in dirs else 128 if back in dirs else 0
        return f if not dirs or f & 192 else 0
    return 0


def read_blocks(src, areas=()):
    """[(polygon, record)]. record['KEY'] is NFCL_CODE, made unique: a code the survey uses more than once (239 of them,
    嘉興街-01-順 …) gets ~2, ~3 … on its later records, in the file's order. It keys docs/data/taipei-marks."""
    r = shapefile.Reader(src, encoding='utf-8'); out = []; seen = collections.Counter()
    for s, rec in zip(r.shapes(), r.records()):
        x = rec.as_dict(); c = x['NFCL_CODE'] or ''; seen[c] += 1; x['KEY'] = c if seen[c] == 1 else f'{c}~{seen[c]}'
        if s.shapeType == 0 or len(s.points) < 3: continue
        if areas and x['AREACODE'] not in areas: continue
        g = shape(s.__geo_interface__).buffer(0)
        if g.geom_type == 'MultiPolygon': g = max(g.geoms, key=lambda p: p.area)
        if not g.is_empty: out.append((g, x))
    return out


def index(blocks):
    B = [g.bounds for g, _ in blocks]
    segs = osm_segments((min(b[0] for b in B) - 50, min(b[1] for b in B) - 50, max(b[2] for b in B) + 50, max(b[3] for b in B) + 50))
    return STRtree([s[0] for s in segs]), segs


def main():
    src, out, areas = sys.argv[1], sys.argv[2], set(sys.argv[3:])
    blocks = read_blocks(src, areas); tree, segs = index(blocks)
    feats = []; st = collections.Counter(); area = collections.Counter()
    for g, x in blocks:
        kind, line, m = lanes(g, x, tree, segs); st[kind] += 1
        if kind not in ('junction', 'narrow', 'odd'): area[kind] += g.area
        props = {'code': x['NFCL_CODE'], 'road': x['ROAD'], 'width': x['WIDTH'], 'kind': kind, **(m or {})}
        feats.append(('block', g, props))
        if line is not None: feats.append(('line', line, props))
    gj = {'type': 'FeatureCollection', 'features': [
        {'type': 'Feature', 'properties': {'layer': t, **p},
         'geometry': json.loads(shapely.to_geojson(shapely.transform(g, lambda a: __import__('numpy').array(LL(a[:, 0], a[:, 1])).T)))} for t, g, p in feats]}
    json.dump(gj, open(out, 'w'), ensure_ascii=False)
    tot = sum(area.values()) or 1
    print('blocks:', dict(st))
    print('area of road blocks (not junctions):', {k: f'{v / tot:.0%}' for k, v in area.items()})
    for W in (8, 12, 20):
        sel = [p for t, g, p in feats if t == 'block' and p['kind'] in ('lanes', 'tight', 'none') and (p['width'] or 0) >= W]
        if sel: print(f'  WIDTH >= {W} m: {sum(p["kind"] != "none" for p in sel) / len(sel):.0%} of {len(sel)} blocks have OSM lanes')


if __name__ == '__main__':
    main()

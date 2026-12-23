#!/usr/bin/env python3
"""Street-level imagery targets for reading Taipei's real road markings, one district at a time -> data/taipei-sv/{行政區}.json

  pip install pyshp pyproj shapely
  python3 scripts/taipei-sv-targets.py 大安區 road_pave.shp [--signals-only]

A target is one way into a junction along a surveyed block that has a lane layout (part l of docs/data/taipei, built by
scripts/build-taipei.py, which gives each block its code). For every such block, each way it is driven (forward along its
centre line, and backward on a two-way road) whose end meets a junction (a 路口 block within 3 m, or a signalled junction
within 30 m) is a target:
  id       {district}-{nnn}, numbered by block code then way
  key      the block's code: the key in docs/data/taipei-marks/{行政區}.json
  dir      f (along the centre line) or b (against it)
  heading  bearing of travel at the stop line, degrees from north
  width    the block's surveyed width in metres (WIDTH, or its area over its length where that is clearly wrong)
  osm      the lane count OpenStreetMap gives that way, for reference
  sig      a signalled junction at that end
  check    'dir' where the block has no OpenStreetMap way of its own and its direction was inferred (flag 256): look at the
           traffic first, and don't read it if it runs the other way
  near     a second camera 17 m from the stop line, where arrows, 機車停等區 and the stop line itself can be read
  cam      where the camera stands: on the way's lanes (the middle of its share of the width), 35 m back from the stop
           line, facing the junction. The stop line is taken 2.5 m before the first surveyed crosswalk (part c) the way
           meets near the end of its block, else at the end of the block
  url      the panorama's view there (viewpoint, heading, pitch -15, field of view 90)

Readings go into docs/data/taipei-marks with scripts/taipei-marks.py.
"""
import sys, os, json, math, glob, collections
import shapefile, shapely.ops
from shapely.geometry import shape, LineString, Point
from shapely.strtree import STRtree
from pyproj import Transformer

HERE = os.path.dirname(os.path.abspath(__file__))
TILES = os.path.join(HERE, '..', 'docs', 'data', 'taipei')
OUT = os.path.join(HERE, '..', 'data', 'taipei-sv')
LL = Transformer.from_crs(3826, 4326, always_xy=True).transform
XY = Transformer.from_crs(4326, 3826, always_xy=True).transform
AREAS = {'松山區': '63000010', '信義區': '63000020', '大安區': '63000030', '中山區': '63000040', '中正區': '63000050', '大同區': '63000060',
         '萬華區': '63000070', '文山區': '63000080', '南港區': '63000090', '內湖區': '63000100', '士林區': '63000110', '北投區': '63000120'}
BACK, NEAR, PITCH, FOV = 35.0, 17.0, -15, 90


def url(lng, lat, heading):
    return (f'viewpoint={lat:.7f},{lng:.7f}'
            f'&heading={heading:.0f}&pitch={PITCH}&fov={FOV}')


def bearing(dx, dy): return (math.degrees(math.atan2(dx, dy)) + 360) % 360


def tiles():
    """(lane blocks [(code, one, lf, lb, width, line)], signalled junctions [Point], crosswalks [Polygon]) in TWD97."""
    from shapely.geometry import Polygon
    idx = json.load(open(os.path.join(TILES, 'index.json'))); K = idx['scale']; T = idx['tile']; L, G, C = [], [], []
    for k in idx['keys']:
        t = json.load(open(os.path.join(TILES, k + '.json')))
        for it in t.get('l', []):
            if len(it) < 9: sys.exit('docs/data/taipei has no block codes: rebuild it with scripts/build-taipei.py')
            cls, f, lf, lb, w, tf, tb, e, code = it; x = y = 0; P = []
            for i in range(0, len(e), 2): x += e[i]; y += e[i + 1]; P.append(XY(x / K, y / K))
            L.append((code, bool(f & 1), lf, lb or 0, w / 100, LineString(P), bool(f & 256)))
        a, b = map(int, k.split('_')); x, y = round(a * T * K), round(b * T * K)
        for d in t.get('g', []): x += d[0]; y += d[1]; G.append(Point(XY(x / K, y / K)))
        for kind, ang, e in t.get('c', []):
            x = y = 0; P = []
            for i in range(0, len(e), 2): x += e[i]; y += e[i + 1]; P.append(XY(x / K, y / K))
            if len(P) > 2: C.append(Polygon(P).buffer(0))
    return L, G, C


def stop_at(ln, C, ct):
    """Where the stop line is assumed: 2.5 m (第170條) before the first crosswalk the way meets near the end of its block
    (from 40 m before the end to 15 m past it), else the end of the block."""
    end = Point(ln.coords[-1]); a = ln.interpolate(max(0, ln.length - 10)); ux, uy = end.x - a.x, end.y - a.y; u = math.hypot(ux, uy) or 1
    probe = LineString(list(ln.coords) + [(end.x + ux / u * 15, end.y + uy / u * 15)]); best = None
    for i in ct.query(probe):
        h = C[i].intersection(probe)
        if h.is_empty: continue
        s0 = min(probe.project(Point(q)) for q in getattr(h, 'coords', [])) if h.geom_type == 'LineString' else min(probe.project(Point(q)) for g in getattr(h, 'geoms', [h]) for q in getattr(g, 'coords', []))
        if s0 > ln.length - 40 and (best is None or s0 < best): best = s0
    return (best - 2.5) if best is not None else ln.length


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    if len(args) < 2 or args[0] not in AREAS: sys.exit(__doc__)
    name, src, only_sig = args[0], args[1], '--signals-only' in sys.argv
    r = shapefile.Reader(src, encoding='utf-8'); codes, junc = set(), []
    seen = collections.Counter()
    for s, rec in zip(r.shapes(), r.records()):
        x = rec.as_dict(); c = x['NFCL_CODE'] or ''; seen[c] += 1; key = c if seen[c] == 1 else f'{c}~{seen[c]}'
        if s.shapeType == 0 or len(s.points) < 3: continue
        if x['AREACODE'] == AREAS[name]: codes.add(key)
        if c.endswith('路口'): junc.append(shape(s.__geo_interface__).buffer(0))
    jt, (L, G, C) = STRtree(junc), tiles()
    gt, ct = STRtree(G), STRtree(C)
    out = []
    for code, one, lf, lb, w, line, guess in sorted(L, key=lambda b: b[0]):
        if not any(c in codes for c in code.split('+')): continue
        for d in ('f',) if one else ('f', 'b'):
            ln = line if d == 'f' else LineString(list(line.coords)[::-1])
            end = Point(ln.coords[-1])
            sig = any(G[i].distance(end) < 30 for i in gt.query(end.buffer(30)))
            mouth = any(junc[i].distance(end) < 3 for i in jt.query(end.buffer(3)))
            if not (sig or mouth) or (only_sig and not sig): continue
            a = ln.interpolate(max(0, ln.length - 10)); heading = bearing(end.x - a.x, end.y - a.y)
            # the camera: 35 m back along the line (on past its start, straight, if the block is shorter), then out to the
            # middle of this way's lanes: on a two-way road the right-hand part of the width, shared by OpenStreetMap's counts
            n_me, n_other = (lf, lb) if d == 'f' else (lb, lf)
            S = stop_at(ln, C, ct)
            if S < ln.length - .5: ln = shapely.ops.substring(ln, 0, S) if S > 1 else ln
            side = 0 if one else w / 2 - w * n_me / max(1, n_me + n_other) / 2
            if ln.length >= BACK:
                p = ln.interpolate(ln.length - BACK); q = ln.interpolate(min(ln.length, ln.length - BACK + 2))
            else:
                q0 = ln.interpolate(0); q1 = ln.interpolate(min(ln.length, 5)); ux, uy = q1.x - q0.x, q1.y - q0.y; u = math.hypot(ux, uy) or 1
                p = Point(q0.x - ux / u * (BACK - ln.length), q0.y - uy / u * (BACK - ln.length)); q = q1
            tx, ty = q.x - p.x, q.y - p.y; tl = math.hypot(tx, ty) or 1
            cx, cy = p.x + ty / tl * side, p.y - tx / tl * side          # to the right of travel
            lng, lat = LL(cx, cy)
            h = math.radians(heading); nlng, nlat = LL(cx + math.sin(h) * (BACK - NEAR), cy + math.cos(h) * (BACK - NEAR))
            out.append({'key': code, 'dir': d, 'heading': round(heading), 'width': round(w, 2), 'osm': n_me, 'sig': sig,
                        'cam': [round(lng, 7), round(lat, 7)], 'url': url(lng, lat, heading),
                        'near': url(nlng, nlat, heading), **({'check': 'dir'} if guess else {})})
    for i, t in enumerate(out): t['id'] = f'{name[:-1]}-{i + 1:03d}'
    out = [{'id': t.pop('id'), **t} for t in out]
    os.makedirs(OUT, exist_ok=True)
    f = os.path.join(OUT, name + '.json')
    json.dump(out, open(f, 'w'), ensure_ascii=False, indent=0)
    print(f'{len(out)} targets ({sum(t["sig"] for t in out)} signalled) -> {os.path.relpath(f)}')


if __name__ == '__main__':
    main()

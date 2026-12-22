#!/usr/bin/env python3
"""The marks inside a junction, from street-level imagery (data/taipei-sv/junctions.txt; procedure in data/taipei-sv/README.md).

  python3 scripts/taipei-sv-junction.py urls 大安-062 大安-070 ...        the junction's approaches: street-level imagery links to shoot
  python3 scripts/taipei-sv-junction.py plan SHOTS.json OUT.png           the shots laid flat, over the city's outlines
  python3 scripts/taipei-sv-junction.py ll SHOTS.json x,y x,y ...         plan metres -> lat,lng for junctions.txt

SHOTS.json: {"center": [lng, lat], "shots": [{"img", "lat", "lng", "h", "pitch": -25, "sx": 0, "sy": 0, "dh": 0}, ...]}.
lat and lng are where the panorama itself stands. sx, sy (metres east, north) and dh (degrees) move a shot
until its crosswalk lies on the city's outline (red). The camera is taken to be 2.5 m up with a 90 degree vertical view.
Things standing up are smeared outwards; only what is painted on the road is true. Needs opencv-python-headless, numpy.
"""
import sys, os, json, math, glob

HERE = os.path.dirname(os.path.abspath(__file__))
TILES = os.path.join(HERE, '..', 'docs', 'data', 'taipei')
SV = os.path.join(HERE, '..', 'data', 'taipei-sv')
R, PX = 34, 14                                   # half the plan's side in metres, pixels a metre
KY = 111132.95
kx = lambda lat: 111319.49 * math.cos(math.radians(lat))


def urls(ids):
    T = {t['id']: t for f in glob.glob(os.path.join(SV, '*區.json')) for t in json.load(open(f))}; P = []
    for i in ids:
        t = T[i]; h = math.radians(t['heading']); lng, lat = t['cam']
        go = lambda d: (lat + math.cos(h) * d / KY, lng + math.sin(h) * d / kx(lat))
        P.append(go(52))
        for name, d, pitch in (('路口內', 30, -25), ('上游', -30, -15)):
            a, b = go(d); print(f"{i} {name} viewpoint={a:.7f},{b:.7f}&heading={t['heading']}&pitch={pitch}&fov=90")
    print('center', json.dumps([round(sum(p[1] for p in P) / len(P), 7), round(sum(p[0] for p in P) / len(P), 7)]))


def outlines(c):
    idx = json.load(open(os.path.join(TILES, 'index.json'))); K, T = idx['scale'], idx['tile']; C, S = [], []
    for i in (-1, 0, 1):
        for j in (-1, 0, 1):
            f = os.path.join(TILES, f'{int(c[0] // T) + i}_{int(c[1] // T) + j}.json')
            if not os.path.exists(f): continue
            t = json.load(open(f))
            def d(e):
                x = y = 0; o = []
                for q in range(0, len(e), 2): x += e[q]; y += e[q + 1]; o.append(((x / K - c[0]) * kx(c[1]), (y / K - c[1]) * KY))
                return o
            C += [d(q[2]) for q in t.get('c', [])]; S += [d(r) for q in t.get('s', []) for r in q]
    return C, S


def plan(J, out):
    import numpy as np, cv2
    c = J['center']; N = 2 * R * PX; C, S = outlines(c); tiles = []
    X, Y = np.meshgrid(np.arange(N) / PX - R, R - np.arange(N) / PX)
    q = lambda A: np.array([[(x + R) * PX, (R - y) * PX] for x, y in A], np.int32)
    for s in J['shots']:
        im = cv2.imread(s['img']); H, W = im.shape[:2]; F = H / 2; p = math.radians(-s.get('pitch', -25)); hh = 2.5
        dx = X - (s['lng'] - c[0]) * kx(c[1]) - s.get('sx', 0); dy = Y - (s['lat'] - c[1]) * KY - s.get('sy', 0); r = math.radians(s['h'] + s.get('dh', 0))
        fw = dx * math.sin(r) + dy * math.cos(r); rt = dx * math.cos(r) - dy * math.sin(r)
        z = fw * math.cos(p) + hh * math.sin(p); v = hh * math.cos(p) - fw * math.sin(p); zz = np.maximum(z, .2)
        u = np.where(z > .2, W / 2 + F * rt / zz, -9).astype('f4'); w = np.where(z > .2, H / 2 + F * v / zz, -9).astype('f4')
        o = cv2.remap(im, u, w, cv2.INTER_LINEAR, borderValue=(40, 40, 40))
        cv2.polylines(o, [q(A) for A in C], 1, (0, 0, 255), 1); cv2.polylines(o, [q(A) for A in S], 1, (255, 160, 0), 1)
        for g in range(-30, 31, 5):
            a = (g + R) * PX; col = (0, 255, 255) if g % 10 == 0 else (0, 120, 120)
            cv2.line(o, (a, 0), (a, N), col, 1); cv2.line(o, (0, a), (N, a), col, 1)
            cv2.putText(o, str(g), (a + 2, 12), 0, .4, (255, 255, 255), 1); cv2.putText(o, str(-g), (2, a - 2), 0, .4, (255, 255, 255), 1)
        tiles.append(o)
    if len(tiles) % 2: tiles.append(np.zeros_like(tiles[0]))
    cv2.imwrite(out, np.vstack([np.hstack(tiles[i:i + 2]) for i in range(0, len(tiles), 2)]))


def main():
    a = sys.argv[1:]
    if len(a) < 2 or a[0] not in ('urls', 'plan', 'll'): sys.exit(__doc__)
    if a[0] == 'urls': return urls(a[1:])
    J = json.load(open(a[1])); c = J['center']
    if a[0] == 'plan': return plan(J, a[2])
    for p in a[2:]: x, y = map(float, p.split(',')); print(f'{c[1] + y / KY:.7f},{c[0] + x / kx(c[1]):.7f}')


if __name__ == '__main__': main()

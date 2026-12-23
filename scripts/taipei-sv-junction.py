#!/usr/bin/env python3
"""The marks inside a junction, from street-level imagery (data/taipei-sv/junctions.txt; procedure in data/taipei-sv/README.md).

  python3 scripts/taipei-sv-junction.py urls 大安-062 大安-070 ...        the junction's approaches: street-level imagery links to shoot
  python3 scripts/taipei-sv-junction.py plan SHOTS.json OUT.png           the shots laid flat, over the city's outlines
  python3 scripts/taipei-sv-junction.py ll SHOTS.json x,y x,y ...         plan metres -> lat,lng for junctions.txt
  python3 scripts/taipei-sv-junction.py list [N]                          signalled junctions not done yet, the busiest first
  python3 scripts/taipei-sv-junction.py shots lng,lat                     the standard set of views round one
  python3 scripts/taipei-sv-junction.py put lng,lat FILE                  append FILE to junctions.txt and number its marks; @x,y in it is metres
                                                                          east and north of the centre. One junction a FILE;
                                                                          nothing is written if a mark is wrong or far away

SHOTS.json: {"center": [lng, lat], "shots": [{"img", "lat", "lng", "h", "pitch": -25, "sx": 0, "sy": 0, "dh": 0}, ...]}.
lat and lng are where the panorama itself stands. sx, sy (metres east, north) and dh (degrees) move a shot
until its crosswalk lies on the city's outline (red). Optional: "box": [x0, y0, x1, y1] in metres, "zoom" and "cols" crop
and enlarge every shot's plan; "at": [x, y] moves the plan's middle, the labels staying metres from the centre. The camera is taken to be 2.5 m up with a 90 degree vertical view.
Things standing up are smeared outwards; only what is painted on the road is true. Needs opencv-python-headless, numpy.
"""
import sys, os, re, json, math, glob

HERE = os.path.dirname(os.path.abspath(__file__))
TILES = os.path.join(HERE, '..', 'docs', 'data', 'taipei')
SV = os.path.join(HERE, '..', 'data', 'taipei-sv')
PANO = os.environ.get('PANO_URL', '')          # what goes before viewpoint=... in a panorama's address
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
            a, b = go(d); print(f"{i} {name} {PANO}viewpoint={a:.7f},{b:.7f}&heading={t['heading']}&pitch={pitch}&fov=90")
    print('center', json.dumps([round(sum(p[1] for p in P) / len(P), 7), round(sum(p[0] for p in P) / len(P), 7)]))


def near(a, b): return math.hypot((a[0] - b[0]) * kx(b[1]), (a[1] - b[1]) * KY)


def signalled():
    """Each signalled approach of the survey targets, moved on to the junction it runs into."""
    O = []
    for f in glob.glob(os.path.join(SV, '*區.json')):
        if '補充' in f: continue
        for t in json.load(open(f)):
            if t.get('sig'): h = math.radians(t['heading']); x, y = t['cam']; O.append((x + math.sin(h) * 50 / kx(y), y + math.cos(h) * 50 / KY, t))
    return O


def todo(n):
    A = signalled(); par = list(range(len(A)))
    def root(i):
        while par[i] != i: i = par[i]
        return i
    for i in range(len(A)):
        for j in range(i):
            if near(A[i], A[j]) < 35: par[root(i)] = root(j)
    G = {}
    for i, a in enumerate(A): G.setdefault(root(i), []).append(a)
    done = [tuple(map(float, reversed(m))) for m in re.findall(r'(\d+\.\d+),(\d+\.\d+)', open(os.path.join(SV, 'junctions.txt')).read())]
    held = [tuple(map(float, l.split('|')[1].split(','))) for l in open(os.path.join(SV, 'junctions-held.txt')) if l[0] not in '#\n']
    L = []
    for g in G.values():
        c = [sum(a[k] for a in g) / len(g) for k in (0, 1)]
        if not any(near(d, c) < 45 for d in done + held): L.append((-len(g), g[0][2]['id'], c, g))
    L.sort(key=lambda r: r[:2]); print(len(L), 'junctions left,', sum(r[0] < -1 for r in L), 'with two approaches or more')
    for _, _, c, g in L[:n]: print(f'{c[0]:.7f},{c[1]:.7f}', ' '.join(f"{a[2]['id']} {a[2]['key']}({a[2]['heading']})" for a in g))


def shots(c):
    H = []
    for a in signalled():
        if near(a, c) < 45:
            for h in (a[2]['heading'], (a[2]['heading'] + 180) % 360):
                if not any(abs((h - o + 180) % 360 - 180) < 30 for o in H): H.append(h)
    def go(name, h, along, right, look, pitch):
        r = math.radians(h); x = math.sin(r) * along + math.cos(r) * right; y = math.cos(r) * along - math.sin(r) * right
        print(f'{name} viewpoint={c[1] + y / KY:.7f},{c[0] + x / kx(c[1]):.7f}&heading={round(look) % 360}&pitch={pitch}')
    print(f'{PANO}<below>&fov=90')
    for h in sorted(H): go(f'{h} in', h, -26, 6, h, -25); go(f'{h} upstream', h, -48, 6, h, -20); go(f'{h} back', h, -22, 6, h + 180, -20); go(f'{h} out', h, 26, 6, h, -20)
    for h in sorted(H)[:2]: go(f'{h + 60} middle', h, -6, 6, h + 60, -25)


def put(c, f):
    m = lambda g: f'{c[1] + float(g[2]) / KY:.7f},{c[0] + float(g[1]) / kx(c[1]):.7f}'
    t = re.sub(r'@(-?[\d.]+),(-?[\d.]+)', m, open(f).read()).strip(); p = os.path.join(SV, 'junctions.txt'); old = open(p).read().rstrip('\n')
    name = t.split('\n')[0]
    if name[0] != '#': sys.exit('the first line is #name')
    more = [l for l in t.split('\n')[1:] if l.startswith('#')]
    if more: sys.exit(f'nothing written: one junction a file, and {f} also has {" ".join(more)}')
    import importlib.util
    s = importlib.util.spec_from_file_location('marks', os.path.join(HERE, 'taipei-sv-marks.py')); mk = importlib.util.module_from_spec(s); s.loader.exec_module(mk)
    for l in t.split('\n')[1:]:
        if l.strip() and l[0] != '?' and l.split('|')[0] not in mk.TYPES: sys.exit(f'nothing written: unknown line {l}')
    for _, _, k, num, body, _ in mk.rows(t.split('\n')):                 # another junction's marks, or the wrong centre
        Q = mk.LL.findall(body)
        if not Q: sys.exit(f'nothing written: no coordinates in {body[:80]}')
        far = min(near((float(b), float(a)), c) for a, b in Q)
        if far > (90 if k == 'BL' else 60): sys.exit(f'nothing written: {far:.0f} m from the centre: {body[:80]}')
    for o, p2 in middles(mk, old.split('\n')).items():
        d = near(p2, c)
        if o == name[1:].strip() and d > 30: sys.exit(f'nothing written: {name} is already {d:.0f} m from here')
        if o != name[1:].strip() and d < 30: sys.exit(f'nothing written: this is {o} ({d:.0f} m away)')
    t = re.sub(r'(?m)^\?中心\|.*\n?', '', t).rstrip('\n') + f'\n?中心|{c[1]:.7f},{c[0]:.7f}'
    # written again: replaced. A mark that has not changed keeps its number, a number that is gone stays taken
    pat = rf'(?m)^{re.escape(name)}\n(?:(?!#).*\n?)*'; was = re.search(pat, old + '\n'); T = t.split('\n')
    if was:
        W = was[0].rstrip('\n').split('\n'); R = [r for r in mk.rows(W) if r[3]]; T += [l for l in W if l.startswith('?刪除|') and l not in T]
        for q in ('?核|', '?側|'):                                        # the checklist's answers stay unless given anew
            if not any(l.startswith(q) for l in T): T += [l for l in W if l.startswith(q)]
        for i, _, k, num, body, src in list(mk.rows(T)):
            if not num and (o := next((r for r in R if r[4] == body), None)): T[i] = W[o[0]]
        kept = {r[3] for r in mk.rows(T)}; T += [f'?刪除|{r[3]}|重寫' for r in R if r[3] not in kept and r[2] != 'BL']
        old = re.sub(pat, '', old + '\n').rstrip('\n')
    L = (old + '\n' + '\n'.join(T)).split('\n'); mk.number(L); E = mk.check(L)
    if E: sys.exit('\n'.join(['nothing written:'] + E))
    mk.save(L); print(name, sum(r[1] == name[1:].strip() for r in mk.rows(L)), 'marks')


def middles(mk, L):
    P = {}
    for _, n, k, _, body, _ in mk.rows(L):
        if k != 'BL': P.setdefault(n, []).append(mk.middle(body))
    return {n: [(min(q[i] for q in p) + max(q[i] for q in p)) / 2 for i in (1, 0)] for n, p in P.items()}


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
    c0 = J['center']; ax, ay = J.get('at', [0, 0]); c = [c0[0] + ax / kx(c0[1]), c0[1] + ay / KY]; N = 2 * R * PX; C, S = outlines(c); tiles = []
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
        B = J.get('box'); z = J.get('zoom', 1)                              # metres from the centre
        if B: x0, y0, x1, y1 = B; o = o[max(0, int((R - y1 + ay) * PX)):int((R - y0 + ay) * PX), max(0, int((x0 - ax + R) * PX)):int((x1 - ax + R) * PX)]
        else: x0, y0, x1, y1 = ax - R, ay - R, ax + R, ay + R
        if z != 1: o = cv2.resize(o, None, fx=z, fy=z, interpolation=cv2.INTER_CUBIC)
        o = np.ascontiguousarray(o); k = PX * z
        for g in range(math.ceil(x0 / 5) * 5, int(x1) + 1, 5):
            a = int((g - x0) * k); cv2.line(o, (a, 0), (a, o.shape[0]), (0, 255, 255) if g % 10 == 0 else (0, 120, 120), 1); cv2.putText(o, str(g), (a + 2, 12), 0, .4, (255, 255, 255), 1)
        for g in range(math.ceil(y0 / 5) * 5, int(y1) + 1, 5):
            a = int((y1 - g) * k); cv2.line(o, (0, a), (o.shape[1], a), (0, 255, 255) if g % 10 == 0 else (0, 120, 120), 1); cv2.putText(o, str(g), (2, a - 2), 0, .4, (255, 255, 255), 1)
        tiles.append(o)
    n = J.get('cols', 2)
    while len(tiles) % n: tiles.append(np.zeros_like(tiles[0]))
    cv2.imwrite(out, np.vstack([np.hstack(tiles[i:i + n]) for i in range(0, len(tiles), n)]))


def main():
    a = sys.argv[1:]
    if a[:1] == ['list']: return todo(int(a[1]) if len(a) > 1 else 20)
    if len(a) < 2 or a[0] not in ('urls', 'plan', 'll', 'shots', 'put'): sys.exit(__doc__)
    if a[0] in ('shots', 'put'): c = list(map(float, a[1].split(','))); return shots(c) if a[0] == 'shots' else put(c, a[2])
    if a[0] == 'urls': return urls(a[1:])
    J = json.load(open(a[1])); c = J['center']
    if a[0] == 'plan': return plan(J, a[2])
    for p in a[2:]: x, y = map(float, p.split(',')); print(f'{c[1] + y / KY:.7f},{c[0] + x / kx(c[1]):.7f}')


if __name__ == '__main__': main()

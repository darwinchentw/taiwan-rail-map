#!/usr/bin/env python3
"""The government's aerial photographs (NLSC WMTS) as the measure for a junction's marks. They tell WHERE a line is; WHAT it is, and
whether it is still there, is for street-level imagery (data/taipei-sv/README.md): the photographs are from 2024 or before.

  python3 scripts/taipei-ortho.py list [N]                       junctions not done yet that no viaduct, bridge or elevated railway covers
  python3 scripts/taipei-ortho.py view NAME|lng,lat OUT.png [at=x,y] [r=35] [layer=PHOTO2,PHOTO2024] [marks=0] [ids=1] [grid=0]
                                                                 the photographs side by side, metres from the centre; NAME draws its marks
  python3 scripts/taipei-ortho.py check NAME [NAME ...]          how far each mark lies from the paint, changing nothing
  python3 scripts/taipei-ortho.py snap lng,lat FILE [reach=1.2]
                                                                 FILE is what `taipei-sv-junction.py put` takes, its lines given roughly
                                                                 (0.5 m will do): writes FILE.snap with them moved on to the paint
  python3 scripts/taipei-ortho.py fix NAME ID [ID ...]           the same for marks already in junctions.txt, written back

The photographs lie about 0.7 m east of the city's own data (24 junctions, the same in both layers), and the map is the city's: every
photograph is first laid on the city's crosswalks, so what comes out is in the map's frame. Never take coordinates from a bare tile.
Lines (GL WL LN SL BX) follow the paint point by point, LT moves as a box, CW as a field of bars, only across the walk.
snap and fix also draw FILE.snap.png / /tmp/taipei-ortho/NAME.png, red before and green after: LOOK AT IT. A line can be taken for the
one beside it; put a wrong one back by hand.
Nothing is moved where the paint is not clear (trees, shade, vehicles, worn): it is reported 看不清 and keeps its place.
check, snap and fix read PHOTO2; layer=PHOTO2024 reads the other one, for what is in shade or under a vehicle there.
AR SY TX CH YB BL are left alone: look at `view`. Needs opencv-python-headless, numpy. Tiles are kept in ~/.cache/nlsc.
Source of the photographs: 內政部國土測繪中心."""
import sys, os, re, json, math, glob, subprocess, importlib.util
from concurrent.futures import ThreadPoolExecutor
import numpy as np, cv2

HERE = os.path.dirname(os.path.abspath(__file__)); DATA = os.path.join(HERE, '..', 'docs', 'data')


def load(n):
    s = importlib.util.spec_from_file_location(n.replace('-', '_'), os.path.join(HERE, n + '.py')); m = importlib.util.module_from_spec(s); s.loader.exec_module(m); return m


jn, mk = load('taipei-sv-junction'), load('taipei-sv-marks')
Z, PX, CACHE = 20, 10, os.path.expanduser('~/.cache/nlsc')      # zoom (0.135 m a pixel, 21 is empty); pixels a metre of our plans
LAYERS = ['PHOTO2', 'PHOTO2024']                                # the clean one; one with other shade and traffic, often older


# ---------------------------------------------------------------- the photograph
def tile(a):
    l, x, y = a; f = os.path.join(CACHE, l, f'{Z}_{x}_{y}.jpg')
    for n in range(3):
        if not os.path.exists(f):
            os.makedirs(os.path.dirname(f), exist_ok=True)
            subprocess.run(['curl', '-sS', '-f', '-m', '30', '-o', f + '.part', f'https://wmts.nlsc.gov.tw/wmts/{l}/default/GoogleMapsCompatible/{Z}/{y}/{x}'], stderr=subprocess.DEVNULL)
            if os.path.exists(f + '.part'): os.replace(f + '.part', f)
        im = cv2.imread(f) if os.path.exists(f) else None
        if im is not None: return x, y, im[:256, :256]
        if os.path.exists(f): os.remove(f)
    sys.exit(f'航照圖磚抓不到：{l} {Z}/{y}/{x}')


def photo(c, r, layer='PHOTO2', at=(0, 0)):
    """the plan r metres each way from c + at: north up, PX pixels a metre"""
    n = 2 ** Z * 256; N = int(2 * r * PX); g = (np.arange(N) + .5) / PX - r
    X = (c[0] + (g + at[0]) / jn.kx(c[1]) + 180) / 360 * n
    la = np.radians(c[1] + (at[1] - g) / jn.KY); Y = (1 - np.arcsinh(np.tan(la)) / math.pi) / 2 * n
    x0, x1, y0, y1 = int(X[0] - 2) // 256, int(X[-1] + 2) // 256, int(Y[0] - 2) // 256, int(Y[-1] + 2) // 256
    im = np.zeros(((y1 - y0 + 1) * 256, (x1 - x0 + 1) * 256, 3), np.uint8)
    with ThreadPoolExecutor(6) as p:
        for x, y, t in p.map(tile, [(layer, x, y) for x in range(x0, x1 + 1) for y in range(y0, y1 + 1)]): im[(y - y0) * 256:(y - y0 + 1) * 256, (x - x0) * 256:(x - x0 + 1) * 256] = t
    mx, my = np.meshgrid((X - x0 * 256 - .5).astype('f4'), (Y - y0 * 256 - .5).astype('f4'))
    return cv2.remap(im, mx, my, cv2.INTER_CUBIC)


def lift(im):
    """shade made lighter, for the eye"""
    l = cv2.cvtColor(im, cv2.COLOR_BGR2LAB); l[..., 0] = cv2.createCLAHE(2.5, (6, 6)).apply(l[..., 0]); return cv2.cvtColor(l, cv2.COLOR_LAB2BGR)


def paint(im):
    """0..1: how much narrower and brighter than the road around it, against the road's own unevenness there"""
    g = cv2.cvtColor(im, cv2.COLOR_BGR2GRAY); k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (11, 11))
    t = cv2.morphologyEx(g, cv2.MORPH_TOPHAT, k).astype('f4'); b = cv2.GaussianBlur(cv2.morphologyEx(g, cv2.MORPH_OPEN, k), (0, 0), 6).astype('f4')
    return np.clip(t / (b * .45 + 6), 0, 1)                      # shade is darker, and so is the paint in it


# ---------------------------------------------------------------- marks on the paint, in metres from the centre
USUAL = (.7, -.1)                                               # metres east, north: the photographs from the city's data


class Field:
    """a photograph in the map's frame"""
    def __init__(s, c, r=45, layer='PHOTO2', gone=(), new=()):
        s.c, s.r, s.layer = c, r, layer; s.set(photo(c, r, layer)); s.off, s.how = USUAL, '一般值'
        Q = [q for q in jn.outlines(c)[0] if np.hypot(*np.mean(q, 0)) < 38 and not any(cv2.pointPolygonTest(np.array(q, 'f4'), g, False) >= 0 for g in gone)]
        s.walks = Q + list(new)
        if len(Q) > 1:
            e, n, v = shift(s, Q, near=USUAL)
            if v > .12 and math.dist((e, n), USUAL) < .8: s.off, s.how = (e, n), f'{len(Q)} 條市府行穿線'
        s.set(photo(c, r, layer, s.off))
    def set(s, im): s.im = im; s.p = paint(im); s.fine = cv2.GaussianBlur(s.p, (0, 0), 1)
    def at(s, P, f=None):
        P = np.asarray(P, 'f4'); return cv2.remap(s.fine if f is None else f, ((P[..., 0] + s.r) * PX - .5).astype('f4').reshape(-1, 1), ((s.r - P[..., 1]) * PX - .5).astype('f4').reshape(-1, 1), cv2.INTER_LINEAR).reshape(P.shape[:-1])


def walk(P, step=.25):
    """points every step along a line, their normals, and how far along each vertex is"""
    P = np.asarray(P, float); d = np.hypot(*np.diff(P, axis=0).T); a = np.concatenate([[0], np.cumsum(d)]); n = max(2, int(a[-1] / step) + 1); s = np.linspace(0, a[-1], n)
    Q = np.stack([np.interp(s, a, P[:, i]) for i in (0, 1)], 1); w = min(9, n - (n % 2 == 0)); T = np.gradient(Q, axis=0)
    if w >= 3: T = np.stack([np.convolve(np.pad(T[:, i], w // 2, 'edge'), np.ones(w) / w, 'valid') for i in (0, 1)], 1)
    T /= np.maximum(np.hypot(*T.T), 1e-9)[:, None]; return Q, np.stack([-T[:, 1], T[:, 0]], 1), s, a


def follow(F, P, reach, apart=0):
    """-> (the line moved on to the paint, metres moved along the normals (median), how sure 0..1). apart: P is the middle of two lines, that far apart"""
    Q, N, s, a = walk(P); O = np.arange(-reach, reach + .01, .1); V = sum(F.at(Q[:, None] + (O + e)[None, :, None] * N[:, None]) for e in (-apart / 2, apart / 2)) / 2
    # a smooth way through the offsets: the paint it gains less the turning it costs, dashes bridged by the smoothness
    C = np.full(V.shape, -1e9); B = np.zeros(V.shape, int); C[0] = V[0] - .02 * abs(O); W = 2
    for i in range(1, len(Q)):
        for d in range(-W, W + 1):
            m = np.full(len(O), -1e9); lo, hi = max(0, d), min(len(O), len(O) + d); m[lo - d:hi - d] = C[i - 1][lo:hi] - .35 * abs(d); b = m > C[i]; C[i][b] = m[b]; B[i][b] = np.arange(len(O))[b] + d
        C[i] += V[i] - .02 * abs(O)
    k = int(C[-1].argmax()); K = [k]
    for i in range(len(Q) - 1, 0, -1): k = B[i][k]; K.append(k)
    K = K[::-1]; off = O[K]; on = V[np.arange(len(Q)), K]
    side = np.median(V, axis=1); sure = float(((on > .3) & (on > side + .15)).mean())
    off = np.convolve(np.pad(off, 4, 'edge'), np.ones(9) / 9, 'valid') if len(off) > 8 else np.full(len(off), np.median(off))
    M = np.stack([np.interp(a, s, off * N[:, i]) for i in (0, 1)], 1); return np.asarray(P) + M, off, sure


def climb(score, x, S):
    b = score(x); S = np.array(S, float)
    while S.max() > .04:
        better = False
        for i in range(len(x)):
            for d in (-S[i], S[i]):
                y = x.copy(); y[i] += d; v = score(y)
                if v > b + 1e-6: x, b, better = y, v, True
        if not better: S = S / 2
    return x, b


def rect(m, u, w, l):
    v = np.array([-u[1], u[0]]); return np.array([m + u * a * l / 2 + v * b * w / 2 for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1))])


def box(F, m, h, w, l, reach):
    """a painted frame, w across the way h and l along it -> (middle, w, l, sure)"""
    u = np.array([math.sin(math.radians(h)), math.cos(math.radians(h))]); m = np.array(m, float)
    def sides(x):
        R = rect(m + x[:2], u, max(x[2], .8), max(x[3], .8)); return [F.at(np.linspace(R[i], R[(i + 1) % 4], 24)).mean() for i in range(4)]
    f = lambda x: (lambda s: sum(s) / 4 + min(s) * .5)(sides(x)) - .02 * np.abs(x[:2]).sum() - .04 * (abs(x[2] - w) + abs(x[3] - l))
    best = max(((f(np.array([a, b, w, l])), a, b) for a in np.arange(-reach, reach + .01, .2) for b in np.arange(-reach, reach + .01, .2)))
    x, _ = climb(f, np.array([best[1], best[2], w, l], float), [.2, .2, .3, .3]); s = sides(x); return m + x[:2], x[2], x[3], float(sorted(s)[1])


def bars(F, Q):
    """how much more paint inside a crosswalk's outline than along its long sides outside it, by the shift"""
    q = lambda A: np.round([[(x + F.r) * PX, (F.r - y) * PX] for x, y in A]).astype(np.int32); a = np.zeros(F.p.shape, np.uint8); cv2.fillPoly(a, [q(Q)], 1)
    o = cv2.dilate(a, np.ones((2 * PX + 1, 2 * PX + 1), np.uint8)) - a; return a, o


def shift(F, Qs, reach=2.5, near=None, way=None):
    """crosswalks moved together -> (east, north, how much more paint inside than round them); near: where it is likely to be;
    way: do not move along it"""
    a = np.zeros(F.p.shape, 'f4'); o = a.copy()
    for Q in Qs: i, j = bars(F, Q); a = np.maximum(a, i); o = np.maximum(o, j)
    o = o * (a == 0); k = int(reach * PX); K = a / max(a.sum(), 1) - o / max(o.sum(), 1); pad = cv2.copyMakeBorder(F.p, k, k, k, k, cv2.BORDER_CONSTANT)
    R = cv2.matchTemplate(pad, K, cv2.TM_CCORR); g = np.arange(-k, k + 1) / PX; e, n = np.meshgrid(g, -g); x, y = near or (0, 0)
    i, j = np.unravel_index((R - .04 * np.hypot(e - x, n - y) - (0 if way is None else 9 * (abs(e * way[0] + n * way[1]) > .08))).argmax(), R.shape); return float(e[i, j]), float(n[i, j]), float(R[i, j])


# ---------------------------------------------------------------- junctions.txt
rel = lambda c, la, lo: ((lo - c[0]) * jn.kx(c[1]), (la - c[1]) * jn.KY)
geo = lambda c, p: f'{c[1] + p[1] / jn.KY:.7f},{c[0] + p[0] / jn.kx(c[1]):.7f}'
pts = lambda c, t: [rel(c, float(a), float(b)) for a, b in mk.LL.findall(t)]
LINES = {'GL': .28, 'WL': .28, 'BX': .45, 'SL': .5, 'LN': .5}   # how sure is sure enough; dashes are half gaps


def place(F, body, reach):
    """a mark's text -> (the text on the paint, what was done, metres moved, True where it was clear)"""
    f = body.split('|'); k = f[0]; c = F.c
    if k == 'LN':                                                # a guide line among a crosswalk's bars cannot be told from them
        m = np.mean(pts(c, f[1]), 0)
        if any(cv2.pointPolygonTest(np.array(q, 'f4'), tuple(map(float, m)), False) >= 0 for q in F.walks): return body, '在行穿線裡，和斑馬紋分不開', 0, False
    if k in LINES:
        G = [1] if k != 'WL' else range(1, len(f)); D, U = [], []
        for i in G:
            P = pts(c, f[i])
            if len(P) < 2 or max(abs(v) for p in P for v in p) > F.r - reach - 1: return body, '超出航照範圍', 0, False
            q, off, sure = follow(F, P, reach, float(f[2]) if k == 'BX' else 0); U.append(sure)
            if sure >= LINES[k] and np.median(abs(off)) < reach - .15: f[i] = ';'.join(geo(c, p) for p in q); D.append(float(np.median(abs(off))))
        if len(D) < len(U): f, D = body.split('|'), []              # all of its lines or none: it would be bent
        t = '清楚 ' + '／'.join(f'{u:.0%}' for u in U) + ('' if D or min(U) < LINES[k] else '，在搜尋範圍邊緣，可能是別條線')
        return '|'.join(f), t, max(D, default=0), bool(D)
    if k == 'LT':
        P = pts(c, f[1])[0]; h, w, l = map(float, f[2:5]); m, w2, l2, sure = box(F, P, h, w, l, reach); d = math.dist(m, P)
        if sure < .5 or abs(w2 - w) > 1.2 or abs(l2 - l) > 1.2 or d > reach: return body, f'清楚 {sure:.0%}' + ('，但大小或位置差太多，可能是別的框' if sure >= .5 else ''), 0, False
        f[1], f[3], f[4] = geo(c, m), f'{w2:.1f}'.rstrip('0').rstrip('.'), f'{l2:.1f}'.rstrip('0').rstrip('.')
        return '|'.join(f), f'清楚 {sure:.0%}，{w:g}×{l:g} → {f[3]}×{f[4]}', d, True
    if k == 'CW':
        P = pts(c, f[1]); u = np.subtract(P[1], P[0]); u = u / np.hypot(*u); e, n, v = shift(F, [P], reach, way=u)      # its bars repeat along the walk: only across it
        if v < .15: return body, f'對比 {v:.2f}', 0, False
        f[1] = ';'.join(geo(c, (x + e, y + n)) for x, y in P); return '|'.join(f), f'對比 {v:.2f}', math.hypot(e, n), True
    return None


def centre(L, name):
    for l, n in mk.walk(L):
        if n == name and l.startswith('?中心|'): return list(map(float, reversed(l.split('|')[1].split(','))))
    P = [mk.middle(b) for _, n, k, _, b, _ in mk.rows(L) if n == name and k != 'BL']
    if not P: sys.exit(f'junctions.txt 沒有 {name}')
    return [(min(p[i] for p in P) + max(p[i] for p in P)) / 2 for i in (1, 0)]


def field(L, name, c, layer='PHOTO2'):
    M = [(k, pts(c, b)) for _, n, k, _, b, _ in mk.rows(L) if name in (n, None)]; return Field(c, 45, layer, [P[0] for k, P in M if k == 'CX'], [P for k, P in M if k == 'CW'])


def report(F, R):
    print(f'{F.layer}：往東 {F.off[0]:.1f}、往北 {F.off[1]:.1f} m 已扣除（{F.how}）\n| 標線 | 差距 m | 說明 |\n|---|---|---|')
    for n, k, r in R: print(f'| {n} {mk.TYPES[k]} | {f"{r[2]:.1f}" if r[3] else "看不清"} | {r[1]} |')


def check(name, reach, l):
    L = mk.lines(); c = centre(L, name); F = field(L, name, c, l); print(f'\n【{name}】')
    R = [(num, k, r) for _, n, k, num, b, _ in mk.rows(L) if n == name and (r := place(F, b, reach))]; report(F, R)
    ok = [r[2] for _, _, r in R if r[3]]; print(f'{len(ok)}/{len(R)} 看得清' + (f'，中位數 {np.median(ok):.1f} m，超過 0.5 m 的有 {sum(d > .5 for d in ok)} 個' if ok else ''))


def shape(c, b):
    """a mark's lines, to draw"""
    f = b.split('|')
    if f[0] == 'LT': P = pts(c, f[1])[0]; h = math.radians(float(f[2])); R = rect(np.array(P), np.array([math.sin(h), math.cos(h)]), float(f[3]), float(f[4])); return [np.vstack([R, R[:1]])]
    if f[0] == 'AR': P = pts(c, f[1])[0]; h = math.radians(float(f[2])); return [[P, (P[0] - 3 * math.sin(h), P[1] - 3 * math.cos(h))]]
    if f[0] == 'BX':
        P = pts(c, f[1]); Q, N, _, _ = walk(P); return [Q + N * float(f[2]) / 2, Q - N * float(f[2]) / 2]
    G = [pts(c, x) for x in f[1:] if mk.LL.search(x)]; return [g + g[:1] for g in G] if f[0] in ('CW', 'YB', 'CH', 'WK') else G


def label(im, t, x, y, h):
    for w, k in ((3, (0, 0, 0)), (1, h)): cv2.putText(im, t, (int(x), int(y)), 0, .42, k, w, 16)


def compare(F, R, out):
    """R: (label, before, after). The part of the photograph they lie in"""
    A = [p for _, a, b in R for g in shape(F.c, a) + shape(F.c, b) for p in g]
    if not A: return
    A = np.array(A); m = (A.min(0) + A.max(0)) / 2; r = min(F.r, max(np.ptp(A, axis=0)) / 2 + 3); S = min(1000, max(500, int(r * 30))); z = S / (2 * r)
    im = lift(photo(F.c, r, F.layer, m + F.off)); im = cv2.resize(im, (S, S), interpolation=cv2.INTER_CUBIC); raw = im.copy()
    q = lambda g: np.round((np.asarray(g) - m + [r, -r]) * [z, -z]).astype(np.int32)
    for t, a, b in R:
        for x, h in ((a, (70, 70, 255)), (b, (90, 255, 90))):
            for g in shape(F.c, x) if x == b or a != b else []: cv2.polylines(im, [q(g)], False, h, 1, 16)
        x, y = q(shape(F.c, b)[0])[0]; label(im, t, x + 3, y - 3, (255, 255, 255))
    cv2.imencode('.png', np.hstack([raw, im]))[1].tofile(out); print('對照圖', out)


def fix(name, ids, reach, l):
    L = mk.lines(); c = centre(L, name); F = field(L, name, c, l); R = []; D = []; left = set(ids)
    for i, n, k, num, b, src in list(mk.rows(L)):
        if n != name or num not in left: continue
        left.discard(num); D.append((num, b, '')); r = place(F, b, reach)
        if not r: sys.exit(f'{num}：{mk.TYPES[k]}不能自動貼齊，用 taipei-sv-marks.py move')
        R.append((num, k, r)); D[-1] = (num, b, r[0])
        if r[3]: L[i] = f'{r[0]} # {num}|{src[0]}|{plus(src[1])}|實測'
    if left: sys.exit(f'{name} 沒有 {"、".join(sorted(left))}')
    mk.save(L); report(F, R); os.makedirs('/tmp/taipei-ortho', exist_ok=True); compare(F, D, f'/tmp/taipei-ortho/{name}.png'); print('已寫入 junctions.txt，接著跑 taipei-sv-verify.py')


plus = lambda who: who if '航照' in who or who == '未註明' else who + '+航照' if who == '使用者' else '航照'


def snap(c, f, reach, layer):
    T = open(f, encoding='utf-8').read(); m = lambda g: geo(c, (float(g[1]), float(g[2])))
    L = re.sub(r'@(-?[\d.]+),(-?[\d.]+)', m, T).rstrip('\n').split('\n'); F = field(L, None, c, layer); R = []; D = []
    for i, _, k, num, b, src in list(mk.rows(L)):
        r = place(F, b, reach)
        if not r: continue
        R.append((f'第 {i + 1} 行', k, r)); D.append((str(i + 1), b, r[0]))
        if r[3]: L[i] = f'{r[0]} # {"|".join(([num] if num else []) + [src[0], plus(src[1]), "實測"])}'
    open(f + '.snap', 'w', encoding='utf-8').write('\n'.join(L) + '\n'); report(F, R); print(f'寫到 {f}.snap'); compare(F, D, f + '.snap.png')


# ---------------------------------------------------------------- pictures
HUE = {'CW': (90, 90, 255), 'LT': (90, 255, 90), 'WL': (255, 200, 0), 'GL': (255, 255, 0), 'BX': (255, 120, 255), 'AR': (0, 255, 255), 'SL': (0, 140, 255), 'LN': (0, 200, 255), 'YB': (0, 220, 255), 'CH': (200, 200, 0)}


def view(who, out, o):
    L = mk.lines(); name = None if re.match(r'^[\d.]+,[\d.]+$', who) else who; c = centre(L, name) if name else list(map(float, who.split(',')))
    r = float(o.get('r', 35)); at = tuple(map(float, o.get('at', '0,0').split(','))); S = min(1000, max(500, int(r * 28))); z = S / (2 * r); T = []
    q = lambda P: np.round([[(x - at[0] + r) * z, (at[1] + r - y) * z] for x, y in P]).astype(np.int32)
    for l in o.get('layer', ','.join(LAYERS)).split(','):
        F = Field(c, 45, l) if not name else field(L, name, c, l); im = lift(photo(c, r, l, (at[0] + F.off[0], at[1] + F.off[1]))); im = cv2.resize(im, (S, S), interpolation=cv2.INTER_CUBIC if S > im.shape[0] else cv2.INTER_AREA)
        if o.get('grid') != '0':
            for i in (0, 1):
                for g in range(math.ceil((at[i] - r) / 5) * 5, int(at[i] + r) + 1, 5):
                    a = int((g - at[0] + r) * z) if i == 0 else int((at[1] + r - g) * z); big = g % 10 == 0; j = im[:, a:a + 1] if i == 0 else im[a:a + 1]
                    j[:] = (j * (.55 if big else .8) + np.array([0, 255, 255]) * (.45 if big else .2)).astype(np.uint8)
                    if big: cv2.putText(im, str(g), (a + 3, 12) if i == 0 else (3, a - 3), 0, .42, (0, 0, 0), 3, 16); cv2.putText(im, str(g), (a + 3, 12) if i == 0 else (3, a - 3), 0, .42, (255, 255, 255), 1, 16)
        if name and o.get('marks') != '0':
            for _, n, k, num, b, _ in mk.rows(L):
                if n != name or k not in HUE: continue
                G = shape(c, b); [cv2.polylines(im, [q(g)], False, HUE[k], 1, 16) for g in G]
                if o.get('ids'): x, y = q(G[0])[0]; label(im, num, x + 3, y - 3, HUE[k])
        T.append(im)
    cv2.imencode('.png', np.hstack(T))[1].tofile(out); print(out, '×'.join(map(str, np.hstack(T).shape[1::-1])))


# ---------------------------------------------------------------- viaducts
def decks(c, r):
    """elevated roads and railways within r metres: (name, metres from the centre)"""
    O = []
    for d, kind in (('roads', 'road'), ('tracks', 'rail')):
        T = json.load(open(os.path.join(DATA, d, 'index.json')))['tile']; i, j = (math.floor(c[k] / T) for k in (0, 1))
        for x in (-1, 0, 1):
            for y in (-1, 0, 1):
                f = os.path.join(DATA, d, f'{i + x}_{j + y}.json')
                if f not in SEEN: SEEN[f] = lines(json.load(open(f))['w'], kind) if os.path.exists(f) else []
                for P in SEEN[f]:
                    p = (P - c) * [jn.kx(c[1]), jn.KY]; a, b = p[:-1], p[1:]; v = b - a; t = np.clip(-(a * v).sum(1) / np.maximum((v * v).sum(1), 1e-9), 0, 1); m = np.hypot(*(a + t[:, None] * v).T).min()
                    if m < r: O.append(('高架鐵路' if kind == 'rail' else '高架道路', m))
    return sorted(O, key=lambda o: o[1])


SEEN = {}


def lines(W, kind):
    O = []
    for w in W:
        e = np.array(w[4]).reshape(-1, 2).cumsum(0) / 1e5
        if kind == 'rail':
            if w[1] in ('e', 'k'): O.append(e)
        elif w[1] & 4 or w[5]:                                    # a bridge, or a road with heights: the parts more than 2 m up
            h = w[5] or [60] * len(e); run = []
            for p, z in zip(e, h):
                if z > 20: run.append(p)
                else:
                    if len(run) > 1: O.append(np.array(run))
                    run = []
            if len(run) > 1: O.append(np.array(run))
    return O


def todo(n):
    import io, contextlib
    b = io.StringIO()
    with contextlib.redirect_stdout(b): jn.todo(10 ** 6)
    A = [l for l in b.getvalue().split('\n')[1:] if l]; O = [l for l in A if not decks(list(map(float, l.split(' ')[0].split(','))), 40)]
    print(f'未做 {len(A)} 個路口，{len(O)} 個上方 40 m 內沒有高架（道路、橋、捷運）'); print('\n'.join(O[:n]))


def main():
    a = sys.argv[1:]; o = dict(x.split('=', 1) for x in a if '=' in x); a = [x for x in a if '=' not in x]; reach = float(o.get('reach', 1.2)); l = o.get('layer', 'PHOTO2')
    if a[:1] == ['list']: todo(int(a[1]) if len(a) > 1 else 20)
    elif a[:1] == ['view'] and len(a) == 3: view(a[1], a[2], o)
    elif a[:1] == ['check'] and len(a) > 1: [check(n, reach, l) for n in a[1:]]
    elif a[:1] == ['snap'] and len(a) == 3: snap(list(map(float, a[1].split(','))), a[2], reach, l)
    elif a[:1] == ['fix'] and len(a) > 2: fix(a[1], a[2:], reach, l)
    else: sys.exit(__doc__)


if __name__ == '__main__': main()

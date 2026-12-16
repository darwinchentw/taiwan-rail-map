"""Small glTF (.glb) models for Taipei's street furniture: signal poles, mast arms, signal heads, street lamps and traffic signs.

Axes as Mapbox reads a glTF model: +X east, +Y up, +Z south; one unit is one metre. Every model stands on its origin and
faces north (-Z) at rotation 0, so a layer turns it with model-rotation [0, 0, bearing] (clockwise from north).
Sizes follow 道路交通標誌標線號誌設置規則 where it gives them.
"""
import io, json, math, struct, hashlib, re, glob
import numpy as np

# ---- glTF writer ----
class Model:
    def __init__(self): self.parts = {}; self.mats = {}
    def mat(self, name, color, metal=0., rough=.7, emissive=None, png=None):
        self.mats.setdefault(name, dict(color=color, metal=metal, rough=rough, emissive=emissive, png=png)); return name
    def tris(self, mat, T, uv=None):
        """T: triangles as an (n, 3, 3) array; their winding sets which side faces out."""
        P = self.parts.setdefault(mat, {'p': [], 'n': [], 'u': []}); T = np.asarray(T, 'f4').reshape(-1, 3, 3)
        n = np.cross(T[:, 1] - T[:, 0], T[:, 2] - T[:, 0]); l = np.linalg.norm(n, axis=1, keepdims=True); n = n / np.where(l == 0, 1, l)
        P['p'].append(T.reshape(-1, 3)); P['n'].append(np.repeat(n, 3, axis=0))
        P['u'].append(np.zeros((len(T) * 3, 2), 'f4') if uv is None else np.asarray(uv, 'f4').reshape(-1, 2))
    def glb(self):
        buf, views, acc, prims, mats, imgs, texs = bytearray(), [], [], [], [], [], []
        def view(b, target=None):
            while len(buf) % 4: buf.append(0)
            v = {'buffer': 0, 'byteOffset': len(buf), 'byteLength': len(b)}
            if target: v['target'] = target
            buf.extend(b); views.append(v); return len(views) - 1
        def accessor(a, kind):
            i = view(a.tobytes(), 34962); d = {'bufferView': i, 'componentType': 5126, 'count': len(a), 'type': kind}
            if kind == 'VEC3': d['min'] = a.min(0).tolist(); d['max'] = a.max(0).tolist()
            acc.append(d); return len(acc) - 1
        for k, (name, P) in enumerate(self.parts.items()):
            m = self.mats[name]; pos = np.concatenate(P['p']); nor = np.concatenate(P['n']); uv = np.concatenate(P['u'])
            idx = np.arange(len(pos), dtype='u2' if len(pos) < 65536 else 'u4')
            iv = view(idx.tobytes(), 34963); acc.append({'bufferView': iv, 'componentType': 5123 if idx.dtype == 'u2' else 5125, 'count': len(idx), 'type': 'SCALAR'}); ia = len(acc) - 1
            attrs = {'POSITION': accessor(pos, 'VEC3'), 'NORMAL': accessor(nor, 'VEC3')}
            pbr = {'baseColorFactor': list(m['color']) + [1] * (4 - len(m['color'])), 'metallicFactor': m['metal'], 'roughnessFactor': m['rough']}
            if m['png']:
                attrs['TEXCOORD_0'] = accessor(uv, 'VEC2')
                imgs.append({'bufferView': view(m['png']), 'mimeType': 'image/png'}); texs.append({'source': len(imgs) - 1, 'sampler': 0})
                pbr['baseColorTexture'] = {'index': len(texs) - 1}
            M = {'name': name, 'pbrMetallicRoughness': pbr, 'doubleSided': True}
            if m['emissive']: M['emissiveFactor'] = list(m['emissive'])
            mats.append(M); prims.append({'attributes': attrs, 'indices': ia, 'material': k})
        g = {'asset': {'version': '2.0', 'generator': 'taiwan-rail-map furniture_models.py'}, 'scene': 0, 'scenes': [{'nodes': [0]}], 'nodes': [{'mesh': 0}],
             'meshes': [{'primitives': prims}], 'materials': mats, 'buffers': [{'byteLength': len(buf)}], 'bufferViews': views, 'accessors': acc}
        if imgs: g.update(images=imgs, textures=texs, samplers=[{'magFilter': 9729, 'minFilter': 9987, 'wrapS': 33071, 'wrapT': 33071}])
        j = json.dumps(g, separators=(',', ':')).encode(); j += b' ' * (-len(j) % 4); buf.extend(b'\0' * (-len(buf) % 4))
        return struct.pack('<III', 0x46546C67, 2, 28 + len(j) + len(buf)) + struct.pack('<II', len(j), 0x4E4F534A) + j + struct.pack('<II', len(buf), 0x004E4942) + bytes(buf)

# ---- shapes ----
def quad(a, b, c, d): return [[a, b, c], [a, c, d]]
def box(M, mat, x0, x1, y0, y1, z0, z1):
    v = lambda i: [(x0, x1)[i & 1], (y0, y1)[i >> 1 & 1], (z0, z1)[i >> 2 & 1]]
    T = []
    for a, b, c, d in [(0, 2, 6, 4), (1, 5, 7, 3), (0, 4, 5, 1), (2, 3, 7, 6), (0, 1, 3, 2), (4, 6, 7, 5)]: T += quad(v(d), v(c), v(b), v(a))
    M.tris(mat, T)
def cyl(M, mat, p0, p1, r0, r1=None, n=12, caps=True):
    """A (tapered) tube from p0 to p1."""
    r1 = r0 if r1 is None else r1; p0 = np.array(p0, 'f8'); p1 = np.array(p1, 'f8'); ax = p1 - p0; ax /= np.linalg.norm(ax)
    u = np.cross(ax, [0, 1, 0] if abs(ax[1]) < .9 else [1, 0, 0]); u /= np.linalg.norm(u); w = np.cross(ax, u)
    ring = lambda p, r: [p + r * (math.cos(2 * math.pi * i / n) * u + math.sin(2 * math.pi * i / n) * w) for i in range(n)]
    A, B = ring(p0, r0), ring(p1, r1); T = []
    for i in range(n):
        j = (i + 1) % n; T += quad(A[i], A[j], B[j], B[i])
        if caps: T += [[p0, A[j], A[i]], [p1, B[i], B[j]]]
    M.tris(mat, T)
def plate(M, front, back, poly, y0, z0, t=.02, edge=None, uv=True):
    """A flat sign plate: convex outline `poly` (x, y) in the vertical plane, front face at z0 looking north, textured edge to edge."""
    P = np.array(poly, 'f8'); lo, hi = P.min(0), P.max(0); c = P.mean(0)
    to = lambda p, z: [p[0], p[1] + y0, z]; T, U = [], []
    for i in range(len(P)):
        a, b = P[i], P[(i + 1) % len(P)]; T.append([to(c, z0), to(b, z0), to(a, z0)])
        # seen from the north, +X is on the viewer's left, so the image runs from high x to low x
        U.append([[(hi[0] - q[0]) / (hi[0] - lo[0]), 1 - (q[1] - lo[1]) / (hi[1] - lo[1])] for q in (c, b, a)])
    M.tris(front, T, U if uv else None)
    B, S = [], []
    for i in range(len(P)):
        a, b = P[i], P[(i + 1) % len(P)]; B.append([to(c, z0 + t), to(a, z0 + t), to(b, z0 + t)]); S += quad(to(a, z0), to(b, z0), to(b, z0 + t), to(a, z0 + t))
    M.tris(back, B); M.tris(edge or back, S)
ngon = lambda r, n, a0=math.pi / 2: [(r * math.cos(a0 + 2 * math.pi * i / n), r * math.sin(a0 + 2 * math.pi * i / n)) for i in range(n)]

# ---- signals: pole, mast arm, head (懸臂式號誌) ----
POLE, ARM_Y, HEAD_Y = '#4c5552', 6.2, 5.72           # arm 6.2 m up; head centre about 5.7 m, over the 4.6 m clearance
LENS_X = {'r': .42, 'y': 0, 'g': -.42}             # seen by a driver looking south at the face: red on the left (east)
LENS = {'r': (.95, .12, .1), 'y': (1, .62, .05), 'g': (.1, .9, .55)}
def hexc(h, a=1): h = h.lstrip('#'); return tuple(int(h[i:i + 2], 16) / 255 for i in (0, 2, 4)) + (a,)

def signal_pole():
    M = Model(); p = M.mat('pole', hexc(POLE), .5, .5)
    box(M, M.mat('base', hexc('#9a9a94'), 0, .9), -.3, .3, 0, .18, -.3, .3)
    cyl(M, p, (0, .18, 0), (0, ARM_Y + .5, 0), .14, .11, 16); cyl(M, p, (0, ARM_Y + .5, 0), (0, ARM_Y + .56, 0), .12, .02, 16)
    box(M, M.mat('cabinet', hexc('#8f9894'), .3, .6), -.16, .16, 1.0, 1.55, -.29, -.13)    # push-button / controller box
    return M
def signal_arm():
    """Unit-length arm along +X; the layer stretches it with model-scale [length, 1, 1]."""
    M = Model(); p = M.mat('pole', hexc(POLE), .5, .5)
    cyl(M, p, (0, ARM_Y, 0), (1, ARM_Y, 0), .085, .06, 12, caps=False)
    return M
def signal_head():
    M = Model(); body = M.mat('housing', hexc('#1d2321'), .1, .6); back = M.mat('backplate', hexc('#121514'), 0, .8)
    W, H, D, y = 1.3, .46, .3, HEAD_Y
    box(M, body, -W / 2, W / 2, y - H / 2, y + H / 2, -D / 2, D / 2)
    box(M, back, -W / 2 - .1, W / 2 + .1, y - H / 2 - .09, y + H / 2 + .09, D / 2, D / 2 + .025)
    box(M, body, -.03, .03, y + H / 2, ARM_Y, -.03, .03)                               # hanger
    for k, x in LENS_X.items():
        c = LENS[k]; cyl(M, M.mat('lens-' + k, (c[0] * .09 + .02, c[1] * .09 + .02, c[2] * .09 + .02, 1), .2, .15), (x, y, -D / 2), (x, y, -D / 2 - .01), .15, n=20)
        box(M, body, x - .17, x + .17, y + .155, y + .175, -D / 2 - .24, -D / 2)            # visor
    return M
def signal_lens(k):
    M = Model(); c = LENS[k]
    cyl(M, M.mat('lit-' + k, c + (1,), 0, .2, emissive=c), (LENS_X[k], HEAD_Y, -.165), (LENS_X[k], HEAD_Y, -.175), .15, n=20)
    return M

# ---- street lamps ----
LAMP = '#8d949a'
def lamp_post():
    """庭園燈: post-top lantern, 3.5 m."""
    M = Model(); p = M.mat('pole', hexc('#3e4447'), .4, .5)
    cyl(M, p, (0, 0, 0), (0, .5, 0), .1, .07, 12); cyl(M, p, (0, .5, 0), (0, 3.05, 0), .055, .05, 12)
    cyl(M, M.mat('globe', (1, .97, .88, 1), 0, .3, emissive=(1, .9, .72)), (0, 3.05, 0), (0, 3.4, 0), .2, .17, 16)
    cyl(M, p, (0, 3.4, 0), (0, 3.5, 0), .2, .05, 16)
    return M
def lamp_arm(two=False):
    """Street lamp with a curved arm and an LED head, 8 m; arms point east (+X) before rotation."""
    M = Model(); p = M.mat('pole', hexc(LAMP), .7, .4); h = M.mat('head', hexc('#5f666b'), .5, .5)
    led = M.mat('led', (1, 1, .96, 1), 0, .3, emissive=(1, .96, .88))
    cyl(M, p, (0, 0, 0), (0, 7.4, 0), .12, .065, 12)
    for s in ((1, -1) if two else (1,)):
        pts = [(0, 7.2), (.25 * s, 7.65), (.7 * s, 7.92), (1.4 * s, 8.02), (1.75 * s, 8.02)]
        for a, b in zip(pts, pts[1:]): cyl(M, p, (a[0], a[1], 0), (b[0], b[1], 0), .045, n=8)
        x0, x1 = sorted((1.55 * s, 2.3 * s)); box(M, h, x0, x1, 7.93, 8.08, -.16, .16); box(M, led, x0 + .05, x1 - .05, 7.92, 7.93, -.12, .12)
    return M

# ---- traffic signs ----
FONT = None
def font(px, bold=True):
    global FONT
    from PIL import ImageFont
    if FONT is None:
        F = sorted(glob.glob('/usr/share/fonts/**/NotoSansCJK-Bold.ttc', recursive=True)) or sorted(glob.glob('/usr/share/fonts/**/*CJK*.tt*', recursive=True))
        FONT = F[0] if F else ''
    return ImageFont.truetype(FONT, px, index=3) if FONT.endswith('.ttc') else ImageFont.truetype(FONT, px)

RED, BLUE, GREEN, BLACK, WHITE = (204, 20, 32), (18, 74, 160), (0, 112, 68), (20, 20, 20), (255, 255, 255)
PUA = re.compile('[-]')
def parse(content):
    fam = {'': 'ban', '': 'limit', '': 'do', '': 'note'}.get(content[:1], '')
    s = PUA.sub('', content).strip()
    if s[:1] in '＃＜△': fam = {'＃': 'guide', '＜': 'chevron', '△': 'warn'}[s[0]]; s = s[1:]
    m = re.match(r'([0-9]+(?:_[0-9a-z]+)?)(.*)', s)
    return fam, (m.group(1) if m else ''), (m.group(2) if m else s).strip()
CJK = re.compile('[一-鿿]')

def fit_text(d, text, box, color, max_px=200, lines=None):
    """Largest single font size that fits `text` (wrapped to at most 3 lines) in box (x0, y0, x1, y1)."""
    x0, y0, x1, y1 = box; W, H = x1 - x0, y1 - y0
    opts = lines or [[text]] + ([[text[:math.ceil(len(text) / 2)], text[math.ceil(len(text) / 2):]]] if len(text) > 3 else []) + ([[text[i:i + math.ceil(len(text) / 3)] for i in range(0, len(text), math.ceil(len(text) / 3))]] if len(text) > 6 else [])
    best = None
    for L in opts:
        lo, hi = 8, max_px
        while hi - lo > 1:
            mid = (lo + hi) // 2; f = font(mid); w = max(d.textlength(t, font=f) for t in L)
            if w <= W and mid * 1.18 * len(L) <= H: lo = mid
            else: hi = mid
        if not best or lo > best[0]: best = (lo, L)
    px, L = best; f = font(px); lh = px * 1.18; y = y0 + (H - lh * len(L)) / 2
    for t in L: d.text(((x0 + x1) / 2, y + lh / 2), t, font=f, fill=color, anchor='mm'); y += lh

def arrow(d, pts, w, color, head=True):
    """A thick polyline ending in an arrowhead, in image pixels."""
    for a, b in zip(pts, pts[1:]): d.line([a, b], fill=color, width=w)
    for p in pts[1:-1]: d.ellipse([p[0] - w / 2, p[1] - w / 2, p[0] + w / 2, p[1] + w / 2], fill=color)
    if head:
        (ax, ay), (bx, by) = pts[-2], pts[-1]; l = math.hypot(bx - ax, by - ay); ux, uy = (bx - ax) / l, (by - ay) / l; H = w * 2.1
        d.polygon([(bx + ux * H * .9, by + uy * H * .9), (bx - uy * H, by + ux * H), (bx + uy * H, by - ux * H)], fill=color)

def face(fam, code, name, text, form):
    """(shape, width m, height m, PIL image) for one sign face."""
    from PIL import Image, ImageDraw
    def disc(bg, ring=None, px=256):
        im = Image.new('RGB', (px, px), bg if not ring else ring); d = ImageDraw.Draw(im)
        if ring: d.ellipse([px * .11, px * .11, px * .89, px * .89], fill=bg)
        return im, d
    def rect(bg, w, h, px=512, border=None):
        im = Image.new('RGB', (px, round(px * h / w)), bg); d = ImageDraw.Draw(im)
        b = round(px * .025); d.rectangle([b, b, im.width - 1 - b, im.height - 1 - b], outline=border or WHITE, width=max(2, b // 2)); return im, d
    def tri(up=True, label='', px=256):
        im = Image.new('RGB', (px, round(px * .866)), RED); d = ImageDraw.Draw(im); H = im.height
        k = .16; P = [(px / 2, H * k * 1.15), (px * (1 - k * .95), H * (1 - k * .55)), (px * k * .95, H * (1 - k * .55))] if up else [(px * k * .95, H * k * .55), (px * (1 - k * .95), H * k * .55), (px / 2, H * (1 - k * 1.15))]
        d.polygon(P, fill=WHITE)
        if label: fit_text(d, label, (px * .3, H * (.46 if up else .14), px * .7, H * (.8 if up else .5)), BLACK, 90)
        return ('tri' if up else 'itri'), .9, .9 * .866, im
    slash = lambda d, px=256: d.line([(px * .25, px * .25), (px * .75, px * .75)], fill=RED, width=round(px * .075))
    S = 256
    if form == '讓路' or '讓路' in name: return tri(False, '讓')
    if fam == 'ban':
        if code == '16':
            im, d = disc(RED); d.rectangle([S * .2, S * .42, S * .8, S * .58], fill=WHITE); return 'disc', .75, .75, im
        if code in ('25', '26') or '停車' in name:
            im, d = disc(BLUE, RED); d.line([(S * .25, S * .25), (S * .75, S * .75)], fill=RED, width=20)
            if code == '26' or '臨時' in name: d.line([(S * .75, S * .25), (S * .25, S * .75)], fill=RED, width=20)
            return 'disc', .75, .75, im
        im, d = disc(WHITE, RED); w = round(S * .09)
        turns = {'17': [[(S * .42, S * .78), (S * .42, S * .45), (S * .62, S * .45)]], '18': [[(S * .58, S * .78), (S * .58, S * .45), (S * .38, S * .45)]],
                 '19': [[(S * .5, S * .78), (S * .5, S * .48), (S * .7, S * .48)], [(S * .5, S * .48), (S * .3, S * .48)]],
                 '21': [[(S * .58, S * .78), (S * .58, S * .5), (S * .36, S * .5)], [(S * .58, S * .5), (S * .58, S * .26)]],
                 '22': [[(S * .62, S * .78), (S * .62, S * .42), (S * .56, S * .33), (S * .46, S * .31), (S * .4, S * .36), (S * .38, S * .52)]]}
        if code in turns:
            for P in turns[code]: arrow(d, P, w, BLACK)
            slash(d); return 'disc', .75, .75, im
        if code != '01':
            v = name.replace('禁止', '').replace('進入', '').replace('及', '、') or name
            fit_text(d, v, (S * .24, S * .3, S * .76, S * .7), BLACK, 70); slash(d)
        return 'disc', .75, .75, im
    if fam == 'limit':
        im, d = disc(WHITE, RED); n = re.findall(r'\d+', name)
        fit_text(d, n[-1] if n else name[:4], (S * .2, S * .28, S * .8, S * .72), BLACK, 130); return 'disc', .75, .75, im
    if fam == 'do':
        if code == '18' or '靠右' in name:
            im, d = disc(BLUE); arrow(d, [(S * .34, S * .3), (S * .62, S * .62)], round(S * .1), WHITE); return 'disc', .75, .75, im
        im, d = rect(BLUE, 1.2, .9); fit_text(d, name.replace('車道專行', '').replace('道路專行', '').replace('專型', '').strip('、') or name, (40, 40, im.width - 40, im.height - 40), WHITE, 120)
        return 'rect', 1.2, .9, im
    if fam == 'warn':
        lab = re.sub(r'[（(].*?[)）]', '', name); lab = {'彎路': '彎', '慢行': '慢', '注意號誌': '號誌', '當心行人': '行人'}.get(lab, lab)
        return tri(True, lab[:4])
    if fam == 'chevron':
        im, d = rect(BLUE, .6, .75, 256, BLUE)
        for y in (.3, .62): d.polygon([(S * .32, im.height * (y - .17)), (S * .58, im.height * y), (S * .32, im.height * (y + .17)), (S * .46, im.height * y)], fill=WHITE)
        return 'rect', .6, .75, im
    if fam == 'guide':
        bg = GREEN if code == '30' else WHITE if code == '99' else BLUE; fg = BLACK if code == '99' else WHITE
        w, h = (1.8, .5) if code.startswith('25') else (2.4, 1.2)
        im, d = rect(bg, w, h, 640, BLACK if code == '99' else WHITE)
        t = text or {'22': '地名方向', '66': '迴轉道', '53_2': '航空站', '99': '告示'}.get(code, name)
        if code == '22' or code == '30':
            fit_text(d, t, (60, 30, im.width - 200, im.height - 30), fg, 170); arrow(d, [(im.width - 110, im.height * .72), (im.width - 110, im.height * .26)], 34, fg)
        else: fit_text(d, t, (40, 24, im.width - 40, im.height - 24), fg, 170)
        return 'rect', w, h, im
    # 告示 and anything else: white board, black frame
    im, d = rect(WHITE, 1.2, .8, 512, BLACK); t = name or text or '告示'
    fit_text(d, t, (36, 36, im.width - 36, im.height - 36), BLACK, 110); return 'rect', 1.2, .8, im

# ---- real sign artwork (標誌圖示, from 道路交通標誌標線號誌設置規則) ----
# Plate width in metres for boards; discs are 75 cm across and triangles 90 cm a side
BOARD_W = {'指22': 2.4, '指30': 2.4, '指25': 1.6, '指25.1': .45, '指66': .45, '禁16': 1.0, '輔1': 2.0, '輔2': .6, '遵26.1': 1.0, '遵26.2': 1.0, '遵27': 1.0}
def icon_outline(im):
    """(shape, crop box) of the sign in an icon: the white margin is flood-filled from the corners and the rest measured."""
    from PIL import ImageDraw
    W, H = im.size; m = im.convert('RGB')
    for c in [(0, 0), (W - 1, 0), (0, H - 1), (W - 1, H - 1)]:
        if min(m.getpixel(c)) > 200: ImageDraw.floodfill(m, c, (255, 0, 255), thresh=60)
    a = np.array(m); inside = ~np.all(a == (255, 0, 255), axis=2); ys, xs = np.nonzero(inside)
    x0, x1, y0, y1 = xs.min(), xs.max(), ys.min(), ys.max(); fill = inside[y0:y1 + 1, x0:x1 + 1].mean()
    return ('rect' if fill >= .86 else 'disc' if fill >= .65 else 'tri'), (int(x0), int(y0), int(x1) + 1, int(y1) + 1)
def dominant(im):
    q = im.convert('RGB').quantize(4); counts = sorted(q.getcolors(), reverse=True); pal = q.getpalette()
    for _, i in counts:
        c = tuple(pal[i * 3:i * 3 + 3])
        if not (min(c) > 225 or max(c) < 40): return c         # skip the white margin and black text
    return tuple(pal[counts[0][1] * 3:counts[0][1] * 3 + 3])
def board(bg, fg, text, w, vertical, arrow_up=False):
    """A plain board in the icon's colours with our own text: vertical boards read top to bottom, right column first."""
    from PIL import Image, ImageDraw
    text = re.sub(r'\s+', '', text)
    if vertical:
        cols = 1 if len(text) <= 7 else max(2, math.ceil(len(text) / 8)); rows = math.ceil(len(text) / cols); C = 96
        im = Image.new('RGB', (cols * C + 40, rows * C + 40), bg); d = ImageDraw.Draw(im); f = font(int(C * .82))
        for i, ch in enumerate(text): col = cols - 1 - i // rows; d.text((20 + col * C + C / 2, 20 + (i % rows) * C + C / 2), ch, font=f, fill=fg, anchor='mm')
    else:
        im = Image.new('RGB', (640, round(640 * (.42 if w < 2 else .5))), bg); d = ImageDraw.Draw(im)
        fit_text(d, text, (40, 24, im.width - (170 if arrow_up else 40), im.height - 24), fg, 170)
        if arrow_up: arrow(d, [(im.width - 95, im.height * .78), (im.width - 95, im.height * .24)], 30, fg)
    d.rectangle([7, 7, im.width - 8, im.height - 8], outline=fg, width=5)
    return w, w * im.height / im.width, im
def icon_face(icon, text):
    """(shape, width m, height m, image) for a sign drawn from its real icon; `text` is what the sign says, where the icon only
    carries sample words (告示牌底圖, 地名/路名牌) or the base of a speed-limit plate."""
    from PIL import Image, ImageDraw
    im = Image.open(icon['path']).convert('RGB'); kind, mode = icon['kind'], icon['mode']; shp, box = icon_outline(im)
    if kind == '遵2' and shp == 'tri': shp = 'itri'           # 讓路 points down
    im = im.crop(box); bg = dominant(im); fg = BLACK if sum(bg) / 3 > 150 and bg[2] < 160 else WHITE
    if '自行加字' in mode:                                      # 告示牌: own text on the board's colour
        return ('rect',) + board(bg, fg, text or '告示', min(1.2, .5 * max(1, math.ceil(len(text or '') / 8)) ** .7), True)
    if text and kind.startswith('指') and kind not in ('指47', '指53.1', '指53-5.1', '指62', '指64', '指66'):
        vertical = im.height > im.width * 1.5
        return ('rect',) + board(bg, WHITE, text, BOARD_W.get(kind, 1.6) if not vertical else .45, vertical, kind in ('指22', '指30'))
    S = 320; k = S / max(im.size); im = im.resize((max(2, round(im.width * k)), max(2, round(im.height * k))), Image.LANCZOS)
    if mode.startswith('同型底圖') and icon.get('value'):        # same plate, another number
        d = ImageDraw.Draw(im); W, H = im.size; d.ellipse([W * .2, H * .2, W * .8, H * .8], fill=WHITE)
        fit_text(d, str(icon['value']), (W * .22, H * .28, W * .78, H * .72), BLACK, 200)
    if shp == 'disc': return 'disc', .75, .75 * im.height / im.width, im
    if shp in ('tri', 'itri'): return shp, .9, .9 * .866, im
    w = BOARD_W.get(kind, .6 if im.height > im.width else 1.0); return 'rect', w, w * im.height / im.width, im

def png(im):
    """Sign faces are a few flat colours: a 32-colour palette keeps the text edges and cuts the file to a fifth."""
    b = io.BytesIO(); im.convert('RGB').quantize(32, dither=0).save(b, 'PNG', optimize=True); return b.getvalue()

def sign_key(content, plate, form, icon=None):
    i = '' if not icon else f"|{icon['kind']}|{icon['mode']}|{icon.get('value')}|{hashlib.md5(open(icon['path'], 'rb').read()).hexdigest()}"
    return 'sg-' + hashlib.md5(f'{content}|{plate}|{form}{i}'.encode()).hexdigest()[:10]

def sign_model(content, plate, form, icon=None):
    """One traffic sign on its post, face north: the real icon where one is given, else a face drawn here. Returns the model."""
    from PIL import Image, ImageDraw
    fam, code, name = parse(content); plate = (plate or '').strip()
    words = plate if CJK.search(plate) else ''
    if icon:
        notice = '自行加字' in icon['mode']; guide = icon['kind'].startswith('指')
        shp, w, h, im = icon_face(icon, (words or re.sub(r'[（(].*?[)）]', '', name)) if notice else words if guide else '')
        if notice or guide: words = ''                            # the board already says it
        else: fam = ''
    else: shp, w, h, im = face(fam, code, name, words if fam == 'guide' else '', form)
    M = Model(); post = M.mat('post', hexc('#8d949a'), .7, .4); back = M.mat('back', hexc('#9da3a6'), .6, .5)
    k = min(1, 512 / max(im.size)); im = im.convert('RGB').resize((max(2, round(im.width * k)), max(2, round(im.height * k))))
    front = M.mat('face', (1, 1, 1, 1), 0, .55, png=png(im))
    bottom = 2.1; y = bottom
    if words and fam != 'guide':                     # 附牌 under the sign
        pw, ph = max(.75, min(1.4, w)), .3 if len(words) <= 8 else .45
        pi = Image.new('RGB', (384, round(384 * ph / pw)), WHITE); d = ImageDraw.Draw(pi); d.rectangle([3, 3, pi.width - 4, pi.height - 4], outline=BLACK, width=4)
        fit_text(d, words, (14, 10, pi.width - 14, pi.height - 10), BLACK, 90)
        plate_(M, M.mat('plate', (1, 1, 1, 1), 0, .55, png=png(pi)), back, [(-pw / 2, 0), (pw / 2, 0), (pw / 2, ph), (-pw / 2, ph)], y); y += ph + .05
    if shp == 'disc': P = [(w / 2 * math.cos(2 * math.pi * i / 32), w / 2 + w / 2 * math.sin(2 * math.pi * i / 32)) for i in range(32)]
    elif shp == 'tri': P = [(0, h), (-w / 2, 0), (w / 2, 0)]
    elif shp == 'itri': P = [(-w / 2, h), (0, 0), (w / 2, h)]
    else: P = [(-w / 2, 0), (w / 2, 0), (w / 2, h), (-w / 2, h)]
    plate_(M, front, back, P, y); top = y + h
    xs = (-w / 3, w / 3) if w >= 1.8 else (0,)
    for x in xs: cyl(M, post, (x, 0, .06), (x, top - .05, .06), .045 if w < 1.8 else .07, n=10)
    return M
def plate_(M, front, back, P, y0):
    P = [(x, y) for x, y in P]
    plate(M, front, back, P, y0, -.0, .025)

# ---- parking mode: hydrants and bus stops ----
def hydrant():
    """地上式消防栓, about 0.9 m: red barrel, dome cap and two side outlets, on a grey base. Drawn for every hydrant in the
    city's data, whatever its type, so it can be found in 3D."""
    M = Model(); red = M.mat('red', hexc('#d4231b'), .1, .45); cap = M.mat('cap', hexc('#b51c15'), .2, .4)
    band = M.mat('band', (1, 1, 1, 1), 0, .5, emissive=(.35, .35, .35)); base = M.mat('base', hexc('#8e8e93'), 0, .9)
    cyl(M, base, (0, 0, 0), (0, .06, 0), .2, .2, 16)
    cyl(M, red, (0, .06, 0), (0, .7, 0), .12, .11, 16)
    cyl(M, band, (0, .6, 0), (0, .65, 0), .118, .118, 16)
    cyl(M, cap, (0, .7, 0), (0, .8, 0), .13, .1, 16); cyl(M, cap, (0, .8, 0), (0, .9, 0), .1, .03, 16)
    for s in (1, -1): cyl(M, cap, (0, .45, 0), (.2 * s, .45, 0), .05, .05, 10)
    return M

def bus_stop():
    """公車站牌: a 3 m post with a blue panel, facing north at rotation 0 (the layer turns it to face oncoming buses)."""
    from PIL import Image, ImageDraw
    M = Model(); post = M.mat('post', hexc('#8e8e93'), .6, .4); back = M.mat('back', hexc('#c7c7cc'), .3, .5)
    im = Image.new('RGB', (256, 384), (10, 92, 200)); d = ImageDraw.Draw(im)
    d.rounded_rectangle([40, 52, 216, 196], 20, fill=WHITE)                    # bus: body, windows, wheels
    d.rectangle([58, 74, 198, 132], fill=(10, 92, 200)); d.line([128, 74, 128, 132], fill=WHITE, width=6)
    for x in (80, 176): d.ellipse([x - 16, 180, x + 16, 212], fill=(20, 20, 20))
    fit_text(d, '公車', (30, 232, 226, 352), WHITE, 120)
    face = M.mat('panel', (1, 1, 1, 1), 0, .5, png=png(im))
    w, h, y0 = .6, .9, 2.0
    plate(M, face, back, [(-w / 2, 0), (w / 2, 0), (w / 2, h), (-w / 2, h)], y0, 0, .03)
    cyl(M, post, (0, 0, .07), (0, y0 + h + .05, .07), .045, n=10)
    return M

def statics():
    out = {'sig-pole': signal_pole(), 'sig-arm': signal_arm(), 'sig-head': signal_head(), 'lamp-post': lamp_post(), 'lamp-1': lamp_arm(), 'lamp-2': lamp_arm(True)}
    for k in LENS: out['sig-lens-' + k] = signal_lens(k)
    return out

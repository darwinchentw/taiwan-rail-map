#!/usr/bin/env python3
"""Outlines of the characters in Taipei's road-marking readings -> docs/data/taipei-marks/glyphs.json

  pip install fonttools shapely
  python3 scripts/taipei-glyphs.py FONT [FACE]      e.g. NotoSansCJK-Bold.ttc 3 (Noto Sans CJK TC Bold; SIL OFL)

Run after scripts/taipei-marks.py: it takes every character of every T line (標字) in docs/data/taipei-marks/*.json and every TX
line of junctions.json.
roadmarks.js stretches each outline into the character's box on the road (第150條: 變體字, 250 x 100 cm unless the
reading gives another length), so the outlines are kept in the font's own box: x from 0 to the glyph's advance, y from
the ideographic bottom to the top, both scaled to 0..1 (a numeral: its own outline's box, so it fills the box on the road). Each character is a list of polygons, [outer ring, holes ...],
with the curves flattened and the rings simplified to 0.004 of the box.
"""
import sys, os, json, glob
from fontTools.ttLib import TTCollection, TTFont
from fontTools.pens.basePen import BasePen
from shapely.geometry import Polygon
from shapely.ops import unary_union

HERE = os.path.dirname(os.path.abspath(__file__))
DIR = os.path.join(HERE, '..', 'docs', 'data', 'taipei-marks')


class Flat(BasePen):
    """Contours of a glyph as point lists, curves cut into 8 straight pieces."""
    def __init__(self, gs):
        super().__init__(gs); self.C = []; self.cur = None
    def _moveTo(self, p): self.cur = [p]; self.C.append(self.cur)
    def _lineTo(self, p): self.cur.append(p)
    def _curveToOne(self, a, b, c):
        p0 = self.cur[-1]
        for i in range(1, 9):
            t = i / 8; u = 1 - t
            self.cur.append((u ** 3 * p0[0] + 3 * u * u * t * a[0] + 3 * u * t * t * b[0] + t ** 3 * c[0],
                             u ** 3 * p0[1] + 3 * u * u * t * a[1] + 3 * u * t * t * b[1] + t ** 3 * c[1]))
    def _qCurveToOne(self, a, b):
        p0 = self.cur[-1]
        for i in range(1, 9):
            t = i / 8; u = 1 - t
            self.cur.append((u * u * p0[0] + 2 * u * t * a[0] + t * t * b[0], u * u * p0[1] + 2 * u * t * a[1] + t * t * b[1]))
    def _closePath(self): self.cur = None
    _endPath = _closePath


def outline(font, ch):
    cmap = font.getBestCmap(); g = cmap.get(ord(ch))
    if g is None: return None
    gs = font.getGlyphSet(); pen = Flat(gs); gs[g].draw(pen)
    adv = font['hmtx'][g][0]; os2 = font['OS/2']; lo, hi = os2.sTypoDescender, os2.sTypoAscender
    pts = [c for c in pen.C if len(c) > 2]
    if ch.isdigit():               # numerals (速限) fill their box: scaled to their own ink, not the ideographic square
        X = [x for c in pts for x, _ in c]; Y = [y for c in pts for _, y in c]; x0, x1, lo, hi = min(X), max(X), min(Y), max(Y); adv = x1 - x0
    else: x0 = 0
    rings = [Polygon([((x - x0) / adv, (y - lo) / (hi - lo)) for x, y in c]).buffer(0) for c in pts]
    # even-odd: a contour inside an odd number of others is a hole
    shape = None
    for r in sorted(rings, key=lambda p: -p.area):
        if r.is_empty: continue
        shape = r if shape is None else shape.symmetric_difference(r)
    if shape is None: return []
    out = []
    for p in getattr(shape, 'geoms', [shape]):
        p = p.simplify(.004)
        if p.is_empty or p.area < 1e-5: continue
        ring = lambda c: [[round(x, 3), round(y, 3)] for x, y in list(c)[:-1]]
        out.append([ring(p.exterior.coords)] + [ring(h.coords) for h in p.interiors])
    return out


def main():
    if len(sys.argv) < 2: sys.exit(__doc__)
    path, face = sys.argv[1], int(sys.argv[2]) if len(sys.argv) > 2 else 0
    font = TTCollection(path).fonts[face] if path.lower().endswith('.ttc') else TTFont(path)
    chars = set()
    for f in glob.glob(os.path.join(DIR, '*.json')):
        if os.path.basename(f) in ('index.json', 'glyphs.json'): continue
        if os.path.basename(f) == 'junctions.json':
            for its in json.load(open(f)).values(): chars |= {c for it in its if it[0] == 'tx' for c in it[3]}
            continue
        for ways in json.load(open(f)).values():
            for w in ways.values():
                for t in w.get('t', []): chars |= set(t[2])
    G = {}
    for ch in sorted(chars):
        o = outline(font, ch)
        if o is None: print('not in the font:', ch); continue
        G[ch] = o
    json.dump(G, open(os.path.join(DIR, 'glyphs.json'), 'w'), ensure_ascii=False, separators=(',', ':'))
    print(f'{len(G)} characters -> docs/data/taipei-marks/glyphs.json ({os.path.getsize(os.path.join(DIR, "glyphs.json")) // 1024} kB), '
          f'font {font["name"].getDebugName(4)}')


if __name__ == '__main__':
    main()

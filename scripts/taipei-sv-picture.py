#!/usr/bin/env python3
"""A plan of the marks round a place, from taipei-sv-check.mjs draw, to look at or to show for checking.

  python3 scripts/taipei-sv-picture.py MARKS.json OUTDIR [BEFORE.json] [at=x,y,r]

One PNG a place, 82 m across; with BEFORE.json the older marks stand on the left. at= draws only r metres round x, y (metres
east and north of the centre). Needs cairocffi and a CJK font."""
import sys, json, math, os
import cairocffi as cairo

A = [a for a in sys.argv[1:] if '=' not in a]; at = next((list(map(float, a[3:].split(','))) for a in sys.argv[1:] if a.startswith('at=')), None)
if len(A) < 2: sys.exit(__doc__)
W, HEAD = 900, 46; X0, Y0, V = (at[0], at[1], 2 * at[2]) if at else (0, 0, 82); S = W / V
COL = {'r': (.82, .13, .18), 'y': (.91, .72, .14), 'yl': (.91, .72, .14), 'pky': (.91, .72, .14)}


def draw(x, D, ox, label):
    cx, cy = D['c']; kx = 111319.49 * math.cos(math.radians(cy)); ky = 111132.95
    f = lambda p: (((p[0] - cx) * kx - X0) * S + W / 2, W / 2 - ((p[1] - cy) * ky - Y0) * S)
    x.save(); x.translate(ox, HEAD); x.rectangle(0, 0, W, W); x.clip(); x.set_source_rgb(.94, .925, .91); x.paint(); x.set_fill_rule(cairo.FILL_RULE_EVEN_ODD)
    def poly(g):
        for p in g['coordinates'] if g['type'] == 'MultiPolygon' else [g['coordinates']]:
            for r in p:
                for i, q in enumerate(r): (x.line_to if i else x.move_to)(*f(q))
                x.close_path()
            x.fill()
    x.set_source_rgb(.47, .49, .51); [poly(q['geometry']) for q in D['surface']]
    x.set_source_rgb(.42, .6, .5); [poly(q['geometry']) for q in D['walks']]
    for q in D['fills']: x.set_source_rgb(*(COL['y'] if q['properties'].get('y') else (.96, .96, .94))); poly(q['geometry'])
    for q in D['lines']:
        x.set_source_rgb(*COL.get(q['properties'].get('k'), (.96, .96, .94))); x.set_line_width(max(1.4, .12 * S)); g = q['geometry']
        for l in g['coordinates'] if g['type'][0] == 'M' else [g['coordinates']]:
            for i, p in enumerate(l): (x.line_to if i else x.move_to)(*f(p))
            x.stroke()
    x.restore(); x.set_source_rgb(.1, .1, .1); x.select_font_face('Noto Sans CJK TC', 0, 1); x.set_font_size(24); x.move_to(ox + 12, 32); x.show_text(label)


N = json.load(open(A[0])); O = json.load(open(A[2])) if len(A) > 2 else None; os.makedirs(A[1], exist_ok=True)
for n, D in N.items():
    im = cairo.ImageSurface(cairo.FORMAT_RGB24, 2 * W + 16 if O else W, W + HEAD); x = cairo.Context(im); x.set_source_rgb(1, 1, 1); x.paint()
    if O: draw(x, O[n], 0, n + '　修改前'); draw(x, D, W + 16, n + '　修改後')
    else: draw(x, D, 0, n)
    p = os.path.join(A[1], n + '.png'); im.write_to_png(p); print(p)

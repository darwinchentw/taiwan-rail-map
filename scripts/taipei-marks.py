#!/usr/bin/env python3
"""Street-level imagery readings of Taipei's road markings -> docs/data/taipei-marks/{行政區}.json

  python3 scripts/taipei-marks.py                 rebuild every district from data/taipei-sv/readings/*.txt
  python3 scripts/taipei-marks.py READINGS.txt    add these readings (any districts: told by the ids' prefix)

The targets come from scripts/taipei-sv-targets.py (data/taipei-sv/{行政區}.json). A reading is one block of lines per
target, in this form (fields separated by |, lists by commas, left to right; lanes are numbered from the inside, 1 = the
lane next to the centre line or the left kerb):
  #大安-064
  N|3                       lanes
  K|G,G,G                   each lane's kind: G general, B bus, M motorcycle, R right turn only
  A|L,-,SR                  each lane's arrow: S L R SL SR U, - none seen
  D|ISL,D,D,E               the N+1 lines across, from the left edge to the right: D white dashed, W white solid, WW double
                            white, YY double yellow, Y yellow dashed, ISL island, E kerb
  S|3                       metres from the stop line to the crosswalk
  Z|CH|1-2|-20|-5           a zone: CH 槽化線, MB 機車停等區, LT 待轉區; lanes from-to; from and to in metres from the stop
                            line (upstream negative); any number of Z lines
  T|2|和平東路三段|-28|1.2  a 標字: lane (or lanes from-to), the text, where its near (upstream) end is in metres from the
                            stop line, and optionally the length of one character in metres (第150條's 變體字 is 2.5 m
                            long and 1 m wide; road names are often painted smaller). Chinese runs along the lane, read
                            from the far end (由遠而近); digits (速限) stand side by side across it. 禁行機車 and digits
                            are yellow (第178、179條), the rest white. Any number of T lines
  C|25.0114695,121.5360108  where the panorama actually is (lat,lng): street-level imagery
                            snaps to the nearest pano, often metres away from the target's cam; optional
  P|-38,-53                 where the lanes' arrow tips are, metres from the stop line, one number per set along the road; without
                            it one set is drawn, just upstream of the 停等區 or 4 m before the stop line
  P|1|-31                   the same for one lane, where it differs from the others
  I|MO|2|-5                 a symbol in the 停等區: MO motorcycle, BI bicycle, aS aL aR small arrow; its lane (2.5 = on the line
                            between lanes 2 and 3) and near end in metres from the stop line
  ?|...                     what could not be seen
Readings are merged into the district's file under their block code (the key the map's lane tiles carry) and way (f along
the block's centre line, b against it); a later reading of the same target replaces the earlier one.

File format: {code: {"f" | "b": {"id", "n", "k": [..], "a": [..], "d": [..], "s", "z": [[kind, lane from, lane to, s0, s1]],
  "t": [[lane from, lane to, text, s, character length or null]], "q", "c": [lng, lat], "h": heading, "cam": [lng, lat] the target's own camera, "off": [along,
  across] metres from the target's cam (along + downstream, across + to the right; the cam is width/4 right of the centre line, so across < -width/4 is the far side)}}}
The characters' outlines come from scripts/taipei-glyphs.py (docs/data/taipei-marks/glyphs.json): run it after this.
docs/data/taipei-marks/index.json lists the districts that have a file.
"""
import sys, os, json, re, math

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'docs', 'data', 'taipei-marks')
TARGETS = os.path.join(HERE, '..', 'data', 'taipei-sv')
KINDS, ARROWS, LINES, ZONES, SYMBOLS = set('GBMR'), {'S', 'L', 'R', 'SL', 'SR', 'U', 'LR', 'SLR', '-'}, {'D', 'W', 'WW', 'YY', 'Y', 'ISL', 'E'}, {'CH', 'MB', 'LT'}, {'MO', 'BI', 'SB', 'aS', 'aL', 'aR'}


def parse(text):
    out, cur, errs = {}, None, []
    for raw in text.splitlines():
        line = raw.strip()
        if not line: continue
        if line.startswith('#'): cur = out.setdefault(line[1:].strip(), {'z': [], 't': []}); continue
        if cur is None: errs.append(f'outside a target: {line}'); continue
        f = [x.strip() for x in line.split('|')]; k = f[0]
        try:
            if k == 'N': cur['n'] = int(f[1])
            elif k == 'K': cur['k'] = [x.strip() for x in f[1].split(',')]
            elif k == 'A': cur['a'] = [x.strip() for x in f[1].split(',')]
            elif k == 'D': cur['d'] = [x.strip() for x in f[1].split(',')]
            elif k == 'S': cur['s'] = float(f[1])
            elif k == 'Z':
                a, b = (f[2].split('-') + [f[2]])[:2]
                cur['z'].append([f[1], int(a), int(b), float(f[3]), float(f[4])])
            elif k == 'P' and len(f) > 2: cur.setdefault('pl', {})[f[1]] = [float(x) for x in f[2].split(',')]
            elif k == 'P': cur['p'] = [float(x) for x in f[1].split(',')]
            elif k == 'I':
                if f[1] not in SYMBOLS: errs.append(f'bad symbol: {line}')
                cur.setdefault('i', []).append([f[1], float(f[2]), float(f[3])])
            elif k == 'T':
                a, b = (f[1].split('-') + [f[1]])[:2]
                cur['t'].append([int(a), int(b), f[2], float(f[3]), float(f[4]) if len(f) > 4 and f[4] else None])
            elif k == 'C':
                la, lo = (float(x) for x in f[1].split(','))
                cur['c'] = [round(lo, 7), round(la, 7)]
            elif k == '?': cur['q'] = f[1]
            else: errs.append(f'unknown line: {line}')
        except (IndexError, ValueError): errs.append(f'bad line: {line}')
    for i, r in out.items():
        n = r.get('n')
        if not n:
            if r.get('q') == '無街景': continue
            errs.append(f'{i}: no N'); continue
        for key, ln, ok in (('k', n, KINDS), ('a', n, ARROWS), ('d', n + 1, LINES)):
            v = r.get(key)
            if v is None: errs.append(f'{i}: no {key.upper()}'); continue
            if len(v) != ln: errs.append(f'{i}: {key.upper()} has {len(v)} items, wants {ln}')
            bad = [x for x in v if x not in ok]
            if bad: errs.append(f'{i}: {key.upper()} has {bad}')
        for z in r['z']:
            if z[0] not in ZONES or not 1 <= z[1] <= z[2] <= n: errs.append(f'{i}: bad zone {z}')
        for t in r['t']:
            if not 1 <= t[0] <= t[1] <= n or not t[2]: errs.append(f'{i}: bad text {t}')
        if not r['z']: del r['z']
        if not r['t']: del r['t']
    return out, errs


def junctions():
    """data/taipei-sv/junctions.txt -> docs/data/taipei-marks/junctions.json, by Taipei tile. One junction per # block:
      LT|lat,lng|heading|width|depth     a 待轉區: its centre, the way its riders face on entering, metres across and along
      GL|lat,lng;lat,lng;...|on,gap      a 導引線 through the junction and its dash pattern in metres
      WL|lat,lng;...|lat,lng;...         a 左彎待轉區 (left-turn waiting lane): its lines from the right side to the left (three
                                         or more where two lanes wait side by side), each from
                                         the approach to the far end; dashed 0.5 m, with a stop line across the far end
      SL|lat,lng;lat,lng                 a stop line on a street with no lane data
      CX|lat,lng                         the city's crosswalk over this point is gone or has moved: leave it out
      CW|lat,lng;lat,lng;lat,lng;lat,lng its replacement: corners in turn, the first two along the way people walk
      BL|code|lat,lng;lat,lng|width|lanes|from  a one-way carriageway the tiles have no lanes for, in its direction; it can be read
                                         like any other through a target in data/taipei-sv/補充區.json with that key.
                                         from (optional): the tile's block it stands in for, which keeps the rest: the part
                                         after it on the way out, before it on the way in; !block: it stands in for all of it
      WK|lat,lng;...|lat,lng             綠色鋪面 (painted walkway) redrawn: its corners, and a point inside the city's one
                                         it replaces
      BX|lat,lng;lat,lng;...|width       a 自行車穿越道 along its middle, with a point at each bend
      AR|lat,lng|heading|S               an arrow by its tip, e.g. on the way out of the junction
      SY|lat,lng|heading|SB              a symbol by its near end: SB 自行車 with chevrons (共用車道), MO, BI
      YB|lat,lng;lat,lng;...|spacing     a 網狀線 (yellow box): its corners in turn, the first two along its long side; the
                                         lines inside run at 45 degrees to that side, spacing metres apart
      CH|lat,lng;...|heading|on,gap      a 槽化線 off the lanes: its outline, the way its bars point, their width and gap;
                                         a 4th field 無框 leaves the outline out (V bars are two halves, the outline then is LN)
      LN|lat,lng;lat,lng;...|width       a white solid line: 行人對角線's sides, 視障引導標線, a turn's edge line
      TX|lat,lng|heading|text|len|pitch  a 標字 off the lanes: the middle of its near end and the way its reader faces. Chinese
                                         runs along the way, each character len metres long, one every pitch metres; numerals
                                         stand side by side, pitch metres wide in all. 禁行機車 and speed limits are yellow
      ?|...                              what is uncertain (not published)
    What follows " # " on a line is the mark's number and source (scripts/taipei-sv-marks.py), not published either."""
    src = os.path.join(TARGETS, 'junctions.txt')
    if not os.path.exists(src): return
    T = json.load(open(os.path.join(HERE, '..', 'docs', 'data', 'taipei', 'index.json')))['tile']; by = {}
    ll = lambda s: [round(float(x), 7) for x in reversed(s.split(','))]; seen = {}
    def blocks(k):
        if k not in seen: q = os.path.join(HERE, '..', 'docs', 'data', 'taipei', k + '.json'); seen[k] = {l[8] for l in json.load(open(q)).get('l', []) if len(l) > 8} if os.path.exists(q) else set()
        return seen[k]
    for raw in open(src, encoding='utf-8'):
        f = [x.strip() for x in raw.split(' # ')[0].strip().split('|')]
        if f[0] == 'LT': it = ['lt', ll(f[1]), *map(float, f[2:5])]
        elif f[0] == 'GL': it = ['gl', [ll(p) for p in f[1].split(';')], [float(x) for x in f[2].split(',')]]
        elif f[0] == 'WL': it = ['wl', *[[ll(p) for p in l.split(';')] for l in f[1:]]]
        elif f[0] == 'BL': it = ['bl', f[1], [ll(p) for p in f[2].split(';')], float(f[3]), int(f[4]), *f[5:6]]
        elif f[0] == 'SL': it = ['sl', [ll(p) for p in f[1].split(';')]]
        elif f[0] == 'CX': it = ['cx', ll(f[1])]
        elif f[0] == 'CW':
            Q = [ll(p) for p in f[1].split(';')]; k = math.cos(math.radians(Q[0][1]))
            it = ['cw', 0, round(math.degrees(math.atan2(Q[1][1] - Q[0][1], (Q[1][0] - Q[0][0]) * k)) * 10 + 900), Q]
        elif f[0] == 'WK': it = ['wk', [ll(p) for p in f[1].split(';')], ll(f[2])]
        elif f[0] == 'BX': it = ['bx', [ll(p) for p in f[1].split(';')], float(f[2])]
        elif f[0] == 'SY':
            if f[3] not in SYMBOLS: sys.exit(f'junctions.txt: {raw}')
            it = ['sy', ll(f[1]), float(f[2]), f[3]]
        elif f[0] == 'YB': it = ['yb', [ll(p) for p in f[1].split(';')], float(f[2])]
        elif f[0] == 'CH': it = ['ch', [ll(p) for p in f[1].split(';')], float(f[2]), [float(x) for x in f[3].split(',')], *([1] if f[4:5] == ['無框'] else [])]
        elif f[0] == 'LN': it = ['ln', [ll(p) for p in f[1].split(';')], float(f[2])]
        elif f[0] == 'TX': it = ['tx', ll(f[1]), float(f[2]), f[3], float(f[4]), float(f[5])]
        elif f[0] == 'AR': it = ['ar', ll(f[1]), float(f[2]), f[3]]
        elif not f[0] or f[0][0] in '#?': continue
        else: sys.exit(f'junctions.txt: {raw}')
        p = it[1] if f[0] in ('LT', 'AR', 'CX', 'SY', 'TX') else it[3][0] if f[0] == 'CW' else it[2][0] if f[0] == 'BL' else it[1][0]
        a, b = int(p[0] // T), int(p[1] // T); key = f'{a}_{b}'
        if f[0] == 'BL' and len(it) > 5 and it[5]:              # a BL that stands in for a block goes with the tile that has it
            near = [key] + [f'{a + i}_{b + j}' for i in (-1, 0, 1) for j in (-1, 0, 1)]; key = next((k for k in near if it[5].lstrip('!') in blocks(k)), key)
        by.setdefault(key, []).append(it)
    json.dump(by, open(os.path.join(OUT, 'junctions.json'), 'w'), separators=(',', ':'))
    print(f'junctions.json: {sum(map(len, by.values()))} marks')
    import importlib.util                                   # the marks' numbers and sources, and the list of them
    s = importlib.util.spec_from_file_location('marks', os.path.join(HERE, 'taipei-sv-marks.py')); m = importlib.util.module_from_spec(s); s.loader.exec_module(m)
    L = m.lines(); e = m.check(L)
    if e: sys.exit('\n'.join(['junctions.txt:'] + e))
    m.write_csv(L)


def main():
    import glob
    args = [a for a in sys.argv[1:] if not a.endswith('區')]       # a district name first (the old form) is not needed
    whole = not args
    files = sorted(glob.glob(os.path.join(TARGETS, 'readings', '*.txt'))) if whole else args
    R, errs = {}, []
    for f in files:                                   # in name order, so a later file's reading of a target wins
        r, e = parse(open(f, encoding='utf-8').read()); R.update(r); errs += [f'{os.path.basename(f)}: {x}' for x in e]
    T = {}
    for d in {i.split('-')[0] + '區' for i in R}:
        p = os.path.join(TARGETS, d + '.json')
        if os.path.exists(p): T.update({t['id']: (d, t) for t in json.load(open(p))})
    errs += [f'{i}: not a target' for i in R if i not in T]
    if errs: sys.exit('\n'.join(errs))
    R = {i: r for i, r in R.items() if r.get('n')}  # 無街景: read, nothing to draw
    import math
    for i, r in R.items():                          # how far the panorama sits from where the target asked for it
        t = T[i][1]; r['h'] = t['heading']; r['cam'] = t['cam']   # the map's #sv falls back to it when there is no C
        if 'c' not in r: continue
        (lo0, la0), (lo, la) = t['cam'], r['c']; h = math.radians(t['heading'])
        dx = (lo - lo0) * 111320 * math.cos(math.radians(la0)); dy = (la - la0) * 110540
        a, c = dx * math.sin(h) + dy * math.cos(h), dx * math.cos(h) - dy * math.sin(h)
        r['off'] = [round(a, 1), round(c, 1)]
        if abs(a) > 15 or c < -t['width'] / 4: print(f'check {i}: pano {a:+.0f} m along, {c:+.0f} m across'
                                                       + (' (可能在對向，分隔島路段常誤報)' if c < -t['width'] / 4 else ''))
    for i, r in sorted(R.items()):                  # readings worth a second look
        t = T[i][1]; why = []
        if t.get('osm') and r['n'] != t['osm']: why.append(f"車道數 {r['n']}，OpenStreetMap {t['osm']}")
        if r['d'][0] == 'WW': why.append('左邊界是雙白線，可能漏了左側車道')
        if t['sig'] and 's' not in r: why.append('沒有停止線距離，17 m 那張可補')
        if t.get('check') == 'dir': why.append('方向是推測的')
        if '對向' in r.get('q', ''): why.append('街景在對向')
        if why: print(f'check {i}: ' + '；'.join(why))
    os.makedirs(OUT, exist_ok=True); by = {}
    for i, r in R.items():
        d, t = T[i]; by.setdefault(d, {}).setdefault(t['key'], {})[t['dir']] = {'id': i, **r}
    for d, M in by.items():
        path = os.path.join(OUT, d + '.json')
        if not whole and os.path.exists(path):
            old = json.load(open(path))
            for k, v in M.items(): old.setdefault(k, {}).update(v)
            M = old
        json.dump(dict(sorted(M.items())), open(path, 'w'), ensure_ascii=False, separators=(',', ':'))
        print(f'{os.path.relpath(path)}: {sum(len(v) for v in M.values())} ways on {len(M)} blocks')
    junctions()
    import subprocess; subprocess.run([sys.executable, os.path.join(HERE, 'taipei-ids.py'), 'entry'], check=True)   # the readings' marks, one number each
    names = sorted(f[:-5] for f in os.listdir(OUT) if f.endswith('.json') and f not in ('index.json', 'glyphs.json', 'junctions.json'))
    json.dump({'files': names}, open(os.path.join(OUT, 'index.json'), 'w'), ensure_ascii=False)


if __name__ == '__main__':
    main()

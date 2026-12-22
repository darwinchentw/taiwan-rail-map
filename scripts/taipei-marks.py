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
  ?|...                     what could not be seen
Readings are merged into the district's file under their block code (the key the map's lane tiles carry) and way (f along
the block's centre line, b against it); a later reading of the same target replaces the earlier one.

File format: {code: {"f" | "b": {"id", "n", "k": [..], "a": [..], "d": [..], "s", "z": [[kind, lane from, lane to, s0, s1]],
  "t": [[lane from, lane to, text, s, character length or null]], "q", "c": [lng, lat], "h": heading, "cam": [lng, lat] the target's own camera, "off": [along,
  across] metres from the target's cam (along + downstream, across + to the right; the cam is width/4 right of the centre line, so across < -width/4 is the far side)}}}
The characters' outlines come from scripts/taipei-glyphs.py (docs/data/taipei-marks/glyphs.json): run it after this.
docs/data/taipei-marks/index.json lists the districts that have a file.
"""
import sys, os, json, re

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'docs', 'data', 'taipei-marks')
TARGETS = os.path.join(HERE, '..', 'data', 'taipei-sv')
KINDS, ARROWS, LINES, ZONES = set('GBMR'), {'S', 'L', 'R', 'SL', 'SR', 'U', 'LR', 'SLR', '-'}, {'D', 'W', 'WW', 'YY', 'Y', 'ISL', 'E'}, {'CH', 'MB', 'LT'}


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
    names = sorted(f[:-5] for f in os.listdir(OUT) if f.endswith('.json') and f not in ('index.json', 'glyphs.json'))
    json.dump({'files': names}, open(os.path.join(OUT, 'index.json'), 'w'), ensure_ascii=False)


if __name__ == '__main__':
    main()

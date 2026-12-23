#!/usr/bin/env python3
"""One batch of street-level imagery targets to read (data/taipei-sv/batches.json; procedure in data/taipei-sv/README.md).

  python3 scripts/taipei-sv-batch.py B05          the batch's shots: number, the targets it serves, where to stand and which way to look
  python3 scripts/taipei-sv-batch.py --status     every batch: read or not (by the files in data/taipei-sv/readings)

A shot is two screenshots, 35 m and 17 m before the stop line. Targets whose cameras stand within 15 m of each other and look the same way (±20°) share
one: read each of them from it. Batches hold at most 40 shots; phase 1 is signalled junctions, phase 2 the rest.
"""
import sys, os, json, glob, re, math

HERE = os.path.dirname(os.path.abspath(__file__))
SV = os.path.join(HERE, '..', 'data', 'taipei-sv')


def view(lng, lat, h): return f'{lat:.7f},{lng:.7f}  heading {h:.0f}  pitch -15  fov 90'


def nearer(t):
    """The 17 m camera: 18 m on from cam along heading, unless the target names its own."""
    if 'near' in t: return t['near']
    h = math.radians(t['heading']); lng, lat = t['cam']
    return [lng + math.sin(h) * 18 / (111320 * math.cos(math.radians(lat))), lat + math.cos(h) * 18 / 110800, t['heading']]


def main():
    B = json.load(open(os.path.join(SV, 'batches.json')))
    read = set()
    for f in glob.glob(os.path.join(SV, 'readings', '*.txt')):
        read |= set(re.findall(r'^#(\S+)', open(f, encoding='utf-8').read(), re.M))
    if len(sys.argv) < 2: sys.exit(__doc__)
    if sys.argv[1] == '--status':
        for b in B:
            ids = [i for s in b['shots'] for i in s]; n = sum(i in read for i in ids)
            print(f"{b['batch']}  phase {b['phase']}  {'、'.join(b['districts']):<12} {len(b['shots']):>2} shots {len(ids):>2} targets  "
                  f"{'done' if n == len(ids) else f'{n} read' if n else '-'}")
        return
    b = next((b for b in B if b['batch'] == sys.argv[1].upper()), None)
    if not b: sys.exit('no such batch')
    T = {}
    for d in b['districts']: T.update({t['id']: t for t in json.load(open(os.path.join(SV, d + '.json')))})
    for k, s in enumerate(b['shots'], 1):
        if all(i in read for i in s): continue
        t = T[s[0]]
        far = view(*t.get('view', [*t['cam'], t['heading']])); near = view(*nearer(t))
        print(f"{k:02d} {','.join(s)}{'  [方向存疑：先看車流方向]' if t.get('check') == 'dir' else ''}\n   35m {far}\n   17m {near}")


if __name__ == '__main__':
    main()

#!/usr/bin/env python3
"""One command to check junctions after their marks are written (procedure in data/taipei-sv/README.md).

  python3 scripts/taipei-sv-verify.py NAME [NAME ...] [ok=NAME,NAME] [base=COMMIT] [out=DIR]
                                                                                 everything below; exit code 1 if something is wrong
  python3 scripts/taipei-sv-verify.py gaps NAME [NAME ...]                       only the checklist, side by side; changes no file

The whole run: rebuild the map data (taipei-marks.py); the checklist of each NAME; draw every finished junction as it was and
as it is, and report the ones not named that changed; stop lines, arrows and bad coordinates over a sample; then before/after
and numbered plans of each NAME in DIR (default /tmp/taipei-verify). base is what "before" means: the last commit, or with
nothing left to commit, what is on GitHub (or the commit before, where that is the same). ok= names junctions that were
meant to change: they are still reported, but do not fail the run.

The checklist: what is in the readings and in junctions.txt counts as 有. Everything else has to be answered in the junction's
block in junctions.txt, or it is 漏:
  ?核|北|沒有|待轉格,自行車穿越道       looked, and there is none
  ?核|北|看不到|進入箭頭               could not be seen; also where some lanes were read and others not
  ?核|全|沒有|引導虛線,網狀線          things that belong to no side
  ?側|西巷|275                        one more side (an alley without lane data): its name and its bearing from the centre
  ?側|北巷|335|25.07,121.57            an alley off to the side of the centre: the marks within 8 m of that point are its own
進入 stands for all of an approach's own items, 駛離 for the exit's, 全部 for a side's every item. 沒有 where there is one is 矛盾.
"""
import sys, os, re, json, math, glob, subprocess, shutil, importlib.util
from collections import Counter

HERE = os.path.dirname(os.path.abspath(__file__)); REPO = os.path.dirname(HERE); SV = os.path.join(REPO, 'data', 'taipei-sv')


def load(n):
    s = importlib.util.spec_from_file_location(n.replace('-', '_'), os.path.join(HERE, n + '.py')); m = importlib.util.module_from_spec(s); s.loader.exec_module(m); return m


mk, jn, tm = load('taipei-sv-marks'), load('taipei-sv-junction'), load('taipei-marks')
IN = ['進入箭頭', '停止線', '停等區', '機車圖案', '自行車圖案']; OUT = ['駛離箭頭']
SIDE = IN + ['待轉格', '左彎待轉區'] + OUT + ['行穿線', '自行車穿越道', '標字', '路緣自行車']; WHOLE = ['引導虛線', '網狀線', '槽化線', '白實線']
ALIAS = {'進入': IN, '駛離': OUT, '全部': SIDE}
turn = lambda a, b: abs((a - b + 180) % 360 - 180)
rel = lambda c, la, lo: ((lo - c[0]) * jn.kx(c[1]), (la - c[1]) * jn.KY)
bear = lambda x, y: math.degrees(math.atan2(x, y)) % 360


def centres(L):
    """name -> [lng, lat]: what put wrote down, else the middle of the city's crosswalks round the marks"""
    C, P = {}, {}
    for l, n in mk.walk(L):
        if l.startswith('?中心|'): C[n] = list(map(float, reversed(l.split('|')[1].split(','))))
    for _, n, k, _, body, _ in mk.rows(L):
        if k != 'BL': P.setdefault(n, []).append(mk.middle(body))
    mid = lambda p, i: (min(q[i] for q in p) + max(q[i] for q in p)) / 2
    for n, p in P.items():
        if n in C: continue
        c = [mid(p, 1), mid(p, 0)]; W = [[sum(q[i] for q in Q) / len(Q) for i in (0, 1)] for Q in jn.outlines(c)[0]]; W = [w for w in W if math.hypot(*w) < 40]
        C[n] = [c[0] + mid(W, 0) / jn.kx(c[1]), c[1] + mid(W, 1) / jn.KY] if len(W) > 2 else c
    return C


def readings():
    R, errs = {}, []
    for f in sorted(glob.glob(os.path.join(SV, 'readings', '*.txt'))): r, e = tm.parse(open(f, encoding='utf-8').read()); R.update(r); errs += e
    return R


def approaches(c):
    """the targets that run into this junction; the supplementary ones too"""
    O = []
    for f in glob.glob(os.path.join(SV, '*區.json')):
        for t in json.load(open(f)):
            if not t.get('sig'): continue
            h = math.radians(t['heading']); x, y = t['cam']
            if jn.near((x + math.sin(h) * 50 / jn.kx(y), y + math.cos(h) * 50 / jn.KY), c) < 45: O.append(t)
    return O


def sides(name, L, c, A, M):
    S = {}; H = [(t['heading'] + 180) % 360 for t in A]
    H += [float(b.split('|')[2]) for k, b in M if k == 'AR' and leaving(c, b)]
    G = []
    for h in H:
        g = next((g for g in G if turn(g[0], h) < 35), None)
        g.append(h) if g else G.append([h])
    four = lambda h: '北東南西'[round(h / 90) % 4]; eight = lambda h: ['北', '東北', '東', '東南', '南', '西南', '西', '西北'][round(h / 45) % 8]
    n = Counter(four(g[0]) for g in G)
    for g in G:
        s = four(g[0]) if n[four(g[0])] == 1 else eight(g[0])
        while s in S: s += "'"
        S[s] = g[0]
    for l, m in mk.walk(L):
        if m == name and l.startswith('?側|'): f = l.split('|'); S[f[1]] = float(f[2])
    return S


def leaving(c, body):
    f = body.split('|'); la, lo = mk.middle(body); return turn(float(f[2]), bear(*rel(c, la, lo))) < 90


def checklist(name, L, C, R):
    """-> (sides, {(side, item): answer}, problems)"""
    c = C[name]; M = [(k, b) for _, n, k, _, b, _ in mk.rows(L) if n == name]; gone = {b.split('|')[5] for k, b in M if k == 'BL' and b.count('|') > 4}
    A = [t for t in approaches(c) if t['id'] in R or t['key'] not in gone]; S = sides(name, L, c, A, M)
    own = {f[1]: rel(c, *map(float, f[3].split(','))) for l, m in mk.walk(L) if m == name and l.startswith('?側|') and len(f := l.split('|')) > 3}
    at = lambda h: min((s for s in S if s not in own), key=lambda s: turn(S[s], h)); has, part, E = {}, {}, []
    yes = lambda s, i, what='': has.setdefault((s, i), []).append(what)
    miss = lambda s, i, what: part.setdefault((s, i), []).append(what)
    for t in A:
        s, r = at((t['heading'] + 180) % 360), R.get(t['id'])
        if not r or not r.get('n'): [miss(s, i, t['id'] + ' 沒有判讀') for i in IN]; continue
        a = r['a']
        if any(x != '-' for x in a): yes(s, '進入箭頭')
        if '-' in a: miss(s, '進入箭頭', f"{t['id']} 第 {'、'.join(str(i + 1) for i, x in enumerate(a) if x == '-')} 車道")
        yes(s, '停止線') if 's' in r else miss(s, '停止線', t['id'])
        if any(z[0] == 'MB' for z in r.get('z', [])): yes(s, '停等區')
        if any(z[0] == 'CH' for z in r.get('z', [])): yes('全', '槽化線')
        if any(z[0] == 'LT' for z in r.get('z', [])): yes(s, '待轉格')
        if r.get('t'): yes(s, '標字')
        for i in r.get('i', []):
            if i[0] in ('MO', 'BI', 'SB'): yes(s, {'MO': '機車圖案', 'BI': '自行車圖案', 'SB': '路緣自行車'}[i[0]])
    for k, b in M:
        f = b.split('|'); P = [rel(c, float(x), float(y)) for x, y in mk.LL.findall(b)]; mid = [sum(p[i] for p in P) / len(P) for i in (0, 1)] if P else [0, 0]
        a = next((s for s, p in own.items() if math.dist(mid, p) < 8), None); i = {'LT': '待轉格', 'SL': '停止線', 'BX': '自行車穿越道', 'CW': '行穿線', 'TX': '標字'}.get(k)
        if a and i: yes(a, i)
        elif k == 'LT': yes(at((float(f[2]) + 180) % 360), '待轉格')
        elif k == 'WL': q = [rel(c, float(x), float(y)) for x, y in mk.LL.findall(f[1])]; yes(at(bear(q[0][0] - q[-1][0], q[0][1] - q[-1][1])), '左彎待轉區')
        elif k == 'AR': out = leaving(c, b); yes(at(float(f[2]) if out else (float(f[2]) + 180) % 360), '駛離箭頭' if out else '進入箭頭')
        elif k == 'SL': yes(at(bear(*[sum(p[i] for p in P) / len(P) for i in (0, 1)])), '停止線')
        elif k == 'BX': [yes(at(bear((p[0] + q[0]) / 2, (p[1] + q[1]) / 2)), '自行車穿越道') for p, q in zip(P, P[1:]) if math.dist(p, q) > 6]
        elif k == 'CW': yes(at(bear(*[sum(p[i] for p in P) / len(P) for i in (0, 1)])), '行穿線')
        elif k == 'TX': yes(at(bear(*P[0])), '標字')
        elif k == 'SY': yes(at(bear(*P[0])), {'SB': '路緣自行車', 'MO': '機車圖案', 'BI': '自行車圖案'}.get(f[3], '標字'))
        elif k in ('GL', 'YB', 'CH', 'LN'): yes('全', {'GL': '引導虛線', 'YB': '網狀線', 'CH': '槽化線', 'LN': '白實線'}[k])
    gone = [rel(c, *map(float, b.split('|')[1].split(','))) for k, b in M if k == 'CX']
    def inside(p, Q): return sum((a[1] > p[1]) != (b[1] > p[1]) and p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0] for a, b in zip(Q, Q[1:] + Q[:1])) % 2
    for Q in jn.outlines(c)[0]:
        m = [sum(p[i] for p in Q) / len(Q) for i in (0, 1)]
        if 4 < math.hypot(*m) < 38 and not any(inside(g, Q) for g in gone): yes(at(bear(*m)), '行穿線')
    said = {}
    for l, n in mk.walk(L):
        if n != name or not l.startswith('?核|'): continue
        f = l.split('|')
        if len(f) != 4 or f[2] not in ('沒有', '看不到') or f[1] not in [*S, '全']: E.append(f'寫法有誤：{l}（方向可用 {"、".join([*S, "全"])}）'); continue
        for i in f[3].split(','):
            I = ALIAS.get(i, [i])
            for i in I:
                if i not in (WHOLE if f[1] == '全' else SIDE): E.append(f'沒有這個項目：{i}（{l}）'); continue
                # an alias fills in the rest, and gives way to what is there
                if len(I) > 1 and (f[1], i) in has and f[2] == '沒有': continue
                if said.get((f[1], i), f[2]) != f[2]: E.append(f'{f[1]} {i}：同時寫了沒有和看不到')
                said[f[1], i] = f[2]
    V = {}
    for s, i in [(s, i) for s in S for i in SIDE] + [('全', i) for i in WHOLE]:
        k = (s, i); a = said.get(k)
        if k in has and a == '沒有': V[k] = '矛盾'; E.append(f'{s} {i}：寫了沒有，資料裡卻有')
        elif k in part and a != '看不到' and not (a == '沒有' and k not in has): V[k] = '漏'; E.append(f'{s} {i}：{"；".join(part[k])}')
        elif k in has: V[k] = '有' + (f'{len(has[k])}' if i in ('駛離箭頭', '待轉格') and len(has[k]) > 1 else '') + ('＊' if a == '看不到' else '')
        elif a: V[k] = a
        elif i in ('機車圖案', '自行車圖案') and V.get((s, '停等區')) == '沒有': V[k] = '沒有'
        else: V[k] = '漏'; E.append(f'{s} {i}：沒有資料，也沒有說明')
    return S, V, E


def show(name, L, C, R):
    if name not in C: sys.exit(f'junctions.txt 沒有 {name}')
    S, V, E = checklist(name, L, C, R); print(f'\n【{name}】核對表（＊ 部分車道看不到）\n| 項目 | ' + ' | '.join(S) + ' |\n|' + '---|' * (len(S) + 1))
    for i in SIDE: print(f'| {i} | ' + ' | '.join(V[s, i] for s in S) + ' |')
    print('路口內：' + '、'.join(f'{i} {V["全", i]}' for i in WHOLE))
    if E: print(f'✗ {len(E)} 項要補：\n  ' + '\n  '.join(E))
    else: print('✓ 沒有漏項')
    return not E


def run(*a, **k):
    r = subprocess.run(a, cwd=REPO, capture_output=True, text=True, **k)
    if r.returncode: sys.exit(f'✗ {" ".join(a[:3])}\n{(r.stderr or r.stdout)[-3000:]}')
    return r.stdout.strip()


def baseline(ref, d):
    if not ref:
        up = subprocess.run(['git', 'rev-parse', '-q', '--verify', '@{u}'], cwd=REPO, capture_output=True, text=True).stdout.strip(); head = run('git', 'rev-parse', 'HEAD')
        ref = 'HEAD' if run('git', 'status', '--porcelain', '--', 'docs', 'data/taipei-sv') else up if up and up != head else 'HEAD~1'
    ref = run('git', 'rev-parse', '--short', '--verify', ref + '^{commit}'); shutil.rmtree(d, ignore_errors=True); os.makedirs(d)
    p = subprocess.Popen(['git', 'archive', ref, 'docs', 'package.json'], cwd=REPO, stdout=subprocess.PIPE); subprocess.run(['tar', 'x', '-C', d], stdin=p.stdout, check=True)
    if p.wait(): sys.exit(f'✗ git archive {ref}')
    return ref


def around(D, r=41):
    """what is drawn within r metres of the middle, by kind"""
    c = D['c']; K = Counter()
    def flat(g): return [g] if isinstance(g[0], (int, float)) else [p for q in g for p in flat(q)]
    for k in ('surface', 'fills', 'lines', 'bays', 'walks'):
        for q in D[k]:
            if any(math.hypot(*rel(c, p[1], p[0])) < r for p in flat(q['geometry']['coordinates'])): K[k, json.dumps([q['geometry'], q['properties']], sort_keys=True)] += 1
    return K


def main():
    a = sys.argv[1:]; opt = dict(x.split('=', 1) for x in a if '=' in x); N = [x for x in a if '=' not in x]
    if not N or N == ['gaps'] or set(opt) - {'base', 'out', 'ok'}: sys.exit(__doc__)
    L = mk.lines(); C = centres(L)
    if N[0] == 'gaps': R = readings(); sys.exit(not all([show(n, L, C, R) for n in N[1:]]))
    for n in N:
        if n not in C: sys.exit(f'junctions.txt 沒有 {n}')
    out = os.path.abspath(opt.get('out', '/tmp/taipei-verify')); os.makedirs(out, exist_ok=True); bad = []; base = os.path.join(out, 'base')
    run(sys.executable, 'scripts/taipei-marks.py'); print('✓ 重建資料')
    R = readings(); G = json.load(open(os.path.join(REPO, 'docs/data/taipei-marks/glyphs.json'))); G = G.get('glyphs', G)
    text = {ch for r in R.values() for t in r.get('t', []) for ch in t[2]} | {ch for _, _, k, _, b, _ in mk.rows(L) if k == 'TX' for ch in b.split('|')[3]}
    lack = sorted(ch for ch in text if ch not in G and not ch.isspace())
    if lack: bad.append('字形'); print(f'✗ 缺字形 {"".join(lack)}：重跑 taipei-glyphs.py')
    for n in N:
        if not show(n, L, C, R): bad.append(n + ' 漏項')
    ref = baseline(opt.get('base'), base); P = [f'{n}={c[0]:.7f},{c[1]:.7f}' for n, c in C.items()]; was = {**os.environ, 'ROOT': base}; chk = ('node', 'scripts/taipei-sv-check.mjs')
    fa, fb = os.path.join(out, 'before.json'), os.path.join(out, 'after.json'); run(*chk, 'draw', fa, *P, env=was); run(*chk, 'draw', fb, *P)
    O, D = json.load(open(fa)), json.load(open(fb)); print(f'\n【其他路口】和 {ref} 比較'); same = 0
    for n in C:
        if re.search(r'null|NaN', json.dumps(D[n])): bad.append(n + ' 錯誤座標'); print(f'✗ {n}：有錯誤座標')
        if n in N: continue
        x, y = around(O[n]), around(D[n])
        if x == y: same += 1; continue
        d = Counter(); [d.update({(k[0], s): v}) for q, s in ((x - y, '-'), (y - x, '+')) for k, v in q.items()]
        fine = n in opt.get('ok', '').split(',')
        if not fine: bad.append(n + ' 變了')
        print(f'{"△" if fine else "✗"} {n} 變了：' + '、'.join(f'{k} {s}{v}' for (k, s), v in sorted(d.items())))
    print(f'✓ {same} 個相同')
    x, y = run(*chk, 'count', env=was), run(*chk, 'count'); print(f'\n【抽樣統計】\n  前 {x}\n  後 {y}')
    if not y.endswith('bad coordinates 0'): bad.append('抽樣有錯誤座標')
    if x != y: print('  數字不同：確認是這次的修改造成的')
    print('\n【圖】')
    for f, E in ((fa, O), (fb, D)): json.dump({n: E[n] for n in N}, open(f, 'w'))
    run(sys.executable, 'scripts/taipei-sv-picture.py', fb, out, fa)
    for n in N:
        os.replace(os.path.join(out, n + '.png'), os.path.join(out, f'對照圖_{n}.png')); run(sys.executable, 'scripts/taipei-sv-marks.py', 'picture', fb, n, os.path.join(out, f'編號圖_{n}.png'))
        print(f'  {out}/對照圖_{n}.png\n  {out}/編號圖_{n}.png')
    shutil.rmtree(base); print('\n' + ('✗ 要處理：' + '、'.join(bad) if bad else '✓ 全部通過')); sys.exit(bool(bad))


if __name__ == '__main__': main()

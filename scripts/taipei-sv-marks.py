#!/usr/bin/env python3
"""The number and the source of every mark in data/taipei-sv/junctions.txt, to manage them one by one.

A mark's line ends in " # number|when shot|by whom|how placed", e.g.  BX|25.03,121.51;...|1.8 # BX02|2026-05|使用者|估計
  number      the mark's type and two digits, counted within its junction. In full: 公園凱達格蘭-BX02. A number is never
              used again: a mark taken out leaves "?刪除|BX02|why" behind. A BL goes by its own code (the block's key).
  when shot   YYYY-MM, YYYY-MM~MM, YYYY-MM~YYYY-MM, or YYYY; 未註明 where nobody wrote it down
  by whom     使用者 (a user's panorama), 航照 (the aerial photographs only), 未註明;
              使用者+航照: what from the panorama, where from the photographs (scripts/taipei-ortho.py)
  how placed  實測 (laid flat and measured), 估計 (worked out from something else), 未註明

  python3 scripts/taipei-sv-marks.py number                    number the marks that have none (put does this by itself)
  python3 scripts/taipei-sv-marks.py list [NAME|TYPE|估計|...]   the marks whose line in the list holds every word given
  python3 scripts/taipei-sv-marks.py csv                       write data/taipei-sv/路口標線清單.csv
  python3 scripts/taipei-sv-marks.py check                     missing or repeated numbers, bad source fields
  python3 scripts/taipei-sv-marks.py move ID EAST,NORTH        shift a mark by metres
  python3 scripts/taipei-sv-marks.py source ID WHEN|WHO|HOW    change its source
  python3 scripts/taipei-sv-marks.py delete ID WHY             take it out, keeping its number from being used again
  python3 scripts/taipei-sv-marks.py picture MARKS.json NAME OUT.png [at=x,y,r]   the plan with every number on it
                                                               (MARKS.json from taipei-sv-check.mjs draw)
After move or delete run scripts/taipei-marks.py. A BL is moved by hand: its readings hang on it."""
import sys, os, re, csv, math, json

HERE = os.path.dirname(os.path.abspath(__file__)); SV = os.path.join(HERE, '..', 'data', 'taipei-sv')
SRC, CSV = os.path.join(SV, 'junctions.txt'), os.path.join(SV, '路口標線清單.csv')
TYPES = {'LT': '待轉格', 'GL': '引導虛線', 'WL': '左彎待轉區', 'SL': '停止線', 'CX': '移除市府行穿線', 'CW': '重畫行穿線', 'BL': '補車道路段', 'BX': '自行車穿越道',
         'AR': '箭頭', 'SY': '圖案', 'YB': '網狀線', 'CH': '槽化線', 'LN': '白實線', 'TX': '標字', 'WK': '重畫綠色鋪面'}
WHO, HOW = ('使用者', '航照', '使用者+航照', '未註明'), ('實測', '估計', '未註明')
WHEN = re.compile(r'^(未註明|\d{4}(-\d\d(~(\d{4}-)?\d\d)?)?)$')
LL = re.compile(r'(\d\d\.\d{5,}),(\d{3}\.\d{5,})'); KY = 111132.95
kx = lambda la: 111319.49 * math.cos(math.radians(la))
lines = lambda: open(SRC, encoding='utf-8').read().rstrip('\n').split('\n')


def save(L): open(SRC, 'w', encoding='utf-8').write('\n'.join(L) + '\n')


def rows(L):
    """(line number, junction, type, number or '', the mark, [when, who, how]) of each mark"""
    name = ''
    for i, l in enumerate(L):
        if l.startswith('#'): name = l[1:].strip()
        elif l.split('|')[0] in TYPES:
            body, _, tail = l.partition(' # '); t = tail.split('|') if tail else []
            # a source written without a number (as put takes it) has three fields
            num, src = (t[0], t[1:]) if len(t) == 4 else ('', t); k = body.split('|')[0]
            yield i, name, k, num, body, (src + ['未註明'] * 3)[:3]


def number(L):
    used = {}
    for l, name in walk(L):
        for m in re.findall(r'(?:^\?刪除\|| # )([A-Z]{2})(\d+)\|', l): used[name, m[0]] = max(used.get((name, m[0]), 0), int(m[1]))
    n = 0
    for i, name, k, num, body, src in list(rows(L)):
        if num: continue
        if k == 'BL': num = body.split('|')[1]
        else: used[name, k] = used.get((name, k), 0) + 1; num = f'{k}{used[name, k]:02d}'
        L[i] = f'{body} # {"|".join([num] + src)}'; n += 1
    return n


def walk(L):
    name = ''
    for l in L:
        if l.startswith('#'): name = l[1:].strip()
        yield l, name


full = lambda name, k, num: num if k == 'BL' else f'{name}-{num}'


def middle(body):
    P = [(float(a), float(b)) for a, b in LL.findall(body)]
    return sum(p[0] for p in P) / len(P), sum(p[1] for p in P) / len(P)


def detail(k, body):
    f = body.split('|'); return {'AR': lambda: f'{f[3]}（朝 {f[2]}°）', 'TX': lambda: f'{f[3]}（朝 {f[2]}°）', 'SY': lambda: f[3], 'LT': lambda: f'朝 {f[2]}°'}.get(k, str)()


def table(L):
    for i, name, k, num, body, src in rows(L):
        la, lo = middle(body); yield [full(name, k, num), name, TYPES[k], detail(k, body), *src, f'{la:.7f}', f'{lo:.7f}']


def write_csv(L):
    with open(CSV, 'w', encoding='utf-8-sig', newline='') as f:
        w = csv.writer(f, lineterminator='\n'); w.writerow('編號 路口 類型 內容 拍攝年月 來源 位置 緯度 經度'.split()); R = list(table(L)); w.writerows(R)
    print(f'路口標線清單.csv: {len(R)} marks, {sum(r[6] == "估計" for r in R)} 估計, {sum("未註明" in r[4:7] for r in R)} 未註明')


def check(L):
    E, seen = [], {}
    gone = {f'{n}-{m}' for l, n in walk(L) for m in re.findall(r'^\?刪除\|([A-Z]{2}\d+)\|', l)}
    for i, name, k, num, body, src in rows(L):
        n = full(name, k, num)
        if not num: E.append(f'line {i + 1}: no number'); continue
        if n in seen or n in gone: E.append(f'line {i + 1}: {n} used twice')
        seen[n] = 1
        if num != body.split('|')[1] if k == 'BL' else not re.match(rf'^{k}\d\d+$', num): E.append(f'line {i + 1}: {num} on a {k}')
        if not WHEN.match(src[0]) or src[1] not in WHO or src[2] not in HOW: E.append(f'line {i + 1}: {n}: {"|".join(src)}')
    return E


def find(L, n):
    for r in rows(L):
        if full(r[1], r[2], r[3]) == n: return r
    sys.exit(f'no such mark: {n}')


def picture(marks, name, out, at):
    import cairocffi as cairo, subprocess, tempfile
    d = tempfile.mkdtemp(); M = json.load(open(marks)); D = next((v for k, v in M.items() if name in k), None)
    if not D: sys.exit(f'{name} is not in {marks}')
    json.dump({name: D}, open(d + '/m.json', 'w')); subprocess.run([sys.executable, HERE + '/taipei-sv-picture.py', d + '/m.json', d] + (['at=' + at] if at else []), check=True, stdout=subprocess.DEVNULL)
    A = list(map(float, at.split(','))) if at else [0, 0, 41]; base = cairo.ImageSurface.create_from_png(f'{d}/{name}.png'); Z = 2; W, H = base.get_width(), base.get_height()
    im = cairo.ImageSurface(cairo.FORMAT_RGB24, W * Z, H * Z); x = cairo.Context(im); x.scale(Z, Z); x.set_source_surface(base); x.paint(); S = W / (2 * A[2]); cx, cy = D['c']
    x.select_font_face('Noto Sans CJK TC', 0, 1); x.set_font_size(10); put = []; hidden = 0
    x.rectangle(0, 0, W, H); x.clip()
    for i, nm, k, num, body, src in rows(lines()):
        if nm != name: continue
        la, lo = middle(body); px = ((lo - cx) * kx(cy) - A[0]) * S + W / 2; py = 46 + W / 2 - ((la - cy) * KY - A[1]) * S
        if not (0 < px < W and 46 < py < H): hidden += 1; continue
        t = num.replace(name + '-', ''); w = x.text_extents(t)[2] + 6; h = 13
        # the nearest free place round the mark, nearest first
        for r, a in [(0, 0)] + [(r, a) for r in range(9, 90, 7) for a in range(0, 360, 30)]:
            X, Y = px + r * math.cos(math.radians(a)) - w / 2, py + r * math.sin(math.radians(a)) - h / 2
            if 0 < X and X + w < W and 46 < Y and Y + h < H and not any(X < b + bw + 1 and b < X + w + 1 and Y < c + h + 1 and c < Y + h + 1 for b, c, bw in put): break
        put.append((X, Y, w)); est = src[2] == '估計'
        x.set_source_rgb(.04, .1, .2); x.set_line_width(.7); x.move_to(px, py); x.line_to(X + w / 2, Y + h / 2); x.stroke()
        x.rectangle(X, Y, w, h); x.set_source_rgb(*((1, .62, .04) if est else (1, 1, 1))); x.fill_preserve(); x.set_source_rgb(.1, .1, .1); x.stroke()
        x.move_to(X + 3, Y + 10); x.show_text(t)
    x.set_font_size(14); x.move_to(W - 210, 30); x.set_source_rgb(.1, .1, .1); x.show_text('橘底：位置為估計')
    im.write_to_png(out); print(out, len(put), 'numbers', f'({hidden} outside)' if hidden else '')


def main():
    a = sys.argv[1:]; L = lines()
    if not a: sys.exit(__doc__)
    if a[0] == 'number': print(number(L), 'numbered'); save(L)
    elif a[0] == 'list':
        for r in table(L):
            if all(w in '|'.join(r) or r[0].split('-')[-1].startswith(w) for w in a[1:]): print('|'.join(r))
    elif a[0] == 'csv': write_csv(L)
    elif a[0] == 'check': E = check(L); print('\n'.join(E) or 'ok'); sys.exit(bool(E))
    elif a[0] in ('move', 'source', 'delete') and len(a) == 3:
        i, name, k, num, body, src = find(L, a[1])
        if a[0] != 'source' and k == 'BL': sys.exit('a BL is changed by hand: its readings and target hang on it')
        if a[0] == 'move':
            e, n = map(float, a[2].split(',')); body = LL.sub(lambda m: f'{float(m[1]) + n / KY:.7f},{float(m[2]) + e / kx(float(m[1])):.7f}', body)
        if a[0] == 'source': src = a[2].split('|')
        L[i] = f'?刪除|{num}|{a[2]}' if a[0] == 'delete' else f'{body} # {"|".join([num] + src)}'
        E = check(L)
        if E: sys.exit('\n'.join(E))
        save(L); print(L[i][:200])
    elif a[0] == 'picture' and len(a) > 3: picture(a[1], a[2], a[3], next((q[3:] for q in a if q.startswith('at=')), None))
    else: sys.exit(__doc__)


if __name__ == '__main__': main()

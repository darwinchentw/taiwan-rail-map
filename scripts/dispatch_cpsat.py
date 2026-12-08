"""派車求解器（參考軌島 scripts/optimize_physical_dispatch.py 的模型，自己重寫）。

輸入一個 JSON 檔（build-data.mjs 寫出），輸出一行 JSON 到標準輸出。
變數：每班車每一段選哪一條股道路徑（0..n-1）、每一站延後發車幾秒（待避，0..maxHold）。
約束：
  · 前後段要接在同一個停車點（allowed 列出可以接的組合；沒有任何組合時不限制）
  · 停站超過 30 秒的部分可以吸收前一站的延誤：h[i] >= h[i-1] - slack[i]
  · 每一組會撞的佔用（JS 端掃出來的）：兩班都選了那條路徑時，一班要在另一班離開後才進入；
    做不到時用違反變數 z 放寬（成本極高），模型永遠可解
目標：違反數 × 10^7 ＋ 換股道 2000 ＋ 待避秒數 × 100 ＋ 路徑偏好。
"""
import json
import os
import sys

from ortools.sat.python import cp_model


def main():
    d = json.load(open(sys.argv[1], encoding='utf-8'))
    m = cp_model.CpModel()
    P, H, obj = [], [], []
    for ti, tr in enumerate(d['trains']):
        pv, hv = [], []
        fixed = tr.get('fixed')  # 沒有牽涉衝突的車：股道和待避固定成目前的安排，模型小很多（參考軌島的 focus）
        for j, n in enumerate(tr['n']):
            v = m.new_int_var(tr['hint'][j], tr['hint'][j], f'p{ti}_{j}') if fixed else m.new_int_var(0, max(0, n - 1), f'p{ti}_{j}')
            pv.append(v)
            if fixed:
                continue
            al = tr['allow'][j]
            if j and al:
                m.add_allowed_assignments([pv[j - 1], v], al)
            pr = tr['pref'][j]
            if n > 1 and any(pr):
                c = m.new_int_var(0, max(pr), f'c{ti}_{j}')
                m.add_element(v, pr, c)
                obj.append(c)
            if True:
                m.add_hint(v, tr['hint'][j])
                if n > 1:
                    # 換掉目前的股道要付代價：每輪只動需要動的地方，不會為了偏好分數到處換線製造新的重疊（參考軌島每輪保留上一輪股道）
                    ch = m.new_bool_var(f'ch{ti}_{j}')
                    m.add(v == tr['hint'][j]).only_enforce_if(ch.Not())
                    obj.append(ch * 2000)
        for i, sl in enumerate(tr['slack']):
            h = m.new_int_var(tr['hold'][i], tr['hold'][i], f'h{ti}_{i}') if fixed else m.new_int_var(0, d['maxHold'], f'h{ti}_{i}')
            hv.append(h)
            if i and not fixed:
                m.add(h >= hv[i - 1] - sl)
            if not fixed:
                m.add_hint(h, min(tr['hold'][i], d['maxHold']))
                obj.append(h * 100)
        P.append(pv)
        H.append(hv)

    ind = {}

    def I(t, j, p):
        k = (t, j, p)
        if k not in ind:
            b = m.new_bool_var(f'i{t}_{j}_{p}')
            m.add(P[t][j] == p).only_enforce_if(b)
            m.add(P[t][j] != p).only_enforce_if(b.Not())
            ind[k] = b
        return ind[k]

    for c in d['cons']:
        a, b = c['a'], c['b']
        conds = []
        for r in (a, b):
            if d['trains'][r['t']]['n'][r['j']] > 1:
                conds.append(I(r['t'], r['j'], r['p']))
        x = m.new_bool_var('')
        y = m.new_bool_var('')
        z = m.new_bool_var('')
        m.add(a['eb'] + H[a['t']][a['es']] <= b['sb'] + H[b['t']][b['ss']]).only_enforce_if(x)
        m.add(b['eb'] + H[b['t']][b['es']] <= a['sb'] + H[a['t']][a['ss']]).only_enforce_if(y)
        m.add_bool_or([k.Not() for k in conds] + [x, y, z])
        obj.append(z * 10_000_000)

    m.minimize(cp_model.LinearExpr.sum(obj))
    s = cp_model.CpSolver()
    s.parameters.max_time_in_seconds = d.get('seconds', 60)
    # GitHub 的 runner 只有 4 核心、16 GB，而且 Node 那邊還佔著好幾 GB：
    # 執行緒數跟著核心數走，記憶體設上限（CP-SAT 預設可用到 10 GB，加上 Node 會把 runner 拖垮、失去連線）
    s.parameters.num_workers = max(1, min(8, os.cpu_count() or 4))
    s.parameters.max_memory_in_mb = int(d.get('memoryMB', 4000))
    s.parameters.repair_hint = True
    st = s.solve(m)
    name = s.status_name(st)
    if st not in (cp_model.OPTIMAL, cp_model.FEASIBLE):
        print(json.dumps({'status': name}))
        return
    print(json.dumps({'status': name, 'objective': s.objective_value,
                      'p': [[s.value(v) for v in pv] for pv in P],
                      'h': [[s.value(h) for h in hv] for hv in H]}, separators=(',', ':')))


main()

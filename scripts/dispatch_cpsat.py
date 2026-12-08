"""Dispatch solver (modelled on RailIsland's scripts/optimize_physical_dispatch.py, rewritten from scratch).

Input: a JSON file (written by build-data.mjs). Output: one line of JSON on standard output.
Variables: which track path each trip takes on each piece (0..n-1), and how many seconds departure is delayed at each stop (holding, 0..maxHold).
Constraints:
  · consecutive pieces must join at the same stop position (allowed lists the combinations that connect; unconstrained when there are none)
  · dwell beyond 30 seconds can absorb delay from the previous stop: h[i] >= h[i-1] - slack[i]
  · every conflicting occupancy pair (found on the JS side): when both trips choose that path, one must enter only after the other leaves;
    when impossible it is relaxed with a violation variable z (very high cost), so the model is always solvable
Objective: violations × 10^7 + track changes 2000 + seconds held × 100 + path preference.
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
        fixed = tr.get('fixed')  # Trips not involved in any conflict: tracks and holds are fixed to the current arrangement, making the model much smaller (following RailIsland's focus)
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
                    # Changing away from the current track has a cost: each round only moves what needs moving, instead of switching tracks everywhere for preference points and creating new overlaps (following RailIsland, which keeps the previous round's tracks)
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
    # GitHub's runner has only 4 cores and 16 GB, and Node is still holding several GB:
    # threads follow the core count and memory is capped (CP-SAT may use up to 10 GB by default, which together with Node brings the runner down and loses the connection)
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

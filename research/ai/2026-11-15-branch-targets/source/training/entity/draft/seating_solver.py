"""Exact 6x6 blind-seating Nash solver, minimax seating solver, and normal-mode seat-aware hero picker."""
import itertools
import math
import random

import numpy as np
import torch

from .hero_pools import SEAT_LAYOUTS, layout_teams
from .vdraft_model import encode_rosters


def place_team_heroes(teams, red_heroes, blue_heroes):
    out = [None] * 6
    ri = bi = 0
    for s, t in enumerate(teams):
        if t == 'red':
            out[s] = red_heroes[ri]
            ri += 1
        else:
            out[s] = blue_heroes[bi]
            bi += 1
    return out


def evaluate_seating_matrix(vdraft_model, red_heroes, blue_heroes, layout_idx=0, device='cpu'):
    """Evaluate all 6 x 6 = 36 seat permutations in a single batched V_draft forward pass.

    Returns:
        matrix: (6, 6) float64 array where M[i, j] = P(Red wins | red_perm[i], blue_perm[j])
        red_perms: list of 6 tuples (ordered Red heroes for Red's 3 seats)
        blue_perms: list of 6 tuples (ordered Blue heroes for Blue's 3 seats)
    """
    assert len(red_heroes) == 3 and len(blue_heroes) == 3
    teams = layout_teams(layout_idx)
    red_perms = list(itertools.permutations(red_heroes))
    blue_perms = list(itertools.permutations(blue_heroes))
    rosters = [
        place_team_heroes(teams, rp, bp)
        for rp in red_perms
        for bp in blue_perms
    ]
    hero_t, layout_t = encode_rosters(rosters, [layout_idx] * 36, device=device, max_hero_idx=vdraft_model.num_heroes)
    probs = vdraft_model.predict_probs(hero_t, layout_t).detach().cpu().numpy().astype(np.float64)
    return probs.reshape(6, 6), red_perms, blue_perms


def _solve_nash_regret_matching(M, max_iters=12000, tol=5e-5):
    """Fast dependency-free Regret Matching+ (CFR+ linear averaging) for small zero-sum matrix games."""
    m, n = M.shape
    # Instant O(mn) fast path for pure-strategy saddle points (common in 6x6 seating matrices!).
    row_mins = M.min(axis=1)
    col_maxs = M.max(axis=0)
    r_best = int(np.argmax(row_mins))
    c_best = int(np.argmin(col_maxs))
    if abs(float(row_mins[r_best]) - float(col_maxs[c_best])) <= 1e-12:
        p = np.zeros(m, dtype=np.float64)
        q = np.zeros(n, dtype=np.float64)
        p[r_best] = 1.0
        q[c_best] = 1.0
        return float(M[r_best, c_best]), p, q

    r_reg = np.zeros(m, dtype=np.float64)
    c_reg = np.zeros(n, dtype=np.float64)
    r_sum = np.zeros(m, dtype=np.float64)
    c_sum = np.zeros(n, dtype=np.float64)
    p = np.full(m, 1.0 / m, dtype=np.float64)
    q = np.full(n, 1.0 / n, dtype=np.float64)
    for t in range(1, max_iters + 1):
        row_u = M @ q
        val = float(p @ row_u)
        r_reg = np.maximum(0.0, r_reg + (row_u - val))
        rs = r_reg.sum()
        p = (r_reg / rs) if rs > 1e-12 else np.full(m, 1.0 / m)

        col_u = p @ M
        val2 = float(col_u @ q)
        c_reg = np.maximum(0.0, c_reg + (val2 - col_u))
        cs = c_reg.sum()
        q = (c_reg / cs) if cs > 1e-12 else np.full(n, 1.0 / n)

        r_sum += t * p
        c_sum += t * q
        if (t % 400) == 0:
            pa = r_sum / r_sum.sum()
            qa = c_sum / c_sum.sum()
            if float((M @ qa).max() - (pa @ M).min()) <= tol:
                return float(pa @ M @ qa), pa, qa
    p_avg = r_sum / r_sum.sum()
    q_avg = c_sum / c_sum.sum()
    return float(p_avg @ M @ q_avg), p_avg, q_avg


def solve_zero_sum_nash(M):
    """Solve exact zero-sum matrix game max_p min_q p^T M q.

    Uses scipy.optimize.linprog (HiGHS) when available, with RM+ fallback.
    Returns (value, red_probs, blue_probs, exploitability).
    """
    M = np.asarray(M, dtype=np.float64)
    m, n = M.shape
    # Shift M strictly positive so LP variable v > 0 is always feasible.
    shift = 2.0 - float(M.min())
    A = M + shift
    p = q = None
    try:
        from scipy.optimize import linprog
        # Row player: maximize v s.t. A^T p >= v, sum(p) = 1, p >= 0
        # Equivalent: minimize -v, variables = [p_0..p_{m-1}, v]
        c_row = np.zeros(m + 1)
        c_row[-1] = -1.0
        A_ub = np.hstack([-A.T, np.ones((n, 1))])
        b_ub = np.zeros(n)
        A_eq = np.zeros((1, m + 1))
        A_eq[0, :m] = 1.0
        b_eq = np.array([1.0])
        bounds = [(0.0, None)] * m + [(None, None)]
        res_r = linprog(c_row, A_ub=A_ub, b_ub=b_ub, A_eq=A_eq, b_eq=b_eq, bounds=bounds, method='highs')

        # Col player: minimize u s.t. A q <= u, sum(q) = 1, q >= 0
        c_col = np.zeros(n + 1)
        c_col[-1] = 1.0
        A_ub_c = np.hstack([A, -np.ones((m, 1))])
        b_ub_c = np.zeros(m)
        A_eq_c = np.zeros((1, n + 1))
        A_eq_c[0, :n] = 1.0
        b_eq_c = np.array([1.0])
        bounds_c = [(0.0, None)] * n + [(None, None)]
        res_c = linprog(c_col, A_ub=A_ub_c, b_ub=b_ub_c, A_eq=A_eq_c, b_eq=b_eq_c, bounds=bounds_c, method='highs')

        if res_r.success and res_c.success:
            p = np.clip(res_r.x[:m], 0.0, 1.0)
            p /= max(p.sum(), 1e-12)
            q = np.clip(res_c.x[:n], 0.0, 1.0)
            q /= max(q.sum(), 1e-12)
    except Exception:
        p = q = None

    if p is None or q is None:
        _, p, q = _solve_nash_regret_matching(M)

    v = float(p @ M @ q)
    # Exploitability = (best response against q) - (best response against p) >= 0; 0 at exact Nash.
    br_red = float((M @ q).max())
    br_blue = float((p @ M).min())
    exploitability = max(0.0, br_red - br_blue)
    return v, p, q, exploitability


def solve_blind_seating(vdraft_model, red_heroes, blue_heroes, layout_idx=0, device='cpu'):
    """Compute exact 6x6 blind-seating Nash equilibrium for given 3v3 hero sets."""
    M, red_perms, blue_perms = evaluate_seating_matrix(
        vdraft_model, red_heroes, blue_heroes, layout_idx=layout_idx, device=device,
    )
    v_nash, p_red, p_blue, exploitability = solve_zero_sum_nash(M)
    # Also compute mean (random seating) and best/worst deterministic guarantees.
    v_random = float(M.mean())
    red_best_idx = int(np.argmax(M.min(axis=1)))
    blue_best_idx = int(np.argmin(M.max(axis=0)))
    return {
        'layoutIdx': int(layout_idx),
        'layoutId': SEAT_LAYOUTS[int(layout_idx)][0],
        'nashValue': v_nash,
        'randomSeatingValue': v_random,
        'exploitability': exploitability,
        'matrix': M,
        'redPerms': red_perms,
        'bluePerms': blue_perms,
        'redProbs': p_red,
        'blueProbs': p_blue,
        'redBestPerm': red_perms[int(np.argmax(p_red))],
        'blueBestPerm': blue_perms[int(np.argmax(p_blue))],
        'redMaximinPerm': red_perms[red_best_idx],
        'blueMinimaxPerm': blue_perms[blue_best_idx],
    }


def sample_seating_from_solution(solution, team, rng=None, *, deterministic=False):
    """Sample a concrete 3-hero seat ordering for `team` from its Nash mixed strategy."""
    perms = solution['redPerms'] if team == 'red' else solution['bluePerms']
    probs = solution['redProbs'] if team == 'red' else solution['blueProbs']
    if deterministic:
        return list(perms[int(np.argmax(probs))])
    r = rng if rng is not None else random.Random()
    x = r.random()
    acc = 0.0
    for perm, pr in zip(perms, probs):
        acc += float(pr)
        if x <= acc:
            return list(perm)
    return list(perms[-1])


def choose_normal_seat_hero(
    vdraft_model,
    layout_idx,
    seat,
    candidates,
    known_seats=None,
    *,
    temperature=0.018,
    max_drop=0.030,
    deterministic=False,
    rng=None,
    device='cpu',
):
    """Normal-mode AI hero selection for a single seat with X (3..10) candidates.

    Evaluates each candidate at `seat` (accounting for layout, seat role, and any already-known seats),
    strictly filters out seat-trap picks more than `max_drop` winrate below the best option, and samples
    smoothly among viable top picks so AI has natural variety without forcing bad-seat heroes.
    """
    candidates = list(candidates)
    assert len(candidates) >= 1
    teams = layout_teams(layout_idx)
    own_team = teams[int(seat)]
    base = [None] * 6
    if known_seats:
        for s, h in known_seats.items():
            base[int(s)] = h

    rosters = []
    for h in candidates:
        row = list(base)
        row[int(seat)] = h
        rosters.append(row)

    hero_t, layout_t = encode_rosters(rosters, [int(layout_idx)] * len(rosters), device=device, max_hero_idx=vdraft_model.num_heroes)
    red_probs = vdraft_model.predict_probs(hero_t, layout_t).detach().cpu().tolist()
    own_scores = [p if own_team == 'red' else (1.0 - p) for p in red_probs]

    best_score = max(own_scores)
    # Strictly prune heroes that are poor fits for this specific seat.
    viable = [i for i, sc in enumerate(own_scores) if sc >= best_score - max_drop]
    if deterministic or temperature <= 1e-6 or len(viable) == 1:
        chosen_idx = max(viable, key=lambda i: own_scores[i])
        probs = [1.0 if i == chosen_idx else 0.0 for i in range(len(candidates))]
    else:
        logits = [(own_scores[i] - best_score) / temperature for i in viable]
        exps = [math.exp(x) for x in logits]
        z = sum(exps)
        probs = [0.0] * len(candidates)
        for idx, e in zip(viable, exps):
            probs[idx] = e / z
        r = rng if rng is not None else random.Random()
        u = r.random()
        acc = 0.0
        chosen_idx = viable[-1]
        for idx in viable:
            acc += probs[idx]
            if u <= acc:
                chosen_idx = idx
                break

    return {
        'chosen': candidates[chosen_idx],
        'seat': int(seat),
        'team': own_team,
        'layoutIdx': int(layout_idx),
        'candidates': [
            {
                'heroId': h,
                'winProb': round(sc, 4),
                'selectProb': round(pr, 4),
                'viable': (i in viable),
            }
            for i, (h, sc, pr) in enumerate(zip(candidates, own_scores, probs))
        ],
    }

"""Real-G07 Co-Evolution & Ground-Truth BP Evaluation.

Plays CM02 (full 9+9+9 pile select + Insert Ban + direct seating) and SimpleBP (10-step + blind Nash seating)
drafts in parallel across CPU workers (`torch.set_num_threads(1)`), then executes the resulting 3v3 matchups
with real G07 games on GPU to:
  1. Measure TRUE in-game winrate gain of BP AI (zero self-evaluation circularity)
  2. Detect any V_draft overestimation on AI-drafted comps
  3. Save real battle outcomes as JSONL for V_draft Co-Evolution fine-tuning!
"""
import argparse
import concurrent.futures
import json
import multiprocessing as mp
from pathlib import Path
import random
import sys
import time

import numpy as np
import torch

HERE = Path(__file__).resolve().parent
ENTITY_DIR = HERE.parent
if str(ENTITY_DIR) not in sys.path:
    sys.path.insert(0, str(ENTITY_DIR))

from draft.bp_env import CM_LAYOUT_IDX, CM_TEAMS, new_cm02_bp, new_simple_bp
from draft.bp_policy import BPPolicyValueNet
from draft.bp_search import (
    DraftEvaluator,
    choose_bp_action,
    choose_greedy_baseline,
    choose_random_baseline,
)
from draft.seating_solver import place_team_heroes, sample_seating_from_solution, solve_blind_seating
from draft.vdraft_model import DraftValueNet
from model import EntityPolicy
from pool import GameRuntime


def draft_to_final_roster(mode, state, evaluator, *, ai_team, opp_kind, rng):
    if mode == 'cm02':
        return list(state.seats), evaluator.evaluate_terminal(state)

    sol = solve_blind_seating(
        evaluator.vdraft, list(state.red_picks), list(state.blue_picks),
        layout_idx=CM_LAYOUT_IDX, device=evaluator.device,
    )
    red_order = (
        sample_seating_from_solution(sol, 'red', rng=rng)
        if (ai_team in ('red', 'both') or opp_kind == 'greedy')
        else rng.sample(list(state.red_picks), 3)
    )
    blue_order = (
        sample_seating_from_solution(sol, 'blue', rng=rng)
        if (ai_team in ('blue', 'both') or opp_kind == 'greedy')
        else rng.sample(list(state.blue_picks), 3)
    )
    roster = place_team_heroes(CM_TEAMS, red_order, blue_order)
    return roster, float(sol['nashValue'])


_COEV_WORKER = {}


def _init_coev_worker(vdraft_path, bp_path):
    torch.set_num_threads(1)
    vd = DraftValueNet.from_checkpoint(torch.load(vdraft_path, map_location='cpu', weights_only=False), device='cpu')
    bp = BPPolicyValueNet.from_checkpoint(torch.load(bp_path, map_location='cpu', weights_only=False), device='cpu') if bp_path else None
    _COEV_WORKER['eval'] = DraftEvaluator(vd, bp_model=bp, device='cpu')


def _draft_batch_task(items):
    ev = _COEV_WORKER['eval']
    specs = []
    for item in items:
        mode = item['mode']
        opp_kind = item['opp']
        sims = item['sims']
        gpd = item['games_per_draft']
        seed = item['seed']
        inc_sp = item['include_special']
        rng = random.Random(seed)
        base = new_cm02_bp(rng=rng) if mode == 'cm02' else new_simple_bp(pool_size=18, include_special=inc_sp, rng=rng)
        sides = ('both',) if opp_kind == 'self' else ('red', 'blue')
        for s_idx, ai_team in enumerate(sides):
            st = base
            while not st.is_terminal:
                if ai_team == 'both' or st.current_team == ai_team:
                    temp = 0.25 if opp_kind == 'self' else 0.0
                    act = choose_bp_action(st, ev, simulations=sims, temperature=temp, rng=rng)['action']
                elif opp_kind == 'greedy':
                    act = choose_greedy_baseline(st, ev)
                else:
                    act = choose_random_baseline(st, rng)
                st = st.step_action(act)
            roster, pred_red = draft_to_final_roster(
                mode, st, ev, ai_team=ai_team, opp_kind=opp_kind, rng=rng,
            )
            did = seed * 10 + s_idx
            for g in range(gpd):
                specs.append({
                    'draftId': did,
                    'mode': mode,
                    'opp': opp_kind,
                    'aiTeam': ai_team,
                    'predRedWR': pred_red,
                    'heroIds': roster,
                    'teams': list(CM_TEAMS),
                    'layoutIdx': CM_LAYOUT_IDX,
                    'layoutId': 'rbbrrb',
                    'start': 0,
                    'seed': (seed * 1000 + s_idx * 100 + g) % (2 ** 31),
                })
    return specs


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--g07-checkpoint', required=True)
    ap.add_argument('--vdraft', required=True)
    ap.add_argument('--bp-model', default=None)
    ap.add_argument('--out-dir', required=True)
    ap.add_argument('--eval-pools', type=int, default=25)
    ap.add_argument('--self-pools', type=int, default=150)
    ap.add_argument('--games-per-draft', type=int, default=8)
    ap.add_argument('--sims', type=int, default=100)
    ap.add_argument('--draft-workers', type=int, default=32)
    ap.add_argument('--workers', type=int, default=64)
    ap.add_argument('--device', default='cuda' if torch.cuda.is_available() else 'cpu')
    ap.add_argument('--seed', type=int, default=9001)
    args = ap.parse_args()

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    tasks = []
    seq = 0
    for mode in ('cm02', 'simple_bp'):
        for opp in ('random', 'greedy'):
            for p_idx in range(args.eval_pools):
                seq += 1
                tasks.append({
                    'mode': mode,
                    'opp': opp,
                    'sims': args.sims,
                    'games_per_draft': args.games_per_draft,
                    'seed': args.seed * 1000 + seq,
                    'include_special': (mode == 'simple_bp' and (p_idx % 2 == 1)),
                })
        for p_idx in range(args.self_pools):
            seq += 1
            tasks.append({
                'mode': mode,
                'opp': 'self',
                'sims': args.sims,
                'games_per_draft': max(4, args.games_per_draft // 2),
                'seed': args.seed * 1000 + 50000 + seq,
                'include_special': (mode == 'simple_bp' and (p_idx % 2 == 1)),
            })

    t0 = time.perf_counter()
    all_specs = []
    if args.draft_workers <= 1:
        _init_coev_worker(args.vdraft, args.bp_model)
        all_specs = _draft_batch_task(tasks)
    else:
        n_w = min(args.draft_workers, len(tasks))
        chunks = [tasks[i::n_w] for i in range(n_w)]
        ctx = mp.get_context('spawn')
        with concurrent.futures.ProcessPoolExecutor(
            max_workers=len(chunks), mp_context=ctx, initializer=_init_coev_worker, initargs=(args.vdraft, args.bp_model),
        ) as ex:
            for res in ex.map(_draft_batch_task, chunks):
                all_specs.extend(res)

    draft_sec = time.perf_counter() - t0
    print(f'[coev_eval_bp] drafted {len(all_specs)} real G07 games across {args.draft_workers} CPU workers in {draft_sec:.1f}s', flush=True)

    g07_ckpt = torch.load(args.g07_checkpoint, map_location='cpu', weights_only=False)
    g07_model, g07_vocab = EntityPolicy.restore(g07_ckpt)
    g07_model.eval().to(args.device)
    revision = g07_ckpt.get('revision', 'g07')

    jobs = [
        {
            'seed': sp['seed'],
            'heroIds': sp['heroIds'],
            'teams': sp['teams'],
            'start': sp['start'],
            'revision': revision,
            'ruleVariant': 'standard',
            'decisionMode': 'hierarchical-v3',
            'mixedSeatsV3': True,
            'menuVersion': 'hero-menus-v3.3',
            'seatPolicies': ['model'] * 6,
            'profile': False,
            'capture': False,
            'tolerateFailures': True,
        }
        for sp in all_specs
    ]

    t1 = time.perf_counter()
    with GameRuntime() as rt:
        out = rt.run(
            g07_model, g07_vocab, jobs,
            workers=min(args.workers, len(jobs)),
            device=args.device, models={}, binary=True, batch_wait_ms=2.0,
        )
    play_sec = time.perf_counter() - t1

    by_bucket = {}
    jsonl_path = out_dir / 'coev-games.jsonl'
    written = 0
    with jsonl_path.open('w', encoding='utf-8') as f:
        for sp, res in zip(all_specs, out['results']):
            if res is None or res.get('failed') or not res.get('terminated') or res.get('winner') not in ('red', 'blue'):
                continue
            red_win = 1 if res['winner'] == 'red' else 0
            pb_teams = (res.get('publicBehavior') or {}).get('teams') or {}
            red_end = (pb_teams.get('red') or {}).get('end') or {}
            blue_end = (pb_teams.get('blue') or {}).get('end') or {}
            red_c = int(red_end.get('cups', 0))
            blue_c = int(blue_end.get('cups', 0))
            finish = ('cups' if red_c >= 5 else 'morale') if red_win else ('cups' if blue_c >= 5 else 'morale')
            rec = {
                'split': 'coev',
                'kind': f"bp_{sp['mode']}_{sp['opp']}",
                'groupId': sp['draftId'],
                'permIdx': 0,
                'layoutIdx': sp['layoutIdx'],
                'layoutId': sp['layoutId'],
                'teams': sp['teams'],
                'start': sp['start'],
                'seed': sp['seed'],
                'heroIds': sp['heroIds'],
                'winner': res['winner'],
                'redWin': red_win,
                'turns': int(res.get('turns', 0)),
                'redMorale': int(red_end.get('morale', 0)),
                'blueMorale': int(blue_end.get('morale', 0)),
                'redCups': red_c,
                'blueCups': blue_c,
                'finish': finish,
            }
            f.write(json.dumps(rec, separators=(',', ':')) + '\n')
            written += 1

            key = f"{sp['mode']}_vs_{sp['opp']}"
            b = by_bucket.setdefault(key, {'games': 0, 'aiWins': 0, 'predAiSum': 0.0, 'redWins': 0, 'predRedSum': 0.0})
            b['games'] += 1
            b['redWins'] += red_win
            b['predRedSum'] += sp['predRedWR']
            if sp['aiTeam'] == 'red':
                b['aiWins'] += red_win
                b['predAiSum'] += sp['predRedWR']
            elif sp['aiTeam'] == 'blue':
                b['aiWins'] += (1 - red_win)
                b['predAiSum'] += (1.0 - sp['predRedWR'])
            else:
                b['aiWins'] += red_win
                b['predAiSum'] += sp['predRedWR']

    summary = {
        'draftSec': round(draft_sec, 1),
        'playSec': round(play_sec, 1),
        'gamesWritten': written,
        'buckets': {},
    }
    for k, b in sorted(by_bucket.items()):
        n = max(b['games'], 1)
        real_wr = b['aiWins'] / n
        pred_wr = b['predAiSum'] / n
        summary['buckets'][k] = {
            'games': b['games'],
            'realWinRate': round(real_wr, 4),
            'vdraftPredWinRate': round(pred_wr, 4),
            'calibrationGap': round(pred_wr - real_wr, 4),
        }
        print(
            f"[coev {k}] n={b['games']} REAL_G07_WR={real_wr*100:.2f}% "
            f"V_draft_pred={pred_wr*100:.2f}% gap={(pred_wr-real_wr)*100:+.2f}pp",
            flush=True,
        )

    (out_dir / 'coev-summary.json').write_text(json.dumps(summary, indent=2))
    print(f'[coev_eval_bp] DONE -> {jsonl_path} ({written} real games)', flush=True)


if __name__ == '__main__':
    main()

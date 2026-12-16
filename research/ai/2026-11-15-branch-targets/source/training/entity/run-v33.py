"""Unified V3.3 Balanced RL + PFSP 4-Way League trainer.

Trains a single unfrozen entity-v3.3 multi-hero policy across all 70+ heroes using:
- GAE with same_request continuation=1.0 (handles autoregressive V3.3 sub-decisions)
- Annealed potential-based morale shaping (morale_weight -> 0.0 for pure win-rate optimality)
- 4-way PFSP opponent pool: self/history + morale-pressure + frozen V3.1 champions + handwritten-v3
- Disjoint seed spaces: BC(1.66e9) / Train(1.70e9) / Dev(1.80e9) / Holdout(1.98e9)
"""
import argparse
import collections
import fcntl
import json
import math
import os
from pathlib import Path
import random
import shutil
import time
import traceback

import torch

from archetypes import synergy_roster, synergy_roster_for_hero
from champions import MENU_VERSION
from checkpoint_io import recover_checkpoint, save_checkpoint
from eval_health import summarize_match
from league import history_pool, opponent_weights, roster
from learning import (
    STYLES,
    learner_sample_counts,
    make_optimizers,
    restore_optimizers,
    training_samples,
    value_diagnostics,
)
from model import EntityPolicy
from pool import GameRuntime
from prepared import PreparedObservations
from reinforce import update
from telemetry import Telemetry
from v33_opponents import ChampionTeamRouter, TEAMS, build_mirrored_team_configs, load_unified_checkpoint

BC_SEED_BASE = 1660000000
TRAIN_SEED_BASE = 1700000000
DEV_SEED_BASE = 1800000000
HOLDOUT_SEED_BASE = 1980000000
MIN_SEED_SEPARATION = 10_000_000


def write_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + '.tmp')
    tmp.write_text(json.dumps(value, ensure_ascii=False, indent=2, default=str) + '\n')
    tmp.replace(path)


def parse_schedule(spec):
    """Parse piecewise-constant schedule like '1:0.25,41:0.12,81:0.05,121:0.0' or a single float."""
    spec = str(spec).strip()
    if ':' not in spec:
        val = float(spec)
        if not math.isfinite(val) or val < 0:
            raise ValueError(f'Invalid schedule value: {spec!r}')
        return [(1, val)]
    entries = []
    for part in spec.split(','):
        part = part.strip()
        if not part:
            continue
        k_str, v_str = part.split(':', 1)
        r = int(k_str.strip())
        v = float(v_str.strip())
        if r < 1 or not math.isfinite(v) or v < 0:
            raise ValueError(f'Invalid schedule entry: {part!r}')
        entries.append((r, v))
    if not entries:
        raise ValueError(f'Empty schedule: {spec!r}')
    entries.sort(key=lambda x: x[0])
    if len({r for r, _ in entries}) != len(entries):
        raise ValueError(f'Duplicate round keys in schedule: {spec!r}')
    return entries


def schedule_value(schedule, round_number):
    current = 0.0 if schedule[0][0] > 1 else schedule[0][1]
    for r, val in schedule:
        if round_number >= r:
            current = val
        else:
            break
    return current


def schedule_max(schedule):
    return max(val for _, val in schedule)


def validate_seed_domains(train_seed_base, dev_seed_base, holdout_seed_base=HOLDOUT_SEED_BASE, bc_seed_base=BC_SEED_BASE):
    pairs = [
        ('train', train_seed_base, 'bc', bc_seed_base),
        ('dev', dev_seed_base, 'bc', bc_seed_base),
        ('train', train_seed_base, 'dev', dev_seed_base),
        ('train', train_seed_base, 'holdout', holdout_seed_base),
        ('dev', dev_seed_base, 'holdout', holdout_seed_base),
    ]
    for n1, s1, n2, s2 in pairs:
        if abs(s1 - s2) < MIN_SEED_SEPARATION:
            raise ValueError(f'{n1} seed_base ({s1}) and {n2} seed_base ({s2}) must differ by at least {MIN_SEED_SEPARATION}')


def build_round_configs(
    *,
    round_number,
    games,
    revision,
    rule_variant,
    has_history,
    has_morale,
    has_v31,
    v31_router,
    mode,
    start_seed,
    roster_offset=0,
    weak_heroes=None,
    weak_boost=0.0,
    focus_heroes=None,
    focus_boost=0.0,
    has_cup=False,
    extra_opponent_keys=(),
    synergy_mix=0.0,
    legacy_guard=False,
    privileged_critic=False,
    models_out=None,
):
    """Build balanced training configs for one round under mixedSeatsV3."""
    rng = random.Random(start_seed + round_number * 10007)
    modern_keys = (['cup'] if has_cup else []) + list(extra_opponent_keys or ())
    has_modern = bool(modern_keys)
    if mode == 'exploiter':
        if not has_cup or not extra_opponent_keys:
            raise ValueError('exploiter requires cup and extra target opponents')
        mix = [('cup', 0.8), ('self', 0.2)]
    elif mode == 'morale-pressure':
        if legacy_guard:
            mix = [('self', 0.35 if has_modern else 0.55)]
            if has_history:
                mix.append(('history', 0.15 if has_modern else 0.35))
            if has_modern:
                mix.append(('cup', 0.40))
            if has_v31:
                mix.append(('v31', 0.05))
            mix.append(('handwritten-v3', 0.05))
        elif has_modern:
            mix = [('self', 0.40)]
            if has_history:
                mix.append(('history', 0.15))
            mix.append(('cup', 0.20))
            if has_v31:
                mix.append(('v31', 0.15))
            mix.append(('handwritten-v3', 0.10))
        else:
            mix = [('self', 0.50)]
            if has_history:
                mix.append(('history', 0.15))
            if has_v31:
                mix.append(('v31', 0.20))
            mix.append(('handwritten-v3', 0.15))
    elif mode == 'cup-pressure':
        mix = [('self', 0.35 if has_history else 0.50)]
        if has_history:
            mix.append(('history', 0.15))
        if has_morale:
            mix.append(('morale', 0.25))
        if has_modern:
            mix.append(('cup', 0.15))
        if has_v31:
            mix.append(('v31', 0.05))
        mix.append(('handwritten-v3', 0.05))
    else:
        if legacy_guard:
            mix = [('self', 0.25 if has_history else 0.40)]
            if has_history:
                mix.append(('history', 0.15))
            if has_morale:
                mix.append(('morale', 0.15 if (has_modern and extra_opponent_keys) else (0.25 if has_modern else 0.50)))
            if has_modern:
                mix.append(('cup', 0.35 if extra_opponent_keys else 0.25))
            if has_v31:
                mix.append(('v31', 0.05))
            mix.append(('handwritten-v3', 0.10 if (extra_opponent_keys and not has_v31) else 0.05))
        elif has_modern:
            mix = [('self', 0.25 if has_history else 0.40)]
            if has_history:
                mix.append(('history', 0.15))
            if has_morale:
                mix.append(('morale', 0.20))
            mix.append(('cup', 0.15))
            if has_v31:
                mix.append(('v31', 0.10))
            mix.append(('handwritten-v3', 0.15))
        else:
            mix = [('self', 0.30)]
            if has_history:
                mix.append(('history', 0.15))
            else:
                mix[0] = ('self', 0.45)
            if has_morale:
                mix.append(('morale', 0.25))
            if has_v31:
                mix.append(('v31', 0.15))
            mix.append(('handwritten-v3', 0.15))

    # Always normalize mixture weights so exact `games` count is produced in every mode.
    total_w = sum(w for _, w in mix)
    mix = [(k, w / total_w) for k, w in mix]

    counts = [int(games * w) for _, w in mix]
    rem = games - sum(counts)
    order = sorted(range(len(mix)), key=lambda i: -(games * mix[i][1] - counts[i]))
    for i in order[:rem]:
        counts[i] += 1
    opp_slots = [key for (key, _), n in zip(mix, counts) for _ in range(n)]
    rng.shuffle(opp_slots)

    models_out = models_out if models_out is not None else {}
    configs = []
    weak_list = list(weak_heroes or ())
    focus_list = list(focus_heroes or ())
    syn_count = 0
    for i, opp_key in enumerate(opp_slots):
        idx = roster_offset + i
        learner_team = 'red' if (i % 2 == 0) else 'blue'
        learner_seats = list(range(6)) if opp_key == 'self' else [s for s in range(6) if TEAMS[s] == learner_team]
        use_synergy = bool(synergy_mix > 0 and rng.random() < synergy_mix)
        forced_hero = None
        if focus_list and focus_boost > 0 and rng.random() < focus_boost:
            forced_hero = rng.choice(focus_list)
        elif weak_list and weak_boost > 0 and rng.random() < weak_boost:
            forced_hero = rng.choice(weak_list)
        if use_synergy:
            if forced_hero is not None:
                heroes = list(synergy_roster_for_hero(roster_offset + syn_count, forced_hero, learner_team))
            else:
                heroes = list(synergy_roster(roster_offset + syn_count))
            syn_count += 1
        else:
            heroes = list(roster(idx))
            if forced_hero is not None:
                # Always place focused/weak hero onto a learner seat (decoupled from start seat).
                seat = rng.choice(learner_seats)
                if forced_hero in heroes:
                    pos = heroes.index(forced_hero)
                    heroes[seat], heroes[pos] = heroes[pos], heroes[seat]
                else:
                    heroes[seat] = forced_hero
        seat_policies = [None] * 6
        seat_transforms = {}
        if opp_key == 'self':
            seat_policies = ['model'] * 6
            opp_label = 'self'
        else:
            opp_seats = [s for s in range(6) if TEAMS[s] != learner_team]
            for s in learner_seats:
                seat_policies[s] = 'model'
            if opp_key == 'handwritten-v3':
                for s in opp_seats:
                    seat_policies[s] = 'handwritten-v3'
                opp_label = 'handwritten-v3'
            elif opp_key == 'history':
                for s in opp_seats:
                    seat_policies[s] = 'model:history'
                opp_label = 'model:history'
            elif opp_key == 'morale':
                for s in opp_seats:
                    seat_policies[s] = 'model:morale'
                opp_label = 'model:morale'
            elif opp_key == 'cup':
                chosen_key = rng.choice(modern_keys)
                for s in opp_seats:
                    seat_policies[s] = f'model:{chosen_key}'
                opp_label = f'model:{chosen_key}'
            elif opp_key == 'v31':
                v31_router.assign_seats(heroes, opp_seats, seat_policies, seat_transforms, models_out)
                opp_label = 'champions:v31'
            else:
                raise ValueError(f'Unknown opponent slot: {opp_key}')
        cfg = dict(
            seed=start_seed + i,
            heroIds=heroes,
            start=idx % 6,
            revision=revision,
            ruleVariant=rule_variant,
            decisionMode='hierarchical-v3',
            mixedSeatsV3=True,
            menuVersion=MENU_VERSION,
            profile=True,
            capture=False,
            seatPolicies=seat_policies,
            opponent=opp_label,
            curriculumKind='full',
            **({'privilegedCritic': True} if privileged_critic else {}),
        )
        if seat_transforms:
            cfg['seatTransformPolicies'] = seat_transforms
        configs.append(cfg)
    return configs


def summarize_rollout(results, configs):
    completed = truncated = forfeits = 0
    routes = collections.Counter()
    by_opp = {}
    total_refine_stones = total_refine_actions = total_turns = 0
    active_heroes = set()
    for res, cfg in zip(results, configs):
        if res.get('truncated') or not res.get('terminated'):
            truncated += 1
            continue
        completed += 1
        is_forfeit = bool(res.get('inabilityForfeits'))
        forfeits += int(is_forfeit)
        ending = res['publicBehavior']['teams'][res['winner']]['end']
        route = 'forfeit' if is_forfeit else ('cups' if ending['cups'] >= 5 else 'morale')
        routes[route] += 1

        opp = cfg['opponent']
        rec = by_opp.setdefault(opp, dict(games=0, wins=0))
        rec['games'] += 1
        learners = res.get('learnerSeats', [])
        if opp != 'self' and learners:
            side = TEAMS[learners[0]]
            rec['wins'] += int(res['winner'] == side)

        beh = res.get('heroBehavior') or {}
        for seat in learners:
            b = beh.get(str(seat), {})
            total_turns += int(b.get('turns', 0))
            rs = int(b.get('refineGem', 0)) + int(b.get('refineCrystal', 0))
            ra = int((b.get('rootActions') or {}).get('refine', 0))
            total_refine_stones += rs
            total_refine_actions += ra
            if rs > 0 or ra > 0:
                active_heroes.add(cfg['heroIds'][seat])

    for opp, rec in by_opp.items():
        if opp != 'self' and rec['games']:
            rec['win_rate'] = round(rec['wins'] / rec['games'], 4)
    return dict(
        games=len(results),
        completed=completed,
        truncated=truncated,
        inability_forfeits=forfeits,
        victory_routes={k: dict(count=routes[k], rate=round(routes[k] / max(1, completed), 4)) for k in ('cups', 'morale', 'forfeit')},
        refine=dict(
            stones=total_refine_stones,
            actions=total_refine_actions,
            turns=total_turns,
            actions_per_turn=round(total_refine_actions / max(1, total_turns), 4),
            stones_per_turn=round(total_refine_stones / max(1, total_turns), 4),
            active_heroes_in_round=len(active_heroes),
        ),
        by_opponent=by_opp,
    )


def rebuild_league_results(directory):
    """Reconstruct PFSP league stats solely from committed round reports (idempotent across interrupts)."""
    totals = {}
    seen_rounds = set()
    report_files = sorted(directory.glob('round-*.pt.json')) + sorted((directory / 'reports').glob('round-*.json'))
    for path in report_files:
        try:
            data = json.loads(path.read_text())
        except (OSError, ValueError):
            continue
        r = data.get('round')
        if r in seen_rounds:
            continue
        seen_rounds.add(r)
        delta = data.get('history_delta')
        if not delta or not delta.get('opponent'):
            continue
        rec = totals.setdefault(delta['opponent'], dict(games=0, wins=0))
        rec['games'] += int(delta.get('games', 0))
        rec['wins'] += int(delta.get('wins', 0))
    return totals


def evaluate_dev(runtime, model, vocab, *, pairs, workers, device, revision, v31_router, morale_model_pair, cup_model_pair=None, seed_base=DEV_SEED_BASE):
    """Fast mirrored Dev evaluation against fixed anchors (disjoint from training and Holdout)."""
    def assign_cand(_heroes, seats, seat_policies, _seat_transforms, _models):
        for s in seats:
            seat_policies[s] = 'model'

    anchors = [('handwritten-v3', lambda _h, seats, sp, _st, _m: [sp.__setitem__(s, 'handwritten-v3') for s in seats])]
    if v31_router is not None:
        anchors.append(('champions:v31', lambda h, seats, sp, st, m: v31_router.assign_seats(h, seats, sp, st, m)))
    if morale_model_pair is not None:
        def assign_morale(_h, seats, sp, _st, m):
            m['dev_morale'] = morale_model_pair
            for s in seats:
                sp[s] = 'model:dev_morale'
        anchors.append(('morale-pressure', assign_morale))
    if cup_model_pair is not None:
        def assign_cup(_h, seats, sp, _st, m):
            m['dev_cup'] = cup_model_pair
            for s in seats:
                sp[s] = 'model:dev_cup'
        anchors.append(('cup-anchor', assign_cup))

    report = {}
    for label, opp_fn in anchors:
        configs, opp_models = build_mirrored_team_configs(
            pairs=pairs,
            seed_base=seed_base,
            revision=revision,
            roster_fn=roster,
            candidate_side_fn=assign_cand,
            opponent_side_fn=opp_fn,
            opponent_label=label,
            menu_version=MENU_VERSION,
        )
        rollout = runtime.run(model, vocab, configs, workers=workers, device=device, models=opp_models, binary=True)
        summary = summarize_match(rollout['results'], configs)
        summary['games_per_second'] = round(rollout['stats']['games_per_second'], 2)
        report[label] = summary
    return report


def prune_old_checkpoints(directory, *, current_round, best_round, keep_recent=5, keep_every=10):
    """Archive report JSON to reports/ before deleting pruned .pt so no orphan .pt.json remains."""
    reports_dir = directory / 'reports'
    reports_dir.mkdir(exist_ok=True)
    protected = {best_round} if best_round else set()
    for p in sorted(directory.glob('round-*.pt')):
        stem = p.stem
        try:
            r = int(stem.split('-')[1])
        except (IndexError, ValueError):
            continue
        if r in protected or r > current_round - keep_recent or r % keep_every == 0:
            continue
        marker = Path(str(p) + '.json')
        if marker.exists():
            archived = reports_dir / f'{stem}.json'
            if not archived.exists():
                shutil.copyfile(marker, archived.with_suffix('.json.tmp'))
                archived.with_suffix('.json.tmp').replace(archived)
            marker.unlink(missing_ok=True)
        p.unlink(missing_ok=True)


def run_and_record_dev_eval(
    runtime, model, vocab, *, directory, round_number, checkpoint_path, state,
    args, v31_router, morale_pair, cup_pair=None, publish,
):
    publish('evaluating', round=round_number)
    dev_report = evaluate_dev(
        runtime, model, vocab,
        pairs=args.eval_pairs, workers=args.workers, device=args.device,
        revision=args.revision, v31_router=v31_router,
        morale_model_pair=morale_pair, cup_model_pair=cup_pair, seed_base=args.dev_seed_base,
    )

    # Only eligible for promotion when EVERY expected anchor finishes with 0 truncated games.
    all_complete = bool(dev_report) and all(
        v.get('truncated', 0) == 0 and v.get('win_rate') is not None for v in dev_report.values()
    )
    dev_score = round(sum(v['win_rate'] for v in dev_report.values()) / len(dev_report), 4) if all_complete else None

    hero_acc = collections.defaultdict(lambda: [0, 0])
    for anchor_data in dev_report.values():
        for h, rec in (anchor_data.get('by_hero') or {}).items():
            hero_acc[h][0] += rec['wins']
            hero_acc[h][1] += rec['games']
    ranked_heroes = sorted(
        ((w / g, h) for h, (w, g) in hero_acc.items() if g > 0),
        key=lambda x: (x[0], x[1]),
    )
    weak_heroes = [h for _, h in ranked_heroes[:15]]

    # Commit best.pt and status.json BEFORE writing dev-{round}.json as final completion marker,
    # so an interruption before dev-{round}.json replays promotion cleanly instead of skipping it.
    improved = all_complete and dev_score > state.get('best_score', -1.0)
    avg_refine_heroes = (
        sum(v['refine']['active_heroes'] for v in dev_report.values()) / len(dev_report)
        if dev_report else 0.0
    )
    if improved:
        best_copy = directory / 'best.pt'
        tmp_best = directory / 'best.pt.tmp'
        shutil.copyfile(checkpoint_path, tmp_best)
        tmp_best.replace(best_copy)
        state['best_score'] = dev_score
        state['best_round'] = round_number
        state['best_checkpoint'] = str(checkpoint_path)
        state['best_refine_avg'] = round(avg_refine_heroes, 2)

    compact_dev = {
        k: dict(
            win_rate=v['win_rate'],
            ci95=v['paired_seed_interval95'],
            truncated=v['truncated'],
            cups=v['victory_routes']['overall']['cups']['rate'],
            morale=v['victory_routes']['overall']['morale']['rate'],
            cand_win_morale=v['victory_routes']['candidate_wins']['morale']['rate'],
            active_refine_heroes=v['refine']['active_heroes'],
            refine_actions_per_turn=v['refine']['refine_actions_per_turn'],
            adventurer_wr=(v['hero_balance'] or {}).get('adventurer', {}).get('win_rate') if (v['hero_balance'] or {}).get('adventurer') else None,
            spread=(v['hero_balance'] or {}).get('spread'),
        )
        for k, v in dev_report.items()
    }
    publish('evaluated', round=round_number, last_evaluated_round=round_number,
            dev_score=dev_score, improved=improved, weak_heroes=weak_heroes, last_dev=compact_dev)
    eval_file = directory / 'evaluations' / f'dev-{round_number:06d}.json'
    write_json(eval_file, dict(round=round_number, checkpoint=str(checkpoint_path),
                               dev_seed_base=args.dev_seed_base, dev_score=dev_score,
                               improved=improved, anchors=dev_report))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    parser.add_argument('--initial', type=Path, required=True, help='Initial unified entity-v3.3/v3.4 checkpoint')
    parser.add_argument('--mode', choices=['main', 'morale-pressure', 'cup-pressure', 'exploiter'], default='main')
    parser.add_argument('--revision', default='v3.3-balanced-rl')
    parser.add_argument('--games', type=int, default=192)
    parser.add_argument('--workers', type=int, default=32)
    parser.add_argument('--batch', type=int, default=256)
    parser.add_argument('--epochs', type=int, default=2)
    parser.add_argument('--rounds', type=int, default=0, help='Additional rounds to run (0 runs until PAUSE or --total-rounds)')
    parser.add_argument('--total-rounds', type=int, default=0,
                        help='Absolute target round ceiling (required for --lr-schedule cosine; restart-safe)')
    parser.add_argument('--eval-every', type=int, default=10)
    parser.add_argument('--eval-pairs', type=int, default=70, help='Mirrored pairs per dev anchor (70 = 140 games)')
    parser.add_argument('--device', default='cuda')
    parser.add_argument('--actor-lr', type=float, default=5e-5)
    parser.add_argument('--critic-lr', type=float, default=8e-5)
    parser.add_argument('--target-kl', type=float, default=0.025)
    parser.add_argument('--trace-lambda', type=float, default=0.95)
    parser.add_argument('--morale-schedule', default='1:0.25,51:0.15,101:0.06,151:0.0',
                        help='Piecewise-constant round:weight schedule for potential morale shaping')
    parser.add_argument('--entropy-schedule', default='1:0.003,61:0.0015,121:0.0005',
                        help='Piecewise-constant round:weight schedule for entropy bonus')
    parser.add_argument('--style', choices=STYLES, default='win')
    parser.add_argument('--style-weight', type=float, default=0.0)
    parser.add_argument('--rule-variant', choices=['standard', 'morale-only-v1'], default='standard')
    parser.add_argument('--opponent-temperature', type=float, default=0.0)
    parser.add_argument('--v31-champions', type=Path, help='Read-only frozen V3.1 best-policies directory')
    parser.add_argument('--morale-opponent', type=Path, help='Frozen morale-pressure entity-v3.3/v3.4 checkpoint')
    parser.add_argument('--cup-opponent', type=Path, help='Frozen cup-economy anchor checkpoint (e.g., mainline-v3 R80)')
    parser.add_argument('--extra-opponents', type=Path, nargs='*', default=[],
                        help='Additional frozen modern anchor checkpoints mixed evenly into the modern opponent league slot')
    parser.add_argument('--bc-anchor', type=Path, help='Frozen BC anchor checkpoint for mode-covering forward KL')
    parser.add_argument('--bc-kl-schedule', default='0.0',
                        help='Piecewise-constant round:weight schedule for forward KL KL(pi_BC || pi_cur)')
    parser.add_argument('--replay-kl-games', type=int, default=0,
                        help='Number of diverse anchor games cached into replay-kl-bank.pt for fixed historical Replay-KL (0 disables)')
    parser.add_argument('--replay-kl-weight', type=float, default=0.0,
                        help='Weight on fixed historical-state forward KL KL(pi_anchor || pi_cur) [0, 5]')
    parser.add_argument('--replay-kl-batch', type=int, default=64,
                        help='Minibatch size sampled from replay-kl-bank.pt per PPO step')
    parser.add_argument('--replay-kl-seed-base', type=int, default=1670000000,
                        help='Seed base for collecting fixed replay-kl-bank.pt states')
    parser.add_argument('--use-bf16', action='store_true',
                        help='Enable CUDA BF16 autocast for large-width (512x6/640x8/768x8) PPO Actor updates')
    parser.add_argument('--skill-kl-mult', type=float, default=1.0,
                        help='Multiplier on forward KL for decisions offering refine/activate/heroSkill [1, 20]')
    parser.add_argument('--ordinary-kl-mult', type=float, default=1.0,
                        help='Multiplier on forward KL for non-skill ordinary decisions [0, 2] (0 = skill-root KL only)')
    parser.add_argument('--weak-skill-kl-mult', type=float, default=1.0,
                        help='Extra forward KL multiplier on skill/refine roots for bottom-15 weak heroes [1, 20]')
    parser.add_argument('--privileged-critic', action='store_true',
                        help='Enable V3.6 CTDE omniscient critic labels during training rollouts (never used at inference)')
    parser.add_argument('--belief-loss-weight', type=float, default=0.0,
                        help='Weight on legal Actor auxiliary hand-belief NLL loss [0, 1]')
    parser.add_argument('--critic-updates', type=int, default=32,
                        help='Max grouped critic updates per round')
    parser.add_argument('--critic-warmup-rounds', type=int, default=0,
                        help='Initial rounds freezing Actor policy while warming up omniscient Critic & Belief head')
    parser.add_argument('--lr-schedule', choices=['constant', 'cosine'], default='constant',
                        help='Learning rate schedule over total RL rounds')
    parser.add_argument('--min-lr-ratio', type=float, default=0.25,
                        help='Final LR ratio for cosine schedule in (0, 1]')
    parser.add_argument('--self-anchor-refresh-every', type=int, default=0,
                        help='Refresh bc_anchor to best.pt every N rounds if refine retention >= 7 heroes (0 disables)')
    parser.add_argument('--legacy-guard', action='store_true',
                        help='Reduce legacy V3.1/HW slots to 5%% each and allocate 90%% to live modern league opponents')
    parser.add_argument('--synergy-mix', type=float, default=0.0,
                        help='Fraction of training rosters drawn from synergy matchup templates [0, 1]')
    parser.add_argument('--weak-hero-boost', type=float, default=0.0,
                        help='Fraction of rosters boosting bottom-15 heroes from latest Dev eval')
    parser.add_argument('--focus-heroes', type=str, default='',
                        help='Comma-separated new/focus hero IDs to oversample and relax KL anchor on')
    parser.add_argument('--focus-hero-boost', type=float, default=0.0,
                        help='Fraction of training games forced to include one of --focus-heroes [0, 0.9]')
    parser.add_argument('--focus-kl-mult', type=float, default=0.0,
                        help='Forward KL scale for --focus-heroes (0 = no KL penalty against untrained init) [0, 1]')
    parser.add_argument('--seed-base', type=int, default=TRAIN_SEED_BASE)
    parser.add_argument('--dev-seed-base', type=int, default=DEV_SEED_BASE)
    parser.add_argument('--keep-every', type=int, default=10)
    args = parser.parse_args()

    morale_sched = parse_schedule(args.morale_schedule)
    entropy_sched = parse_schedule(args.entropy_schedule)
    bc_kl_sched = parse_schedule(args.bc_kl_schedule)
    max_morale = schedule_max(morale_sched)
    if max_morale + args.style_weight > 1.0:
        parser.error('max(morale_schedule) + style_weight must be <= 1.0 (value_scale limit <= 2.0)')
    if args.style == 'win' and args.style_weight > 0:
        parser.error('style-weight must be 0 when style=win')
    if min(args.games, args.workers, args.batch, args.epochs, args.eval_every, args.eval_pairs) < 1:
        parser.error('Positive numeric hyperparameters required')
    if not 0.0 <= args.weak_hero_boost <= 0.5:
        parser.error('weak-hero-boost must be in [0, 0.5]')
    if not 0.0 <= args.synergy_mix <= 1.0:
        parser.error('synergy-mix must be in [0, 1]')
    if schedule_max(bc_kl_sched) > 5.0:
        parser.error('max(bc-kl-schedule) must be <= 5.0')
    if not 1.0 <= args.skill_kl_mult <= 20.0:
        parser.error('skill-kl-mult must be in [1, 20]')
    if not 0.0 <= args.ordinary_kl_mult <= 2.0:
        parser.error('ordinary-kl-mult must be in [0, 2]')
    if not 1.0 <= args.weak_skill_kl_mult <= 20.0:
        parser.error('weak-skill-kl-mult must be in [1, 20]')
    if not 0.0 <= args.belief_loss_weight <= 1.0:
        parser.error('belief-loss-weight must be in [0, 1]')
    if args.belief_loss_weight > 0 and not args.privileged_critic:
        parser.error('--belief-loss-weight > 0 requires --privileged-critic')
    if args.critic_updates < 1:
        parser.error('critic-updates must be >= 1')
    if args.critic_warmup_rounds < 0:
        parser.error('critic-warmup-rounds must be >= 0')
    if args.total_rounds < 0:
        parser.error('total-rounds must be >= 0')
    if args.lr_schedule == 'cosine' and args.total_rounds <= 0:
        parser.error('--lr-schedule cosine requires --total-rounds > 0 for deterministic restart-safe decay')
    if not 0.0 < args.min_lr_ratio <= 1.0:
        parser.error('min-lr-ratio must be in (0, 1]')
    if args.self_anchor_refresh_every < 0:
        parser.error('self-anchor-refresh-every must be >= 0')
    if schedule_max(bc_kl_sched) > 0 and args.bc_anchor is None:
        parser.error('--bc-kl-schedule > 0 requires --bc-anchor')
    if args.replay_kl_weight < 0 or args.replay_kl_weight > 5.0:
        parser.error('replay-kl-weight must be in [0, 5]')
    if args.replay_kl_weight > 0 and (args.bc_anchor is None or args.replay_kl_games <= 0):
        parser.error('--replay-kl-weight > 0 requires --bc-anchor and --replay-kl-games > 0')
    focus_heroes = [h.strip() for h in args.focus_heroes.split(',') if h.strip()]
    if not 0.0 <= args.focus_hero_boost <= 0.9:
        parser.error('focus-hero-boost must be in [0, 0.9]')
    if not 0.0 <= args.focus_kl_mult <= 1.0:
        parser.error('focus-kl-mult must be in [0, 1]')
    validate_seed_domains(args.seed_base, args.dev_seed_base)

    directory = args.directory.resolve()
    directory.mkdir(parents=True, exist_ok=True)
    lock_file = (directory / 'lock').open('a')
    fcntl.flock(lock_file, fcntl.LOCK_EX | fcntl.LOCK_NB)
    (directory / 'rule-failures').mkdir(exist_ok=True)
    (directory / 'evaluations').mkdir(exist_ok=True)
    (directory / 'reports').mkdir(exist_ok=True)
    os.environ['XINGBEI_DIAGNOSTIC_DIR'] = str(directory / 'rule-failures')
    os.environ['XINGBEI_TRAINING_RULE_VARIANT'] = args.rule_variant

    torch.set_num_threads(int(os.environ.get('XINGBEI_TORCH_THREADS', '2')))
    if args.device == 'cuda':
        if not torch.cuda.is_available():
            raise RuntimeError('CUDA requested but unavailable')
        torch.backends.cuda.matmul.allow_tf32 = True

    # Recover any interrupted atomic renames before discovering completed rounds.
    for pending in sorted({p.name.split('.pt', 1)[0] + '.pt' for p in directory.glob('round-*.pending')}):
        recover_checkpoint(directory / pending)

    completed_files = sorted(p for p in directory.glob('round-*.pt') if recover_checkpoint(p))
    start_path = completed_files[-1] if completed_files else args.initial.resolve()
    cp = torch.load(start_path, map_location='cpu', weights_only=False)
    if cp.get('architecture') not in ('entity-v3.3', 'entity-v3.4', 'entity-v3.6'):
        raise ValueError(f'Expected entity-v3.3/v3.4/v3.6 checkpoint, got {cp.get("architecture")!r}')
    model, vocab = EntityPolicy.restore(cp)
    if args.privileged_critic and not getattr(model, 'v36_ctde', False):
        raise ValueError('--privileged-critic requires an entity-v3.6 CTDE checkpoint')

    required_scale = 1.0 + max_morale + args.style_weight
    if model.value_scale < required_scale:
        if completed_files:
            raise ValueError(f'Resumed checkpoint value_scale={model.value_scale} < required {required_scale}')
        model.value_scale = required_scale
        model.config['value_scale'] = required_scale

    model.to(args.device)
    optimizer = make_optimizers(model, actor_lr=args.actor_lr, critic_lr=args.critic_lr)
    if completed_files:
        restore_optimizers(optimizer, cp['optimizer'], model)
        for key, opt in optimizer.items():
            for group in opt.param_groups:
                group['lr'] = args.actor_lr if key == 'actor' else args.critic_lr

    status_path = directory / 'status.json'
    state = json.loads(status_path.read_text()) if status_path.exists() else dict(
        state='starting',
        mode=args.mode,
        revision=args.revision,
        menuVersion=MENU_VERSION,
        ruleVariant=args.rule_variant,
        initial=str(args.initial.resolve()),
        round=0,
        completed_games=0,
        next_seed=args.seed_base,
        roster_offset=0,
        best_round=0,
        best_score=-1.0,
        best_checkpoint=str(args.initial.resolve()),
        league_results={},
        weak_heroes=[],
        configuration={
            k: ([str(x) if isinstance(x, Path) else x for x in v] if isinstance(v, list) else (str(v) if isinstance(v, Path) else v))
            for k, v in vars(args).items()
        },
    )
    dev_anchor_sig = sorted(
        ['handwritten-v3']
        + (['champions:v31'] if args.v31_champions else [])
        + (['morale-pressure'] if args.morale_opponent else [])
        + (['cup-anchor'] if args.cup_opponent else [])
    )
    if completed_files:
        saved_meta = cp.get('v33_rl', {})
        if saved_meta.get('mode', args.mode) != args.mode or cp.get('rule_variant', args.rule_variant) != args.rule_variant:
            raise ValueError('Resumed mode or rule_variant differs from saved checkpoint')
        saved_cfg = state.get('configuration', {})
        for opt_key in ('cup_opponent', 'bc_anchor', 'morale_opponent'):
            prev_val = saved_cfg.get(opt_key)
            cur_val = str(getattr(args, opt_key)) if getattr(args, opt_key) is not None else None
            if prev_val not in (None, 'None') and cur_val != prev_val:
                raise ValueError(f'Resumed {opt_key} ({cur_val}) differs from saved run ({prev_val})')
        prev_syn = saved_meta.get('synergy_mix')
        if prev_syn is not None and abs(float(prev_syn) - float(args.synergy_mix)) > 1e-9:
            raise ValueError(f'Resumed synergy_mix ({args.synergy_mix}) differs from saved run ({prev_syn})')
        prev_lg = bool(saved_meta.get('legacy_guard', False))
        if prev_lg != bool(args.legacy_guard):
            raise ValueError(f'Resumed legacy_guard ({args.legacy_guard}) differs from saved run ({prev_lg})')
        prev_sk = float(saved_meta.get('skill_kl_mult', 1.0))
        if abs(prev_sk - float(args.skill_kl_mult)) > 1e-9:
            raise ValueError(f'Resumed skill_kl_mult ({args.skill_kl_mult}) differs from saved run ({prev_sk})')
        prev_wsk = float(saved_meta.get('weak_skill_kl_mult', 1.0))
        if abs(prev_wsk - float(args.weak_skill_kl_mult)) > 1e-9:
            raise ValueError(f'Resumed weak_skill_kl_mult ({args.weak_skill_kl_mult}) differs from saved run ({prev_wsk})')
        prev_okl = float(saved_meta.get('ordinary_kl_mult', 1.0))
        if abs(prev_okl - float(args.ordinary_kl_mult)) > 1e-9:
            raise ValueError(f'Resumed ordinary_kl_mult ({args.ordinary_kl_mult}) differs from saved run ({prev_okl})')
        prev_pc = bool(saved_meta.get('privileged_critic', False))
        if prev_pc != bool(args.privileged_critic):
            raise ValueError(f'Resumed privileged_critic ({args.privileged_critic}) differs from saved run ({prev_pc})')
        prev_blw = float(saved_meta.get('belief_loss_weight', 0.0))
        if abs(prev_blw - float(args.belief_loss_weight)) > 1e-9:
            raise ValueError(f'Resumed belief_loss_weight ({args.belief_loss_weight}) differs from saved run ({prev_blw})')
        prev_lrs = saved_meta.get('lr_schedule', 'constant')
        if prev_lrs != args.lr_schedule:
            raise ValueError(f'Resumed lr_schedule ({args.lr_schedule}) differs from saved run ({prev_lrs})')
        prev_mlr = float(saved_meta.get('min_lr_ratio', 0.25))
        if abs(prev_mlr - float(args.min_lr_ratio)) > 1e-9:
            raise ValueError(f'Resumed min_lr_ratio ({args.min_lr_ratio}) differs from saved run ({prev_mlr})')
        prev_cwr = int(saved_meta.get('critic_warmup_rounds', 0))
        if prev_cwr != int(args.critic_warmup_rounds):
            raise ValueError(f'Resumed critic_warmup_rounds ({args.critic_warmup_rounds}) differs from saved run ({prev_cwr})')
        prev_sar = int(saved_meta.get('self_anchor_refresh_every', 0))
        if prev_sar != int(args.self_anchor_refresh_every):
            raise ValueError(f'Resumed self_anchor_refresh_every ({args.self_anchor_refresh_every}) differs from saved run ({prev_sar})')
        prev_tr = int(saved_meta.get('total_rounds', 0))
        if prev_tr > 0 and args.total_rounds != prev_tr:
            raise ValueError(f'Resumed total_rounds ({args.total_rounds}) differs from saved run ({prev_tr})')
        prev_anchors = saved_meta.get('dev_anchors')
        if prev_anchors is not None and sorted(prev_anchors) != dev_anchor_sig:
            raise ValueError(f'Resumed Dev anchors ({dev_anchor_sig}) differ from saved run ({prev_anchors})')
        current_round = int(saved_meta.get('round', 0))
        next_seed = int(saved_meta.get('next_seed', args.seed_base + current_round * args.games))
        roster_offset = int(saved_meta.get('roster_offset', current_round * args.games))
        state['completed_games'] = int(saved_meta.get('completed_games', state.get('completed_games', 0)))
    else:
        current_round = 0
        next_seed = args.seed_base
        roster_offset = 0

    state['round'] = current_round
    state['next_seed'] = next_seed
    state['roster_offset'] = roster_offset
    # Always reconstruct PFSP league stats from committed round reports so mid-round interrupts never double-count.
    state['league_results'] = rebuild_league_results(directory)

    def publish(status_name, **extra):
        state.update(state=status_name, updated_at=time.time(), **extra)
        write_json(status_path, state)
        summary_line = {k: state[k] for k in ('state', 'mode', 'round', 'completed_games', 'best_round', 'best_score') if k in state}
        summary_line.update({k: v for k, v in extra.items() if k in ('morale_weight', 'entropy_weight', 'bc_kl_weight', 'dev_score', 'error')})
        print(json.dumps(dict(time=time.time(), **summary_line), ensure_ascii=False), flush=True)

    v31_router = ChampionTeamRouter(args.v31_champions, prefix='v31') if args.v31_champions else None
    if v31_router is not None:
        v31_router.reload()
    morale_pair = None
    if args.morale_opponent:
        m_model, m_vocab, _ = load_unified_checkpoint(args.morale_opponent)
        morale_pair = (m_model, m_vocab)
    cup_pair = None
    if args.cup_opponent:
        c_model, c_vocab, _ = load_unified_checkpoint(args.cup_opponent)
        cup_pair = (c_model, c_vocab)
    extra_pairs = {}
    for ei, ep_path in enumerate(args.extra_opponents or []):
        em, ev, _ = load_unified_checkpoint(ep_path)
        extra_pairs[f'extra{ei}'] = (em, ev)
    extra_opponent_keys = tuple(extra_pairs.keys())
    bc_anchor_model = None
    saved_meta_init = cp.get('v33_rl', {}) if completed_files else {}
    saved_refresh_r = int(saved_meta_init.get('last_anchor_refresh_round', 0))
    state_refresh_r = int(state.get('last_anchor_refresh_round', 0))
    if state_refresh_r >= saved_refresh_r and state.get('active_bc_anchor') and Path(state['active_bc_anchor']).exists():
        active_bc_anchor_path = state['active_bc_anchor']
        effective_refresh_r = state_refresh_r
    elif saved_meta_init.get('active_bc_anchor') and Path(saved_meta_init['active_bc_anchor']).exists():
        active_bc_anchor_path = saved_meta_init['active_bc_anchor']
        effective_refresh_r = saved_refresh_r
    else:
        active_bc_anchor_path = str(args.bc_anchor.resolve()) if args.bc_anchor else None
        effective_refresh_r = 0
    if active_bc_anchor_path:
        a_model, a_vocab, _ = load_unified_checkpoint(active_bc_anchor_path)
        if a_vocab.digest != vocab.digest:
            raise ValueError('BC anchor vocabulary digest does not match learner vocabulary')
        bc_anchor_model = a_model.to(args.device).eval().requires_grad_(False)
        state['active_bc_anchor'] = active_bc_anchor_path
        state['last_anchor_refresh_round'] = effective_refresh_r
    lr_total_rounds = int(args.total_rounds or saved_meta_init.get('total_rounds') or state.get('lr_total_rounds') or 1)
    state['lr_total_rounds'] = lr_total_rounds

    def maybe_refresh_anchor(round_num):
        nonlocal bc_anchor_model
        if (args.self_anchor_refresh_every <= 0 or bc_anchor_model is None
                or round_num <= args.critic_warmup_rounds
                or round_num % args.self_anchor_refresh_every != 0):
            return
        if ((directory / 'best.pt').exists()
                and state.get('best_round', 0) > state.get('last_anchor_refresh_round', 0)
                and state.get('best_refine_avg', 0.0) >= 7.0):
            ref_path = directory / f'anchor-refresh-r{state["best_round"]:06d}.pt'
            if not ref_path.exists():
                shutil.copyfile(directory / 'best.pt', ref_path.with_suffix('.pt.tmp'))
                ref_path.with_suffix('.pt.tmp').replace(ref_path)
            a_model, a_vocab, _ = load_unified_checkpoint(ref_path)
            if a_vocab.digest == vocab.digest:
                bc_anchor_model = a_model.to(args.device).eval().requires_grad_(False)
                state['active_bc_anchor'] = str(ref_path)
                state['last_anchor_refresh_round'] = state['best_round']
                publish('anchor_refreshed', round=round_num, active_bc_anchor=str(ref_path),
                        last_anchor_refresh_round=state['best_round'])

    def set_round_lr(round_num):
        if args.lr_schedule != 'cosine' or round_num <= args.critic_warmup_rounds:
            mult = 1.0
        else:
            rl_span = max(1, lr_total_rounds - args.critic_warmup_rounds - 1)
            prog = min(1.0, max(0.0, (round_num - args.critic_warmup_rounds - 1) / rl_span))
            mult = args.min_lr_ratio + 0.5 * (1.0 - args.min_lr_ratio) * (1.0 + math.cos(math.pi * prog))
        for key, opt in optimizer.items():
            base_lr = args.actor_lr if key == 'actor' else args.critic_lr
            for group in opt.param_groups:
                group['lr'] = base_lr * mult
        return mult

    history_cache = {}
    performed = 0
    replay_rows = None
    replay_prepared = None

    with GameRuntime() as runtime, Telemetry(directory):
        try:
            # Prepare fixed historical Replay-KL bank once (cached to disk for restart idempotency).
            if args.replay_kl_weight > 0 and args.replay_kl_games > 0 and bc_anchor_model is not None:
                bank_path = directory / 'replay-kl-bank.pt'
                if bank_path.exists():
                    bank_data = torch.load(bank_path, map_location='cpu', weights_only=True)
                    replay_rows = bank_data['rows']
                else:
                    publish('collecting_replay_bank', round=current_round, replay_kl_games=args.replay_kl_games)
                    rk_models = {}
                    if cup_pair is not None:
                        rk_models['cup'] = cup_pair
                    if morale_pair is not None:
                        rk_models['morale'] = morale_pair
                    rk_models.update(extra_pairs)
                    rk_cfgs = build_round_configs(
                        round_number=0,
                        games=args.replay_kl_games,
                        revision=args.revision,
                        rule_variant=args.rule_variant,
                        has_history=False,
                        has_morale=(morale_pair is not None),
                        has_cup=(cup_pair is not None),
                        extra_opponent_keys=extra_opponent_keys,
                        has_v31=(v31_router is not None),
                        v31_router=v31_router,
                        mode=args.mode,
                        start_seed=args.replay_kl_seed_base,
                        roster_offset=0,
                        synergy_mix=max(0.25, args.synergy_mix),
                        legacy_guard=False,
                        privileged_critic=False,
                        models_out=rk_models,
                    )
                    rk_out = runtime.run(
                        bc_anchor_model, vocab, rk_cfgs,
                        workers=args.workers, device=args.device, models=rk_models,
                        binary=True, collect_states=True,
                    )
                    collected = []
                    for res in rk_out['results']:
                        if not res.get('terminated') or res.get('truncated'):
                            continue
                        for mv in res.get('trajectory') or []:
                            obs = mv['observation']
                            nc = obs['action_count'] if obs.get('wire') == 'tensor-v1' else len(obs['candidates'])
                            if nc >= 2:
                                collected.append(dict(observation=obs))
                    if len(collected) > 24000:
                        random.Random(args.replay_kl_seed_base).shuffle(collected)
                        collected = collected[:24000]
                    replay_rows = collected
                    tmp_bank = bank_path.with_suffix('.pt.tmp')
                    torch.save(dict(rows=replay_rows, anchor=active_bc_anchor_path, seed_base=args.replay_kl_seed_base), tmp_bank)
                    tmp_bank.replace(bank_path)
                replay_prepared = PreparedObservations([r['observation'] for r in replay_rows], vocab)
                print(json.dumps(dict(event='replay_kl_bank_ready', states=len(replay_rows), weight=args.replay_kl_weight), ensure_ascii=False), flush=True)
            # If interrupted after checkpoint commit but before due Dev eval or anchor refresh completed, finish them first!
            if current_round > args.critic_warmup_rounds and (current_round == 1 or current_round % args.eval_every == 0):
                due_eval = directory / 'evaluations' / f'dev-{current_round:06d}.json'
                if (not due_eval.exists() or state.get('last_evaluated_round', 0) < current_round) and not (directory / 'PAUSE').exists():
                    run_and_record_dev_eval(
                        runtime, model, vocab,
                        directory=directory, round_number=current_round,
                        checkpoint_path=start_path, state=state,
                        args=args, v31_router=v31_router, morale_pair=morale_pair, cup_pair=cup_pair, publish=publish,
                    )
                    prune_old_checkpoints(directory, current_round=current_round, best_round=state.get('best_round', 0), keep_every=args.keep_every)
            if current_round > args.critic_warmup_rounds and not (directory / 'PAUSE').exists():
                maybe_refresh_anchor(current_round)

            while (not (directory / 'PAUSE').exists()
                   and (not args.total_rounds or current_round < args.total_rounds)
                   and (not args.rounds or performed < args.rounds)):
                round_number = current_round + 1
                is_warmup = round_number <= args.critic_warmup_rounds
                lr_mult = set_round_lr(round_number)
                m_weight = schedule_value(morale_sched, round_number)
                e_weight = schedule_value(entropy_sched, round_number)
                kl_weight = schedule_value(bc_kl_sched, round_number)
                rng_seed = next_seed * 31 + round_number
                random.seed(rng_seed)
                torch.manual_seed(rng_seed)
                if args.device == 'cuda':
                    torch.cuda.manual_seed_all(rng_seed)

                # Build PFSP history pool from archived periodic checkpoints + initial.
                archive = sorted(str(p) for p in directory.glob('round-*.pt')
                                 if Path(str(p) + '.json').exists() and p != (directory / f'round-{round_number:06d}.pt'))
                hist_candidates = list(dict.fromkeys([str(args.initial.resolve())] + archive))
                pool_paths = history_pool(hist_candidates) if hist_candidates else []
                hist_choice = None
                if args.mode != 'exploiter' and pool_paths and round_number > 1:
                    weights = opponent_weights(pool_paths, state.get('league_results', {}))
                    hist_choice = random.Random(rng_seed + 17).choices(pool_paths, weights=weights, k=1)[0]

                rollout_models = {}
                if morale_pair is not None:
                    rollout_models['morale'] = morale_pair
                if cup_pair is not None:
                    rollout_models['cup'] = cup_pair
                rollout_models.update(extra_pairs)
                if hist_choice is not None:
                    if hist_choice not in history_cache:
                        if len(history_cache) >= 4:
                            history_cache.clear()
                        hm, hv, _ = load_unified_checkpoint(hist_choice)
                        history_cache[hist_choice] = (hm, hv)
                    rollout_models['history'] = history_cache[hist_choice]

                configs = build_round_configs(
                    round_number=round_number,
                    games=args.games,
                    revision=args.revision,
                    rule_variant=args.rule_variant,
                    has_history=(hist_choice is not None),
                    has_morale=(morale_pair is not None),
                    has_cup=(cup_pair is not None),
                    extra_opponent_keys=extra_opponent_keys,
                    has_v31=(v31_router is not None),
                    v31_router=v31_router,
                    mode=args.mode,
                    start_seed=next_seed,
                    roster_offset=roster_offset,
                    weak_heroes=state.get('weak_heroes'),
                    weak_boost=args.weak_hero_boost,
                    focus_heroes=focus_heroes,
                    focus_boost=args.focus_hero_boost,
                    synergy_mix=args.synergy_mix,
                    legacy_guard=args.legacy_guard,
                    privileged_critic=args.privileged_critic,
                    models_out=rollout_models,
                )

                publish('collecting', round=round_number, morale_weight=m_weight, entropy_weight=e_weight, bc_kl_weight=kl_weight, history_opponent=hist_choice)
                rollout = runtime.run(
                    model, vocab, configs,
                    workers=args.workers, device=args.device, models=rollout_models,
                    trajectory=True, binary=True, opponent_temperature=args.opponent_temperature,
                )
                roll_summary = summarize_rollout(rollout['results'], configs)

                # Compute PFSP delta locally; only commit with the atomic round checkpoint/report.
                history_delta = None
                if hist_choice is not None:
                    h_games = h_wins = 0
                    for res, cfg in zip(rollout['results'], configs):
                        if cfg['opponent'] != 'model:history' or res.get('truncated') or not res.get('terminated'):
                            continue
                        learners = res.get('learnerSeats', [])
                        if learners:
                            side = TEAMS[learners[0]]
                            h_games += 1
                            h_wins += int(res['winner'] == side)
                    history_delta = dict(opponent=hist_choice, games=h_games, wins=h_wins)

                rows = training_samples(
                    rollout['results'],
                    method='gae',
                    trace_lambda=args.trace_lambda,
                    morale_weight=m_weight,
                    style=args.style,
                    style_weight=args.style_weight,
                )
                if not rows:
                    raise RuntimeError(f'Round {round_number} produced 0 completed trajectory samples')

                publish('updating', round=round_number, last_rollout=roll_summary)
                metrics = update(
                    model, vocab, optimizer, rows,
                    batch_size=args.batch, epochs=args.epochs, device=args.device,
                    target_kl=args.target_kl, normalize_advantage=True,
                    entropy_weight=e_weight, critic_mode='grouped',
                    critic_updates=args.critic_updates, critic_loss='mse',
                    bc_anchor=bc_anchor_model if (kl_weight > 0 and not is_warmup) else None,
                    bc_kl_weight=kl_weight if not is_warmup else 0.0,
                    skill_kl_mult=args.skill_kl_mult,
                    ordinary_kl_mult=args.ordinary_kl_mult,
                    protected_heroes=state.get('weak_heroes'),
                    weak_skill_kl_mult=args.weak_skill_kl_mult,
                    unconstrained_heroes=focus_heroes or None,
                    unconstrained_kl_mult=args.focus_kl_mult,
                    belief_loss_weight=args.belief_loss_weight,
                    warmup_only=is_warmup,
                    replay_prepared=replay_prepared,
                    replay_rows=replay_rows,
                    replay_kl_weight=args.replay_kl_weight if not is_warmup else 0.0,
                    replay_batch_size=args.replay_kl_batch,
                    use_bf16=args.use_bf16,
                )
                metrics['rollout_value_by_phase'] = value_diagnostics(rows)
                metrics['learner_samples_by_opponent'] = learner_sample_counts(rows)
                metrics['morale_weight'] = m_weight
                metrics['entropy_weight'] = e_weight
                metrics['bc_kl_weight'] = kl_weight
                metrics['lr_mult'] = lr_mult
                metrics['critic_brier'] = ((metrics.get('critic') or {}).get('validation_after') or {}).get('brier')
                metrics['critic_mse'] = ((metrics.get('critic') or {}).get('validation_after') or {}).get('mse')

                current_round = round_number
                performed += 1
                next_seed += args.games
                roster_offset += args.games
                completed_total = state.get('completed_games', 0) + roll_summary['completed']
                dest = directory / f'round-{round_number:06d}.pt'
                saved = model.checkpoint(vocab)
                saved.update(
                    revision=args.revision,
                    rule_variant=args.rule_variant,
                    menuVersion=MENU_VERSION,
                    v33_rl=dict(
                        mode=args.mode,
                        round=round_number,
                        completed_games=completed_total,
                        next_seed=next_seed,
                        roster_offset=roster_offset,
                        morale_weight=m_weight,
                        entropy_weight=e_weight,
                        bc_kl_weight=kl_weight,
                        skill_kl_mult=args.skill_kl_mult,
                        ordinary_kl_mult=args.ordinary_kl_mult,
                        weak_skill_kl_mult=args.weak_skill_kl_mult,
                        privileged_critic=args.privileged_critic,
                        belief_loss_weight=args.belief_loss_weight,
                        lr_schedule=args.lr_schedule,
                        min_lr_ratio=args.min_lr_ratio,
                        total_rounds=args.total_rounds,
                        lr_total_rounds=lr_total_rounds,
                        critic_warmup_rounds=args.critic_warmup_rounds,
                        self_anchor_refresh_every=args.self_anchor_refresh_every,
                        active_bc_anchor=state.get('active_bc_anchor'),
                        last_anchor_refresh_round=state.get('last_anchor_refresh_round', 0),
                        synergy_mix=args.synergy_mix,
                        legacy_guard=args.legacy_guard,
                        dev_anchors=dev_anchor_sig,
                        style=args.style,
                        style_weight=args.style_weight,
                    ),
                    optimizer={k: v.state_dict() for k, v in optimizer.items()},
                    random_state=random.getstate(),
                    torch_rng=torch.get_rng_state(),
                    cuda_rng=torch.cuda.get_rng_state_all() if args.device == 'cuda' else [],
                    parent_checkpoint=str(start_path),
                )
                report = dict(
                    round=round_number,
                    mode=args.mode,
                    revision=args.revision,
                    menuVersion=MENU_VERSION,
                    history_opponent=hist_choice,
                    history_delta=history_delta,
                    rollout_summary=roll_summary,
                    rollout_stats=rollout['stats'],
                    learning=metrics,
                )
                save_checkpoint(dest, saved, report)
                start_path = dest
                state['completed_games'] = completed_total
                state['next_seed'] = next_seed
                state['roster_offset'] = roster_offset
                if history_delta and history_delta['games']:
                    hrec = state.setdefault('league_results', {}).setdefault(history_delta['opponent'], dict(games=0, wins=0))
                    hrec['games'] += history_delta['games']
                    hrec['wins'] += history_delta['wins']
                del rows, rollout, saved

                publish('checkpointed', round=round_number, latest=str(dest), last_rollout=roll_summary,
                        last_learning={k: metrics.get(k) for k in ('samples', 'policy_loss', 'entropy', 'normalized_entropy', 'approx_kl', 'clip_fraction', 'stopped_early', 'actor_updates', 'critic_updates', 'morale_weight', 'entropy_weight', 'bc_kl_weight', 'bc_kl', 'replay_kl_weight', 'replay_kl', 'belief_nll', 'belief_uniform_nll', 'critic_brier', 'critic_mse', 'lr_mult', 'warmup_only', 'amp_bf16')})

                if not is_warmup and (round_number == 1 or round_number % args.eval_every == 0):
                    run_and_record_dev_eval(
                        runtime, model, vocab,
                        directory=directory, round_number=round_number,
                        checkpoint_path=dest, state=state,
                        args=args, v31_router=v31_router, morale_pair=morale_pair, cup_pair=cup_pair, publish=publish,
                    )
                maybe_refresh_anchor(round_number)

                prune_old_checkpoints(directory, current_round=round_number, best_round=state.get('best_round', 0), keep_every=args.keep_every)

            publish('paused' if (directory / 'PAUSE').exists() else 'complete')
        except BaseException as error:
            write_json(directory / 'failure.json', dict(time=time.time(), error=traceback.format_exc(), state=state))
            publish('error', error=str(error))
            raise


if __name__ == '__main__':
    main()

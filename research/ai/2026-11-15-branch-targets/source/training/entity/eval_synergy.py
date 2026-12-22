"""V3.4 Synergy Matchup Panel & Tactical Cooperation Probe (disjoint seed domain 1990000000).

Measures:
  Part A: Curated 3v3 synergy trios vs cup-economy trio (mirrored pairs, 95% cluster CI,
          morale-kill rate, average game turns, active refine/skills).
  Part B: Trajectory tactical probe on unified checkpoints (open-door hit rate, elemental
          relay hit rate, low-slack focus-fire rate, ally-focus rate, energy-hero hasE%,
          contextual refine pick rate, and key skill counts).
"""
import argparse
import collections
import json
import math
import random
import time
from pathlib import Path

import torch

from champions import MENU_VERSION
from eval_health import make_team_assigner, parse_spec, summarize_match
from league import roster
from pool import GameRuntime
from v33_opponents import TEAMS

SYNERGY_SEED_BASE = 1990000000
RED_SEATS = (0, 3, 4)
BLUE_SEATS = (1, 2, 5)

ECON_TRIO = ('adventurer', 'greedyGirl', 'slothGirl')
CURATED_MATCHUPS = (
    ('burst_trio_vs_econ', ('bloodWitch', 'plagueMage', 'sage'), ECON_TRIO),
    ('angel_rush_vs_econ', ('magicArcher', 'guardianAngel', 'berserker'), ECON_TRIO),
    ('elem_control_vs_econ', ('elementalist', 'priest', 'sealer'), ECON_TRIO),
)

ENERGY_PROBE_HEROES = (
    'bloodWitch', 'plagueMage', 'sage', 'magicArcher', 'assassin',
    'priest', 'elementalist', 'sealer', 'windSwordmaster', 'guardianAngel',
)


def make_fixed_team_roster(team_a, team_b):
    """Place team_a on red seats [0,3,4] and team_b on blue seats [1,2,5]."""
    heroes = [None] * 6
    for i, s in enumerate(RED_SEATS):
        heroes[s] = team_a[i]
    for i, s in enumerate(BLUE_SEATS):
        heroes[s] = team_b[i]
    return heroes


def build_curated_configs(*, synergy_trio, econ_trio, pairs, seed_base, revision, cand_assign, opp_assign, label):
    configs = []
    models = {}
    for pair_idx in range(pairs):
        seed = seed_base + pair_idx
        start = pair_idx % 6
        for mirror in (0, 1):
            # Mirror=0: candidate plays synergy_trio on Red, opponent plays econ_trio on Blue.
            # Mirror=1: candidate plays synergy_trio on Blue, opponent plays econ_trio on Red.
            if mirror == 0:
                heroes = make_fixed_team_roster(synergy_trio, econ_trio)
                cand_team = 'red'
            else:
                heroes = make_fixed_team_roster(econ_trio, synergy_trio)
                cand_team = 'blue'
            cand_seats = [s for s in range(6) if TEAMS[s] == cand_team]
            opp_seats = [s for s in range(6) if TEAMS[s] != cand_team]
            seat_policies = [None] * 6
            seat_transforms = {}
            cand_assign(heroes, cand_seats, seat_policies, seat_transforms, models)
            opp_assign(heroes, opp_seats, seat_policies, seat_transforms, models)
            cfg = dict(
                seed=seed,
                heroIds=heroes,
                start=start,
                revision=revision,
                ruleVariant='standard',
                decisionMode='hierarchical-v3',
                mixedSeatsV3=True,
                menuVersion=MENU_VERSION,
                profile=True,
                capture=False,
                seatPolicies=seat_policies,
                opponent=label,
                candidateTeam=cand_team,
                candidateSeats=cand_seats,
            )
            if seat_transforms:
                cfg['seatTransformPolicies'] = seat_transforms
            configs.append(cfg)
    return configs, models


def _sparse_number(token, sym_id):
    if sym_id is None:
        return 0.0
    fids, fweights = token[0], token[1]
    for fid, w in zip(fids, fweights):
        if fid == sym_id:
            return math.copysign(math.expm1(abs(w)), w)
    return 0.0


def _sparse_has_sym(token, sym_id):
    if sym_id is None:
        return False
    return sym_id in token[0]


def _sparse_first_target(token, ref_target0_id):
    if ref_target0_id is None:
        return None
    rids, rptrs = token[2], token[3]
    for rid, ptr in zip(rids, rptrs):
        if rid == ref_target0_id and 0 <= ptr < 6:
            return ptr
    return None


def analyze_probe_trajectories(results, configs, vocab):
    """Extract open-door, relay, focus-fire, hand-slack, hasE, and contextual refine stats."""
    ids = vocab.ids
    id_missing = ids.get('number:candMissingMatch')
    id_relay = ids.get('number:candRelayMatch')
    id_focus = ids.get('number:candAllyFocus')
    id_hand = ids.get('number:handCount')
    id_hand_limit = ids.get('number:handLimit')
    id_gem = ids.get('number:gem')
    id_crystal = ids.get('number:crystal')
    id_team_enemy = ids.get('team=opponent')
    id_type_refine = ids.get('type=refine')
    id_ref_target0 = ids.get('ref:targets:0')

    ordinary_root_keys = {'play', 'attack', 'spell', 'purchase', 'synthesize', 'refine', 'pass', 'refresh', 'cannotAct', 'decline'}
    open_door_opp = open_door_best = open_door_any = 0
    relay_opp = relay_hits = 0
    focus_opp = focus_hits = 0
    slack_opp = slack_hits = 0

    root_decisions = 0
    root_has_e = 0
    energy_hero_roots = collections.Counter()
    energy_hero_has_e = collections.Counter()
    refine_offered = 0
    refine_chosen = 0
    refine_by_hero = collections.defaultdict(lambda: [0, 0])  # [chosen, offered]

    root_action_counts = collections.Counter()
    skill_counts = collections.Counter()
    hero_turns = collections.Counter()
    active_refine_heroes = set()
    completed = truncated = 0

    for res, cfg in zip(results, configs):
        if res.get('truncated') or not res.get('terminated'):
            truncated += 1
            continue
        completed += 1
        beh = res.get('heroBehavior') or {}
        for seat in res.get('learnerSeats', range(6)):
            hero = cfg['heroIds'][seat]
            b = beh.get(str(seat), {})
            hero_turns[hero] += int(b.get('turns', 0))
            ra = b.get('rootActions') or {}
            for k, v in ra.items():
                root_action_counts[f'{hero}.{k}'] += int(v)
                if k not in ordinary_root_keys:
                    skill_counts[f'{hero}.{k}'] += int(v)
            sn = b.get('skillNotes') or {}
            for k, v in sn.items():
                skill_counts[f'{hero}.note:{k}'] += int(v)
            if int(b.get('refineGem', 0)) + int(b.get('refineCrystal', 0)) > 0 or int(ra.get('refine', 0)) > 0:
                active_refine_heroes.add(hero)

        for dec in res.get('trajectory') or ():
            obs = dec['observation']
            cands = obs['candidates']
            ents = obs['entities']
            choice = dec['choice']
            if not cands or len(ents) < 6:
                continue
            v3 = obs.get('v3') or {}
            hero = v3.get('hero') or cfg['heroIds'][dec['seat']]
            dtype = obs.get('decision_type')
            dstage = obs.get('decision_stage', 'complete')

            # 1. Root action hasE & contextual refine pick rate (V3 root stage is 'direction').
            if dtype == 'action' and dstage in ('complete', 'root', 'direction'):
                root_decisions += 1
                own_e = round(_sparse_number(ents[0], id_gem)) + round(_sparse_number(ents[0], id_crystal))
                has_e = int(own_e > 0)
                root_has_e += has_e
                if hero in ENERGY_PROBE_HEROES:
                    energy_hero_roots[hero] += 1
                    energy_hero_has_e[hero] += has_e
                families = v3.get('actionFamily')
                refine_indices = (
                    [i for i, f in enumerate(families) if f == 2]
                    if families is not None
                    else [i for i, c in enumerate(cands) if _sparse_has_sym(c, id_type_refine)]
                )
                if refine_indices:
                    refine_offered += 1
                    refine_by_hero[hero][1] += 1
                    if choice in refine_indices:
                        refine_chosen += 1
                        refine_by_hero[hero][0] += 1

            if len(cands) <= 1:
                continue

            # 2. Open-door (missing element) hit rate
            if id_missing is not None:
                mm = [_sparse_number(c, id_missing) for c in cands]
                mx, mn = max(mm), min(mm)
                if mx >= 0.25 and mn < 0.05:
                    open_door_opp += 1
                    if mm[choice] >= mx - 1e-6:
                        open_door_best += 1
                    if mm[choice] >= 0.25:
                        open_door_any += 1

            # 3. Elemental relay hit rate
            if id_relay is not None:
                rm = [_sparse_number(c, id_relay) for c in cands]
                if max(rm) >= 0.25 and min(rm) < 0.05:
                    relay_opp += 1
                    if rm[choice] >= 0.25:
                        relay_hits += 1

            # 4. Ally recent-focus hit rate
            if id_focus is not None:
                rf = [_sparse_number(c, id_focus) for c in cands]
                if max(rf) >= 0.25 and min(rf) < 0.05:
                    focus_opp += 1
                    if rf[choice] >= 0.25:
                        focus_hits += 1

            # 5. Low-slack enemy overflow focus-fire (works on both V3.3 and V3.4 vocabs)
            if id_ref_target0 is not None and id_hand is not None and id_hand_limit is not None:
                teams = v3.get('teams')
                if teams is not None:
                    enemy_seats = {s for s in range(6) if teams[s] == 1}
                else:
                    enemy_seats = {s for s in range(6) if _sparse_has_sym(ents[s], id_team_enemy)}
                cand_targets = [_sparse_first_target(c, id_ref_target0) for c in cands]
                enemy_targets = {t for t in cand_targets if t in enemy_seats}
                chosen_t = cand_targets[choice]
                if len(enemy_targets) >= 2 and chosen_t in enemy_targets:
                    spaces = {
                        t: max(0, round(_sparse_number(ents[t], id_hand_limit) - _sparse_number(ents[t], id_hand)))
                        for t in enemy_targets
                    }
                    min_sp, max_sp = min(spaces.values()), max(spaces.values())
                    if min_sp < max_sp:
                        slack_opp += 1
                        if spaces[chosen_t] == min_sp:
                            slack_hits += 1

    e_total_roots = sum(energy_hero_roots.values())
    e_total_has_e = sum(energy_hero_has_e.values())
    energy_breakdown = {
        h: dict(
            roots=energy_hero_roots[h],
            has_e=energy_hero_has_e[h],
            has_e_rate=round(energy_hero_has_e[h] / energy_hero_roots[h], 4) if energy_hero_roots[h] else None,
            refine_chosen=refine_by_hero[h][0],
            refine_offered=refine_by_hero[h][1],
            refine_pick_rate=round(refine_by_hero[h][0] / refine_by_hero[h][1], 4) if refine_by_hero[h][1] else None,
        )
        for h in ENERGY_PROBE_HEROES
        if energy_hero_roots[h] > 0
    }
    return dict(
        completed=completed,
        truncated=truncated,
        tactical_v34_features=id_missing is not None,
        open_door=dict(
            opportunities=open_door_opp,
            best_hits=open_door_best,
            any_hits=open_door_any,
            best_rate=round(open_door_best / open_door_opp, 4) if open_door_opp else None,
            any_rate=round(open_door_any / open_door_opp, 4) if open_door_opp else None,
        ),
        relay=dict(
            opportunities=relay_opp,
            hits=relay_hits,
            rate=round(relay_hits / relay_opp, 4) if relay_opp else None,
        ),
        ally_focus=dict(
            opportunities=focus_opp,
            hits=focus_hits,
            rate=round(focus_hits / focus_opp, 4) if focus_opp else None,
        ),
        min_hand_slack=dict(
            opportunities=slack_opp,
            hits=slack_hits,
            rate=round(slack_hits / slack_opp, 4) if slack_opp else None,
        ),
        energy_readiness=dict(
            all_roots=root_decisions,
            all_has_e_rate=round(root_has_e / root_decisions, 4) if root_decisions else None,
            energy_heroes_roots=e_total_roots,
            energy_heroes_has_e_rate=round(e_total_has_e / e_total_roots, 4) if e_total_roots else None,
            by_hero=energy_breakdown,
        ),
        refine=dict(
            offered=refine_offered,
            chosen=refine_chosen,
            pick_rate=round(refine_chosen / refine_offered, 4) if refine_offered else None,
            active_heroes=len(active_refine_heroes),
            active_hero_names=sorted(active_refine_heroes),
        ),
        top_hero_skills=dict(skill_counts.most_common(40)),
        top_root_actions=dict(root_action_counts.most_common(40)),
    )


def format_markdown(report):
    lines = [
        f"# V3.4 配合与战术专项评测 · {report['candidate']['label']}",
        '',
        f"- 种子起点：`{report['seed_base']}`（独立于 Train/Dev/Holdout）；对手：`{report['econ_opponent']['label']}`；配对数：`{report['pairs']}`（`{report['pairs']*2}` 局/组）",
        '',
        '## A. 专项配合阵容 vs 合杯经济队',
        '',
        '| 阵容组 | 配合队英雄 | 胜率 (95% CI) | 己方胜局士气占比 | 平均回合 | 提炼活跃 |',
        '| --- | --- | --- | --- | --- | --- |',
    ]
    for name, data in report['curated_matchups'].items():
        ci = data['paired_seed_interval95']
        ci_str = f"[{ci[0]:.3f}, {ci[1]:.3f}]" if ci else 'n/a'
        wr = f"{data['win_rate']:.3f}" if data['win_rate'] is not None else 'n/a'
        morale_win = data['victory_routes']['candidate_wins']['morale']['rate']
        avg_turns = data.get('avg_game_turns', 0.0)
        ref = data['refine']
        lines.append(
            f"| {name} | {', '.join(data['synergy_trio'])} | {wr} {ci_str} | {morale_win:.1%} | {avg_turns:.1f} | {ref['active_heroes']}/{ref['total_heroes']} ({ref['total_refine_actions']}次) |"
        )
    probe = report.get('tactical_probe')
    if probe:
        lines.extend([
            '',
            '## B. 战术与配合轨迹探针',
            '',
            f"- 样本：`{probe['completed']}` 局（截断 `{probe['truncated']}`），V3.4 战术特征：`{probe['tactical_v34_features']}`",
            f"- 空门命中率 (`open_door.any_rate / best_rate`)：`{probe['open_door']['any_rate']}` / `{probe['open_door']['best_rate']}`（机会 `{probe['open_door']['opportunities']}`）",
            f"- 同系接力命中率 (`relay.rate`)：`{probe['relay']['rate']}`（机会 `{probe['relay']['opportunities']}`）",
            f"- 盟友集火命中率 (`ally_focus.rate`)：`{probe['ally_focus']['rate']}`（机会 `{probe['ally_focus']['opportunities']}`）",
            f"- 最低手牌余量集火 (`min_hand_slack.rate`)：`{probe['min_hand_slack']['rate']}`（机会 `{probe['min_hand_slack']['opportunities']}`）",
            f"- 能量英雄有能率 (`energy_heroes_has_e_rate`)：`{probe['energy_readiness']['energy_heroes_has_e_rate']}`（全局 `{probe['energy_readiness']['all_has_e_rate']}`）",
            f"- 提炼选择率 (`refine.pick_rate`)：`{probe['refine']['pick_rate']}`（`{probe['refine']['chosen']}/{probe['refine']['offered']}`，活跃英雄 `{probe['refine']['active_heroes']}`）",
            '',
        ])
    return '\n'.join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--candidate', required=True, help='unified:<ckpt> | champions:<dir> | handwritten-v3')
    parser.add_argument('--econ-opponent', default='self', help='Opponent playing Adventurer+GreedyGirl+SlothGirl (default: self, or unified:<ckpt>, handwritten-v3)')
    parser.add_argument('--pairs', type=int, default=20, help='Mirrored pairs per curated matchup (20 = 40 games)')
    parser.add_argument('--probe-games', type=int, default=42, help='Self-play probe games for tactical trajectory metrics (0 to skip)')
    parser.add_argument('--seed-base', type=int, default=SYNERGY_SEED_BASE)
    parser.add_argument('--workers', type=int, default=24)
    parser.add_argument('--device', default='cuda')
    parser.add_argument('--temperature', type=float, default=0.0)
    parser.add_argument('--revision', default='v3.4-synergy-eval')
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--markdown', type=Path)
    args = parser.parse_args()

    if args.pairs < 1 or args.workers < 1 or args.probe_games < 0:
        parser.error('pairs/workers must be positive and probe-games nonnegative')
    torch.set_num_threads(2)

    cand_spec = parse_spec(args.candidate, role='candidate')
    if cand_spec['kind'] == 'self':
        parser.error('Candidate cannot be "self"')
    opp_spec = parse_spec(args.econ_opponent, role='econ-opponent')

    assign_cache = {}
    cand_assign, cand_current = make_team_assigner(cand_spec, is_candidate=True, model_key='current', cache=assign_cache)
    model, vocab = cand_current if cand_current is not None else (None, None)
    if opp_spec['kind'] == 'self':
        opp_assign = cand_assign
        opp_meta = dict({k: str(v) if isinstance(v, Path) else v for k, v in cand_spec.items()}, self_play=True)
    else:
        opp_assign, _ = make_team_assigner(opp_spec, is_candidate=False, model_key='econ_opp', cache=assign_cache)
        opp_meta = {k: str(v) if isinstance(v, Path) else v for k, v in opp_spec.items()}

    started = time.perf_counter()
    report = dict(
        menuVersion=MENU_VERSION,
        revision=args.revision,
        seed_base=args.seed_base,
        pairs=args.pairs,
        probe_games=args.probe_games,
        temperature=args.temperature,
        candidate={k: str(v) if isinstance(v, Path) else v for k, v in cand_spec.items()},
        econ_opponent=opp_meta,
        curated_matchups={},
        tactical_probe=None,
    )

    with GameRuntime() as runtime:
        for idx, (name, syn_trio, econ_trio) in enumerate(CURATED_MATCHUPS):
            configs, opp_models = build_curated_configs(
                synergy_trio=syn_trio,
                econ_trio=econ_trio,
                pairs=args.pairs,
                seed_base=args.seed_base + idx * 10000,
                revision=args.revision,
                cand_assign=cand_assign,
                opp_assign=opp_assign,
                label=opp_meta['label'],
            )
            rollout = runtime.run(
                model, vocab, configs,
                workers=args.workers, device=args.device, models=opp_models,
                binary=True, evaluation_temperature=args.temperature,
            )
            summary = summarize_match(rollout['results'], configs)
            completed_turns = [
                sum(int(b.get('turns', 0)) for b in (r.get('heroBehavior') or {}).values())
                for r in rollout['results']
                if r.get('terminated') and not r.get('truncated')
            ]
            summary['avg_game_turns'] = round(sum(completed_turns) / max(1, len(completed_turns)), 2)
            summary['synergy_trio'] = list(syn_trio)
            summary['econ_trio'] = list(econ_trio)
            report['curated_matchups'][name] = summary
            print(json.dumps({name: {k: summary[k] for k in ('completed', 'wins', 'win_rate', 'paired_seed_interval95', 'avg_game_turns')}}, ensure_ascii=False), flush=True)

        if args.probe_games > 0 and model is not None and vocab is not None:
            probe_configs = [
                dict(
                    seed=args.seed_base + 50000 + i,
                    heroIds=list(roster(i)),
                    start=i % 6,
                    revision=args.revision,
                    ruleVariant='standard',
                    decisionMode='hierarchical-v3',
                    mixedSeatsV3=True,
                    menuVersion=MENU_VERSION,
                    profile=True,
                    capture=False,
                    seatPolicies=['model'] * 6,
                    opponent='self',
                )
                for i in range(args.probe_games)
            ]
            probe_rollout = runtime.run(
                model, vocab, probe_configs,
                workers=args.workers, device=args.device, models={},
                trajectory=False, collect_states=True, binary=False,
                evaluation_temperature=args.temperature,
            )
            report['tactical_probe'] = analyze_probe_trajectories(probe_rollout['results'], probe_configs, vocab)

    report['total_wall_seconds'] = round(time.perf_counter() - started, 2)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    tmp = args.output.with_suffix(args.output.suffix + '.tmp')
    tmp.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    tmp.replace(args.output)
    md = format_markdown(report)
    if args.markdown:
        args.markdown.parent.mkdir(parents=True, exist_ok=True)
        args.markdown.write_text(md)
    print(md)


if __name__ == '__main__':
    main()

"""Unified Holdout Health Evaluation Panel for V3.3 (supports unified models, ChampionPools, and teachers).

Measures unbiased mirrored 3v3 strength + victory routes + refine activity + 70-hero balance.
Never reuses training or dev selection seeds (default holdout seed_base=980000000).
"""
import argparse
import collections
import hashlib
import json
import math
import random
import statistics
import time
from pathlib import Path

import torch

from champions import MENU_VERSION
from league import catalog, roster
from pool import GameRuntime
from v33_opponents import ChampionTeamRouter, build_mirrored_team_configs, load_unified_checkpoint


def file_sha256(path):
    h = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def parse_spec(spec, *, role):
    """Parse candidate/opponent spec:
      - unified:/path/to/ckpt.pt
      - champions:/path/to/best-policies
      - teacher:handwritten-v3 | teacher:rule | handwritten-v3 | rule | self
    """
    if spec == 'handwritten-v3':
        return dict(kind='teacher', name='handwritten-v3', label='handwritten-v3')
    if spec == 'rule':
        teacher = catalog()['ruleTeacher']
        return dict(kind='teacher', name=teacher, label=f'rule:{teacher}')
    if spec == 'self':
        return dict(kind='self', label='self')
    if ':' not in spec:
        raise ValueError(f'Unknown {role} spec {spec!r}; use unified:<path>, champions:<dir>, teacher:<name>, handwritten-v3, rule, or self')
    kind, target = spec.split(':', 1)
    if kind == 'unified':
        path = Path(target).resolve()
        if not path.is_file():
            raise FileNotFoundError(path)
        sha = file_sha256(path)
        return dict(kind='unified', path=path, sha256=sha, label=f'unified:{path.stem}#{sha[:8]}')
    if kind == 'champions':
        path = Path(target).resolve()
        index_path = path / 'current.json'
        if not index_path.is_file():
            raise FileNotFoundError(index_path)
        snap_id = json.loads(index_path.read_text()).get('id', 'unknown')
        return dict(kind='champions', path=path, snapshot_id=snap_id, label=f'champions:{path.parent.name}#{snap_id[:8]}')
    if kind == 'teacher':
        name = catalog()['ruleTeacher'] if target == 'rule' else target
        return dict(kind='teacher', name=name, label=f'teacher:{name}')
    raise ValueError(f'Unsupported {role} kind: {kind!r}')


def make_team_assigner(spec, *, is_candidate, model_key, cache):
    kind = spec['kind']
    if kind == 'teacher':
        name = spec['name']
        def assign(_heroes, seats, seat_policies, _seat_transforms, _models):
            for s in seats:
                seat_policies[s] = name
        return assign, None
    if kind == 'unified':
        path_key = ('unified', str(spec['path']))
        if path_key not in cache:
            model, vocab, _ = load_unified_checkpoint(spec['path'])
            cache[path_key] = (model, vocab, 'current' if is_candidate else model_key)
        model, vocab, cached_key = cache[path_key]
        policy = 'model' if cached_key == 'current' else f'model:{cached_key}'
        def assign(_heroes, seats, seat_policies, _seat_transforms, models):
            if cached_key != 'current' and cached_key not in models:
                models[cached_key] = (model, vocab)
            for s in seats:
                seat_policies[s] = policy
        return assign, (model, vocab) if is_candidate else None
    if kind == 'champions':
        path_key = ('champions', str(spec['path']))
        if path_key not in cache:
            router = ChampionTeamRouter(spec['path'], prefix='cand' if is_candidate else model_key)
            router.reload()
            cache[path_key] = router
        router = cache[path_key]
        def assign(heroes, seats, seat_policies, seat_transforms, models):
            router.assign_seats(heroes, seats, seat_policies, seat_transforms, models)
        return assign, None
    raise ValueError(f'Cannot assign spec kind: {kind!r}')


def summarize_match(results, configs):
    assert len(results) == len(configs) and len(results) % 2 == 0
    completed = wins = truncated = forfeits = 0
    non_forfeit_games = non_forfeit_wins = 0
    pair_clusters = []
    pair_outcomes = []
    hero_pairs = []
    routes_all = collections.Counter()
    routes_cand_win = collections.Counter()
    routes_opp_win = collections.Counter()
    hero_stats = {}
    total_turns = total_refine_stones = total_refine_actions = 0

    for i in range(0, len(results), 2):
        pair_wins = 0
        hero_pair = [int(configs[i]["seed"])]
        pair_completed = 0
        for offset in (0, 1):
            res = results[i + offset]
            cfg = configs[i + offset]
            cand_team = cfg['candidateTeam']
            cand_seats = cfg['candidateSeats']
            if res.get('truncated') or not res.get('terminated'):
                truncated += 1
                continue
            completed += 1
            pair_completed += 1
            won = int(res['winner'] == cand_team)
            hero_pair.append([[cfg["heroIds"][seat] for seat in cand_seats], won])
            wins += won
            pair_wins += won
            is_forfeit = bool(res.get('inabilityForfeits'))
            if is_forfeit:
                forfeits += 1
            else:
                non_forfeit_games += 1
                non_forfeit_wins += won
            ending = res['publicBehavior']['teams'][res['winner']]['end']
            route = 'forfeit' if is_forfeit else ('cups' if ending['cups'] >= 5 else 'morale')
            routes_all[route] += 1
            (routes_cand_win if won else routes_opp_win)[route] += 1

            behavior_map = res.get('heroBehavior') or {}
            for seat in cand_seats:
                hero = cfg['heroIds'][seat]
                rec = hero_stats.setdefault(hero, dict(games=0, wins=0, turns=0, refine_stones=0, refine_actions=0, cups_wins=0, morale_wins=0, root_actions=collections.Counter()))
                rec['games'] += 1
                rec['wins'] += won
                if won and route == 'cups':
                    rec['cups_wins'] += 1
                elif won and route == 'morale':
                    rec['morale_wins'] += 1
                b = behavior_map.get(str(seat), {})
                t = int(b.get('turns', 0))
                ref_stones = int(b.get('refineGem', 0)) + int(b.get('refineCrystal', 0))
                ref_actions = int((b.get('rootActions') or {}).get('refine', 0))
                rec['turns'] += t
                for field in ('refineOpportunities','refineActions','energySpentGem','energySpentCrystal','refinedStonesConverted'):
                    rec[field] = rec.get(field, 0) + b.get(field, 0)
                rec.setdefault('ultimateCasts', collections.Counter()).update(b.get('ultimateCasts', {}))
                rec['refine_stones'] += ref_stones
                rec['refine_actions'] += ref_actions
                total_turns += t
                total_refine_stones += ref_stones
                total_refine_actions += ref_actions
                rec['root_actions'].update(b.get('rootActions', {}))
        if pair_completed:
            hero_pairs.append(hero_pair)
            pair_clusters.append((pair_wins, pair_completed))
            pair_outcomes.append([int(configs[i]['seed']), int(pair_wins), int(pair_completed)])

    rng = random.Random(20261203)
    ci95 = None
    if pair_clusters:
        # Cluster bootstrap matching win_rate = sum(wins) / sum(completed) even under unilateral truncation.
        boot = []
        k = len(pair_clusters)
        for _ in range(2000):
            sample = rng.choices(pair_clusters, k=k)
            w = sum(x[0] for x in sample)
            c = sum(x[1] for x in sample)
            boot.append(w / c)
        boot.sort()
        ci95 = [round(boot[49], 4), round(boot[1949], 4)]

    hero_rates = {}
    for hero, rec in sorted(hero_stats.items()):
        hero_rates[hero] = dict(
            games=rec['games'],
            wins=rec['wins'],
            win_rate=round(rec['wins'] / rec['games'], 4) if rec['games'] else None,
            turns=rec['turns'],
            refine=rec['refine_stones'],
            refine_actions=rec['refine_actions'],
            **{k: rec[k] for k in ('refineOpportunities','refineActions','energySpentGem','energySpentCrystal','refinedStonesConverted','ultimateCasts')},
            cond_refine_rate=rec['refineActions']/rec['refineOpportunities'] if rec['refineOpportunities'] else None,
            R2U_conv=rec['refinedStonesConverted']/rec['refine_stones'] if rec['refine_stones'] else None,
            ult_casts_per_turn=sum(rec['ultimateCasts'].values())/rec['turns'] if rec['turns'] else None,
            refine_per_turn=round(rec['refine_stones'] / rec['turns'], 4) if rec['turns'] else 0.0,
            top_actions=dict(rec['root_actions'].most_common(5)),
        )

    rates_list = [v['win_rate'] for v in hero_rates.values() if v['win_rate'] is not None]
    ranked = sorted(((h, v['win_rate'], v['wins'], v['games'], v['refine_actions']) for h, v in hero_rates.items() if v['win_rate'] is not None),
                    key=lambda x: (-x[1], x[0]))
    zero_refine = [h for h, v in hero_rates.items() if v['refine'] == 0 and v['refine_actions'] == 0]
    active_refine = sorted(((h, v['refine'], v['refine_actions'], v['turns']) for h, v in hero_rates.items() if v['refine'] > 0 or v['refine_actions'] > 0), key=lambda x: -x[1])

    def route_ratios(counter, denom):
        return {k: dict(count=counter[k], rate=round(counter[k] / denom, 4) if denom else 0.0) for k in ('cups', 'morale', 'forfeit')}

    balance = None
    if rates_list:
        sorted_rates = sorted(rates_list)
        balance = dict(
            heroes_covered=len(rates_list),
            min=round(sorted_rates[0], 4),
            p10=round(sorted_rates[max(0, int(len(sorted_rates) * 0.1))], 4),
            median=round(statistics.median(sorted_rates), 4),
            mean=round(statistics.mean(sorted_rates), 4),
            p90=round(sorted_rates[min(len(sorted_rates) - 1, int(len(sorted_rates) * 0.9))], 4),
            max=round(sorted_rates[-1], 4),
            std=round(statistics.pstdev(sorted_rates), 4),
            spread=round(sorted_rates[-1] - sorted_rates[0], 4),
            adventurer=hero_rates.get('adventurer'),
            top10=[dict(hero=h, win_rate=wr, wins=w, games=g, refine=r) for h, wr, w, g, r in ranked[:10]],
            bottom10=[dict(hero=h, win_rate=wr, wins=w, games=g, refine=r) for h, wr, w, g, r in ranked[-10:]],
        )

    return dict(
        games=len(results),
        completed=completed,
        truncated=truncated,
        wins=wins,
        win_rate=round(wins / completed, 4) if completed else None,
        paired_seed_interval95=ci95,
        pair_outcomes=pair_outcomes,
        hero_pairs=hero_pairs,
        inability_forfeits=forfeits,
        non_forfeit_win_rate=round(non_forfeit_wins / non_forfeit_games, 4) if non_forfeit_games else None,
        victory_routes=dict(
            overall=route_ratios(routes_all, completed),
            candidate_wins=route_ratios(routes_cand_win, wins),
            opponent_wins=route_ratios(routes_opp_win, completed - wins),
        ),
        refine=dict(
            total_refine=total_refine_stones,
            total_refine_actions=total_refine_actions,
            total_turns=total_turns,
            refine_per_turn=round(total_refine_stones / total_turns, 4) if total_turns else 0.0,
            refine_actions_per_turn=round(total_refine_actions / total_turns, 4) if total_turns else 0.0,
            active_heroes=len(active_refine),
            zero_refine_heroes=len(zero_refine),
            total_heroes=len(hero_rates),
            top_refiners=[dict(hero=h, refine_stones=rs, refine_actions=ra, turns=t) for h, rs, ra, t in active_refine[:15]],
        ),
        hero_balance=balance,
        by_hero=hero_rates,
    )


def format_markdown(report):
    lines = [
        f"# V3.3 健康度评测报告 · {report['candidate']['label']}",
        '',
        f"- 菜单版本：`{report['menuVersion']}`；种子起点：`{report['seed_base']}`；配对数：`{report['pairs']}`（共 `{report['pairs'] * 2}` 局/对手）",
        f"- 候选身份：`{report['candidate']}`",
        '',
        '| 对手 | 胜率 (95% CI) | 全局合杯/士气 (己方胜局士气%) | 认负 | 提炼活跃英雄 | 提炼次/回合 (颗/回合) | 英雄胜率极差 (min–max, std) | 冒险家胜率 |',
        '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ]
    for opp_label, data in report['opponents'].items():
        vr = data['victory_routes']['overall']
        vr_win = data['victory_routes']['candidate_wins']
        ref = data['refine']
        bal = data['hero_balance'] or {}
        adv = bal.get('adventurer') or {}
        ci = data['paired_seed_interval95']
        ci_str = f"[{ci[0]:.3f}, {ci[1]:.3f}]" if ci else 'n/a'
        wr = f"{data['win_rate']:.3f}" if data['win_rate'] is not None else 'n/a'
        spread = f"{bal.get('spread', 0):.3f} ({bal.get('min', 0):.3f}–{bal.get('max', 0):.3f}, σ={bal.get('std', 0):.3f})"
        adv_wr = f"{adv.get('win_rate'):.3f}" if adv.get('win_rate') is not None else 'n/a'
        lines.append(
            f"| {opp_label} | {wr} {ci_str} | {vr['cups']['rate']:.1%}/{vr['morale']['rate']:.1%} ({vr_win['morale']['rate']:.1%}) | "
            f"{data['inability_forfeits']} | {ref['active_heroes']}/{ref['total_heroes']} | "
            f"{ref.get('refine_actions_per_turn', 0.0):.4f} ({ref['refine_per_turn']:.4f}) | {spread} | {adv_wr} |"
        )
    lines.append('')
    return '\n'.join(lines)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--candidate', required=True, help='unified:<ckpt> | champions:<dir> | teacher:<name> | handwritten-v3 | rule')
    parser.add_argument('--opponents', nargs='+', default=['handwritten-v3'], help='List of opponent specs (handwritten-v3, rule, self, unified:<ckpt>, champions:<dir>)')
    parser.add_argument('--pairs', type=int, default=210, help='Mirrored pairs (default 210 = 420 games, covering all 70 heroes x 6 seats)')
    parser.add_argument('--seed-base', type=int, default=1980000000, help='Untouched holdout seed base (strictly disjoint from all training/dev seeds <= 1.65e9)')
    parser.add_argument('--workers', type=int, default=24)
    parser.add_argument('--device', default='cuda')
    parser.add_argument('--temperature', type=float, default=0.0)
    parser.add_argument('--revision', default='v3.3-holdout-eval')
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--markdown', type=Path)
    args = parser.parse_args()

    if args.pairs < 1 or args.workers < 1:
        parser.error('pairs and workers must be positive')
    torch.set_num_threads(2)
    cand_spec = parse_spec(args.candidate, role='candidate')
    if cand_spec['kind'] == 'self':
        parser.error('Candidate cannot be "self"')
    assign_cache = {}
    cand_assign, cand_current = make_team_assigner(cand_spec, is_candidate=True, model_key='current', cache=assign_cache)
    model, vocab = cand_current if cand_current is not None else (None, None)

    started = time.perf_counter()
    report = dict(
        menuVersion=MENU_VERSION,
        revision=args.revision,
        seed_base=args.seed_base,
        pairs=args.pairs,
        temperature=args.temperature,
        device=args.device,
        candidate={k: str(v) if isinstance(v, Path) else v for k, v in cand_spec.items()},
        opponents={},
    )

    with GameRuntime() as runtime:
        for idx, opp_raw in enumerate(args.opponents):
            opp_spec = parse_spec(opp_raw, role='opponent')
            if opp_spec['kind'] == 'self':
                opp_label = 'self'
                opp_assign = cand_assign
                opp_meta = dict(report['candidate'], self_play=True)
            else:
                opp_label = opp_spec['label']
                if opp_label in report['opponents']:
                    opp_label = f'{opp_label}@{idx}'
                opp_assign, _ = make_team_assigner(opp_spec, is_candidate=False, model_key=f'opp{idx}', cache=assign_cache)
                opp_meta = {k: str(v) if isinstance(v, Path) else v for k, v in opp_spec.items()}
            configs, opp_models = build_mirrored_team_configs(
                pairs=args.pairs,
                seed_base=args.seed_base,
                revision=args.revision,
                roster_fn=roster,
                candidate_side_fn=cand_assign,
                opponent_side_fn=opp_assign,
                opponent_label=opp_label,
                menu_version=MENU_VERSION,
            )
            t0 = time.perf_counter()
            rollout = runtime.run(
                model, vocab, configs,
                workers=args.workers, device=args.device, models=opp_models,
                binary=True, evaluation_temperature=args.temperature,
            )
            summary = summarize_match(rollout['results'], configs)
            summary['opponent_identity'] = opp_meta
            summary['wall_seconds'] = round(time.perf_counter() - t0, 2)
            summary['games_per_second'] = round(rollout['stats']['games_per_second'], 2)
            summary['decisions_per_second'] = round(rollout['stats']['decisions_per_second'], 1)
            report['opponents'][opp_label] = summary
            print(json.dumps({opp_label: {k: summary[k] for k in ('completed', 'truncated', 'wins', 'win_rate', 'paired_seed_interval95', 'inability_forfeits', 'victory_routes', 'refine')}}, ensure_ascii=False), flush=True)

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

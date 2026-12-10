"""Harvest 70-hero x 6-layout self-play outcomes from a strong V3.6 policy for V_draft & BP training.

Produces:
  - val-rosters.jsonl: held-out rosters with high-repeat ground-truth winrates (calibration & AUC)
  - val-seating.jsonl: held-out 3v3 hero-sets x all 6 Red seat permutations x high repeats (seat delta accuracy)
  - train-shard-XX.jsonl: resumable training shards covering all 6 two-pair layouts with uniform random,
    contrastive seat-permutation pairs, and archetype-structured matchups.
"""
import argparse
import hashlib
import itertools
import json
import os
from pathlib import Path
import random
import subprocess
import sys
import time

import torch

HERE = Path(__file__).resolve().parent
SOURCE_ROOT = HERE.parent.parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

from model import EntityPolicy
from pool import GameRuntime

SEAT_LAYOUTS = [
    ('rbbrrb', ['red', 'blue', 'blue', 'red', 'red', 'blue']),  # 0: Standard CM
    ('rbrrbb', ['red', 'blue', 'red', 'red', 'blue', 'blue']),  # 1
    ('rbrbbr', ['red', 'blue', 'red', 'blue', 'blue', 'red']),  # 2
    ('rbbrbr', ['red', 'blue', 'blue', 'red', 'blue', 'red']),  # 3
    ('rrbbrb', ['red', 'red', 'blue', 'blue', 'red', 'blue']),  # 4
    ('rrbrbb', ['red', 'red', 'blue', 'red', 'blue', 'blue']),  # 5
]

# 40% standard CM (shared by CM play + both BP modes), 12% each for the other 5 two-pair layouts.
LAYOUT_WEIGHTS = [0.40, 0.12, 0.12, 0.12, 0.12, 0.12]


def load_hero_pool():
    out = subprocess.check_output(
        ['node', str(HERE / 'rosters.mjs')],
        cwd=str(SOURCE_ROOT),
        text=True,
    )
    data = json.loads(out)
    heroes = list(data['heroes'])
    assert len(heroes) >= 70, f'Expected >=70 starting heroes, got {len(heroes)}'
    return heroes


def load_archetypes(valid_heroes):
    valid = set(valid_heroes)
    raw = json.loads((HERE / 'archetypes.json').read_text())
    buckets = {
        name: [h for h in hs if h in valid]
        for name, hs in raw.get('archetypes', {}).items()
    }
    templates = raw.get('team_templates', [])
    matchups = raw.get('matchup_pairs', [])
    return buckets, templates, matchups


def sample_layout_idx(rng, weights=LAYOUT_WEIGHTS):
    r = rng.random()
    acc = 0.0
    for idx, w in enumerate(weights):
        acc += w
        if r <= acc:
            return idx
    return len(weights) - 1


def place_team_heroes(teams, red_heroes, blue_heroes):
    hero_ids = [None] * 6
    ri = bi = 0
    for seat, team in enumerate(teams):
        if team == 'red':
            hero_ids[seat] = red_heroes[ri]
            ri += 1
        else:
            hero_ids[seat] = blue_heroes[bi]
            bi += 1
    return hero_ids


def sample_archetype_roster(rng, heroes, teams, buckets, templates, matchups):
    if matchups and rng.random() < 0.65:
        t_red, t_blue = rng.choice(matchups)
        if rng.random() < 0.5:
            t_red, t_blue = t_blue, t_red
    else:
        t_red = rng.randrange(len(templates))
        t_blue = rng.randrange(len(templates))

    used = set()

    def draw_team(template_idx):
        picked = []
        for bucket_name in templates[template_idx]:
            pool = [h for h in buckets.get(bucket_name, ()) if h not in used]
            if not pool:
                pool = [h for h in heroes if h not in used]
            h = rng.choice(pool)
            used.add(h)
            picked.append(h)
        rng.shuffle(picked)
        return picked

    red_h = draw_team(t_red)
    blue_h = draw_team(t_blue)
    return place_team_heroes(teams, red_h, blue_h)


def roster_key(layout_idx, hero_ids):
    return (int(layout_idx), tuple(hero_ids))


def hero_set_key(layout_idx, teams, hero_ids):
    red_set = tuple(sorted(h for h, t in zip(hero_ids, teams) if t == 'red'))
    blue_set = tuple(sorted(h for h, t in zip(hero_ids, teams) if t == 'blue'))
    return (int(layout_idx), red_set, blue_set)


def _sample_six_with_focus(rng, heroes, focus_heroes=(), focus_prob=0.0):
    six = rng.sample(heroes, 6)
    if focus_heroes and focus_prob > 0 and rng.random() < focus_prob:
        fh = rng.choice(focus_heroes)
        if fh in heroes and fh not in six:
            six[rng.randrange(6)] = fh
    return six


def build_val_rosters(heroes, num_rosters, games_per_roster, base_seed=400_000_000, focus_heroes=(), focus_prob=0.0):
    rng = random.Random(202612071)
    specs = []
    forbidden_sets = set()
    # Half standard CM, half evenly across the other 5 layouts.
    cm_count = num_rosters // 2
    for rid in range(num_rosters):
        layout_idx = 0 if rid < cm_count else 1 + ((rid - cm_count) % 5)
        layout_id, teams = SEAT_LAYOUTS[layout_idx]
        while True:
            hero_ids = _sample_six_with_focus(rng, heroes, focus_heroes, focus_prob)
            sk = hero_set_key(layout_idx, teams, hero_ids)
            if sk not in forbidden_sets:
                forbidden_sets.add(sk)
                break
        for g in range(games_per_roster):
            specs.append({
                'split': 'val_rosters',
                'kind': 'val_roster',
                'groupId': rid,
                'permIdx': 0,
                'layoutIdx': layout_idx,
                'layoutId': layout_id,
                'teams': list(teams),
                'start': 0,
                'heroIds': list(hero_ids),
                'seed': base_seed + rid * 1000 + g,
            })
    return specs, forbidden_sets


def build_val_seating(heroes, num_groups, games_per_perm, forbidden_sets, base_seed=500_000_000, focus_heroes=(), focus_prob=0.0):
    rng = random.Random(202612072)
    specs = []
    cm_count = max(1, int(round(num_groups * 0.6)))
    for gid in range(num_groups):
        layout_idx = 0 if gid < cm_count else 1 + ((gid - cm_count) % 5)
        layout_id, teams = SEAT_LAYOUTS[layout_idx]
        while True:
            six = _sample_six_with_focus(rng, heroes, focus_heroes, focus_prob)
            red_base = six[:3]
            blue_base = six[3:]
            candidate = place_team_heroes(teams, red_base, blue_base)
            sk = hero_set_key(layout_idx, teams, candidate)
            if sk not in forbidden_sets:
                forbidden_sets.add(sk)
                break
        for perm_idx, red_perm in enumerate(itertools.permutations(red_base)):
            hero_ids = place_team_heroes(teams, list(red_perm), blue_base)
            for g in range(games_per_perm):
                specs.append({
                    'split': 'val_seating',
                    'kind': 'val_seating',
                    'groupId': gid,
                    'permIdx': perm_idx,
                    'layoutIdx': layout_idx,
                    'layoutId': layout_id,
                    'teams': list(teams),
                    'start': 0,
                    'heroIds': hero_ids,
                    'seed': base_seed + gid * 10000 + perm_idx * 1000 + g,
                })
    return specs


def build_train_shard(
    shard_idx,
    shard_games,
    heroes,
    buckets,
    templates,
    matchups,
    forbidden_sets,
    base_seed=300_000_000,
    focus_heroes=(),
    focus_boost=0.0,
):
    rng = random.Random(202612100 + shard_idx * 7919)
    specs = []
    n_seat_pairs = int(round(shard_games * 0.20)) // 2
    n_archetype = int(round(shard_games * 0.10))
    n_uniform = shard_games - 2 * n_seat_pairs - n_archetype
    seed_cursor = base_seed + shard_idx * 1_000_000

    def next_valid(fn, layout_idx):
        _, teams = SEAT_LAYOUTS[layout_idx]
        for _ in range(32):
            h = fn(teams)
            if hero_set_key(layout_idx, teams, h) not in forbidden_sets:
                return h
        return h

    for _ in range(n_uniform):
        layout_idx = sample_layout_idx(rng)
        layout_id, teams = SEAT_LAYOUTS[layout_idx]
        hero_ids = next_valid(lambda _t: _sample_six_with_focus(rng, heroes, focus_heroes, focus_boost), layout_idx)
        seed_cursor += 1
        specs.append({
            'split': 'train',
            'kind': 'uniform',
            'groupId': None,
            'permIdx': None,
            'layoutIdx': layout_idx,
            'layoutId': layout_id,
            'teams': list(teams),
            'start': 0,
            'heroIds': hero_ids,
            'seed': seed_cursor,
        })

    for pid in range(n_seat_pairs):
        layout_idx = sample_layout_idx(rng)
        layout_id, teams = SEAT_LAYOUTS[layout_idx]
        hero_a = next_valid(lambda _t: _sample_six_with_focus(rng, heroes, focus_heroes, focus_boost), layout_idx)
        # Randomly permute one side's 3 seats to create a contrastive seating pair on the exact same 6 heroes.
        permute_team = 'red' if (pid % 2 == 0) else 'blue'
        side_seats = [s for s, t in enumerate(teams) if t == permute_team]
        orig_side = [hero_a[s] for s in side_seats]
        perms = [list(p) for p in itertools.permutations(orig_side) if list(p) != orig_side]
        new_side = rng.choice(perms)
        hero_b = list(hero_a)
        for s, h in zip(side_seats, new_side):
            hero_b[s] = h
        pair_key = shard_idx * 100_000 + pid
        seed_cursor += 1
        seed_a = seed_cursor
        seed_cursor += 1
        seed_b = seed_cursor
        for sub_idx, (h_ids, s_val) in enumerate(((hero_a, seed_a), (hero_b, seed_b))):
            specs.append({
                'split': 'train',
                'kind': f'seat_pair_{permute_team}',
                'groupId': pair_key,
                'permIdx': sub_idx,
                'layoutIdx': layout_idx,
                'layoutId': layout_id,
                'teams': list(teams),
                'start': 0,
                'heroIds': h_ids,
                'seed': s_val,
            })

    for _ in range(n_archetype):
        layout_idx = sample_layout_idx(rng)
        layout_id, teams = SEAT_LAYOUTS[layout_idx]
        hero_ids = next_valid(
            lambda t: sample_archetype_roster(rng, heroes, t, buckets, templates, matchups),
            layout_idx,
        )
        seed_cursor += 1
        specs.append({
            'split': 'train',
            'kind': 'archetype',
            'groupId': None,
            'permIdx': None,
            'layoutIdx': layout_idx,
            'layoutId': layout_id,
            'teams': list(teams),
            'start': 0,
            'heroIds': hero_ids,
            'seed': seed_cursor,
        })

    rng.shuffle(specs)
    return specs


def make_runtime_jobs(specs, revision):
    return [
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
        for sp in specs
    ]


def run_specs_to_jsonl(rt, model, vocab, revision, specs, out_path, *, workers, device, batch_wait_ms, chunk_size):
    out_path = Path(out_path)
    if out_path.exists():
        lines = sum(1 for _ in out_path.open('rb'))
        print(f'[skip] {out_path.name} already exists ({lines} records)', flush=True)
        return {'records': lines, 'failed': 0, 'seconds': 0.0}

    tmp_path = out_path.with_suffix(out_path.suffix + '.tmp')
    t0 = time.perf_counter()
    written = 0
    failed = 0
    red_wins = 0
    turns_sum = 0

    with tmp_path.open('w', encoding='utf-8') as f:
        for offset in range(0, len(specs), chunk_size):
            sub_specs = specs[offset:offset + chunk_size]
            jobs = make_runtime_jobs(sub_specs, revision)
            out = rt.run(
                model,
                vocab,
                jobs,
                workers=min(workers, len(jobs)),
                device=device,
                models={},
                binary=True,
                batch_wait_ms=batch_wait_ms,
            )
            for sp, res in zip(sub_specs, out['results']):
                if res is None or res.get('failed') or not res.get('terminated') or res.get('winner') not in ('red', 'blue'):
                    failed += 1
                    continue
                pb_teams = (res.get('publicBehavior') or {}).get('teams') or {}
                red_end = (pb_teams.get('red') or {}).get('end') or {}
                blue_end = (pb_teams.get('blue') or {}).get('end') or {}
                winner = res['winner']
                red_win = 1 if winner == 'red' else 0
                red_m = int(red_end.get('morale', 0))
                blue_m = int(blue_end.get('morale', 0))
                red_c = int(red_end.get('cups', 0))
                blue_c = int(blue_end.get('cups', 0))
                if winner == 'red':
                    finish = 'cups' if red_c >= 5 else 'morale'
                else:
                    finish = 'cups' if blue_c >= 5 else 'morale'
                rec = {
                    'split': sp['split'],
                    'kind': sp['kind'],
                    'groupId': sp['groupId'],
                    'permIdx': sp['permIdx'],
                    'layoutIdx': sp['layoutIdx'],
                    'layoutId': sp['layoutId'],
                    'teams': sp['teams'],
                    'start': sp['start'],
                    'seed': sp['seed'],
                    'heroIds': sp['heroIds'],
                    'winner': winner,
                    'redWin': red_win,
                    'turns': int(res.get('turns', 0)),
                    'redMorale': red_m,
                    'blueMorale': blue_m,
                    'redCups': red_c,
                    'blueCups': blue_c,
                    'finish': finish,
                }
                f.write(json.dumps(rec, separators=(',', ':')) + '\n')
                written += 1
                red_wins += red_win
                turns_sum += rec['turns']
            f.flush()
            elapsed = time.perf_counter() - t0
            done = offset + len(sub_specs)
            rate = done / max(elapsed, 1e-6)
            eta = (len(specs) - done) / max(rate, 1e-6)
            print(
                f'[{out_path.name}] {done}/{len(specs)} ok={written} fail={failed} '
                f'redWR={red_wins / max(written, 1):.3f} avgTurns={turns_sum / max(written, 1):.1f} '
                f'rate={rate:.1f} g/s eta={eta / 60:.1f}m',
                flush=True,
            )

    os.replace(tmp_path, out_path)
    elapsed = time.perf_counter() - t0
    return {
        'records': written,
        'failed': failed,
        'redWinRate': round(red_wins / max(written, 1), 4),
        'avgTurns': round(turns_sum / max(written, 1), 2),
        'seconds': round(elapsed, 1),
        'gamesPerSec': round(written / max(elapsed, 1e-6), 2),
    }


def sha256_file(path):
    h = hashlib.sha256()
    with Path(path).open('rb') as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--checkpoint', required=True)
    ap.add_argument('--out-dir', required=True)
    ap.add_argument('--workers', type=int, default=48)
    ap.add_argument('--device', default='cuda')
    ap.add_argument('--batch-wait-ms', type=float, default=2.0)
    ap.add_argument('--chunk-size', type=int, default=1000)
    ap.add_argument('--val-rosters', type=int, default=200)
    ap.add_argument('--val-games-per-roster', type=int, default=40)
    ap.add_argument('--val-seating', type=int, default=40)
    ap.add_argument('--val-seating-games', type=int, default=40)
    ap.add_argument('--train-games', type=int, default=100000)
    ap.add_argument('--shard-games', type=int, default=10000)
    ap.add_argument('--focus-heroes', type=str, default='', help='Comma-separated heroes to oversample')
    ap.add_argument('--focus-boost', type=float, default=0.0, help='Fraction of train games forced to include a focus hero')
    ap.add_argument('--val-focus-prob', type=float, default=0.0, help='Fraction of val rosters/seating groups forced to include a focus hero')
    ap.add_argument('--seed-offset', type=int, default=0, help='Optional seed offset for fresh incremental harvests')
    args = ap.parse_args()

    focus_heroes = tuple(h.strip() for h in args.focus_heroes.split(',') if h.strip())

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    heroes = load_hero_pool()
    buckets, templates, matchups = load_archetypes(heroes)

    ckpt_path = Path(args.checkpoint)
    ckpt_sha = sha256_file(ckpt_path)
    ckpt = torch.load(ckpt_path, map_location='cpu', weights_only=False)
    model, vocab = EntityPolicy.restore(ckpt)
    model.eval().to(args.device)
    revision = ckpt.get('revision', ckpt_path.stem)

    meta = {
        'checkpoint': str(ckpt_path),
        'checkpointSha256': ckpt_sha,
        'revision': revision,
        'heroPool': heroes,
        'seatLayouts': [{'idx': i, 'id': lid, 'teams': t} for i, (lid, t) in enumerate(SEAT_LAYOUTS)],
        'layoutWeights': LAYOUT_WEIGHTS,
        'config': vars(args),
        'startedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
    }
    (out_dir / 'manifest.json').write_text(json.dumps(meta, indent=2))
    print(f'[harvest_vdraft] model={revision} sha={ckpt_sha[:12]} device={args.device} workers={args.workers}', flush=True)

    val_roster_specs, forbidden_sets = build_val_rosters(
        heroes, args.val_rosters, args.val_games_per_roster,
        base_seed=400_000_000 + args.seed_offset, focus_heroes=focus_heroes, focus_prob=args.val_focus_prob,
    )
    val_seating_specs = build_val_seating(
        heroes, args.val_seating, args.val_seating_games, forbidden_sets,
        base_seed=500_000_000 + args.seed_offset, focus_heroes=focus_heroes, focus_prob=args.val_focus_prob,
    )

    summary = {'val_rosters': None, 'val_seating': None, 'train_shards': []}

    with GameRuntime() as rt:
        if val_roster_specs:
            summary['val_rosters'] = run_specs_to_jsonl(
                rt, model, vocab, revision, val_roster_specs, out_dir / 'val-rosters.jsonl',
                workers=args.workers, device=args.device, batch_wait_ms=args.batch_wait_ms, chunk_size=args.chunk_size,
            )
        if val_seating_specs:
            summary['val_seating'] = run_specs_to_jsonl(
                rt, model, vocab, revision, val_seating_specs, out_dir / 'val-seating.jsonl',
                workers=args.workers, device=args.device, batch_wait_ms=args.batch_wait_ms, chunk_size=args.chunk_size,
            )

        num_shards = (args.train_games + args.shard_games - 1) // args.shard_games
        remaining = args.train_games
        for shard_idx in range(num_shards):
            count = min(args.shard_games, remaining)
            remaining -= count
            shard_specs = build_train_shard(
                shard_idx, count, heroes, buckets, templates, matchups, forbidden_sets,
                base_seed=300_000_000 + args.seed_offset,
                focus_heroes=focus_heroes, focus_boost=args.focus_boost,
            )
            stats = run_specs_to_jsonl(
                rt, model, vocab, revision, shard_specs, out_dir / f'train-shard-{shard_idx:02d}.jsonl',
                workers=args.workers, device=args.device, batch_wait_ms=args.batch_wait_ms, chunk_size=args.chunk_size,
            )
            summary['train_shards'].append({'shard': shard_idx, **stats})
            (out_dir / 'summary.json').write_text(json.dumps(summary, indent=2))

    summary['finishedAt'] = time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
    (out_dir / 'summary.json').write_text(json.dumps(summary, indent=2))
    print(f'[harvest_vdraft] DONE! summary -> {out_dir / "summary.json"}', flush=True)


if __name__ == '__main__':
    main()

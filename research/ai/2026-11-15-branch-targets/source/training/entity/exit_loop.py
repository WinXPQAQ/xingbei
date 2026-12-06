"""Continuous Resumable Multi-Generation Expert Iteration (ExIt) Orchestrator.

Runs unattended under traffic-guard-v33.py to compound 70-hero strength across generations:
  1. Frozen-Actor Critic + Belief Co-Evolution (6 rounds, 1,536 games) on current champion.
  2. Sharded Resumable H=12 + V_priv Belief-Guided Search Harvest (6 x 100g = 600g/gen)
     on strictly fresh disjoint seeds (including 25% curated hard-synergy trios).
  3. Multi-Candidate KL-Anchored Distillation (tight / med / peak) with belief preservation.
  4. Strictly Independent Dev Promotion Gate (seed_base=1920000000, 300g/opp) — Holdout
     (1980000000) and Synergy (1990000000) are NEVER used for model selection.
  5. Blind Holdout (420g/opp) + Curated Synergy logging for every promoted champion.
  6. Automatic shard pruning so /tmp stays bounded across dozens of generations.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path
import shutil
import subprocess
import sys
import time

HARVEST_LOOP_BASE = 1410000000
CRITIC_SYNC_BASE = 1500000000
ANCHOR_LOOP_BASE = 1600000000
DEV_GATE_SEED_BASE = 1920000000
HOLDOUT_SEED_BASE = 1980000000
SYNERGY_SEED_BASE = 1990000000

TOP3_KEYS_PREFIX = ('handwritten-v3', 'champions:', 'unified:round-000080#b1522372')


def sha256_file(path):
    h = hashlib.sha256()
    with Path(path).open('rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def atomic_write_json(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + '.tmp')
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n')
    tmp.replace(path)


def extract_eval_metrics(report_path, champ_sha=None):
    """Extract objective summary metrics from an eval_health.py JSON report."""
    d = json.loads(Path(report_path).read_text())
    opps = d['opponents']
    vs_champ = None
    ext_wrs = []
    top3_hero = {}
    by_opp = {}
    for k, m in opps.items():
        if k == 'self':
            continue
        wr = float(m['win_rate'])
        by_opp[k] = wr
        if champ_sha and f'#{champ_sha[:8]}' in k:
            vs_champ = wr
        else:
            ext_wrs.append(wr)
        if k == 'handwritten-v3' or k.startswith('champions:') or '#b1522372' in k:
            for h, row in (m.get('by_hero') or {}).items():
                top3_hero.setdefault(h, []).append(float(row['win_rate']))
    hero_avgs = {h: sum(v) / len(v) for h, v in top3_hero.items()} if top3_hero else {}
    top3_mean = sum(hero_avgs.values()) / len(hero_avgs) if hero_avgs else 0.0
    below50 = sum(1 for v in hero_avgs.values() if v < 0.5)
    worst_hero = min(hero_avgs.values()) if hero_avgs else 0.0
    ext_avg = sum(ext_wrs) / len(ext_wrs) if ext_wrs else 0.0
    return dict(
        vs_champ=round(vs_champ, 4) if vs_champ is not None else None,
        ext_avg=round(ext_avg, 4),
        top3_mean=round(top3_mean, 4),
        below50=int(below50),
        worst_hero=round(worst_hero, 4),
        by_opp={k: round(v, 4) for k, v in by_opp.items()},
    )


def decide_promotion(candidates_metrics, champ_dev_metrics):
    """Zero-regression independent Dev promotion gate. Returns (best_tag, best_metrics, reason) or (None, None, reason)."""
    champ_ext = float(champ_dev_metrics['ext_avg'])
    eligible = []
    rejected = {}
    for tag, m in candidates_metrics.items():
        vs_c = m.get('vs_champ')
        if vs_c is None:
            rejected[tag] = 'missing_vs_champ'
            continue
        if vs_c < 0.495:
            rejected[tag] = f'vs_champ={vs_c:.4f}<0.495'
            continue
        if m['below50'] > 0:
            rejected[tag] = f'below50={m["below50"]}>0'
            continue
        if m['worst_hero'] < 0.50:
            rejected[tag] = f'worst_hero={m["worst_hero"]:.4f}<0.50'
            continue
        ext_gain = m['ext_avg'] - champ_ext
        if not (ext_gain >= 0.002 or (vs_c >= 0.515 and ext_gain >= -0.002)):
            rejected[tag] = f'no_gain(vs_c={vs_c:.4f},ext_d={ext_gain:+.4f})'
            continue
        score = 0.45 * vs_c + 0.55 * m['ext_avg']
        eligible.append((score, tag, m))
    if not eligible:
        return None, None, f'no_candidate_passed({rejected})'
    eligible.sort(reverse=True)
    score, best_tag, best_m = eligible[0]
    return best_tag, best_m, f'promoted(score={score:.4f},vs_c={best_m["vs_champ"]:.4f},ext={best_m["ext_avg"]:.4f},champ_ext={champ_ext:.4f})'


def seed_for_gen_shard(gen, shard):
    seed = HARVEST_LOOP_BASE + gen * 1_000_000 + shard * 10_000
    assert abs(seed - HOLDOUT_SEED_BASE) >= 10_000_000
    assert abs(seed - SYNERGY_SEED_BASE) >= 10_000_000
    assert abs(seed - DEV_GATE_SEED_BASE) >= 10_000_000
    return seed


def run_cmd(cmd, cwd):
    print('[exit-loop] RUN:', ' '.join(str(c) for c in cmd), flush=True)
    subprocess.run([str(c) for c in cmd], cwd=str(cwd), check=True)


def check_pause(work_dir):
    if (work_dir / 'PAUSE').exists():
        print(f'[exit-loop] PAUSE file detected at {work_dir / "PAUSE"}; exiting cleanly.', flush=True)
        return True
    return False


def append_leaderboard(work_dir, entry):
    jl = work_dir / 'leaderboard.jsonl'
    with jl.open('a') as f:
        f.write(json.dumps(entry, ensure_ascii=False) + '\n')
    md = work_dir / 'leaderboard.md'
    if not md.exists():
        md.write_text(
            '# V3.6 持续专家迭代（ExIt）自动排行榜\n\n'
            '| Gen | 状态 | 模型标签 | Dev vs 上代 | Dev 外战均胜 | Holdout HW / V3.1 / V3-R80 / v7 / v8 | 70英雄均值(最弱) | Burst / Angel / Elem |\n'
            '| --- | --- | --- | --- | --- | --- | --- | --- |\n'
        )
    ho = entry.get('holdout') or {}
    syn = entry.get('synergy') or {}
    by_o = ho.get('by_opp') or {}
    def g_opp(needle):
        for k, v in by_o.items():
            if needle in k:
                return f'{v*100:.1f}%'
        return '—'
    ho_str = f"{g_opp('handwritten-v3')} / {g_opp('champions:')} / {g_opp('#b1522372')} / {g_opp('#343a8ebe')} / {g_opp('#5ce2dd6c')}" if by_o else '—'
    h70 = f"{ho['top3_mean']*100:.1f}% ({ho['worst_hero']*100:.1f}%)" if ho else '—'
    syn_str = (
        f"{syn.get('burst_trio_vs_econ', 0)*100:.1f}% / {syn.get('angel_rush_vs_econ', 0)*100:.1f}% / {syn.get('elem_control_vs_econ', 0)*100:.1f}%"
        if syn else '—'
    )
    dm = entry.get('dev_metrics') or {}
    vs_c = f"{dm['vs_champ']*100:.1f}%" if dm.get('vs_champ') is not None else 'base'
    dev_ext = f"{dm['ext_avg']*100:.1f}%" if dm.get('ext_avg') is not None else '—'
    line = f"| G{entry['gen']:02d} | {entry['status']} | `{entry['label']}` | {vs_c} | {dev_ext} | {ho_str} | {h70} | {syn_str} |\n"
    with md.open('a') as f:
        f.write(line)


def prune_old_shards(work_dir, current_gen, keep_gens=2):
    cutoff = current_gen - keep_gens
    for gdir in sorted(work_dir.glob('gen-*')):
        try:
            gnum = int(gdir.name.split('-')[1])
        except (IndexError, ValueError):
            continue
        if gnum <= cutoff:
            for pt in gdir.glob('targets-shard-*.pt'):
                pt.unlink(missing_ok=True)
            sync_dir = gdir / 'critic-sync'
            if sync_dir.exists():
                for rpt in sync_dir.glob('round-*.pt'):
                    if rpt.name != 'round-000006.pt':
                        rpt.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--work-dir', type=Path, required=True)
    parser.add_argument('--initial-champion', type=Path, required=True)
    parser.add_argument('--v31-pool', type=Path, required=True)
    parser.add_argument('--v3-r80', type=Path, required=True)
    parser.add_argument('--v6-r160', type=Path, required=True)
    parser.add_argument('--v7-r160', type=Path, required=True)
    parser.add_argument('--v8-r160', type=Path, required=True)
    parser.add_argument('--morale-opp', type=Path, required=True)
    parser.add_argument('--cup-opp', type=Path, required=True)
    parser.add_argument('--shards-per-gen', type=int, default=6, help='Shards per generation (each shard = 2*shard_pairs games)')
    parser.add_argument('--shard-pairs', type=int, default=50, help='Mirrored pairs per shard (50 = 100 games)')
    parser.add_argument('--curated-fraction', type=float, default=0.25)
    parser.add_argument('--samples', type=int, default=20)
    parser.add_argument('--horizon', type=int, default=12)
    parser.add_argument('--dev-pairs', type=int, default=150, help='Dev promotion gate pairs (150 = 300g/opp)')
    parser.add_argument('--holdout-pairs', type=int, default=210, help='Blind Holdout pairs (210 = 420g/opp)')
    parser.add_argument('--max-generations', type=int, default=25)
    parser.add_argument('--workers', type=int, default=48)
    parser.add_argument('--device', default='cuda')
    args = parser.parse_args()

    src_root = Path(__file__).resolve().parents[2]
    ent_dir = src_root / 'training/entity'
    work_dir = args.work_dir.resolve()
    work_dir.mkdir(parents=True, exist_ok=True)
    state_path = work_dir / 'state.json'

    if state_path.exists():
        state = json.loads(state_path.read_text())
    else:
        g1_dir = work_dir / 'gen-0001'
        g1_dir.mkdir(parents=True, exist_ok=True)
        g1_ckpt = g1_dir / 'champion.pt'
        shutil.copy2(args.initial_champion, g1_ckpt)
        g1_sha = sha256_file(g1_ckpt)
        state = dict(
            next_gen=2,
            champion_gen=1,
            champion_path=str(g1_ckpt),
            champion_sha=g1_sha,
            champion_label=f'gen01-c4#{g1_sha[:8]}',
            champion_dev_metrics=None,
            unpromoted_shard_dirs=[],
            total_harvested_games=300,
        )
        atomic_write_json(state_path, state)

    # Ensure baseline champion has Dev Gate metrics measured on independent 1920000000 seed set.
    if state.get('champion_dev_metrics') is None:
        base_dev_json = work_dir / 'gen-0001' / 'dev-baseline.json'
        if not base_dev_json.exists():
            run_cmd([
                sys.executable, ent_dir / 'eval_health.py',
                '--candidate', f"unified:{state['champion_path']}",
                '--opponents',
                'handwritten-v3', f'champions:{args.v31_pool}', f'unified:{args.v3_r80}',
                f'unified:{args.v7_r160}', f'unified:{args.v8_r160}',
                '--pairs', args.dev_pairs, '--seed-base', DEV_GATE_SEED_BASE,
                '--workers', args.workers, '--device', args.device,
                '--output', base_dev_json,
                '--markdown', base_dev_json.with_suffix('.md'),
            ], src_root)
        m_base = extract_eval_metrics(base_dev_json)
        state['champion_dev_metrics'] = m_base
        atomic_write_json(state_path, state)
        append_leaderboard(work_dir, dict(
            gen=1, status='baseline', label=state['champion_label'],
            sha256=state['champion_sha'], dev_metrics=m_base,
            time=time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
        ))

    while state['next_gen'] <= args.max_generations:
        if check_pause(work_dir):
            return 0
        gen = int(state['next_gen'])
        gdir = work_dir / f'gen-{gen:04d}'
        gdir.mkdir(parents=True, exist_ok=True)
        champ_path = Path(state['champion_path'])
        champ_sha = state['champion_sha']
        print(f'\n[exit-loop] ========== GENERATION {gen:02d} (champion={state["champion_label"]}) ==========', flush=True)

        # Step A: Frozen-Actor Critic + Belief Co-Evolution (6 rounds = 1,536 games, Actor 100% frozen).
        sync_dir = gdir / 'critic-sync'
        synced_ckpt = sync_dir / 'round-000006.pt'
        if not Path(str(synced_ckpt) + '.json').exists():
            run_cmd([
                sys.executable, ent_dir / 'run-v33.py', sync_dir,
                '--initial', champ_path,
                '--mode', 'main', '--legacy-guard', '--rule-variant', 'standard',
                '--privileged-critic', '--belief-loss-weight', '0.05',
                '--critic-warmup-rounds', '6', '--total-rounds', '6',
                '--critic-updates', '64', '--eval-every', '999',
                '--morale-opponent', args.morale_opp,
                '--cup-opponent', args.cup_opp,
                '--v31-champions', args.v31_pool,
                '--morale-schedule', '1:0.0', '--entropy-schedule', '1:0.0',
                '--synergy-mix', '0.55',
                '--actor-lr', '3e-4', '--critic-lr', '1e-4',
                '--games', '256', '--workers', args.workers, '--batch', '256', '--epochs', '2',
                '--seed-base', CRITIC_SYNC_BASE + gen * 500_000,
                '--dev-seed-base', '1800000000',
                '--device', args.device, '--revision', f'v3.6-exit-g{gen:02d}-sync',
            ], src_root)

        # Step B: Sharded Resumable H=12 + V_priv Belief-Guided Search Harvest.
        shard_paths = []
        for s in range(args.shards_per_gen):
            if check_pause(work_dir):
                return 0
            spath = gdir / f'targets-shard-{s:02d}.pt'
            if not spath.exists():
                run_cmd([
                    sys.executable, ent_dir / 'search_v36.py',
                    '--candidate', f'unified:{synced_ckpt}',
                    '--suite', 'harvest',
                    '--pairs', args.shard_pairs,
                    '--synergy-fraction', '0.50',
                    '--curated-fraction', str(args.curated_fraction),
                    '--seed-base', seed_for_gen_shard(gen, s),
                    '--belief-mode', 'model',
                    '--rollout-horizon', args.horizon,
                    '--rollout-value-mode', 'priv',
                    '--samples', args.samples,
                    '--max-top1-prob', '0.84', '--min-cand-prob', '0.05', '--top-k', '3',
                    '--margin', '0.075', '--z', '1.75', '--max-nodes-per-game', '36',
                    '--workers', args.workers, '--device', args.device,
                    '--revision', f'v3.6-exit-g{gen:02d}-s{s:02d}',
                    '--save-targets', spath,
                    '--output', gdir / f'harvest-shard-{s:02d}.json',
                    '--markdown', gdir / f'harvest-shard-{s:02d}.md',
                ], src_root)
            shard_paths.append(spath)

        # If previous generation didn't promote, pool its shards with this generation (up to 1,200g!).
        pooled_targets = []
        for prev_dir in state.get('unpromoted_shard_dirs', [])[-1:]:
            pooled_targets.extend(sorted(Path(prev_dir).glob('targets-shard-*.pt')))
        pooled_targets.extend(shard_paths)
        print(f'[exit-loop] Gen {gen:02d} distilling from {len(pooled_targets)} shards ({len(pooled_targets)*args.shard_pairs*2} games)', flush=True)

        # Step C: Multi-Candidate KL-Anchored Distillation (tight / med / peak).
        cand_specs = [
            ('tight', dict(ov='0.50', sel='balanced', steps='350', lr='1.5e-5', klw='2.2', maxkl='0.012')),
            ('med',   dict(ov='0.55', sel='balanced', steps='400', lr='1.5e-5', klw='1.6', maxkl='0.025')),
            ('peak',  dict(ov='0.65', sel='overall',  steps='400', lr='1.5e-5', klw='2.8', maxkl='0.020')),
        ]
        cand_paths = {}
        for tag, cfg in cand_specs:
            if check_pause(work_dir):
                return 0
            out_pt = gdir / f'cand-{tag}.pt'
            if not Path(str(out_pt) + '.json').exists():
                run_cmd([
                    sys.executable, ent_dir / 'distill_search.py',
                    '--checkpoint', synced_ckpt,
                    '--targets', *pooled_targets,
                    '--output', out_pt,
                    '--anchor-games', '200',
                    '--anchor-seed-base', ANCHOR_LOOP_BASE + gen * 100_000,
                    '--steps', cfg['steps'], '--batch-size', '64', '--anchor-batch', '128',
                    '--lr', cfg['lr'], '--anchor-kl-weight', cfg['klw'], '--belief-kl-weight', '0.5',
                    '--skill-kl-mult', '2.0', '--max-anchor-kl', cfg['maxkl'],
                    '--override-fraction', cfg['ov'], '--select-by', cfg['sel'],
                    '--eval-every', '25', '--workers', args.workers, '--device', args.device,
                ], src_root)
            meta = json.loads(Path(str(out_pt) + '.json').read_text())
            if meta['best']['step'] > 0:
                cand_paths[tag] = out_pt
            else:
                print(f'[exit-loop] Gen {gen:02d} cand-{tag} stayed at step=0; skipping Dev eval.', flush=True)

        # Step D: Strictly Independent Dev Promotion Gate (1920000000, never touches Holdout!).
        dev_metrics_by_tag = {}
        for tag, cpath in cand_paths.items():
            if check_pause(work_dir):
                return 0
            dev_json = gdir / f'dev-{tag}.json'
            if not dev_json.exists():
                run_cmd([
                    sys.executable, ent_dir / 'eval_health.py',
                    '--candidate', f'unified:{cpath}',
                    '--opponents',
                    f'unified:{champ_path}',
                    'handwritten-v3', f'champions:{args.v31_pool}', f'unified:{args.v3_r80}',
                    f'unified:{args.v7_r160}', f'unified:{args.v8_r160}',
                    '--pairs', args.dev_pairs, '--seed-base', DEV_GATE_SEED_BASE,
                    '--workers', args.workers, '--device', args.device,
                    '--output', dev_json, '--markdown', dev_json.with_suffix('.md'),
                ], src_root)
            dev_metrics_by_tag[tag] = extract_eval_metrics(dev_json, champ_sha=champ_sha)
            print(f'[exit-loop] Gen {gen:02d} Dev({tag}): {dev_metrics_by_tag[tag]}', flush=True)

        best_tag, best_dev, reason = decide_promotion(dev_metrics_by_tag, state['champion_dev_metrics'])
        print(f'[exit-loop] Gen {gen:02d} GATE DECISION: {best_tag} | {reason}', flush=True)

        state['total_harvested_games'] = int(state.get('total_harvested_games', 0)) + args.shards_per_gen * args.shard_pairs * 2

        if best_tag is not None:
            new_champ = gdir / 'champion.pt'
            shutil.copy2(cand_paths[best_tag], new_champ)
            new_sha = sha256_file(new_champ)
            new_label = f'gen{gen:02d}-{best_tag}#{new_sha[:8]}'

            # Step E: True Untouched Blind Holdout (420g/opp) + Curated Synergy Logging!
            ho_json = gdir / 'holdout-champion.json'
            if not ho_json.exists():
                run_cmd([
                    sys.executable, ent_dir / 'eval_health.py',
                    '--candidate', f'unified:{new_champ}',
                    '--opponents',
                    'handwritten-v3', f'champions:{args.v31_pool}', f'unified:{args.v3_r80}',
                    f'unified:{args.v6_r160}', f'unified:{args.v7_r160}', f'unified:{args.v8_r160}',
                    f'unified:{champ_path}', 'self',
                    '--pairs', args.holdout_pairs, '--seed-base', HOLDOUT_SEED_BASE,
                    '--workers', args.workers, '--device', args.device,
                    '--output', ho_json, '--markdown', ho_json.with_suffix('.md'),
                ], src_root)
            syn_json = gdir / 'synergy-champion.json'
            if not syn_json.exists():
                run_cmd([
                    sys.executable, ent_dir / 'eval_synergy.py',
                    '--candidate', f'unified:{new_champ}',
                    '--econ-opponent', f'unified:{args.v3_r80}',
                    '--pairs', '20', '--probe-games', '42', '--seed-base', SYNERGY_SEED_BASE,
                    '--workers', args.workers, '--device', args.device,
                    '--output', syn_json, '--markdown', syn_json.with_suffix('.md'),
                ], src_root)

            ho_metrics = extract_eval_metrics(ho_json, champ_sha=champ_sha)
            syn_data = json.loads(syn_json.read_text())
            syn_summary = {k: round(float(v['win_rate']), 4) for k, v in (syn_data.get('matchups') or {}).items()}

            state.update(
                champion_gen=gen,
                champion_path=str(new_champ),
                champion_sha=new_sha,
                champion_label=new_label,
                champion_dev_metrics=best_dev,
                unpromoted_shard_dirs=[],
            )
            append_leaderboard(work_dir, dict(
                gen=gen, status='PROMOTED', label=new_label, sha256=new_sha,
                reason=reason, dev_metrics=best_dev, holdout=ho_metrics, synergy=syn_summary,
                time=time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
            ))
        else:
            unp = list(state.get('unpromoted_shard_dirs', []))
            unp.append(str(gdir))
            state['unpromoted_shard_dirs'] = unp[-2:]
            append_leaderboard(work_dir, dict(
                gen=gen, status='held', label=state['champion_label'], sha256=champ_sha,
                reason=reason, dev_metrics=best_dev or state['champion_dev_metrics'],
                candidates=dev_metrics_by_tag,
                time=time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
            ))

        state['next_gen'] = gen + 1
        atomic_write_json(state_path, state)
        prune_old_shards(work_dir, gen, keep_gens=2)

    print(f'[exit-loop] Reached max_generations={args.max_generations}. Final champion: {state["champion_label"]}', flush=True)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())

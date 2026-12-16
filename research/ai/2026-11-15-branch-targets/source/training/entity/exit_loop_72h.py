"""Continuous Resumable 72-Hero Expert Iteration (ExIt) Orchestrator (V3.8).

Upgrades V3.7 exit_loop_72h.py with:
  1. Rotating multi-anchor Dev Gate (200 pairs = 400g/opp, rotating seed per gen)
     evaluating vs prev_champ + permanent anchor (G09) + G07-72h + handwritten-v3
     to eliminate fixed-Dev overfitting & cyclic forgetting (e.g. G11 vs G08 drift).
  2. Critical-endgame 2-ply sub-stage lookahead + zero-bias 15% refine probing.
  3. Stratified high-impact override distillation (--high-impact-boost).
  4. Early-stop guard (--max-consecutive-held) so plateaued ExIt doesn't burn GPU idle hours.
"""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import time

HARVEST_LOOP_BASE = 1440000000
CRITIC_SYNC_BASE = 1560000000
ANCHOR_LOOP_BASE = 1660000000
DEV_GATE_SEED_BASE = 1920000000
HOLDOUT_SEED_BASE = 1980000000
SYNERGY_SEED_BASE = 1990000000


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


def extract_eval_metrics(report_path, champ_sha=None, perm_anchor_sha=None, g07_sha=None):
    """Extract objective summary metrics from an eval_health.py JSON report."""
    d = json.loads(Path(report_path).read_text())
    opps = d['opponents']
    vs_champ = None
    vs_perm = None
    vs_g07 = None
    vs_hw = None
    ext_wrs = []
    hw_heroes = {}
    by_opp = {}
    sin_wrs = []
    eld_wrs = []
    truncated = 0
    for k, m in opps.items():
        if k == 'self':
            continue
        wr = float(m['win_rate'])
        by_opp[k] = wr
        truncated += int(m.get('truncated', 0))
        is_champ = bool(champ_sha and f'#{champ_sha[:8]}' in k)
        is_perm = bool(perm_anchor_sha and f'#{perm_anchor_sha[:8]}' in k)
        is_g07 = bool(g07_sha and f'#{g07_sha[:8]}' in k)
        if is_champ:
            vs_champ = wr
        if is_perm:
            vs_perm = wr
        if is_g07:
            vs_g07 = wr
        if k == 'handwritten-v3':
            vs_hw = wr
        if not is_champ:
            ext_wrs.append(wr)
        by_hero = m.get('by_hero') or {}
        if k == 'handwritten-v3':
            hw_heroes = {h: float(row['win_rate']) for h, row in by_hero.items()}
        if 'sinBishop' in by_hero:
            sin_wrs.append(float(by_hero['sinBishop']['win_rate']))
        if 'elderPriest' in by_hero:
            eld_wrs.append(float(by_hero['elderPriest']['win_rate']))
    hw_mean = sum(hw_heroes.values()) / len(hw_heroes) if hw_heroes else 0.0
    hw_worst = min(hw_heroes.values()) if hw_heroes else 0.0
    hw_sorted = sorted(hw_heroes.values())
    k_decile = max(1, len(hw_sorted) // 10) if hw_sorted else 0
    hw_bottom10 = (sum(hw_sorted[:k_decile]) / k_decile) if k_decile else 0.0
    ext_avg = sum(ext_wrs) / len(ext_wrs) if ext_wrs else 0.0
    return dict(
        vs_champ=round(vs_champ, 4) if vs_champ is not None else None,
        vs_perm=round(vs_perm, 4) if vs_perm is not None else None,
        vs_g07=round(vs_g07, 4) if vs_g07 is not None else None,
        vs_hw=round(vs_hw, 4) if vs_hw is not None else None,
        ext_avg=round(ext_avg, 4),
        hw_mean=round(hw_mean, 4),
        hw_worst=round(hw_worst, 4),
        hw_bottom10=round(hw_bottom10, 4),
        sin_avg=round(sum(sin_wrs) / len(sin_wrs), 4) if sin_wrs else None,
        eld_avg=round(sum(eld_wrs) / len(eld_wrs), 4) if eld_wrs else None,
        truncated=truncated,
        by_opp={k: round(v, 4) for k, v in by_opp.items()},
    )


def decide_promotion(candidates_metrics, champ_dev_metrics):
    """Multi-anchor relative-to-same-seed-incumbent 72-hero Dev promotion gate.

    Compares every external metric against the incumbent's own score on the
    identical rotating Dev seed (eliminating seed-difficulty bias and raw
    min(72 heroes) false rejections).
    """
    champ_ext = float(champ_dev_metrics['ext_avg'])
    champ_g07 = champ_dev_metrics.get('vs_g07')
    champ_hw = champ_dev_metrics.get('vs_hw')
    champ_b10 = champ_dev_metrics.get('hw_bottom10', champ_dev_metrics.get('hw_worst', 0.0))
    eligible = []
    rejected = {}
    for tag, m in candidates_metrics.items():
        vs_c = m.get('vs_champ')
        vs_p = m.get('vs_perm')
        vs_g7 = m.get('vs_g07')
        vs_hw = m.get('vs_hw')
        if m.get('truncated', 0) > 0:
            rejected[tag] = f'truncated={m["truncated"]}'
            continue
        if vs_c is None:
            rejected[tag] = 'missing_vs_champ'
            continue
        if vs_c < 0.505:
            rejected[tag] = f'vs_champ={vs_c:.4f}<0.505'
            continue
        if vs_p is not None and vs_p < 0.495:
            rejected[tag] = f'vs_perm={vs_p:.4f}<0.495'
            continue
        if vs_g7 is not None and champ_g07 is not None and vs_g7 < float(champ_g07) - 0.020:
            rejected[tag] = f'vs_g07={vs_g7:.4f}<champ({champ_g07:.4f})-0.020'
            continue
        if vs_hw is not None and champ_hw is not None and vs_hw < float(champ_hw) - 0.020:
            rejected[tag] = f'vs_hw={vs_hw:.4f}<champ({champ_hw:.4f})-0.020'
            continue
        cand_b10 = m.get('hw_bottom10', m.get('hw_worst', 1.0))
        if champ_b10 is not None and cand_b10 < float(champ_b10) - 0.030:
            rejected[tag] = f'hw_bottom10={cand_b10:.4f}<champ({champ_b10:.4f})-0.030'
            continue
        ext_gain = m['ext_avg'] - champ_ext
        if not (ext_gain >= 0.002 or (vs_c >= 0.515 and ext_gain >= -0.008)):
            rejected[tag] = f'no_gain(vs_c={vs_c:.4f},ext_d={ext_gain:+.4f})'
            continue
        score = 0.40 * vs_c + 0.35 * (0.5 + ext_gain) + 0.25 * (vs_p if vs_p is not None else vs_c)
        eligible.append((score, tag, m))
    if not eligible:
        return None, None, f'no_candidate_passed({rejected})'
    eligible.sort(reverse=True)
    score, best_tag, best_m = eligible[0]
    return best_tag, best_m, (
        f'promoted(score={score:.4f},vs_c={best_m["vs_champ"]:.4f},'
        f'vs_perm={best_m.get("vs_perm")},ext={best_m["ext_avg"]:.4f},champ_ext={champ_ext:.4f})'
    )


def seed_for_gen_shard(gen, shard):
    seed = HARVEST_LOOP_BASE + gen * 1_000_000 + shard * 10_000
    assert abs(seed - HOLDOUT_SEED_BASE) >= 10_000_000
    assert abs(seed - SYNERGY_SEED_BASE) >= 10_000_000
    assert abs(seed - DEV_GATE_SEED_BASE) >= 10_000_000
    return seed


def dev_seed_for_gen(gen, rotate=True):
    seed = DEV_GATE_SEED_BASE + (gen * 10_000 if rotate else 0)
    assert abs(seed - HOLDOUT_SEED_BASE) >= 10_000_000
    assert abs(seed - SYNERGY_SEED_BASE) >= 10_000_000
    return seed


def run_cmd(cmd, cwd):
    print('[exit-72h] RUN:', ' '.join(str(c) for c in cmd), flush=True)
    subprocess.run([str(c) for c in cmd], cwd=str(cwd), check=True)


def check_pause(work_dir):
    if (work_dir / 'PAUSE').exists():
        print(f'[exit-72h] PAUSE file detected at {work_dir / "PAUSE"}; exiting cleanly.', flush=True)
        return True
    return False


def append_leaderboard(work_dir, entry):
    jl = work_dir / 'leaderboard.jsonl'
    with jl.open('a') as f:
        f.write(json.dumps(entry, ensure_ascii=False) + '\n')
    md = work_dir / 'leaderboard.md'
    if not md.exists():
        md.write_text(
            '# V3.8 72将轮换多锚点 ExIt 排行榜\n\n'
            '| Gen | 状态 | 模型标签 | Dev vs 上代 | Dev vs 永久锚点 / G07 / HW | Holdout HW / G07 / 永久锚点 | 72将HW最弱 | Burst / Angel / Elem |\n'
            '| --- | --- | --- | --- | --- | --- | --- | --- |\n'
        )
    ho = entry.get('holdout') or {}
    syn = entry.get('synergy') or {}
    dm = entry.get('dev_metrics') or {}
    fmt = lambda v: f'{v*100:.1f}%' if v is not None else '—'
    vs_c = fmt(dm.get('vs_champ')) if dm.get('vs_champ') is not None else 'base'
    dev_str = f"{fmt(dm.get('vs_perm'))} / {fmt(dm.get('vs_g07'))} / {fmt(dm.get('vs_hw'))}"
    ho_str = f"{fmt(ho.get('vs_hw'))} / {fmt(ho.get('vs_g07'))} / {fmt(ho.get('vs_perm'))}" if ho else '—'
    hw_min = fmt(ho.get('hw_worst') if ho else dm.get('hw_worst'))
    syn_str = (
        f"{syn.get('burst_trio_vs_econ', 0)*100:.1f}% / "
        f"{syn.get('angel_rush_vs_econ', 0)*100:.1f}% / "
        f"{syn.get('elem_control_vs_econ', 0)*100:.1f}%"
        if syn else '—'
    )
    line = f"| G{entry['gen']:02d} | {entry['status']} | `{entry['label']}` | {vs_c} | {dev_str} | {ho_str} | {hw_min} | {syn_str} |\n"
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
                    if rpt.name != 'round-000004.pt':
                        rpt.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--work-dir', type=Path, required=True)
    parser.add_argument('--initial-champion', type=Path, required=True)
    parser.add_argument('--g07-anchor', type=Path, required=True)
    parser.add_argument('--anchor-checkpoint', type=Path, default=None,
                        help='Permanent non-drifting baseline anchor (e.g. G09-v38-init) checked every gen')
    parser.add_argument('--g08-baseline', type=Path, default=None,
                        help='Alias for --anchor-checkpoint for backward compatibility')
    parser.add_argument('--start-gen', type=int, default=1)
    parser.add_argument('--shards-per-gen', type=int, default=8, help='Shards per gen (8 x 100g = 800g/gen)')
    parser.add_argument('--shard-pairs', type=int, default=50, help='Mirrored pairs per shard (50 = 100 games)')
    parser.add_argument('--curated-fraction', type=float, default=0.20)
    parser.add_argument('--focus-heroes', type=str, default='priest,butterflyDancer,brave,starfallWitch,magicArcher,prayer,sinBishop,godEater')
    parser.add_argument('--focus-fraction', type=float, default=0.35)
    parser.add_argument('--probe-refine-rate', type=float, default=0.15)
    parser.add_argument('--high-impact-boost', type=float, default=2.5)
    parser.add_argument('--samples', type=int, default=16)
    parser.add_argument('--horizon', type=int, default=12)
    parser.add_argument('--dev-pairs', type=int, default=200, help='Rotating Dev gate pairs (200 = 400g/opp)')
    parser.add_argument('--holdout-pairs', type=int, default=180, help='Blind Holdout pairs (180 = 360g/opp)')
    parser.add_argument('--no-rotate-dev-seeds', action='store_true')
    parser.add_argument('--max-generations', type=int, default=2)
    parser.add_argument('--max-consecutive-held', type=int, default=2)
    parser.add_argument('--workers', type=int, default=48)
    parser.add_argument('--device', default='cuda')
    args = parser.parse_args()

    perm_anchor = (args.anchor_checkpoint or args.g08_baseline or args.initial_champion).resolve()
    perm_sha = sha256_file(perm_anchor)
    g07_sha = sha256_file(args.g07_anchor)
    rotate_dev = not args.no_rotate_dev_seeds

    src_root = Path(__file__).resolve().parents[2]
    ent_dir = src_root / 'training/entity'
    work_dir = args.work_dir.resolve()
    work_dir.mkdir(parents=True, exist_ok=True)
    state_path = work_dir / 'state.json'

    if state_path.exists():
        state = json.loads(state_path.read_text())
    else:
        base_gen = args.start_gen - 1
        g0_dir = work_dir / f'gen-{base_gen:04d}'
        g0_dir.mkdir(parents=True, exist_ok=True)
        g0_ckpt = g0_dir / 'champion.pt'
        shutil.copy2(args.initial_champion, g0_ckpt)
        g0_sha = sha256_file(g0_ckpt)
        state = dict(
            next_gen=args.start_gen,
            champion_gen=base_gen,
            champion_path=str(g0_ckpt),
            champion_sha=g0_sha,
            champion_label=f'gen{base_gen:02d}-init#{g0_sha[:8]}',
            champion_dev_metrics=None,
            unpromoted_shard_dirs=[],
            consecutive_held=0,
            total_harvested_games=0,
        )
        atomic_write_json(state_path, state)

    end_gen = args.start_gen + args.max_generations - 1

    while state['next_gen'] <= end_gen:
        if check_pause(work_dir):
            return 0
        if int(state.get('consecutive_held', 0)) >= args.max_consecutive_held:
            print(f'[exit-72h] Reached max_consecutive_held={args.max_consecutive_held}; stopping cleanly.', flush=True)
            return 0

        gen = int(state['next_gen'])
        gdir = work_dir / f'gen-{gen:04d}'
        gdir.mkdir(parents=True, exist_ok=True)
        champ_path = Path(state['champion_path'])
        champ_sha = state['champion_sha']
        dev_seed = dev_seed_for_gen(gen, rotate=rotate_dev)
        print(f'\n[exit-72h] ========== GENERATION {gen:02d} (champion={state["champion_label"]}, dev_seed={dev_seed}) ==========', flush=True)

        # Measure current champion on this generation's fresh rotating Dev seed for fair paired comparison.
        champ_dev_json = gdir / 'dev-champion-baseline.json'
        base_opps = [f'unified:{args.g07_anchor}', 'handwritten-v3']
        if perm_sha != champ_sha:
            base_opps.insert(0, f'unified:{perm_anchor}')
        if not champ_dev_json.exists():
            run_cmd([
                sys.executable, ent_dir / 'eval_health.py',
                '--candidate', f'unified:{champ_path}',
                '--opponents', *base_opps,
                '--pairs', args.dev_pairs, '--seed-base', dev_seed,
                '--workers', args.workers, '--device', args.device,
                '--output', champ_dev_json, '--markdown', champ_dev_json.with_suffix('.md'),
            ], src_root)
        champ_dev_m = extract_eval_metrics(champ_dev_json, perm_anchor_sha=perm_sha, g07_sha=g07_sha)
        state['champion_dev_metrics'] = champ_dev_m
        print(f'[exit-72h] Gen {gen:02d} Champion baseline on dev_seed={dev_seed}: {champ_dev_m}', flush=True)

        # Step A: Frozen-Actor Critic + Belief Sync (4 rounds = 1,024 games).
        sync_dir = gdir / 'critic-sync'
        synced_ckpt = sync_dir / 'round-000004.pt'
        if not Path(str(synced_ckpt) + '.json').exists():
            run_cmd([
                sys.executable, ent_dir / 'run-v33.py', sync_dir,
                '--initial', champ_path,
                '--cup-opponent', args.g07_anchor,
                '--mode', 'main', '--legacy-guard', '--rule-variant', 'standard',
                '--privileged-critic', '--belief-loss-weight', '0.08',
                '--critic-warmup-rounds', '4', '--total-rounds', '4',
                '--critic-updates', '48', '--eval-every', '999',
                '--morale-schedule', '1:0.0', '--entropy-schedule', '1:0.0',
                '--focus-heroes', args.focus_heroes, '--focus-hero-boost', '0.30',
                '--synergy-mix', '0.45',
                '--actor-lr', '1e-4', '--critic-lr', '1e-4',
                '--games', '256', '--workers', args.workers, '--batch', '256', '--epochs', '2',
                '--seed-base', CRITIC_SYNC_BASE + gen * 500_000,
                '--dev-seed-base', '1810000000',
                '--device', args.device, '--revision', f'v38-exit-g{gen:02d}-sync',
            ], src_root)

        # Step B: Sharded Resumable H=12 + V_priv Belief Search Harvest (2-ply endgame + refine probe).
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
                    '--synergy-fraction', '0.45',
                    '--curated-fraction', str(args.curated_fraction),
                    '--focus-heroes', args.focus_heroes,
                    '--focus-fraction', str(args.focus_fraction),
                    '--seed-base', seed_for_gen_shard(gen, s),
                    '--belief-mode', 'model',
                    '--rollout-horizon', args.horizon,
                    '--rollout-value-mode', 'priv',
                    '--samples', args.samples,
                    '--max-top1-prob', '0.84', '--min-cand-prob', '0.05', '--top-k', '3',
                    '--probe-refine-rate', str(args.probe_refine_rate),
                    '--margin', '0.075', '--z', '1.65', '--max-nodes-per-game', '40',
                    '--workers', args.workers, '--device', args.device,
                    '--revision', f'v38-exit-g{gen:02d}-s{s:02d}',
                    '--save-targets', spath,
                    '--output', gdir / f'harvest-shard-{s:02d}.json',
                    '--markdown', gdir / f'harvest-shard-{s:02d}.md',
                ], src_root)
            shard_paths.append(spath)

        pooled_targets = []
        for prev_dir in state.get('unpromoted_shard_dirs', [])[-1:]:
            pooled_targets.extend(sorted(Path(prev_dir).glob('targets-shard-*.pt')))
        pooled_targets.extend(shard_paths)
        print(
            f'[exit-72h] Gen {gen:02d} distilling from {len(pooled_targets)} shards '
            f'({len(pooled_targets) * args.shard_pairs * 2} games)',
            flush=True,
        )

        # Step C: High-impact stratified KL-Anchored Distillation (tight / med).
        cand_specs = [
            ('tight', dict(ov='0.35', sel='balanced', steps='320', lr='8e-6',   klw='2.4', maxkl='0.015')),
            ('med',   dict(ov='0.45', sel='balanced', steps='360', lr='1.2e-5', klw='1.8', maxkl='0.022')),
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
                    '--override-fraction', cfg['ov'], '--high-impact-boost', str(args.high_impact_boost),
                    '--select-by', cfg['sel'], '--eval-every', '20',
                    '--workers', args.workers, '--device', args.device,
                ], src_root)
            meta = json.loads(Path(str(out_pt) + '.json').read_text())
            best = meta['best']
            print(
                f'[exit-72h] Gen {gen:02d} distill({tag}): step={best["step"]} '
                f'bal_ce={best["val_balanced_ce"]:.4f} ov_acc={best.get("val_override_acc")} '
                f'kl={best["val_anchor_kl"]:.4f}',
                flush=True,
            )
            if best['step'] > 0:
                cand_paths[tag] = out_pt

        # Step D: Rotating Multi-Anchor Dev Promotion Gate (400g/opp).
        dev_metrics_by_tag = {}
        eval_opps = [f'unified:{champ_path}'] + base_opps
        for tag, cpath in cand_paths.items():
            if check_pause(work_dir):
                return 0
            dev_json = gdir / f'dev-{tag}.json'
            if not dev_json.exists():
                run_cmd([
                    sys.executable, ent_dir / 'eval_health.py',
                    '--candidate', f'unified:{cpath}',
                    '--opponents', *eval_opps,
                    '--pairs', args.dev_pairs, '--seed-base', dev_seed,
                    '--workers', args.workers, '--device', args.device,
                    '--output', dev_json, '--markdown', dev_json.with_suffix('.md'),
                ], src_root)
            dev_metrics_by_tag[tag] = extract_eval_metrics(
                dev_json, champ_sha=champ_sha, perm_anchor_sha=perm_sha, g07_sha=g07_sha,
            )
            print(f'[exit-72h] Gen {gen:02d} Dev({tag}): {dev_metrics_by_tag[tag]}', flush=True)

        best_tag, best_dev, reason = decide_promotion(dev_metrics_by_tag, champ_dev_m)
        print(f'[exit-72h] Gen {gen:02d} GATE DECISION: {best_tag} | {reason}', flush=True)

        state['total_harvested_games'] = int(state.get('total_harvested_games', 0)) + args.shards_per_gen * args.shard_pairs * 2

        if best_tag is not None:
            new_champ = gdir / 'champion.pt'
            shutil.copy2(cand_paths[best_tag], new_champ)
            new_sha = sha256_file(new_champ)
            new_label = f'v38-g{gen:02d}-{best_tag}#{new_sha[:8]}'

            # Step E: Untouched Blind Holdout (360g/opp) + Curated Synergy.
            ho_json = gdir / 'holdout-champion.json'
            if not ho_json.exists():
                ho_opps = ['handwritten-v3', f'unified:{args.g07_anchor}', f'unified:{perm_anchor}']
                if champ_sha != perm_sha:
                    ho_opps.append(f'unified:{champ_path}')
                ho_opps.append('self')
                run_cmd([
                    sys.executable, ent_dir / 'eval_health.py',
                    '--candidate', f'unified:{new_champ}',
                    '--opponents', *ho_opps,
                    '--pairs', args.holdout_pairs, '--seed-base', HOLDOUT_SEED_BASE,
                    '--workers', args.workers, '--device', args.device,
                    '--output', ho_json, '--markdown', ho_json.with_suffix('.md'),
                ], src_root)
            syn_json = gdir / 'synergy-champion.json'
            if not syn_json.exists():
                run_cmd([
                    sys.executable, ent_dir / 'eval_synergy.py',
                    '--candidate', f'unified:{new_champ}',
                    '--econ-opponent', f'unified:{args.g07_anchor}',
                    '--pairs', '20', '--probe-games', '42', '--seed-base', SYNERGY_SEED_BASE,
                    '--workers', args.workers, '--device', args.device,
                    '--output', syn_json, '--markdown', syn_json.with_suffix('.md'),
                ], src_root)

            ho_metrics = extract_eval_metrics(ho_json, champ_sha=champ_sha, perm_anchor_sha=perm_sha, g07_sha=g07_sha)
            syn_data = json.loads(syn_json.read_text())
            syn_summary = {k: round(float(v['win_rate']), 4) for k, v in (syn_data.get('matchups') or {}).items()}

            state.update(
                champion_gen=gen,
                champion_path=str(new_champ),
                champion_sha=new_sha,
                champion_label=new_label,
                champion_dev_metrics=best_dev,
                unpromoted_shard_dirs=[],
                consecutive_held=0,
            )
            append_leaderboard(work_dir, dict(
                gen=gen, status='PROMOTED', label=new_label, sha256=new_sha,
                reason=reason, dev_metrics=best_dev, holdout=ho_metrics, synergy=syn_summary,
                time=time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
            ))
        else:
            unp = list(state.get('unpromoted_shard_dirs', []))
            unp.append(str(gdir))
            state['unpromoted_shard_dirs'] = unp[-1:]
            state['consecutive_held'] = int(state.get('consecutive_held', 0)) + 1
            append_leaderboard(work_dir, dict(
                gen=gen, status='held', label=state['champion_label'], sha256=champ_sha,
                reason=reason, dev_metrics=champ_dev_m,
                candidates=dev_metrics_by_tag,
                time=time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
            ))

        state['next_gen'] = gen + 1
        atomic_write_json(state_path, state)
        prune_old_shards(work_dir, gen, keep_gens=2)

    print(f'[exit-72h] Completed cycle. Final champion: {state["champion_label"]}', flush=True)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())

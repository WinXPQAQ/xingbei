"""V4.0 Progressive Scale-Up Ladder Orchestrator (512x6 -> 640x8 -> 768x8).

Replaces per-generation expand->compress round-trips with a one-way progressive
scale-up ladder on clean zero-hardcoding 3328-vocab checkpoints:
  1. Warm-start each rung once via 70% full-state dual-temp KD + 30% unbiased
     full-chain Soft-Q/Rank (reusing clean P2 shards for Rung 1, or harvesting
     6x30=180 fresh H=12 full-chain games when stepping up on plateau).
  2. Within each rung, iterate directly via continuous 10-round pure-terminal
     (morale=0) Replay-KL + Multi-Opponent League PPO blocks with zero
     inter-block compression. Promoted blocks advance champion, refresh
     bc_anchor & replay-kl-bank, and append previous champion to the league.
  3. After 2 consecutive plateau blocks (or max_blocks_per_rung), automatically
     harvest fresh full-chain targets and step up to the next wider/deeper rung.
  4. Sealed Blind Holdout V3 (seed=1995000000) is strictly reserved for manual
     milestone release; optional final DAgger compression (e.g. -> 384x6 / 512x6)
     runs only once at milestone deployment.
"""
import argparse
import hashlib
import math
import json
from pathlib import Path
import shutil
import subprocess
import sys
import time

import torch

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from run_v39_p0_p1 import paired_bootstrap_delta, run_cmd

BLIND_HOLDOUT_V3_SEED_BASE = 1995000000
RESERVED_SEEDS = (1980000000, 1985000000, BLIND_HOLDOUT_V3_SEED_BASE)


def parse_rung_spec(spec: str) -> dict:
    """Parse rung spec like '512x6:8' or '512x6:8+m1a' into width/layers/heads/cand_entity_attn."""
    raw = spec.strip()
    cand_entity_attn = False
    if raw.lower().endswith('+m1a'):
        cand_entity_attn = True
        raw = raw[:-4]
    if ':' in raw:
        wl, h_str = raw.split(':', 1)
        heads = int(h_str)
    else:
        wl = raw
        heads = None
    w_str, l_str = wl.lower().split('x', 1)
    width, layers = int(w_str), int(l_str)
    if heads is None:
        heads = 4 if width <= 256 else (6 if width == 384 else 8)
    if width % heads != 0:
        raise ValueError(f'Width {width} must be divisible by heads {heads} in {spec!r}')
    tag = f'{width}x{layers}' + ('-m1a' if cand_entity_attn else '')
    return dict(tag=tag, width=width, layers=layers, heads=heads, cand_entity_attn=cand_entity_attn)


def rung_hyperparams(rung: dict) -> dict:
    w = int(rung['width'])
    if w <= 384:
        return dict(kd_batch=512, kd_lr=2.0e-4, ppo_batch=256, ppo_actor_lr=1.2e-5, ppo_critic_lr=6.0e-5)
    if w <= 512:
        return dict(kd_batch=512, kd_lr=1.6e-4, ppo_batch=256, ppo_actor_lr=1.0e-5, ppo_critic_lr=5.5e-5)
    if w <= 640:
        return dict(kd_batch=256, kd_lr=1.3e-4, ppo_batch=256, ppo_actor_lr=8.0e-6, ppo_critic_lr=5.0e-5)
    return dict(kd_batch=256, kd_lr=1.0e-4, ppo_batch=192, ppo_actor_lr=6.5e-6, ppo_critic_lr=4.5e-5)


def ladder_seeds(rung_idx: int, block_idx: int = 0) -> dict:
    """Deterministic disjoint seed domains for V4.0 ladder (never touches 1980M/1985M/1995M)."""
    if not (0 <= rung_idx < 8 and 0 <= block_idx < 10):
        raise ValueError(f'Out-of-range rung_idx={rung_idx}, block_idx={block_idx}')
    slot = rung_idx * 10 + block_idx
    return dict(
        search_base=1480000000 + rung_idx * 200000,
        kd_seed=1560000000 + rung_idx * 200000,
        replay_seed=1670000000 + slot * 10000,
        ppo_seed=1790000000 + slot * 50000,
        ppo_dev_seed=1880000000 + slot * 10000,
        dev_seed=1927000000 + slot * 10000,
        confirm_seed=1945000000 + slot * 10000,
    )


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open('rb') as f:
        for blk in iter(lambda: f.read(1 << 20), b''):
            h.update(blk)
    return h.hexdigest()


def export_weights_only(src_ckpt: Path, dst_ckpt: Path) -> str:
    """Strip Adam optimizer & RNG blobs from a PPO checkpoint so archived champions stay compact."""
    dst_ckpt.parent.mkdir(parents=True, exist_ok=True)
    ck = torch.load(src_ckpt, map_location='cpu', weights_only=False)
    drop = {'optimizer', 'random_state', 'torch_rng', 'cuda_rng'}
    stripped = {k: v for k, v in ck.items() if k not in drop}
    tmp = dst_ckpt.with_suffix('.pt.tmp')
    torch.save(stripped, tmp)
    tmp.replace(dst_ckpt)
    digest = sha256_file(dst_ckpt)
    meta = dict(
        source=str(src_ckpt),
        sha256=digest,
        bytes=dst_ckpt.stat().st_size,
        architecture=stripped.get('architecture'),
        config=stripped.get('config'),
        revision=stripped.get('revision'),
    )
    meta_path = Path(str(dst_ckpt) + '.json')
    meta_tmp = meta_path.with_suffix('.json.tmp')
    meta_tmp.write_text(json.dumps(meta, ensure_ascii=False, indent=2) + '\n')
    meta_tmp.replace(meta_path)
    return digest


def write_json_atomic(path: Path, obj: dict):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + '.tmp')
    tmp.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + '\n')
    tmp.replace(path)


def _find_opp_key(opponents: dict, ckpt_path: Path, fallback_substr: str = None) -> str:
    sha_prefix = sha256_file(ckpt_path)[:8]
    for k in opponents:
        if sha_prefix in k:
            return k
    stem = ckpt_path.stem.lower()
    for k in opponents:
        if stem in k.lower():
            return k
    if fallback_substr:
        for k in opponents:
            if fallback_substr.lower() in k.lower():
                return k
    raise KeyError(f'Opponent key for {ckpt_path} ({sha_prefix}) not found in {list(opponents.keys())}')


def paired_upper(a, b, pairs, *, p10=False):
    """One-sided 95% percentile bound, resampling whole mirrored seeds."""
    import numpy as np

    def indexed(report):
        rows = report['hero_pairs' if p10 else 'pair_outcomes']
        data = {seed: values for seed, *values in rows}
        if len(data) != pairs or len(rows) != pairs or pairs < 2:
            raise ValueError('incomplete or duplicate seeds')
        return data

    left = indexed(a)
    right = indexed(b) if b is not None else None
    if right is not None and left.keys() != right.keys():
        raise ValueError('unpaired seeds')
    seeds = sorted(left)
    rng = np.random.default_rng(20261216)
    weights = rng.multinomial(pairs, np.full(pairs, 1 / pairs), size=4000)
    if not p10:
        def rates(data):
            if any(n != 2 for w, n in data.values()):
                raise ValueError('incomplete mirrored games')
            return np.array([data[s][0] / 2 for s in seeds])
        delta = rates(left) - (rates(right) if right is not None else 0.5)
        draws = weights @ delta / pairs
    else:
        heroes = sorted({h for games in left.values() for team, _ in games for h in team})
        index = {h: i for i, h in enumerate(heroes)}
        games = np.zeros((pairs, len(heroes)))
        wins = np.zeros((2, pairs, len(heroes)))
        for i, s in enumerate(seeds):
            if len(left[s]) != 2 or len(right[s]) != 2:
                raise ValueError('incomplete hero pair')
            for (team, x), (other, y) in zip(left[s], right[s]):
                if team != other:
                    raise ValueError('different lineups')
                for h in team:
                    games[i, index[h]] += 1
                    wins[:, i, index[h]] += (x, y)
        counts = weights @ games
        valid = (counts > 0).all(axis=1)
        if valid.mean() < .99:
            raise ValueError('insufficient hero coverage')
        rates = (weights[valid] @ wins) / counts[valid]
        k = len(heroes) // 10
        quantiles = np.partition(rates, k, axis=2)[:, :, k]
        draws = quantiles[0] - quantiles[1]
    return round(float(np.quantile(draws, .95, method='higher')), 12)


def eval_against_panel(
    cand_ckpt: Path,
    incumbent_ckpt: Path,
    g09_ckpt: Path,
    g07_ckpt: Path,
    *,
    seed_base: int,
    pairs: int,
    out_json: Path,
    base_json: Path,
    workers: int,
    device: str,
    confirm=False,
) -> dict:
    """Evaluate candidate vs [incumbent, G09, G07, HW] with paired bootstrap deltas vs same-seed incumbent."""
    inc_sha = sha256_file(incumbent_ckpt)[:8]
    g09_sha = sha256_file(g09_ckpt)[:8]
    base_opps = [f'unified:{g09_ckpt}', f'unified:{g07_ckpt}', 'handwritten-v3']
    if inc_sha == g09_sha:
        base_opps = [f'unified:{g07_ckpt}', 'handwritten-v3']

    if not base_json.exists():
        run_cmd([
            sys.executable, '-u', ROOT / 'eval_health.py',
            '--candidate', f'unified:{incumbent_ckpt}',
            '--opponents', *base_opps,
            '--pairs', str(pairs), '--seed-base', str(seed_base),
            '--workers', str(workers), '--device', device,
            '--output', base_json, '--markdown', base_json.with_suffix('.md'),
        ])
    base_rep = json.loads(base_json.read_text())

    cand_opps = [f'unified:{incumbent_ckpt}']
    if inc_sha != g09_sha:
        cand_opps.append(f'unified:{g09_ckpt}')
    cand_opps.extend([f'unified:{g07_ckpt}', 'handwritten-v3'])

    if not out_json.exists():
        run_cmd([
            sys.executable, '-u', ROOT / 'eval_health.py',
            '--candidate', f'unified:{cand_ckpt}',
            '--opponents', *cand_opps,
            '--pairs', str(pairs), '--seed-base', str(seed_base),
            '--workers', str(workers), '--device', device,
            '--output', out_json, '--markdown', out_json.with_suffix('.md'),
        ])
    ev = json.loads(out_json.read_text())

    k_inc = _find_opp_key(ev['opponents'], incumbent_ckpt)
    k_g09 = _find_opp_key(ev['opponents'], g09_ckpt, 'g09')
    k_g07 = _find_opp_key(ev['opponents'], g07_ckpt, 'g07')
    bk_g07 = _find_opp_key(base_rep['opponents'], g07_ckpt, 'g07')

    if inc_sha == g09_sha:
        delta_g09 = dict(
            common_pairs=pairs,
            wr_a=ev['opponents'][k_inc]['win_rate'],
            wr_b=0.5,
            delta=round(ev['opponents'][k_inc]['win_rate'] - 0.5, 4),
            ci95=[round(x - 0.5, 4) for x in ev['opponents'][k_inc]['paired_seed_interval95']],
            p_positive=None,
        )
    else:
        bk_g09 = _find_opp_key(base_rep['opponents'], g09_ckpt, 'g09')
        delta_g09 = paired_bootstrap_delta(
            ev['opponents'][k_g09]['pair_outcomes'],
            base_rep['opponents'][bk_g09]['pair_outcomes'],
        )
    delta_g07 = paired_bootstrap_delta(
        ev['opponents'][k_g07]['pair_outcomes'],
        base_rep['opponents'][bk_g07]['pair_outcomes'],
    )
    delta_hw = paired_bootstrap_delta(
        ev['opponents']['handwritten-v3']['pair_outcomes'],
        base_rep['opponents']['handwritten-v3']['pair_outcomes'],
    )
    upper = {}
    truncated = sum(int(od.get('truncated', 0)) for od in ev['opponents'].values())
    if confirm:
        base, cand = base_rep['opponents'], ev['opponents']
        truncated += sum(int(od.get('truncated', 0)) for od in base.values())
        if not truncated:
            hw = 'handwritten-v3'
            upper = {
                'G09': paired_upper(cand[k_g09], None if inc_sha == g09_sha else base[bk_g09], pairs),
                'G07': paired_upper(cand[k_g07], base[bk_g07], pairs),
                'HW': paired_upper(cand[hw], base[hw], pairs),
            }
            # Historical panels lack per-game hero outcomes. Never infer them from totals.
            if 'hero_pairs' in cand[hw] and 'hero_pairs' in base[hw]:
                upper['hw_p10'] = paired_upper(cand[hw], base[hw], pairs, p10=True)
    return dict(
        pairs=pairs,
        seed_base=seed_base,
        vs_incumbent=ev['opponents'][k_inc]['win_rate'],
        vs_incumbent_ci=ev['opponents'][k_inc]['paired_seed_interval95'],
        vs_g09=ev['opponents'][k_g09]['win_rate'],
        delta_g09=delta_g09,
        vs_g07=ev['opponents'][k_g07]['win_rate'],
        delta_g07=delta_g07,
        vs_hw=ev['opponents']['handwritten-v3']['win_rate'],
        delta_hw=delta_hw,
        hw_p10=ev['opponents']['handwritten-v3']['hero_balance']['p10'],
        base_hw_p10=base_rep['opponents']['handwritten-v3']['hero_balance']['p10'],
        hw_min=ev['opponents']['handwritten-v3']['hero_balance']['min'],
        base_hw_min=base_rep['opponents']['handwritten-v3']['hero_balance']['min'],
        refine_pt=ev['opponents']['handwritten-v3']['refine']['refine_per_turn'],
        active_ref=ev['opponents']['handwritten-v3']['refine']['active_heroes'],
        truncated=truncated, upper95=upper,
    )


def composite_gain(ev: dict) -> float:
    return (
        0.45 * (float(ev['vs_incumbent']) - 0.50)
        + 0.30 * float(ev['delta_g09']['delta'])
        + 0.25 * float(ev['delta_hw']['delta'])
    )


def decide_v40_promotion(ev: dict) -> tuple[bool, str]:
    """Strict paired-bootstrap gate for 800-game Independent Confirmation."""
    if int(ev.get('truncated', 0)) > 0:
        return False, f"truncated={ev['truncated']}"
    dg09 = float(ev['delta_g09']['delta'])
    dg07 = float(ev['delta_g07']['delta'])
    dhw = float(ev['delta_hw']['delta'])
    for key in ('G09', 'G07', 'HW', 'hw_p10'):
        upper = ev.get('upper95', {}).get(key)
        if upper is None or not math.isfinite(upper):
            return False, f'INCOMPLETE {key} upper95'
        if upper < -0.01:
            return False, f'{key} regression upper95={upper:+.6f} < -0.01'
    comp = composite_gain(ev)
    vs_inc = float(ev['vs_incumbent'])
    if vs_inc >= 0.505 or comp >= 0.008:
        return True, f'PASS (vs_inc={vs_inc:.4f}, dG09={dg09:+.4f}, dG07={dg07:+.4f}, dHW={dhw:+.4f}, comp={comp:+.4f})'
    return False, f'FLAT (vs_inc={vs_inc:.4f}, comp={comp:+.4f} < +0.008)'


def render_leaderboard(state: dict) -> str:
    lines = [
        '# V4.0 单向阶梯扩容训练总榜（Progressive Scale-Up Ladder）',
        '',
        f"- 当前状态：`{state.get('status')}`；当前阶梯：`{state.get('current_rung')}`；最新 Champion：`{state.get('champion_tag')}`（`{state.get('champion_sha256', '')[:12]}`）",
        f"- 更新时间：`{time.strftime('%Y-%m-%d %H:%M:%S')}`",
        '',
        '| 阶段 / Block | 架构 | 评测集 (局/对手) | vs Incumbent (95% CI) | vs G09 (Δ) | vs G07 (Δ) | vs HW (Δ) | hw_p10 / min | 判定 |',
        '|---|---|---|---|---|---|---|---|---|',
    ]
    for row in state.get('history', []):
        ev = row.get('confirm') or row.get('dev') or {}
        if not ev:
            continue
        kind = 'Confirm 800g' if row.get('confirm') else 'Dev 400g'
        ci = ev.get('vs_incumbent_ci', [0, 0])
        dg09 = (ev.get('delta_g09') or {}).get('delta', 0.0)
        dg07 = (ev.get('delta_g07') or {}).get('delta', 0.0)
        dhw = (ev.get('delta_hw') or {}).get('delta', 0.0)
        verdict = 'PROMOTED' if row.get('promoted') else row.get('reason', '-')
        lines.append(
            f"| {row['label']} | {row['rung']} | {kind} | "
            f"{ev.get('vs_incumbent', 0):.4f} [{ci[0]:.3f}, {ci[1]:.3f}] | "
            f"{ev.get('vs_g09', 0):.4f} ({dg09:+.3f}) | "
            f"{ev.get('vs_g07', 0):.4f} ({dg07:+.3f}) | "
            f"{ev.get('vs_hw', 0):.4f} ({dhw:+.3f}) | "
            f"{ev.get('hw_p10', 0):.3f} / {ev.get('hw_min', 0):.3f} | {verdict} |"
        )
    return '\n'.join(lines) + '\n'


def harvest_stepup_shards(
    teacher_ckpt: Path,
    out_dir: Path,
    *,
    rung_idx: int,
    shards: int,
    pairs_per_shard: int,
    tail_probe_prob: float,
    workers: int,
    device: str,
) -> list[Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    base_seed = ladder_seeds(rung_idx, 0)['search_base']
    shard_paths = []
    for s_idx in range(shards):
        t_path = out_dir / f'targets-shard-{s_idx:02d}.pt'
        j_path = out_dir / f'harvest-shard-{s_idx:02d}.json'
        if not t_path.exists():
            run_cmd([
                sys.executable, '-u', ROOT / 'search_v36.py',
                '--candidate', f'unified:{teacher_ckpt}',
                '--suite', 'harvest',
                '--pairs', str(pairs_per_shard),
                '--synergy-fraction', '0.5',
                '--curated-fraction', '0.15',
                '--seed-base', str(base_seed + s_idx * 10000),
                '--samples', '8',
                '--samples-refine', '24',
                '--max-top1-prob', '0.84',
                '--min-cand-prob', '0.05',
                '--top-k', '3',
                '--margin', '0.075',
                '--z', '1.65',
                '--belief-mode', 'model',
                '--rollout-horizon', '12',
                '--rollout-value-mode', 'priv',
                '--max-nodes-per-game', '30',
                '--tail-probe-prob', str(tail_probe_prob),
                '--high-conf-audit-rate', '0.05',
                '--full-chain-search',
                '--save-all-searched',
                '--workers', str(workers),
                '--device', device,
                '--revision', f'v40-r{rung_idx}-s{s_idx:02d}',
                '--save-targets', t_path,
                '--output', j_path,
                '--markdown', out_dir / f'harvest-shard-{s_idx:02d}.md',
            ])
        shard_paths.append(t_path)
    return shard_paths


def prune_ppo_optimizer_checkpoints(ppo_dir: Path):
    """Remove bulky optimizer-bearing PPO round-*.pt and replay bank after block weights are archived."""
    for p in sorted(ppo_dir.glob('round-*.pt')):
        p.unlink(missing_ok=True)
    for name in ('best.pt', 'replay-kl-bank.pt'):
        p = ppo_dir / name
        if p.exists():
            p.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--work-dir', type=Path, required=True)
    parser.add_argument('--base-champion', type=Path, required=True)
    parser.add_argument('--g09-anchor', type=Path, required=True)
    parser.add_argument('--g07-anchor', type=Path, required=True)
    parser.add_argument('--morale-opponent', type=Path, required=True)
    parser.add_argument('--extra-init-opponents', type=Path, nargs='*', default=[],
                        help='Additional frozen modern opponents seeded into league pool (e.g., V3.9-Teacher)')
    parser.add_argument('--initial-search-targets', type=Path, nargs='*', default=[],
                        help='Optional existing clean H=12 full-chain shards reused for Rung 1 70/30 warm-start')
    parser.add_argument('--skip-rung0-harvest', action='store_true',
                        help='Warm-start Rung 0 via pure full-state dual-temp KD from base-champion without extra search harvest')
    parser.add_argument('--rungs', default='512x6:8,640x8:8,768x8:8',
                        help='Comma-separated progressive scale-up ladder rungs (widthxlayers:heads[+m1a])')
    parser.add_argument('--max-blocks-per-rung', type=int, default=4)
    parser.add_argument('--plateau-blocks', type=int, default=2)
    parser.add_argument('--rounds-per-block', type=int, default=10)
    parser.add_argument('--games-per-round', type=int, default=256)
    parser.add_argument('--replay-kl-games', type=int, default=120)
    parser.add_argument('--replay-kl-weight', type=float, default=0.04)
    parser.add_argument('--bc-kl-weight', type=float, default=0.05)
    parser.add_argument('--stepup-search-shards', type=int, default=6)
    parser.add_argument('--stepup-search-pairs', type=int, default=15)
    parser.add_argument('--tail-probe-prob', type=float, default=0.18)
    parser.add_argument('--kd-games', type=int, default=2400)
    parser.add_argument('--kd-epochs', type=int, default=5)
    parser.add_argument('--dev-pairs', type=int, default=200)
    parser.add_argument('--confirm-pairs', type=int, default=400)
    parser.add_argument('--workers', type=int, default=128)
    parser.add_argument('--device', default='cuda')
    args = parser.parse_args()

    work_dir = args.work_dir.resolve()
    work_dir.mkdir(parents=True, exist_ok=True)
    state_path = work_dir / 'ladder-state.json'
    lb_path = work_dir / 'leaderboard.md'
    pause_path = work_dir / 'PAUSE'
    rungs = [parse_rung_spec(s) for s in args.rungs.split(',') if s.strip()]

    state = json.loads(state_path.read_text()) if state_path.exists() else dict(
        status='starting',
        rungs=[r['tag'] for r in rungs],
        current_rung=None,
        champion_tag='V3.9-Student-256x4',
        champion_path=str(args.base_champion.resolve()),
        champion_sha256=sha256_file(args.base_champion),
        league_opponents=[
            str(p.resolve()) for p in dict.fromkeys(
                [args.base_champion, args.g09_anchor, *args.extra_init_opponents]
            )
        ],
        completed_rungs=[],
        history=[],
    )

    def save_state(status_msg=None):
        if status_msg:
            state['status'] = status_msg
        state['updated_at'] = time.time()
        write_json_atomic(state_path, state)
        lb_path.write_text(render_leaderboard(state))

    save_state('running')

    for r_idx, rung in enumerate(rungs):
        if pause_path.exists():
            save_state('paused')
            print('PAUSE file detected; stopping cleanly at rung boundary.', flush=True)
            return
        if rung['tag'] in state.get('completed_rungs', []):
            continue

        r_tag = rung['tag']
        hp = rung_hyperparams(rung)
        rung_dir = work_dir / f'rung-{r_idx:02d}-{r_tag}'
        rung_dir.mkdir(parents=True, exist_ok=True)
        state['current_rung'] = r_tag
        save_state(f'rung-{r_tag}:stepup')

        # 1. Step-Up Search Targets (reuse clean P2 shards on Rung 0 if provided, skip if requested; fresh 180g harvest on higher rungs).
        if r_idx == 0 and args.initial_search_targets:
            search_shards = [p.resolve() for p in args.initial_search_targets if p.exists()]
        elif r_idx == 0 and args.skip_rung0_harvest:
            search_shards = []
        else:
            save_state(f'rung-{r_tag}:harvest')
            search_shards = harvest_stepup_shards(
                Path(state['champion_path']),
                rung_dir / 'stepup-harvest',
                rung_idx=r_idx,
                shards=args.stepup_search_shards,
                pairs_per_shard=args.stepup_search_pairs,
                tail_probe_prob=args.tail_probe_prob,
                workers=args.workers,
                device=args.device,
            )

        # 2. Lossless Dual-Temp KD (+ 30% Full-Chain Soft-Q) Scale-Up Warm-Start.
        init_ckpt = rung_dir / f'init-{r_tag}.pt'
        if not init_ckpt.exists():
            save_state(f'rung-{r_tag}:kd-warmstart')
            kd_cmd = [
                sys.executable, '-u', ROOT / 'distill_student.py',
                '--teacher', state['champion_path'],
                '--output', str(init_ckpt),
                '--width', str(rung['width']),
                '--layers', str(rung['layers']),
                '--heads', str(rung['heads']),
                '--games', str(args.kd_games),
                '--seed-base', str(ladder_seeds(r_idx, 0)['kd_seed']),
                '--hist-opponents', f'unified:{args.g09_anchor}', f'unified:{args.g07_anchor}', f'unified:{args.morale_opponent}',
                '--epochs', str(args.kd_epochs),
                '--batch-size', str(hp['kd_batch']),
                '--lr', str(hp['kd_lr']),
                '--workers', str(args.workers),
                '--device', args.device,
            ]
            if rung['cand_entity_attn']:
                kd_cmd.append('--cand-entity-attn')
            if search_shards:
                kd_cmd.extend([
                    '--search-targets', *[str(s) for s in search_shards],
                    '--search-mix-ratio', '0.30',
                    '--tau-q', '0.10',
                    '--rank-weight', '0.25',
                ])
            run_cmd(kd_cmd)

        # Quick Dev verification of warm-start fidelity.
        init_dev_json = rung_dir / f'dev-init-{r_tag}.json'
        init_label = f'{r_tag}-kd-init'
        if not any(h['label'] == init_label for h in state['history']):
            ev_init = eval_against_panel(
                init_ckpt, Path(state['champion_path']), args.g09_anchor, args.g07_anchor,
                seed_base=ladder_seeds(r_idx, 0)['dev_seed'], pairs=args.dev_pairs,
                out_json=init_dev_json, base_json=rung_dir / f'dev-base-init-{r_tag}.json',
                workers=args.workers, device=args.device,
            )
            kd_best = json.loads(Path(str(init_ckpt) + '.json').read_text()).get('best', {})
            state['history'].append(dict(
                label=init_label, rung=r_tag, path=str(init_ckpt),
                kd_best=kd_best, dev=ev_init, promoted=False, reason='warm-start',
            ))
            save_state(f'rung-{r_tag}:warmstart-done')

        # Current active rung working checkpoint starts at init_ckpt (or latest promoted checkpoint in this rung).
        rung_active_ckpt = Path(state.get(f'rung_active_{r_tag}', str(init_ckpt)))
        if not rung_active_ckpt.exists():
            rung_active_ckpt = init_ckpt
        consecutive_misses = int(state.get(f'rung_misses_{r_tag}', 0))

        # 3. Continuous Multi-Block Short Pure-Terminal Replay-KL PPO (Zero Inter-Block Compression!).
        for b_idx in range(1, args.max_blocks_per_rung + 1):
            if pause_path.exists():
                save_state('paused')
                print(f'PAUSE file detected before {r_tag} block {b_idx}; stopping cleanly.', flush=True)
                return
            b_label = f'{r_tag}-b{b_idx:02d}'
            if any(h['label'] == b_label for h in state['history']):
                continue
            if consecutive_misses >= args.plateau_blocks:
                print(f'[{r_tag}] Plateau reached ({consecutive_misses} misses); stepping up to next rung.', flush=True)
                break

            seeds = ladder_seeds(r_idx, b_idx)
            b_dir = rung_dir / f'block-{b_idx:02d}'
            ppo_dir = b_dir / 'ppo'
            b_dir.mkdir(parents=True, exist_ok=True)
            lr_scale = 0.7 ** consecutive_misses
            actor_lr = hp['ppo_actor_lr'] * lr_scale

            # Pick up to 4 most recent distinct modern anchors for the league slot.
            modern_pool = [p for p in state['league_opponents'][-4:] if Path(p).exists()]
            save_state(f'{b_label}:ppo')

            # Skip PPO if stripped candidate weights for r_mid & final round already exported.
            r_mid = min(max(2, args.rounds_per_block - 2), max(2, ((args.rounds_per_block * 3) // 5 // 2) * 2))
            cand_weights = {
                r_mid: b_dir / f'{b_label}-r{r_mid:02d}-weights.pt',
                args.rounds_per_block: b_dir / f'{b_label}-r{args.rounds_per_block:02d}-weights.pt',
            }
            if not all(p.exists() for p in cand_weights.values()):
                ppo_cmd = [
                    sys.executable, '-u', ROOT / 'run-v33.py',
                    str(ppo_dir),
                    '--initial', str(rung_active_ckpt),
                    '--mode', 'main',
                    '--revision', f'v40-{b_label}',
                    '--games', str(args.games_per_round),
                    '--workers', str(args.workers),
                    '--batch', str(hp['ppo_batch']),
                    '--epochs', '2',
                    '--total-rounds', str(args.rounds_per_block),
                    '--eval-every', str(args.rounds_per_block),
                    '--eval-pairs', '60',
                    '--device', args.device,
                    '--actor-lr', f'{actor_lr:.3e}',
                    '--critic-lr', f"{hp['ppo_critic_lr']:.3e}",
                    '--target-kl', '0.025',
                    '--trace-lambda', '0.95',
                    '--morale-schedule', '1:0.0',
                    '--entropy-schedule', '1:0.004',
                    '--bc-anchor', str(rung_active_ckpt),
                    '--bc-kl-schedule', f'1:{args.bc_kl_weight}',
                    '--replay-kl-games', str(args.replay_kl_games),
                    '--replay-kl-weight', str(args.replay_kl_weight),
                    '--replay-kl-batch', '64',
                    '--replay-kl-seed-base', str(seeds['replay_seed']),
                    '--skill-kl-mult', '1.5',
                    '--ordinary-kl-mult', '1.0',
                    '--privileged-critic',
                    '--belief-loss-weight', '0.12',
                    '--critic-updates', '40',
                    '--lr-schedule', 'cosine',
                    '--min-lr-ratio', '0.35',
                    '--legacy-guard',
                    '--synergy-mix', '0.4',
                    '--cup-opponent', str(args.g07_anchor),
                    '--morale-opponent', str(args.morale_opponent),
                    '--seed-base', str(seeds['ppo_seed']),
                    '--dev-seed-base', str(seeds['ppo_dev_seed']),
                    '--keep-every', '2',
                    '--use-bf16',
                ]
                if modern_pool:
                    ppo_cmd.extend(['--extra-opponents', *modern_pool])
                run_cmd(ppo_cmd)
                for rn, dst_w in cand_weights.items():
                    src_r = ppo_dir / f'round-{rn:06d}.pt'
                    if src_r.exists() and not dst_w.exists():
                        export_weights_only(src_r, dst_w)
                prune_ppo_optimizer_checkpoints(ppo_dir)

            # Dev screen (400g/opp) between r_mid and final round to pick the sharper block candidate.
            save_state(f'{b_label}:dev')
            inc_ckpt = Path(state['champion_path'])
            dev_results = {}
            for rn, w_path in cand_weights.items():
                if not w_path.exists():
                    continue
                dev_results[rn] = eval_against_panel(
                    w_path, inc_ckpt, args.g09_anchor, args.g07_anchor,
                    seed_base=seeds['dev_seed'], pairs=args.dev_pairs,
                    out_json=b_dir / f'dev-r{rn:02d}.json',
                    base_json=b_dir / 'dev-base-incumbent.json',
                    workers=args.workers, device=args.device,
                )
            best_rn = max(dev_results.keys(), key=lambda rn: composite_gain(dev_results[rn]))
            best_w = cand_weights[best_rn]
            best_dev = dev_results[best_rn]

            # Independent Confirmation (800g/opp fresh seeds) promotion gate.
            save_state(f'{b_label}:confirm')
            conf_ev = eval_against_panel(
                best_w, inc_ckpt, args.g09_anchor, args.g07_anchor,
                seed_base=seeds['confirm_seed'], pairs=args.confirm_pairs, confirm=True,
                out_json=b_dir / f'confirm-r{best_rn:02d}.json',
                base_json=b_dir / 'confirm-base-incumbent.json',
                workers=args.workers, device=args.device,
            )
            promoted, reason = decide_v40_promotion(conf_ev)
            sha = sha256_file(best_w)
            if promoted:
                champ_dst = work_dir / 'champion.pt'
                tmp_c = work_dir / 'champion.pt.tmp'
                shutil.copyfile(best_w, tmp_c)
                tmp_c.replace(champ_dst)
                # Also save a named immutable archive copy inside block dir
                shutil.copyfile(Path(str(best_w) + '.json'), Path(str(champ_dst) + '.json'))
                prev_champ = state['champion_path']
                if prev_champ not in state['league_opponents']:
                    state['league_opponents'].append(prev_champ)
                state['champion_tag'] = f'{b_label}-r{best_rn:02d}'
                state['champion_path'] = str(best_w)
                state['champion_sha256'] = sha
                rung_active_ckpt = best_w
                consecutive_misses = 0
                print(f'[{b_label}-r{best_rn:02d}] PROMOTED! {reason} sha={sha[:12]}', flush=True)
            else:
                consecutive_misses += 1
                print(f'[{b_label}-r{best_rn:02d}] NOT PROMOTED ({consecutive_misses}/{args.plateau_blocks}): {reason}', flush=True)

            state[f'rung_active_{r_tag}'] = str(rung_active_ckpt)
            state[f'rung_misses_{r_tag}'] = consecutive_misses
            state['history'].append(dict(
                label=b_label,
                rung=r_tag,
                selected_round=best_rn,
                path=str(best_w),
                sha256=sha,
                actor_lr=actor_lr,
                dev=best_dev,
                confirm=conf_ev,
                promoted=promoted,
                reason=reason,
            ))
            save_state(f'{b_label}:done')

            # Delete non-selected block candidate weight to conserve /tmp disk.
            for rn, w_path in cand_weights.items():
                if rn != best_rn and w_path.exists():
                    w_path.unlink(missing_ok=True)
                    Path(str(w_path) + '.json').unlink(missing_ok=True)

        state.setdefault('completed_rungs', []).append(r_tag)
        save_state(f'rung-{r_tag}:complete')

    save_state('complete')
    print('=== V4.0 PROGRESSIVE SCALE-UP LADDER COMPLETE ===', flush=True)


if __name__ == '__main__':
    main()

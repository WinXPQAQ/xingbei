"""V3.9 Round-3 Consensus Full Pipeline:
  P2 (Clean H=0 Full-Chain Adaptive Search Harvest on zero-hardcoding G09-3328)
  + P3 (M0-D / M1a-D / M2-384x6 Dual-Temp KD + Soft-Q)
  + P4 (2x2 Short 10-Round G09-Anchored PPO: M0-D-R / M2-R / M2-D-R)
  + P5 (384x6 Teacher -> 256x4 Student 70/30 Compression Distillation)
  + Independent Confirmation (1940000000) & ONE-SHOT Sealed Blind Holdout V2 (1985000000).
"""
import argparse
import json
import subprocess
import sys
import time
from pathlib import Path

import torch

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from checkpoint_io import save_checkpoint
from model import EntityPolicy, upgrade_checkpoint_v39_interactions
from run_v39_p0_p1 import paired_bootstrap_delta, run_cmd
from v33_opponents import load_unified_checkpoint


def make_interaction_upgrade(src_ckpt: Path, dst_ckpt: Path, *, cand_entity_attn: bool, cand_self_attn: bool):
    if dst_ckpt.exists():
        return
    cp = torch.load(src_ckpt, map_location='cpu', weights_only=True)
    up = upgrade_checkpoint_v39_interactions(
        cp, cand_entity_attn=cand_entity_attn, cand_self_attn=cand_self_attn,
    )
    save_checkpoint(dst_ckpt, up, up.get('v39_interaction_upgrade', {}))


def train_leaf_critic(base_ckpt: Path, out_ckpt: Path, *, critic_width=None, critic_layers=None, critic_heads=None,
                      games=1600, workers=128, device='cuda', seed_base=1540000000):
    """Train Critic (same size or asymmetric 384x6) on 50% early + 50% mid/late states with true terminal returns."""
    if out_ckpt.exists():
        return json.loads(Path(str(out_ckpt) + '.json').read_text())
    from archetypes import synergy_roster
    from champions import MENU_VERSION
    from critic import fit_critic
    from league import roster
    from learning import make_optimizers, training_samples
    from pool import GameRuntime
    import random as _rnd

    base_model, vocab, cp = load_unified_checkpoint(base_ckpt)
    if critic_width is not None and critic_width != base_model.critic_width:
        cfg = dict(cp['config'])
        cfg['v34'] = True
        cfg['v36_ctde'] = True
        cfg['critic_width'] = int(critic_width)
        cfg['critic_layers'] = int(critic_layers or base_model.critic_layers)
        cfg['critic_heads'] = int(critic_heads or (6 if critic_width == 384 else 8))
        model = EntityPolicy(**cfg)
        sd = model.state_dict()
        base_sd = base_model.state_dict()
        for k, v in base_sd.items():
            if k in sd and sd[k].shape == v.shape and not k.startswith(('critic.', 'value.', 'v34_critic_cond.', 'v36_priv_critic.')):
                sd[k] = v.clone()
        model.load_state_dict(sd, strict=True)
    else:
        model = base_model

    cfgs = [dict(
        seed=seed_base + i,
        heroIds=list(synergy_roster(i) if i % 2 == 0 else roster(i)),
        start=i % 6, revision='v39-critic-fit', ruleVariant='standard',
        decisionMode='hierarchical-v3', mixedSeatsV3=True, menuVersion=MENU_VERSION,
        profile=False, capture=False, enablePublicFaceMemory=True, privilegedCritic=True,
        seatPolicies=['model'] * 6, opponent='self', learnerSeats=[0, 1, 2, 3, 4, 5],
    ) for i in range(games)]

    all_rows = []
    with GameRuntime() as rt:
        for s0 in range(0, len(cfgs), 400):
            ch = cfgs[s0:s0 + 400]
            out = rt.run(base_model, vocab, ch, workers=workers, device=device, binary=True, trajectory=True)
            all_rows.extend(training_samples(out['results'], method='mc'))

    mid_late = [r for r in all_rows if (r.get('learning') or {}).get('turn', 0) >= 8]
    early = [r for r in all_rows if (r.get('learning') or {}).get('turn', 0) < 8]
    rng = _rnd.Random(20261213)
    rng.shuffle(mid_late)
    rng.shuffle(early)
    half = min(len(mid_late), len(early), 80000)
    fit_rows = early[:half] + mid_late[:half] if half >= 5000 else all_rows[:160000]
    rng.shuffle(fit_rows)

    model.to(device)
    lr = 2e-4 if (critic_width is not None and critic_width != base_model.critic_width) else 6e-5
    max_upd = 320 if (critic_width is not None and critic_width != base_model.critic_width) else 140
    opts = make_optimizers(model, actor_lr=1e-5, critic_lr=lr)
    metrics = fit_critic(model, vocab, opts['critic'], fit_rows, batch_size=256, device=device, max_updates=max_upd, loss='mse')
    saved = model.checkpoint(vocab)
    for k in ('revision', 'rule_variant', 'menuVersion'):
        if k in cp:
            saved[k] = cp[k]
    saved['v39_critic_upgrade'] = dict(critic_width=model.critic_width, critic_layers=model.critic_layers, metrics=metrics)
    save_checkpoint(out_ckpt, saved, metrics)
    return metrics


def eval_panel(ckpt: Path, g09: Path, g07: Path, seed_str: str, out_json: Path, base_rep: dict, workers: int, device: str, pairs: int = 200):
    if not out_json.exists():
        run_cmd([
            sys.executable, '-u', ROOT / 'eval_health.py',
            '--candidate', f'unified:{ckpt}',
            '--opponents', f'unified:{g09}', f'unified:{g07}', 'handwritten-v3',
            '--pairs', str(pairs), '--seed-base', seed_str,
            '--workers', str(workers), '--device', device,
            '--output', out_json, '--markdown', out_json.with_suffix('.md'),
        ])
    ev = json.loads(out_json.read_text())
    k_g09 = next(k for k in ev['opponents'] if 'g09' in k.lower() or 'champion' in k.lower())
    k_g07 = next(k for k in ev['opponents'] if 'g07' in k.lower())
    base_g07_k = next(k for k in base_rep['opponents'] if 'g07' in k.lower())
    return dict(
        vs_g09=ev['opponents'][k_g09]['win_rate'],
        vs_g09_ci=ev['opponents'][k_g09]['paired_seed_interval95'],
        vs_g07=ev['opponents'][k_g07]['win_rate'],
        delta_g07=paired_bootstrap_delta(ev['opponents'][k_g07]['pair_outcomes'], base_rep['opponents'][base_g07_k]['pair_outcomes']),
        vs_hw=ev['opponents']['handwritten-v3']['win_rate'],
        delta_hw=paired_bootstrap_delta(ev['opponents']['handwritten-v3']['pair_outcomes'], base_rep['opponents']['handwritten-v3']['pair_outcomes']),
        hw_p10=ev['opponents']['handwritten-v3']['hero_balance']['p10'],
        hw_min=ev['opponents']['handwritten-v3']['hero_balance']['min'],
        refine_pt=ev['opponents']['handwritten-v3']['refine']['refine_per_turn'],
        active_ref=ev['opponents']['handwritten-v3']['refine']['active_heroes'],
        truncated=sum(od['truncated'] for od in ev['opponents'].values()),
    )


def run_short_ppo(init_ckpt: Path, g09_anchor: Path, g07_anchor: Path, morale_opp: Path, out_dir: Path,
                  *, rounds=10, games=256, actor_lr=1.5e-5, morale_weight=0.0, seed_base=1780000000, workers=128, device='cuda'):
    """Run short 10-round G09-anchored PPO (saves every 2 rounds, returns best/final checkpoint paths)."""
    final_ckpt = out_dir / f'round-{rounds:06d}.pt'
    if not final_ckpt.exists():
        run_cmd([
            sys.executable, '-u', ROOT / 'run-v33.py',
            str(out_dir),
            '--initial', str(init_ckpt),
            '--mode', 'main',
            '--revision', f'v39-ppo-{out_dir.name}',
            '--games', str(games),
            '--workers', str(workers),
            '--batch', '256',
            '--epochs', '2',
            '--total-rounds', str(rounds),
            '--eval-every', str(rounds),
            '--eval-pairs', '60',
            '--device', device,
            '--actor-lr', str(actor_lr),
            '--critic-lr', '6e-5',
            '--target-kl', '0.025',
            '--trace-lambda', '0.95',
            '--morale-schedule', f'1:{morale_weight}',
            '--entropy-schedule', '1:0.004',
            '--bc-anchor', str(g09_anchor),
            '--bc-kl-schedule', '1:0.06',
            '--skill-kl-mult', '1.5',
            '--ordinary-kl-mult', '1.0',
            '--privileged-critic',
            '--belief-loss-weight', '0.12',
            '--critic-updates', '40',
            '--lr-schedule', 'cosine',
            '--min-lr-ratio', '0.35',
            '--legacy-guard',
            '--synergy-mix', '0.4',
            '--cup-opponent', str(g07_anchor),
            '--morale-opponent', str(morale_opp),
            '--seed-base', str(seed_base),
            '--dev-seed-base', '1880000000',
            '--keep-every', '2',
        ])
    return final_ckpt


def model_score(ev: dict) -> float:
    return 0.45 * ev['vs_g09'] + 0.30 * ev['vs_g07'] + 0.25 * ev['vs_hw']


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--work-dir', type=Path, required=True)
    parser.add_argument('--g09-clean', type=Path, required=True)
    parser.add_argument('--g07-anchor', type=Path, required=True)
    parser.add_argument('--morale-opponent', type=Path, required=True)
    parser.add_argument('--search-teacher', type=Path, default=None, help='Optional upgraded-Critic ckpt for P2 search')
    parser.add_argument('--rollout-horizon', type=int, default=0, help='0 = full terminal rollouts (zero Critic bias!)')
    parser.add_argument('--p2-shards', type=int, default=4, help='Shards x 2*pairs games for P2 harvest')
    parser.add_argument('--p2-pairs-per-shard', type=int, default=50)
    parser.add_argument('--samples', type=int, default=8)
    parser.add_argument('--samples-refine', type=int, default=24)
    parser.add_argument('--max-nodes-per-game', type=int, default=30)
    parser.add_argument('--kd-games', type=int, default=2000)
    parser.add_argument('--kd-epochs', type=int, default=5)
    parser.add_argument('--ppo-rounds', type=int, default=10)
    parser.add_argument('--workers', type=int, default=128)
    parser.add_argument('--device', default='cuda')
    parser.add_argument('--confirm-pairs', type=int, default=400)
    parser.add_argument('--blind-pairs', type=int, default=300)
    args = parser.parse_args()

    p2_dir = args.work_dir / 'p2-harvest'
    p3_dir = args.work_dir / 'p3-models'
    p4_dir = args.work_dir / 'p4-ppo'
    p5_dir = args.work_dir / 'p5-compress'
    final_dir = args.work_dir / 'final-eval'
    for d in (p2_dir, p3_dir, p4_dir, p5_dir, final_dir):
        d.mkdir(parents=True, exist_ok=True)

    summary_path = args.work_dir / 'v39-master-summary.json'
    summary = json.loads(summary_path.read_text()) if summary_path.exists() else {}

    def save_sum():
        summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + '\n')

    # --- Shared Dev Panel (seed=1926000000, 200 pairs = 400g/opp) ---
    dev_seed = '1926000000'
    base_dev_json = p3_dir / 'dev-base-g09.json'
    if not base_dev_json.exists():
        run_cmd([
            sys.executable, '-u', ROOT / 'eval_health.py',
            '--candidate', f'unified:{args.g09_clean}',
            '--opponents', f'unified:{args.g07_anchor}', 'handwritten-v3',
            '--pairs', '200', '--seed-base', dev_seed,
            '--workers', str(args.workers), '--device', args.device,
            '--output', base_dev_json, '--markdown', base_dev_json.with_suffix('.md'),
        ])
    base_dev = json.loads(base_dev_json.read_text())
    models_res = summary.setdefault('models', {})

    # --- P3-a FIRST (fast 15-min feedback): M2 (384x6, 6h) Dual-Temp Full-State KD Warm-Start ---
    m2_init = p3_dir / 'M2-384x6-kd-init.pt'
    if not m2_init.exists():
        print(f'=== P3-a: M2 (384x6, 6h) Dual-Temp KD Warm-Start ({args.kd_games}g, {args.kd_epochs}ep) ===', flush=True)
        run_cmd([
            sys.executable, '-u', ROOT / 'distill_student.py',
            '--teacher', str(args.g09_clean),
            '--output', str(m2_init),
            '--width', '384', '--layers', '6', '--heads', '6',
            '--games', str(args.kd_games),
            '--epochs', str(args.kd_epochs),
            '--batch-size', '512',
            '--lr', '2e-4',
            '--hist-opponents', f'unified:{args.g07_anchor}', f'unified:{args.morale_opponent}',
            '--workers', str(args.workers),
            '--device', args.device,
        ])
    if 'M2-kd-init' not in models_res:
        kd_meta = json.loads(Path(str(m2_init) + '.json').read_text())['best']
        ev = eval_panel(m2_init, args.g09_clean, args.g07_anchor, dev_seed, p3_dir / 'dev-M2-kd-init.json', base_dev, args.workers, args.device)
        models_res['M2-kd-init'] = dict(path=str(m2_init), kd_best=kd_meta, dev=ev)
        save_sum()
        print(f'[M2-kd-init] top1={kd_meta["top1_agreement"]} kl1={kd_meta["val_kl1"]} vsG09={ev["vs_g09"]} vsG07={ev["vs_g07"]} vsHW={ev["vs_hw"]}', flush=True)

    # --- P2: Clean Zero-Hardcoding Full-Chain Adaptive Search Harvest ---
    search_ckpt = args.search_teacher or args.g09_clean
    print(f'=== P2: Clean H={args.rollout_horizon} Full-Chain Adaptive Search ({args.p2_shards}x{args.p2_pairs_per_shard*2}g) ===', flush=True)
    shard_paths = []
    shard_stats = []
    for s_idx in range(args.p2_shards):
        t_path = p2_dir / f'targets-shard-{s_idx:02d}.pt'
        j_path = p2_dir / f'harvest-shard-{s_idx:02d}.json'
        if not t_path.exists():
            seed_b = 1470000000 + s_idx * 10000
            run_cmd([
                sys.executable, '-u', ROOT / 'search_v36.py',
                '--candidate', f'unified:{search_ckpt}',
                '--suite', 'harvest',
                '--pairs', str(args.p2_pairs_per_shard),
                '--synergy-fraction', '0.5',
                '--curated-fraction', '0.15',
                '--seed-base', str(seed_b),
                '--samples', str(args.samples),
                '--samples-refine', str(args.samples_refine),
                '--max-top1-prob', '0.84',
                '--min-cand-prob', '0.05',
                '--top-k', '3',
                '--margin', '0.075',
                '--z', '1.65',
                '--belief-mode', 'model',
                '--rollout-horizon', str(args.rollout_horizon),
                '--rollout-value-mode', 'priv' if args.rollout_horizon > 0 else 'critic',
                '--max-nodes-per-game', str(args.max_nodes_per_game),
                '--tail-probe-prob', '0.15',
                '--high-conf-audit-rate', '0.05',
                '--full-chain-search',
                '--save-all-searched',
                '--workers', str(args.workers),
                '--device', args.device,
                '--revision', f'v39-p2-h{args.rollout_horizon}-s{s_idx:02d}',
                '--save-targets', t_path,
                '--output', j_path,
                '--markdown', p2_dir / f'harvest-shard-{s_idx:02d}.md',
            ])
        shard_paths.append(t_path)
        hd = json.loads(j_path.read_text())['matches']['harvest_self']
        shard_stats.append(dict(
            shard=s_idx, wr=hd['search']['win_rate'], wins=hd['search']['wins'], games=hd['search']['games'],
            wall_s=hd.get('search_seconds'), stats=hd['search_stats'],
        ))
    tot_w = sum(x['wins'] for x in shard_stats)
    tot_g = sum(x['games'] for x in shard_stats)
    summary['p2_harvest'] = dict(
        horizon=args.rollout_horizon, shards=len(shard_paths),
        unbiased_search_vs_plain_wr=round(tot_w / max(1, tot_g), 4),
        wins=tot_w, games=tot_g, per_shard=shard_stats,
    )
    save_sum()
    print(f'[P2] Unbiased H={args.rollout_horizon} Full-Chain Search vs Plain = {tot_w}/{tot_g} ({tot_w/max(1,tot_g):.4f})', flush=True)

    # --- P3-b: Clean H=0 Soft-Q + Rank + Aux-Q Distill on M0 (256x4), M1a (256x4+CE), M2 (384x6) ---
    m1a_init = p3_dir / 'M1a-256x4-ce-init.pt'
    make_interaction_upgrade(args.g09_clean, m1a_init, cand_entity_attn=True, cand_self_attn=False)

    softq_base = [
        '--loss-mode', 'soft_q',
        '--tau-q', '0.10',
        '--shrink-mode', 'snr',
        '--gap-ref', '0.15',
        '--rank-weight', '0.25',
        '--aux-q-weight', '0.20',
        '--anchor-kl-weight', '0.3',
        '--max-anchor-kl', '0.045',
        '--skill-kl-mult', '1.0',
        '--steps', '600',
        '--batch-size', '64',
        '--anchor-games', '140',
        '--select-by', 'soft_q',
        '--eval-every', '60',
        '--workers', str(args.workers),
        '--device', args.device,
    ]
    distill_specs = [
        ('M0-D-256x4', args.g09_clean, p3_dir / 'M0-D-256x4.pt', '1.5e-5'),
        ('M1a-D-256x4-ce', m1a_init, p3_dir / 'M1a-D-256x4-ce.pt', '2.5e-5'),
        ('M2-D-384x6', m2_init, p3_dir / 'M2-D-384x6.pt', '1.5e-5'),
    ]
    for tag, init_p, out_p, lr_str in distill_specs:
        if not out_p.exists():
            print(f'=== P3-b Soft-Q+Rank+Aux Distill on Clean H={args.rollout_horizon} Targets: {tag} ===', flush=True)
            run_cmd([
                sys.executable, '-u', ROOT / 'distill_search.py',
                '--checkpoint', str(init_p),
                '--targets', *[str(s) for s in shard_paths],
                '--output', str(out_p),
                '--lr', lr_str,
                *softq_base,
            ])
        if tag not in models_res:
            drep = json.loads(Path(str(out_p) + '.json').read_text())['best']
            ev = eval_panel(out_p, args.g09_clean, args.g07_anchor, dev_seed, p3_dir / f'dev-{tag}.json', base_dev, args.workers, args.device)
            models_res[tag] = dict(path=str(out_p), distill_best=drep, dev=ev)
            save_sum()
            print(f'[{tag}] netQ={drep.get("val_net_q_gain")} reg={drep.get("val_expected_regret")} vsG09={ev["vs_g09"]} vsG07={ev["vs_g07"]} vsHW={ev["vs_hw"]}', flush=True)

    # --- P4: 2x2 Short 10-Round G09-Anchored PPO (M0-D-R, M2-R, M2-D-R + M2-D-R-m04 morale control) ---
    ppo_specs = [
        ('M0-D-R-256x4', Path(models_res['M0-D-256x4']['path']), p4_dir / 'm0-d-r', 2.0e-5, 0.0, 1781000000),
        ('M2-R-384x6', m2_init, p4_dir / 'm2-r', 1.2e-5, 0.0, 1782000000),
        ('M2-D-R-384x6', Path(models_res['M2-D-384x6']['path']), p4_dir / 'm2-d-r', 1.2e-5, 0.0, 1783000000),
        ('M2-D-R-m04-384x6', Path(models_res['M2-D-384x6']['path']), p4_dir / 'm2-d-r-m04', 1.2e-5, 0.04, 1784000000),
    ]
    for tag, init_p, out_d, lr_val, mw, sb in ppo_specs:
        print(f'=== P4 Short {args.ppo_rounds}-Round PPO: {tag} (lr={lr_val}, morale={mw}) ===', flush=True)
        run_short_ppo(
            init_p, args.g09_clean, args.g07_anchor, args.morale_opponent, out_d,
            rounds=args.ppo_rounds, games=256, actor_lr=lr_val, morale_weight=mw,
            seed_base=sb, workers=args.workers, device=args.device,
        )
        # Evaluate round 6 and round 10 to catch peak before any drift!
        best_r_tag, best_r_ev, best_r_path = None, None, None
        for r_num in (6, args.ppo_rounds):
            r_ckpt = out_d / f'round-{r_num:06d}.pt'
            if not r_ckpt.exists():
                continue
            r_key = f'{tag}-r{r_num:02d}'
            if r_key not in models_res:
                ev = eval_panel(r_ckpt, args.g09_clean, args.g07_anchor, dev_seed, p4_dir / f'dev-{r_key}.json', base_dev, args.workers, args.device)
                models_res[r_key] = dict(path=str(r_ckpt), dev=ev)
                save_sum()
                print(f'[{r_key}] vsG09={ev["vs_g09"]} vsG07={ev["vs_g07"]} vsHW={ev["vs_hw"]}', flush=True)
            if best_r_ev is None or model_score(models_res[r_key]['dev']) > model_score(best_r_ev):
                best_r_tag, best_r_ev, best_r_path = r_key, models_res[r_key]['dev'], r_ckpt

    # --- P5: Teacher (Best 384x6) -> Fast 256x4 Student 70/30 Compression Distillation ---
    tags_384 = [t for t in models_res if '384x6' in t and not t.endswith('-kd-init')]
    best_384_tag = max(tags_384, key=lambda t: model_score(models_res[t]['dev']))
    best_384_path = Path(models_res[best_384_tag]['path'])
    stu_ckpt = p5_dir / 'Student-256x4-from-384.pt'
    print(f'=== P5 Compression Distillation: {best_384_tag} (384x6) -> 256x4 Student (70% KD + 30% Clean H={args.rollout_horizon} Soft-Q) ===', flush=True)
    if not stu_ckpt.exists():
        run_cmd([
            sys.executable, '-u', ROOT / 'distill_student.py',
            '--teacher', str(best_384_path),
            '--init-student', str(args.g09_clean),
            '--output', str(stu_ckpt),
            '--games', str(args.kd_games),
            '--hist-opponents', f'unified:{args.g07_anchor}', f'unified:{args.morale_opponent}',
            '--search-targets', *[str(s) for s in shard_paths],
            '--search-mix-ratio', '0.30',
            '--tau-q', '0.10',
            '--rank-weight', '0.25',
            '--epochs', '4',
            '--batch-size', '512',
            '--lr', '8e-5',
            '--workers', str(args.workers),
            '--device', args.device,
        ])
    if 'Student-256x4-from-384' not in models_res:
        kd_meta = json.loads(Path(str(stu_ckpt) + '.json').read_text())['best']
        ev = eval_panel(stu_ckpt, args.g09_clean, args.g07_anchor, dev_seed, p5_dir / 'dev-Student-256x4.json', base_dev, args.workers, args.device)
        models_res['Student-256x4-from-384'] = dict(path=str(stu_ckpt), teacher=best_384_tag, kd_best=kd_meta, dev=ev)
        save_sum()
        print(f'[Student-256x4] top1={kd_meta["top1_agreement"]} kl1={kd_meta["val_kl1"]} vsG09={ev["vs_g09"]} vsG07={ev["vs_g07"]} vsHW={ev["vs_hw"]}', flush=True)

    # --- Independent Confirmation (seed=1940000000, confirm_pairs) on Top-2 Overall + Best 256x4 ---
    trained = [t for t in models_res if not t.endswith('-kd-init')]
    ranked = sorted(trained, key=lambda t: model_score(models_res[t]['dev']), reverse=True)
    confirm_set = []
    for t in ranked[:2]:
        confirm_set.append(t)
    # Always ensure best 256x4 is included in confirmation if top-2 are both 384x6!
    best_256 = max([t for t in trained if '256x4' in t], key=lambda t: model_score(models_res[t]['dev']))
    if best_256 not in confirm_set:
        confirm_set.append(best_256)
    print(f'=== Independent Confirmation (seed=1940000000, {args.confirm_pairs} pairs): {confirm_set} ===', flush=True)
    conf_base_json = final_dir / 'confirm-base-g09.json'
    if not conf_base_json.exists():
        run_cmd([
            sys.executable, '-u', ROOT / 'eval_health.py',
            '--candidate', f'unified:{args.g09_clean}',
            '--opponents', f'unified:{args.g07_anchor}', 'handwritten-v3',
            '--pairs', str(args.confirm_pairs), '--seed-base', '1940000000',
            '--workers', str(args.workers), '--device', args.device,
            '--output', conf_base_json, '--markdown', conf_base_json.with_suffix('.md'),
        ])
    conf_base = json.loads(conf_base_json.read_text())
    conf_res = summary.setdefault('independent_confirmation', {})
    for tag in confirm_set:
        if tag not in conf_res:
            ev = eval_panel(Path(models_res[tag]['path']), args.g09_clean, args.g07_anchor, '1940000000',
                            final_dir / f'confirm-{tag}.json', conf_base, args.workers, args.device, pairs=args.confirm_pairs)
            conf_res[tag] = dict(path=models_res[tag]['path'], eval=ev)
            save_sum()
            print(f'[CONFIRM {tag}] vsG09={ev["vs_g09"]} {ev["vs_g09_ci"]} vsG07={ev["vs_g07"]} vsHW={ev["vs_hw"]}', flush=True)

    # --- ONE-SHOT Sealed Blind Holdout V2 (seed=1985000000, blind_pairs) for single overall champion ---
    winner_tag = max(confirm_set, key=lambda t: model_score(conf_res[t]['eval']))
    print(f'=== ONE-SHOT SEALED BLIND HOLDOUT V2 (1985000000, {args.blind_pairs} pairs): {winner_tag} ===', flush=True)
    blind_base_json = final_dir / 'blind-v2-base-g09.json'
    if not blind_base_json.exists():
        run_cmd([
            sys.executable, '-u', ROOT / 'eval_health.py',
            '--candidate', f'unified:{args.g09_clean}',
            '--opponents', f'unified:{args.g07_anchor}', 'handwritten-v3',
            '--pairs', str(args.blind_pairs), '--seed-base', '1985000000',
            '--workers', str(args.workers), '--device', args.device,
            '--output', blind_base_json, '--markdown', blind_base_json.with_suffix('.md'),
        ])
    blind_base = json.loads(blind_base_json.read_text())
    if 'sealed_blind_v2' not in summary:
        ev = eval_panel(Path(models_res[winner_tag]['path']), args.g09_clean, args.g07_anchor, '1985000000',
                        final_dir / f'blind-v2-{winner_tag}.json', blind_base, args.workers, args.device, pairs=args.blind_pairs)
        summary['sealed_blind_v2'] = dict(winner_tag=winner_tag, path=models_res[winner_tag]['path'], eval=ev)
        save_sum()
        print(f'[BLIND V2 {winner_tag}] vsG09={ev["vs_g09"]} {ev["vs_g09_ci"]} vsG07={ev["vs_g07"]} vsHW={ev["vs_hw"]}', flush=True)

    print('=== V3.9 FULL P2-P5 + BLIND V2 COMPLETE ===', flush=True)


if __name__ == '__main__':
    main()

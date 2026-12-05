"""KL-Anchored Offline Expert Iteration (ExIt) Distillation from Belief-Guided Search Targets.

Fine-tunes an entity-v3.4/v3.6 checkpoint on statistically significant search overrides
and search-confirmed roots while strictly anchoring non-target states via mode-covering
forward KL KL(pi_base || pi_cur) over a balanced replay buffer of normal games.
"""
import argparse
import copy
import hashlib
import json
from pathlib import Path
import random
import time

import torch
import torch.nn.functional as F

from archetypes import synergy_roster
from champions import MENU_VERSION
from checkpoint_io import save_checkpoint
from league import roster
from learning import parameter_groups
from model import EntityPolicy
from pool import GameRuntime
from prepared import PreparedObservations
from v33_opponents import load_unified_checkpoint


HOLDOUT_SEED_BASE = 1980000000
SYNERGY_SEED_BASE = 1990000000
MIN_SEED_SEPARATION = 10_000_000


def collect_anchor_observations(model, vocab, *, games=160, seed_base=1490000000, workers=48, device='cuda', revision='v3.6-exit-anchor'):
    """Collect diverse normal self-play observations tagged by game index for disjoint train/val KL anchoring."""
    configs = []
    for i in range(games):
        heroes = list(synergy_roster(i) if i % 2 == 0 else roster(i))
        configs.append(dict(
            seed=seed_base + i,
            heroIds=heroes,
            start=i % 6,
            revision=revision,
            ruleVariant='standard',
            decisionMode='hierarchical-v3',
            mixedSeatsV3=True,
            menuVersion=MENU_VERSION,
            profile=False,
            capture=False,
            enablePublicFaceMemory=True,
            seatPolicies=['model'] * 6,
            opponent='self',
        ))
    obs_by_game = []
    with GameRuntime() as runtime:
        out = runtime.run(model, vocab, configs, workers=workers, device=device, binary=True, collect_states=True)
    for gi, res in enumerate(out['results']):
        if not res.get('terminated') or res.get('truncated'):
            continue
        game_obs = []
        for move in res.get('trajectory') or []:
            obs = move['observation']
            n_cands = obs['action_count'] if obs.get('wire') == 'tensor-v1' else len(obs['candidates'])
            if n_cands > 1:
                game_obs.append(obs)
        if game_obs:
            obs_by_game.append((gi, game_obs))
    return obs_by_game


def forward_kl(anchor_model, model, batch, skill_kl_mult=2.0, belief_kl_weight=0.0):
    valid = ~batch['mask'][:, batch['entities']:]
    multi = valid.sum(-1) > 1
    use_belief_kl = belief_kl_weight > 0 and getattr(model, 'v36_ctde', False) and getattr(anchor_model, 'v36_ctde', False)
    if use_belief_kl:
        with torch.no_grad():
            a_logits, a_belief = anchor_model.policy_and_belief_logits(batch)
        c_logits, c_belief = model.policy_and_belief_logits(batch)
    else:
        with torch.no_grad():
            a_logits = anchor_model.policy_logits(batch)
        c_logits = model.policy_logits(batch)
        a_belief = c_belief = None
    if not multi.any():
        pol_kl = c_logits.sum() * 0.0
    else:
        anchor_lp = a_logits.log_softmax(-1)
        cur_lp = c_logits.log_softmax(-1)
        safe_a = torch.where(valid, anchor_lp, torch.zeros_like(anchor_lp))
        safe_c = torch.where(valid, cur_lp, torch.zeros_like(cur_lp))
        a_prob = torch.where(valid, safe_a.exp(), torch.zeros_like(anchor_lp))
        per_kl = (a_prob * (safe_a - safe_c)).sum(-1).clamp_min(0.0)
        if skill_kl_mult > 1.0 and 'v3_action_family' in batch:
            af = batch['v3_action_family']
            has_skill = (valid & (af >= 2) & (af <= 4)).any(dim=-1)
            mult = torch.where(has_skill, float(skill_kl_mult), 1.0)
            pol_kl = (per_kl[multi] * mult[multi]).mean()
        else:
            pol_kl = per_kl[multi].mean()
    if use_belief_kl and a_belief is not None and c_belief is not None:
        # Preserve belief predictions under shared Actor encoder updates.
        b_mse = F.mse_loss(c_belief, a_belief)
        return pol_kl + belief_kl_weight * b_mse
    return pol_kl


def evaluate_distillation(model, anchor_model, target_prep, target_rows, anchor_prep, val_anchor_obs, *, batch_size=128, device='cuda'):
    was_training = model.training
    model.eval()
    total_ce = total_acc = total_ov_acc = total_ov_ce = total_cf_ce = 0.0
    total_n = total_ov_n = total_cf_n = 0
    with torch.no_grad():
        for start in range(0, len(target_rows), batch_size):
            chunk = target_rows[start:start + batch_size]
            batch = target_prep.collate([r['observation'] for r in chunk], device)
            logits = model.policy_logits(batch)
            y = torch.tensor([r['choice'] for r in chunk], dtype=torch.long, device=device)
            ce = F.cross_entropy(logits, y, reduction='none')
            preds = logits.argmax(-1)
            ce_list = ce.tolist()
            total_ce += sum(ce_list)
            total_acc += float((preds == y).sum().item())
            total_n += len(chunk)
            for p, t, c_val, r in zip(preds.tolist(), y.tolist(), ce_list, chunk):
                if r.get('is_override'):
                    total_ov_n += 1
                    total_ov_acc += int(p == t)
                    total_ov_ce += c_val
                else:
                    total_cf_n += 1
                    total_cf_ce += c_val
        kl_sum = 0.0
        belief_drift_sum = 0.0
        kl_batches = 0
        sample_obs = val_anchor_obs if len(val_anchor_obs) <= 2048 else val_anchor_obs[::max(1, len(val_anchor_obs) // 2048)][:2048]
        for start in range(0, len(sample_obs), batch_size):
            chunk = sample_obs[start:start + batch_size]
            batch = anchor_prep.collate(chunk, device)
            kl_sum += float(forward_kl(anchor_model, model, batch, skill_kl_mult=1.0, belief_kl_weight=0.0).item())
            if getattr(model, 'v36_ctde', False) and getattr(anchor_model, 'v36_ctde', False):
                b_drift = F.mse_loss(model.belief_logits(batch), anchor_model.belief_logits(batch))
                belief_drift_sum += float(b_drift.item())
            kl_batches += 1
    model.train(was_training)
    ov_ce = total_ov_ce / total_ov_n if total_ov_n else None
    cf_ce = total_cf_ce / total_cf_n if total_cf_n else None
    bal_ce = (0.5 * ov_ce + 0.5 * cf_ce) if (ov_ce is not None and cf_ce is not None) else (total_ce / max(1, total_n))
    return dict(
        val_ce=total_ce / max(1, total_n),
        val_confirmed_ce=cf_ce,
        val_override_ce=ov_ce,
        val_balanced_ce=bal_ce,
        val_acc=total_acc / max(1, total_n),
        val_override_acc=total_ov_acc / max(1, total_ov_n) if total_ov_n else None,
        val_anchor_kl=kl_sum / max(1, kl_batches),
        val_belief_mse=belief_drift_sum / max(1, kl_batches) if getattr(model, 'v36_ctde', False) else None,
    )


def distill(
    model,
    vocab,
    targets,
    anchor_observations,
    *,
    steps=400,
    batch_size=64,
    anchor_batch=128,
    lr=1.5e-5,
    anchor_kl_weight=2.0,
    belief_kl_weight=0.5,
    skill_kl_mult=2.0,
    max_anchor_kl=0.05,
    override_fraction=0.5,
    select_by='balanced',
    eval_every=40,
    device='cuda',
    seed=20261205,
):
    rng = random.Random(seed)
    torch.manual_seed(seed)
    if device == 'cuda':
        torch.cuda.manual_seed_all(seed)

    # Game-seed disjoint 90/10 train/val split for search targets.
    seeds = sorted({int(t['game_seed']) for t in targets})
    rng.shuffle(seeds)
    val_seeds = set(seeds[:max(1, len(seeds) // 10)])
    train_targets = [t for t in targets if int(t['game_seed']) not in val_seeds]
    val_targets = [t for t in targets if int(t['game_seed']) in val_seeds]
    if not train_targets or not val_targets:
        raise ValueError('Insufficient game seeds for train/val split')

    # Game-disjoint 85/15 train/val split for anchor observations (supports flat list or [(gi, obs_list)]).
    if anchor_observations and isinstance(anchor_observations[0], tuple):
        games_shuffled = list(anchor_observations)
        rng.shuffle(games_shuffled)
        n_val_g = max(1, len(games_shuffled) // 7)
        val_anchor_obs = [o for _, gobs in games_shuffled[:n_val_g] for o in gobs]
        train_anchor_obs = [o for _, gobs in games_shuffled[n_val_g:] for o in gobs]
        if not train_anchor_obs:
            train_anchor_obs = val_anchor_obs
    else:
        shuffled_a = list(anchor_observations)
        rng.shuffle(shuffled_a)
        split_a = max(1, len(shuffled_a) // 7)
        val_anchor_obs = shuffled_a[:split_a]
        train_anchor_obs = shuffled_a[split_a:] or val_anchor_obs

    train_overrides = [t for t in train_targets if t.get('is_override')]
    train_confirmed = [t for t in train_targets if not t.get('is_override')]
    if not train_overrides:
        raise ValueError('No search overrides available for distillation')

    anchor_model = copy.deepcopy(model).to(device).eval().requires_grad_(False)
    model.to(device).train()

    # Only optimize Actor policy parameters (keep Critic & Belief Head weights frozen,
    # while belief_kl_weight prevents shared Actor encoder updates from drifting belief predictions!).
    belief_ids = {id(p) for p in model.v36_belief_head.parameters()} if getattr(model, 'v36_ctde', False) else set()
    actor_params = [p for p in parameter_groups(model)['actor'] if id(p) not in belief_ids]
    optimizer = torch.optim.AdamW(actor_params, lr=lr, weight_decay=1e-4)

    target_prep = PreparedObservations([t['observation'] for t in targets], vocab)
    anchor_prep = PreparedObservations(train_anchor_obs + val_anchor_obs, vocab)

    before = evaluate_distillation(model, anchor_model, target_prep, val_targets, anchor_prep, val_anchor_obs, device=device)
    best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
    best_metrics = dict(step=0, **before)
    history = [best_metrics]

    n_ov = max(1, int(round(batch_size * override_fraction)))
    n_cf = max(0, batch_size - n_ov) if train_confirmed else 0
    if n_cf == 0:
        n_ov = batch_size

    for step in range(1, steps + 1):
        chosen_targets = [rng.choice(train_overrides) for _ in range(n_ov)]
        if n_cf > 0:
            chosen_targets.extend(rng.choice(train_confirmed) for _ in range(n_cf))
        t_batch = target_prep.collate([r['observation'] for r in chosen_targets], device)
        t_logits = model.policy_logits(t_batch)
        y = torch.tensor([r['choice'] for r in chosen_targets], dtype=torch.long, device=device)
        w = torch.tensor([1.0 + min(1.0, max(0.0, float(r.get('q_diff', 0.0)))) for r in chosen_targets],
                         dtype=torch.float32, device=device)
        ce = (F.cross_entropy(t_logits, y, reduction='none') * w).mean()

        a_chunk = [rng.choice(train_anchor_obs) for _ in range(min(anchor_batch, len(train_anchor_obs)))]
        a_batch = anchor_prep.collate(a_chunk, device)
        kl = forward_kl(anchor_model, model, a_batch, skill_kl_mult=skill_kl_mult, belief_kl_weight=belief_kl_weight)

        loss = ce + anchor_kl_weight * kl
        if not torch.isfinite(loss):
            raise RuntimeError('Nonfinite distillation loss')
        optimizer.zero_grad(set_to_none=True)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(actor_params, 1.0)
        optimizer.step()

        if step % eval_every == 0 or step == steps:
            cur = evaluate_distillation(model, anchor_model, target_prep, val_targets, anchor_prep, val_anchor_obs, device=device)
            rec = dict(step=step, train_ce=round(float(ce.detach()), 4), train_kl=round(float(kl.detach()), 4), **cur)
            history.append(rec)
            print(json.dumps(rec), flush=True)
            metric_key = 'val_balanced_ce' if select_by == 'balanced' else 'val_ce'
            if cur['val_anchor_kl'] <= max_anchor_kl and cur[metric_key] < best_metrics[metric_key]:
                best_metrics = rec
                best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}

    model.load_state_dict(best_state)
    return dict(
        train_targets=len(train_targets),
        train_overrides=len(train_overrides),
        val_targets=len(val_targets),
        train_anchor_observations=len(train_anchor_obs),
        val_anchor_observations=len(val_anchor_obs),
        before=before,
        best=best_metrics,
        history=history,
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--checkpoint', type=Path, required=True)
    parser.add_argument('--targets', type=Path, nargs='+', required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--anchor-games', type=int, default=160)
    parser.add_argument('--anchor-seed-base', type=int, default=1490000000)
    parser.add_argument('--steps', type=int, default=400)
    parser.add_argument('--batch-size', type=int, default=64)
    parser.add_argument('--anchor-batch', type=int, default=128)
    parser.add_argument('--lr', type=float, default=1.5e-5)
    parser.add_argument('--anchor-kl-weight', type=float, default=2.0)
    parser.add_argument('--belief-kl-weight', type=float, default=0.5)
    parser.add_argument('--skill-kl-mult', type=float, default=2.0)
    parser.add_argument('--max-anchor-kl', type=float, default=0.05)
    parser.add_argument('--override-fraction', type=float, default=0.5)
    parser.add_argument('--select-by', choices=['balanced', 'overall'], default='balanced')
    parser.add_argument('--eval-every', type=int, default=40)
    parser.add_argument('--workers', type=int, default=48)
    parser.add_argument('--device', default='cuda')
    args = parser.parse_args()

    torch.set_num_threads(2)
    model, vocab, cp = load_unified_checkpoint(args.checkpoint)
    all_targets = []
    for path in args.targets:
        data = torch.load(path, map_location='cpu', weights_only=True)
        if data.get('suite') != 'harvest':
            raise ValueError(f'Refusing non-harvest target file {path}: suite={data.get("suite")!r}')
        sb = int(data.get('seed_base', -1))
        if abs(sb - HOLDOUT_SEED_BASE) < MIN_SEED_SEPARATION or abs(sb - SYNERGY_SEED_BASE) < MIN_SEED_SEPARATION:
            raise ValueError(f'Refusing target file {path} with reserved holdout/synergy seed_base={sb}')
        if data['symbols'] != vocab.symbols:
            raise ValueError(f'Target vocabulary mismatch in {path}')
        all_targets.extend(data['targets'])
    print(f"Loaded {len(all_targets)} targets ({sum(t['is_override'] for t in all_targets)} overrides)", flush=True)

    anchor_obs = collect_anchor_observations(
        model, vocab, games=args.anchor_games, seed_base=args.anchor_seed_base,
        workers=args.workers, device=args.device,
    )
    print(f"Collected {sum(len(g) for _, g in anchor_obs)} normal anchor observations from {len(anchor_obs)} games", flush=True)

    report = distill(
        model, vocab, all_targets, anchor_obs,
        steps=args.steps, batch_size=args.batch_size, anchor_batch=args.anchor_batch,
        lr=args.lr, anchor_kl_weight=args.anchor_kl_weight, belief_kl_weight=args.belief_kl_weight,
        skill_kl_mult=args.skill_kl_mult, max_anchor_kl=args.max_anchor_kl,
        override_fraction=args.override_fraction, select_by=args.select_by,
        eval_every=args.eval_every, device=args.device,
    )
    saved = model.checkpoint(vocab)
    for k in ('revision', 'rule_variant', 'menuVersion'):
        if k in cp:
            saved[k] = cp[k]
    saved['parent_checkpoint'] = str(args.checkpoint.resolve())
    saved['exit_distillation'] = dict(
        source_sha256=hashlib.sha256(args.checkpoint.read_bytes()).hexdigest(),
        before=report['before'],
        best=report['best'],
    )
    save_checkpoint(args.output, saved, report)
    print(json.dumps(dict(output=str(args.output), before=report['before'], best=report['best']), indent=2), flush=True)


if __name__ == '__main__':
    main()

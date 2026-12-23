"""On-policy PPO experiments with team returns and independent value updates.

Completed games only. Learning signals and optimizer settings are checkpointed.
"""
import argparse
import asyncio
import copy
import json
import os
import random
import time
from pathlib import Path
import torch
from model import EntityPolicy, collate_privileged, belief_nll_loss
from pool import run_games
from s5_config import P_WAKE
from league import catalog, roster, training_configs
from checkpoint_io import recover_checkpoint, save_checkpoint
from position_bank import PositionBank
from prepared import PreparedObservations
from critic import fit_critic
from learning import STYLES, training_samples, value_diagnostics, learner_sample_counts, parameter_groups, make_optimizers, restore_optimizers


def terminal_samples(results):
    return training_samples(results)


def decision_type(observation):
    if observation.get('wire'):
        return observation.get('decision_type', 'unknown')
    return observation['entities'][observation['question']]['categorical']['type']


def decision_group(observation):
    if observation.get('wire'):
        stage = observation.get('decision_stage', 'complete')
        skill = observation.get('decision_skill')
    else:
        question = observation['entities'][observation['question']]['categorical']
        stage = question.get('stage', 'complete')
        skill = question.get('skill')
    return '/'.join((decision_type(observation), stage, skill or 'none'))


def check_revision(checkpoint, revision, label):
    recorded = checkpoint.get('revision', 'development')
    if revision != 'development' and recorded not in ('development', revision):
        raise ValueError(f'{label} rules revision {recorded!r} differs from requested {revision!r}')


def gated_sil(log_prob, advantage, selected):
    positive = torch.tensor([bool(r.get('sil') and r.get('focus_direction')) for r in selected],
                            device=log_prob.device)
    gate = advantage.detach().clamp(0., 2.)
    active = positive & (gate > 0) & (log_prob.detach().exp() < P_WAKE)
    return -(gate * log_prob)[active].sum() / len(selected), int(active.sum())


def bad_refine_loss(logits, rows, *, count=False):
    indices = torch.tensor([r.get('bad_refine_index', -1) for r in rows], device=logits.device)
    p = logits.softmax(-1).gather(1, indices.clamp_min(0)[:, None]).squeeze(1)
    active = (indices >= 0) & (p > .02)
    loss = torch.where(active, -(1 - p).clamp_min(1e-4).log(), 0.).mean()
    return (loss, int(active.sum())) if count else loss


def saturated_skill_loss(logits, valid, rows):
    eligible = torch.tensor([
        bool(r.get('kl_exempt') and r.get('bad_refine_index', -1) < 0
             and decision_type(r['observation']) == 'skillChoice')
        for r in rows], device=logits.device)
    counts = valid.sum(-1)
    masked = logits.masked_fill(~valid, -torch.inf)
    masked = masked.masked_fill((counts == 0)[:, None], 0.)
    active = eligible & (counts >= 2) & (masked.detach().softmax(-1).amax(-1) > .85)
    ce = -masked.log_softmax(-1).masked_fill(~valid, 0.).sum(-1) / counts.clamp_min(1)
    return ce[active].sum() / len(rows), int(active.sum())


def anchor_kl(anchor_lp, current_lp, valid, rows):
    # Bad roots override the Target-16 exemption in both banks.
    indices = torch.tensor([r.get('bad_refine_index', -1) for r in rows], device=valid.device)
    exempt = torch.tensor([bool(r.get('kl_exempt')) for r in rows], device=valid.device)
    keep = valid & (torch.arange(valid.size(1), device=valid.device) != indices[:, None])
    q = anchor_lp.exp().masked_fill(~keep, 0.)
    mass = q.sum(-1)
    multi = (valid.sum(-1) > 1) & (~exempt | (indices >= 0)) & (mass > 1e-6)
    q = q / mass.clamp_min(1e-6)[:, None]
    kl = (q * (q.clamp_min(1e-38).log() - current_lp.masked_fill(~keep, 0.))).sum(-1)
    return kl.clamp_min(0.), multi


def actor_step(optimizer, model, start, mult, max_norm):
    if mult == 1.:
        optimizer.step()
        return
    rows = model.actor.features.weight.detach()[start:]
    old = rows.clone()
    optimizer.step()
    updated = old + mult * (rows - old)
    rows.copy_(updated.renorm(2, 0, max_norm))


def sample_bad(bank):
    return random.sample(bank, min(4, len(bank))) if bank else []


def skill_roots(batch, valid):
    family = batch['v3_action_family']
    return (valid & (family >= 2) & (family <= 4)).any(dim=-1)


def update(model, vocabulary, optimizer, rows, *, sat_weight=0., new_vocab_start=3334, new_vocab_lr_mult=1., new_vocab_max_norm=14., bad_refine_weight=0., sil_weight=0., batch_size, epochs, device, target_kl=None, normalize_advantage=False, entropy_weight=0.01, critic_mode="legacy", critic_updates=32, critic_loss="bce", reference_rows=None, reference_weight=0., rehearsal=None, rehearsal_weight=0., rehearsal_steps=0, anchor_weight=0., anchor_batch=64, bc_anchor=None, bc_kl_weight=0., skill_kl_mult=1., ordinary_kl_mult=1., protected_heroes=None, weak_skill_kl_mult=1., unconstrained_heroes=None, unconstrained_kl_mult=0., belief_loss_weight=0., warmup_only=False, replay_prepared=None, replay_rows=None, replay_kl_weight=0., replay_batch_size=64, use_bf16=False):
    if not rows: raise ValueError('No completed trajectories; truncated games are not losses')
    if not 0 <= reference_weight <= 0.1 or (reference_weight and not reference_rows):
        raise ValueError('Human reference must have data and bounded weight')
    if not 0 <= rehearsal_weight <= 5 or (rehearsal_weight and rehearsal is None):
        raise ValueError('Rehearsal requires a saved policy bank and bounded weight')
    if not 0 <= bc_kl_weight <= 5 or (bc_kl_weight and bc_anchor is None):
        raise ValueError('BC KL anchor requires a frozen anchor model and bounded weight')
    replay_bad = [r for r in replay_rows or [] if r.get('bad_refine_index', -1) >= 0]
    if bad_refine_weight and replay_bad and replay_prepared is None:
        raise ValueError('Bad refinement replay requires prepared observations')
    if not 0 <= replay_kl_weight <= 5 or (replay_kl_weight and (bc_anchor is None or not replay_rows or replay_prepared is None)):
        raise ValueError('Replay KL requires a frozen bc_anchor and prepared replay_rows')
    if not 1 <= skill_kl_mult <= 20:
        raise ValueError('skill_kl_mult must be in [1, 20]')
    if not 0 <= ordinary_kl_mult <= 2:
        raise ValueError('ordinary_kl_mult must be in [0, 2]')
    if not 1 <= weak_skill_kl_mult <= 20:
        raise ValueError('weak_skill_kl_mult must be in [1, 20]')
    if not 0 <= belief_loss_weight <= 1:
        raise ValueError('belief_loss_weight must be in [0, 1]')
    if not 0 <= unconstrained_kl_mult <= 1:
        raise ValueError('unconstrained_kl_mult must be in [0, 1]')
    unconstrained_hero_set = frozenset(unconstrained_heroes or ())
    if belief_loss_weight > 0 and not getattr(model, 'v36_ctde', False):
        raise ValueError('belief_loss_weight > 0 requires an entity-v3.6 CTDE policy')
    if warmup_only and (critic_mode != 'grouped' or not isinstance(optimizer, dict)):
        raise ValueError('warmup_only requires critic_mode="grouped" and independent actor/critic optimizers')
    protected_hero_set = frozenset(protected_heroes) if protected_heroes else frozenset()
    if batch_size < 1 or epochs < 1: raise ValueError('Batch size and epochs must be positive')
    if target_kl is not None and not 0 < target_kl < float('inf'):
        raise ValueError('Target KL must be finite and positive')
    started = time.perf_counter()
    model.train()
    metric_names = ('policy_loss', 'value_loss', 'entropy', 'approx_kl', 'clip_fraction', 'normalized_entropy')
    independent = isinstance(optimizer, dict)
    groups = parameter_groups(model)
    grouped_critic = critic_mode == "grouped"
    if grouped_critic and not independent:
        raise ValueError("Grouped critic requires independent optimizers")
    actor_stopped = False
    advantages = torch.tensor([row['advantage'] for row in rows])
    advantage_mean = float(advantages.mean()) if normalize_advantage else 0.
    advantage_scale = max(float(advantages.std(unbiased=False)), 1e-8) if normalize_advantage else 1.
    stats = dict(bad_refine_hinge_active=0, sat_skill_active=0, sil_active=0, updates=0, samples=len(rows), sample_visits=0, stopped_early=False,
                 target_kl=target_kl, stopping_kl=None, actor_updates=0, critic_updates=0,
                 independent_updates=independent, by_decision_type={}, by_decision_group={})
    totals = dict.fromkeys(metric_names, 0.)
    for row in rows:
        observation = row['observation']
        for key, kind in (('by_decision_type', decision_type(observation)),
                          ('by_decision_group', decision_group(observation))):
            group = stats[key].setdefault(kind,
                dict(samples=0, sample_visits=0, **dict.fromkeys(metric_names, 0.)))
            group['samples'] += 1
    prepared = PreparedObservations([row['observation'] for row in rows], vocabulary)
    reference = PreparedObservations([r['observation'] for r in reference_rows], vocabulary) if reference_weight else None
    reference_groups = {}
    for row in reference_rows or []:
        reference_groups.setdefault((row['gameId'], row['sequence']), []).append(row)
    reference_groups = list(reference_groups.values())
    stats.update(reference_weight=reference_weight, reference_visits=0, reference_loss_sum=0.)
    stats.update(rehearsal_weight=rehearsal_weight, rehearsal_batches=0, rehearsal_kl_sum=0.)
    stats.update(bc_kl_weight=bc_kl_weight, bc_kl_batches=0, bc_kl_sum=0.)
    stats.update(replay_kl_weight=replay_kl_weight, replay_kl_batches=0, replay_kl_sum=0.)
    stats.update(belief_loss_weight=belief_loss_weight, belief_batches=0, belief_nll_sum=0., belief_uniform_nll_sum=0., warmup_only=bool(warmup_only))
    amp_enabled = bool(use_bf16 and str(device).startswith('cuda') and torch.cuda.is_bf16_supported())
    stats['amp_bf16'] = amp_enabled
    stats['prepare_seconds'] = time.perf_counter()-started
    if warmup_only:
        belief_lr = float(optimizer['actor'].param_groups[0]['lr']) if independent else 0.0
        if belief_loss_weight > 0 and belief_lr > 0 and getattr(model, 'v36_ctde', False):
            belief_opt = torch.optim.AdamW(model.v36_belief_head.parameters(), lr=belief_lr)
            for _ in range(epochs):
                random.shuffle(rows)
                for start in range(0, len(rows), batch_size):
                    selected = rows[start:start+batch_size]
                    priv = collate_privileged(selected, device)
                    if priv is None or not priv['mask'].any():
                        continue
                    batch = prepared.collate([row['observation'] for row in selected], device)
                    with torch.no_grad():
                        question, players, _ = model.actor(batch, with_actions=False, return_players=True)
                    belief_delta = model._compute_belief_delta(question, players)
                    b_loss, b_nll, u_nll = belief_nll_loss(belief_delta, priv)
                    weighted_loss = belief_loss_weight * b_loss
                    if not torch.isfinite(weighted_loss):
                        raise RuntimeError('Nonfinite belief warmup loss')
                    belief_opt.zero_grad(set_to_none=True)
                    weighted_loss.backward()
                    torch.nn.utils.clip_grad_norm_(model.v36_belief_head.parameters(), 1.0)
                    belief_opt.step()
                    stats['belief_batches'] += 1
                    stats['belief_nll_sum'] += b_nll
                    stats['belief_uniform_nll_sum'] += u_nll
        for name in metric_names:
            stats[name] = 0.0
        stats['bc_kl'] = 0.0
        stats['replay_kl'] = 0.0
        stats['belief_nll'] = stats['belief_nll_sum'] / stats['belief_batches'] if stats['belief_batches'] else None
        stats['belief_uniform_nll'] = stats['belief_uniform_nll_sum'] / stats['belief_batches'] if stats['belief_batches'] else None
        stats['critic'] = fit_critic(model, vocabulary, optimizer['critic'], rows,
            batch_size=batch_size, device=device, max_updates=critic_updates, loss=critic_loss)
        stats['critic_updates'] = stats['critic']['updates']
        stats['seconds'] = time.perf_counter()-started
        return stats
    for _ in range(epochs):
        random.shuffle(rows)
        for start in range(0, len(rows), batch_size):
            selected = rows[start:start+batch_size]
            batch = prepared.collate([row['observation'] for row in selected], device)
            use_belief = belief_loss_weight > 0 and getattr(model, 'v36_ctde', False)
            priv = collate_privileged(selected, device) if (use_belief or not grouped_critic) else None
            with torch.amp.autocast(device_type='cuda', dtype=torch.bfloat16, enabled=amp_enabled):
                if grouped_critic:
                    if use_belief:
                        logits, belief_delta = model.policy_and_belief_logits(batch)
                    else:
                        logits = model.policy_logits(batch)
                        belief_delta = None
                    values = torch.tensor([r["old_value"] for r in selected], device=device)
                else:
                    if use_belief:
                        logits, belief_delta = model.policy_and_belief_logits(batch)
                        values = model.predict_values(batch, privileged=priv) if priv is not None else model.predict_values(batch)
                    else:
                        logits, values = model(batch, privileged=priv) if priv is not None else model(batch)
                        belief_delta = None
            logits = logits.float()
            values = values.float()
            if belief_delta is not None:
                belief_delta = belief_delta.float()
            temperatures = torch.tensor([r.get('policy_temperature', 1.) for r in selected], device=device)
            if not torch.isfinite(temperatures).all() or (temperatures <= 0).any():
                raise ValueError('Invalid rollout policy temperature')
            distribution = torch.distributions.Categorical(logits=logits / temperatures.unsqueeze(1))
            tensor = lambda data, dtype=torch.float32: torch.tensor(data, dtype=dtype, device=device)
            log_prob = distribution.log_prob(tensor([r['choice'] for r in selected], torch.long))
            log_ratio = log_prob-tensor([r['old_log_prob'] for r in selected])
            forced = tensor([r.get('probed_refine', False) for r in selected], torch.bool)
            log_ratio = log_ratio.masked_fill(forced, 0.)
            ratio = log_ratio.exp()
            advantage = (tensor([r['advantage'] for r in selected])-advantage_mean)/advantage_scale
            policy_loss = -torch.minimum(ratio*advantage, ratio.clamp(0.8, 1.2)*advantage)
            policy_loss = policy_loss.masked_fill(forced, 0.)
            value_loss = (values-tensor([r['return'] for r in selected])).square()
            entropy = distribution.entropy()
            approx_kl = (ratio - 1 - log_ratio).clamp_min(0)
            clip_fraction = ((ratio - 1).abs() > 0.2).float()
            candidate_counts = (~batch['mask'][:, batch['entities']:]).sum(-1)
            normalized_entropy = torch.where(candidate_counts > 1,
                entropy/candidate_counts.float().clamp_min(2).log(), torch.zeros_like(entropy))
            actor_loss = (policy_loss-entropy_weight*entropy.masked_fill(forced, 0.)).mean()
            sil_count = 0
            if sil_weight and any(r.get('sil') for r in selected):
                sil_loss, sil_count = gated_sil(log_prob, advantage, selected)
                actor_loss = actor_loss + sil_weight * sil_loss
            if bad_refine_weight:
                bad_loss, bad_count = bad_refine_loss(logits, selected, count=True)
                actor_loss = actor_loss + bad_refine_weight * bad_loss
            if sat_weight:
                sat_loss, sat_count = saturated_skill_loss(logits, ~batch['mask'][:, batch['entities']:], selected)
                actor_loss = actor_loss + sat_weight * sat_loss
            if bc_kl_weight and bc_anchor is not None and not actor_stopped:
                # Mode-covering forward KL: KL(pi_BC || pi_cur) over multi-choice states.
                # Unlike reverse KL, forward KL penalizes collapsing pi_cur(a) -> 0 whenever pi_BC(a) > 0.
                with torch.no_grad(), torch.amp.autocast(device_type='cuda', dtype=torch.bfloat16, enabled=amp_enabled):
                    anchor_lp = bc_anchor.policy_logits(batch).float().log_softmax(-1)
                valid = ~batch['mask'][:, batch['entities']:]
                per_sample_kl, multi = anchor_kl(anchor_lp, logits.log_softmax(-1), valid, selected)
                if multi.any():
                    if (skill_kl_mult > 1.0 or ordinary_kl_mult != 1.0 or (weak_skill_kl_mult > 1.0 and protected_hero_set) or unconstrained_hero_set) and 'v3_action_family' in batch:
                        # Upweight sparse skill/refine/activate decision roots (family 2,3,4)
                        # without constraining ordinary attack/response/economy optimization.
                        has_skill_opt = skill_roots(batch, valid)
                        sample_mult = torch.where(has_skill_opt, float(skill_kl_mult), float(ordinary_kl_mult))
                        if weak_skill_kl_mult > skill_kl_mult and protected_hero_set and 'v3_heroes' in batch:
                            is_protected = torch.tensor(
                                [h in protected_hero_set for h in batch['v3_heroes']],
                                device=device, dtype=torch.bool,
                            )
                            sample_mult = torch.where(has_skill_opt & is_protected, float(weak_skill_kl_mult), sample_mult)
                        if unconstrained_hero_set and 'v3_heroes' in batch:
                            is_unconstrained = torch.tensor(
                                [h in unconstrained_hero_set for h in batch['v3_heroes']],
                                device=device, dtype=torch.bool,
                            )
                            sample_mult = torch.where(is_unconstrained, sample_mult * float(unconstrained_kl_mult), sample_mult)
                        bc_kl_loss = (per_sample_kl[multi] * sample_mult[multi]).mean()
                    else:
                        bc_kl_loss = per_sample_kl[multi].mean()
                    actor_loss = actor_loss + bc_kl_weight * bc_kl_loss
                    stats['bc_kl_batches'] += 1
                    stats['bc_kl_sum'] += float(bc_kl_loss.detach())
            if replay_kl_weight and replay_prepared is not None and replay_rows and bc_anchor is not None and not actor_stopped:
                # Fixed historical-state Replay-KL prevents cumulative drift on states no longer visited by current rollouts.
                r_sel = random.sample(replay_rows, min(int(replay_batch_size), len(replay_rows)))
                r_batch = replay_prepared.collate([r['observation'] for r in r_sel], device)
                r_valid = ~r_batch['mask'][:, r_batch['entities']:]
                with torch.no_grad(), torch.amp.autocast(device_type='cuda', dtype=torch.bfloat16, enabled=amp_enabled):
                    ra_lp = bc_anchor.policy_logits(r_batch).float().log_softmax(-1)
                with torch.amp.autocast(device_type='cuda', dtype=torch.bfloat16, enabled=amp_enabled):
                    rc_lp = model.policy_logits(r_batch).float().log_softmax(-1)
                replay_kl, r_multi = anchor_kl(ra_lp, rc_lp, r_valid, r_sel)
                if r_multi.any():
                    if skill_kl_mult != 1. and 'v3_action_family' in r_batch:
                        replay_kl = replay_kl * torch.where(skill_roots(r_batch, r_valid), float(skill_kl_mult), 1.)
                    replay_kl_loss = replay_kl[r_multi].mean()
                    actor_loss = actor_loss + replay_kl_weight * replay_kl_loss
                    stats['replay_kl_batches'] += 1
                    stats['replay_kl_sum'] += float(replay_kl_loss.detach())
            if belief_loss_weight and belief_delta is not None and not actor_stopped and priv is not None and priv['mask'].any():
                b_loss, b_nll, u_nll = belief_nll_loss(belief_delta, priv)
                actor_loss = actor_loss + belief_loss_weight * b_loss
                stats['belief_batches'] += 1
                stats['belief_nll_sum'] += b_nll
                stats['belief_uniform_nll_sum'] += u_nll
            if rehearsal_weight and not rehearsal_steps:
                rehearsal_loss = rehearsal.loss(model, device)
                actor_loss = actor_loss + rehearsal_weight * rehearsal_loss
                stats['rehearsal_batches'] += 1
                stats['rehearsal_kl_sum'] += float(rehearsal_loss.detach())
            if reference is not None:
                # One fallible reference per root decision, not per generated
                # substep. No demonstration enters returns or critic fitting.
                examples = [random.choice(random.choice(reference_groups)) for _ in range(min(16, batch_size))]
                reference_logits = model.policy_logits(reference.collate([r['observation'] for r in examples], device))
                reference_loss = torch.nn.functional.cross_entropy(reference_logits,
                    tensor([r['choice'] for r in examples], torch.long))
                actor_loss = actor_loss + reference_weight * reference_loss
                stats['reference_visits'] += len(examples)
                stats['reference_loss_sum'] += float(reference_loss.detach()) * len(examples)
            value_objective = value_loss.mean()
            loss = actor_loss if grouped_critic else actor_loss + (value_objective if independent else 0.5*value_objective)
            # This is a sampled KL estimate against the rollout policy, observed
            # before this minibatch update. It is not a full-distribution bound.
            measured_kl = float(approx_kl.detach().mean())
            if target_kl is not None and measured_kl > target_kl:
                stats['stopped_early'] = True
                stats['stopping_kl'] = measured_kl
                actor_stopped = True
                if not independent or grouped_critic:
                    break
            if not actor_stopped:
                if bad_refine_weight and replay_bad:
                    extra = sample_bad(replay_bad)
                    extra_batch = replay_prepared.collate([r['observation'] for r in extra], device)
                    with torch.amp.autocast(device_type='cuda', dtype=torch.bfloat16, enabled=amp_enabled):
                        extra_logits = model.policy_logits(extra_batch).float()
                    # Both online and supplemental sums use the online batch denominator.
                    extra_loss, extra_count = bad_refine_loss(extra_logits, extra, count=True)
                    bad_count += extra_count
                    loss = loss + bad_refine_weight * extra_loss * len(extra) / len(selected)
                if bad_refine_weight:
                    stats['bad_refine_hinge_active'] += bad_count
                if sat_weight:
                    stats['sat_skill_active'] += sat_count
                stats['sil_active'] += sil_count
            if not torch.isfinite(loss): raise RuntimeError('Nonfinite PPO loss')
            if independent:
                for current in optimizer.values():
                    current.zero_grad(set_to_none=True)
                (value_objective if actor_stopped else loss).backward()
                for key in ('actor', 'critic'):
                    if (key == 'actor' and actor_stopped) or (key == 'critic' and grouped_critic):
                        continue
                    torch.nn.utils.clip_grad_norm_(groups[key], 1)
                    if key == 'actor':
                        actor_step(optimizer[key], model, new_vocab_start, new_vocab_lr_mult, new_vocab_max_norm)
                    else:
                        optimizer[key].step()
                    stats[key+'_updates'] += 1
            else:
                optimizer.zero_grad()
                loss.backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(), 1)
                optimizer.step()
                stats['actor_updates'] += 1
                stats['critic_updates'] += 1
            stats['updates'] += 1
            stats['sample_visits'] += len(selected)
            readings = torch.stack((policy_loss, value_loss, entropy, approx_kl, clip_fraction, normalized_entropy), dim=1).detach().cpu().tolist()
            for row, reading in zip(selected, readings):
                for name, value in zip(metric_names, reading):
                    totals[name] += value
                observation = row['observation']
                for key, kind in (('by_decision_type', decision_type(observation)),
                                  ('by_decision_group', decision_group(observation))):
                    group = stats[key][kind]
                    group['sample_visits'] += 1
                    for name, value in zip(metric_names, reading):
                        group[name] += value
        if stats['stopped_early'] and (not independent or grouped_critic):
            break
    for name in metric_names:
        stats[name] = totals[name] / max(1, stats['sample_visits'])
    stats['bc_kl'] = stats['bc_kl_sum'] / max(1, stats['bc_kl_batches']) if stats['bc_kl_batches'] else 0.0
    stats['replay_kl'] = stats['replay_kl_sum'] / max(1, stats['replay_kl_batches']) if stats['replay_kl_batches'] else 0.0
    stats['belief_nll'] = stats['belief_nll_sum'] / stats['belief_batches'] if stats['belief_batches'] else None
    stats['belief_uniform_nll'] = stats['belief_uniform_nll_sum'] / stats['belief_batches'] if stats['belief_batches'] else None
    for key in ('by_decision_type', 'by_decision_group'):
        for group in stats[key].values():
            group['sample_fraction'] = group['samples'] / len(rows)
            for name in metric_names:
                group[name] /= max(1, group['sample_visits'])
    if rehearsal_weight and rehearsal_steps:
        # Separate actor phase after PPO, so the PPO KL stop measures PPO only.
        # Anchor: ordinary rollout states keep the post-PPO policy, so the few
        # branch targets do not spread into unrelated decisions.
        stats['rehearsal_phase'] = dict(steps=0, kl_first=None, kl_last=None, anchor_weight=anchor_weight,
                                        anchor_first=None, anchor_last=None)
        anchor = None
        if anchor_weight:
            anchor = copy.deepcopy(model).eval()
            for parameter in anchor.parameters(): parameter.requires_grad_(False)
        for _ in range(rehearsal_steps):
            target_loss = rehearsal.loss(model, device)
            loss = rehearsal_weight * target_loss
            anchor_value = None
            if anchor is not None:
                chosen = random.sample(rows, min(anchor_batch, len(rows)))
                batch = prepared.collate([row['observation'] for row in chosen], device)
                with torch.no_grad():
                    old = anchor.policy_logits(batch).log_softmax(-1)
                new = model.policy_logits(batch).log_softmax(-1)
                valid = torch.isfinite(old)
                divergence = torch.where(valid, old.exp() * (old - new), torch.zeros_like(old)).sum(-1).mean()
                loss = loss + anchor_weight * divergence
                anchor_value = float(divergence.detach())
            if not torch.isfinite(loss): raise RuntimeError('Nonfinite rehearsal loss')
            actor_optimizer = optimizer['actor'] if independent else optimizer
            actor_optimizer.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(groups['actor'] if independent else model.parameters(), 1)
            actor_optimizer.step()
            value = float(target_loss.detach())
            phase = stats['rehearsal_phase']
            phase['steps'] += 1; phase['kl_last'] = value; phase['anchor_last'] = anchor_value
            if phase['kl_first'] is None: phase['kl_first'] = value
            if phase['anchor_first'] is None: phase['anchor_first'] = anchor_value
            stats['rehearsal_batches'] += 1; stats['rehearsal_kl_sum'] += value
    if grouped_critic:
        stats['critic'] = fit_critic(model, vocabulary, optimizer['critic'], rows,
            batch_size=batch_size, device=device, max_updates=critic_updates, loss=critic_loss)
        stats['critic_updates'] = stats['critic']['updates']
        stats['value_metric'] = 'Actor-loop value errors are frozen rollout predictions; critic validation is reported separately'
    stats['seconds'] = time.perf_counter()-started
    return stats


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('checkpoint'); parser.add_argument('output')
    parser.add_argument('--rounds', type=int, default=1, help='Additional collection/update rounds')
    parser.add_argument('--games', type=int); parser.add_argument('--workers', type=int, default=16)
    parser.add_argument('--batch', type=int); parser.add_argument('--epochs', type=int)
    parser.add_argument('--target-kl', type=float, help='Stop round updates when sampled rollout-policy KL exceeds this value')
    parser.add_argument('--seed', type=int)
    parser.add_argument('--device', default='cpu')
    parser.add_argument('--opponents', nargs='+', help='Rule policy versions or self, rotated by round')
    parser.add_argument('--league', action='store_true')
    parser.add_argument('--positions')
    parser.add_argument('--history')
    parser.add_argument('--anchor', help='Frozen 417 actor migrated to this schema')
    parser.add_argument('--league-profile', choices=['classic','diverse-v1'], default='classic')
    parser.add_argument('--revision', default='development')
    parser.add_argument('--experiment', help='Explicitly fork learning settings, preserving weights and optimizer moments')
    parser.add_argument('--independent-updates', action='store_true', default=None)
    parser.add_argument('--learning-signal', choices=['mc', 'gae'])
    parser.add_argument('--trace-lambda', type=float)
    parser.add_argument('--morale-weight', type=float)
    parser.add_argument('--style', choices=STYLES)
    parser.add_argument('--style-weight', type=float)
    parser.add_argument('--actor-lr', type=float)
    parser.add_argument('--critic-lr', type=float)
    parser.add_argument('--entropy-weight', type=float)
    parser.add_argument('--opponent-temperature', type=float)
    parser.add_argument('--normalize-advantage', action='store_true', default=None)
    parser.add_argument('--curriculum', choices=['scheduled', 'endgame'])
    parser.add_argument('--critic-mode', choices=['legacy', 'grouped'])
    parser.add_argument('--critic-updates', type=int)
    parser.add_argument('--critic-loss', choices=['mse', 'bce'])
    args = parser.parse_args()
    if args.rounds == 1 and recover_checkpoint(args.output): parser.error('Output exists')
    if args.rounds < 1 or args.workers < 1: parser.error('rounds and workers must be positive')
    torch.set_num_threads(2)
    checkpoint = torch.load(args.checkpoint, map_location='cpu', weights_only=False)
    check_revision(checkpoint, args.revision, 'Training checkpoint')
    rule_variant = os.environ.get('XINGBEI_TRAINING_RULE_VARIANT', 'standard')
    if checkpoint.get('rule_variant', 'standard') != rule_variant:
        raise ValueError('Training rule variant differs from checkpoint; prepare an explicit experiment fork')
    previous = checkpoint.get('rl')
    defaults = dict(target_kl=None, independent_updates=False, learning_signal='mc', trace_lambda=0.95,
                    morale_weight=0., actor_lr=1e-4, critic_lr=1e-4, entropy_weight=0.01,
                    style='win', style_weight=0.,
                    normalize_advantage=False, curriculum='scheduled', opponent_temperature=0.0,
                    critic_mode='legacy', critic_updates=32, critic_loss='bce')
    previous_config = {**defaults, **previous['config']} if previous else None
    target_kl = args.target_kl
    if target_kl is None and previous_config:
        target_kl = previous_config['target_kl']
    config = dict(games=args.games or (previous['config']['games'] if previous else 6),
                  batch=args.batch or (previous['config']['batch'] if previous else 32),
                  epochs=args.epochs or (previous['config']['epochs'] if previous else 2),
                  opponents=args.opponents or (previous['config']['opponents'] if previous else [catalog()['ruleTeacher'], 'self']),
                  seed=args.seed if args.seed is not None else (previous['config']['seed'] if previous else 211102700),
                  target_kl=target_kl)
    for key, default in defaults.items():
        supplied = getattr(args, key)
        inherited = previous_config or {**defaults, 'independent_updates': True}
        config[key] = supplied if supplied is not None else inherited[key]
    if min(config['games'], config['batch'], config['epochs']) < 1: parser.error('games, batch and epochs must be positive')
    if config['target_kl'] is not None and not 0 < config['target_kl'] < float('inf'):
        parser.error('target-kl must be finite and positive')
    if previous and config != previous_config and not args.experiment:
        raise ValueError('Resume settings differ; use --experiment to explicitly fork')
    if not 0 <= config['trace_lambda'] <= 1 or not 0 <= config['morale_weight'] <= 1:
        parser.error('lambda and morale-weight must be in [0,1]')
    if not 0 <= config['style_weight'] <= 1 or (config['style'] == 'win' and config['style_weight']):
        parser.error('style-weight must be in [0,1], and zero for win-only training')
    if config['morale_weight'] + config['style_weight'] > 1:
        parser.error('Combined auxiliary reward range exceeds supported value scale')
    if any(not 0 < config[key] < float('inf') for key in ('actor_lr', 'critic_lr')):
        parser.error('learning rates must be finite and positive')
    if not 0 <= config['entropy_weight'] < float('inf'):
        parser.error('entropy-weight must be finite and nonnegative')
    if not 0 <= config['opponent_temperature'] < float('inf'):
        parser.error('opponent-temperature must be finite and nonnegative')
    if config['critic_updates'] < 1 or (config['critic_mode'] == 'grouped' and not config['independent_updates']):
        parser.error('Grouped critic requires independent updates and a positive update budget')
    if config['critic_mode'] == 'grouped' and config['critic_loss'] == 'bce' and (config['learning_signal'] != 'mc' or config['morale_weight'] or config['style'] != 'win'):
        parser.error('Binary critic loss requires unshaped terminal MC targets')
    random.seed(config['seed']); torch.manual_seed(config['seed'])
    restore_rng = previous and not (args.experiment and args.seed is not None)
    model, vocabulary = EntityPolicy.restore(checkpoint); model.to(args.device)
    if config['critic_mode'] == 'grouped' and config['critic_loss'] == 'bce' and model.value_scale != 1:
        raise ValueError('Binary critic loss requires a checkpoint with value_scale=1')
    required_value_scale = 1 + config['morale_weight'] + config['style_weight']
    if model.value_scale < required_value_scale:
        if previous and not args.experiment:
            raise ValueError('Shaped value range requires an explicit experiment')
        model.value_scale = required_value_scale
        model.config['value_scale'] = model.value_scale
    optimizer = (make_optimizers(model, config['actor_lr'], config['critic_lr']) if config['independent_updates']
                 else torch.optim.AdamW(model.parameters(), lr=config['actor_lr']))
    if previous:
        if config['independent_updates']:
            restore_optimizers(optimizer, checkpoint['optimizer'], model)
        else:
            optimizer.load_state_dict(checkpoint['optimizer'])
        if args.experiment:
            for key, current in (optimizer.items() if isinstance(optimizer, dict) else [('actor', optimizer)]):
                for group in current.param_groups:
                    group['lr'] = config[key+'_lr']
        if restore_rng:
            random.setstate(checkpoint['random_state']); torch.set_rng_state(checkpoint['torch_rng'])
            if args.device == 'cuda' and checkpoint['cuda_rng']: torch.cuda.set_rng_state_all(checkpoint['cuda_rng'])
    rounds = previous['rounds'] if previous else 0
    for round_index in range(rounds, rounds+args.rounds):
        destination = args.output if args.rounds == 1 else f'{args.output}.round-{round_index+1}.pt'
        if recover_checkpoint(destination):
            raise ValueError(f'Output exists: {destination}')
    reports = []
    positions = PositionBank(args.positions) if args.positions else []
    completed = checkpoint.get('completed_games',0)
    hero_coverage = checkpoint.get('hero_coverage',{})
    models = {}
    if args.history:
        history = torch.load(args.history,map_location='cpu',weights_only=False)
        check_revision(history, args.revision, 'Historical opponent')
        models['history'] = EntityPolicy.restore(history)
    if args.anchor:
        anchor = torch.load(args.anchor,map_location='cpu',weights_only=False)
        check_revision(anchor,args.revision,'Frozen anchor')
        models['anchor417'] = EntityPolicy.restore(anchor)
    if restore_rng:
        torch.set_rng_state(checkpoint['torch_rng'])
        if args.device == 'cuda' and checkpoint['cuda_rng']: torch.cuda.set_rng_state_all(checkpoint['cuda_rng'])
    else:
        # Model construction must not consume the experiment's sampling stream.
        random.seed(config['seed']); torch.manual_seed(config['seed'])
    excluded = set(checkpoint.get('validation_seeds', []))
    for round_index in range(rounds, rounds+args.rounds):
        opponent = config['opponents'][round_index % len(config['opponents'])]
        configs = [dict(seed=config['seed']+round_index*config['games']+i,
                        heroIds=roster(round_index*config['games']+i), start=i % 6) for i in range(config['games'])]
        curriculum = None
        if args.league:
            configs,curriculum=training_configs(index=round_index*config['games'],count=config['games'],completed=completed,
                revision=args.revision,positions=positions,excluded=excluded,historical='model:history' if 'history' in models else None, curriculum=config['curriculum'],
                league_profile=args.league_profile, anchor='model:anchor417' if 'anchor417' in models else None)
        rollout = asyncio.run(run_games(model, vocabulary, configs, workers=args.workers, device=args.device,
                                       opponent=None if opponent == 'self' else opponent, trajectory=True,models=models,binary=True,
                                       opponent_temperature=config['opponent_temperature']))
        for game in rollout['results']:
            for hero in game['heroIds']: hero_coverage[hero] = hero_coverage.get(hero,0)+1
        rows = training_samples(rollout['results'], method=config['learning_signal'],
                                trace_lambda=config['trace_lambda'], morale_weight=config['morale_weight'],
                                style=config['style'], style_weight=config['style_weight'])
        metrics = update(model, vocabulary, optimizer, rows, batch_size=config['batch'], epochs=config['epochs'], device=args.device,
                         target_kl=config['target_kl'], normalize_advantage=config['normalize_advantage'],
                         entropy_weight=config['entropy_weight'], critic_mode=config['critic_mode'],
                         critic_updates=config['critic_updates'], critic_loss=config['critic_loss'])
        metrics['rollout_value_by_phase'] = value_diagnostics(rows)
        metrics['learner_samples_by_opponent'] = learner_sample_counts(rows)
        metrics['reward_style'] = config['style']
        # One value per learning seat, so long trajectories do not inflate the
        # reported preference bonus. Only finished games enter this summary.
        bonuses = {(row['game_id'], row['seat']): row['style_bonus'] for row in rows}
        metrics['style_bonus'] = dict(seats=len(bonuses),
            mean=sum(bonuses.values()) / max(1, len(bonuses)),
            minimum=min(bonuses.values(), default=0.), maximum=max(bonuses.values(), default=0.))
        completed += sum(r['terminated'] for r in rollout['results'])
        report = dict(league_profile=args.league_profile, anchor=args.anchor, rule_variant=rule_variant, learning=config, architecture=model.config,
                      hero_coverage=hero_coverage, curriculum=curriculum, completed_total=completed, round=round_index+1, opponent='league-mix' if args.league else opponent, opponent_counts={key:sum(c.get('opponent',opponent)==key for c in configs) for key in sorted({c.get('opponent',opponent) for c in configs})}, decisions=len(rows),
                      completed=sum(r['terminated'] for r in rollout['results']),
                      inability_forfeits=sum(len(r.get('inabilityForfeits', [])) for r in rollout['results']),
                      truncated=sum(r['truncated'] for r in rollout['results']), rollout=rollout['stats'], update=metrics,
                      games=[{k:v for k,v in result.items() if k != 'trajectory'} for result in rollout['results']])
        reports.append(report)
        # Every completed round is a recovery point. Multiple rounds get separate
        # files; never overwrite a previous checkpoint or the deployed service.
        destination = args.output if args.rounds == 1 else f'{args.output}.round-{round_index+1}.pt'
        saved = model.checkpoint(vocabulary)
        saved.update(rule_variant=rule_variant, lineage=checkpoint.get('lineage'), league_profile=args.league_profile, anchor=args.anchor)
        saved.update(hero_coverage=hero_coverage, completed_games=completed, revision=args.revision, validation_seeds=list(excluded), curriculum=curriculum, historical_checkpoint=args.history, rl=dict(rounds=round_index+1, config=config), optimizer={key:opt.state_dict() for key,opt in optimizer.items()} if isinstance(optimizer,dict) else optimizer.state_dict(),
                     random_state=random.getstate(), torch_rng=torch.get_rng_state(),
                     cuda_rng=torch.cuda.get_rng_state_all() if torch.cuda.is_available() else [],
                     parent_checkpoint=args.checkpoint, experiment=args.experiment or checkpoint.get('experiment'))
        save_checkpoint(destination, saved, report)
        print(json.dumps({k:v for k,v in report.items() if k != 'games'}), flush=True)
    return reports


if __name__ == '__main__': main()

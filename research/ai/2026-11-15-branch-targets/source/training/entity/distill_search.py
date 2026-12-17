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
BLIND_HOLDOUT_V2_SEED_BASE = 1985000000
SYNERGY_SEED_BASE = 1990000000
MIN_SEED_SEPARATION = 10_000_000


def _row_searched_means(row, num_valid):
    raw = row.get('means') or {}
    out = {}
    for k, v in raw.items():
        try:
            idx = int(k)
            val = float(v)
        except (TypeError, ValueError):
            continue
        if 0 <= idx < num_valid and val == val:
            out[idx] = val
    return out


def _row_q_spread(row):
    raw = row.get('means') or {}
    vals = [float(v) for v in raw.values() if isinstance(v, (int, float)) and v == v]
    if len(vals) < 2:
        return float(row.get('q_diff', 0.0) or 0.0)
    return max(vals) - min(vals)


def _row_shrinkage_rho(row, searched_means, *, shrink_mode='none', gap_ref=0.15):
    if shrink_mode == 'none' or len(searched_means) < 2:
        return 1.0
    if shrink_mode == 'snr':
        wv = row.get('world_values') or {}
        if isinstance(wv, dict) and len(wv) >= 2:
            keys = [k for k in searched_means if str(k) in wv or k in wv]
            max_t = 0.0
            for i in range(len(keys)):
                vi = wv.get(keys[i], wv.get(str(keys[i]), ()))
                for j in range(i + 1, len(keys)):
                    vj = wv.get(keys[j], wv.get(str(keys[j]), ()))
                    n = min(len(vi), len(vj))
                    if n >= 4:
                        diffs = [float(vi[k]) - float(vj[k]) for k in range(n)]
                        mean_d = sum(diffs) / n
                        var_d = sum((d - mean_d) ** 2 for d in diffs) / max(1, n - 1)
                        se = (var_d / n) ** 0.5
                        t_val = abs(mean_d) / max(se, 1e-4) if abs(mean_d) > 1e-6 else 0.0
                        if t_val > max_t:
                            max_t = t_val
            if max_t > 0.0:
                return max(0.0, min(1.0, (max_t - 0.5) / 1.5))
    spread = max(searched_means.values()) - min(searched_means.values())
    return max(0.0, min(1.0, spread / max(1e-6, float(gap_ref))))


def stage_key(r):
    return 'action/'+str(r.get('stage')) if r.get('request_type')=='action' else r.get('request_type','unknown')


def paired_t(r, a, g):
    w = r.get('world_values') or {}
    x,y = [w.get(i,w.get(str(i),())) for i in (a,g)]
    d = [u-v for u,v in zip(x,y)]
    n = len(d)
    if n < 4:
        return 0.
    mean = sum(d)/n
    se = (sum((v-mean)**2 for v in d)/(n*(n-1)))**.5
    return mean/max(se,1e-4)


def mirror(r, sm, idxs, prior, alpha, tau_ov, tau_cf, staged, md_plus=False):
    g,c = int(r['greedy']),int(r['choice'])
    ov = r.get('is_override',False)
    lo,hi = (1.6,3.) if staged and stage_key(r) in ('response','action/targets') else (1.2,2.5)
    adv = []
    for a in idxs:
        t = paired_t(r,a,g)
        d = sm[a]-sm[g]
        if md_plus and not ov and d >= .08 and t >= 1.5:
            adv.append(min(1.,t-1.5)*d/.10)
            continue
        rho = min(1.,max(0.,(abs(t)-lo)/(hi-lo)))
        if ov and a==c:
            rho = max(.75,rho)
        cap = max(0.,sm[c]-sm[g]) if ov else 0.
        adv.append(rho*min(sm[a]-sm[g],cap)/(tau_ov if ov else tau_cf))
    if ov:
        return (alpha*prior.clamp_min(1e-30).log()+prior.new_tensor(adv)).softmax(0)
    # Confirmed rows retain the original prior exponent even in MD-plus.
    q = prior*prior.new_tensor(adv).exp()
    return q/q.sum().clamp_min(1e-30)


def build_mass_preserving_targets(anchor_logits, valid, rows, *, tau_q=0.10, shrink_mode='none', gap_ref=0.15,
                                  target_mode='soft_q', alpha_ov=.25, tau_ov=.08, tau_cf=.15, staged=False, md_plus=False):
    """Build Scheme-2 full-action mass-preserving Soft-Q target distribution p_T.

    For legal actions A and searched subset S <= A:
      q(a) = softmax(Q_S / tau_q)
      q_final(a) = (1 - rho) * pi_0(a | S) + rho * q(a)
      p_T(a) = m * q_final(a)  for a in S,  pi_0(a) for a not in S,  where m = sum_{a in S} pi_0(a).
    Returns (p_T [B, A], searched_mask [B, A], adv_targets [B, A], valid_soft_row [B]).
    """
    device = anchor_logits.device
    B, A = anchor_logits.shape
    with torch.no_grad():
        pi0 = torch.where(valid, anchor_logits.softmax(-1), torch.zeros_like(anchor_logits))
    p_T = pi0.clone()
    searched_mask = torch.zeros((B, A), dtype=torch.bool, device=device)
    adv_targets = torch.zeros((B, A), dtype=torch.float32, device=device)
    valid_soft_row = torch.zeros((B,), dtype=torch.bool, device=device)

    pi0_cpu = pi0.detach().cpu()
    valid_counts = valid.sum(-1).detach().cpu().tolist()
    for bi, (r, n_val) in enumerate(zip(rows, valid_counts)):
        sm = _row_searched_means(r, int(n_val))
        if len(sm) < 2:
            continue
        idxs = sorted(sm.keys())
        qs = torch.tensor([sm[i] for i in idxs], dtype=torch.float32)
        q_dist = torch.softmax(qs / max(1e-4, float(tau_q)), dim=-1)
        p0_s = pi0_cpu[bi, idxs].clamp_min(0.0)
        m = float(p0_s.sum().item())
        if m <= 1e-6:
            # Fallback if anchor mass on S is numerically zero
            p0_cond = torch.full_like(q_dist, 1.0 / len(idxs))
            m_eff = 1.0
        else:
            p0_cond = p0_s / m
            m_eff = min(1.0, m)
        rho = _row_shrinkage_rho(r, sm, shrink_mode=shrink_mode, gap_ref=gap_ref)
        q_final = (1.0 - rho) * p0_cond + rho * q_dist
        if target_mode == 'mirror_descent':
            if r['greedy'] not in sm or r['choice'] not in sm or m <= 1e-6:
                continue
            q_final = mirror(r,sm,idxs,p0_cond,alpha_ov,tau_ov,tau_cf,staged,md_plus)
        elif target_mode != 'soft_q':
            raise ValueError(target_mode)
        row_p = pi0_cpu[bi].clone()
        for j, a_idx in enumerate(idxs):
            row_p[a_idx] = m_eff * q_final[j]
            searched_mask[bi, a_idx] = True
        row_sum = float(row_p.sum().item())
        if row_sum > 1e-8:
            row_p = row_p / row_sum
        p_T[bi] = row_p.to(device)
        g_idx = int(r.get('greedy', idxs[0]))
        g_q = sm.get(g_idx, float(qs.mean().item()))
        for a_idx in idxs:
            adv_targets[bi, a_idx] = float(sm[a_idx] - g_q)
        valid_soft_row[bi] = True
    return p_T, searched_mask, adv_targets, valid_soft_row


def pairwise_rank_loss(logits, rows, valid_counts, *, rank_margin=0.5, rank_min_q_gap=0.15, verified_only=False, weights=None):
    """High-confidence pairwise margin ranking loss pushing best searched candidate above greedy/loser."""
    losses = []
    for bi, (r, n_val) in enumerate(zip(rows, valid_counts)):
        sm = _row_searched_means(r, int(n_val))
        if len(sm) < 2:
            continue
        if verified_only:
            g,c = int(r['greedy']),int(r['choice'])
            if g not in sm:
                continue
            if r.get('is_override',False):
                if c not in sm or c==g:
                    continue
                win,lose = c,g
            else:
                losers = [i for i in sm if sm[g]-sm[i]>=rank_min_q_gap and paired_t(r,g,i)>=1.5]
                if not losers:
                    continue
                win,lose = g,min(losers,key=sm.get)
            weight = min(2.,max(.25,(sm[win]-sm[lose])/.20))
            if weights is not None:
                weight *= weights[bi]
            losses.append(weight*F.softplus(rank_margin-(logits[bi,win]-logits[bi,lose])))
            continue
        best_a, best_q = max(sm.items(), key=lambda x: x[1])
        g = int(r.get('greedy', -1))
        if g in sm and g != best_a:
            lose_a, lose_q = g, sm[g]
        else:
            lose_a, lose_q = min(sm.items(), key=lambda x: x[1])
        gap = best_q - lose_q
        if not (r.get('is_override') or gap >= rank_min_q_gap):
            continue
        if best_a == lose_a or gap <= 1e-6:
            continue
        w = min(2.0, max(0.25, gap / 0.20))
        diff = logits[bi, best_a] - logits[bi, lose_a]
        losses.append(w * F.softplus(float(rank_margin) - diff))
    if not losses:
        return logits.flatten()[:0].sum()
    return torch.stack(losses).mean()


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


def evaluate_distillation(
    model, anchor_model, target_prep, target_rows, anchor_prep, val_anchor_obs,
    *, batch_size=128, device='cuda', tau_q=0.10, shrink_mode='none', gap_ref=0.15,
):
    was_training = model.training
    model.eval()
    total_ce = total_acc = total_ov_acc = total_ov_ce = total_cf_ce = 0.0
    total_n = total_ov_n = total_cf_n = 0
    total_hi_ov_acc = total_hi_ov_n = 0
    soft_q_kl_sum = regret_sum = greedy_regret_sum = net_q_gain_sum = mass_drift_sum = 0.0
    gains = {"ov": [], "cf": []}
    stages = {}
    retained = 0
    clear_deltas = []
    clear_kept = 0
    soft_q_n = 0
    with torch.no_grad():
        for start in range(0, len(target_rows), batch_size):
            chunk = target_rows[start:start + batch_size]
            batch = target_prep.collate([r['observation'] for r in chunk], device)
            valid = ~batch['mask'][:, batch['entities']:]
            logits = model.policy_logits(batch)
            a_logits = anchor_model.policy_logits(batch)
            y = torch.tensor([r['choice'] for r in chunk], dtype=torch.long, device=device)
            ce = F.cross_entropy(logits, y, reduction='none')
            preds = logits.argmax(-1)
            ce_list = ce.tolist()
            total_ce += sum(ce_list)
            total_acc += float((preds == y).sum().item())
            total_n += len(chunk)

            p_T, s_mask, _, v_soft = build_mass_preserving_targets(
                a_logits, valid, chunk, tau_q=tau_q, shrink_mode=shrink_mode, gap_ref=gap_ref,
            )
            cur_lp = logits.log_softmax(-1)
            cur_p = torch.where(valid, cur_lp.exp(), torch.zeros_like(cur_lp))
            a_p = torch.where(valid, a_logits.softmax(-1), torch.zeros_like(a_logits))
            safe_lp = torch.where(valid, cur_lp, torch.zeros_like(cur_lp))
            safe_pt = torch.where(valid, p_T, torch.zeros_like(p_T))
            row_kl = (safe_pt * ((safe_pt.clamp_min(1e-9)).log() - safe_lp)).sum(-1).clamp_min(0.0)
            row_mdrift = ((cur_p * s_mask).sum(-1) - (a_p * s_mask).sum(-1)).abs()

            logits_cpu = logits.detach().cpu()
            valid_counts = valid.sum(-1).detach().cpu().tolist()
            for bi, (p, t, c_val, r) in enumerate(zip(preds.tolist(), y.tolist(), ce_list, chunk)):
                if r.get('is_override'):
                    total_ov_n += 1
                    total_ov_acc += int(p == t)
                    total_ov_ce += c_val
                    if float(r.get('q_diff', 0.0)) >= 0.25:
                        total_hi_ov_n += 1
                        total_hi_ov_acc += int(p == t)
                else:
                    total_cf_n += 1
                    total_cf_ce += c_val
                if bool(v_soft[bi].item()):
                    sm = _row_searched_means(r, int(valid_counts[bi]))
                    if len(sm) >= 2:
                        soft_q_n += 1
                        soft_q_kl_sum += float(row_kl[bi].item())
                        mass_drift_sum += float(row_mdrift[bi].item())
                        best_s_q = max(sm.values())
                        chosen_in_s = max(sm.keys(), key=lambda idx: float(logits_cpu[bi, idx].item()))
                        g_idx = int(r.get('greedy', chosen_in_s))
                        g_q = sm.get(g_idx, sm[chosen_in_s])
                        regret_sum += (best_s_q - sm[chosen_in_s])
                        greedy_regret_sum += (best_s_q - g_q)
                        delta = sm[chosen_in_s] - g_q
                        net_q_gain_sum += delta
                        if (not r.get('is_override') and g_idx in sm and
                                g_q-max(q for a,q in sm.items() if a!=g_idx) >= .05):
                            clear_deltas.append(delta)
                            clear_kept += int(p == g_idx)
                        gains['ov' if r.get('is_override',False) else 'cf'].append(delta)
                        stages.setdefault(stage_key(r),[]).append(delta)
                        retained += int(not r.get('is_override',False) and p == g_idx)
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
        val_clear_cf_n=len(clear_deltas),
        val_clear_cf_retention=clear_kept/max(1,len(clear_deltas)),
        val_clear_cf_q_delta=sum(clear_deltas)/max(1,len(clear_deltas)),
        val_ov_q_gain=sum(gains['ov'])/max(1,len(gains['ov'])),
        val_cf_q_delta=sum(gains['cf'])/max(1,len(gains['cf'])),
        val_cf_retention=retained/max(1,total_cf_n),
        val_stage_net_q_gain={k:sum(v)/len(v) for k,v in stages.items()},
        val_stage_counts={k:len(v) for k,v in stages.items()},
        val_ce=total_ce / max(1, total_n),
        val_confirmed_ce=cf_ce,
        val_override_ce=ov_ce,
        val_balanced_ce=bal_ce,
        val_acc=total_acc / max(1, total_n),
        val_override_acc=total_ov_acc / max(1, total_ov_n) if total_ov_n else None,
        val_high_conf_ov_acc=total_hi_ov_acc / max(1, total_hi_ov_n) if total_hi_ov_n else None,
        val_high_conf_ov_n=total_hi_ov_n,
        val_soft_q_kl=soft_q_kl_sum / max(1, soft_q_n) if soft_q_n else None,
        val_expected_regret=regret_sum / max(1, soft_q_n) if soft_q_n else None,
        val_greedy_regret=greedy_regret_sum / max(1, soft_q_n) if soft_q_n else None,
        val_net_q_gain=net_q_gain_sum / max(1, soft_q_n) if soft_q_n else None,
        val_mass_drift=mass_drift_sum / max(1, soft_q_n) if soft_q_n else None,
        val_anchor_kl=kl_sum / max(1, kl_batches) if kl_batches else 0.0,
        val_belief_mse=belief_drift_sum / max(1, kl_batches) if (kl_batches and getattr(model, 'v36_ctde', False)) else None,
    )


def is_high_impact_override(row):
    """Identify high-leverage overrides (large Q gain or cross-family econ/refine shifts)."""
    if not row.get('is_override'):
        return False
    if float(row.get('q_diff', 0.0)) >= 0.35:
        return True
    if row.get('request_type') == 'action' and row.get('stage') == 'direction':
        af = (row.get('observation') or {}).get('v3', {}).get('actionFamily')
        g = row.get('greedy')
        c = row.get('choice')
        if isinstance(af, list) and g is not None and c is not None and 0 <= g < len(af) and 0 <= c < len(af):
            # 1=econ -> play/heroSkill/refine, or any -> 2=refine
            if af[g] == 1 and af[c] != 1:
                return True
            if af[c] == 2 and af[g] != 2:
                return True
    return False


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
    high_impact_boost=1.0,
    loss_mode='hard_ce',
    tau_q=0.10,
    shrink_mode='none',
    gap_ref=0.15,
    rank_weight=0.0,
    rank_margin=0.5,
    rank_min_q_gap=0.15,
    aux_q_weight=0.0,
    no_family_boost=False,
    overfit_overrides_only=False,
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
    if loss_mode == 'hard_ce' and not train_overrides:
        raise ValueError('No search overrides available for hard_ce distillation')

    anchor_model = copy.deepcopy(model).to(device).eval().requires_grad_(False)
    model.to(device).train()

    # Only optimize Actor policy parameters (keep Critic & Belief Head weights frozen,
    # while belief_kl_weight prevents shared Actor encoder updates from drifting belief predictions!).
    belief_ids = {id(p) for p in model.v36_belief_head.parameters()} if getattr(model, 'v36_ctde', False) else set()
    actor_params = [p for p in parameter_groups(model)['actor'] if id(p) not in belief_ids]
    aux_head = None
    opt_params = list(actor_params)
    if aux_q_weight > 0.0 and getattr(model, 'v34', False):
        w_dim = int(model.actor.width)
        aux_head = torch.nn.Sequential(
            torch.nn.Linear(w_dim * 3, w_dim),
            torch.nn.GELU(),
            torch.nn.Linear(w_dim, 1),
        ).to(device)
        opt_params.extend(aux_head.parameters())
    optimizer = torch.optim.AdamW(opt_params, lr=lr, weight_decay=1e-4)

    target_prep = PreparedObservations([t['observation'] for t in targets], vocab)
    anchor_prep = PreparedObservations(train_anchor_obs + val_anchor_obs, vocab) if (train_anchor_obs or val_anchor_obs) else None

    before = evaluate_distillation(
        model, anchor_model, target_prep, val_targets, anchor_prep, val_anchor_obs,
        device=device, tau_q=tau_q, shrink_mode=shrink_mode, gap_ref=gap_ref,
    )
    best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
    best_metrics = dict(step=0, **before)
    history = [best_metrics]

    n_ov = max(1, int(round(batch_size * override_fraction)))
    n_cf = max(0, batch_size - n_ov) if train_confirmed else 0
    if n_cf == 0:
        n_ov = batch_size

    if loss_mode == 'soft_q':
        # Cancel override/confirmed hard split: 50% uniform + 50% bounded Q-spread weighted (zero action-family hardcoding).
        all_spread_weights = [1.0 + min(3.0, _row_q_spread(r) / 0.10) for r in train_targets]
        n_uni = batch_size // 2
        n_wgt = batch_size - n_uni
    else:
        ov_weights = [
            (float(high_impact_boost) if (not no_family_boost and high_impact_boost > 1.0 and is_high_impact_override(r)) else 1.0)
            * (1.0 + min(1.0, max(0.0, float(r.get('q_diff', 0.0)))))
            for r in train_overrides
        ]
        use_weighted_ov = high_impact_boost > 1.0 and not no_family_boost

    for step in range(1, steps + 1):
        if overfit_overrides_only:
            chosen_targets = [rng.choice(train_overrides) for _ in range(batch_size)]
        elif loss_mode == 'soft_q':
            chosen_targets = [rng.choice(train_targets) for _ in range(n_uni)]
            chosen_targets.extend(rng.choices(train_targets, weights=all_spread_weights, k=n_wgt))
        else:
            if use_weighted_ov:
                chosen_targets = rng.choices(train_overrides, weights=ov_weights, k=n_ov)
            else:
                chosen_targets = [rng.choice(train_overrides) for _ in range(n_ov)]
            if n_cf > 0:
                chosen_targets.extend(rng.choice(train_confirmed) for _ in range(n_cf))
        t_batch = target_prep.collate([r['observation'] for r in chosen_targets], device)
        valid = ~t_batch['mask'][:, t_batch['entities']:]
        if aux_head is not None:
            t_logits, _, cand_repr = model.policy_and_candidate_features(t_batch)
        else:
            t_logits = model.policy_logits(t_batch)
            cand_repr = None

        rank_val = 0.0
        aux_val = 0.0
        if loss_mode == 'soft_q' and not overfit_overrides_only:
            with torch.no_grad():
                a_logits = anchor_model.policy_logits(t_batch)
            p_T, s_mask, adv_targets, v_soft = build_mass_preserving_targets(
                a_logits, valid, chosen_targets, tau_q=tau_q, shrink_mode=shrink_mode, gap_ref=gap_ref,
            )
            cur_lp = t_logits.log_softmax(-1)
            safe_lp = torch.where(valid, cur_lp, torch.zeros_like(cur_lp))
            safe_pt = torch.where(valid, p_T, torch.zeros_like(p_T))
            per_kl = (safe_pt * (safe_pt.clamp_min(1e-9).log() - safe_lp)).sum(-1).clamp_min(0.0)
            ce = per_kl[v_soft].mean() if v_soft.any() else (t_logits.sum() * 0.0)
            if rank_weight > 0.0:
                valid_counts = valid.sum(-1).detach().cpu().tolist()
                r_loss = pairwise_rank_loss(
                    t_logits, chosen_targets, valid_counts,
                    rank_margin=rank_margin, rank_min_q_gap=rank_min_q_gap,
                )
                rank_val = float(r_loss.detach())
                ce = ce + float(rank_weight) * r_loss
            if aux_head is not None and cand_repr is not None and s_mask.any():
                pred_adv = aux_head(cand_repr).squeeze(-1)
                a_loss = F.huber_loss(pred_adv[s_mask], adv_targets[s_mask], delta=0.25)
                aux_val = float(a_loss.detach())
                ce = ce + float(aux_q_weight) * a_loss
        else:
            y = torch.tensor([r['choice'] for r in chosen_targets], dtype=torch.long, device=device)
            q_scale = 1.0 if (no_family_boost or overfit_overrides_only) else (1.5 if high_impact_boost > 1.0 else 1.0)
            w = torch.tensor([1.0 + q_scale * min(1.0, max(0.0, float(r.get('q_diff', 0.0)))) for r in chosen_targets],
                             dtype=torch.float32, device=device)
            ce = (F.cross_entropy(t_logits, y, reduction='none') * w).mean()

        if anchor_kl_weight > 0.0 and train_anchor_obs and not overfit_overrides_only:
            a_chunk = [rng.choice(train_anchor_obs) for _ in range(min(anchor_batch, len(train_anchor_obs)))]
            a_batch = anchor_prep.collate(a_chunk, device)
            kl = forward_kl(anchor_model, model, a_batch, skill_kl_mult=skill_kl_mult, belief_kl_weight=belief_kl_weight)
            loss = ce + anchor_kl_weight * kl
        else:
            kl = ce.new_zeros(())
            loss = ce

        if not torch.isfinite(loss):
            raise RuntimeError('Nonfinite distillation loss')
        optimizer.zero_grad(set_to_none=True)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(opt_params, 1.0)
        optimizer.step()

        if step % eval_every == 0 or step == steps:
            cur = evaluate_distillation(
                model, anchor_model, target_prep, val_targets, anchor_prep, val_anchor_obs,
                device=device, tau_q=tau_q, shrink_mode=shrink_mode, gap_ref=gap_ref,
            )
            rec = dict(
                step=step,
                train_loss=round(float(ce.detach()), 4),
                train_ce=round(float(ce.detach()), 4),
                train_kl=round(float(kl.detach()), 4),
                train_rank=round(rank_val, 4),
                train_aux_q=round(aux_val, 4),
                **cur,
            )
            if overfit_overrides_only:
                # Also compute train_ov_acc directly for the capacity/overfit ceiling diagnostic.
                model.eval()
                tr_hit = 0
                with torch.no_grad():
                    for s0 in range(0, len(train_overrides), 128):
                        ch = train_overrides[s0:s0 + 128]
                        tb = target_prep.collate([r['observation'] for r in ch], device)
                        tl = model.policy_logits(tb)
                        ty = torch.tensor([r['choice'] for r in ch], dtype=torch.long, device=device)
                        tr_hit += int((tl.argmax(-1) == ty).sum().item())
                model.train()
                rec['train_override_acc'] = round(tr_hit / max(1, len(train_overrides)), 4)
            history.append(rec)
            print(json.dumps(rec), flush=True)
            if select_by == 'soft_q':
                metric_key = 'val_soft_q_kl'
            elif select_by == 'regret':
                metric_key = 'val_expected_regret'
            elif select_by == 'balanced':
                metric_key = 'val_balanced_ce'
            else:
                metric_key = 'val_ce'
            cur_val = cur.get(metric_key)
            best_val = best_metrics.get(metric_key)
            if cur_val is not None and (best_val is None or cur_val < best_val) and (overfit_overrides_only or cur['val_anchor_kl'] <= max_anchor_kl):
                best_metrics = rec
                best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}

    model.load_state_dict(best_state)
    return dict(
        train_targets=len(train_targets),
        train_overrides=len(train_overrides),
        val_targets=len(val_targets),
        train_anchor_observations=len(train_anchor_obs),
        val_anchor_observations=len(val_anchor_obs),
        loss_mode=loss_mode,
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
    parser.add_argument('--high-impact-boost', type=float, default=1.0,
                        help='Legacy oversampling boost (ignored when --no-family-boost or --loss-mode soft_q)')
    parser.add_argument('--loss-mode', choices=['hard_ce', 'soft_q'], default='hard_ce')
    parser.add_argument('--tau-q', type=float, default=0.10)
    parser.add_argument('--shrink-mode', choices=['none', 'gap', 'snr'], default='none')
    parser.add_argument('--gap-ref', type=float, default=0.15)
    parser.add_argument('--rank-weight', type=float, default=0.0)
    parser.add_argument('--rank-margin', type=float, default=0.5)
    parser.add_argument('--rank-min-q-gap', type=float, default=0.15)
    parser.add_argument('--aux-q-weight', type=float, default=0.0)
    parser.add_argument('--no-family-boost', action='store_true')
    parser.add_argument('--overfit-overrides-only', action='store_true')
    parser.add_argument('--select-by', choices=['balanced', 'overall', 'soft_q', 'regret'], default='balanced')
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
        if abs(sb - HOLDOUT_SEED_BASE) < MIN_SEED_SEPARATION or abs(sb - BLIND_HOLDOUT_V2_SEED_BASE) < MIN_SEED_SEPARATION or abs(sb - SYNERGY_SEED_BASE) < MIN_SEED_SEPARATION:
            raise ValueError(f'Refusing target file {path} with reserved holdout/synergy seed_base={sb}')
        if data['symbols'] != vocab.symbols:
            raise ValueError(f'Target vocabulary mismatch in {path}')
        all_targets.extend(data['targets'])
    print(f"Loaded {len(all_targets)} targets ({sum(t['is_override'] for t in all_targets)} overrides)", flush=True)

    anchor_obs = (
        [] if args.overfit_overrides_only else collect_anchor_observations(
            model, vocab, games=args.anchor_games, seed_base=args.anchor_seed_base,
            workers=args.workers, device=args.device,
        )
    )
    print(f"Collected {sum(len(g) for _, g in anchor_obs)} normal anchor observations from {len(anchor_obs)} games", flush=True)

    report = distill(
        model, vocab, all_targets, anchor_obs,
        steps=args.steps, batch_size=args.batch_size, anchor_batch=args.anchor_batch,
        lr=args.lr, anchor_kl_weight=args.anchor_kl_weight, belief_kl_weight=args.belief_kl_weight,
        skill_kl_mult=args.skill_kl_mult, max_anchor_kl=args.max_anchor_kl,
        override_fraction=args.override_fraction, high_impact_boost=args.high_impact_boost,
        loss_mode=args.loss_mode, tau_q=args.tau_q, shrink_mode=args.shrink_mode, gap_ref=args.gap_ref,
        rank_weight=args.rank_weight, rank_margin=args.rank_margin, rank_min_q_gap=args.rank_min_q_gap,
        aux_q_weight=args.aux_q_weight, no_family_boost=args.no_family_boost,
        overfit_overrides_only=args.overfit_overrides_only,
        select_by=args.select_by, eval_every=args.eval_every, device=args.device,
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

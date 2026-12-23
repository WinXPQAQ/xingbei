"""70-Hero 3v3 Team Belief-Guided Determinized Search ("Thinking Mode") + Target Harvester.

Upgrades legacy single-hero search-eval.py to unified entity-v3.4/v3.6 3v3 team play:
- Searches all 3 seats of the searching team using in-process policy Uncertainty Gating
  (obvious decisions with top1_prob >= max_top1_prob execute in-process with zero restarts).
- Expands only the Top-K plausible candidates (prob >= min_cand_prob) using K belief-guided
  hidden-hand resamplings driven directly by entity-v3.6's legal v36_belief_head (or uniform).
- Zero opponent-policy peeking: rollout continuations simulate ALL 6 seats with the searcher's
  own neural policy, never accessing external opponent weights or heuristics.
- Uses Common Random Numbers (CRN) and Student-t paired significance testing before overriding
  greedy, and optionally saves counterfactual search targets for offline Expert Iteration.
"""
import argparse
import collections
import hashlib
import json
import math
from pathlib import Path
import random
import time

import torch

from archetypes import synergy_roster
from branching import critical, paired
from champions import MENU_VERSION
from eval_health import make_team_assigner, parse_spec, summarize_match
from eval_synergy import CURATED_MATCHUPS, SYNERGY_SEED_BASE, build_curated_configs, make_fixed_team_roster
from league import roster
from pool import GameRuntime
from v33_opponents import TEAMS, build_mirrored_team_configs, load_unified_checkpoint

HOLDOUT_SEED_BASE = 1980000000
BLIND_HOLDOUT_V2_SEED_BASE = 1985000000
HARVEST_SEED_BASE = 1400000000
MIN_SEED_SEPARATION = 10_000_000


def forced_entry(seat, request_type, stage, index):
    entry = dict(playerId=int(seat), type=request_type, index=int(index))
    if stage is not None:
        entry['stage'] = stage
    return entry


def select_search_choice(cand_indices, greedy, values_by_cand, *, margin=0.10, z=1.65, dominance_gain=0.20, original_m=None):
    """Apply CRN paired t-test with Bonferroni multiple-testing adjustment before overriding greedy."""
    means = {
        c: sum(values_by_cand[c].values()) / len(values_by_cand[c])
        for c in cand_indices if values_by_cand.get(c)
    }
    if not means or greedy not in means:
        # Never override without a valid greedy baseline.
        return greedy, dict(means={int(k): round(float(v), 4) for k, v in means.items()},
                            q_diff=0.0, t_stat=0.0, shared=0, confirmed=False, overridden=False)
    challengers = [c for c in cand_indices if c != greedy and c in means]
    if not challengers:
        return greedy, dict(means={int(k): round(float(v), 4) for k, v in means.items()},
                            q_diff=0.0, t_stat=0.0, shared=0, confirmed=False, overridden=False)
    best_alt = max(challengers, key=lambda c: means[c])
    shared = sorted(set(values_by_cand[best_alt]) & set(values_by_cand[greedy]))
    shared_n = len(shared)
    alt_edge = means[best_alt] - means[greedy]
    chosen = greedy
    t_stat = 0.0
    if alt_edge > margin:
        if z <= 0 and shared_n >= 4:
            chosen = best_alt
        elif shared_n >= 4:
            diff, se = paired([values_by_cand[best_alt][k] for k in shared],
                              [values_by_cand[greedy][k] for k in shared])
            t_stat = diff / se if se > 1e-9 else (float('inf') if diff > 0 else 0.0)
            # Bonferroni-style inflation when comparing m > 1 challengers against greedy.
            m = original_m or len(challengers)
            z_eff = z * (1.0 + 0.22 * math.log(max(1, m)))
            if diff > max(critical(z_eff, shared_n) * se, margin):
                chosen = best_alt
    if chosen == greedy:
        # Compare complete paired world sets. A missing loss must never create dominance.
        g = values_by_cand[greedy]
        if len(g) >= 8 and max(g.values()) <= -0.95:
            for c in sorted(challengers, key=means.get, reverse=True):
                a = values_by_cand[c]
                if a.keys() != g.keys():
                    continue
                gains = [a[k] - g[k] for k in g]
                if min(gains) >= -1e-6 and max(gains) >= dominance_gain - 1e-12:
                    chosen = c
                    alt_edge = means[c] - means[greedy]
                    shared_n = len(g)
                    break
    overridden = (chosen != greedy)
    # A greedy choice is "search-confirmed" ONLY when compared against >=1 challenger on >=4 shared worlds
    # AND no challenger outperforms greedy beyond small noise (+0.05).
    confirmed = (not overridden) and shared_n >= 4 and (alt_edge <= 0.05)
    # Signed edge of the CHOSEN action over the best rejected alternative (always >= 0 for weighting).
    chosen_q_diff = alt_edge if overridden else max(0.0, -alt_edge)
    return chosen, dict(
        means={int(k): round(float(v), 4) for k, v in means.items()},
        best_alt=best_alt, resample_alt=(best_alt if not overridden and alt_edge > margin and t_stat >= 1.0 else None),
        q_diff=round(float(chosen_q_diff), 4),
        t_stat=round(float(t_stat), 3) if math.isfinite(t_stat) else 999.0,
        shared=shared_n,
        confirmed=confirmed,
        overridden=overridden,
    )


def make_rollout_config(real_cfg, forced, seat, seed, belief_weights=None, *, rollout_horizon=0, rollout_value_mode='priv'):
    """Build a strictly fair mental-model rollout config (never peeks at opponent policy)."""
    rollout = {
        k: v for k, v in real_cfg.items()
        if k not in (
            'branch', 'returnChoices', 'trackPublicHands', 'seatTransformPolicies',
            'transformPolicies', 'capture', 'captureSeat', 'profile', 'privilegedCritic',
            'allSeatsV3', 'handwrittenComparison', 'focusSeat', 'focusForm', 'gemPolicy', 'sageRefineFirst',
            'rolloutHorizon', 'rolloutValueMode',
        )
    }
    resample = dict(seat=int(seat), seed=int(seed), strictPublic=True)
    if belief_weights is not None:
        resample['weights'] = belief_weights
    rollout.update(
        profile=False,
        capture=False,
        mixedSeatsV3=True,
        enablePublicFaceMemory=True,
        seatPolicies=['model'] * 6,
        forced=forced,
        resample=resample,
    )
    if rollout_horizon > 0:
        rollout['rolloutHorizon'] = int(rollout_horizon)
        rollout['rolloutValueMode'] = str(rollout_value_mode)
    return rollout


def paired_delta_ci95(search_results, plain_results, configs, resamples=2000):
    """Exact same-(seed, team) matched paired-seed cluster bootstrap 95% CI for (search - plain)."""
    matched_by_seed = collections.defaultdict(list)
    for s_res, p_res, cfg in zip(search_results, plain_results, configs):
        if (s_res is None or p_res is None
                or not s_res.get('terminated') or s_res.get('truncated')
                or not p_res.get('terminated') or p_res.get('truncated')):
            continue
        s_win = 1.0 if s_res['winner'] == cfg['candidateTeam'] else 0.0
        p_win = 1.0 if p_res['winner'] == cfg['candidateTeam'] else 0.0
        matched_by_seed[cfg['seed']].append(s_win - p_win)
    seeds = sorted(matched_by_seed)
    if not seeds:
        return 0.0, [0.0, 0.0]
    deltas = [sum(matched_by_seed[s]) / len(matched_by_seed[s]) for s in seeds]
    mean_d = sum(deltas) / len(deltas)
    rng = random.Random(20261205)
    n = len(deltas)
    boots = sorted(sum(deltas[rng.randrange(n)] for _ in range(n)) / n for _ in range(resamples))
    lo = boots[int(0.025 * resamples)]
    hi = boots[min(resamples - 1, int(0.975 * resamples))]
    return round(mean_d, 4), [round(lo, 4), round(hi, 4)]


def needs_resample(top_alt, greedy, gap, critical_endgame, refine_gap=None, refine_alt_tol=None):
    """Legacy OR without flags. Explicit thresholds opt into joint screening."""
    if critical_endgame:
        return True
    if refine_gap is None and refine_alt_tol is None:
        return top_alt >= greedy - .05 or gap < .25
    return (top_alt >= greedy - (.05 if refine_alt_tol is None else refine_alt_tol)
            and gap < (.25 if refine_gap is None else refine_gap))


def run_team_search(
    runtime,
    model,
    vocab,
    configs,
    *,
    models,
    workers=48,
    device='cuda',
    samples=12,
    max_top1_prob=0.82,
    min_cand_prob=0.05,
    top_k=3,
    margin=0.10,
    z=1.65,
    belief_mode='model',
    max_nodes_per_game=28,
    rollout_horizon=0,
    rollout_value_mode='priv',
    allow_response=True,
    allow_healing=True,
    allow_optional=True,
    unlock_critical_endgame=True,
    probe_target16_refine=False, allow_skill_subchoices=False,
    skill_subchoice_max_top1_prob=1.01, skill_subchoice_min_cand_prob=0.,
    probe_refine_rate=0.0,
    tail_probe_prob=0.0,
    high_conf_audit_rate=0.0,
    samples_refine=0, refine_gap=None, refine_alt_tol=None,
    full_chain_search=False,
    save_all_searched=False,
    collect_targets=False,
):
    """Execute batched uncertainty-gated team belief search across all configs."""
    started = time.time()
    games = [
        dict(
            game_idx=idx,
            config=cfg,
            rng_salt=((int(cfg['seed']) * 1315423911 + (0 if cfg.get('candidateTeam') == 'red' else 1) * 2654435761) & 0x7FFFFFFF),
            forced=[],
            node=None,
            done=False,
            result=None,
            nodes=0,
            decisions=[],
        )
        for idx, cfg in enumerate(configs)
    ]
    stats = collections.Counter()
    harvested = []
    wave = 0
    search_rng_base = 710202605

    while not all(g['done'] for g in games):
        wave += 1
        active = [g for g in games if not g['done']]
        step_jobs = []
        for g in active:
            cfg = g['config']
            use_branch = g['nodes'] < max_nodes_per_game
            job = dict(
                cfg,
                profile=False,
                forced=g['forced'],
                returnChoices=use_branch,
                enablePublicFaceMemory=True,
            )
            if use_branch:
                job['branch'] = dict(
                    seats=list(cfg['candidateSeats']),
                    expand=True,
                    mode='v36-team',
                    maxTop1Prob=max_top1_prob,
                    minCandProb=min_cand_prob,
                    topK=top_k,
                    beliefMode=belief_mode,
                    allowResponse=allow_response,
                    allowHealing=allow_healing,
                    allowOptional=allow_optional,
                    unlockCriticalEndgame=unlock_critical_endgame,
                    probeTarget16Refine=probe_target16_refine,
                    allowSkillSubchoices=allow_skill_subchoices,
                    skillSubchoiceMaxTop1Prob=skill_subchoice_max_top1_prob,
                    skillSubchoiceMinCandProb=skill_subchoice_min_cand_prob,
                    probeRefineRate=probe_refine_rate,
                    tailProbeProb=tail_probe_prob,
                    highConfAuditRate=high_conf_audit_rate,
                )
            else:
                job.pop('branch', None)
            step_jobs.append(job)

        step_out = runtime.run(
            model, vocab, step_jobs, workers=workers, device=device, models=models, binary=True,
        )
        for g, result in zip(active, step_out['results']):
            info = result.get('branchInfo') or {}
            if result.get('forcedUsed', 0) != len(g['forced']):
                # Never silently restart from scratch and misattribute non-search outcomes to search.
                stats['real_forced_mismatch'] += 1
                g['done'] = True
                g['result'] = dict(result, terminated=False, truncated=True, truncationReason='forcedMismatch')
                continue
            if info.get('status') == 'node' and result.get('recorded'):
                rec = result['recorded'][0]
                gate = rec['record']
                search_meta = rec['search']
                g['node'] = dict(
                    seat=int(gate['seat']),
                    hero=gate.get('hero', 'unknown'),
                    requestType=gate['requestType'],
                    stage=gate.get('stage'),
                    turn=gate.get('turn', 0),
                    greedy=int(rec['choice']),
                    top1Prob=float(search_meta['top1Prob']),
                    candIndices=[int(c) for c in search_meta['candIndices']],
                    candProbs=[float(p) for p in search_meta['candProbs']],
                    priorMass=float(search_meta.get('priorMass', sum(search_meta['candProbs']))),
                    tailProbed=bool(search_meta.get('tailProbed', False)),
                    tailInclusionProb=search_meta.get('tailInclusionProb'),
                    beliefWeights=search_meta.get('beliefWeights'),
                    refine_index=gate.get('refineIndex', -1),
                    criticalEndgame=bool(gate.get('criticalEndgame', False)),
                    prefix=result['choices'],
                    observation=rec['observation'] if collect_targets else None,
                )
            elif result.get('terminated'):
                g['done'] = True
                g['result'] = result
            else:
                if info.get('status') not in (None, 'complete') and g['nodes'] < max_nodes_per_game:
                    stats['abnormal_branch_fallback'] += 1
                    g['nodes'] = max_nodes_per_game
                else:
                    g['done'] = True
                    g['result'] = result
                    stats['truncated_games'] += 1

        pending = [g for g in games if not g['done'] and g['node'] is not None]
        if not pending:
            continue

        def world_seed(g, k):
            # Derived from game seed + team (never collides across shards), shared across sibling candidates (CRN).
            return ((search_rng_base ^ g['rng_salt']) + g['nodes'] * 1009 + k * 17) % (2 ** 31)

        rollout_jobs = []
        owners = []
        for gi, g in enumerate(pending):
            node = g['node']
            g['nodes'] += 1
            for cand_idx in node['candIndices']:
                f_prefix = node['prefix'] + [forced_entry(node['seat'], node['requestType'], node['stage'], cand_idx)]
                for k in range(samples):
                    r_seed = world_seed(g, k)
                    rollout_jobs.append(make_rollout_config(
                        g['config'], f_prefix, node['seat'], r_seed, node['beliefWeights'],
                        rollout_horizon=rollout_horizon, rollout_value_mode=rollout_value_mode,
                    ))
                    owners.append((gi, cand_idx, k))

        values_by_game = [collections.defaultdict(dict) for _ in pending]
        if rollout_jobs:
            # Rollouts run strictly with searcher's own model (models={}), zero opponent peeking!
            roll_out = runtime.run(
                model, vocab, rollout_jobs, workers=workers, device=device, models={}, binary=True,
            )
            stats['rollouts'] += len(rollout_jobs)
            for (gi, cand_idx, k), result, job in zip(owners, roll_out['results'], rollout_jobs):
                if result.get('failed'):
                    stats['rollout_rule_errors'] += 1
                    continue
                if result.get('forcedUsed', 0) != len(job['forced']):
                    stats['rollout_invalid'] += 1
                    continue
                if result.get('terminated'):
                    values_by_game[gi][cand_idx][k] = float(result['rewards'][str(job['resample']['seat'])])
                elif rollout_horizon > 0 and result.get('rolloutLeafValue') is not None:
                    stats['rollout_leaf_evals'] += 1
                    values_by_game[gi][cand_idx][k] = max(-1.0, min(1.0, float(result['rolloutLeafValue'])))
                else:
                    stats['rollout_invalid'] += 1
                    continue

        # Stage-2 adaptive CRN resampling for ambiguous/high-leverage nodes (samples -> samples_refine).
        if samples_refine > samples:
            ref_jobs = []
            ref_owners = []
            for gi, g in enumerate(pending):
                node = g['node']
                c_means = {
                    c: (sum(values_by_game[gi][c].values()) / len(values_by_game[gi][c]))
                    for c in node['candIndices'] if values_by_game[gi].get(c)
                }
                if len(c_means) < 2 or node['greedy'] not in c_means:
                    continue
                g_m = c_means[node['greedy']]
                sorted_c = sorted(c_means.items(), key=lambda x: -x[1])
                top_alt = max((m for c, m in c_means.items() if c != node['greedy']), default=-2.0)
                top2_gap = sorted_c[0][1] - sorted_c[1][1]
                needs_refine = needs_resample(top_alt, g_m, top2_gap, node['criticalEndgame'], refine_gap, refine_alt_tol)
                if not needs_refine:
                    continue
                stats['adaptive_refined_nodes'] += 1
                ref_cands = [node['greedy']] + [c for c, _ in sorted_c if c != node['greedy']][:2]
                for cand_idx in ref_cands:
                    f_prefix = node['prefix'] + [forced_entry(node['seat'], node['requestType'], node['stage'], cand_idx)]
                    for k in range(samples, samples_refine):
                        r_seed = world_seed(g, k)
                        ref_jobs.append(make_rollout_config(
                            g['config'], f_prefix, node['seat'], r_seed, node['beliefWeights'],
                            rollout_horizon=rollout_horizon, rollout_value_mode=rollout_value_mode,
                        ))
                        ref_owners.append((gi, cand_idx, k))
            if ref_jobs:
                ref_out = runtime.run(
                    model, vocab, ref_jobs, workers=workers, device=device, models={}, binary=True,
                )
                stats['rollouts'] += len(ref_jobs)
                for (gi, cand_idx, k), result, job in zip(ref_owners, ref_out['results'], ref_jobs):
                    if result.get('failed') or result.get('forcedUsed', 0) != len(job['forced']):
                        stats['rollout_rule_errors' if result.get('failed') else 'rollout_invalid'] += 1
                        continue
                    if result.get('terminated'):
                        values_by_game[gi][cand_idx][k] = float(result['rewards'][str(job['resample']['seat'])])
                    elif rollout_horizon > 0 and result.get('rolloutLeafValue') is not None:
                        stats['rollout_leaf_evals'] += 1
                        values_by_game[gi][cand_idx][k] = max(-1.0, min(1.0, float(result['rolloutLeafValue'])))
                    else:
                        stats['rollout_invalid'] += 1

        # Information-set-safe same-request full action chain / 2-ply expansion:
        # Expands deterministic synchronous sub-stages (direction -> card/skill -> targets) strictly
        # within the SAME player's SAME action request with ZERO intervening decisions/draws/reveals
        # (verified by len(s_prefix) == len(f_prefix) and reqType == 'action').
        # Saves BOTH parent and child targets and commits the winning child into g['forced'] so parent
        # values match actual executed chains (fixing parent/child credit assignment!).
        chain_roots = []
        for gi, g in enumerate(pending):
            node = g['node']
            if not (node['requestType'] == 'action' and node['stage'] == 'direction'):
                continue
            cand_means = [
                sum(values_by_game[gi][c].values()) / len(values_by_game[gi][c])
                for c in node['candIndices'] if values_by_game[gi].get(c)
            ]
            g_vals = values_by_game[gi].get(node['greedy']) or {}
            g_mean = sum(g_vals.values()) / len(g_vals) if g_vals else 0.0
            is_dead_end = bool(node.get('criticalEndgame') and cand_means and g_mean <= -0.95 and max(cand_means) <= -0.80)
            is_chain_cand = bool(full_chain_search and cand_means)
            if is_dead_end or is_chain_cand:
                chain_roots.append((gi, g, is_dead_end))

        # best_chain[(gi, cand_idx)] = dict(best_sc, best_mean, base_mean, sub_prefix, sub_req, sub_stage, sub_cands, sub_greedy, sub_obs, sub_means, sub_world_vals, sub_cand_probs, sub_prior_mass, exec_gap)
        best_chain = {}
        if chain_roots:
            stats['two_ply_root_count'] += len(chain_roots)
            sub_nodes = []
            hop_items = []
            for gi, g, is_dead_end in chain_roots:
                node = g['node']
                for cand_idx in node['candIndices']:
                    # Full chain search also expands greedy direction (catching right-direction / wrong-target errors!).
                    if (not full_chain_search) and cand_idx == node['greedy']:
                        continue
                    f_prefix = node['prefix'] + [forced_entry(node['seat'], node['requestType'], node['stage'], cand_idx)]
                    hop_items.append((gi, g, cand_idx, f_prefix, is_dead_end))
            for _hop in range(2):
                if not hop_items:
                    break
                probe_jobs = []
                for gi, g, cand_idx, f_prefix, _is_de in hop_items:
                    node = g['node']
                    p_job = dict(
                        g['config'],
                        profile=False,
                        capture=False,
                        forced=f_prefix,
                        returnChoices=True,
                        enablePublicFaceMemory=True,
                        seatPolicies=['model'] * 6,
                        branch=dict(
                            seats=[node['seat']],
                            expand=True,
                            mode='v36-team',
                            maxTop1Prob=1.01,
                            minCandProb=0.0,
                            topK=4,
                            beliefMode='uniform',
                            allowResponse=False,
                            allowHealing=False,
                            allowOptional=False,
                        ),
                    )
                    probe_jobs.append(p_job)
                p_out = runtime.run(model, vocab, probe_jobs, workers=min(workers, len(probe_jobs)), device=device, models={}, binary=True)
                next_hop = []
                for (gi, g, cand_idx, f_prefix, is_de), res in zip(hop_items, p_out['results']):
                    if res.get('failed'):
                        stats['branch_probe_errors'] += 1
                    info = res.get('branchInfo') or {}
                    if res.get('forcedUsed', 0) != len(f_prefix) or info.get('status') != 'node' or not res.get('recorded'):
                        continue
                    rec = res['recorded'][0]
                    gate = rec['record']
                    s_prefix = res['choices']
                    # Strict information-set boundary: SAME seat, SAME turn, SAME 'action' request,
                    # and ZERO intervening decisions (len(s_prefix) == len(f_prefix)).
                    if (
                        int(gate['seat']) != g['node']['seat']
                        or gate.get('turn') != g['node']['turn']
                        or gate.get('requestType') != 'action'
                        or len(s_prefix) != len(f_prefix)
                    ):
                        continue
                    s_stage = gate.get('stage')
                    s_meta = rec['search']
                    s_cands = [int(c) for c in s_meta['candIndices']]
                    s_probs = [float(p) for p in s_meta['candProbs']]
                    s_greedy = int(rec['choice'])
                    if s_stage in ('card', 'skill') and _hop == 0:
                        if full_chain_search and len(s_cands) >= 2:
                            sub_nodes.append((gi, g, cand_idx, is_de, s_prefix, gate['requestType'], s_stage, s_cands[:3], s_greedy, s_probs, float(s_meta.get('priorMass', sum(s_probs))), rec['observation'] if collect_targets else None))
                        else:
                            next_hop.append((gi, g, cand_idx, s_prefix + [forced_entry(g['node']['seat'], gate['requestType'], s_stage, s_greedy)], is_de))
                    elif len(s_cands) >= 2:
                        sub_nodes.append((gi, g, cand_idx, is_de, s_prefix, gate['requestType'], s_stage, s_cands[:3], s_greedy, s_probs, float(s_meta.get('priorMass', sum(s_probs))), rec['observation'] if collect_targets else None))
                hop_items = next_hop

            if sub_nodes:
                r2_jobs = []
                r2_owners = []
                sub_meta = {}
                for (gi, g, cand_idx, is_de, s_prefix, s_req, s_stage, s_cands, s_greedy, s_probs, s_pmass, s_obs) in sub_nodes:
                    node = g['node']
                    # Evaluate on the exact same worlds already evaluated for parent cand_idx.
                    parent_ks = sorted(values_by_game[gi].get(cand_idx, {}).keys()) or list(range(samples))
                    sub_meta[(gi, cand_idx)] = dict(
                        is_de=is_de, s_prefix=s_prefix, s_req=s_req, s_stage=s_stage,
                        s_cands=s_cands, s_greedy=s_greedy, s_probs=s_probs, s_pmass=s_pmass, s_obs=s_obs,
                    )
                    for sc in s_cands:
                        fp2 = s_prefix + [forced_entry(node['seat'], s_req, s_stage, sc)]
                        for k in parent_ks:
                            r_seed = world_seed(g, k)
                            r2_jobs.append(make_rollout_config(
                                g['config'], fp2, node['seat'], r_seed, node['beliefWeights'],
                                rollout_horizon=rollout_horizon, rollout_value_mode=rollout_value_mode,
                            ))
                            r2_owners.append((gi, cand_idx, sc, k))
                if r2_jobs:
                    r2_out = runtime.run(model, vocab, r2_jobs, workers=min(workers, len(r2_jobs)), device=device, models={}, binary=True)
                    stats['rollouts'] += len(r2_jobs)
                    stats['two_ply_escapes_tried'] += len(chain_roots)
                    sub_vals = collections.defaultdict(lambda: collections.defaultdict(dict))
                    for (gi, cand_idx, sc, k), result, job in zip(r2_owners, r2_out['results'], r2_jobs):
                        if result.get('failed') or result.get('forcedUsed', 0) != len(job['forced']):
                            stats['rollout_rule_errors' if result.get('failed') else 'rollout_invalid'] += 1
                            continue
                        if result.get('terminated'):
                            sub_vals[(gi, cand_idx)][sc][k] = float(result['rewards'][str(job['resample']['seat'])])
                        elif rollout_horizon > 0 and result.get('rolloutLeafValue') is not None:
                            stats['rollout_leaf_evals'] += 1
                            sub_vals[(gi, cand_idx)][sc][k] = max(-1.0, min(1.0, float(result['rolloutLeafValue'])))
                        else:
                            stats['rollout_invalid'] += 1
                    for (gi, cand_idx), sc_map in sub_vals.items():
                        meta = sub_meta[(gi, cand_idx)]
                        sc_means = {sc: sum(kmap.values()) / len(kmap) for sc, kmap in sc_map.items() if kmap}
                        if not sc_means:
                            continue
                        best_sc, best_mean = max(sc_means.items(), key=lambda x: x[1])
                        base_map = values_by_game[gi].get(cand_idx) or {}
                        base_mean = sum(base_map.values()) / len(base_map) if base_map else -2.0
                        exec_gap = best_mean - base_mean
                        stats['execution_gap_count'] += 1
                        stats['execution_gap_sum'] += max(0.0, exec_gap)
                        improved = (best_mean > base_mean + 1e-3) if meta['is_de'] else (best_sc != meta['s_greedy'] and exec_gap >= max(0.05, margin * 0.5))
                        if improved:
                            values_by_game[gi][cand_idx] = sc_map[best_sc]
                            stats['two_ply_escapes_found'] += 1
                            stats['two_ply_candidate_improved'] += 1
                        best_chain[(gi, cand_idx)] = dict(
                            best_sc=int(best_sc),
                            best_mean=round(float(best_mean), 4),
                            base_mean=round(float(base_mean), 4),
                            exec_gap=round(float(exec_gap), 4),
                            improved=bool(improved),
                            sub_vals=sc_map,
                            sub_means={int(k): round(float(v), 4) for k, v in sc_means.items()},
                            **meta,
                        )

        for gi, g in enumerate(pending):
            node = g['node']
            chosen, info = select_search_choice(
                node['candIndices'], node['greedy'], values_by_game[gi], margin=margin, z=z,
            )
            stats['nodes_searched'] += 1
            stats['effective_search_nodes'] += int(info['shared'] >= 4)
            stats['critical_endgame_nodes'] += int(node['criticalEndgame'])
            stats['refine_legal_nodes'] += int(node['refine_index'] >= 0)
            stats['refine_candidate_nodes'] += int(node['refine_index'] in node['candIndices'])
            if info['overridden']:
                stats['overrides'] += 1
            if node['beliefWeights'] is not None:
                stats['belief_guided_nodes'] += 1
            chain_hit = best_chain.get((gi, chosen))
            if chain_hit and chain_hit['improved']:
                stats['two_ply_changed_root_choice'] += 1
                if info['overridden']:
                    stats['two_ply_selected_override'] += 1
            rec_summary = dict(
                turn=node['turn'],
                seat=node['seat'],
                hero=node['hero'],
                requestType=node['requestType'],
                stage=node['stage'],
                greedy=node['greedy'],
                chosen=chosen,
                top1Prob=round(node['top1Prob'], 4),
                **info,
            )
            g['decisions'].append(rec_summary)
            should_save = collect_targets and node['observation'] is not None and (save_all_searched or info['overridden'] or info['confirmed'])
            if should_save:
                world_vals_compact = {
                    int(c): [round(float(v), 4) for _, v in sorted(values_by_game[gi][c].items())]
                    for c in node['candIndices'] if values_by_game[gi].get(c)
                }
                harvested.append(dict(
                    observation=node['observation'],
                    critical_endgame=node['criticalEndgame'], refine_index=node['refine_index'],
                    choice=int(chosen),
                    greedy=int(node['greedy']),
                    is_override=bool(info['overridden']),
                    is_confirmed=bool(info['confirmed']),
                    q_diff=float(info['q_diff']),
                    t_stat=float(info['t_stat']),
                    shared=int(info['shared']),
                    hero=node['hero'],
                    request_type=node['requestType'],
                    stage=node['stage'],
                    game_seed=int(g['config']['seed']),
                    seat=int(node['seat']),
                    means=info['means'],
                    world_values=world_vals_compact,
                    cand_indices=list(node['candIndices']),
                    cand_probs=[round(float(p), 5) for p in node['candProbs']],
                    prior_mass=round(float(node.get('priorMass', sum(node['candProbs']))), 5),
                    tail_probed=bool(node.get('tailProbed', False)),
                    execution_gap=chain_hit['exec_gap'] if chain_hit else 0.0,
                ))
            # Commit winning child into g['forced'] AND save child target so parent & child stay 100% consistent!
            if chain_hit and chain_hit['improved'] and chain_hit['best_sc'] != chain_hit['s_greedy']:
                g['forced'] = chain_hit['s_prefix'] + [forced_entry(node['seat'], chain_hit['s_req'], chain_hit['s_stage'], chain_hit['best_sc'])]
                if collect_targets and chain_hit['s_obs'] is not None:
                    sc_chosen, sc_info = select_search_choice(
                        chain_hit['s_cands'], chain_hit['s_greedy'], chain_hit['sub_vals'], margin=margin, z=z,
                    )
                    sub_world_compact = {
                        int(c): [round(float(v), 4) for _, v in sorted(chain_hit['sub_vals'][c].items())]
                        for c in chain_hit['s_cands'] if chain_hit['sub_vals'].get(c)
                    }
                    harvested.append(dict(
                        observation=chain_hit['s_obs'],
                        choice=int(chain_hit['best_sc']),
                        greedy=int(chain_hit['s_greedy']),
                        is_override=True,
                        is_confirmed=False,
                        is_chain_child=True,
                        parent_choice=int(chosen),
                        q_diff=float(max(sc_info['q_diff'], chain_hit['exec_gap'])),
                        t_stat=float(sc_info['t_stat']),
                        shared=int(sc_info['shared']),
                        hero=node['hero'],
                        request_type=chain_hit['s_req'],
                        stage=chain_hit['s_stage'],
                        game_seed=int(g['config']['seed']),
                        seat=int(node['seat']),
                        means=chain_hit['sub_means'],
                        world_values=sub_world_compact,
                        cand_indices=list(chain_hit['s_cands']),
                        cand_probs=[round(float(p), 5) for p in chain_hit['s_probs']],
                        prior_mass=round(float(chain_hit['s_pmass']), 5),
                        tail_probed=False,
                        execution_gap=chain_hit['exec_gap'],
                    ))
                    stats['chain_child_targets_saved'] += 1
            else:
                g['forced'] = node['prefix'] + [forced_entry(node['seat'], node['requestType'], node['stage'], chosen)]
            g['node'] = None

        print(json.dumps(dict(
            wave=wave,
            elapsed_s=round(time.time() - started, 1),
            done=sum(g['done'] for g in games),
            total=len(games),
            refined=stats['adaptive_refined_nodes'], targets=len(harvested),
            nodes=stats['nodes_searched'],
            overrides=stats['overrides'],
            rollouts=stats['rollouts'],
            err=stats['rollout_rule_errors'],
            inv=stats['rollout_invalid'],
        )), flush=True)

    stats['invalid_rollouts'] = stats['rollout_invalid'] + stats['rollout_rule_errors']
    stats['invalid_rollout_rate'] = stats['invalid_rollouts'] / max(1, stats['rollouts'])
    results = [g['result'] for g in games]
    decisions_per_game = [g['decisions'] for g in games]
    return results, decisions_per_game, dict(stats), harvested, round(time.time() - started, 2)


def build_harvest_configs(pairs, seed_base, revision, synergy_fraction=0.5, curated_fraction=0.0, focus_heroes=(), focus_fraction=0.0):
    """Build self-play search harvesting configs on disjoint seeds (mix of curated, synergy, focus, and balanced rosters)."""
    configs = []
    curated_n = int(round(pairs * curated_fraction))
    roster_base = (seed_base - HARVEST_SEED_BASE) // 100
    focus_list = list(focus_heroes or ())
    rng_f = random.Random(seed_base + 9973)
    for pair_idx in range(pairs):
        r_idx = abs(roster_base + pair_idx)
        seed = seed_base + pair_idx
        start = pair_idx % 6
        is_curated = pair_idx < curated_n
        if is_curated:
            _, syn_trio, econ_trio = CURATED_MATCHUPS[r_idx % len(CURATED_MATCHUPS)]
            # Keep heroes FIXED across mirror=0/1 so searcher plays BOTH syn_trio AND econ_trio equally!
            curated_heroes = make_fixed_team_roster(syn_trio, econ_trio) if (pair_idx % 2 == 0) else make_fixed_team_roster(econ_trio, syn_trio)
        else:
            use_syn = (pair_idx % 2 == 0) if synergy_fraction == 0.5 else ((pair_idx * 0.61803398875) % 1.0 < synergy_fraction)
            base_heroes = list(synergy_roster(r_idx) if use_syn else roster(r_idx))
            if focus_list and focus_fraction > 0 and rng_f.random() < focus_fraction:
                fh = focus_list[pair_idx % len(focus_list)]
                if fh not in base_heroes:
                    # Place on a deterministic seat rotating across all 6 seats.
                    base_heroes[pair_idx % 6] = fh
        for mirror in (0, 1):
            cand_team = 'red' if mirror == 0 else 'blue'
            cand_seats = [s for s in range(6) if TEAMS[s] == cand_team]
            heroes = curated_heroes if is_curated else base_heroes
            configs.append(dict(
                seed=seed,
                heroIds=heroes,
                start=start,
                revision=revision,
                ruleVariant='standard',
                decisionMode='hierarchical-v3',
                mixedSeatsV3=True,
                menuVersion=MENU_VERSION,
                profile=False,
                capture=False,
                seatPolicies=['model'] * 6,
                opponent='self',
                candidateTeam=cand_team,
                candidateSeats=cand_seats,
                isCurated=bool(is_curated),
            ))
    return configs


def summarize_overrides(decisions_per_game):
    by_stage = collections.Counter()
    by_hero = collections.Counter()
    total_nodes = total_overrides = 0
    for decs in decisions_per_game:
        for d in decs:
            total_nodes += 1
            if d['overridden']:
                total_overrides += 1
                by_stage[f"{d['requestType']}/{d['stage'] or 'root'}"] += 1
                by_hero[d['hero']] += 1
    return dict(
        total_nodes=total_nodes,
        total_overrides=total_overrides,
        override_rate=round(total_overrides / max(1, total_nodes), 4),
        by_stage=dict(by_stage.most_common(12)),
        top_heroes=dict(by_hero.most_common(15)),
    )


def format_markdown(report):
    sc = report['search_config']
    h_str = f"；截断视界：`H={sc['rollout_horizon']} ({sc['rollout_value_mode']})`" if sc.get('rollout_horizon', 0) > 0 else '；截断视界：全盘终局'
    lines = [
        f"# V3.6 信念驱动重抽搜索报告 · {report['suite']} · {report['candidate']['label']}",
        '',
        f"- 信念模式：`{sc['belief_mode']}`{h_str}；每候选采样：`K={sc['samples']}`；"
        f"门控：`top1<{sc['max_top1_prob']}`、`topK={sc['top_k']}`、"
        f"`minP={sc['min_cand_prob']}`；检验：`margin={sc['margin']}`、`z={sc['z']}`",
        '',
        '| 对阵 | Plain 胜率 (95% CI) | Search 胜率 (95% CI) | Search − Plain (95% CI) | 搜索节点 / 改选率 | 耗时 (s) |',
        '| --- | --- | --- | --- | --- | --- |',
    ]
    for name, sec in report['matches'].items():
        p = sec['plain']
        s = sec['search']
        d = sec['delta']
        ov = sec['override_summary']
        p_ci = f"[{p['paired_seed_interval95'][0]:.3f}, {p['paired_seed_interval95'][1]:.3f}]" if p else '—'
        s_ci = f"[{s['paired_seed_interval95'][0]:.3f}, {s['paired_seed_interval95'][1]:.3f}]"
        p_str = f"{p['win_rate']:.3f} {p_ci}" if p else '—'
        d_str = f"{d['mean']:+.3f} [{d['ci95'][0]:+.3f}, {d['ci95'][1]:+.3f}]" if d else '—'
        lines.append(
            f"| {name} | {p_str} | {s['win_rate']:.3f} {s_ci} | {d_str} | "
            f"{ov['total_nodes']} ({ov['total_overrides']} / {ov['override_rate']*100:.1f}%) | {sec['search_seconds']:.1f} |"
        )
    return '\n'.join(lines) + '\n'


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--candidate', required=True, help='unified:/path/to/checkpoint.pt')
    parser.add_argument('--suite', choices=['holdout', 'synergy', 'harvest'], default='holdout')
    parser.add_argument('--opponents', nargs='+', default=['self'],
                        help='Holdout opponents (self, handwritten-v3, unified:<path>, champions:<dir>)')
    parser.add_argument('--econ-opponent', default='self', help='Opponent for synergy suite')
    parser.add_argument('--pairs', type=int, default=30, help='Mirrored pairs per matchup (2*pairs games)')
    parser.add_argument('--synergy-fraction', type=float, default=0.5, help='Harvest non-curated synergy roster fraction')
    parser.add_argument('--curated-fraction', type=float, default=0.0, help='Harvest curated hard-synergy trio fraction [0, 0.8]')
    parser.add_argument('--focus-heroes', type=str, default='', help='Comma-separated focus heroes to inject into harvest games')
    parser.add_argument('--focus-fraction', type=float, default=0.0, help='Fraction of non-curated harvest pairs forced to include a focus hero')
    parser.add_argument('--seed-base', type=int, default=None)
    parser.add_argument('--samples', type=int, default=12, help='Resampling worlds K per candidate')
    parser.add_argument('--max-top1-prob', type=float, default=0.82)
    parser.add_argument('--min-cand-prob', type=float, default=0.05)
    parser.add_argument('--top-k', type=int, default=3)
    parser.add_argument('--margin', type=float, default=0.10)
    parser.add_argument('--z', type=float, default=1.65)
    parser.add_argument('--belief-mode', choices=['model', 'uniform'], default='model')
    parser.add_argument('--rollout-horizon', type=int, default=0,
                        help='Depth-limited rollout turns before Critic value bootstrap (0 = full game to terminal)')
    parser.add_argument('--rollout-value-mode', choices=['critic', 'priv'], default='priv',
                        help='Leaf value head when --rollout-horizon > 0 (public critic or omniscient priv critic in imagined worlds)')
    parser.add_argument('--max-nodes-per-game', type=int, default=28)
    parser.add_argument('--no-response', action='store_true')
    parser.add_argument('--no-healing', action='store_true')
    parser.add_argument('--no-optional', action='store_true')
    parser.add_argument('--no-unlock-critical-endgame', action='store_true')
    parser.add_argument('--probe-refine-rate', type=float, default=0.0,
                        help='Deprecated legacy flag (prefer universal --tail-probe-prob)')
    parser.add_argument('--tail-probe-prob', type=float, default=0.0,
                        help='Universal zero-hardcoding probability of adding 1 uniform unsearched legal candidate')
    parser.add_argument('--high-conf-audit-rate', type=float, default=0.0,
                        help='Universal probability of auditing high-confidence (top1 >= max_top1_prob) nodes')
    parser.add_argument('--refine-gap', type=float, help='Joint screening: strict top-two gap')
    parser.add_argument('--refine-alt-tol', type=float, help='Joint screening: max alternative deficit')
    parser.add_argument('--samples-refine', type=int, default=0,
                        help='Two-stage adaptive resampling worlds for ambiguous nodes (0 = disabled)')
    parser.add_argument('--full-chain-search', action='store_true',
                        help='Expand same-request action chains (incl. greedy) and save+commit winning child targets')
    parser.add_argument('--save-all-searched', action='store_true',
                        help='Save ALL searched nodes (with means & world_values) for Soft-Q distillation')
    parser.add_argument('--skip-plain', action='store_true')
    parser.add_argument('--workers', type=int, default=48)
    parser.add_argument('--device', default='cuda')
    parser.add_argument('--revision', default='v3.6-search')
    parser.add_argument('--save-targets', type=Path, help='Save harvested search target observations to .pt')
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--markdown', type=Path)
    args = parser.parse_args()

    if any(v is not None and (not math.isfinite(v) or v < 0) for v in (args.refine_gap,args.refine_alt_tol)):
        parser.error('Refinement thresholds must be finite and non-negative')
    if args.samples < 1:
        parser.error('--samples must be >= 1')
    if args.rollout_horizon < 0:
        parser.error('--rollout-horizon must be >= 0')
    if args.pairs < 1 or args.top_k < 2 or args.max_nodes_per_game < 1:
        parser.error('Invalid positive search parameter')
    if not 0.0 <= args.synergy_fraction <= 1.0 or not 0.0 <= args.curated_fraction <= 0.8:
        parser.error('Invalid synergy/curated fraction')
    if args.save_targets is not None and args.suite != 'harvest':
        parser.error('--save-targets is only permitted with --suite harvest (never leak holdout/synergy seeds into distillation)')

    torch.set_num_threads(2)
    if args.device == 'cuda' and not torch.cuda.is_available():
        raise RuntimeError('CUDA requested but unavailable')
    if args.device == 'cuda':
        torch.backends.cuda.matmul.allow_tf32 = True

    cand_spec = parse_spec(args.candidate, role='candidate')
    if cand_spec['kind'] != 'unified':
        raise ValueError('search_v36.py requires a unified entity-v3.4/v3.6 candidate')
    cand_model, cand_vocab, cp = load_unified_checkpoint(cand_spec['path'])
    cand_sha = hashlib.sha256(Path(cand_spec['path']).read_bytes()).hexdigest()
    cand_id = dict(
        kind='unified', path=str(cand_spec['path']), sha256=cand_sha,
        architecture=cp.get('architecture'), label=f"unified:{Path(cand_spec['path']).stem}#{cand_sha[:8]}",
    )

    if args.seed_base is None:
        seed_base = (HOLDOUT_SEED_BASE if args.suite == 'holdout'
                     else (SYNERGY_SEED_BASE if args.suite == 'synergy' else HARVEST_SEED_BASE))
    else:
        seed_base = args.seed_base
    if args.suite == 'harvest':
        for reserved_name, reserved_base in (('holdout', HOLDOUT_SEED_BASE), ('blind_v2', BLIND_HOLDOUT_V2_SEED_BASE), ('synergy', SYNERGY_SEED_BASE)):
            if abs(seed_base - reserved_base) < MIN_SEED_SEPARATION:
                parser.error(f'Harvest seed_base ({seed_base}) must be >= {MIN_SEED_SEPARATION} from {reserved_name} ({reserved_base})')

    search_cfg = dict(
        samples=args.samples,
        max_top1_prob=args.max_top1_prob,
        min_cand_prob=args.min_cand_prob,
        top_k=args.top_k,
        margin=args.margin,
        z=args.z,
        belief_mode=args.belief_mode,
        rollout_horizon=args.rollout_horizon,
        rollout_value_mode=args.rollout_value_mode if args.rollout_horizon > 0 else 'terminal',
        max_nodes_per_game=args.max_nodes_per_game,
        allow_response=not args.no_response,
        allow_healing=not args.no_healing,
        allow_optional=not args.no_optional,
        unlock_critical_endgame=not args.no_unlock_critical_endgame,
        probe_refine_rate=args.probe_refine_rate,
        tail_probe_prob=args.tail_probe_prob,
        high_conf_audit_rate=args.high_conf_audit_rate,
        samples_refine=args.samples_refine, refine_gap=args.refine_gap, refine_alt_tol=args.refine_alt_tol,
        full_chain_search=args.full_chain_search,
        save_all_searched=args.save_all_searched,
    )

    def cand_assign(heroes, seats, seat_policies, seat_transforms, models_out):
        for s in seats:
            seat_policies[s] = 'model'

    model_cache = {}
    match_plans = []
    if args.suite == 'holdout':
        for idx_o, opp_raw in enumerate(args.opponents):
            if opp_raw == 'self':
                def self_assign(heroes, seats, seat_policies, seat_transforms, models_out):
                    for s in seats:
                        seat_policies[s] = 'model'
                configs, opp_models = build_mirrored_team_configs(
                    pairs=args.pairs, seed_base=seed_base, revision=args.revision,
                    roster_fn=roster, candidate_side_fn=cand_assign, opponent_side_fn=self_assign,
                    opponent_label='self',
                )
                match_plans.append(('self', configs, opp_models))
            else:
                spec = parse_spec(opp_raw, role='opponent')
                opp_assign, _ = make_team_assigner(spec, is_candidate=False, model_key=f'opp{idx_o}', cache=model_cache)
                configs, opp_models = build_mirrored_team_configs(
                    pairs=args.pairs, seed_base=seed_base, revision=args.revision,
                    roster_fn=roster, candidate_side_fn=cand_assign, opponent_side_fn=opp_assign,
                    opponent_label=spec['label'],
                )
                match_plans.append((spec['label'], configs, opp_models))
    elif args.suite == 'synergy':
        if args.econ_opponent == 'self':
            opp_assign = cand_assign
            opp_label = 'self'
        else:
            spec = parse_spec(args.econ_opponent, role='opponent')
            opp_assign, _ = make_team_assigner(spec, is_candidate=False, model_key='econ', cache=model_cache)
            opp_label = spec['label']
        for idx, (m_name, syn_trio, econ_trio) in enumerate(CURATED_MATCHUPS):
            configs, opp_models = build_curated_configs(
                synergy_trio=syn_trio, econ_trio=econ_trio, pairs=args.pairs,
                seed_base=seed_base + idx * 1000, revision=args.revision,
                cand_assign=cand_assign, opp_assign=opp_assign, label=opp_label,
            )
            match_plans.append((m_name, configs, opp_models))
    else:  # harvest
        focus_heroes = [h.strip() for h in args.focus_heroes.split(',') if h.strip()]
        configs = build_harvest_configs(
            args.pairs, seed_base, args.revision,
            synergy_fraction=args.synergy_fraction,
            curated_fraction=args.curated_fraction,
            focus_heroes=focus_heroes,
            focus_fraction=args.focus_fraction,
        )
        match_plans.append(('harvest_self', configs, {}))

    report = dict(
        suite=args.suite,
        menuVersion=MENU_VERSION,
        revision=args.revision,
        seed_base=seed_base,
        pairs=args.pairs,
        candidate=cand_id,
        search_config=search_cfg,
        matches={},
    )
    all_harvested = []
    total_started = time.time()

    with GameRuntime() as runtime:
        for name, configs, opp_models in match_plans:
            plain_summary = None
            plain_results = None
            if not args.skip_plain and args.suite != 'harvest':
                plain_jobs = [dict(c, profile=False, enablePublicFaceMemory=True) for c in configs]
                p_start = time.time()
                p_out = runtime.run(
                    cand_model, cand_vocab, plain_jobs, workers=args.workers,
                    device=args.device, models=opp_models, binary=True,
                )
                plain_results = p_out['results']
                plain_summary = summarize_match(plain_results, configs)
                plain_summary['wall_seconds'] = round(time.time() - p_start, 2)

            s_results, decs, s_stats, harvested, s_sec = run_team_search(
                runtime, cand_model, cand_vocab, configs,
                models=opp_models, workers=args.workers, device=args.device,
                samples=args.samples, max_top1_prob=args.max_top1_prob,
                min_cand_prob=args.min_cand_prob, top_k=args.top_k,
                margin=args.margin, z=args.z, belief_mode=args.belief_mode,
                rollout_horizon=args.rollout_horizon,
                rollout_value_mode=args.rollout_value_mode,
                max_nodes_per_game=args.max_nodes_per_game,
                allow_response=not args.no_response,
                allow_healing=not args.no_healing,
                allow_optional=not args.no_optional,
                unlock_critical_endgame=not args.no_unlock_critical_endgame,
                probe_refine_rate=args.probe_refine_rate,
                tail_probe_prob=args.tail_probe_prob,
                high_conf_audit_rate=args.high_conf_audit_rate,
                samples_refine=args.samples_refine, refine_gap=args.refine_gap, refine_alt_tol=args.refine_alt_tol,
                full_chain_search=args.full_chain_search,
                save_all_searched=args.save_all_searched,
                collect_targets=(args.save_targets is not None),
            )
            all_harvested.extend(harvested)
            search_summary = summarize_match(s_results, configs)
            delta_info = None
            if plain_results is not None:
                d_mean, d_ci = paired_delta_ci95(s_results, plain_results, configs)
                delta_info = dict(mean=d_mean, ci95=d_ci)
            ov_summary = summarize_overrides(decs)
            report['matches'][name] = dict(
                plain=plain_summary,
                search=search_summary,
                delta=delta_info,
                search_stats=s_stats,
                override_summary=ov_summary,
                search_seconds=s_sec,
            )

    report['total_wall_seconds'] = round(time.time() - total_started, 2)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n')
    md = format_markdown(report)
    if args.markdown:
        args.markdown.parent.mkdir(parents=True, exist_ok=True)
        args.markdown.write_text(md)
    if args.save_targets is not None:
        args.save_targets.parent.mkdir(parents=True, exist_ok=True)
        tmp_targets = args.save_targets.with_suffix(args.save_targets.suffix + '.tmp')
        torch.save(dict(
            suite=args.suite,
            seed_base=int(seed_base),
            candidate=cand_id,
            symbols=cand_vocab.symbols,
            search_config=search_cfg,
            targets=all_harvested,
        ), tmp_targets)
        tmp_targets.replace(args.save_targets)
        print(f"Saved {len(all_harvested)} search targets ({sum(t['is_override'] for t in all_harvested)} overrides) to {args.save_targets}", flush=True)
    print(md, flush=True)


if __name__ == '__main__':
    main()

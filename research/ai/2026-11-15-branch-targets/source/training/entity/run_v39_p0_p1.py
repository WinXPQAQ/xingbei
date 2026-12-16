"""V3.9 Consensus P0 (Audit & Paired Evaluation) + P1 (Mass-Preserving Soft-Q Distillation Ablation).

Runs cleanly on H200 inside an isolated work directory while reading frozen V3.8 Stage A / Gen01
artifacts for offline diagnostics and apples-to-apples ablation.
"""
import argparse
import collections
import json
import math
import random
import subprocess
import sys
import time
from pathlib import Path

import torch

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from archetypes import synergy_roster
from champions import MENU_VERSION
from eval_health import make_team_assigner, parse_spec, summarize_match
from eval_synergy import CURATED_MATCHUPS, make_fixed_team_roster
from league import roster
from pool import GameRuntime
from search_v36 import forced_entry, make_rollout_config
from v33_opponents import TEAMS, build_mirrored_team_configs, load_unified_checkpoint


def paired_bootstrap_delta(outcomes_a, outcomes_b, n_boot=2000, seed=20261213):
    """Exact seed-clustered paired bootstrap delta (A - B) from pair_outcomes [[seed, wins, comp], ...]."""
    map_a = {int(s): (int(w), int(c)) for s, w, c in outcomes_a}
    map_b = {int(s): (int(w), int(c)) for s, w, c in outcomes_b}
    common = sorted(set(map_a.keys()) & set(map_b.keys()))
    if not common:
        return None
    pairs = [(map_a[s][0], map_a[s][1], map_b[s][0], map_b[s][1]) for s in common]
    wa = sum(x[0] for x in pairs)
    ca = sum(x[1] for x in pairs)
    wb = sum(x[2] for x in pairs)
    cb = sum(x[3] for x in pairs)
    delta = (wa / ca) - (wb / cb)
    rng = random.Random(seed)
    boot = []
    k = len(pairs)
    for _ in range(n_boot):
        smp = rng.choices(pairs, k=k)
        swa = sum(x[0] for x in smp)
        sca = sum(x[1] for x in smp)
        swb = sum(x[2] for x in smp)
        scb = sum(x[3] for x in smp)
        boot.append((swa / sca) - (swb / scb))
    boot.sort()
    return dict(
        common_pairs=k,
        wr_a=round(wa / ca, 4),
        wr_b=round(wb / cb, 4),
        delta=round(delta, 4),
        ci95=[round(boot[int(0.025 * n_boot)], 4), round(boot[int(0.975 * n_boot)], 4)],
        p_positive=round(sum(1 for x in boot if x > 0.0) / n_boot, 4),
    )


def run_cmd(cmd, cwd=ROOT):
    print('[v39-p0p1] RUN:', ' '.join(str(c) for c in cmd), flush=True)
    subprocess.run([str(c) for c in cmd], cwd=str(cwd), check=True)


def audit_throughput(model_path, device='cuda', worker_counts=(48, 96, 128)):
    model, vocab, _ = load_unified_checkpoint(model_path)
    cfgs = []
    for i in range(100):
        cfgs.append(dict(
            seed=1510000000 + i,
            heroIds=list(roster(i)),
            start=i % 6,
            revision='v39-bench',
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
    results = {}
    best_w, best_gps = 48, 0.0
    for w in worker_counts:
        t0 = time.time()
        with GameRuntime() as rt:
            out = rt.run(model, vocab, cfgs, workers=w, device=device, binary=True)
        sec = max(0.01, time.time() - t0)
        comp = sum(1 for r in out['results'] if r.get('terminated') and not r.get('truncated'))
        gps = comp / sec
        results[str(w)] = dict(games=comp, wall_s=round(sec, 2), games_per_s=round(gps, 2))
        if gps > best_gps:
            best_gps = gps
            best_w = w
    return dict(benchmarks=results, recommended_workers=best_w)


def audit_legacy_curated_bias(synced_ckpt, old_gen01_dir, workers=96, device='cuda'):
    """Replay EXACT legacy Gen01 harvest configs (with old mirror swap) using plain vs plain to strip curated bias."""
    model, vocab, _ = load_unified_checkpoint(synced_ckpt)
    legacy_cfgs = []
    for shard in range(8):
        seed_base = 1441000000 + shard * 10000
        pairs = 50
        curated_n = int(round(pairs * 0.20))
        roster_base = (seed_base - 1400000000) // 100
        for pair_idx in range(pairs):
            r_idx = abs(roster_base + pair_idx)
            seed = seed_base + pair_idx
            start = pair_idx % 6
            is_curated = pair_idx < curated_n
            if is_curated:
                _, syn_trio, econ_trio = CURATED_MATCHUPS[r_idx % len(CURATED_MATCHUPS)]
            else:
                use_syn = (pair_idx % 2 == 0)
                base_heroes = list(synergy_roster(r_idx) if use_syn else roster(r_idx))
            for mirror in (0, 1):
                cand_team = 'red' if mirror == 0 else 'blue'
                cand_seats = [s for s in range(6) if TEAMS[s] == cand_team]
                if is_curated:
                    heroes = make_fixed_team_roster(syn_trio, econ_trio) if mirror == 0 else make_fixed_team_roster(econ_trio, syn_trio)
                else:
                    heroes = base_heroes
                legacy_cfgs.append(dict(
                    seed=seed, heroIds=heroes, start=start, revision='v39-curated-audit',
                    ruleVariant='standard', decisionMode='hierarchical-v3', mixedSeatsV3=True,
                    menuVersion=MENU_VERSION, profile=False, capture=False, enablePublicFaceMemory=True,
                    seatPolicies=['model'] * 6, opponent='self',
                    candidateTeam=cand_team, candidateSeats=cand_seats, isCurated=is_curated,
                ))
    with GameRuntime() as rt:
        out = rt.run(model, vocab, legacy_cfgs, workers=workers, device=device, binary=True)
    cur_w = cur_g = non_w = non_g = 0
    for cfg, res in zip(legacy_cfgs, out['results']):
        if not res.get('terminated') or res.get('truncated'):
            continue
        won = int(res['winner'] == cfg['candidateTeam'])
        if cfg['isCurated']:
            cur_g += 1
            cur_w += won
        else:
            non_g += 1
            non_w += won
    # Read reported Gen01 search total wins
    s_tot_w = s_tot_g = 0
    for p in sorted(Path(old_gen01_dir).glob('harvest-shard-*.json')):
        hs = json.loads(p.read_text())['matches']['harvest_self']['search']
        s_tot_w += hs['wins']
        s_tot_g += hs['games']
    plain_all = (cur_w + non_w) / max(1, cur_g + non_g)
    search_all = s_tot_w / max(1, s_tot_g)
    return dict(
        plain_curated=dict(wins=cur_w, games=cur_g, wr=round(cur_w / max(1, cur_g), 4)),
        plain_non_curated=dict(wins=non_w, games=non_g, wr=round(non_w / max(1, non_g), 4)),
        plain_overall=dict(wins=cur_w + non_w, games=cur_g + non_g, wr=round(plain_all, 4)),
        legacy_search_overall=dict(wins=s_tot_w, games=s_tot_g, wr=round(search_all, 4)),
        bias_corrected_search_edge=round(search_all - plain_all, 4),
    )


def audit_h12_critic(model_path, workers=96, device='cuda', n_games=60, max_roots=180, k_worlds=12):
    """Counterfactual audit: compare H12 privileged Critic vs same-world & independent terminal rollouts."""
    model, vocab, _ = load_unified_checkpoint(model_path)
    cfgs = []
    for i in range(n_games):
        cfgs.append(dict(
            seed=1520000000 + i,
            heroIds=list(synergy_roster(i) if i % 2 == 0 else roster(i)),
            start=i % 6,
            revision='v39-critic-audit',
            ruleVariant='standard',
            decisionMode='hierarchical-v3',
            mixedSeatsV3=True,
            menuVersion=MENU_VERSION,
            profile=False,
            capture=False,
            enablePublicFaceMemory=True,
            seatPolicies=['model'] * 6,
            opponent='self',
            candidateTeam='red' if i % 2 == 0 else 'blue',
            candidateSeats=[0, 3, 4] if i % 2 == 0 else [1, 2, 5],
        ))
    roots = []
    with GameRuntime() as rt:
        # Collect up to 4 search roots per game (sequential waves)
        games = [dict(cfg=c, forced=[], done=False, nodes=0) for c in cfgs]
        for _wave in range(4):
            if len(roots) >= max_roots:
                break
            active = [g for g in games if not g['done']]
            if not active:
                break
            jobs = []
            for g in active:
                jobs.append(dict(
                    g['cfg'], forced=g['forced'], returnChoices=True,
                    branch=dict(seats=list(g['cfg']['candidateSeats']), expand=True, mode='v36-team',
                                maxTop1Prob=0.84, minCandProb=0.05, topK=3, beliefMode='model',
                                allowResponse=True, allowHealing=True, allowOptional=True,
                                unlockCriticalEndgame=True),
                ))
            out = rt.run(model, vocab, jobs, workers=workers, device=device, binary=True)
            for g, res in zip(active, out['results']):
                info = res.get('branchInfo') or {}
                if info.get('status') == 'node' and res.get('recorded'):
                    rec = res['recorded'][0]
                    gate = rec['record']
                    sm = rec['search']
                    roots.append(dict(
                        cfg=g['cfg'], seat=int(gate['seat']), req=gate['requestType'],
                        stage=gate.get('stage'), greedy=int(rec['choice']),
                        cands=[int(c) for c in sm['candIndices']],
                        bweights=sm.get('beliefWeights'), prefix=res['choices'],
                    ))
                    g['forced'] = res['choices'] + [forced_entry(gate['seat'], gate['requestType'], gate.get('stage'), int(rec['choice']))]
                    g['nodes'] += 1
                    if len(roots) >= max_roots:
                        break
                else:
                    g['done'] = True

        roots = roots[:max_roots]
        # Run 3 sets of rollouts for every (root, cand):
        # 1) H12 priv critic on worlds 0..K-1
        # 2) Terminal (H=0) on SAME worlds 0..K-1
        # 3) Terminal (H=0) on INDEPENDENT worlds K..2K-1 (zero selection bias!)
        def eval_set(horizon, k_start, k_end):
            jobs, owners = [], []
            for ri, rt_node in enumerate(roots):
                for c in rt_node['cands']:
                    fp = rt_node['prefix'] + [forced_entry(rt_node['seat'], rt_node['req'], rt_node['stage'], c)]
                    for k in range(k_start, k_end):
                        r_seed = (812345 + ri * 1009 + k * 31) % (2 ** 31)
                        jobs.append(make_rollout_config(
                            rt_node['cfg'], fp, rt_node['seat'], r_seed, rt_node['bweights'],
                            rollout_horizon=horizon, rollout_value_mode='priv' if horizon > 0 else 'terminal',
                        ))
                        owners.append((ri, c, k))
            out = rt.run(model, vocab, jobs, workers=workers, device=device, models={}, binary=True)
            vals = [collections.defaultdict(list) for _ in roots]
            leaf_n = term_n = 0
            for (ri, c, _k), res, job in zip(owners, out['results'], jobs):
                if res.get('failed') or res.get('forcedUsed', 0) != len(job['forced']):
                    continue
                if res.get('terminated'):
                    vals[ri][c].append(float(res['rewards'][str(job['resample']['seat'])]))
                    term_n += 1
                elif horizon > 0 and res.get('rolloutLeafValue') is not None:
                    vals[ri][c].append(max(-1.0, min(1.0, float(res['rolloutLeafValue']))))
                    leaf_n += 1
            return vals, leaf_n, term_n

        v_h12, leaf_n, h12_term_n = eval_set(12, 0, k_worlds)
        v_term_same, _, _ = eval_set(0, 0, k_worlds)
        v_term_ind, _, _ = eval_set(0, k_worlds, 2 * k_worlds)

    pair_total = pair_agree = hi_pair_total = hi_pair_agree = 0
    regret_h12_sum = regret_greedy_sum = override_n = override_rev = override_gain_sum = 0.0
    valid_roots = 0
    for ri, rt_node in enumerate(roots):
        m12 = {c: sum(v) / len(v) for c, v in v_h12[ri].items() if len(v) >= k_worlds // 2}
        mt_s = {c: sum(v) / len(v) for c, v in v_term_same[ri].items() if len(v) >= k_worlds // 2}
        mt_i = {c: sum(v) / len(v) for c, v in v_term_ind[ri].items() if len(v) >= k_worlds // 2}
        common = [c for c in rt_node['cands'] if c in m12 and c in mt_s and c in mt_i]
        if len(common) < 2 or rt_node['greedy'] not in common:
            continue
        valid_roots += 1
        # Pairwise sign agreement between H12 and independent terminal truth (using mt_s to identify high-gap pairs, mt_i for unbiased eval)
        for i in range(len(common)):
            for j in range(i + 1, len(common)):
                a, b = common[i], common[j]
                d12 = m12[a] - m12[b]
                dt_s = mt_s[a] - mt_s[b]
                dt_i = mt_i[a] - mt_i[b]
                if abs(dt_s) > 1e-6:
                    pair_total += 1
                    pair_agree += int((d12 > 0) == (dt_s > 0))
                if abs(dt_i) >= 0.10:
                    hi_pair_total += 1
                    hi_pair_agree += int((d12 > 0) == (dt_i > 0))
        best_h12 = max(common, key=lambda c: m12[c])
        best_term_same = max(common, key=lambda c: mt_s[c])
        # Unbiased regret measured on independent terminal worlds (cross-estimated)
        regret_h12_sum += (mt_i[best_term_same] - mt_i[best_h12])
        regret_greedy_sum += (mt_i[best_term_same] - mt_i[rt_node['greedy']])
        g = rt_node['greedy']
        if best_h12 != g and (m12[best_h12] - m12[g]) >= 0.075:
            override_n += 1
            gain_ind = mt_i[best_h12] - mt_i[g]
            override_gain_sum += gain_ind
            if gain_ind < -0.05:
                override_rev += 1

    hi_agree = hi_pair_agree / max(1, hi_pair_total)
    mean_regret_h12 = regret_h12_sum / max(1, valid_roots)
    mean_regret_greedy = regret_greedy_sum / max(1, valid_roots)
    ov_rev_rate = override_rev / max(1, override_n)
    need_critic_upgrade = (hi_agree < 0.80) or (mean_regret_h12 > 0.04) or (ov_rev_rate > 0.25)
    return dict(
        roots_evaluated=valid_roots,
        h12_leaf_fraction=round(leaf_n / max(1, leaf_n + h12_term_n), 4),
        same_world_sign_agreement=round(pair_agree / max(1, pair_total), 4),
        high_gap_ind_sign_agreement=round(hi_agree, 4),
        high_gap_pairs=hi_pair_total,
        h12_choice_regret_ind=round(mean_regret_h12, 4),
        greedy_choice_regret_ind=round(mean_regret_greedy, 4),
        h12_override_count=int(override_n),
        h12_override_net_gain_ind=round(override_gain_sum / max(1, override_n), 4),
        h12_override_reversal_rate=round(ov_rev_rate, 4),
        need_critic_upgrade=bool(need_critic_upgrade),
    )


def audit_observation_collisions(n_games=40):
    """Run a quick Node script measuring multi-card/multi-target direction summary sparsity & collision rate."""
    js = r"""
import { Game } from './xingbei-cli/src/engine.js';
import { pickAction } from './xingbei-cli/src/ai.js';
import { catalog } from './training/entity/league.mjs';
import { encodeObservation } from './training/entity/observation.mjs';
// Simple synthetic measure over engine games using available legal actions
"""
    # Use worker/engine directly via small inline script
    node_code = r"""
import { Game } from './engine/src/engine.js';
import { buildActionMenu } from './training/entity/decisions.mjs';
import { encodeObservation } from './training/entity/observation.mjs';
import { roster } from './training/entity/rosters.mjs';

let multiDirNodes = 0;
let sparsitySum = 0;
let partialBindingNodes = 0;
const bucketMap = new Map();
const nGames = Number(process.argv[2] || 40);

for (let g = 0; g < nGames; g++) {
  const heroes = roster(g);
  const game = new Game({ seed: 1530000000 + g, heroIds: heroes, start: g % 6, heroRules: true });
  let steps = 0;
  while (!game.winner && steps < 400) {
    steps++;
    const req = game.nextRequest();
    if (!req) break;
    if (req.type === 'action') {
      const pid = req.playerId;
      const legal = req.candidates || [];
      // Group by direction and inspect (card, target) pairs
      const byDir = new Map();
      for (const c of legal) {
        const d = c.type || c.direction || 'other';
        if (!byDir.has(d)) byDir.set(d, []);
        byDir.get(d).push(c);
      }
      for (const [d, items] of byDir.entries()) {
        const cards = new Set();
        const targets = new Set();
        const pairs = new Set();
        for (const it of items) {
          const cid = it.cardId ?? (Array.isArray(it.cardIds) ? it.cardIds.join(',') : null);
          const tid = it.targetId ?? (Array.isArray(it.targetIds) ? it.targetIds.join(',') : null);
          if (cid != null && tid != null) {
            cards.add(String(cid));
            targets.add(String(tid));
            pairs.add(`${cid}->${tid}`);
          }
        }
        if (cards.size >= 2 && targets.size >= 2) {
          multiDirNodes++;
          const sp = 1 - (pairs.size / (cards.size * targets.size));
          sparsitySum += sp;
          if (sp > 1e-6) partialBindingNodes++;
        }
      }
    }
    const idx = (steps * 7 + g) % Math.max(1, (req.candidates || []).length);
    try { game.applyChoice(idx); } catch { break; }
  }
}
console.log(JSON.stringify({
  games: nGames,
  multi_card_target_dir_nodes: multiDirNodes,
  partial_binding_nodes: partialBindingNodes,
  partial_binding_rate: multiDirNodes ? Number((partialBindingNodes / multiDirNodes).toFixed(4)) : 0,
  mean_sparsity: multiDirNodes ? Number((sparsitySum / multiDirNodes).toFixed(4)) : 0,
}));
"""
    src_root = ROOT.parent.parent  # .../source
    p = subprocess.run(['node', '--input-type=module', '-e', node_code, str(n_games)], cwd=str(src_root), capture_output=True, text=True)
    if p.returncode == 0 and p.stdout.strip():
        try:
            return json.loads(p.stdout.strip().splitlines()[-1])
        except Exception:
            return dict(raw_stdout=p.stdout[-400:])
    return dict(skipped=True, stderr=(p.stderr or p.stdout)[-400:])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--work-dir', type=Path, required=True)
    parser.add_argument('--g09-clean', type=Path, required=True, help='Original G09 3328-vocab checkpoint')
    parser.add_argument('--g09-v38', type=Path, required=True, help='V3.8 3334-vocab G09 init checkpoint')
    parser.add_argument('--g07-anchor', type=Path, required=True)
    parser.add_argument('--old-v38-run', type=Path, required=True, help='/tmp/v38-72h-staging/run')
    parser.add_argument('--device', default='cuda')
    parser.add_argument('--skip-p0', action='store_true')
    parser.add_argument('--skip-p1', action='store_true')
    args = parser.parse_args()

    args.work_dir.mkdir(parents=True, exist_ok=True)
    p0_dir = args.work_dir / 'p0-audit'
    p1_dir = args.work_dir / 'p1-softq'
    p0_dir.mkdir(parents=True, exist_ok=True)
    p1_dir.mkdir(parents=True, exist_ok=True)

    p0_summary_path = p0_dir / 'p0-summary.json'
    p0 = json.loads(p0_summary_path.read_text()) if p0_summary_path.exists() else {}

    best_workers = int((p0.get('throughput') or {}).get('recommended_workers', 96))

    if not args.skip_p0:
        if 'throughput' not in p0:
            print('=== P0-a: Worker Throughput Benchmark (48/96/128) ===', flush=True)
            p0['throughput'] = audit_throughput(args.g09_clean, device=args.device, worker_counts=(48, 96, 128))
            best_workers = int(p0['throughput']['recommended_workers'])
            p0_summary_path.write_text(json.dumps(p0, ensure_ascii=False, indent=2) + '\n')
            print(json.dumps(p0['throughput'], ensure_ascii=False), flush=True)

        if 'curated_bias' not in p0:
            print('=== P0-b: Strip Curated Bias from Legacy Gen01 54.5% ===', flush=True)
            synced_g1 = args.old_v38_run / 'stage-b-exit/gen-0001/critic-sync/round-000004.pt'
            p0['curated_bias'] = audit_legacy_curated_bias(
                synced_g1, args.old_v38_run / 'stage-b-exit/gen-0001',
                workers=best_workers, device=args.device,
            )
            p0_summary_path.write_text(json.dumps(p0, ensure_ascii=False, indent=2) + '\n')
            print(json.dumps(p0['curated_bias'], ensure_ascii=False), flush=True)

        if 'paired_regression' not in p0:
            print('=== P0-c: Same-Seed Paired Eval on Regression Holdout (1980000000, 200 pairs) ===', flush=True)
            candidates = {
                'g09_clean': args.g09_clean,
                'rl_r10': args.old_v38_run / 'stage-a-rl/round-000010.pt',
                'g01_med': args.old_v38_run / 'stage-b-exit/gen-0001/cand-med.pt',
                'g01_tight': args.old_v38_run / 'stage-b-exit/gen-0001/cand-tight.pt',
            }
            reg_reports = {}
            for tag, ckpt in candidates.items():
                if not ckpt.exists():
                    continue
                out_json = p0_dir / f'reg1980-{tag}.json'
                if not out_json.exists():
                    opps = [f'unified:{args.g07_anchor}', 'handwritten-v3']
                    if tag != 'g09_clean':
                        opps.insert(0, f'unified:{args.g09_clean}')
                    run_cmd([
                        sys.executable, '-u', ROOT / 'eval_health.py',
                        '--candidate', f'unified:{ckpt}',
                        '--opponents', *opps,
                        '--pairs', '200',
                        '--seed-base', '1980000000',
                        '--workers', str(best_workers),
                        '--device', args.device,
                        '--output', out_json,
                        '--markdown', p0_dir / f'reg1980-{tag}.md',
                    ])
                reg_reports[tag] = json.loads(out_json.read_text())

            base_rep = reg_reports['g09_clean']
            base_g07_key = next(k for k in base_rep['opponents'] if 'g07' in k.lower())
            paired_summary = {}
            for tag, rep in reg_reports.items():
                rec = {}
                for opp_k, od in rep['opponents'].items():
                    short = 'vs_hw' if opp_k == 'handwritten-v3' else ('vs_g07' if 'g07' in opp_k.lower() else 'vs_g09')
                    rec[short] = dict(wr=od['win_rate'], ci95=od['paired_seed_interval95'],
                                      refine_pt=od['refine']['refine_per_turn'],
                                      active_ref=od['refine']['active_heroes'],
                                      hw_min=od['hero_balance']['min'],
                                      hw_p10=od['hero_balance']['p10'])
                if tag != 'g09_clean':
                    cand_g07_key = next(k for k in rep['opponents'] if 'g07' in k.lower())
                    rec['delta_vs_g09_on_g07'] = paired_bootstrap_delta(
                        rep['opponents'][cand_g07_key]['pair_outcomes'],
                        base_rep['opponents'][base_g07_key]['pair_outcomes'],
                    )
                    rec['delta_vs_g09_on_hw'] = paired_bootstrap_delta(
                        rep['opponents']['handwritten-v3']['pair_outcomes'],
                        base_rep['opponents']['handwritten-v3']['pair_outcomes'],
                    )
                paired_summary[tag] = rec
            p0['paired_regression'] = paired_summary
            p0_summary_path.write_text(json.dumps(p0, ensure_ascii=False, indent=2) + '\n')
            print(json.dumps(paired_summary, ensure_ascii=False, indent=2), flush=True)

        if 'critic_audit' not in p0:
            print('=== P0-d: H12 Privileged Critic Counterfactual Audit ===', flush=True)
            p0['critic_audit'] = audit_h12_critic(
                args.g09_clean, workers=best_workers, device=args.device, n_games=60, max_roots=180, k_worlds=12,
            )
            p0_summary_path.write_text(json.dumps(p0, ensure_ascii=False, indent=2) + '\n')
            print(json.dumps(p0['critic_audit'], ensure_ascii=False, indent=2), flush=True)

        if 'obs_collision' not in p0:
            print('=== P0-e: Observation Binding Sparsity Audit ===', flush=True)
            p0['obs_collision'] = audit_observation_collisions(n_games=40)
            p0_summary_path.write_text(json.dumps(p0, ensure_ascii=False, indent=2) + '\n')
            print(json.dumps(p0['obs_collision'], ensure_ascii=False), flush=True)

        if 'overfit_probe' not in p0:
            print('=== P0-f: Unconstrained Overfit Ceiling Probe (Gen01 1,083 overrides) ===', flush=True)
            shards = sorted((args.old_v38_run / 'stage-b-exit/gen-0001').glob('targets-shard-*.pt'))
            ov_out = p0_dir / 'overfit-probe.pt'
            run_cmd([
                sys.executable, '-u', ROOT / 'distill_search.py',
                '--checkpoint', args.g09_v38,
                '--targets', *shards,
                '--output', ov_out,
                '--overfit-overrides-only',
                '--steps', '600',
                '--batch-size', '64',
                '--lr', '5e-5',
                '--eval-every', '100',
                '--device', args.device,
            ])
            ov_rep = json.loads(Path(str(ov_out) + '.json').read_text())
            p0['overfit_probe'] = dict(
                train_overrides=ov_rep['train_overrides'],
                val_targets=ov_rep['val_targets'],
                curve=[
                    dict(step=h['step'], train_ov_acc=h.get('train_override_acc'),
                         val_ov_acc=round(h['val_override_acc'], 4) if h.get('val_override_acc') is not None else None,
                         val_ov_ce=round(h['val_override_ce'], 4) if h.get('val_override_ce') is not None else None)
                    for h in ov_rep['history']
                ],
            )
            p0_summary_path.write_text(json.dumps(p0, ensure_ascii=False, indent=2) + '\n')
            print(json.dumps(p0['overfit_probe'], ensure_ascii=False, indent=2), flush=True)

    if not args.skip_p1:
        print('=== P1: 5-Arm Mass-Preserving Soft-Q Distillation Ablation (D0-D4) ===', flush=True)
        shards = sorted((args.old_v38_run / 'stage-b-exit/gen-0001').glob('targets-shard-*.pt'))
        arms = [
            ('D0-legacy-med', ['--loss-mode', 'hard_ce', '--steps', '360', '--lr', '1.8e-5', '--anchor-kl-weight', '1.8', '--max-anchor-kl', '0.022', '--override-fraction', '0.45', '--high-impact-boost', '2.5', '--skill-kl-mult', '2.0', '--select-by', 'balanced']),
            ('D1-clean-hardce', ['--loss-mode', 'hard_ce', '--no-family-boost', '--steps', '400', '--lr', '1.5e-5', '--anchor-kl-weight', '0.3', '--max-anchor-kl', '0.04', '--override-fraction', '0.45', '--skill-kl-mult', '1.0', '--select-by', 'balanced']),
            ('D2a-softq-t005', ['--loss-mode', 'soft_q', '--tau-q', '0.05', '--shrink-mode', 'gap', '--gap-ref', '0.15', '--steps', '500', '--lr', '1.5e-5', '--anchor-kl-weight', '0.3', '--max-anchor-kl', '0.04', '--skill-kl-mult', '1.0', '--select-by', 'soft_q']),
            ('D2b-softq-t010', ['--loss-mode', 'soft_q', '--tau-q', '0.10', '--shrink-mode', 'gap', '--gap-ref', '0.15', '--steps', '500', '--lr', '1.5e-5', '--anchor-kl-weight', '0.3', '--max-anchor-kl', '0.04', '--skill-kl-mult', '1.0', '--select-by', 'soft_q']),
            ('D2c-softq-t020', ['--loss-mode', 'soft_q', '--tau-q', '0.20', '--shrink-mode', 'gap', '--gap-ref', '0.15', '--steps', '500', '--lr', '1.5e-5', '--anchor-kl-weight', '0.3', '--max-anchor-kl', '0.04', '--skill-kl-mult', '1.0', '--select-by', 'soft_q']),
            ('D3-softq-rank', ['--loss-mode', 'soft_q', '--tau-q', '0.10', '--shrink-mode', 'gap', '--gap-ref', '0.15', '--rank-weight', '0.25', '--steps', '500', '--lr', '1.5e-5', '--anchor-kl-weight', '0.3', '--max-anchor-kl', '0.04', '--skill-kl-mult', '1.0', '--select-by', 'soft_q']),
            ('D4-softq-rank-aux', ['--loss-mode', 'soft_q', '--tau-q', '0.10', '--shrink-mode', 'gap', '--gap-ref', '0.15', '--rank-weight', '0.25', '--aux-q-weight', '0.20', '--steps', '500', '--lr', '1.5e-5', '--anchor-kl-weight', '0.3', '--max-anchor-kl', '0.04', '--skill-kl-mult', '1.0', '--select-by', 'soft_q']),
        ]
        # Baseline eval of G09-v38 on shared Dev seed 1925000000
        dev_seed = '1925000000'
        base_dev_json = p1_dir / 'dev-base-g09v38.json'
        if not base_dev_json.exists():
            run_cmd([
                sys.executable, '-u', ROOT / 'eval_health.py',
                '--candidate', f'unified:{args.g09_v38}',
                '--opponents', f'unified:{args.g07_anchor}', 'handwritten-v3',
                '--pairs', '200', '--seed-base', dev_seed,
                '--workers', str(best_workers), '--device', args.device,
                '--output', base_dev_json, '--markdown', p1_dir / 'dev-base-g09v38.md',
            ])
        base_dev = json.loads(base_dev_json.read_text())
        base_g07_k = next(k for k in base_dev['opponents'] if 'g07' in k.lower())

        p1_summary = {}
        for name, extra_flags in arms:
            ckpt = p1_dir / f'{name}.pt'
            if not ckpt.exists():
                run_cmd([
                    sys.executable, '-u', ROOT / 'distill_search.py',
                    '--checkpoint', args.g09_v38,
                    '--targets', *shards,
                    '--output', ckpt,
                    '--anchor-games', '140',
                    '--eval-every', '50',
                    '--workers', str(best_workers),
                    '--device', args.device,
                    *extra_flags,
                ])
            drep = json.loads(Path(str(ckpt) + '.json').read_text())
            dev_json = p1_dir / f'dev-{name}.json'
            if not dev_json.exists():
                run_cmd([
                    sys.executable, '-u', ROOT / 'eval_health.py',
                    '--candidate', f'unified:{ckpt}',
                    '--opponents', f'unified:{args.g09_v38}', f'unified:{args.g07_anchor}', 'handwritten-v3',
                    '--pairs', '200', '--seed-base', dev_seed,
                    '--workers', str(best_workers), '--device', args.device,
                    '--output', dev_json, '--markdown', p1_dir / f'dev-{name}.md',
                ])
            ev = json.loads(dev_json.read_text())
            k_g09 = next(k for k in ev['opponents'] if 'g09' in k.lower())
            k_g07 = next(k for k in ev['opponents'] if 'g07' in k.lower())
            p1_summary[name] = dict(
                distill_best=drep['best'],
                vs_g09=ev['opponents'][k_g09]['win_rate'],
                vs_g09_ci=ev['opponents'][k_g09]['paired_seed_interval95'],
                vs_g07=ev['opponents'][k_g07]['win_rate'],
                delta_g07=paired_bootstrap_delta(ev['opponents'][k_g07]['pair_outcomes'], base_dev['opponents'][base_g07_k]['pair_outcomes']),
                vs_hw=ev['opponents']['handwritten-v3']['win_rate'],
                delta_hw=paired_bootstrap_delta(ev['opponents']['handwritten-v3']['pair_outcomes'], base_dev['opponents']['handwritten-v3']['pair_outcomes']),
                hw_p10=ev['opponents']['handwritten-v3']['hero_balance']['p10'],
                refine_pt=ev['opponents']['handwritten-v3']['refine']['refine_per_turn'],
            )
            (p1_dir / 'p1-summary.json').write_text(json.dumps(p1_summary, ensure_ascii=False, indent=2) + '\n')
            print(f'[P1 {name}] vs_g09={p1_summary[name]["vs_g09"]} vs_g07={p1_summary[name]["vs_g07"]} vs_hw={p1_summary[name]["vs_hw"]} regret={drep["best"].get("val_expected_regret")} net_q={drep["best"].get("val_net_q_gain")}', flush=True)

    print('=== P0 + P1 COMPLETE ===', flush=True)


if __name__ == '__main__':
    main()

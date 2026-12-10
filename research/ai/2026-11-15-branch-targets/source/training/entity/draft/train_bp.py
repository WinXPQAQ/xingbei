"""AlphaZero-style parallel self-play training for BPPolicyValueNet (jointly mastering CM02 + SimpleBP)
plus mirrored vs-Greedy/vs-Random benchmarks.

Runs MCTS self-play in parallel across CPU workers (`torch.set_num_threads(1)`) while training the
shared BPPolicyValueNet on GPU (or CPU), enabling 10,000+ MCTS BP drafts in ~10 minutes.
"""
import argparse
import collections
import concurrent.futures
import json
import multiprocessing as mp
from pathlib import Path
import random
import sys
import time

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

HERE = Path(__file__).resolve().parent
ENTITY_DIR = HERE.parent
if str(ENTITY_DIR) not in sys.path:
    sys.path.insert(0, str(ENTITY_DIR))

from draft.bp_env import new_cm02_bp, new_simple_bp
from draft.bp_policy import BPPolicyValueNet, collate_bp_states, encode_bp_state
from draft.bp_search import (
    BPMCTS,
    DraftEvaluator,
    choose_bp_action,
    choose_greedy_baseline,
    choose_random_baseline,
)
from draft.vdraft_model import DraftValueNet


def run_self_play_draft(mode, evaluator, *, simulations=96, rng=None):
    """Play one complete BP self-play game using PUCT-MCTS with Dirichlet exploration."""
    r = rng if rng is not None else random.Random()
    if mode == 'cm02':
        s0 = new_cm02_bp(rng=r)
        p0 = r.randrange(3)
        s1 = s0.step_action(p0)
        p1 = r.choice(s1.legal_actions())
        state = s1.step_action(p1)
    else:
        pool_size = r.choice((14, 16, 18, 18, 20, 24))
        include_special = r.random() < 0.50
        state = new_simple_bp(pool_size=pool_size, include_special=include_special, rng=r)

    mcts = BPMCTS(evaluator, c_puct=1.4, dirichlet_alpha=0.35, dirichlet_eps=0.25)
    samples = []
    step_num = 0
    while not state.is_terminal:
        temp = 0.85 if step_num < 3 else 0.25
        res = mcts.search(state, simulations=simulations, temperature=temp, rng=r)
        enc = encode_bp_state(state)
        target_p = np.zeros(len(enc['actions']), dtype=np.float32)
        for idx, act in enumerate(enc['actions']):
            target_p[idx] = float(res['policy'].get(act, 0.0))
        s = target_p.sum()
        if s > 1e-8:
            target_p /= s
        samples.append((enc, target_p))
        state = state.step_action(res['action'])
        step_num += 1

    z_red = evaluator.evaluate_terminal(state)
    return [(enc, tp, float(z_red)) for (enc, tp) in samples], float(z_red), state


_WORKER_STATE = {}


def _init_sp_worker(vdraft_path, bp_ckpt_dict):
    torch.set_num_threads(1)
    vd_ckpt = torch.load(vdraft_path, map_location='cpu', weights_only=False)
    vdraft = DraftValueNet.from_checkpoint(vd_ckpt, device='cpu')
    bp_model = BPPolicyValueNet.from_checkpoint(bp_ckpt_dict, device='cpu') if bp_ckpt_dict is not None else None
    _WORKER_STATE['eval'] = DraftEvaluator(vdraft, bp_model=bp_model, device='cpu')


def _sp_chunk_task(args):
    modes, sims, seed = args
    rng = random.Random(seed)
    np.random.seed(seed % (2 ** 31))
    ev = _WORKER_STATE['eval']
    out = []
    for m in modes:
        samps, _, _ = run_self_play_draft(m, ev, simulations=sims, rng=rng)
        out.extend(samps)
    return out


def _eval_chunk_task(args):
    mode, pool_seeds, sims = args
    ev = _WORKER_STATE['eval']
    vs_rand = []
    vs_greedy = []
    ib_used = 0
    ib_total = 0
    for idx, ps in enumerate(pool_seeds):
        rng = random.Random(ps)
        if mode == 'cm02':
            s0 = new_cm02_bp(rng=rng)
            p0 = rng.randrange(3)
            s1 = s0.step_action(p0)
            p1 = rng.choice(s1.legal_actions())
            base_state = s1.step_action(p1)
        else:
            base_state = new_simple_bp(pool_size=18, include_special=(idx % 2 == 1), rng=rng)

        for opp_name, opp_fn, bucket in (
            ('random', lambda st: choose_random_baseline(st, rng), vs_rand),
            ('greedy', lambda st: choose_greedy_baseline(st, ev), vs_greedy),
        ):
            for ai_team in ('red', 'blue'):
                st = base_state
                while not st.is_terminal:
                    if st.current_team == ai_team:
                        act = choose_bp_action(st, ev, simulations=sims, temperature=0.0, rng=rng)['action']
                    else:
                        act = opp_fn(st)
                    st = st.step_action(act)
                v_red = ev.evaluate_terminal(st)
                bucket.append(v_red if ai_team == 'red' else (1.0 - v_red))
                if mode == 'cm02' and opp_name == 'greedy':
                    ib_total += 1
                    if (ai_team == 'red' and st.red_insert_ban_left == 0) or (ai_team == 'blue' and st.blue_insert_ban_left == 0):
                        ib_used += 1
    return vs_rand, vs_greedy, ib_used, ib_total


def collect_self_play_parallel(vdraft_path, bp_ckpt_dict, *, total_drafts, sims, workers, seed):
    modes = ['cm02' if (i % 2 == 0) else 'simple_bp' for i in range(total_drafts)]
    if workers <= 1:
        _init_sp_worker(vdraft_path, bp_ckpt_dict)
        return _sp_chunk_task((modes, sims, seed))
    n_w = min(workers, total_drafts)
    chunks = [modes[i::n_w] for i in range(n_w)]
    tasks = [(ch, sims, seed + i * 9973) for i, ch in enumerate(chunks) if ch]
    ctx = mp.get_context('spawn')
    samples = []
    with concurrent.futures.ProcessPoolExecutor(
        max_workers=len(tasks), mp_context=ctx, initializer=_init_sp_worker, initargs=(vdraft_path, bp_ckpt_dict),
    ) as ex:
        for res in ex.map(_sp_chunk_task, tasks):
            samples.extend(res)
    return samples


def evaluate_bp_parallel(vdraft_path, bp_ckpt_dict, *, mode, pools, sims, workers, seed):
    pool_seeds = [seed + i * 313 for i in range(pools)]
    if workers <= 1:
        _init_sp_worker(vdraft_path, bp_ckpt_dict)
        vr, vg, ibu, ibt = _eval_chunk_task((mode, pool_seeds, sims))
    else:
        n_w = min(workers, pools)
        chunks = [pool_seeds[i::n_w] for i in range(n_w)]
        tasks = [(mode, ch, sims) for ch in chunks if ch]
        ctx = mp.get_context('spawn')
        vr, vg, ibu, ibt = [], [], 0, 0
        with concurrent.futures.ProcessPoolExecutor(
            max_workers=len(tasks), mp_context=ctx, initializer=_init_sp_worker, initargs=(vdraft_path, bp_ckpt_dict),
        ) as ex:
            for r1, r2, u, t in ex.map(_eval_chunk_task, tasks):
                vr.extend(r1)
                vg.extend(r2)
                ibu += u
                ibt += t
    return {
        'mode': mode,
        'pools': pools,
        'vsRandomExpectedWR': round(float(np.mean(vr)), 4),
        'vsGreedyExpectedWR': round(float(np.mean(vg)), 4),
        'insertBanUsageRate': round(ibu / max(ibt, 1), 3) if mode == 'cm02' else None,
    }


def train_bp_epoch(model, optimizer, replay_buffer, *, batch_size=256, steps=300, device='cuda'):
    model.train()
    n = len(replay_buffer)
    if n < batch_size:
        return {'policyLoss': 0.0, 'valueLoss': 0.0}
    p_loss_sum = 0.0
    v_loss_sum = 0.0
    for _ in range(steps):
        idxs = np.random.randint(0, n, size=batch_size)
        enc_list = []
        target_p_list = []
        target_v_list = []
        for idx in idxs:
            enc, tp, zv = replay_buffer[idx]
            enc_list.append(enc)
            target_p_list.append(tp)
            target_v_list.append(zv)
        batch = collate_bp_states(enc_list, device=device)
        max_n = batch['max_n']
        B = len(enc_list)
        tp_t = torch.zeros((B, max_n + 1), dtype=torch.float32, device=device)
        for i, tp in enumerate(target_p_list):
            ln = len(tp) - 1
            tp_t[i, :ln] = torch.from_numpy(tp[:ln]).to(device)
            tp_t[i, max_n] = float(tp[ln])
        tv_t = torch.tensor(target_v_list, dtype=torch.float32, device=device)

        logits, _, val_logit = model(batch)
        log_probs = F.log_softmax(logits, dim=-1)
        policy_loss = -(tp_t * log_probs.clamp(min=-30.0)).sum(dim=-1).mean()
        value_loss = F.binary_cross_entropy_with_logits(val_logit, tv_t)
        loss = policy_loss + 1.5 * value_loss

        optimizer.zero_grad(set_to_none=True)
        loss.backward()
        nn.utils.clip_grad_norm_(model.parameters(), 1.0)
        optimizer.step()

        p_loss_sum += float(policy_loss.item())
        v_loss_sum += float(value_loss.item())

    return {
        'policyLoss': round(p_loss_sum / steps, 4),
        'valueLoss': round(v_loss_sum / steps, 4),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--vdraft', required=True)
    ap.add_argument('--out-dir', required=True)
    ap.add_argument('--init-bp', default=None)
    ap.add_argument('--iterations', type=int, default=10)
    ap.add_argument('--drafts-per-iter', type=int, default=800)
    ap.add_argument('--sims', type=int, default=80)
    ap.add_argument('--eval-sims', type=int, default=120)
    ap.add_argument('--eval-pools', type=int, default=64)
    ap.add_argument('--sp-workers', type=int, default=32)
    ap.add_argument('--train-steps', type=int, default=350)
    ap.add_argument('--batch-size', type=int, default=256)
    ap.add_argument('--buffer-cap', type=int, default=120000)
    ap.add_argument('--lr', type=float, default=1e-3)
    ap.add_argument('--device', default='cuda' if torch.cuda.is_available() else 'cpu')
    ap.add_argument('--seed', type=int, default=20261208)
    args = ap.parse_args()

    random.seed(args.seed)
    np.random.seed(args.seed)
    torch.manual_seed(args.seed)

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    vd_ckpt = torch.load(args.vdraft, map_location='cpu', weights_only=False)
    vdraft_cpu = DraftValueNet.from_checkpoint(vd_ckpt, device='cpu')

    if args.init_bp:
        bp_ckpt = torch.load(args.init_bp, map_location='cpu', weights_only=False)
        bp_model = BPPolicyValueNet.from_checkpoint(bp_ckpt, device=args.device)
    else:
        bp_model = BPPolicyValueNet(d_model=128, n_heads=4, n_layers=4, ffn_dim=256, dropout=0.05).to(args.device)
        bp_model.init_hero_embeddings_from_vdraft(vdraft_cpu)

    n_params = sum(p.numel() for p in bp_model.parameters())
    print(
        f'[train_bp] params={n_params:,} device={args.device} sp_workers={args.sp_workers} '
        f'iters={args.iterations} drafts/iter={args.drafts_per_iter} sims={args.sims}',
        flush=True,
    )

    opt = torch.optim.AdamW(bp_model.parameters(), lr=args.lr, weight_decay=1e-2)
    replay = collections.deque(maxlen=args.buffer_cap)

    t_c = time.perf_counter()
    cold_cm02 = evaluate_bp_parallel(
        args.vdraft, None, mode='cm02', pools=args.eval_pools, sims=args.eval_sims, workers=args.sp_workers, seed=101,
    )
    cold_simple = evaluate_bp_parallel(
        args.vdraft, None, mode='simple_bp', pools=args.eval_pools, sims=args.eval_sims, workers=args.sp_workers, seed=202,
    )
    print(f'[iter 00 cold-MCTS ({time.perf_counter()-t_c:.1f}s)] cm02={cold_cm02} simple={cold_simple}', flush=True)

    best_score = -1.0
    history = [{'iter': 0, 'cm02': cold_cm02, 'simple_bp': cold_simple}]

    for it in range(1, args.iterations + 1):
        t0 = time.perf_counter()
        bp_model.eval()
        sp_ckpt = None if (it == 1 and not args.init_bp) else bp_model.export_checkpoint()
        samps = collect_self_play_parallel(
            args.vdraft, sp_ckpt,
            total_drafts=args.drafts_per_iter, sims=args.sims, workers=args.sp_workers,
            seed=args.seed + it * 100000,
        )
        replay.extend(samps)
        sp_sec = time.perf_counter() - t0

        t1 = time.perf_counter()
        tr_stats = train_bp_epoch(
            bp_model, opt, replay, batch_size=args.batch_size, steps=args.train_steps, device=args.device,
        )
        tr_sec = time.perf_counter() - t1

        t2 = time.perf_counter()
        bp_model.eval()
        eval_ckpt = bp_model.export_checkpoint()
        ev_cm02 = evaluate_bp_parallel(
            args.vdraft, eval_ckpt, mode='cm02', pools=args.eval_pools, sims=args.eval_sims, workers=args.sp_workers, seed=101,
        )
        ev_simple = evaluate_bp_parallel(
            args.vdraft, eval_ckpt, mode='simple_bp', pools=args.eval_pools, sims=args.eval_sims, workers=args.sp_workers, seed=202,
        )
        ev_sec = time.perf_counter() - t2
        score = 0.5 * (ev_cm02['vsGreedyExpectedWR'] + ev_simple['vsGreedyExpectedWR'])
        rec = {
            'iter': it,
            'addedSamples': len(samps),
            'bufferSize': len(replay),
            'selfPlaySec': round(sp_sec, 1),
            'trainSec': round(tr_sec, 1),
            'evalSec': round(ev_sec, 1),
            'train': tr_stats,
            'cm02': ev_cm02,
            'simple_bp': ev_simple,
            'combinedVsGreedy': round(score, 4),
        }
        history.append(rec)
        print(
            f"[iter {it:02d}/{args.iterations}] sp={sp_sec:.1f}s tr={tr_sec:.1f}s ev={ev_sec:.1f}s buf={len(replay)} "
            f"pLoss={tr_stats['policyLoss']:.3f} vLoss={tr_stats['valueLoss']:.3f} | "
            f"CM02 vsR={ev_cm02['vsRandomExpectedWR']*100:.1f}% vsG={ev_cm02['vsGreedyExpectedWR']*100:.1f}% ib={ev_cm02['insertBanUsageRate']} | "
            f"Simple vsR={ev_simple['vsRandomExpectedWR']*100:.1f}% vsG={ev_simple['vsGreedyExpectedWR']*100:.1f}%",
            flush=True,
        )
        if score >= best_score:
            best_score = score
            torch.save(bp_model.export_checkpoint(extra={
                'iter': it,
                'cm02': ev_cm02,
                'simple_bp': ev_simple,
                'trainedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
            }), out_dir / 'bp-policy-best.pt')
        (out_dir / 'bp-metrics.json').write_text(json.dumps(history, indent=2))

    print(f'[train_bp] DONE best combinedVsGreedy={best_score*100:.2f}% -> {out_dir / "bp-policy-best.pt"}', flush=True)


if __name__ == '__main__':
    main()

"""Train, temperature-calibrate, and rigorously evaluate DraftValueNet (V_draft) on harvested G07 outcomes."""
import argparse
import collections
import glob
import json
import math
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

from draft.hero_pools import ALL_HEROES, EMPTY_HERO_IDX, HERO_TO_IDX, SEAT_LAYOUTS
from draft.vdraft_model import DraftValueNet


def load_jsonl_records(paths):
    rows = []
    for p in paths:
        with Path(p).open('r', encoding='utf-8') as f:
            for line in f:
                line = line.strip()
                if not line:
                    continue
                rows.append(json.loads(line))
    return rows


def records_to_tensors(records):
    n = len(records)
    hero_idx = np.zeros((n, 6), dtype=np.int64)
    layout_idx = np.zeros(n, dtype=np.int64)
    red_win = np.zeros(n, dtype=np.float32)
    morale_diff = np.zeros(n, dtype=np.float32)
    cup_diff = np.zeros(n, dtype=np.float32)
    cup_finish = np.zeros(n, dtype=np.float32)
    for i, r in enumerate(records):
        for s, h in enumerate(r['heroIds']):
            hero_idx[i, s] = HERO_TO_IDX[h]
        layout_idx[i] = int(r['layoutIdx'])
        red_win[i] = float(r['redWin'])
        morale_diff[i] = (float(r['redMorale']) - float(r['blueMorale'])) / 15.0
        cup_diff[i] = (float(r['redCups']) - float(r['blueCups'])) / 5.0
        cup_finish[i] = 1.0 if r.get('finish') == 'cups' else 0.0
    return {
        'hero_idx': torch.from_numpy(hero_idx),
        'layout_idx': torch.from_numpy(layout_idx),
        'red_win': torch.from_numpy(red_win),
        'morale_diff': torch.from_numpy(morale_diff),
        'cup_diff': torch.from_numpy(cup_diff),
        'cup_finish': torch.from_numpy(cup_finish),
    }


def apply_partial_masking(hero_idx, rng, *, p_mask_sample=0.30):
    """Vectorized partial-seat masking to [EMPTY] on `p_mask_sample` rows for partial-draft/normal-mode calibration."""
    if p_mask_sample <= 0.0:
        return hero_idx
    out = hero_idx.clone()
    B = out.shape[0]
    dev = out.device
    mask_rows = torch.rand(B, device=dev) < p_mask_sample
    if not mask_rows.any():
        return out
    n_m = int(mask_rows.sum().item())
    # 40% keep 1 seat (normal-mode marginal), 30% keep 2..3 (early BP), 30% keep 4..5 (late BP)
    u = torch.rand(n_m, device=dev)
    keep = torch.where(
        u < 0.40,
        torch.ones(n_m, dtype=torch.long, device=dev),
        torch.where(
            u < 0.70,
            torch.randint(2, 4, (n_m,), device=dev),
            torch.randint(4, 6, (n_m,), device=dev),
        ),
    )
    scores = torch.rand((n_m, 6), device=dev)
    ranks = scores.argsort(dim=-1).argsort(dim=-1)
    drop = ranks >= keep.unsqueeze(-1)
    sub = out[mask_rows]
    sub[drop] = EMPTY_HERO_IDX
    out[mask_rows] = sub
    return out


def spearman_corr(a, b):
    a = np.asarray(a, dtype=np.float64)
    b = np.asarray(b, dtype=np.float64)
    if len(a) < 2 or np.std(a) < 1e-12 or np.std(b) < 1e-12:
        return 0.0
    ra = np.argsort(np.argsort(a)).astype(np.float64)
    rb = np.argsort(np.argsort(b)).astype(np.float64)
    ra -= ra.mean()
    rb -= rb.mean()
    return float((ra @ rb) / max(math.sqrt(float((ra @ ra) * (rb @ rb))), 1e-12))


def binary_auc(y_true, y_score):
    y_true = np.asarray(y_true, dtype=np.float64)
    y_score = np.asarray(y_score, dtype=np.float64)
    pos = y_score[y_true > 0.5]
    neg = y_score[y_true <= 0.5]
    if len(pos) == 0 or len(neg) == 0:
        return 0.5
    order = np.argsort(y_score)
    ranks = np.empty_like(order, dtype=np.float64)
    ranks[order] = np.arange(1, len(y_score) + 1)
    sum_pos_ranks = ranks[y_true > 0.5].sum()
    n_pos = len(pos)
    n_neg = len(neg)
    return float((sum_pos_ranks - n_pos * (n_pos + 1) / 2.0) / (n_pos * n_neg))


@torch.inference_mode()
def evaluate_val_rosters(model, records, device):
    """Evaluate calibration, Brier, logloss, MAE, and Spearman rho against repeated-game ground-truth winrates."""
    groups = collections.defaultdict(list)
    for r in records:
        groups[r['groupId']].append(r)

    rosters = []
    layouts = []
    gt_wr = []
    for gid in sorted(groups.keys()):
        g = groups[gid]
        rosters.append([HERO_TO_IDX[h] for h in g[0]['heroIds']])
        layouts.append(int(g[0]['layoutIdx']))
        gt_wr.append(sum(x['redWin'] for x in g) / len(g))

    h_t = torch.tensor(rosters, dtype=torch.long, device=device)
    l_t = torch.tensor(layouts, dtype=torch.long, device=device)
    pred = model.predict_probs(h_t, l_t).cpu().numpy()
    gt = np.asarray(gt_wr, dtype=np.float64)

    # Per-game BCE and AUC
    all_h = torch.tensor([[HERO_TO_IDX[h] for h in r['heroIds']] for r in records], dtype=torch.long, device=device)
    all_l = torch.tensor([int(r['layoutIdx']) for r in records], dtype=torch.long, device=device)
    all_y = np.asarray([float(r['redWin']) for r in records], dtype=np.float64)
    all_p = model.predict_probs(all_h, all_l).cpu().numpy().astype(np.float64)
    p_clip = np.clip(all_p, 1e-6, 1.0 - 1e-6)
    bce = float(-(all_y * np.log(p_clip) + (1.0 - all_y) * np.log(1.0 - p_clip)).mean())
    brier = float(((all_p - all_y) ** 2).mean())
    auc = binary_auc(all_y, all_p)

    # Roster-level metrics against 40-game empirical winrates.
    mae = float(np.abs(pred - gt).mean())
    rmse = float(np.sqrt(((pred - gt) ** 2).mean()))
    rho = spearman_corr(pred, gt)
    pearson = float(np.corrcoef(pred, gt)[0, 1]) if len(gt) > 1 else 0.0
    # Top-25% vs Bottom-25% actual winrate separation
    q = max(1, len(gt) // 4)
    order = np.argsort(pred)
    bot_wr = float(gt[order[:q]].mean())
    top_wr = float(gt[order[-q:]].mean())
    return {
        'numRosters': len(gt),
        'numGames': len(records),
        'gameBCE': round(bce, 5),
        'gameBrier': round(brier, 5),
        'gameAUC': round(auc, 4),
        'rosterMAE': round(mae, 4),
        'rosterRMSE': round(rmse, 4),
        'rosterSpearman': round(rho, 4),
        'rosterPearson': round(pearson, 4),
        'topQuartileGT': round(top_wr, 4),
        'botQuartileGT': round(bot_wr, 4),
        'quartileSpread': round(top_wr - bot_wr, 4),
    }


@torch.inference_mode()
def evaluate_val_seating(model, records, device):
    """Directly measure seat-placement quality on 40 groups x 6 Red seat permutations x 40 games."""
    groups = collections.defaultdict(lambda: collections.defaultdict(list))
    for r in records:
        groups[r['groupId']][r['permIdx']].append(r)

    rand_wrs = []
    pred_best_wrs = []
    pred_worst_wrs = []
    oracle_best_wrs = []
    oracle_worst_wrs = []
    within_group_rhos = []
    top2_hits = 0

    for gid in sorted(groups.keys()):
        perms = groups[gid]
        if len(perms) < 6:
            continue
        rosters = []
        layouts = []
        gts = []
        for pidx in range(6):
            g = perms[pidx]
            rosters.append([HERO_TO_IDX[h] for h in g[0]['heroIds']])
            layouts.append(int(g[0]['layoutIdx']))
            gts.append(sum(x['redWin'] for x in g) / len(g))
        h_t = torch.tensor(rosters, dtype=torch.long, device=device)
        l_t = torch.tensor(layouts, dtype=torch.long, device=device)
        preds = model.predict_probs(h_t, l_t).cpu().numpy()
        gts = np.asarray(gts, dtype=np.float64)

        best_p = int(np.argmax(preds))
        worst_p = int(np.argmin(preds))
        gt_order = np.argsort(-gts)
        if best_p in gt_order[:2]:
            top2_hits += 1
        rand_wrs.append(float(gts.mean()))
        pred_best_wrs.append(float(gts[best_p]))
        pred_worst_wrs.append(float(gts[worst_p]))
        oracle_best_wrs.append(float(gts.max()))
        oracle_worst_wrs.append(float(gts.min()))
        within_group_rhos.append(spearman_corr(preds, gts))

    n = max(len(rand_wrs), 1)
    mean_rand = float(np.mean(rand_wrs)) if rand_wrs else 0.5
    mean_best = float(np.mean(pred_best_wrs)) if pred_best_wrs else 0.5
    mean_worst = float(np.mean(pred_worst_wrs)) if pred_worst_wrs else 0.5
    return {
        'numGroups': len(rand_wrs),
        'randomSeatingWR': round(mean_rand, 4),
        'aiBestSeatingWR': round(mean_best, 4),
        'aiWorstSeatingWR': round(mean_worst, 4),
        'gainOverRandom': round(mean_best - mean_rand, 4),
        'bestMinusWorst': round(mean_best - mean_worst, 4),
        'oracleBestWR': round(float(np.mean(oracle_best_wrs)) if oracle_best_wrs else 0.5, 4),
        'oracleSpread': round(float(np.mean(np.array(oracle_best_wrs) - np.array(oracle_worst_wrs))) if oracle_best_wrs else 0.0, 4),
        'top2SeatHitRate': round(top2_hits / n, 4),
        'meanWithinGroupSpearman': round(float(np.mean(within_group_rhos)) if within_group_rhos else 0.0, 4),
    }


def calibrate_temperature(model, val_records, device):
    """Optimize scalar temperature T on val_records to minimize NLL (exact post-hoc probability calibration)."""
    all_h = torch.tensor([[HERO_TO_IDX[h] for h in r['heroIds']] for r in val_records], dtype=torch.long, device=device)
    all_l = torch.tensor([int(r['layoutIdx']) for r in val_records], dtype=torch.long, device=device)
    all_y = torch.tensor([float(r['redWin']) for r in val_records], dtype=torch.float32, device=device)
    with torch.no_grad():
        logits = model(all_h, all_l)['win_logit'].detach().clone()
    log_t = torch.zeros(1, device=device, requires_grad=True)
    opt = torch.optim.LBFGS([log_t], lr=0.2, max_iter=60)

    def closure():
        opt.zero_grad()
        t = log_t.exp().clamp(0.25, 4.0)
        loss = F.binary_cross_entropy_with_logits(logits / t, all_y)
        loss.backward()
        return loss

    opt.step(closure)
    best_t = float(log_t.detach().exp().clamp(0.25, 4.0).item())
    model.temperature.fill_(best_t)
    return best_t


@torch.inference_mode()
def generate_hero_seat_report(model, device):
    """Compute each hero's marginal winrate at every CM seat (红1/蓝1/蓝2/红2/红3/蓝3) to verify realistic meta."""
    cm_teams = SEAT_LAYOUTS[0][1]
    seat_labels = ['红1(独)', '蓝1(连首)', '蓝2(连尾)', '红2(连首)', '红3(连尾)', '蓝3(独)']
    rows = []
    for h in ALL_HEROES:
        h_idx = HERO_TO_IDX[h]
        batch_h = torch.zeros((6, 6), dtype=torch.long, device=device)
        for s in range(6):
            batch_h[s, s] = h_idx
        batch_l = torch.zeros(6, dtype=torch.long, device=device)
        red_p = model.predict_probs(batch_h, batch_l).cpu().tolist()
        own_p = [p if cm_teams[s] == 'red' else (1.0 - p) for s, p in enumerate(red_p)]
        rows.append({
            'hero': h,
            'mean': float(np.mean(own_p)),
            'spread': float(max(own_p) - min(own_p)),
            'bestSeat': seat_labels[int(np.argmax(own_p))],
            'worstSeat': seat_labels[int(np.argmin(own_p))],
            'bySeat': [round(x, 4) for x in own_p],
        })
    rows.sort(key=lambda r: -r['mean'])
    lines = [f'# V_draft {len(ALL_HEROES)}-Hero CM Seat Marginal Winrate Report\n',
             '| Rank | Hero | Mean WR | Seat Spread | Best Seat | Worst Seat | 红1 | 蓝1 | 蓝2 | 红2 | 红3 | 蓝3 |',
             '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |']
    for rank, r in enumerate(rows, 1):
        sc = ' | '.join(f'{x*100:.1f}%' for x in r['bySeat'])
        lines.append(f"| {rank} | `{r['hero']}` | {r['mean']*100:.1f}% | {r['spread']*100:.1f}pp | {r['bestSeat']} | {r['worstSeat']} | {sc} |")
    return '\n'.join(lines) + '\n', rows


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--data-dir', required=True)
    ap.add_argument('--extra-data', nargs='*', default=[], help='Optional co-evolution real-game JSONL files to mix in')
    ap.add_argument('--extra-weight', type=int, default=2, help='Repeat factor for extra co-evolution data')
    ap.add_argument('--out-dir', required=True)
    ap.add_argument('--epochs', type=int, default=35)
    ap.add_argument('--batch-size', type=int, default=512)
    ap.add_argument('--lr', type=float, default=1.5e-3)
    ap.add_argument('--weight-decay', type=float, default=3e-2)
    ap.add_argument('--d-model', type=int, default=128)
    ap.add_argument('--n-heads', type=int, default=4)
    ap.add_argument('--n-layers', type=int, default=4)
    ap.add_argument('--dropout', type=float, default=0.15)
    ap.add_argument('--mask-prob', type=float, default=0.30)
    ap.add_argument('--aux-weight', type=float, default=0.25)
    ap.add_argument('--init-checkpoint', default=None, help='Optional warm-start V_draft checkpoint (e.g. expanded vdraft-v2-72h.pt)')
    ap.add_argument('--anchor-weight', type=float, default=0.0, help='Distillation anchor weight toward frozen init checkpoint on non-focus rosters')
    ap.add_argument('--unanchored-heroes', type=str, default='', help='Comma-separated newly added hero IDs excluded from anchor distillation')
    ap.add_argument('--device', default='cuda' if torch.cuda.is_available() else 'cpu')
    ap.add_argument('--seed', type=int, default=20261207)
    args = ap.parse_args()

    random.seed(args.seed)
    np.random.seed(args.seed)
    torch.manual_seed(args.seed)

    data_dir = Path(args.data_dir)
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)

    train_files = sorted(glob.glob(str(data_dir / 'train-shard-*.jsonl')))
    if not train_files:
        raise SystemExit(f'No train-shard-*.jsonl found in {data_dir}')
    train_records = load_jsonl_records(train_files)
    extra_count = 0
    for ep in args.extra_data:
        extra_recs = load_jsonl_records([ep])
        extra_count += len(extra_recs)
        for _ in range(max(1, args.extra_weight)):
            train_records.extend(extra_recs)

    val_roster_records = load_jsonl_records([data_dir / 'val-rosters.jsonl'])
    val_seating_records = load_jsonl_records([data_dir / 'val-seating.jsonl'])
    print(
        f'[train_vdraft] train={len(train_records)} (shards={len(train_files)}, extra={extra_count}x{args.extra_weight}) '
        f'val_rosters={len(val_roster_records)} val_seating={len(val_seating_records)} device={args.device}',
        flush=True,
    )

    train_t = records_to_tensors(train_records)
    n_train = train_t['hero_idx'].shape[0]

    anchor_model = None
    unanchored_ids = set()
    if args.init_checkpoint:
        init_ckpt = torch.load(args.init_checkpoint, map_location='cpu', weights_only=False)
        model = DraftValueNet.from_checkpoint(init_ckpt, device=args.device)
        # Reset temperature to 1.0 during training; re-calibrated at end.
        model.temperature.fill_(1.0)
        if args.anchor_weight > 0.0:
            anchor_model = DraftValueNet.from_checkpoint(init_ckpt, device=args.device)
            anchor_model.eval()
            for p in anchor_model.parameters():
                p.requires_grad_(False)
            unanchored_ids = {HERO_TO_IDX[h.strip()] for h in args.unanchored_heroes.split(',') if h.strip() in HERO_TO_IDX}
        print(f'[train_vdraft] warm-started from {args.init_checkpoint} (anchor_weight={args.anchor_weight}, unanchored={len(unanchored_ids)})', flush=True)
    else:
        model = DraftValueNet(
            d_model=args.d_model,
            n_heads=args.n_heads,
            n_layers=args.n_layers,
            ffn_dim=args.d_model * 2,
            dropout=args.dropout,
        ).to(args.device)
    n_params = sum(p.numel() for p in model.parameters())
    print(f'[train_vdraft] DraftValueNet params={n_params:,}', flush=True)

    opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=args.weight_decay)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=args.epochs, eta_min=args.lr * 0.03)
    rng = random.Random(args.seed + 13)

    best_bce = 1e9
    best_state = None
    best_epoch = 0
    history = []

    for epoch in range(1, args.epochs + 1):
        model.train()
        perm = torch.randperm(n_train)
        loss_sum = 0.0
        bce_sum = 0.0
        steps = 0
        t0 = time.perf_counter()

        for offset in range(0, n_train, args.batch_size):
            idx = perm[offset:offset + args.batch_size]
            h = train_t['hero_idx'][idx].to(args.device)
            l = train_t['layout_idx'][idx].to(args.device)
            y = train_t['red_win'][idx].to(args.device)
            md = train_t['morale_diff'][idx].to(args.device)
            cd = train_t['cup_diff'][idx].to(args.device)
            cf = train_t['cup_finish'][idx].to(args.device)

            h_in = apply_partial_masking(h, rng, p_mask_sample=args.mask_prob)
            out = model(h_in, l)

            loss_bce = F.binary_cross_entropy_with_logits(out['win_logit'], y)
            loss_aux = (
                F.smooth_l1_loss(out['morale_diff'], md)
                + F.smooth_l1_loss(out['cup_diff'], cd)
                + 0.5 * F.binary_cross_entropy_with_logits(out['cup_finish_logit'], cf)
            )
            loss = loss_bce + args.aux_weight * loss_aux
            if anchor_model is not None and args.anchor_weight > 0.0:
                # Anchor on rosters that do NOT contain newly added heroes (including masked partial views).
                if unanchored_ids:
                    has_new = torch.zeros(h.shape[0], dtype=torch.bool, device=args.device)
                    for uid in unanchored_ids:
                        has_new |= (h == uid).any(dim=-1)
                    keep_anchor = ~has_new
                else:
                    keep_anchor = torch.ones(h.shape[0], dtype=torch.bool, device=args.device)
                if keep_anchor.any():
                    with torch.no_grad():
                        a_prob = anchor_model.predict_probs(h_in[keep_anchor], l[keep_anchor]).detach().clone()
                    loss_anchor = F.binary_cross_entropy_with_logits(out['win_logit'][keep_anchor], a_prob)
                    loss = loss + args.anchor_weight * loss_anchor

            opt.zero_grad(set_to_none=True)
            loss.backward()
            nn.utils.clip_grad_norm_(model.parameters(), 1.0)
            opt.step()

            loss_sum += float(loss.item())
            bce_sum += float(loss_bce.item())
            steps += 1

        sched.step()
        model.eval()
        val_r = evaluate_val_rosters(model, val_roster_records, args.device)
        val_s = evaluate_val_seating(model, val_seating_records, args.device)
        elapsed = time.perf_counter() - t0
        rec = {
            'epoch': epoch,
            'trainLoss': round(loss_sum / max(steps, 1), 5),
            'trainBCE': round(bce_sum / max(steps, 1), 5),
            'valRosters': val_r,
            'valSeating': val_s,
            'seconds': round(elapsed, 2),
        }
        history.append(rec)
        improved = val_r['gameBCE'] < best_bce
        if improved:
            best_bce = val_r['gameBCE']
            best_epoch = epoch
            best_state = {k: v.detach().cpu().clone() for k, v in model.state_dict().items()}
        print(
            f"[ep {epoch:02d}/{args.epochs}] trBCE={rec['trainBCE']:.4f} "
            f"valBCE={val_r['gameBCE']:.4f} AUC={val_r['gameAUC']:.4f} "
            f"rho={val_r['rosterSpearman']:.4f} MAE={val_r['rosterMAE']:.4f} "
            f"seatGain={val_s['gainOverRandom']*100:+.2f}pp (best-worst={val_s['bestMinusWorst']*100:+.2f}pp, top2={val_s['top2SeatHitRate']*100:.0f}%) "
            f"{'*BEST*' if improved else ''}",
            flush=True,
        )

    model.load_state_dict(best_state)
    model.eval()
    best_temp = calibrate_temperature(model, val_roster_records, args.device)
    final_r = evaluate_val_rosters(model, val_roster_records, args.device)
    final_s = evaluate_val_seating(model, val_seating_records, args.device)
    report_md, hero_rows = generate_hero_seat_report(model, args.device)

    ckpt = model.export_checkpoint(extra={
        'bestEpoch': best_epoch,
        'temperature': best_temp,
        'trainRecords': n_train,
        'valRosters': final_r,
        'valSeating': final_s,
        'trainedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
    })
    ckpt_path = out_dir / 'vdraft-best.pt'
    torch.save(ckpt, ckpt_path)
    (out_dir / 'metrics.json').write_text(json.dumps({
        'bestEpoch': best_epoch,
        'temperature': best_temp,
        'valRosters': final_r,
        'valSeating': final_s,
        'history': history,
    }, indent=2))
    (out_dir / 'hero-seat-report.md').write_text(report_md, encoding='utf-8')
    print(
        f'\n[train_vdraft] FINISHED best_ep={best_epoch} T={best_temp:.3f} '
        f'valBCE={final_r["gameBCE"]:.4f} AUC={final_r["gameAUC"]:.4f} rho={final_r["rosterSpearman"]:.4f} '
        f'seatGain={final_s["gainOverRandom"]*100:+.2f}pp -> {ckpt_path}',
        flush=True,
    )


if __name__ == '__main__':
    main()

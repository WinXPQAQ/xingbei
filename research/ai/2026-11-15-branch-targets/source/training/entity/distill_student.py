"""Dual-Temperature Full-State Knowledge Distillation for V3.9 Scale-Up & Teacher->Student Compression.

Supports two workflows:
1. Warm-starting a wider/deeper Actor+Critic (e.g., 384x6 6-head or 512x6 8-head) from an incumbent
   teacher (e.g., G09 256x4) via mixed-temperature KL:
     L_KD = 0.7 * KL(T=1) + 0.3 * 2^2 * KL(T=2) + lambda_v * L_value + lambda_b * L_belief
   over diverse multi-candidate trajectories (self-play + synergy + historical + HW).
2. Compressing a stronger large Teacher back into a fast serving-size Student (256x4 M1 / 384x6)
   by mixing 70% full-state Teacher KD + 30% high-confidence search Soft-Q/Rank targets.
"""
import argparse
import hashlib
import json
import math
from pathlib import Path
import random
import time

import torch
import torch.nn.functional as F

from archetypes import synergy_roster
from champions import MENU_VERSION
from checkpoint_io import save_checkpoint
from distill_search import build_mass_preserving_targets, pairwise_rank_loss, _row_q_spread
from eval_health import make_team_assigner, parse_spec
from league import roster
from model import EntityPolicy, Vocabulary, collate_privileged
from pool import GameRuntime
from prepared import PreparedObservations
from v33_opponents import build_mirrored_team_configs, load_unified_checkpoint


def collect_teacher_dataset(
    rollout_model,
    teacher_vocab,
    *,
    games=1600,
    seed_base=1550000000,
    hist_opponents=(),
    history_only=False,
    workers=96,
    device='cuda',
    revision='v39-kd-data',
    tag_prefix='',
):
    """Collect diverse multi-candidate game trajectories (40% balanced + 20% synergy + 20% hist + 10% HW + 10% noisy)."""
    if games <= 0:
        return []
    n_bal = int(round(games * 0.40))
    n_syn = int(round(games * 0.20))
    n_hw = int(round(games * 0.10))
    n_hist = int(round(games * 0.20)) if hist_opponents else 0
    n_bal += games - (n_bal + n_syn + n_hw + n_hist)
    if history_only:
        if len(hist_opponents) != 1 or games % 2:
            raise ValueError("history_only requires one opponent and complete pairs")
        n_bal = n_syn = n_hw = 0
        n_hist = games

    def make_self_cfg(idx, use_syn):
        heroes = list(synergy_roster(idx) if use_syn else roster(idx))
        return dict(
            seed=seed_base + idx,
            heroIds=heroes,
            start=idx % 6,
            revision=revision,
            ruleVariant='standard',
            decisionMode='hierarchical-v3',
            mixedSeatsV3=True,
            menuVersion=MENU_VERSION,
            profile=False,
            capture=False,
            enablePublicFaceMemory=True,
            privilegedCritic=True,
            seatPolicies=['model'] * 6,
            opponent='self',
            sourceTag='synergy' if use_syn else 'balanced',
        )

    all_configs = []
    idx_cur = 0
    for _ in range(n_bal):
        all_configs.append(make_self_cfg(idx_cur, False))
        idx_cur += 1
    for _ in range(n_syn):
        all_configs.append(make_self_cfg(idx_cur, True))
        idx_cur += 1

    opp_models = {}
    cache = {}
    def cand_assign(_h, seats, seat_policies, _st, _m):
        for s in seats:
            seat_policies[s] = 'model'

    if n_hw > 0:
        hw_spec = parse_spec('handwritten-v3', role='opponent')
        hw_assign, _ = make_team_assigner(hw_spec, is_candidate=False, model_key='hw', cache=cache)
        hw_cfgs, hw_mods = build_mirrored_team_configs(
            pairs=max(1, n_hw // 2), seed_base=seed_base + idx_cur, revision=revision,
            roster_fn=roster, candidate_side_fn=cand_assign, opponent_side_fn=hw_assign,
            opponent_label='handwritten-v3',
        )
        for c in hw_cfgs:
            c['enablePublicFaceMemory'] = True
            c['privilegedCritic'] = True
            c['sourceTag'] = 'hw'
        all_configs.extend(hw_cfgs)
        opp_models.update(hw_mods)
        idx_cur += len(hw_cfgs)

    if n_hist > 0 and hist_opponents:
        per_opp = max(2, n_hist // len(hist_opponents))
        for oi, spec_raw in enumerate(hist_opponents):
            spec = parse_spec(spec_raw, role='opponent')
            o_assign, _ = make_team_assigner(spec, is_candidate=False, model_key=f'hist{oi}', cache=cache)
            h_cfgs, h_mods = build_mirrored_team_configs(
                pairs=max(1, per_opp // 2), seed_base=seed_base + idx_cur, revision=revision,
                roster_fn=roster, candidate_side_fn=cand_assign, opponent_side_fn=o_assign,
                opponent_label=spec['label'],
            )
            for c in h_cfgs:
                c['enablePublicFaceMemory'] = True
                c['privilegedCritic'] = True
                c['sourceTag'] = f'hist{oi}'
            all_configs.extend(h_cfgs)
            opp_models.update(h_mods)
            idx_cur += len(h_cfgs)

    # Collect in chunks of 400 games to keep peak worker IPC memory bounded.
    games_data = []
    with GameRuntime() as runtime:
        for start in range(0, len(all_configs), 400):
            chunk = all_configs[start:start + 400]
            out = runtime.run(
                rollout_model, teacher_vocab, chunk,
                workers=workers, device=device, models=opp_models,
                binary=True, collect_states=True,
            )
            for cfg, res in zip(chunk, out['results']):
                if not res.get('terminated') or res.get('truncated'):
                    continue
                rewards = res.get('rewards') or {}
                rows = []
                for mv in res.get('trajectory') or []:
                    obs = mv['observation']
                    n_cands = obs['action_count'] if obs.get('wire') == 'tensor-v1' else len(obs['candidates'])
                    if n_cands < 2:
                        continue
                    seat = int(mv['seat'])
                    term = float(rewards.get(str(seat), 0.0))
                    src_tag = cfg.get('sourceTag', 'balanced')
                    rows.append(dict(
                        observation=obs,
                        privileged=mv.get('privileged'),
                        terminal=term,
                        stage=obs.get('decision_stage') or 'root',
                        decision_type=obs.get('decision_type') or 'unknown',
                        seed=int(cfg['seed']),
                        source_tag=f'{tag_prefix}{src_tag}',
                    ))
                if rows:
                    games_data.append((int(cfg['seed']), rows))
    return games_data


def collect_mixed_kd_dataset(
    teacher_model,
    vocab,
    *,
    student_model=None,
    dagger_student_ratio=0.0,
    games=1600,
    seed_base=1550000000,
    hist_opponents=(),
    workers=96,
    device='cuda',
    revision='v40-kd-data',
):
    """Collect Teacher trajectories + optional Student DAgger trajectories (all later labeled by frozen Teacher)."""
    if student_model is None or dagger_student_ratio <= 0.0:
        return collect_teacher_dataset(
            teacher_model, vocab, games=games, seed_base=seed_base,
            hist_opponents=hist_opponents, workers=workers, device=device, revision=revision,
        )
    ratio = min(1.0, max(0.0, float(dagger_student_ratio)))
    n_stu = max(2, int(round(games * ratio)))
    n_tea = max(0, games - n_stu)
    data = []
    if n_tea > 0:
        data.extend(collect_teacher_dataset(
            teacher_model, vocab, games=n_tea, seed_base=seed_base,
            hist_opponents=hist_opponents, workers=workers, device=device,
            revision=revision, tag_prefix='teacher:',
        ))
    if n_stu > 0:
        data.extend(collect_teacher_dataset(
            student_model, vocab, games=n_stu, seed_base=seed_base + n_tea + 5000,
            hist_opponents=hist_opponents, workers=workers, device=device,
            revision=f'{revision}-dagger', tag_prefix='student:',
        ))
    return data


def dual_temp_kl(t_logits, s_logits, valid, w_t1=0.7, w_t2=0.3, t2=2.0):
    """0.7 * KL(T=1) + 0.3 * T^2 * KL(T=2) over valid candidates."""
    def kl_at(T):
        t_lp = (t_logits / T).log_softmax(-1)
        s_lp = (s_logits / T).log_softmax(-1)
        t_p = torch.where(valid, t_lp.exp(), torch.zeros_like(t_lp))
        safe_t = torch.where(valid, t_lp, torch.zeros_like(t_lp))
        safe_s = torch.where(valid, s_lp, torch.zeros_like(s_lp))
        return (t_p * (safe_t - safe_s)).sum(-1).clamp_min(0.0).mean()

    kl1 = kl_at(1.0)
    kl2 = kl_at(float(t2))
    return w_t1 * kl1 + w_t2 * (float(t2) ** 2) * kl2, kl1, kl2


def evaluate_kd(student, teacher, prep, val_rows, *, batch_size=256, device='cuda'):
    was_train = student.training
    student.eval()
    tot_n = agree = hi_n = hi_agree = 0
    kl1_sum = b_mse_sum = v_mse_sum = 0.0
    v_n = b_n = 0
    stage_stats = {}
    with torch.no_grad():
        for start in range(0, len(val_rows), batch_size):
            ch = val_rows[start:start + batch_size]
            batch = prep.collate([r['observation'] for r in ch], device)
            valid = ~batch['mask'][:, batch['entities']:]
            t_logits, t_belief = teacher.policy_and_belief_logits(batch)
            s_logits, s_belief = student.policy_and_belief_logits(batch)

            t_lp = t_logits.log_softmax(-1)
            s_lp = s_logits.log_softmax(-1)
            t_p = torch.where(valid, t_lp.exp(), torch.zeros_like(t_lp))
            safe_t = torch.where(valid, t_lp, torch.zeros_like(t_lp))
            safe_s = torch.where(valid, s_lp, torch.zeros_like(s_lp))
            per_kl1 = (t_p * (safe_t - safe_s)).sum(-1).clamp_min(0.0)
            kl1_sum += float(per_kl1.sum().item())

            t_top1 = t_logits.argmax(-1)
            s_top1 = s_logits.argmax(-1)
            t_maxp = t_p.max(-1).values
            eq = (t_top1 == s_top1)
            tot_n += len(ch)
            agree += int(eq.sum().item())
            hi_mask = t_maxp >= 0.90
            hi_n += int(hi_mask.sum().item())
            hi_agree += int((eq & hi_mask).sum().item())

            for r, is_eq in zip(ch, eq.tolist()):
                st = f"{r['decision_type']}/{r['stage']}"
                rec = stage_stats.setdefault(st, [0, 0])
                rec[0] += 1
                rec[1] += int(is_eq)

            if t_belief is not None and s_belief is not None:
                b_mse_sum += float(F.mse_loss(s_belief, t_belief, reduction='sum').item())
                b_n += t_belief.numel()

            priv = collate_privileged(ch, device)
            t_val = teacher.predict_values(batch, privileged=priv)
            s_val = student.predict_values(batch, privileged=priv)
            v_mse_sum += float(F.mse_loss(s_val, t_val, reduction='sum').item())
            v_n += len(ch)

    student.train(was_train)
    by_stage = {k: round(v[1] / v[0], 4) for k, v in sorted(stage_stats.items()) if v[0] >= 50}
    return dict(
        val_n=tot_n,
        top1_agreement=round(agree / max(1, tot_n), 4),
        high_conf_agreement=round(hi_agree / max(1, hi_n), 4) if hi_n else None,
        high_conf_n=hi_n,
        val_kl1=round(kl1_sum / max(1, tot_n), 5),
        val_belief_mse=round(b_mse_sum / max(1, b_n), 5) if b_n else None,
        val_value_mse=round(v_mse_sum / max(1, v_n), 5) if v_n else None,
        by_stage=by_stage,
    )


def train_student_kd(
    student,
    teacher,
    vocab,
    games_data,
    *,
    search_targets=None,
    search_mix_ratio=0.0,
    tau_q=0.10,
    rank_weight=0.25,
    epochs=4,
    batch_size=512,
    lr=2e-4,
    weight_decay=1e-4,
    value_weight=0.25,
    belief_weight=0.15,
    use_bf16=True,
    device='cuda',
    seed=20261213,
):
    rng = random.Random(seed)
    torch.manual_seed(seed)
    if device == 'cuda':
        torch.cuda.manual_seed_all(seed)

    # Seed-disjoint 90/10 train/val split.
    by_seed = {}
    for s, rows in games_data:
        by_seed.setdefault(s, []).extend(rows)
    seeds = sorted(by_seed.keys())
    rng.shuffle(seeds)
    val_seed_set = set(seeds[:max(1, len(seeds) // 10)])
    train_rows = [r for s in seeds if s not in val_seed_set for r in by_seed[s]]
    val_rows = [r for s in seeds if s in val_seed_set for r in by_seed[s]]
    if len(val_rows) > 40000:
        rng.shuffle(val_rows)
        val_rows = val_rows[:40000]

    prep = PreparedObservations([r['observation'] for r in train_rows + val_rows], vocab)
    search_prep = None
    search_weights = None
    if search_targets and search_mix_ratio > 0.0:
        search_prep = PreparedObservations([t['observation'] for t in search_targets], vocab)
        search_weights = [1.0 + min(3.0, _row_q_spread(t) / 0.10) for t in search_targets]

    teacher = teacher.to(device).eval().requires_grad_(False)
    student = student.to(device).train()

    steps_per_epoch = max(1, math.ceil(len(train_rows) / batch_size))
    total_steps = steps_per_epoch * epochs
    warmup_steps = max(1, int(total_steps * 0.05))
    optimizer = torch.optim.AdamW(student.parameters(), lr=lr, weight_decay=weight_decay)

    def lr_lambda(step):
        if step < warmup_steps:
            return float(step + 1) / float(warmup_steps)
        prog = (step - warmup_steps) / max(1, total_steps - warmup_steps)
        return 0.1 + 0.9 * 0.5 * (1.0 + math.cos(math.pi * min(1.0, prog)))

    scheduler = torch.optim.lr_scheduler.LambdaLR(optimizer, lr_lambda)
    amp_enabled = bool(use_bf16 and str(device).startswith('cuda') and torch.cuda.is_bf16_supported())

    best_metrics = evaluate_kd(student, teacher, prep, val_rows, device=device)
    best_metrics['epoch'] = 0
    best_state = {k: v.detach().cpu().clone() for k, v in student.state_dict().items()}
    history = [best_metrics]
    print(json.dumps(best_metrics, ensure_ascii=False), flush=True)

    global_step = 0
    for ep in range(1, epochs + 1):
        rng.shuffle(train_rows)
        t0 = time.time()
        loss_sum = kl1_sum = val_loss_sum = 0.0
        n_steps = 0
        for start in range(0, len(train_rows), batch_size):
            ch = train_rows[start:start + batch_size]
            if len(ch) < 8:
                continue
            batch = prep.collate([r['observation'] for r in ch], device)
            valid = ~batch['mask'][:, batch['entities']:]
            priv = collate_privileged(ch, device)
            term = torch.tensor([r['terminal'] for r in ch], dtype=torch.float32, device=device)

            with torch.no_grad():
                t_logits, t_belief = teacher.policy_and_belief_logits(batch)
                t_val_priv = teacher.predict_values(batch, privileged=priv)
                t_val_pub = teacher.predict_values(batch, privileged=None)

            with torch.amp.autocast(device_type='cuda', dtype=torch.bfloat16, enabled=amp_enabled):
                s_logits, s_belief = student.policy_and_belief_logits(batch)
                loss_kd, kl1, _ = dual_temp_kl(t_logits.float(), s_logits.float(), valid)
                # Blend 50% teacher value + 50% terminal outcome for calibrated Critic transfer.
                target_v_priv = 0.5 * t_val_priv.float() + 0.5 * term
                target_v_pub = 0.5 * t_val_pub.float() + 0.5 * term
                s_val_priv = student.predict_values(batch, privileged=priv).float()
                s_val_pub = student.predict_values(batch, privileged=None).float()
                loss_v = 0.5 * F.mse_loss(s_val_priv, target_v_priv) + 0.5 * F.mse_loss(s_val_pub, target_v_pub)
                loss_b = (
                    F.mse_loss(s_belief.float(), t_belief.float())
                    if (s_belief is not None and t_belief is not None) else s_logits.sum() * 0.0
                )
                loss = loss_kd + float(value_weight) * loss_v + float(belief_weight) * loss_b

                # Optional 30% high-confidence Soft-Q search target mixing (Route B compression).
                if search_prep is not None and search_targets:
                    sb_n = max(16, int(round(batch_size * search_mix_ratio / max(1e-3, 1.0 - search_mix_ratio))))
                    sb_n = min(sb_n, 128)
                    sch = rng.choices(search_targets, weights=search_weights, k=sb_n)
                    s_batch = search_prep.collate([r['observation'] for r in sch], device)
                    s_valid = ~s_batch['mask'][:, s_batch['entities']:]
                    with torch.no_grad():
                        ta_logits = teacher.policy_logits(s_batch).float()
                    p_T, _, _, v_soft = build_mass_preserving_targets(ta_logits, s_valid, sch, tau_q=tau_q, shrink_mode='gap')
                    st_logits = student.policy_logits(s_batch).float()
                    st_lp = st_logits.log_softmax(-1)
                    safe_lp = torch.where(s_valid, st_lp, torch.zeros_like(st_lp))
                    safe_pt = torch.where(s_valid, p_T, torch.zeros_like(p_T))
                    s_kl = (safe_pt * (safe_pt.clamp_min(1e-9).log() - safe_lp)).sum(-1).clamp_min(0.0)
                    loss_sq = s_kl[v_soft].mean() if v_soft.any() else (st_logits.sum() * 0.0)
                    if rank_weight > 0.0:
                        vc = s_valid.sum(-1).detach().cpu().tolist()
                        loss_sq = loss_sq + float(rank_weight) * pairwise_rank_loss(st_logits, sch, vc)
                    loss = (1.0 - search_mix_ratio) * loss + search_mix_ratio * loss_sq

            if not torch.isfinite(loss):
                raise RuntimeError(f'Nonfinite KD loss at epoch {ep} step {global_step}')
            optimizer.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(student.parameters(), 1.0)
            optimizer.step()
            scheduler.step()
            global_step += 1
            n_steps += 1
            loss_sum += float(loss.detach())
            kl1_sum += float(kl1.detach())
            val_loss_sum += float(loss_v.detach())

        cur = evaluate_kd(student, teacher, prep, val_rows, device=device)
        cur.update(
            epoch=ep,
            train_loss=round(loss_sum / max(1, n_steps), 5),
            train_kl1=round(kl1_sum / max(1, n_steps), 5),
            train_v_mse=round(val_loss_sum / max(1, n_steps), 5),
            lr=round(float(optimizer.param_groups[0]['lr']), 7),
            epoch_seconds=round(time.time() - t0, 1),
        )
        history.append(cur)
        print(json.dumps(cur, ensure_ascii=False), flush=True)
        if cur['val_kl1'] < best_metrics['val_kl1']:
            best_metrics = cur
            best_state = {k: v.detach().cpu().clone() for k, v in student.state_dict().items()}

    student.load_state_dict(best_state)
    return dict(
        train_states=len(train_rows),
        val_states=len(val_rows),
        train_games=len(seeds) - len(val_seed_set),
        val_games=len(val_seed_set),
        best=best_metrics,
        history=history,
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--teacher', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--width', type=int, default=384)
    parser.add_argument('--layers', type=int, default=6)
    parser.add_argument('--heads', type=int, default=6)
    parser.add_argument('--critic-width', type=int, default=None)
    parser.add_argument('--critic-layers', type=int, default=None)
    parser.add_argument('--critic-heads', type=int, default=None)
    parser.add_argument('--cand-entity-attn', action='store_true')
    parser.add_argument('--cand-self-attn', action='store_true')
    parser.add_argument('--init-student', type=Path, default=None, help='Optional student warm-start checkpoint')
    parser.add_argument('--games', type=int, default=1600)
    parser.add_argument('--seed-base', type=int, default=1550000000)
    parser.add_argument('--hist-opponents', nargs='*', default=[])
    parser.add_argument('--dagger-student-ratio', type=float, default=0.0,
                        help='Fraction of initial KD trajectories rolled out by --init-student and labeled by teacher [0, 1]')
    parser.add_argument('--dagger-rounds', type=int, default=1,
                        help='Number of DAgger collection+distill rounds (>1 collects fresh student trajectories between rounds)')
    parser.add_argument('--dagger-extra-games', type=int, default=800,
                        help='Additional student-driven games collected in each subsequent DAgger round')
    parser.add_argument('--dagger-polish-epochs', type=int, default=2,
                        help='Polish epochs per subsequent DAgger round (at 0.4x lr)')
    parser.add_argument('--search-targets', type=Path, nargs='*', default=[])
    parser.add_argument('--search-mix-ratio', type=float, default=0.0)
    parser.add_argument('--tau-q', type=float, default=0.10)
    parser.add_argument('--rank-weight', type=float, default=0.25)
    parser.add_argument('--value-weight', type=float, default=0.25)
    parser.add_argument('--belief-weight', type=float, default=0.15)
    parser.add_argument('--epochs', type=int, default=4)
    parser.add_argument('--batch-size', type=int, default=512)
    parser.add_argument('--lr', type=float, default=2e-4)
    parser.add_argument('--workers', type=int, default=96)
    parser.add_argument('--device', default='cuda')
    parser.add_argument('--seed', type=int, default=20261213)
    parser.add_argument('--no-bf16', action='store_true')
    args = parser.parse_args()

    torch.set_num_threads(2)
    teacher, vocab, t_cp = load_unified_checkpoint(args.teacher)
    if args.init_student is not None:
        student, s_vocab, _ = load_unified_checkpoint(args.init_student)
        if s_vocab.symbols != vocab.symbols:
            raise ValueError('Student/teacher vocabulary mismatch')
    else:
        student = EntityPolicy(
            vocabulary_size=len(vocab.symbols),
            width=args.width,
            layers=args.layers,
            heads=args.heads,
            value_scale=teacher.value_scale,
            critic_width=args.critic_width,
            critic_layers=args.critic_layers,
            critic_heads=args.critic_heads,
            v34=True,
            v36_ctde=True,
            num_heroes=teacher.num_heroes,
            cand_entity_attn=args.cand_entity_attn,
            cand_self_attn=args.cand_self_attn,
        )

    t0 = time.time()
    use_stu_init = student if (args.init_student is not None and args.dagger_student_ratio > 0.0) else None
    games_data = collect_mixed_kd_dataset(
        teacher, vocab,
        student_model=use_stu_init,
        dagger_student_ratio=args.dagger_student_ratio,
        games=args.games,
        seed_base=args.seed_base,
        hist_opponents=args.hist_opponents,
        workers=args.workers,
        device=args.device,
    )
    total_states = sum(len(rows) for _, rows in games_data)
    print(f"Collected {total_states} multi-candidate states from {len(games_data)} games in {time.time() - t0:.1f}s (dagger_ratio={args.dagger_student_ratio})", flush=True)

    search_targets = []
    for sp in args.search_targets or []:
        d = torch.load(sp, map_location='cpu', weights_only=True)
        if d['symbols'] != vocab.symbols:
            raise ValueError(f'Search targets vocab mismatch: {sp}')
        search_targets.extend(d['targets'])

    report = train_student_kd(
        student, teacher, vocab, games_data,
        search_targets=search_targets or None,
        search_mix_ratio=args.search_mix_ratio,
        tau_q=args.tau_q,
        rank_weight=args.rank_weight,
        epochs=args.epochs,
        batch_size=args.batch_size,
        lr=args.lr,
        value_weight=args.value_weight,
        belief_weight=args.belief_weight,
        use_bf16=not args.no_bf16,
        device=args.device,
        seed=args.seed,
    )
    dagger_reports = [dict(dagger_round=1, best=report['best'], train_states=report['train_states'])]
    for dr in range(2, max(1, int(args.dagger_rounds)) + 1):
        t_dr = time.time()
        extra_seed = args.seed_base + dr * 20000
        extra_data = collect_teacher_dataset(
            student.eval(), vocab,
            games=args.dagger_extra_games,
            seed_base=extra_seed,
            hist_opponents=args.hist_opponents,
            workers=args.workers,
            device=args.device,
            revision=f'v40-dagger-r{dr}',
            tag_prefix=f'dagger_r{dr}:',
        )
        games_data.extend(extra_data)
        extra_states = sum(len(rows) for _, rows in extra_data)
        print(f"[DAgger r{dr}] Added {extra_states} student-driven states ({len(extra_data)}g) in {time.time() - t_dr:.1f}s", flush=True)
        dr_lr = args.lr * (0.4 ** (dr - 1))
        report = train_student_kd(
            student, teacher, vocab, games_data,
            search_targets=search_targets or None,
            search_mix_ratio=args.search_mix_ratio,
            tau_q=args.tau_q,
            rank_weight=args.rank_weight,
            epochs=args.dagger_polish_epochs,
            batch_size=args.batch_size,
            lr=dr_lr,
            value_weight=args.value_weight,
            belief_weight=args.belief_weight,
            use_bf16=not args.no_bf16,
            device=args.device,
            seed=args.seed + dr * 97,
        )
        dagger_reports.append(dict(dagger_round=dr, best=report['best'], train_states=report['train_states']))
    report['dagger_rounds'] = dagger_reports
    saved = student.checkpoint(vocab)
    for k in ('revision', 'rule_variant', 'menuVersion'):
        if k in t_cp:
            saved[k] = t_cp[k]
    saved['kd_teacher'] = dict(
        path=str(args.teacher.resolve()),
        sha256=hashlib.sha256(args.teacher.read_bytes()).hexdigest(),
        best=report['best'],
    )
    save_checkpoint(args.output, saved, report)
    print(json.dumps(dict(output=str(args.output), best=report['best']), ensure_ascii=False, indent=2), flush=True)


if __name__ == '__main__':
    main()

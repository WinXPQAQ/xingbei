"""Resumable V3.8 Macro-Pipeline Orchestrator (Stage A Directed PPO-RL -> Stage B 2-Ply ExIt -> Stage C Blind Holdout).

Runs unattended under traffic-guard-v33.py on shared H200 pods:
  - Stage A: 50-round CTDE PPO-RL from G09-v38-init focusing on Bottom-20 weak/energy heroes
    with relaxed focus KL (0.25), tight strong-hero KL anchor (G09), and 4-way league including
    morale-opponent-72h + G07-72h + self/history + handwritten-v3.
  - Stage A Gate: Independent 200-pair (400g/opp) multi-anchor Dev Gate selecting best zero-regression
    Stage A checkpoint (gracefully falling back to G09-v38-init if none beats zero-regression floor).
  - Stage B: 1-2 generations of upgraded ExIt (critical-endgame 2-ply target escape + 15% refine probe
    + high-impact stratified distillation + rotating 200-pair multi-anchor Dev Gate).
  - Stage C: Untouched Blind Holdout (seed=1980000000, 180 pairs = 360g/opp) + final v38-champion.pt export.
"""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys
import time

BOTTOM20_HEROES = (
    'priest,butterflyDancer,brave,primalArcher,starfallWitch,godEater,bard,'
    'holyArcher,magicArcher,prayer,chronicler,elfArcher,adjudicator,moonGoddess,'
    'swordEmperor,sinBishop,valkyrie,bloodWitch,curseTalisman,talismanMaster'
)
STAGE_A_GATE_SEED = 1930000000
HOLDOUT_SEED_BASE = 1980000000


def sha256_file(path):
    h = hashlib.sha256()
    with Path(path).open('rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def write_json(path, data):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + '.tmp')
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n')
    tmp.replace(path)


def run_cmd(cmd, cwd):
    print('[v38-pipe] RUN:', ' '.join(str(c) for c in cmd), flush=True)
    subprocess.run([str(c) for c in cmd], cwd=str(cwd), check=True)


def extract_gate(report_path, g09_sha, g07_sha):
    d = json.loads(Path(report_path).read_text())
    opps = d['opponents']
    vs_g09 = vs_g07 = vs_hw = None
    hw_worst = 1.0
    truncated = 0
    refine_total = 0
    refine_active = 0
    for k, m in opps.items():
        if k == 'self':
            continue
        wr = float(m['win_rate'])
        truncated += int(m.get('truncated', 0))
        r = m.get('refine') or {}
        refine_total += int(r.get('total_refine_actions', 0))
        refine_active = max(refine_active, int(r.get('active_heroes', 0)))
        if f'#{g09_sha[:8]}' in k:
            vs_g09 = wr
        elif f'#{g07_sha[:8]}' in k:
            vs_g07 = wr
        elif k == 'handwritten-v3':
            vs_hw = wr
            bh = m.get('by_hero') or {}
            if bh:
                hw_worst = min(float(v['win_rate']) for v in bh.values())
    passed = (
        truncated == 0
        and (vs_g09 is None or vs_g09 >= 0.495)
        and (vs_g07 is None or vs_g07 >= 0.515)
        and (vs_hw is None or vs_hw >= 0.785)
        and hw_worst >= 0.50
    )
    score = 0.45 * (vs_g09 or 0.5) + 0.30 * (vs_g07 or 0.5) + 0.25 * (vs_hw or 0.75)
    return dict(
        vs_g09=round(vs_g09, 4) if vs_g09 is not None else None,
        vs_g07=round(vs_g07, 4) if vs_g07 is not None else None,
        vs_hw=round(vs_hw, 4) if vs_hw is not None else None,
        hw_worst=round(hw_worst, 4),
        truncated=truncated,
        refine_total=refine_total,
        refine_active_max=refine_active,
        passed=passed,
        score=round(score, 4),
    )


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--work-dir', type=Path, required=True)
    parser.add_argument('--g09-v38-init', type=Path, required=True)
    parser.add_argument('--g07-anchor', type=Path, required=True)
    parser.add_argument('--morale-opponent', type=Path, required=True)
    parser.add_argument('--rl-rounds', type=int, default=50)
    parser.add_argument('--exit-gens', type=int, default=2)
    parser.add_argument('--shards-per-gen', type=int, default=8)
    parser.add_argument('--workers', type=int, default=48)
    parser.add_argument('--device', default='cuda')
    args = parser.parse_args()

    src_root = Path(__file__).resolve().parents[2]
    ent_dir = src_root / 'training/entity'
    work_dir = args.work_dir.resolve()
    work_dir.mkdir(parents=True, exist_ok=True)
    state_path = work_dir / 'pipeline-state.json'

    g09_init = args.g09_v38_init.resolve()
    g07_anchor = args.g07_anchor.resolve()
    morale_opp = args.morale_opponent.resolve()
    g09_sha = sha256_file(g09_init)
    g07_sha = sha256_file(g07_anchor)

    def save_state(**fields):
        cur = json.loads(state_path.read_text()) if state_path.exists() else {}
        cur.update(fields, updated_at=time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()))
        write_json(state_path, cur)

    # ==================== STAGE A: Directed Bottom-20 + Morale-Pressure PPO-RL ====================
    rl_dir = work_dir / 'stage-a-rl'
    rl_final = rl_dir / f'round-{args.rl_rounds:06d}.pt'
    save_state(phase='stage-a-rl', g09_sha=g09_sha[:12])
    if not Path(str(rl_final) + '.json').exists():
        run_cmd([
            sys.executable, ent_dir / 'run-v33.py', rl_dir,
            '--initial', g09_init,
            '--bc-anchor', g09_init,
            '--morale-opponent', morale_opp,
            '--cup-opponent', g07_anchor,
            '--mode', 'main', '--legacy-guard', '--rule-variant', 'standard',
            '--revision', 'v38-stage-a-rl',
            '--games', '256', '--workers', args.workers, '--batch', '256', '--epochs', '2',
            '--total-rounds', args.rl_rounds, '--eval-every', '10', '--eval-pairs', '100',
            '--device', args.device,
            '--actor-lr', '3e-5', '--critic-lr', '6e-5', '--lr-schedule', 'cosine', '--min-lr-ratio', '0.25',
            '--morale-schedule', '1:0.04,21:0.0',
            '--entropy-schedule', '1:0.006,26:0.003,41:0.001',
            '--bc-kl-schedule', '1:0.06', '--skill-kl-mult', '3.0', '--ordinary-kl-mult', '1.0',
            '--focus-heroes', BOTTOM20_HEROES, '--focus-hero-boost', '0.45', '--focus-kl-mult', '0.25',
            '--privileged-critic', '--belief-loss-weight', '0.12', '--critic-updates', '40',
            '--synergy-mix', '0.40',
            '--seed-base', '1770000000', '--dev-seed-base', '1870000000',
        ], src_root)

    # ==================== STAGE A INDEPENDENT GATE (200 pairs = 400g/opp) ====================
    save_state(phase='stage-a-gate')
    gate_summary_path = rl_dir / 'stage-a-gate.json'
    if gate_summary_path.exists():
        gate_summary = json.loads(gate_summary_path.read_text())
    else:
        cands = [('r50', rl_final)]
        status_file = rl_dir / 'status.json'
        if status_file.exists():
            st = json.loads(status_file.read_text())
            best_p = st.get('best_checkpoint')
            if best_p and Path(best_p).exists() and Path(best_p).resolve() != rl_final.resolve():
                cands.append(('rl_best', Path(best_p)))
        # Also test intermediate r30 if available (guards against late-round drift).
        r30 = rl_dir / 'round-000030.pt'
        if r30.exists() and all(Path(p).resolve() != r30.resolve() for _, p in cands):
            cands.append(('r30', r30))

        gate_results = {}
        for tag, cpath in cands:
            out_j = rl_dir / f'dev-gate-{tag}.json'
            if not out_j.exists():
                run_cmd([
                    sys.executable, ent_dir / 'eval_health.py',
                    '--candidate', f'unified:{cpath}',
                    '--opponents', f'unified:{g09_init}', f'unified:{g07_anchor}', 'handwritten-v3',
                    '--pairs', '200', '--seed-base', STAGE_A_GATE_SEED,
                    '--workers', args.workers, '--device', args.device,
                    '--output', out_j, '--markdown', out_j.with_suffix('.md'),
                ], src_root)
            m = extract_gate(out_j, g09_sha, g07_sha)
            gate_results[tag] = dict(path=str(cpath), sha256=sha256_file(cpath)[:12], **m)
            print(f'[v38-pipe] Stage A Gate({tag}): {gate_results[tag]}', flush=True)

        passing = [v for v in gate_results.values() if v['passed']]
        if passing:
            passing.sort(key=lambda x: x['score'], reverse=True)
            winner = passing[0]
            stage_a_out = rl_dir / 'best.pt'
            shutil.copy2(winner['path'], stage_a_out)
            selected_path = str(stage_a_out)
            selected_label = f"v38-rl#{winner['sha256'][:8]}"
        else:
            winner = None
            selected_path = str(g09_init)
            selected_label = f'g09-fallback#{g09_sha[:8]}'

        gate_summary = dict(
            candidates=gate_results,
            selected_path=selected_path,
            selected_label=selected_label,
            rl_passed=bool(passing),
        )
        write_json(gate_summary_path, gate_summary)

    stage_a_ckpt = Path(gate_summary['selected_path'])
    save_state(
        phase='stage-b-exit',
        stage_a_selected=gate_summary['selected_label'],
        stage_a_rl_passed=gate_summary['rl_passed'],
    )

    # ==================== STAGE B: 2-Ply Critical Search + Stratified ExIt (1-2 gens) ====================
    exit_dir = work_dir / 'stage-b-exit'
    run_cmd([
        sys.executable, ent_dir / 'exit_loop_72h.py',
        '--work-dir', exit_dir,
        '--initial-champion', stage_a_ckpt,
        '--anchor-checkpoint', g09_init,
        '--g07-anchor', g07_anchor,
        '--start-gen', '1',
        '--shards-per-gen', args.shards_per_gen,
        '--shard-pairs', '50',
        '--curated-fraction', '0.20',
        '--focus-heroes', BOTTOM20_HEROES,
        '--focus-fraction', '0.35',
        '--probe-refine-rate', '0.15',
        '--high-impact-boost', '2.5',
        '--samples', '16',
        '--horizon', '12',
        '--dev-pairs', '200',
        '--holdout-pairs', '180',
        '--max-generations', args.exit_gens,
        '--max-consecutive-held', '2',
        '--workers', args.workers,
        '--device', args.device,
    ], src_root)

    # ==================== STAGE C: Final Untouched Blind Holdout (1980000000) ====================
    exit_state = json.loads((exit_dir / 'state.json').read_text())
    final_cand = Path(exit_state['champion_path'])
    final_sha = sha256_file(final_cand)
    final_ckpt = work_dir / 'v38-champion.pt'
    shutil.copy2(final_cand, final_ckpt)

    save_state(phase='stage-c-holdout', champion_label=exit_state['champion_label'], champion_sha=final_sha[:12])
    final_ho_json = work_dir / 'final-holdout.json'
    if not final_ho_json.exists():
        ho_opps = ['handwritten-v3', f'unified:{g07_anchor}', f'unified:{g09_init}', 'self']
        run_cmd([
            sys.executable, ent_dir / 'eval_health.py',
            '--candidate', f'unified:{final_ckpt}',
            '--opponents', *ho_opps,
            '--pairs', '180', '--seed-base', HOLDOUT_SEED_BASE,
            '--workers', args.workers, '--device', args.device,
            '--output', final_ho_json, '--markdown', final_ho_json.with_suffix('.md'),
        ], src_root)

    final_metrics = extract_gate(final_ho_json, g09_sha, g07_sha)
    save_state(
        phase='complete',
        champion_path=str(final_ckpt),
        champion_label=exit_state['champion_label'],
        champion_sha=final_sha[:12],
        final_holdout=final_metrics,
    )
    print('[v38-pipe] COMPLETE:', json.dumps(dict(champion=exit_state['champion_label'], sha=final_sha[:12], holdout=final_metrics), indent=2), flush=True)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())

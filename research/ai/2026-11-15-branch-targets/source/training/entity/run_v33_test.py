"""Unit tests for V3.3 balanced RL runner helpers, schedules, and eval_health statistics."""
import importlib.util
from pathlib import Path
import unittest

from eval_health import summarize_match
from league import SPECIALIST_HEROES

# Load run-v33.py (hyphenated filename).
_SPEC = importlib.util.spec_from_file_location('run_v33', Path(__file__).with_name('run-v33.py'))
run_v33 = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(run_v33)


class RunV33Tests(unittest.TestCase):
    def test_piecewise_schedule_annealing(self):
        sched = run_v33.parse_schedule('1:0.25,41:0.12,81:0.05,121:0.0')
        self.assertEqual(run_v33.schedule_max(sched), 0.25)
        self.assertEqual(run_v33.schedule_value(sched, 1), 0.25)
        self.assertEqual(run_v33.schedule_value(sched, 40), 0.25)
        self.assertEqual(run_v33.schedule_value(sched, 41), 0.12)
        self.assertEqual(run_v33.schedule_value(sched, 80), 0.12)
        self.assertEqual(run_v33.schedule_value(sched, 81), 0.05)
        self.assertEqual(run_v33.schedule_value(sched, 121), 0.0)
        self.assertEqual(run_v33.schedule_value(sched, 500), 0.0)
        self.assertEqual(run_v33.schedule_value(run_v33.parse_schedule('0.02'), 10), 0.02)

    def test_seed_domains_are_strictly_disjoint(self):
        self.assertGreater(run_v33.TRAIN_SEED_BASE, 1660000000)
        self.assertGreater(run_v33.DEV_SEED_BASE, run_v33.TRAIN_SEED_BASE + 50_000_000)
        self.assertGreater(run_v33.HOLDOUT_SEED_BASE, run_v33.DEV_SEED_BASE + 50_000_000)
        run_v33.validate_seed_domains(run_v33.TRAIN_SEED_BASE, run_v33.DEV_SEED_BASE)
        with self.assertRaises(ValueError):
            run_v33.validate_seed_domains(1800000000, 1800000000)
        with self.assertRaises(ValueError):
            run_v33.validate_seed_domains(run_v33.BC_SEED_BASE, run_v33.DEV_SEED_BASE)

    def test_round_config_mix_and_weak_hero_boost(self):
        configs = run_v33.build_round_configs(
            round_number=5, games=40, revision='test-rev', rule_variant='standard',
            has_history=True, has_morale=True, has_v31=False, v31_router=None,
            mode='main', start_seed=run_v33.TRAIN_SEED_BASE, roster_offset=160,
            weak_heroes=['adjudicator', 'butterflyDancer'], weak_boost=1.0,
        )
        self.assertEqual(len(configs), 40)
        opps = {c['opponent'] for c in configs}
        self.assertEqual(opps, {'self', 'model:history', 'model:morale', 'handwritten-v3'})
        for cfg in configs:
            self.assertEqual(len(set(cfg['heroIds'])), 6)
            self.assertTrue(cfg['mixedSeatsV3'])
            self.assertEqual(cfg['decisionMode'], 'hierarchical-v3')
            learner_seats = [s for s, p in enumerate(cfg['seatPolicies']) if p == 'model']
            self.assertTrue(any(cfg['heroIds'][s] in ('adjudicator', 'butterflyDancer') for s in learner_seats),
                            'Weak hero boost must place boosted hero on a learner seat')
            if cfg['opponent'] == 'self':
                self.assertEqual(cfg['seatPolicies'], ['model'] * 6)
            else:
                self.assertEqual(cfg['seatPolicies'].count('model'), 3)

        # Morale-pressure mode without v31 or history must still emit exact requested game count.
        morale_cfgs = run_v33.build_round_configs(
            round_number=1, games=192, revision='test-rev', rule_variant='morale-only-v1',
            has_history=False, has_morale=False, has_v31=False, v31_router=None,
            mode='morale-pressure', start_seed=run_v33.TRAIN_SEED_BASE,
        )
        self.assertEqual(len(morale_cfgs), 192)

    def test_pruning_archives_reports_without_orphan_completion_markers(self):
        import json, tempfile
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for r in range(1, 9):
                pt = root / f'round-{r:06d}.pt'
                pt.write_bytes(b'stub')
                Path(str(pt) + '.json').write_text(json.dumps(dict(round=r, history_delta=dict(opponent='init.pt', games=4, wins=2))))
            run_v33.prune_old_checkpoints(root, current_round=8, best_round=2, keep_recent=5, keep_every=10)
            # Round 1 & 3 pruned -> moved to reports/; round 2 kept (best); rounds 4..8 kept (recent).
            for pruned in (1, 3):
                self.assertFalse((root / f'round-{pruned:06d}.pt').exists())
                self.assertFalse((root / f'round-{pruned:06d}.pt.json').exists())
                self.assertTrue((root / 'reports' / f'round-{pruned:06d}.json').exists())
            self.assertTrue((root / 'round-000002.pt').exists())
            # Rebuilt league results must still sum all 8 rounds (32 games, 16 wins) idempotently.
            league = run_v33.rebuild_league_results(root)
            self.assertEqual(league['init.pt'], dict(games=32, wins=16))

    def test_eval_health_unilateral_truncation_ci_matches_win_rate(self):
        def mk_cfg(team, heroes):
            return dict(
                heroIds=heroes,
                candidateTeam=team,
                candidateSeats=[0, 3, 4] if team == 'red' else [1, 2, 5],
            )
        heroes = list(SPECIALIST_HEROES[:6])
        def mk_res(winner, truncated=False):
            return dict(
                terminated=not truncated,
                truncated=truncated,
                winner=winner,
                inabilityForfeits=[],
                publicBehavior=dict(teams=dict(red=dict(end=dict(cups=5)), blue=dict(end=dict(cups=2)))),
                heroBehavior={},
            )
        # 10 pairs 0/2, 20 pairs 1/2, 10 pairs 1/1 (unilateral truncation) -> 30/70 = 0.4286, tight CI.
        configs, results = [], []
        for _ in range(10):
            configs.extend([mk_cfg('red', heroes), mk_cfg('blue', heroes)])
            results.extend([mk_res('blue'), mk_res('red')])
        for _ in range(20):
            configs.extend([mk_cfg('red', heroes), mk_cfg('blue', heroes)])
            results.extend([mk_res('red'), mk_res('red')])
        for _ in range(10):
            configs.extend([mk_cfg('red', heroes), mk_cfg('blue', heroes)])
            results.extend([mk_res('red'), mk_res(None, truncated=True)])
        for i, cfg in enumerate(configs):
            cfg["seed"] = i // 2
        summary = summarize_match(results, configs)
        self.assertEqual(summary['completed'], 70)
        self.assertEqual(summary['truncated'], 10)
        self.assertAlmostEqual(summary['win_rate'], 30 / 70, places=4)
        lo, hi = summary['paired_seed_interval95']
        self.assertLessEqual(lo, summary['win_rate'])
        self.assertGreaterEqual(hi, summary['win_rate'])
        self.assertGreater(lo, 0.25)
        self.assertLess(hi, 0.62)


if __name__ == '__main__':
    unittest.main()

"""Unit tests for V3.6 Team Belief-Guided Search and KL-Anchored Expert Iteration distillation."""
import sys
from pathlib import Path
import unittest

import torch

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from distill_search import distill  # noqa: E402
from exit_loop import decide_promotion, seed_for_gen_shard  # noqa: E402
from model import EntityPolicy, Vocabulary  # noqa: E402
from search_v36 import build_harvest_configs, make_rollout_config, paired_delta_ci95, select_search_choice  # noqa: E402
from v34_model_test import make_v34_obs  # noqa: E402


class SearchV36Test(unittest.TestCase):
    def test_select_search_choice_crn_ttest_and_margin(self):
        # Clear +1.0 advantage across 10 shared seeds overrides greedy (0 -> 1).
        vals_strong = {
            0: {k: -1.0 if k < 8 else 1.0 for k in range(10)},
            1: {k: 1.0 for k in range(10)},
        }
        chosen, info = select_search_choice([0, 1], 0, vals_strong, margin=0.10, z=1.65)
        self.assertEqual(chosen, 1)
        self.assertTrue(info['overridden'])
        self.assertGreater(info['q_diff'], 1.0)

        # Noisy small edge below t-critical stays on greedy.
        vals_noisy = {
            0: {k: 1.0 if k % 2 == 0 else -1.0 for k in range(8)},
            1: {k: 1.0 if k % 2 == 0 else (-1.0 if k != 1 else 1.0) for k in range(8)},
        }
        chosen2, info2 = select_search_choice([0, 1], 0, vals_noisy, margin=0.10, z=1.65)
        self.assertEqual(chosen2, 0)
        self.assertFalse(info2['overridden'])

        # Below margin stays on greedy even if z=0.
        vals_small = {0: {k: 0.0 for k in range(8)}, 1: {k: 0.05 for k in range(8)}}
        chosen3, info3 = select_search_choice([0, 1], 0, vals_small, margin=0.10, z=0.0)
        self.assertEqual(chosen3, 0)
        self.assertTrue(info3['confirmed'])
        self.assertEqual(info3['q_diff'], 0.0)

        # Missing greedy baseline must NEVER override and must NOT mark confirmed.
        vals_missing_greedy = {0: {}, 1: {k: 1.0 for k in range(8)}}
        chosen4, info4 = select_search_choice([0, 1], 0, vals_missing_greedy, margin=0.10, z=1.65)
        self.assertEqual(chosen4, 0)
        self.assertFalse(info4['overridden'])
        self.assertFalse(info4['confirmed'])

        # Challenger outperforms greedy by +0.08 (< margin=0.10, > 0.05): NOT overridden, NOT confirmed!
        vals_unconfirmed = {0: {k: 0.0 for k in range(8)}, 1: {k: 0.08 for k in range(8)}}
        chosen5, info5 = select_search_choice([0, 1], 0, vals_unconfirmed, margin=0.10, z=1.65)
        self.assertEqual(chosen5, 0)
        self.assertFalse(info5['overridden'])
        self.assertFalse(info5['confirmed'])

        # Greedy clearly dominates challenger -> confirmed=True and positive q_diff.
        vals_dom = {0: {k: 0.6 for k in range(8)}, 1: {k: -0.2 for k in range(8)}}
        chosen6, info6 = select_search_choice([0, 1], 0, vals_dom, margin=0.10, z=1.65)
        self.assertEqual(chosen6, 0)
        self.assertTrue(info6['confirmed'])
        self.assertAlmostEqual(info6['q_diff'], 0.8, places=4)

        # Bonferroni adjustment makes multi-challenger threshold stricter than 1-challenger threshold.
        # diffs = [+2,+2,+2,0,-2,+2,+2,0] -> mean=1.0, se=0.5345, t=1.871:
        # passes 1-challenger critical(1.50, 8), blocked by 4-challenger Bonferroni threshold.
        vals_border = {
            0: {0: -1.0, 1: -1.0, 2: -1.0, 3: 1.0, 4: 1.0, 5: -1.0, 6: -1.0, 7: 1.0},
            1: {0: 1.0, 1: 1.0, 2: 1.0, 3: 1.0, 4: -1.0, 5: 1.0, 6: 1.0, 7: 1.0},
            2: {k: -1.0 for k in range(8)},
            3: {k: -1.0 for k in range(8)},
            4: {k: -1.0 for k in range(8)},
        }
        c_one, _ = select_search_choice([0, 1], 0, vals_border, margin=0.10, z=1.50)
        c_many, _ = select_search_choice([0, 1, 2, 3, 4], 0, vals_border, margin=0.10, z=1.50)
        self.assertEqual(c_one, 1)
        self.assertEqual(c_many, 0)

    def test_make_rollout_config_strips_opponent_policies_and_privileged_flags(self):
        real_cfg = dict(
            seed=1980000000,
            heroIds=['sage', 'adventurer', 'greedyGirl', 'bloodWitch', 'plagueMage', 'slothGirl'],
            start=0,
            revision='v3.6-search',
            ruleVariant='standard',
            decisionMode='hierarchical-v3',
            mixedSeatsV3=True,
            menuVersion='hero-menus-v3.3',
            seatPolicies=['model', 'model:opp', 'handwritten-v3', 'model', 'model', 'model:opp'],
            seatTransformPolicies={'1': {'lawgiver': 'model:opp'}},
            branch={'seats': [0, 3, 4], 'expand': True},
            privilegedCritic=True,
            trackPublicHands=True,
            returnChoices=True,
            allSeatsV3=True,
            handwrittenComparison=True,
            focusSeat=0,
            focusForm='lawgiver',
        )
        rc = make_rollout_config(real_cfg, [{'playerId': 0, 'type': 'action', 'index': 0}], 0, 777, {'1': [1.0] * 25})
        self.assertEqual(rc['seatPolicies'], ['model'] * 6)
        self.assertNotIn('seatTransformPolicies', rc)
        self.assertNotIn('branch', rc)
        self.assertNotIn('privilegedCritic', rc)
        self.assertNotIn('trackPublicHands', rc)
        self.assertNotIn('returnChoices', rc)
        self.assertNotIn('allSeatsV3', rc)
        self.assertNotIn('handwrittenComparison', rc)
        self.assertNotIn('focusSeat', rc)
        self.assertNotIn('focusForm', rc)
        self.assertTrue(rc['resample']['strictPublic'])
        self.assertTrue(rc['enablePublicFaceMemory'])
        self.assertEqual(rc['resample']['seat'], 0)
        self.assertEqual(rc['resample']['seed'], 777)
        self.assertIn('1', rc['resample']['weights'])
        self.assertNotIn('rolloutHorizon', rc)
        rc_h = make_rollout_config(real_cfg, [{'playerId': 0, 'type': 'action', 'index': 0}], 0, 777, {'1': [1.0] * 25}, rollout_horizon=6, rollout_value_mode='priv')
        self.assertEqual(rc_h['rolloutHorizon'], 6)
        self.assertEqual(rc_h['rolloutValueMode'], 'priv')

    def test_paired_delta_ci95(self):
        configs = [
            {'seed': 100, 'candidateTeam': 'red'},
            {'seed': 100, 'candidateTeam': 'blue'},
            {'seed': 101, 'candidateTeam': 'red'},
            {'seed': 101, 'candidateTeam': 'blue'},
        ]
        plain = [
            {'terminated': True, 'truncated': False, 'winner': 'red'},
            {'terminated': True, 'truncated': False, 'winner': 'red'},
            {'terminated': True, 'truncated': False, 'winner': 'blue'},
            {'terminated': True, 'truncated': False, 'winner': 'red'},
        ]  # plain wins: seed100=1/2 (0.5), seed101=0/2 (0.0)
        search = [
            {'terminated': True, 'truncated': False, 'winner': 'red'},
            {'terminated': True, 'truncated': False, 'winner': 'blue'},
            {'terminated': True, 'truncated': False, 'winner': 'red'},
            {'terminated': True, 'truncated': False, 'winner': 'blue'},
        ]  # search wins: seed100=2/2 (1.0), seed101=2/2 (1.0)
        mean_d, ci = paired_delta_ci95(search, plain, configs)
        self.assertAlmostEqual(mean_d, 0.75, places=3)
        self.assertGreaterEqual(ci[0], 0.5)
        self.assertLessEqual(ci[1], 1.0)

        # Truncated single-side completion must NOT pair mismatched teams under the same seed!
        bad_search = [
            {'terminated': True, 'truncated': False, 'winner': 'red'},
            {'terminated': False, 'truncated': True, 'winner': None},
        ]
        bad_plain = [
            {'terminated': False, 'truncated': True, 'winner': None},
            {'terminated': True, 'truncated': False, 'winner': 'red'},
        ]
        m0, ci0 = paired_delta_ci95(bad_search, bad_plain, configs[:2])
        self.assertEqual(m0, 0.0)
        self.assertEqual(ci0, [0.0, 0.0])

    def test_distill_improves_target_ce_bounds_kl_and_preserves_belief_and_critic(self):
        torch.manual_seed(42)
        obs_list = [make_v34_obs(hero='sage' if i % 2 == 0 else 'bloodWitch', families=[0, 2, 4]) for i in range(12)]
        vocab = Vocabulary.fit(obs_list)
        model = EntityPolicy(len(vocab.symbols), width=32, layers=1, v34=True, v36_ctde=True)

        belief_before = {k: v.detach().clone() for k, v in model.v36_belief_head.named_parameters()}
        critic_before = {k: v.detach().clone() for k, v in model.critic.named_parameters()}

        targets = [
            dict(
                observation=obs_list[i],
                choice=1 if i % 2 == 0 else 2,
                greedy=0,
                is_override=True,
                q_diff=0.4,
                game_seed=1000 + i,
            )
            for i in range(12)
        ]
        anchor_games = [(i, [obs_list[i]]) for i in range(12)]
        report = distill(
            model, vocab, targets, anchor_games,
            steps=40, batch_size=8, anchor_batch=8, lr=5e-3,
            anchor_kl_weight=0.5, belief_kl_weight=0.5, max_anchor_kl=0.5, eval_every=20, device='cpu',
        )
        self.assertLess(report['best']['val_ce'], report['before']['val_ce'])
        self.assertLessEqual(report['best']['val_anchor_kl'], 0.5)
        self.assertIsNotNone(report['best']['val_belief_mse'])
        self.assertGreater(report['train_anchor_observations'], 0)
        self.assertGreater(report['val_anchor_observations'], 0)
        for k, prev in belief_before.items():
            self.assertTrue(torch.equal(prev, dict(model.v36_belief_head.named_parameters())[k]))
        for k, prev in critic_before.items():
            self.assertTrue(torch.equal(prev, dict(model.critic.named_parameters())[k]))

    def test_harvest_curated_fraction_and_exit_loop_promotion_gate(self):
        cfgs = build_harvest_configs(8, 1412000000, 'test', synergy_fraction=0.5, curated_fraction=0.25)
        self.assertEqual(len(cfgs), 16)
        # First 2 pairs (4 configs) should be curated synergy trios vs ECON_TRIO (adventurer/greedyGirl/slothGirl).
        for c in cfgs[:4]:
            self.assertTrue({'adventurer', 'greedyGirl', 'slothGirl'}.issubset(set(c['heroIds'])))
        # Disjoint seeds across generations & shards.
        seeds = {seed_for_gen_shard(g, s) for g in range(2, 10) for s in range(6)}
        self.assertEqual(len(seeds), 48)

        # Promotion gate enforces zero regression and selects highest composite passing candidate.
        champ_dev = dict(ext_avg=0.640, top3_mean=0.720, below50=0, worst_hero=0.55)
        cands = dict(
            regressed=dict(vs_champ=0.480, ext_avg=0.660, below50=0, worst_hero=0.56),
            weak_hero=dict(vs_champ=0.530, ext_avg=0.660, below50=1, worst_hero=0.48),
            good_a=dict(vs_champ=0.510, ext_avg=0.648, below50=0, worst_hero=0.54),
            good_b=dict(vs_champ=0.525, ext_avg=0.652, below50=0, worst_hero=0.55),
        )
        tag, m, _ = decide_promotion(cands, champ_dev)
        self.assertEqual(tag, 'good_b')
        self.assertEqual(m['vs_champ'], 0.525)

        # Reject all if none improves over champion.
        flat = dict(flat=dict(vs_champ=0.502, ext_avg=0.641, below50=0, worst_hero=0.55))
        tag2, _, _ = decide_promotion(flat, champ_dev)
        self.assertIsNone(tag2)


if __name__ == '__main__':
    unittest.main()

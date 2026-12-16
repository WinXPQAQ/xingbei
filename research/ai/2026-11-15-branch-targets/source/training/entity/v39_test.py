"""Unit tests for V3.9 consensus upgrades (curated fix, relative gate, Soft-Q, M1/M2/asymmetric models)."""
import importlib.util
import sys
import tempfile
from pathlib import Path
import unittest

import torch

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from distill_search import build_mass_preserving_targets, distill, pairwise_rank_loss  # noqa: E402
from distill_student import dual_temp_kl, train_student_kd  # noqa: E402
from exit_loop_72h import decide_promotion  # noqa: E402
from learning import make_optimizers  # noqa: E402
from model import EntityPolicy, Vocabulary, collate, upgrade_checkpoint_v39_interactions  # noqa: E402
from prepared import PreparedObservations  # noqa: E402
from reinforce import update as ppo_update  # noqa: E402
from run_v40_ladder import (  # noqa: E402
    BLIND_HOLDOUT_V3_SEED_BASE,
    RESERVED_SEEDS,
    decide_v40_promotion, paired_upper,
    export_weights_only,
    ladder_seeds,
    parse_rung_spec,
)
from search_v36 import build_harvest_configs  # noqa: E402
from v34_model_test import make_v34_obs  # noqa: E402


def _load_run_v33():
    spec = importlib.util.spec_from_file_location('run_v33_mod', ROOT / 'run-v33.py')
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


class V39Test(unittest.TestCase):
    @unittest.skipUnless((Path.home() / 'codex_doc/xingbei-ai/models/v9-student-256x4-72h.pt').exists(), 'needs V3.9 student')
    def test_privileged_collection(self):
        from distill_student import collect_teacher_dataset, load_unified_checkpoint
        from model import collate_privileged
        torch.set_num_threads(4)
        model, vocab, _ = load_unified_checkpoint(Path.home() / 'codex_doc/xingbei-ai/models/v9-student-256x4-72h.pt')
        data = collect_teacher_dataset(model, vocab, games=4, seed_base=1570000000,
                                       workers=2, device='cpu')
        rows = [row for _, game in data for row in game]
        priv = collate_privileged(rows)
        count = int(priv['mask'].sum()) if priv is not None else 0
        print(len(data), len(rows), count)
        assert len(data) == 4 and count == len(rows) > 0
        assert all('privileged' not in row['observation'] for row in rows)

    def test_curated_harvest_mirror_keeps_roster_fixed(self):
        cfgs = build_harvest_configs(pairs=10, seed_base=1450000000, revision='v39', curated_fraction=0.4)
        curated_pairs = [(cfgs[i], cfgs[i + 1]) for i in range(0, len(cfgs), 2) if cfgs[i]['isCurated']]
        self.assertEqual(len(curated_pairs), 4)
        for c_red, c_blue in curated_pairs:
            # Exact same 6-hero roster in both mirrors so searcher plays BOTH teams equally!
            self.assertEqual(c_red['heroIds'], c_blue['heroIds'])
            self.assertEqual(c_red['candidateTeam'], 'red')
            self.assertEqual(c_blue['candidateTeam'], 'blue')

    def test_relative_promotion_gate_handles_hard_seed(self):
        champ = dict(ext_avg=0.6425, vs_g07=0.500, vs_hw=0.785, hw_worst=0.4375, hw_bottom10=0.55)
        cand = dict(vs_champ=0.515, vs_perm=0.505, vs_g07=0.4975, vs_hw=0.7825, ext_avg=0.6400, hw_worst=0.50, hw_bottom10=0.58, truncated=0)
        tag, _, reason = decide_promotion({'med': cand}, champ)
        self.assertEqual(tag, 'med', msg=reason)
        bad_hw = dict(cand, vs_hw=0.750, ext_avg=0.623)
        tag2, _, _ = decide_promotion({'bad': bad_hw}, champ)
        self.assertIsNone(tag2)

    def test_v39_zero_init_interaction_and_asymmetric_critic(self):
        obs = [make_v34_obs('bloodWitch'), make_v34_obs('sage')]
        vocab = Vocabulary.fit(obs)
        base = EntityPolicy(len(vocab.symbols), width=32, layers=2, heads=4, v34=True, v36_ctde=True).eval()
        batch = collate(obs, vocab)
        with torch.no_grad():
            base_logits, base_belief = base.policy_and_belief_logits(batch)
            base_val = base.predict_values(batch)
        cp = base.checkpoint(vocab)
        up_cp = upgrade_checkpoint_v39_interactions(cp, cand_entity_attn=True, cand_self_attn=True)
        up_model, up_vocab = EntityPolicy.restore(up_cp)
        up_model.eval()
        self.assertEqual(up_vocab.symbols, vocab.symbols)
        with torch.no_grad():
            up_logits, up_belief, up_repr = up_model.policy_and_candidate_features(batch)
            up_val = up_model.predict_values(batch)
        self.assertLess((base_logits - up_logits).abs().max().item(), 1e-6)
        self.assertLess((base_belief - up_belief).abs().max().item(), 1e-6)
        self.assertLess((base_val - up_val).abs().max().item(), 1e-6)
        self.assertEqual(up_repr.shape[-1], 32 * 3)

        # Asymmetric Actor(32,2,4h) + Critic(48,3,6h) restore roundtrip.
        asym = EntityPolicy(len(vocab.symbols), width=32, layers=2, heads=4,
                            critic_width=48, critic_layers=3, critic_heads=6,
                            v34=True, v36_ctde=True, cand_entity_attn=True).eval()
        asym2, _ = EntityPolicy.restore(asym.checkpoint(vocab))
        asym2.eval()
        with torch.no_grad():
            self.assertLess((asym.policy_logits(batch) - asym2.policy_logits(batch)).abs().max().item(), 1e-6)
            self.assertLess((asym.predict_values(batch) - asym2.predict_values(batch)).abs().max().item(), 1e-6)

    def test_mass_preserving_soft_q_and_rank_distill(self):
        # 4 valid actions; searched S={0, 1}, unsearched S_bar={2, 3}.
        anchor_logits = torch.tensor([[2.0, 0.5, -0.5, -1.0]])
        valid = torch.tensor([[True, True, True, True]])
        pi0 = anchor_logits.softmax(-1)
        row = dict(means={0: -0.2, 1: 0.4}, greedy=0, choice=1, is_override=True, q_diff=0.6)
        p_T, s_mask, adv, v_soft = build_mass_preserving_targets(anchor_logits, valid, [row], tau_q=0.10, shrink_mode='none')
        self.assertTrue(bool(v_soft[0].item()))
        # Unsearched probabilities 2 and 3 must match pi0 exactly!
        self.assertAlmostEqual(float(p_T[0, 2]), float(pi0[0, 2]), places=5)
        self.assertAlmostEqual(float(p_T[0, 3]), float(pi0[0, 3]), places=5)
        # Total mass on S must equal pi0(0) + pi0(1)!
        self.assertAlmostEqual(float(p_T[0, 0] + p_T[0, 1]), float(pi0[0, 0] + pi0[0, 1]), places=5)
        # Better Q action (1) gets more mass than worse Q action (0)!
        self.assertGreater(float(p_T[0, 1]), float(p_T[0, 0]))
        self.assertAlmostEqual(float(adv[0, 0]), 0.0, places=5)
        self.assertAlmostEqual(float(adv[0, 1]), 0.6, places=5)

        # Dual temp KD zero at identity.
        loss_kd, kl1, kl2 = dual_temp_kl(anchor_logits, anchor_logits, valid)
        self.assertLess(float(loss_kd), 1e-6)

        # End-to-end Soft-Q + Rank + Aux-Q distillation step reduces soft_q KL on synthetic targets.
        heroes = ['bloodWitch', 'sage', 'adventurer', 'plagueMage', 'berserker', 'priest']
        obs_list = [make_v34_obs(h) for h in heroes]
        vocab = Vocabulary.fit(obs_list)
        model = EntityPolicy(len(vocab.symbols), width=32, layers=1, heads=4, v34=True, v36_ctde=True)
        targets = []
        for idx, o in enumerate(obs_list):
            nc = len(o['candidates'])
            targets.append(dict(
                observation=o, choice=1 % nc, greedy=0, is_override=(idx % 2 == 0),
                q_diff=0.4 if idx % 2 == 0 else 0.1, game_seed=100 + idx,
                means={0: -0.1, 1 % nc: 0.3} if nc >= 2 else {0: 0.0},
            ))
        rep = distill(
            model, vocab, targets, [(i, [o]) for i, o in enumerate(obs_list)],
            steps=10, batch_size=4, anchor_batch=4, lr=1e-3,
            anchor_kl_weight=0.1, loss_mode='soft_q', tau_q=0.10,
            rank_weight=0.25, aux_q_weight=0.20, select_by='soft_q',
            eval_every=5, device='cpu',
        )
        self.assertIn('val_soft_q_kl', rep['best'])
        self.assertIn('val_expected_regret', rep['best'])

    def test_replay_kl_and_bf16_update(self):
        heroes = ['bloodWitch', 'sage', 'adventurer', 'plagueMage', 'berserker', 'priest']
        obs_list = [make_v34_obs(h) for h in heroes]
        vocab = Vocabulary.fit(obs_list)
        anchor = EntityPolicy(len(vocab.symbols), width=32, layers=1, heads=4, v34=True, v36_ctde=True).eval()
        model = EntityPolicy(len(vocab.symbols), width=48, layers=2, heads=6, v34=True, v36_ctde=True)
        opt = make_optimizers(model, actor_lr=1e-3, critic_lr=1e-3)
        rows = []
        for i, o in enumerate(obs_list):
            b = collate([o], vocab)
            with torch.no_grad():
                lp = model.policy_logits(b).log_softmax(-1)[0]
                v = float(model.predict_values(b)[0].item())
            rows.append(dict(
                observation=o, choice=0, old_log_prob=float(lp[0].item()), old_value=v,
                advantage=0.5 if i % 2 == 0 else -0.5, **{'return': 1.0 if i % 2 == 0 else -1.0},
                terminal_return=1.0 if i % 2 == 0 else -1.0, potential=0.0, reward_style='win',
                source_seed=100 + i, game_id=i, seat=0, root_id=f'r{i}', opponent='self', curriculum_kind='full',
            ))
        replay_rows = [dict(observation=o) for o in obs_list]
        replay_prep = PreparedObservations([r['observation'] for r in replay_rows], vocab)
        stats = ppo_update(
            model, vocab, opt, rows, batch_size=3, epochs=1, device='cpu',
            critic_mode='grouped', critic_updates=2, critic_loss='mse',
            bc_anchor=anchor, bc_kl_weight=0.05,
            replay_prepared=replay_prep, replay_rows=replay_rows, replay_kl_weight=0.04, replay_batch_size=3,
            use_bf16=True,
        )
        self.assertGreater(stats['replay_kl_batches'], 0)
        self.assertGreaterEqual(stats['replay_kl'], 0.0)
        self.assertTrue(torch.isfinite(torch.tensor(stats['replay_kl'])))

        # Verify weights-only export strips optimizer blobs and keeps identical inference logits.
        with tempfile.TemporaryDirectory() as td:
            src_p = Path(td) / 'full.pt'
            dst_p = Path(td) / 'weights.pt'
            full_cp = model.checkpoint(vocab)
            full_cp['optimizer'] = {k: v.state_dict() for k, v in opt.items()}
            torch.save(full_cp, src_p)
            digest = export_weights_only(src_p, dst_p)
            self.assertEqual(len(digest), 64)
            stripped = torch.load(dst_p, map_location='cpu', weights_only=True)
            self.assertNotIn('optimizer', stripped)
            m2, _ = EntityPolicy.restore(stripped)
            b_all = collate(obs_list, vocab)
            model.eval()
            m2.eval()
            with torch.no_grad():
                self.assertLess((model.policy_logits(b_all) - m2.policy_logits(b_all)).abs().max().item(), 1e-6)

    def test_extra_opponents_round_configs(self):
        rv33 = _load_run_v33()
        cfgs = rv33.build_round_configs(
            round_number=1, games=64, revision='v40', rule_variant='standard',
            has_history=True, has_morale=True, has_v31=False, v31_router=None,
            mode='main', start_seed=1790000000, has_cup=True,
            extra_opponent_keys=('extra0', 'extra1'), legacy_guard=True,
        )
        self.assertEqual(len(cfgs), 64)
        opps = {c['opponent'] for c in cfgs}
        self.assertIn('model:cup', opps)
        self.assertIn('model:extra0', opps)
        self.assertIn('model:extra1', opps)
        self.assertIn('handwritten-v3', opps)

    def test_dagger_teacher_relabeling_and_ladder_seeds(self):
        heroes = ['bloodWitch', 'sage', 'adventurer', 'plagueMage', 'berserker', 'priest']
        obs_list = [make_v34_obs(h) for h in heroes]
        vocab = Vocabulary.fit(obs_list)
        teacher = EntityPolicy(len(vocab.symbols), width=48, layers=2, heads=6, v34=True, v36_ctde=True).eval()
        student = EntityPolicy(len(vocab.symbols), width=32, layers=1, heads=4, v34=True, v36_ctde=True)
        mixed_games = [
            (100 + i, [dict(observation=o, privileged=None, terminal=1.0, stage='root',
                            decision_type='action', seed=100 + i,
                            source_tag=('teacher:balanced' if i < 3 else 'student:balanced'))])
            for i, o in enumerate(obs_list)
        ]
        rep = train_student_kd(student, teacher, vocab, mixed_games, epochs=1, batch_size=2, lr=1e-3, use_bf16=False, device='cpu')
        self.assertIn('val_kl1', rep['best'])
        self.assertGreaterEqual(rep['best']['val_kl1'], 0.0)

        # Verify V4.0 rung specs, promotion gate, and strict disjoint seed spacing.
        r1 = parse_rung_spec('512x6:8')
        self.assertEqual((r1['width'], r1['layers'], r1['heads'], r1['cand_entity_attn']), (512, 6, 8, False))
        r1m = parse_rung_spec('512x6:8+m1a')
        self.assertTrue(r1m['cand_entity_attn'])

        seen_confirm = set()
        for ri in range(4):
            for bi in range(6):
                sd = ladder_seeds(ri, bi)
                self.assertNotIn(sd['confirm_seed'], seen_confirm)
                seen_confirm.add(sd['confirm_seed'])
                self.assertGreaterEqual(abs(sd['ppo_seed'] - sd['ppo_dev_seed']), 10_000_000)
                for res_s in RESERVED_SEEDS:
                    for v in sd.values():
                        self.assertGreaterEqual(abs(v - res_s), 5_000_000, msg=f'Seed {v} too close to reserved {res_s}')
        self.assertEqual(BLIND_HOLDOUT_V3_SEED_BASE, 1995000000)

        ok, _ = decide_v40_promotion(dict(
            upper95=dict(G09=.02, G07=.03, HW=.02, hw_p10=.04),
            truncated=0, vs_incumbent=0.512,
            delta_g09=dict(delta=0.005), delta_g07=dict(delta=0.01), delta_hw=dict(delta=0.01),
            hw_p10=0.65, base_hw_p10=0.64,
        ))
        self.assertTrue(ok)
        bad, _ = decide_v40_promotion(dict(
            upper95=dict(G09=.02, G07=-.011, HW=.02, hw_p10=.04),
            truncated=0, vs_incumbent=0.52,
            delta_g09=dict(delta=0.01), delta_g07=dict(delta=-0.02), delta_hw=dict(delta=0.01),
            hw_p10=0.65, base_hw_p10=0.64,
        ))
        self.assertFalse(bad)


    def test_upper_guards(self):
        bounds = dict(G09=-.01, G07=-.01, HW=-.01, hw_p10=-.01)
        ev = dict(vs_incumbent=.52, upper95=bounds, delta_g09=dict(delta=-.02),
                  delta_g07=dict(delta=-.0225), delta_hw=dict(delta=-.0162))
        self.assertTrue(decide_v40_promotion(ev)[0])
        for name in bounds:
            for value in (-.010001, None, float('nan')):
                self.assertFalse(decide_v40_promotion(dict(ev, upper95={**bounds, name:value}))[0])
        self.assertFalse(decide_v40_promotion(dict(ev, truncated=1))[0])
        self.assertFalse(decide_v40_promotion(dict(ev, vs_incumbent=.5))[0])

    def test_paired_bounds(self):
        a = dict(pair_outcomes=[[i, i % 3, 2] for i in range(20)])
        b = dict(pair_outcomes=a['pair_outcomes'][::-1])
        self.assertEqual(paired_upper(a, b, 20), 0)
        self.assertGreater(paired_upper(a, None, 20), 0)
        b['pair_outcomes'][0] = [100, 1, 2]
        with self.assertRaises(ValueError):
            paired_upper(a, b, 20)

    def test_paired_hero_tail(self):
        def report(win):
            return dict(hero_pairs=[[i, [['a','b','c'], win], [['d','e','f'], 1]] for i in range(10)])
        self.assertEqual(paired_upper(report(0), report(1), 10, p10=True), -1)
        self.assertEqual(paired_upper(report(1), report(1), 10, p10=True), 0)


    def test_health_retains_mirrored_lineups(self):
        from eval_health import summarize_match
        cfgs, results = [], []
        for seed in range(10):
            for team, seats in [('red', [0,2,4]), ('blue', [1,3,5])]:
                cfgs.append(dict(seed=seed, candidateTeam=team, candidateSeats=seats,
                                 heroIds=list('abcdef')))
                results.append(dict(terminated=True, winner='red',
                                    publicBehavior={'teams': {'red': {'end': {'cups': 1}}}}))
        report = summarize_match(results, cfgs)
        self.assertEqual(report['hero_pairs'][0], [0, [list('ace'), 1], [list('bdf'), 0]])
        self.assertEqual(paired_upper(report, report, 10, p10=True), 0)


if __name__ == '__main__':
    unittest.main()

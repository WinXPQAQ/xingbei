"""Unit tests for V3.4 entity-v3.4 roster-attention architecture, forward KL anchor, and archetypes."""
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import unittest

import torch

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from archetypes import ALL_HEROES, ARCHETYPES, synergy_roster, synergy_roster_for_hero  # noqa: E402
from expand_vocab import expand_checkpoint_vocab  # noqa: E402
from learning import make_optimizers, parameter_groups  # noqa: E402
from model import ACTION_FAMILY_OTHER, EntityPolicy, SCHEMA, Vocabulary, collate, collate_prepared, prepare_observation  # noqa: E402
from reinforce import update  # noqa: E402

_RUN_V33_SPEC = importlib.util.spec_from_file_location('run_v33_mod', ROOT / 'run-v33.py')
run_v33 = importlib.util.module_from_spec(_RUN_V33_SPEC)
_RUN_V33_SPEC.loader.exec_module(run_v33)


def make_v34_obs(hero='bloodWitch', form=None, roster=None, teams=None, families=None, num_actions=3):
    roster = roster or [hero, 'adventurer', 'greedyGirl', 'plagueMage', 'sage', 'slothGirl']
    teams = teams or [0, 1, 1, 0, 0, 1]
    families = families if families is not None else ([0, 2, 4] if num_actions == 3 else [0] * num_actions)
    entities = [
        dict(kind='player', categorical=dict(seat=s, hero=roster[s], team='own' if teams[s] == 0 else 'enemy'),
             numbers=dict(hand=4, handLimit=6, gem=1 if s == 0 else 0, crystal=0, effectiveToughness=3),
             refs={})
        for s in range(6)
    ]
    entities.append(dict(kind='question', categorical=dict(type='action', stage='root', skill=None), numbers={}, refs=dict(actor=[0])))
    candidates = [
        dict(kind='candidate', categorical=dict(type=['play', 'refine', 'heroSkill'][i % 3]),
             numbers=dict(candMissingMatch=0.6 if i == 0 else 0.0, candRelayMatch=0.5 if i == 0 else 0.0),
             refs=dict(targets=[1 if i == 0 else 2]))
        for i in range(num_actions)
    ]
    return dict(
        schema=SCHEMA,
        question=6,
        entities=entities,
        candidates=candidates,
        v3=dict(
            hero=hero,
            form=form,
            ordinary=[f in (0, 1) for f in families],
            roster=roster,
            teams=teams,
            actionFamily=families,
        ),
    )


class V34ArchitectureTest(unittest.TestCase):
    def setUp(self):
        torch.manual_seed(42)
        self.obs1 = make_v34_obs(hero='bloodWitch', form='bleeding', num_actions=3)
        self.obs2 = make_v34_obs(
            hero='magicArcher',
            form=None,
            roster=['magicArcher', 'adventurer', 'slothGirl', 'guardianAngel', 'berserker', 'greedyGirl'],
            teams=[0, 1, 1, 0, 0, 1],
            families=[0, 1, 2, 3, 4],
            num_actions=5,
        )
        self.vocab = Vocabulary.fit([self.obs1, self.obs2])
        self.model = EntityPolicy(len(self.vocab.symbols), width=32, layers=2, value_scale=1.55, v34=True)

    def test_parameter_groups_partition_all_params_without_overlap(self):
        groups = parameter_groups(self.model)
        actor_ids = {id(p) for p in groups['actor']}
        critic_ids = {id(p) for p in groups['critic']}
        all_ids = {id(p) for p in self.model.parameters()}
        self.assertEqual(len(actor_ids & critic_ids), 0)
        self.assertEqual(actor_ids | critic_ids, all_ids)

    def test_step0_gradients_reach_all_actor_and_critic_v34_modules(self):
        batch = collate([self.obs1, self.obs2], self.vocab)
        logits, values = self.model(batch)
        self.assertEqual(logits.shape, (2, 5))
        self.assertEqual(values.shape, (2,))
        self.assertTrue(torch.isinf(logits[0, 3:]).all())
        self.assertTrue(torch.isfinite(logits[0, :3]).all())
        self.assertTrue(torch.isfinite(logits[1, :5]).all())

        loss = logits[0, :3].sum() + logits[1, :5].sum() + values.square().sum()
        loss.backward()
        groups = parameter_groups(self.model)
        for name, param in self.model.named_parameters():
            self.assertIsNotNone(param.grad, f'Missing grad on {name}')
            self.assertTrue(torch.isfinite(param.grad).all(), f'Nonfinite grad on {name}')
            # Unused padded embedding rows can have zero norm, but the full tensor norm must be > 0.
            self.assertGreater(float(param.grad.abs().sum()), 0.0, f'Zero grad on {name}')
        self.assertGreater(len(groups['actor']), 0)
        self.assertGreater(len(groups['critic']), 0)

    def test_roster_and_action_family_conditioning_affect_outputs(self):
        self.model.eval()
        obs_a = make_v34_obs(hero='bloodWitch', roster=['bloodWitch', 'adventurer', 'greedyGirl', 'plagueMage', 'sage', 'slothGirl'])
        obs_b = make_v34_obs(hero='bloodWitch', roster=['bloodWitch', 'adventurer', 'greedyGirl', 'guardianAngel', 'berserker', 'slothGirl'])
        obs_c = make_v34_obs(hero='bloodWitch', families=[0, 0, 0])
        with torch.no_grad():
            la, va = self.model(collate([obs_a], self.vocab))
            lb, vb = self.model(collate([obs_b], self.vocab))
            lc, _ = self.model(collate([obs_c], self.vocab))
        self.assertFalse(torch.allclose(la, lb), 'Changing teammates must change actor logits')
        self.assertFalse(torch.allclose(va, vb), 'Changing teammates must change critic value')
        self.assertFalse(torch.allclose(la, lc), 'Changing actionFamily must change actor logits')

    def test_collate_prepared_matches_direct_collate(self):
        self.model.eval()
        direct = collate([self.obs1, self.obs2], self.vocab)
        prepared = collate_prepared([prepare_observation(self.obs1, self.vocab), prepare_observation(self.obs2, self.vocab)])
        self.assertEqual(int(prepared['v3_action_family'][0, 4]), ACTION_FAMILY_OTHER)
        with torch.no_grad():
            l1, v1 = self.model(direct)
            l2, v2 = self.model(prepared)
        self.assertTrue(torch.allclose(l1, l2, atol=1e-6))
        self.assertTrue(torch.allclose(v1, v2, atol=1e-6))

    def test_checkpoint_restore_and_vocab_expansion_preserve_output(self):
        self.model.eval()
        cp = self.model.checkpoint(self.vocab)
        self.assertEqual(cp['architecture'], 'entity-v3.4')
        restored, rvocab = EntityPolicy.restore(cp)
        restored.eval()
        batch = collate([self.obs1, self.obs2], rvocab)
        with torch.no_grad():
            a1, v1 = self.model(batch)
            a2, v2 = restored(batch)
        self.assertTrue(torch.equal(a1, a2))
        self.assertTrue(torch.equal(v1, v2))

        expanded = expand_checkpoint_vocab(cp, rvocab.symbols + ['number:extraSyntheticFeature'], init='zero')
        exp_model, exp_vocab = EntityPolicy.restore(expanded)
        exp_model.eval()
        with torch.no_grad():
            a3, v3 = exp_model(collate([self.obs1, self.obs2], exp_vocab))
        self.assertTrue(torch.allclose(a1, a3, atol=1e-6))
        self.assertTrue(torch.allclose(v1, v3, atol=1e-6))

    def test_critic_state_dict_rollback_isolates_actor_and_restores_v34_critic(self):
        self.model.eval()
        saved_critic = {k: {kk: vv.clone() for kk, vv in v.items()} for k, v in self.model.critic_state_dict().items()}
        batch = collate([self.obs1], self.vocab)
        with torch.no_grad():
            orig_val = self.model.predict_values(batch).clone()
            orig_logits = self.model.policy_logits(batch).clone()
            for p in self.model.v34_critic_cond.parameters():
                p.add_(0.5)
            mutated_val = self.model.predict_values(batch)
            mutated_logits = self.model.policy_logits(batch)
        self.assertFalse(torch.allclose(orig_val, mutated_val))
        self.assertTrue(torch.equal(orig_logits, mutated_logits))
        self.model.load_critic_state_dict(saved_critic)
        with torch.no_grad():
            restored_val = self.model.predict_values(batch)
        self.assertTrue(torch.equal(orig_val, restored_val))
        with self.assertRaises(ValueError):
            self.model.load_critic_state_dict({'critic': saved_critic['critic'], 'value': saved_critic['value']})

    def test_mixed_v33_and_v34_observations_collate_for_v33_and_reject_on_v34(self):
        legacy_obs = make_v34_obs(hero='sage', num_actions=3)
        del legacy_obs['v3']['roster']
        del legacy_obs['v3']['teams']
        del legacy_obs['v3']['actionFamily']
        batch = collate([self.obs1, legacy_obs], self.vocab)
        self.assertNotIn('v3_roster_ids', batch)
        v33_model = EntityPolicy(len(self.vocab.symbols), width=32, layers=2, value_scale=1.55, v33=True)
        logits, values = v33_model(batch)
        self.assertTrue(torch.isfinite(values).all())
        self.assertTrue(torch.isfinite(logits[:, :3]).all())
        with self.assertRaises(ValueError):
            self.model(batch)

    def test_delayed_schedule_returns_zero_before_start_round(self):
        sched = run_v33.parse_schedule('41:0.2,81:0.0')
        self.assertEqual(run_v33.schedule_value(sched, 1), 0.0)
        self.assertEqual(run_v33.schedule_value(sched, 40), 0.0)
        self.assertEqual(run_v33.schedule_value(sched, 41), 0.2)
        self.assertEqual(run_v33.schedule_value(sched, 81), 0.0)

    def test_forward_kl_anchor_pulls_policy_toward_anchor_and_zero_weight_is_noop(self):
        anchor = EntityPolicy(len(self.vocab.symbols), width=32, layers=2, value_scale=1.55, v34=True)
        anchor.eval().requires_grad_(False)
        # Shift model parameters away from anchor so KL > 0.
        with torch.no_grad():
            for p in self.model.score.parameters():
                p.add_(0.35)
        batch = collate([self.obs1, self.obs2], self.vocab)
        with torch.no_grad():
            init_lp = self.model.policy_logits(batch).log_softmax(-1)
            anc_lp = anchor.policy_logits(batch).log_softmax(-1)
            valid = ~batch['mask'][:, batch['entities']:]
            init_kl = float(torch.where(valid, anc_lp.exp() * (anc_lp - init_lp), 0.0).sum(-1).mean())
        self.assertGreater(init_kl, 1e-4)

        rows = [
            dict(observation=self.obs1, choice=0, old_log_prob=-1.0, old_value=0.0, advantage=0.0, **{'return': 0.0}),
            dict(observation=self.obs2, choice=1, old_log_prob=-1.5, old_value=0.0, advantage=0.0, **{'return': 0.0}),
        ]
        opt = make_optimizers(self.model, actor_lr=1e-2, critic_lr=1e-3)
        stats = update(
            self.model, self.vocab, opt, rows,
            batch_size=2, epochs=5, device='cpu',
            entropy_weight=0.0, bc_anchor=anchor, bc_kl_weight=1.0,
        )
        self.assertGreater(stats['bc_kl'], 0.0)
        self.assertEqual(stats['bc_kl_batches'], 5)
        with torch.no_grad():
            post_lp = self.model.policy_logits(batch).log_softmax(-1)
            post_kl = float(torch.where(valid, anc_lp.exp() * (anc_lp - post_lp), 0.0).sum(-1).mean())
        self.assertLess(post_kl, init_kl)

        # Zero bc_kl_weight must record 0 batches and succeed without anchor.
        stats0 = update(
            self.model, self.vocab, opt, rows,
            batch_size=2, epochs=1, device='cpu',
            entropy_weight=0.0, bc_anchor=None, bc_kl_weight=0.0,
        )
        self.assertEqual(stats0['bc_kl_batches'], 0)
        self.assertEqual(stats0['bc_kl'], 0.0)

        # Verify exact numerical per-hero skill-root KL weighting (8x protected vs 3x unprotected).
        with torch.no_grad():
            for p in self.model.score.parameters():
                p.add_(0.25)
        snap = {k: v.clone() for k, v in self.model.state_dict().items()}
        base_opt = make_optimizers(self.model, actor_lr=1e-6, critic_lr=1e-6)
        s_uniform = update(
            self.model, self.vocab, base_opt, rows,
            batch_size=2, epochs=1, device='cpu',
            entropy_weight=0.0, bc_anchor=anchor, bc_kl_weight=0.01,
            skill_kl_mult=3.0, protected_heroes=None, weak_skill_kl_mult=1.0,
        )
        self.model.load_state_dict(snap)
        prot_opt = make_optimizers(self.model, actor_lr=1e-6, critic_lr=1e-6)
        s_prot = update(
            self.model, self.vocab, prot_opt, rows,
            batch_size=2, epochs=1, device='cpu',
            entropy_weight=0.0, bc_anchor=anchor, bc_kl_weight=0.01,
            skill_kl_mult=3.0, protected_heroes=['bloodWitch'], weak_skill_kl_mult=8.0,
        )
        self.model.load_state_dict(snap)
        all_opt = make_optimizers(self.model, actor_lr=1e-6, critic_lr=1e-6)
        s_all8 = update(
            self.model, self.vocab, all_opt, rows,
            batch_size=2, epochs=1, device='cpu',
            entropy_weight=0.0, bc_anchor=anchor, bc_kl_weight=0.01,
            skill_kl_mult=8.0, protected_heroes=None, weak_skill_kl_mult=1.0,
        )
        # Only obs1 ('bloodWitch') is protected (8x) while obs2 ('magicArcher') stays at 3x:
        # strictly between uniform-3x and uniform-8x!
        self.assertGreater(s_prot['bc_kl'], s_uniform['bc_kl'])
        self.assertLess(s_prot['bc_kl'], s_all8['bc_kl'])

    def test_archetypes_python_matches_js_and_covers_all_70_heroes(self):
        self.assertEqual(len(ALL_HEROES), 70)
        self.assertEqual(len(ARCHETYPES), 6)
        js_script = (
            "import { synergyRoster } from './training/entity/archetypes.mjs';"
            "console.log(JSON.stringify(Array.from({length: 25}, (_, i) => synergyRoster(i))));"
        )
        out = subprocess.check_output(['node', '--input-type=module', '-e', js_script], cwd=ROOT.parent.parent, text=True)
        js_rosters = json.loads(out)
        for i, expected in enumerate(js_rosters):
            actual = synergy_roster(i)
            self.assertEqual(actual, expected, f'Mismatch at synergyRoster({i})')
            self.assertEqual(len(set(actual)), 6)

    def test_run_v33_build_round_configs_supports_cup_and_synergy_mix(self):
        configs = run_v33.build_round_configs(
            round_number=1, games=40, revision='test', rule_variant='standard',
            has_history=True, has_morale=True, has_cup=True, has_v31=False,
            v31_router=None, mode='main', start_seed=1720000000,
            synergy_mix=0.5, weak_heroes=['sage', 'bloodWitch'], weak_boost=0.2,
        )
        self.assertEqual(len(configs), 40)
        opps = {c['opponent'] for c in configs}
        self.assertIn('model:cup', opps)
        self.assertIn('model:morale', opps)
        self.assertIn('model:history', opps)
        self.assertIn('handwritten-v3', opps)
        self.assertIn('self', opps)
        for c in configs:
            self.assertEqual(len(set(c['heroIds'])), 6)

    def test_synergy_roster_for_hero_covers_all_70_heroes(self):
        red_seats = (0, 3, 4)
        blue_seats = (1, 2, 5)
        for i, hero in enumerate(ALL_HEROES):
            for team, seats in (('red', red_seats), ('blue', blue_seats)):
                lineup = synergy_roster_for_hero(i, hero, team)
                self.assertEqual(len(lineup), 6)
                self.assertEqual(len(set(lineup)), 6)
                self.assertIn(hero, [lineup[s] for s in seats])

    def test_v35_cup_pressure_and_legacy_guard_weak_synergy_configs(self):
        cup_cfgs = run_v33.build_round_configs(
            round_number=2, games=100, revision='v35', rule_variant='standard',
            has_history=True, has_morale=True, has_cup=True, has_v31=False,
            v31_router=None, mode='cup-pressure', start_seed=1790000000,
            synergy_mix=0.5,
        )
        self.assertEqual(len(cup_cfgs), 100)
        self.assertIn('model:morale', {c['opponent'] for c in cup_cfgs})
        self.assertIn('model:cup', {c['opponent'] for c in cup_cfgs})

        lg_cfgs = run_v33.build_round_configs(
            round_number=2, games=100, revision='v35', rule_variant='standard',
            has_history=True, has_morale=True, has_cup=True, has_v31=False,
            v31_router=None, mode='main', start_seed=1745000000,
            synergy_mix=1.0, legacy_guard=True,
            weak_heroes=['elfArcher', 'magicArcher', 'bard'], weak_boost=1.0,
        )
        self.assertEqual(len(lg_cfgs), 100)
        hw_count = sum(1 for c in lg_cfgs if c['opponent'] == 'handwritten-v3')
        self.assertLessEqual(hw_count, 8, 'legacy_guard must cap handwritten-v3 near 5%')
        for c in lg_cfgs:
            self.assertEqual(len(set(c['heroIds'])), 6)
            learner_seats = [s for s, p in enumerate(c['seatPolicies']) if p == 'model']
            self.assertTrue(any(c['heroIds'][s] in ('elfArcher', 'magicArcher', 'bard') for s in learner_seats))


if __name__ == '__main__':
    unittest.main()

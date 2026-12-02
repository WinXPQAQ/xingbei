import io
from pathlib import Path
import re
import unittest

import torch

from learning import make_optimizers, parameter_groups, restore_optimizers
from model import EntityPolicy, FORMS, SCHEMA, Vocabulary, collate, pack_observation, prepare_observation


def observation(hero, ordinary, form=None):
    def token(kind, action):
        return dict(kind=kind, categorical={'type': action}, numbers={}, refs={})
    names = ('attack', 'spell', 'refine')
    return dict(schema=SCHEMA, question=0, entities=[token('question', 'action')],
                candidates=[token('candidate', name) for name in names[:len(ordinary)]],
                v3={'hero': hero, 'ordinary': ordinary, 'form': form})


class V3PolicyTests(unittest.TestCase):
    def setUp(self):
        torch.set_num_threads(1)
        torch.manual_seed(77)
        self.sage = observation('sage', [True, True, False])
        self.other = observation('marksman', [True, True, False])
        self.vocabulary = Vocabulary.fit([self.sage, self.other])
        self.policy = EntityPolicy(len(self.vocabulary.symbols), width=16, layers=1)
        self.batch = collate([self.sage, self.other], self.vocabulary)

    def test_v2_warm_start_and_v3_round_trip(self):
        before = self.policy.policy_logits(self.batch)
        self.policy.enable_v3()
        torch.testing.assert_close(self.policy.policy_logits(self.batch), before, rtol=0, atol=0)
        self.policy.set_v3_phase('sage')
        with torch.no_grad():
            self.policy.v3_sage_score[-1].bias.add_(1.5)
        saved = io.BytesIO()
        torch.save(self.policy.checkpoint(self.vocabulary), saved)
        saved.seek(0)
        policy, vocabulary = EntityPolicy.restore(torch.load(saved, weights_only=True))
        self.assertEqual(policy.v3_phase, 'sage')
        self.assertEqual(vocabulary.symbols, self.vocabulary.symbols)
        torch.testing.assert_close(policy.policy_logits(self.batch), self.policy.policy_logits(self.batch))

    def test_specialist_uses_only_its_own_seat_and_restores_identity(self):
        self.policy.enable_v3()
        before = self.policy.policy_logits(self.batch)
        self.policy.set_v3_phase('specialist', 'marksman')
        with torch.no_grad():
            self.policy.v3_sage_score[-1].bias.add_(1.5)
        restored, _ = EntityPolicy.restore(self.policy.checkpoint(self.vocabulary))
        self.assertEqual(restored.v3_hero, 'marksman')
        after = restored.policy_logits(self.batch)
        torch.testing.assert_close(after[0], before[0])
        torch.testing.assert_close(after[1], before[1] + 1.5)

    def test_cardinal_head_does_not_score_lawgiver(self):
        heroes = ('cardinal', 'lawgiver', 'sage')
        batch = collate([observation(h, [True, False]) for h in heroes], self.vocabulary)
        self.policy.enable_v3()
        before = self.policy.policy_logits(batch)
        self.policy.set_v3_phase('specialist', 'cardinal')
        with torch.no_grad():
            self.policy.v3_sage_score[-1].bias.add_(2.)
        after = self.policy.policy_logits(batch)
        torch.testing.assert_close(after[0], before[0]+2.)
        torch.testing.assert_close(after[1:], before[1:])

    def form_batch(self):
        rows = [('holyArcher', None), ('holyArcher', 'radiant'), ('assassin', None), ('assassin', '潜行')]
        return collate([observation(h, [True, False], f) for h, f in rows], self.vocabulary)

    def test_form_inputs_start_neutral_and_train_per_form(self):
        batch = self.form_batch()
        self.policy.enable_v3()
        before = self.policy.policy_logits(batch)
        torch.testing.assert_close(before[0], before[1], rtol=0, atol=0)
        torch.testing.assert_close(before[2], before[3], rtol=0, atol=0)
        for hero in ('holyArcher', 'assassin'):
            self.policy.set_v3_phase('specialist', hero)
            torch.testing.assert_close(self.policy.policy_logits(batch), before, rtol=0, atol=0)
        # Split hero: only formed rows use the form head.
        self.policy.set_v3_phase('specialist', 'holyArcher')
        with torch.no_grad():
            self.policy.v3_form_score[-1].bias.add_(1.)
        after = self.policy.policy_logits(batch)
        torch.testing.assert_close(after[0], before[0])
        torch.testing.assert_close(after[1], before[1]+1.)
        # Unsplit hero: the form head is unused, the form input shifts only formed rows.
        self.policy.set_v3_phase('specialist', 'assassin')
        torch.testing.assert_close(self.policy.policy_logits(batch)[2:], before[2:])
        with torch.no_grad():
            self.policy.v3_form_input.weight[FORMS.index('潜行')+1].fill_(.5)
            self.policy.v3_form_input.weight[0].zero_()
        moved = self.policy.policy_logits(batch)
        torch.testing.assert_close(moved[2], before[2])
        self.assertFalse(torch.allclose(moved[3], before[3]))

    def test_checkpoints_and_optimizers_from_before_form_inputs_restore(self):
        self.policy.enable_v3()
        self.policy.set_v3_phase('specialist', 'holyArcher')
        with torch.no_grad():
            self.policy.v3_sage_score[-1].bias.add_(.75)
        saved = self.policy.checkpoint(self.vocabulary)
        saved['state'] = {k: v for k, v in saved['state'].items() if not k.startswith('v3_form_')}
        optimizers = make_optimizers(self.policy)
        old = {key: optimizer.state_dict() for key, optimizer in optimizers.items()}
        old['actor']['param_groups'][0]['params'] = old['actor']['param_groups'][0]['params'][:4]
        old['actor']['state'] = {i: {'step': torch.tensor(3.), 'exp_avg': torch.ones_like(p), 'exp_avg_sq': torch.ones_like(p)}
                                 for i, p in enumerate(parameter_groups(self.policy)['actor'][:4])}
        restored, _ = EntityPolicy.restore(saved)
        for a, b in zip(restored.v3_form_score.parameters(), restored.v3_sage_score.parameters()):
            torch.testing.assert_close(a, b, rtol=0, atol=0)
        self.assertEqual(float(restored.v3_form_input.weight.detach().abs().sum()), 0.)
        batch = self.form_batch()
        torch.testing.assert_close(restored.policy_logits(batch)[1], restored.policy_logits(batch)[0], rtol=0, atol=0)
        fresh = make_optimizers(restored)
        restore_optimizers(fresh, old, restored)
        self.assertEqual(len(fresh['actor'].state), 4)
        restored.load_state_dict(saved['state'])

    def test_unknown_form_is_rejected(self):
        with self.assertRaises(ValueError):
            collate([observation('holyArcher', [True, False], 'unlisted')], self.vocabulary)

    def test_forms_cover_every_form_assigned_in_hero_rules(self):
        heroes = Path(__file__).resolve().parents[2]/'src'/'heroes'
        found = set()
        for path in heroes.rglob('*.js'):
            found.update(re.findall(r"form\s*[:=]\s*[\"']([^\"']+)[\"']", path.read_text()))
        self.assertTrue(found)
        self.assertLessEqual(found, set(FORMS))

    def test_shared_inference_serves_the_initialized_head_for_each_untrained_hero(self):
        self.policy.enable_v3()
        with torch.no_grad():
            self.policy.v3_sage_score[-1].bias.add_(1.25)
        self.policy.use_initial_hero_heads()
        initial = self.policy.policy_logits(self.batch)
        for i,hero in enumerate(('sage', 'marksman')):
            self.policy.set_v3_phase('specialist', hero)
            torch.testing.assert_close(initial[i], self.policy.policy_logits(self.batch)[i])

    def test_mixed_roots_preserve_exclusive_scores_and_ordinary_mass(self):
        self.policy.enable_v3()
        before = self.policy.policy_logits(self.batch)
        with torch.no_grad():
            self.policy.score[0].weight.zero_()
        after = self.policy.policy_logits(self.batch)
        torch.testing.assert_close(after[:, -1], before[:, -1], rtol=0, atol=0)
        torch.testing.assert_close(after[:, :2].logsumexp(1), before[:, :2].logsumexp(1))
        self.assertFalse(torch.equal(before[:, :2], after[:, :2]))
        self.policy.set_v3_phase('sage')
        with torch.no_grad():
            self.policy.v3_sage_score[-1].bias.add_(2.0)
        hero_change = self.policy.policy_logits(self.batch)
        torch.testing.assert_close(hero_change[0], after[0] + 2.0)
        torch.testing.assert_close(hero_change[1], after[1], rtol=0, atol=0)

    def test_phase_optimizers_and_exclusive_gradient(self):
        self.policy.enable_v3()
        groups = parameter_groups(self.policy)
        self.assertEqual(list(map(id, groups['actor'])), list(map(id, self.policy.score.parameters())))
        self.policy.policy_logits(self.batch)[:, -1].sum().backward()
        for parameter in groups['actor']:
            torch.testing.assert_close(parameter.grad, torch.zeros_like(parameter))
        self.assertFalse(any(parameter.requires_grad for parameter in self.policy.actor.parameters()))
        self.assertFalse(any(parameter.requires_grad for parameter in self.policy.v3_reference_score.parameters()))
        self.policy.set_v3_phase('sage')
        groups = parameter_groups(self.policy)
        self.assertEqual(list(map(id, groups['actor'])), list(map(id, [*self.policy.v3_sage_score.parameters(),
            *self.policy.v3_form_input.parameters(), *self.policy.v3_form_score.parameters()])))
        self.policy.policy_logits(self.batch)[0].sum().backward()
        self.assertTrue(any(torch.count_nonzero(parameter.grad) for parameter in groups['actor']))

    def test_routing_stays_with_padded_binary_and_sparse_candidates(self):
        short = observation('marksman', [False])
        plain = {name: value for name, value in short.items() if name != 'v3'}
        binary = dict(schema=SCHEMA, wire='tensor-v1', vocabulary=self.vocabulary.digest,
                      action_count=1, tensors=prepare_observation(plain, self.vocabulary), v3=short['v3'])
        sparse = pack_observation(self.sage, self.vocabulary)
        batch = collate([sparse, binary], self.vocabulary)
        self.assertEqual(batch['v3_ordinary'].tolist(), [[True, True, False], [False, False, False]])
        self.assertEqual(batch['v3_heroes'], ('sage', 'marksman'))
        self.policy.enable_v3()
        scores = self.policy.policy_logits(batch)
        self.assertTrue(torch.isfinite(scores[1][0]))
        self.assertTrue(torch.isneginf(scores[1][1:]).all())
        with self.assertRaisesRegex(ValueError, 'routing missing'):
            collate([sparse, {**binary, 'v3': None}], self.vocabulary)
        with self.assertRaisesRegex(ValueError, 'explicit decision routing'):
            self.policy.policy_logits(collate([plain], self.vocabulary))


if __name__ == '__main__':
    unittest.main()

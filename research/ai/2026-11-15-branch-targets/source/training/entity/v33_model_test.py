"""Unit tests for unified entity-v3.3 multi-hero architecture, FiLM conditioning, and critic isolation."""
import io
import unittest
import torch

from critic import fit_critic
from expand_vocab import expand_checkpoint_vocab
from learning import make_optimizers, parameter_groups, restore_optimizers
from model import EntityPolicy, SCHEMA, Vocabulary, collate, pack_observation


def make_v33_obs(hero, ordinary, form=None, seed_val=1):
    def token(kind, action):
        return dict(kind=kind, categorical={'type': action, 'hero': hero}, numbers={'seedVal': seed_val}, refs={})
    names = ('attack', 'spell', 'refine')
    return dict(
        schema=SCHEMA,
        question=0,
        entities=[token('question', 'action')],
        candidates=[token('candidate', name) for name in names[:len(ordinary)]],
        v3={'hero': hero, 'ordinary': ordinary, 'form': form},
    )


class UnifiedV33ModelTests(unittest.TestCase):
    def setUp(self):
        torch.set_num_threads(1)
        torch.manual_seed(42)
        self.samples = [
            make_v33_obs('sage', [True, True, False], None, 1),
            make_v33_obs('adventurer', [True, True, False], None, 2),
            make_v33_obs('holyArcher', [True, False], 'radiant', 3),
            make_v33_obs('lawgiver', [True, False], None, 4),
        ]
        self.vocab = Vocabulary.fit(self.samples)
        self.model = EntityPolicy(len(self.vocab.symbols), width=32, layers=2, value_scale=1.25, v33=True)

    def test_unfrozen_backbone_and_exact_actor_critic_partition(self):
        groups = parameter_groups(self.model)
        actor_ids = {id(p) for p in groups['actor']}
        critic_ids = {id(p) for p in groups['critic']}
        all_ids = {id(p) for p in self.model.parameters()}
        self.assertEqual(actor_ids & critic_ids, set())
        self.assertEqual(actor_ids | critic_ids, all_ids)
        self.assertTrue(all(p.requires_grad for p in self.model.parameters()))
        # Actor encoder must be unfrozen (unlike legacy frozen V3.1).
        self.assertTrue(all(p.requires_grad for p in self.model.actor.parameters()))

    def test_actor_and_critic_film_branches_receive_nonzero_gradients(self):
        batch = collate(self.samples, self.vocab)
        opts = make_optimizers(self.model, actor_lr=1e-2, critic_lr=1e-2)
        for _ in range(2):
            logits, values = self.model(batch)
            loss = torch.nn.functional.cross_entropy(logits, torch.tensor([0, 2, 1, 0])) + (values - torch.tensor([1., -1., 1., -1.])).square().mean()
            for opt in opts.values():
                opt.zero_grad()
            loss.backward()
            for opt in opts.values():
                opt.step()
        # Verify BOTH actor AND critic hero/form FiLM weights and embeddings received nonzero gradients.
        for name, param in [
            ('actor_hero_embed', self.model.v33_hero_embed.weight),
            ('actor_form_embed', self.model.v33_form_embed.weight),
            ('actor_film_weight', self.model.v33_film.weight),
            ('actor_hero_score_w', self.model.v33_hero_score[-1].weight),
            ('critic_hero_embed', self.model.v33_critic_cond['hero_embed'].weight),
            ('critic_form_embed', self.model.v33_critic_cond['form_embed'].weight),
            ('critic_film_weight', self.model.v33_critic_cond['film'].weight),
        ]:
            self.assertIsNotNone(param.grad, f'{name} grad is None')
            self.assertGreater(float(param.grad.abs().max()), 0.0, f'{name} received zero gradient')

    def test_checkpoint_roundtrip_and_hero_form_conditioning(self):
        batch = collate(self.samples, self.vocab)
        logits, values = self.model(batch)
        self.assertEqual(logits.shape, (4, 3))
        self.assertEqual(values.shape, (4,))
        self.assertTrue(torch.isneginf(logits[2, 2]))
        self.assertTrue(torch.isfinite(logits[2, :2]).all())
        self.assertTrue((values.abs() <= 1.25).all())

        # Updating actor must not touch critic; updating critic must not touch actor.
        opts = make_optimizers(self.model, actor_lr=1e-2, critic_lr=1e-2)
        critic_before = [p.detach().clone() for p in parameter_groups(self.model)['critic']]
        loss = torch.nn.functional.cross_entropy(logits, torch.tensor([0, 2, 1, 0]))
        opts['actor'].zero_grad()
        loss.backward()
        opts['actor'].step()
        for p, before in zip(parameter_groups(self.model)['critic'], critic_before):
            torch.testing.assert_close(p, before, atol=0, rtol=0)

        # Round-trip save & restore preserves exact logits and values.
        buf = io.BytesIO()
        ckpt = self.model.checkpoint(self.vocab)
        self.assertEqual(ckpt['architecture'], 'entity-v3.3')
        self.assertTrue(ckpt['config']['v33'])
        torch.save(ckpt, buf)
        buf.seek(0)
        restored, r_vocab = EntityPolicy.restore(torch.load(buf, weights_only=True))
        self.assertTrue(restored.v33)
        self.assertEqual(r_vocab.symbols, self.vocab.symbols)
        self.model.eval()
        restored.eval()
        with torch.no_grad():
            l1, v1 = self.model(batch)
            l2, v2 = restored(batch)
        torch.testing.assert_close(l1, l2, atol=0, rtol=0)
        torch.testing.assert_close(v1, v2, atol=0, rtol=0)

    def test_pack_observation_and_vocab_expansion_on_v33(self):
        packed = [pack_observation(s, self.vocab) for s in self.samples]
        batch_raw = collate(self.samples, self.vocab)
        batch_packed = collate(packed, self.vocab)
        self.model.eval()
        with torch.no_grad():
            l_raw, v_raw = self.model(batch_raw)
            l_packed, v_packed = self.model(batch_packed)
        torch.testing.assert_close(l_raw, l_packed, atol=1e-6, rtol=0)
        torch.testing.assert_close(v_raw, v_packed, atol=1e-6, rtol=0)

        ckpt = self.model.checkpoint(self.vocab)
        expanded = expand_checkpoint_vocab(ckpt, self.vocab.symbols + ['mode=skip', 'stage=cardSet'], init='zero')
        exp_model, exp_vocab = EntityPolicy.restore(expanded)
        exp_model.eval()
        with torch.no_grad():
            l_exp, v_exp = exp_model(collate(self.samples, exp_vocab))
        torch.testing.assert_close(l_raw, l_exp, atol=1e-6, rtol=0)
        torch.testing.assert_close(v_raw, v_exp, atol=1e-6, rtol=0)

    def test_fit_critic_snapshots_v33_critic_cond(self):
        opts = make_optimizers(self.model, actor_lr=1e-3, critic_lr=1e-2)
        rows = []
        for idx in range(20):
            obs = self.samples[idx % len(self.samples)]
            ret = 1.0 if idx % 2 == 0 else -1.0
            rows.append(dict(
                observation=obs,
                seat=idx % 6,
                game_id=idx,
                source_seed=1000 + idx,
                root_id=1,
                return_=ret,
                terminal_return=ret,
                potential=0.0,
                reward_style='win',
                old_value=0.0,
            ))
            rows[-1]['return'] = rows[-1].pop('return_')
        stats = fit_critic(self.model, self.vocab, opts['critic'], rows, batch_size=8, device='cpu', max_updates=8, loss='mse')
        self.assertFalse(stats['skipped'])
        self.assertEqual(stats['updates'], 8)
        # Ensure optimizer restore works cleanly too.
        saved_opt = {k: o.state_dict() for k, o in opts.items()}
        new_opts = make_optimizers(self.model, actor_lr=1e-3, critic_lr=1e-2)
        restore_optimizers(new_opts, saved_opt, self.model)


if __name__ == '__main__':
    unittest.main()

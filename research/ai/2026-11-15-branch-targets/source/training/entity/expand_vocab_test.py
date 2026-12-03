"""Tests for lossless append-only vocabulary expansion on entity and entity-v3 checkpoints."""
import unittest
import torch

from expand_vocab import expand_checkpoint_vocab
from learning import make_optimizers, restore_optimizers
from model import EntityPolicy, Vocabulary, collate


def make_obs(symbols_present):
    return dict(
        schema='entities-v7',
        question=0,
        entities=[
            dict(kind='question', categorical={'type': 'action', 'stage': 'direction'}, numbers={}, refs={}),
            dict(kind='player', categorical={'hero': symbols_present[0]}, numbers={'handCount': 3}, refs={'owner': [1]}),
        ],
        candidates=[
            dict(kind='candidate', categorical={'direction': 'play'}, numbers={}, refs={'targets': [1]}),
            dict(kind='candidate', categorical={'direction': 'refine'}, numbers={}, refs={}),
        ],
        v3=dict(hero='sage', ordinary=[True, False], form=None),
    )


class ExpandVocabTests(unittest.TestCase):
    def _check_zero_init(self, v3):
        torch.manual_seed(7)
        base_symbols = [
            '<pad>', '<unknown>', 'kind=question', 'type=action', 'stage=direction',
            'kind=player', 'hero=sage', 'number:handCount', 'ref:owner',
            'kind=candidate', 'direction=play', 'direction=refine', 'ref:targets:0',
        ]
        vocab = Vocabulary(base_symbols)
        model = EntityPolicy(len(vocab.symbols), width=32, layers=1)
        if v3:
            model.enable_v3()
            model.set_v3_phase('specialist', 'sage')
        opt = make_optimizers(model, 1e-3, 1e-3)

        obs = make_obs(['sage'])
        batch = collate([obs], vocab)
        logits, val = model(batch)
        loss = logits.sum() + val.sum()
        for o in opt.values():
            o.zero_grad()
        loss.backward()
        for o in opt.values():
            o.step()

        model.eval()
        with torch.no_grad():
            old_logits, old_val = model(collate([obs], vocab))

        ckpt = model.checkpoint(vocab)
        ckpt['optimizer'] = {k: o.state_dict() for k, o in opt.items()}

        target = base_symbols + ['mode=skip', 'stage=element+targets', 'mode=demonBlade']
        expanded = expand_checkpoint_vocab(ckpt, target, init='zero')
        self.assertEqual(expanded['symbols'], target)
        self.assertEqual(expanded['vocab_expansion']['added_count'], 3)

        new_model, new_vocab = EntityPolicy.restore(expanded)
        new_model.eval()
        with torch.no_grad():
            new_logits, new_val = new_model(collate([obs], new_vocab))
        torch.testing.assert_close(old_logits, new_logits, atol=1e-6, rtol=0)
        torch.testing.assert_close(old_val, new_val, atol=1e-6, rtol=0)

        new_opt = make_optimizers(new_model, 1e-3, 1e-3)
        restore_optimizers(new_opt, expanded['optimizer'], new_model)
        new_model.train()
        l2, v2 = new_model(collate([obs], new_vocab))
        (l2.sum() + v2.sum()).backward()
        for o in new_opt.values():
            o.step()

    def test_expand_vocab_entity(self):
        self._check_zero_init(False)

    def test_expand_vocab_entity_v3(self):
        self._check_zero_init(True)

    def test_expand_vocab_legacy_pre_form_v3_optimizer(self):
        torch.manual_seed(11)
        base_symbols = [
            '<pad>', '<unknown>', 'kind=question', 'type=action', 'stage=direction',
            'kind=player', 'hero=sage', 'number:handCount', 'ref:owner',
            'kind=candidate', 'direction=play', 'direction=refine', 'ref:targets:0',
        ]
        vocab = Vocabulary(base_symbols)
        model = EntityPolicy(len(vocab.symbols), width=16, layers=1)
        model.enable_v3()
        model.set_v3_phase('specialist', 'sage')
        # Simulate pre-v3_form_* actor optimizer (only the 4 v3_sage_score tensors).
        legacy_actor_opt = torch.optim.AdamW(list(model.v3_sage_score.parameters()), lr=1e-3)
        critic_opt = torch.optim.AdamW(list(model.critic.parameters()) + list(model.value.parameters()), lr=1e-3)
        obs = make_obs(['sage'])
        logits, val = model(collate([obs], vocab))
        (logits.sum() + val.sum()).backward()
        legacy_actor_opt.step()
        critic_opt.step()

        ckpt = model.checkpoint(vocab)
        ckpt['optimizer'] = {'actor': legacy_actor_opt.state_dict(), 'critic': critic_opt.state_dict()}
        expanded = expand_checkpoint_vocab(ckpt, base_symbols + ['mode=skip'], init='zero')
        restored, _ = EntityPolicy.restore(expanded)
        new_opts = make_optimizers(restored, 1e-3, 1e-3)
        restore_optimizers(new_opts, expanded['optimizer'], restored)


if __name__ == '__main__':
    unittest.main()

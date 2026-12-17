"""Tests for lossless append-only vocabulary expansion on entity and entity-v3 checkpoints."""
import unittest
import torch

from expand_vocab import expand_checkpoint_vocab, expand_checkpoint_heroes
from learning import make_optimizers, restore_optimizers
from model import EntityPolicy, HEROES_V33, HERO_IDS_V33, Vocabulary, collate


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
    def test_v41_encoded_identity(self):
        from s4_probes import cases
        from model import TACTICAL_V38_SYMBOLS, REFINE_V41_SYMBOLS
        old, new = [[r['observation'] for r in cases(flag,flag)] for flag in (False,True)]
        extra = TACTICAL_V38_SYMBOLS + REFINE_V41_SYMBOLS
        self.assertEqual((len(extra),len(old),len(new)),(14,21,21))
        self.assertTrue(any('candTeamGemRatio' in t['numbers'] for o in new for t in o['candidates']))
        self.assertTrue(any('enemySynthThreat' in t['numbers'] for o in new for t in o['entities']))
        vocab = Vocabulary(['<pad>','<unknown>']+[f'feature{i}' for i in range(3326)])
        model = EntityPolicy(3328,width=32,layers=1,v34=True,v36_ctde=True,
                             cand_entity_attn=True,cand_self_attn=True).eval()
        cp = expand_checkpoint_vocab(model.checkpoint(vocab),vocab.symbols+list(extra))
        expanded,v2 = EntityPolicy.restore(cp)
        expanded.eval()
        self.assertEqual(len(v2.symbols),3342)
        with torch.inference_mode():
            a,b = collate(old,vocab),collate(new,v2)
            for x,y in zip((*model.policy_and_belief_logits(a),model.predict_values(a)),
                           (*expanded.policy_and_belief_logits(b),expanded.predict_values(b))):
                torch.testing.assert_close(x,y,atol=1e-6,rtol=0)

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

    def test_expand_checkpoint_heroes_step0_exact_identity(self):
        torch.manual_seed(23)
        base_symbols = [
            '<pad>', '<unknown>', 'kind=question', 'type=action', 'stage=direction',
            'kind=player', 'hero=sage', 'hero=heretic', 'number:handCount', 'ref:owner',
            'kind=candidate', 'direction=play', 'direction=refine', 'ref:targets:0',
        ]
        vocab = Vocabulary(base_symbols)
        old_model = EntityPolicy(len(vocab.symbols), width=32, layers=1, v34=True, v36_ctde=True, num_heroes=72)
        old_model.eval()
        roster = ['sage', 'heretic', 'berserker', 'priest', 'sealer', 'marksman']
        obs = dict(
            schema='entities-v7',
            question=6,
            entities=[
                dict(kind='player', categorical={'hero': h}, numbers={'handCount': 4}, refs={})
                for h in roster
            ] + [dict(kind='question', categorical={'type': 'action', 'stage': 'direction'}, numbers={}, refs={})],
            candidates=[
                dict(kind='candidate', categorical={'direction': 'play'}, numbers={}, refs={'targets': [1]}),
                dict(kind='candidate', categorical={'direction': 'refine'}, numbers={}, refs={}),
            ],
            v3=dict(hero='sage', ordinary=[True, False], form=None, roster=roster, teams=[0, 1, 1, 0, 0, 1], actionFamily=[0, 2]),
        )
        with torch.no_grad():
            b_old = collate([obs], vocab)
            old_logits, old_belief = old_model.policy_and_belief_logits(b_old)
            old_val = old_model.predict_values(b_old)

        ckpt = old_model.checkpoint(vocab)
        ckpt['config'].pop('num_heroes', None)  # simulate legacy 72-hero checkpoint without num_heroes key
        expanded = expand_checkpoint_heroes(
            ckpt,
            base_symbols + ['hero=elderPriest', 'hero=sinBishop', 'skill=faithShackle'],
            hero_warm_start={'elderPriest': 'heretic', 'sinBishop': 'mean'},
            init='zero',
        )
        self.assertEqual(expanded['hero_expansion']['previous_num_heroes'], 72)
        self.assertEqual(expanded['hero_expansion']['new_num_heroes'], len(HEROES_V33))
        new_model, new_vocab = EntityPolicy.restore(expanded)
        new_model.eval()
        with torch.no_grad():
            b_new = collate([obs], new_vocab)
            new_logits, new_belief = new_model.policy_and_belief_logits(b_new)
            new_val = new_model.predict_values(b_new)
        torch.testing.assert_close(old_logits, new_logits, atol=1e-6, rtol=0)
        torch.testing.assert_close(old_belief, new_belief, atol=1e-6, rtol=0)
        torch.testing.assert_close(old_val, new_val, atol=1e-6, rtol=0)
        # Verify elderPriest copied heretic row and sinBishop got mean row.
        torch.testing.assert_close(
            new_model.v34_hero_embed.weight[HERO_IDS_V33['elderPriest']],
            old_model.v34_hero_embed.weight[HERO_IDS_V33['heretic']],
            atol=0, rtol=0,
        )
        torch.testing.assert_close(
            new_model.v34_hero_embed.weight[HERO_IDS_V33['sinBishop']],
            old_model.v34_hero_embed.weight[1:73].mean(dim=0),
            atol=1e-6, rtol=0,
        )


if __name__ == '__main__':
    unittest.main()

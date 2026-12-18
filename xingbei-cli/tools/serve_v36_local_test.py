"""Unit tests for inference guardrails in serve_v36_local.py."""
from pathlib import Path
import sys
import threading
import unittest
from unittest.mock import patch

import torch

TOOLS_DIR = Path(__file__).resolve().parent
if str(TOOLS_DIR) not in sys.path:
    sys.path.insert(0, str(TOOLS_DIR))

import serve_v36_local as srv  # noqa: E402


class _FakeModel:
    v36_ctde = False

    def __init__(self, logits_list):
        self.logits_list = list(logits_list)

    def policy_and_belief_logits(self, _batch):
        return torch.tensor([self.logits_list], dtype=torch.float32), None


class _FakeDraft:
    trained = True
    bp_model = object()


class _FakeVocab:
    ids = {}


class _FakeRuntime:
    def __init__(self, rewards_by_cand=None):
        self.rewards_by_cand = rewards_by_cand or {}
        self.last_jobs = []

    def run(self, _model, _vocab, jobs, **_kwargs):
        self.last_jobs = list(jobs)
        results = []
        for job in jobs:
            forced = job['forced']
            cand_idx = forced[-1]['index']
            val = float(self.rewards_by_cand.get(cand_idx, 0.0))
            results.append({
                'failed': False,
                'forcedUsed': len(forced),
                'terminated': False,
                'rolloutLeafValue': val,
            })
        return {'results': results}


def _select_search_choice(cand_indices, greedy, values_by_cand, margin=0.06, z=1.75):
    means = {
        int(c): round(sum(vals.values()) / len(vals), 4)
        for c, vals in values_by_cand.items()
        if vals
    }
    best = greedy
    best_mean = means.get(int(greedy), -2.0)
    for c in cand_indices:
        if c == greedy:
            continue
        m = means.get(int(c), -2.0)
        if m >= best_mean + margin:
            best = c
            best_mean = m
    overridden = best != greedy
    return best, {
        'overridden': overridden,
        'confirmed': not overridden,
        'means': means,
        'q_diff': round(best_mean - means.get(int(greedy), 0.0), 4),
        't_stat': 0.0,
        'shared': len(values_by_cand.get(greedy, {})),
    }


def _make_engine(logits_list, *, guard_gem_only_refine=True, rewards_by_cand=None):
    engine = srv.V36SearchEngine.__new__(srv.V36SearchEngine)
    engine.device = 'cpu'
    engine.cuda_device_name = None
    engine.draft = _FakeDraft()
    engine.SCHEMA = 'entities-v7'
    engine.TACTICAL_V38_SENTINEL = '__tactical_v38__'
    engine.collate = lambda obs, _vocab, _device: obs
    engine.validate_observation = lambda _obs: None
    engine.select_search_choice = _select_search_choice
    engine.model = _FakeModel(logits_list)
    engine.vocabulary = _FakeVocab()
    engine.digest = '0' * 64
    engine.architecture = 'entity-v3.6'
    engine.decision_mode = 'hierarchical-v3'
    engine.revision = 'v39-test'
    engine.workers = 4
    engine.threads = 1
    engine.batch_wait_ms = 2
    engine.mode = 'deep'
    engine.label = 'TestModel'
    engine.guard_useless_extra_action = True
    engine.guard_gem_only_refine = bool(guard_gem_only_refine)
    engine._config_lock = threading.Lock()
    engine._runtime = _FakeRuntime(rewards_by_cand=rewards_by_cand)
    engine._seed_counter = 0
    engine.stats = {
        'totalDecisions': 0,
        'searchedNodes': 0,
        'effective_search_nodes': 0,
        'overrides': 0,
        'confirmed': 0,
        'fallbacks': 0,
        'guardedDecisions': 0,
        'guardedExtraActionDecisions': 0,
        'totalRollouts': 0,
        'validRollouts': 0,
        'attempted_rollouts': 0,
        'invalid_rollouts': 0,
        'totalSearchMs': 0.0,
    }
    return engine


def _make_obs(hero, own_gem, own_crystal, candidates):
    roster = [hero, 'adventurer', 'berserker', 'fighter', 'swordEmperor', 'magicalGirl']
    return {
        'schema': 'entities-v7',
        'question': 0,
        'entities': [
            {'kind': 'question', 'categorical': {'type': 'action'}, 'numbers': {}, 'refs': {}},
            {
                'kind': 'team',
                'categorical': {'team': 'own'},
                'numbers': {'morale': 15, 'cups': 0, 'gem': own_gem, 'crystal': own_crystal},
                'refs': {},
            },
            {
                'kind': 'team',
                'categorical': {'team': 'opponent'},
                'numbers': {'morale': 15, 'cups': 0, 'gem': 1, 'crystal': 1},
                'refs': {},
            },
        ],
        'candidates': candidates,
        'v3': {
            'hero': hero,
            'ordinary': [True] * len(candidates),
            'roster': roster,
            'teams': [0, 0, 1, 0, 1, 1],
            'actionFamily': [0] * len(candidates),
        },
    }


def _make_search_ctx(hero, *, stage='direction', own_morale=15):
    heroes = [hero, 'adventurer', 'berserker', 'fighter', 'swordEmperor', 'magicalGirl']
    players = [
        {'id': i, 'team': 'red' if i in (0, 1, 3) else 'blue', 'hero': {'id': heroes[i]}}
        for i in range(6)
    ]
    return {
        'canSearch': True,
        'seat': 0,
        'requestType': 'action',
        'stage': stage,
        'prefix': [],
        'startConfig': {'seed': 42, 'heroIds': heroes},
        'snapshot': {
            'current': 0,
            'players': players,
            'teams': {
                'red': {'morale': own_morale, 'cups': 0},
                'blue': {'morale': 15, 'cups': 0},
            },
        },
    }


class GemOnlyRefineGuardTests(unittest.TestCase):
    def test_sage_zero_gem_five_crystal_blocks_root_refine_in_fast_deep_and_critical_endgame(self):
        candidates = [
            {'kind': 'candidate', 'categorical': {'direction': 'attack'}, 'numbers': {}, 'refs': {}},
            {'kind': 'candidate', 'categorical': {'direction': 'spell'}, 'numbers': {}, 'refs': {}},
            {'kind': 'candidate', 'categorical': {'direction': 'refine'}, 'numbers': {}, 'refs': {}},
        ]
        obs = _make_obs('sage', own_gem=0, own_crystal=5, candidates=candidates)

        # 1) Fast mode: raw greedy favors refine (idx=2); guardrail redirects to idx=1 and counts it.
        engine_fast = _make_engine([0.2, 0.8, 5.0])
        res_fast = engine_fast._choose_on_worker(0, obs, None, 'fast', srv.SEARCH_PRESETS['fast'])
        self.assertEqual(res_fast['choice'], 1)
        self.assertEqual(res_fast['greedy'], 1)
        self.assertEqual(engine_fast.stats['guardedDecisions'], 1)
        health = engine_fast.health()
        self.assertTrue(health['guardGemOnlyRefine'])
        self.assertEqual(health['stats']['guardedDecisions'], 1)

        # 2) Deep mode: even when refine has high score / high rollout value, it must never enter candIndices.
        engine_deep = _make_engine([1.0, 0.9, 2.5], rewards_by_cand={0: 0.0, 1: 0.2, 2: 0.99})
        ctx_normal = _make_search_ctx('sage', stage='direction', own_morale=15)
        res_deep = engine_deep._choose_on_worker(0, obs, ctx_normal, 'deep', srv.SEARCH_PRESETS['deep'])
        self.assertTrue(res_deep['searched'])
        self.assertNotIn(2, res_deep['candIndices'])
        self.assertEqual(set(res_deep['candIndices']), {0, 1})
        self.assertNotEqual(res_deep['choice'], 2)
        self.assertEqual(engine_deep.stats['guardedDecisions'], 1)
        forced_indices = {job['forced'][-1]['index'] for job in engine_deep._runtime.last_jobs}
        self.assertNotIn(2, forced_indices)

        # 3) Deep mode + critical_endgame (eff_min_p == 0.0, eff_top_k == 4):
        #    blocked index 2 must STILL be excluded from order and candIndices even if raw greedy is unblocked.
        engine_crit = _make_engine([3.0, 0.1, 0.5], rewards_by_cand={0: 0.1, 1: 0.0, 2: 0.99})
        ctx_crit = _make_search_ctx('sage', stage='direction', own_morale=1)
        res_crit = engine_crit._choose_on_worker(0, obs, ctx_crit, 'deep', srv.SEARCH_PRESETS['deep'])
        self.assertTrue(res_crit['criticalEndgame'])
        self.assertTrue(res_crit['searched'])
        self.assertNotIn(2, res_crit['candIndices'])
        self.assertEqual(set(res_crit['candIndices']), {0, 1})
        self.assertNotEqual(res_crit['choice'], 2)
        self.assertEqual(engine_crit.stats['guardedDecisions'], 0)

        # 4) Toggle off (--no-guard-gem-only-refine): original refine choice is untouched and /health reflects false.
        engine_off = _make_engine([0.2, 0.8, 5.0], guard_gem_only_refine=False)
        res_off = engine_off._choose_on_worker(0, obs, None, 'fast', srv.SEARCH_PRESETS['fast'])
        self.assertEqual(res_off['choice'], 2)
        self.assertFalse(engine_off.health()['guardGemOnlyRefine'])
        self.assertEqual(engine_off.stats['guardedDecisions'], 0)

    def test_sage_one_gem_two_crystal_fees_blocks_all_crystal_options_leaving_1g0c(self):
        # At root with 1g2c, refining is still allowed because own team has 1 gem.
        root_cands = [
            {'kind': 'candidate', 'categorical': {'direction': 'attack'}, 'numbers': {}, 'refs': {}},
            {'kind': 'candidate', 'categorical': {'direction': 'refine'}, 'numbers': {}, 'refs': {}},
        ]
        root_obs = _make_obs('sage', own_gem=1, own_crystal=2, candidates=root_cands)
        self.assertEqual(srv.gem_only_refine_blocked(root_obs), set())

        # At fees sub-step, 1g1c / 0g2c / 0g1c are all blocked, leaving only 1g0c (idx=0).
        fee_cands = [
            {'kind': 'candidate', 'categorical': {'type': 'refine'}, 'numbers': {'gem': 1, 'crystal': 0}, 'refs': {}},
            {'kind': 'candidate', 'categorical': {'type': 'refine'}, 'numbers': {'gem': 1, 'crystal': 1}, 'refs': {}},
            {'kind': 'candidate', 'categorical': {'type': 'refine'}, 'numbers': {'gem': 0, 'crystal': 2}, 'refs': {}},
            {'kind': 'candidate', 'categorical': {'type': 'refine'}, 'numbers': {'gem': 0, 'crystal': 1}, 'refs': {}},
        ]
        fee_obs = _make_obs('sage', own_gem=1, own_crystal=2, candidates=fee_cands)
        self.assertEqual(srv.gem_only_refine_blocked(fee_obs), {1, 2, 3})

        engine = _make_engine([0.1, 2.0, 5.0, 3.0])
        ctx = _make_search_ctx('sage', stage='fees', own_morale=1)
        res = engine._choose_on_worker(0, fee_obs, ctx, 'deep', srv.SEARCH_PRESETS['deep'])
        self.assertEqual(res['choice'], 0)
        self.assertEqual(res['greedy'], 0)
        self.assertFalse(res['searched'])
        self.assertEqual(engine.stats['guardedDecisions'], 1)

    def test_non_gem_only_heroes_are_completely_unaffected(self):
        root_cands = [
            {'kind': 'candidate', 'categorical': {'direction': 'attack'}, 'numbers': {}, 'refs': {}},
            {'kind': 'candidate', 'categorical': {'direction': 'refine'}, 'numbers': {}, 'refs': {}},
        ]
        fee_cands = [
            {'kind': 'candidate', 'categorical': {'type': 'refine'}, 'numbers': {'gem': 1, 'crystal': 0}, 'refs': {}},
            {'kind': 'candidate', 'categorical': {'type': 'refine'}, 'numbers': {'gem': 0, 'crystal': 2}, 'refs': {}},
        ]

        for hero in ('elementalist', 'trickHolyArcher', 'orchestraLeader'):
            self.assertNotIn(hero, srv.GEM_ONLY_HEROES)

            root_obs = _make_obs(hero, own_gem=0, own_crystal=5, candidates=root_cands)
            engine_root = _make_engine([0.2, 4.0])
            res_root = engine_root._choose_on_worker(0, root_obs, None, 'fast', srv.SEARCH_PRESETS['fast'])
            self.assertEqual(res_root['choice'], 1)
            self.assertEqual(engine_root.stats['guardedDecisions'], 0)

            # Deep critical endgame search still considers refine for crystal-using heroes.
            engine_deep = _make_engine([1.0, 0.9], rewards_by_cand={0: 0.0, 1: 0.5})
            ctx = _make_search_ctx(hero, stage='direction', own_morale=1)
            res_deep = engine_deep._choose_on_worker(0, root_obs, ctx, 'deep', srv.SEARCH_PRESETS['deep'])
            self.assertIn(1, res_deep['candIndices'])
            self.assertEqual(res_deep['choice'], 1)
            self.assertEqual(engine_deep.stats['guardedDecisions'], 0)

            fee_obs = _make_obs(hero, own_gem=1, own_crystal=2, candidates=fee_cands)
            engine_fee = _make_engine([0.2, 4.0])
            res_fee = engine_fee._choose_on_worker(0, fee_obs, None, 'fast', srv.SEARCH_PRESETS['fast'])
            self.assertEqual(res_fee['choice'], 1)
            self.assertEqual(engine_fee.stats['guardedDecisions'], 0)

    def test_failsafe_allows_refine_when_it_is_the_only_legal_candidate(self):
        # Single-candidate root refine for Sage 0g5c -> fail-safe must pass through without error or NaN.
        only_root = [{'kind': 'candidate', 'categorical': {'direction': 'refine'}, 'numbers': {}, 'refs': {}}]
        obs_root = _make_obs('sage', own_gem=0, own_crystal=5, candidates=only_root)
        engine_root = _make_engine([1.5])
        res_root = engine_root._choose_on_worker(0, obs_root, None, 'fast', srv.SEARCH_PRESETS['fast'])
        self.assertEqual(res_root['choice'], 0)
        self.assertEqual(res_root['top1Prob'], 1.0)
        self.assertEqual(engine_root.stats['guardedDecisions'], 0)

        # All-crystal fees (0g2c) where every candidate has crystal > 0 -> fail-safe preserves normal selection.
        only_crystal_fees = [
            {'kind': 'candidate', 'categorical': {'type': 'refine'}, 'numbers': {'gem': 0, 'crystal': 1}, 'refs': {}},
            {'kind': 'candidate', 'categorical': {'type': 'refine'}, 'numbers': {'gem': 0, 'crystal': 2}, 'refs': {}},
        ]
        obs_fees = _make_obs('sage', own_gem=0, own_crystal=2, candidates=only_crystal_fees)
        engine_fees = _make_engine([0.2, 1.8])
        res_fees = engine_fees._choose_on_worker(0, obs_fees, None, 'fast', srv.SEARCH_PRESETS['fast'])
        self.assertEqual(res_fees['choice'], 1)
        self.assertEqual(engine_fees.stats['guardedDecisions'], 0)


def _card(card_type='attack', zone='hand', **traits):
    return {'kind': 'card', 'refs': {'owner': [0]},
            'categorical': {'zone': zone, 'type': card_type, **traits}}


def _skill_obs(skill, *cards, hero='windSwordmaster', gem=0, opponents=(), **state):
    obs = _make_obs(hero, 0, 0, [{'categorical': {'value': v}} for v in (True, False)])
    entities = obs['entities']
    entities[0]['categorical'] = {'type': 'skillChoice', 'skill': skill}
    count = sum(c['categorical']['zone'] == 'hand' for c in cards)
    entities.append({'kind': 'player', 'numbers': {'seat': 0, 'gem': gem, 'handCount': count}})
    for seat, n in enumerate(opponents, 1):
        entities.append({'kind': 'player', 'categorical': {'team': 'opponent'},
                         'numbers': {'seat': seat, 'handCount': n}})
    entities.extend(cards)
    for field, value in state.items():
        numeric = type(value) is int
        entities.append({'kind': 'heroState', 'refs': {'owner': [0]},
                         'categorical': {'field': field, 'value': None if numeric else value},
                         'numbers': {'value': value} if numeric else {}})
    return obs


class ExtraActionGuardTests(unittest.TestCase):
    def check(self, blocked, *args, **kwargs):
        obs = _skill_obs(*args, **kwargs)
        self.assertEqual(srv.useless_extra_action_blocked(obs), {0} if blocked else set())

    def test_attack_required(self):
        for skill in ('swordShadow', 'divinePursuit', 'thoughtlessStrike', 'spellExcitation',
                      'envyPursuit', 'doubleShadow', 'speedBlessing'):
            with self.subTest(skill=skill):
                self.check(True, skill, _card('spell', name='holyLight'), hero='prayer')
                self.check(False, skill, _card(), hero='prayer')

    def test_envy_target(self):
        self.check(True, 'envyPursuit', _card(), opponents=[1, 0, 1])
        self.check(False, 'envyPursuit', _card(), opponents=[1, 2, 1])

    def test_speed_blessing(self):
        for hero in ('adventurer', 'trickAdventurer', 'witchHunter', 'magicArcher', 'windSwordmaster',
                     'bloodSwordSpirit', 'swordEmperor', 'swordWitch', 'chronicler', 'mystic'):
            self.check(False, 'speedBlessing', hero=hero)
        reserve = _card(zone='covered', pile='blessing')
        self.check(False, 'speedBlessing', reserve, hero='elfArcher', form='elfBlessing')
        self.check(True, 'speedBlessing', reserve, hero='elfArcher')

    def test_mana_tide(self):
        light = _card('spell', name='holyLight')
        self.check(True, 'manaTide', light, hero='prayer')
        self.check(False, 'manaTide', light, hero='prayer', form='prayer', prayerRunes=1)
        self.check(False, 'manaTide', _card('spell', name='poison'), hero='prayer')
        for skill in ('powerBlessing', 'speedBlessing'):
            self.check(False, 'manaTide', _card(uniqueSkills=[skill]), hero='prayer')
        self.check(False, 'manaTide', light, hero='sage')

    def test_technique_intent(self):
        self.check(True, 'techniqueIntent', _card(fates=['Y']), _card('spell', fates=['J']))
        self.check(False, 'techniqueIntent', _card(fates=['J']))
        self.check(False, 'techniqueIntent', gem=1, severanceUsed=False)
        self.check(True, 'techniqueIntent', gem=1, severanceUsed=True)

    def test_double_shadow(self):
        self.check(True, 'doubleShadow', _card(elements=['fire']), hitElement='wind')
        self.check(False, 'doubleShadow', _card(elements=['fire', 'wind']), hitElement='wind')

    def test_exemptions_and_candidate_safety(self):
        self.check(False, 'scarletFlash')
        self.check(False, 'swordShadow', _card(zone='status', effect='absoluteRealm'))
        obs = _skill_obs('swordShadow')
        obs['entities'].append({'kind': 'extraAction', 'categorical': {'type': 'spell'}})
        self.assertEqual(srv.useless_extra_action_blocked(obs), set())
        obs['entities'][-1]['categorical']['type'] = 'attack'
        obs['candidates'].reverse()
        self.assertEqual(srv.useless_extra_action_blocked(obs), {1})
        obs['candidates'][0]['categorical']['value'] = 0
        self.assertEqual(srv.useless_extra_action_blocked(obs), set())
        obs = _skill_obs('swordShadow')
        obs['entities'][0]['categorical']['type'] = 'numberChoice'
        self.assertEqual(srv.useless_extra_action_blocked(obs), set())

    def test_cli_greedy_and_health(self):
        obs = _skill_obs('swordShadow', _card('spell', name='holyLight'))
        for enabled in (True, False):
            argv = ['serve'] if enabled else ['serve', '--no-guard-useless-extra-action']
            with patch.object(sys, 'argv', argv), patch.object(srv, 'V36SearchEngine') as ctor, \
                    patch.object(srv, 'ThreadingHTTPServer'), patch('builtins.print'):
                ctor.return_value.health.return_value = {}
                srv.main()
            engine = _make_engine([2.57, 0])
            engine.guard_useless_extra_action = ctor.call_args.kwargs['guard_useless_extra_action']
            result = engine._choose_on_worker(0, obs, None, 'deep', srv.SEARCH_PRESETS['deep'])
            self.assertEqual(result['choice'], int(enabled))
            engine.model = _FakeModel([0, 2])
            engine._choose_on_worker(0, obs, None, 'deep', srv.SEARCH_PRESETS['deep'])
            health = engine.health()
            self.assertIs(health['guardUselessExtraAction'], enabled)
            for key in ('guardedDecisions', 'guardedExtraActionDecisions'):
                self.assertEqual(health['stats'][key], int(enabled))


class _ScriptedRuntime:
    """Fake runtime supporting sequenced responses for rollout observability tests."""

    def __init__(self, handlers):
        self.handlers = list(handlers)
        self.calls = []

    def run(self, _model, _vocab, jobs, **kwargs):
        self.calls.append((list(jobs), dict(kwargs)))
        handler = self.handlers.pop(0)
        return handler(jobs, kwargs)


class RolloutObservabilityTests(unittest.TestCase):
    def test_valid_search_reports_zero_invalid_and_effective_search_node(self):
        cands = [
            {'kind': 'candidate', 'categorical': {'direction': 'attack'}, 'numbers': {}, 'refs': {}},
            {'kind': 'candidate', 'categorical': {'direction': 'spell'}, 'numbers': {}, 'refs': {}},
        ]
        obs = _make_obs('lawgiver', own_gem=1, own_crystal=1, candidates=cands)
        ctx = _make_search_ctx('lawgiver', stage='direction', own_morale=12)
        engine = _make_engine([0.8, 0.7], rewards_by_cand={0: 0.1, 1: 0.3})

        res = engine._choose_on_worker(0, obs, ctx, 'deep', srv.SEARCH_PRESETS['deep'])
        self.assertTrue(res['searched'])
        self.assertEqual(res['attempted_rollouts'], 32)
        self.assertEqual(res['invalid_rollouts'], 0)
        self.assertEqual(res['invalid_rollout_rate'], 0.0)
        self.assertEqual(res['effective_search_nodes'], 1)
        self.assertEqual(res['validRollouts'], 32)
        self.assertEqual(res['totalRollouts'], 32)

        stats = engine.health()['stats']
        self.assertEqual(stats['attempted_rollouts'], 32)
        self.assertEqual(stats['invalid_rollouts'], 0)
        self.assertEqual(stats['invalid_rollout_rate'], 0.0)
        self.assertEqual(stats['effective_search_nodes'], 1)
        self.assertEqual(stats['validRate'], 1.0)

    def test_failed_rollouts_expose_invalid_rate_and_zero_effective_nodes(self):
        cands = [
            {'kind': 'candidate', 'categorical': {'direction': 'attack'}, 'numbers': {}, 'refs': {}},
            {'kind': 'candidate', 'categorical': {'direction': 'spell'}, 'numbers': {}, 'refs': {}},
        ]
        obs = _make_obs('lawgiver', own_gem=1, own_crystal=1, candidates=cands)
        ctx = _make_search_ctx('lawgiver', stage='direction', own_morale=12)
        engine = _make_engine([0.8, 0.7])

        # Simulate silent worker failures (e.g. snapshot restore assertion error) on all rollouts.
        def all_failed(jobs, _kwargs):
            return {
                'results': [
                    {'failed': True, 'forcedUsed': -1, 'terminated': False, 'rewards': None}
                    for _ in jobs
                ],
            }

        engine._runtime = _ScriptedRuntime([all_failed])
        res = engine._choose_on_worker(0, obs, ctx, 'deep', srv.SEARCH_PRESETS['deep'])
        self.assertTrue(res['searched'])
        self.assertEqual(res['attempted_rollouts'], 32)
        self.assertEqual(res['invalid_rollouts'], 32)
        self.assertEqual(res['invalid_rollout_rate'], 1.0)
        self.assertEqual(res['effective_search_nodes'], 0)
        self.assertEqual(res['validRollouts'], 0)
        self.assertEqual(res['totalRollouts'], 32)

        stats = engine.health()['stats']
        self.assertEqual(stats['searchedNodes'], 1)
        self.assertEqual(stats['effective_search_nodes'], 0)
        self.assertEqual(stats['attempted_rollouts'], 32)
        self.assertEqual(stats['invalid_rollouts'], 32)
        self.assertEqual(stats['invalid_rollout_rate'], 1.0)
        self.assertEqual(stats['validRate'], 0.0)

    def test_critical_endgame_unifies_initial_two_ply_and_survival_probe_rollouts(self):
        cands = [
            {'kind': 'candidate', 'categorical': {'direction': 'attack'}, 'numbers': {}, 'refs': {}},
            {'kind': 'candidate', 'categorical': {'direction': 'spell'}, 'numbers': {}, 'refs': {}},
        ]
        obs = _make_obs('windSwordmaster', own_gem=1, own_crystal=2, candidates=cands)
        ctx = _make_search_ctx('windSwordmaster', stage='direction', own_morale=1)
        engine = _make_engine([0.9, 0.8])

        # 1) Initial batch (32 jobs): 30 valid (all -1.0 -> triggers critical dead-end escape), 2 failed.
        def batch1(jobs, _kwargs):
            results = []
            for i, job in enumerate(jobs):
                if i < 2:
                    results.append({'failed': True, 'forcedUsed': -1})
                else:
                    results.append({
                        'failed': False,
                        'forcedUsed': len(job['forced']),
                        'terminated': False,
                        'rolloutLeafValue': -1.0,
                    })
            return {'results': results}

        # 2) 2-ply discovery probe (not a rollout valuation): returns 2 target sub-choices.
        def sub_probe(jobs, _kwargs):
            return {
                'results': [
                    {
                        'forcedUsed': len(job['forced']),
                        'branchInfo': {'status': 'node'},
                        'choices': list(job['forced']),
                        'recorded': [{
                            'record': {'seat': 0, 'requestType': 'action', 'stage': 'target'},
                            'choice': 0,
                            'search': {'candIndices': [0, 1]},
                        }],
                    }
                    for job in jobs
                ],
            }

        # 3) 2-ply valuation batch (2 sub-choices * 16 worlds = 32 jobs): 29 valid (-1.0, no escape), 3 invalid.
        def batch2_r2(jobs, _kwargs):
            results = []
            for i, job in enumerate(jobs):
                if i < 3:
                    results.append({'failed': False, 'forcedUsed': 0})  # forcedUsed mismatch -> invalid
                else:
                    results.append({
                        'failed': False,
                        'forcedUsed': len(job['forced']),
                        'terminated': False,
                        'rolloutLeafValue': -1.0,
                    })
            return {'results': results}

        # 4) Survival probe batch (T=1.0, 32 jobs): 31 valid (still no override), 1 missing leaf value -> invalid.
        def batch3_probe(jobs, kwargs):
            self.assertEqual(kwargs.get('evaluation_temperature'), 1.0)
            results = []
            for i, job in enumerate(jobs):
                if i == 0:
                    results.append({'failed': False, 'forcedUsed': len(job['forced']), 'terminated': False})
                else:
                    results.append({
                        'failed': False,
                        'forcedUsed': len(job['forced']),
                        'terminated': False,
                        'rolloutLeafValue': -1.0,
                    })
            return {'results': results}

        engine._runtime = _ScriptedRuntime([batch1, sub_probe, batch2_r2, batch3_probe])
        res = engine._choose_on_worker(0, obs, ctx, 'deep', srv.SEARCH_PRESETS['deep'])

        # Total rollouts across all 3 valuation batches: 32 + 32 + 32 = 96; invalid: 2 + 3 + 1 = 6; valid: 90.
        self.assertEqual(res['attempted_rollouts'], 96)
        self.assertEqual(res['invalid_rollouts'], 6)
        self.assertEqual(res['validRollouts'], 90)
        self.assertEqual(res['totalRollouts'], 96)
        self.assertEqual(res['invalid_rollout_rate'], round(6 / 96, 4))
        self.assertEqual(res['effective_search_nodes'], 1)

        stats = engine.health()['stats']
        self.assertEqual(stats['attempted_rollouts'], 96)
        self.assertEqual(stats['invalid_rollouts'], 6)
        self.assertEqual(stats['invalid_rollout_rate'], round(6 / 96, 4))
        self.assertEqual(stats['effective_search_nodes'], 1)
        self.assertEqual(stats['validRate'], round(90 / 96, 4))

    def test_fast_mode_and_runtime_fallback_metrics(self):
        cands = [
            {'kind': 'candidate', 'categorical': {'direction': 'attack'}, 'numbers': {}, 'refs': {}},
            {'kind': 'candidate', 'categorical': {'direction': 'spell'}, 'numbers': {}, 'refs': {}},
        ]
        obs = _make_obs('berserker', own_gem=0, own_crystal=0, candidates=cands)
        ctx = _make_search_ctx('berserker', stage='direction', own_morale=15)

        engine = _make_engine([0.8, 0.7])
        res_fast = engine._choose_on_worker(0, obs, ctx, 'fast', srv.SEARCH_PRESETS['fast'])
        self.assertFalse(res_fast['searched'])
        self.assertEqual(res_fast['attempted_rollouts'], 0)
        self.assertEqual(res_fast['invalid_rollouts'], 0)
        self.assertEqual(res_fast['invalid_rollout_rate'], 0.0)
        self.assertEqual(res_fast['effective_search_nodes'], 0)

        def explode(_jobs, _kwargs):
            raise RuntimeError('worker pool crash')

        engine._runtime = _ScriptedRuntime([explode])
        res_err = engine._choose_on_worker(0, obs, ctx, 'deep', srv.SEARCH_PRESETS['deep'])
        self.assertFalse(res_err['searched'])
        self.assertIn('worker pool crash', res_err['searchFallback'])
        self.assertEqual(res_err['attempted_rollouts'], 32)
        self.assertEqual(res_err['invalid_rollouts'], 32)
        self.assertEqual(res_err['invalid_rollout_rate'], 1.0)
        self.assertEqual(res_err['effective_search_nodes'], 0)
        stats = engine.health()['stats']
        self.assertEqual(stats['fallbacks'], 1)
        self.assertEqual(stats['attempted_rollouts'], 32)
        self.assertEqual(stats['invalid_rollouts'], 32)
        self.assertEqual(stats['invalid_rollout_rate'], 1.0)
        self.assertEqual(stats['effective_search_nodes'], 0)


if __name__ == '__main__':
    unittest.main()

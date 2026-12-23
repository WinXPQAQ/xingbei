"""Local V3.6 Neural Policy + Belief-Guided Determinized Team Search HTTP server.

Uses the local entity-v3.6 checkpoint (Actor + CTDE V_priv Critic + Legal Belief Head)
and a persistent warm GameRuntime pool tuned for Apple Silicon CPU execution.
"""
import argparse
import asyncio
import collections
from concurrent.futures import ThreadPoolExecutor
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import math
from pathlib import Path
import sys
import threading
import time
import traceback

import torch


REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_SOURCE_ROOT = REPO_ROOT / 'research' / 'ai' / '2026-11-15-branch-targets' / 'source'
DEFAULT_MODELS_DIR = REPO_ROOT / 'models'
DEFAULT_CHECKPOINT = DEFAULT_MODELS_DIR / 'v8-exit-g08-72h.pt'
DEFAULT_VDRAFT_CHECKPOINT = DEFAULT_MODELS_DIR / 'vdraft-v3-best.pt'
DEFAULT_BP_CHECKPOINT = DEFAULT_MODELS_DIR / 'bp-policy-v3-best.pt'

MAX_BODY_BYTES = 16 * 1024 * 1024
SESSION_LIMIT = 128
SESSION_SECONDS = 7200

SEARCH_PRESETS = {
    'fast': {
        'label': '极速',
        'description': '纯神经网络直出 (~7ms)',
        'horizon': 0,
        'samples': 0,
        'top_k': 1,
        'max_top1_prob': 0.0,
        'min_cand_prob': 1.0,
        'margin': 0.10,
        'z': 1.65,
    },
    'search': {
        'label': '思考(H6)',
        'description': '信念引导1轮前瞻 + CTDE价值评估 (~1.5s)',
        'horizon': 6,
        'samples': 12,
        'top_k': 3,
        'max_top1_prob': 0.82,
        'min_cand_prob': 0.05,
        'margin': 0.08,
        'z': 1.65,
    },
    'deep': {
        'label': '深度(H12)',
        'description': '信念引导2轮前瞻 + 16世界配对检验 (~3.2s)',
        'horizon': 12,
        'samples': 16,
        'top_k': 3,
        'max_top1_prob': 0.88,
        'min_cand_prob': 0.04,
        'margin': 0.06,
        'z': 1.75,
    },
}


def validate_v3_routing(observation):
    v3 = observation.get('v3')
    if not isinstance(v3, dict):
        raise ValueError('Missing V3 routing metadata on observation')
    count = len(observation['candidates'])
    if not isinstance(v3.get('hero'), str):
        raise ValueError('Invalid V3 hero')
    ordinary = v3.get('ordinary')
    if not isinstance(ordinary, list) or len(ordinary) != count or any(type(v) is not bool for v in ordinary):
        raise ValueError('Invalid V3 ordinary flags')
    roster = v3.get('roster')
    teams = v3.get('teams')
    action_family = v3.get('actionFamily')
    if not isinstance(roster, list) or len(roster) != 6 or any(not isinstance(h, str) for h in roster):
        raise ValueError('Invalid V3 roster')
    if not isinstance(teams, list) or len(teams) != 6 or any(type(t) is not int or t not in (0, 1) for t in teams):
        raise ValueError('Invalid V3 teams')
    if not isinstance(action_family, list) or len(action_family) != count or any(type(f) is not int for f in action_family):
        raise ValueError('Invalid V3 actionFamily')


def is_searchable_request(search_ctx, num_cands):
    if not isinstance(search_ctx, dict) or not search_ctx.get('canSearch'):
        return False
    if num_cands < 2:
        return False
    if not isinstance(search_ctx.get('snapshot'), dict) or not isinstance(search_ctx.get('startConfig'), dict):
        return False
    req_type = search_ctx.get('requestType')
    if req_type in ('action', 'response', 'healing'):
        return True
    if search_ctx.get('optional') is True and req_type != 'overflow':
        return True
    return False


def is_critical_endgame(search_ctx):
    """Pure game-end proximity check (no card/hero heuristics) to unlock endgame search."""
    if not isinstance(search_ctx, dict):
        return False
    snap = search_ctx.get('snapshot')
    if not isinstance(snap, dict):
        return False
    teams = snap.get('teams')
    players = snap.get('players')
    seat = search_ctx.get('seat')
    if not isinstance(teams, dict) or not isinstance(players, list) or not isinstance(seat, int):
        return False
    if not 0 <= seat < len(players):
        return False
    team_name = players[seat].get('team')
    if team_name not in ('red', 'blue'):
        return False
    own = teams.get(team_name) or {}
    enemy = teams.get('blue' if team_name == 'red' else 'red') or {}
    return (
        int(own.get('morale', 15)) <= 2
        or int(enemy.get('morale', 15)) <= 2
        or int(own.get('cups', 0)) >= 4
        or int(enemy.get('cups', 0)) >= 4
    )


def build_rollout_jobs(search_ctx, cand_indices, belief_weights, preset, revision, seed_counter, start_k=0):
    start_state = search_ctx['snapshot']
    start_config = search_ctx['startConfig']
    hero_ids = start_config.get('heroIds') or [p['hero']['id'] for p in start_state.get('players', [])]
    if len(hero_ids) != 6:
        raise ValueError('Snapshot startConfig missing 6 heroIds')
    start_config = {**start_config, 'heroIds': list(hero_ids), 'ruleVariant': 'standard'}
    seat = int(search_ctx['seat'])
    req_type = str(search_ctx['requestType'])
    stage = search_ctx.get('stage')
    prefix = list(search_ctx.get('prefix') or [])
    base_seed = int(start_config.get('seed', 1)) % (2 ** 31)
    start_seat = int(start_state.get('current', 0))
    samples = int(preset['samples'])
    horizon = int(preset['horizon'])

    jobs = []
    owners = []
    for cand_idx in cand_indices:
        entry = {'playerId': seat, 'type': req_type, 'index': int(cand_idx)}
        if stage is not None:
            entry['stage'] = stage
        f_prefix = prefix + [entry]
        for k in range(start_k, samples):
            # Common Random Numbers (CRN): identical resampling seed k across sibling candidates.
            r_seed = (710202605 + seed_counter * 100003 + k * 97) % (2 ** 31)
            resample = {'seat': seat, 'seed': r_seed, 'strictPublic': True}
            if belief_weights is not None:
                resample['weights'] = belief_weights
            jobs.append({
                'seed': base_seed,
                'heroIds': list(hero_ids),
                'start': start_seat,
                'startState': start_state,
                'startConfig': start_config,
                'revision': revision,
                'ruleVariant': 'standard',
                'decisionMode': 'hierarchical-v3',
                'mixedSeatsV3': True,
                'menuVersion': 'hero-menus-v3.3',
                'enablePublicFaceMemory': True,
                'seatPolicies': ['model'] * 6,
                'profile': False,
                'capture': False,
                'forced': f_prefix,
                'resample': resample,
                'rolloutHorizon': horizon,
                'rolloutValueMode': 'priv',
            })
            owners.append((int(cand_idx), k))
    return jobs, owners


def rollout_metrics(total, invalid, effective):
    return dict(attempted_rollouts=total, invalid_rollouts=invalid,
                effective_search_nodes=effective,
                invalid_rollout_rate=invalid / total if total else 0.0)


def valid_values(owners, jobs, results):
    """Missing results and divergent prefixes cannot contribute to a paired test."""
    for owner, job, result in zip(owners, jobs, results):
        if not result or result.get('failed') or result.get('forcedUsed', 0) != len(job['forced']):
            continue
        if result.get('terminated') and result.get('rewards') is not None:
            value = result['rewards'].get(str(job['resample']['seat']))
        else:
            value = result.get('rolloutLeafValue')
        if value is not None and math.isfinite(float(value)):
            yield owner, max(-1.0, min(1.0, float(value)))


class V36SearchEngine:
    """Thread-safe wrapper owning the neural policy and warm GameRuntime pool."""

    def __init__(self, checkpoint_path, source_root, *, mode='search', workers=24, threads=4, batch_wait_ms=2, label=None, vdraft_path=None, bp_path=None, device='cpu'):
        entity_dir = str(source_root / 'training' / 'entity')
        if entity_dir not in sys.path:
            sys.path.insert(0, entity_dir)

        from model import SCHEMA, REFINE_V41_SENTINEL, TACTICAL_V38_SENTINEL, EntityPolicy, collate
        from pool import GameRuntime, spawn_simulator
        from search_v36 import select_search_choice
        from serve import validate_observation


        self.SCHEMA = SCHEMA
        self.REFINE_V41_SENTINEL = REFINE_V41_SENTINEL
        self.TACTICAL_V38_SENTINEL = TACTICAL_V38_SENTINEL
        self.collate = collate
        self.validate_observation = validate_observation
        self.select_search_choice = select_search_choice
        self.spawn_simulator = spawn_simulator

        torch.set_num_threads(threads)
        checkpoint_hash = hashlib.sha256()
        with checkpoint_path.open('rb') as source:
            for block in iter(lambda: source.read(1024 * 1024), b''):
                checkpoint_hash.update(block)
            source.seek(0)
            checkpoint = torch.load(source, map_location='cpu', weights_only=False)

        self.model, self.vocabulary = EntityPolicy.restore(checkpoint)
        requested_device = str(device or 'cpu').lower()
        if requested_device == 'auto':
            resolved_device = 'cuda' if torch.cuda.is_available() else 'cpu'
        elif requested_device == 'cuda':
            if not torch.cuda.is_available():
                raise RuntimeError('CUDA requested (--device cuda), but torch.cuda.is_available() is False')
            resolved_device = 'cuda'
        elif requested_device == 'cpu':
            resolved_device = 'cpu'
        else:
            raise ValueError(f'Unsupported device: {device}')

        self.device = resolved_device
        self.cuda_device_name = torch.cuda.get_device_name(0) if resolved_device == 'cuda' else None

        self.model.to(self.device).eval()
        self.digest = checkpoint_hash.hexdigest()
        self.architecture = checkpoint.get('architecture', 'entity-v3.6')
        self.decision_mode = checkpoint.get('transfer', {}).get('decision_mode', 'hierarchical-v3')
        self.revision = checkpoint.get('revision', 'v8-exit-distill')
        self.workers = workers
        self.threads = threads
        self.batch_wait_ms = batch_wait_ms
        self.mode = mode if mode in SEARCH_PRESETS else 'search'
        self.label = label or f'{checkpoint_path.stem}'

        self._config_lock = threading.Lock()
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix='v36-runtime')
        self._runtime = None
        self.stats = {
            'totalDecisions': 0,
            'searchedNodes': 0,
            'overrides': 0,
            'confirmed': 0,
            'fallbacks': 0,
            'totalRollouts': 0,
            'validRollouts': 0,
            'totalSearchMs': 0.0,
            'attempted_rollouts': 0, 'invalid_rollouts': 0, 'effective_search_nodes': 0,
        }

        def _init_runtime():
            rt = GameRuntime()
            rt.__enter__()
            # Pre-spawn warm Node simulator workers in parallel so the first search has zero cold-start lag.
            async def _warm():
                procs = await asyncio.gather(*(self.spawn_simulator() for _ in range(self.workers)))
                rt.pool.idle.extend(procs)
            rt.loop.run(_warm())
            self._runtime = rt

        self._executor.submit(_init_runtime).result()

    def close(self):
        def _shutdown():
            if self._runtime is not None:
                self._runtime.__exit__(None, None, None)
                self._runtime = None
        try:
            self._executor.submit(_shutdown).result(timeout=10)
        finally:
            self._executor.shutdown(wait=False)

    def get_mode(self):
        with self._config_lock:
            return self.mode

    def set_mode(self, mode):
        if mode not in SEARCH_PRESETS:
            raise ValueError(f'Unsupported searchMode: {mode}')
        with self._config_lock:
            self.mode = mode
            return self.mode

    def health(self):
        mode = self.get_mode()
        preset = SEARCH_PRESETS[mode]
        searched = self.stats['searchedNodes']
        total_r = self.stats['totalRollouts']
        return {
            'protocol': 'entity-v3.6',
            'schema': self.SCHEMA,
            'architecture': self.architecture,
            'decisionMode': self.decision_mode,
            'checkpointSha256': self.digest,
            'revision': self.revision,
            'label': f'{self.label} · {preset["label"]}',
            'baseLabel': self.label,
            'device': self.device,
            'workers': self.workers,
            'threads': self.threads,
            'hasBeliefHead': bool(getattr(self.model, 'v36_ctde', False)),
            'hasRefineV41': self.REFINE_V41_SENTINEL in self.vocabulary.ids,
            'hasTacticalV38': bool(self.TACTICAL_V38_SENTINEL in self.vocabulary.ids),
            'draftReady': False,
            'hasBpPolicy': bool(False),
            'searchMode': mode,
            'searchPresets': {
                k: {'label': v['label'], 'description': v['description'], 'horizon': v['horizon'], 'samples': v['samples']}
                for k, v in SEARCH_PRESETS.items()
            },
            'stats': {
                'totalDecisions': self.stats['totalDecisions'],
                'searchedNodes': searched,
                'overrides': self.stats['overrides'],
                'confirmed': self.stats['confirmed'],
                'fallbacks': self.stats['fallbacks'],
                **rollout_metrics(self.stats['attempted_rollouts'], self.stats['invalid_rollouts'],
                                  self.stats['effective_search_nodes']),
                'avgSearchMs': round(self.stats['totalSearchMs'] / searched, 1) if searched else 0.0,
                'validRate': round(self.stats['validRollouts'] / total_r, 4) if total_r else 1.0,
            },
        }

    def choose(self, seat, observation, search_ctx=None, requested_mode=None):
        self.validate_observation(observation)
        validate_v3_routing(observation)
        active_mode = requested_mode if requested_mode in SEARCH_PRESETS else self.get_mode()
        preset = SEARCH_PRESETS[active_mode]
        return self._executor.submit(self._choose_on_worker, seat, observation, search_ctx, active_mode, preset).result()

    def _choose_on_worker(self, seat, observation, search_ctx, active_mode, preset):
        t0 = time.perf_counter()
        num_cands = len(observation['candidates'])
        batch = self.collate([observation], self.vocabulary, self.device)
        with torch.inference_mode():
            logits, belief_delta = self.model.policy_and_belief_logits(batch)
            if not torch.isfinite(logits).all():
                raise ValueError('Model returned nonfinite candidate scores')
            probs = logits[0].softmax(-1).cpu().tolist()[:num_cands]
            greedy = int(logits[0].argmax(-1).item())
            belief_exp = (
                belief_delta[0].clamp(-6.0, 6.0).exp().cpu().tolist()
                if belief_delta is not None else None
            )

        if not 0 <= greedy < num_cands:
            raise ValueError('Model returned an invalid candidate')

        self.stats['totalDecisions'] += 1
        top1_prob = float(probs[greedy])
        order = sorted(range(num_cands), key=lambda idx: -probs[idx])
        searchable = (
            preset['samples'] > 0
            and preset['horizon'] > 0
            and is_searchable_request(search_ctx, num_cands)
        )
        req_type = search_ctx.get('requestType') if isinstance(search_ctx, dict) else None
        req_stage = search_ctx.get('stage') if isinstance(search_ctx, dict) else None
        critical_endgame = (
            searchable
            and req_type in ('action', 'response', 'healing')
            and is_critical_endgame(search_ctx)
        )
        top_k = max(2, int(preset['top_k']))
        if critical_endgame:
            eff_max_top1 = 1.01
            eff_min_p = 0.0
            eff_top_k = max(top_k, 4) if (req_type == 'action' and req_stage == 'direction') else top_k
        else:
            eff_max_top1 = float(preset['max_top1_prob'])
            eff_min_p = float(preset['min_cand_prob'])
            eff_top_k = top_k

        cand_indices = [greedy] + [idx for idx in order if idx != greedy and probs[idx] >= eff_min_p][:eff_top_k - 1]

        can_search = (
            searchable
            and top1_prob < eff_max_top1
            and len(cand_indices) >= 2
        )

        # Research only. Compare the original gate on these exact decisions.
        original_search = can_search
        gate = search_ctx.get('subGate') if preset.get('track1') else None
        if gate and search_ctx.get('canSearch') and num_cands >= 2:
            cand_indices = order[:gate['topK']]
            can_search = top1_prob < gate['maxTop1Prob']
        self.stats['originalEligible'] = self.stats.get('originalEligible', 0) + int(original_search)
        self.stats['eligible'] = self.stats.get('eligible', 0) + int(can_search)
        if not can_search or preset.get('capped'):
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            return {
                'choice': greedy,
                'greedy': greedy,
                'searched': False,
                'overridden': False,
                'confirmed': False,
                'searchMode': active_mode,
                'top1Prob': round(top1_prob, 4),
                'latencyMs': round(elapsed_ms, 1),
            }

        belief_weights = (
            {str((seat + offset) % 6): belief_exp[offset - 1] for offset in range(1, 6)}
            if belief_exp is not None else None
        )
        # The same game seed and turn prefix always get the same CRN worlds.
        world_key = [search_ctx['startConfig'].get('seed',1),seat,search_ctx.get('prefix',[])]
        world_seed = int.from_bytes(hashlib.sha256(json.dumps(world_key,sort_keys=True).encode()).digest()[:4],'big')
        attempted = valid = 0

        def measured(jobs, **options):
            nonlocal attempted
            attempted += len(jobs)
            return self._runtime.run(self.model, self.vocabulary, jobs, **options)

        def values(owners, jobs, output):
            nonlocal valid
            for item in valid_values(owners, jobs, output['results']):
                valid += 1
                yield item

        def record(effective):
            metrics = rollout_metrics(attempted, attempted - valid, int(effective))
            for key in ('attempted_rollouts', 'invalid_rollouts', 'effective_search_nodes'):
                self.stats[key] = self.stats.get(key, 0) + metrics[key]
            return metrics

        try:
            rollout_jobs, owners = build_rollout_jobs(
                search_ctx, cand_indices, belief_weights, preset, self.revision, world_seed,
            )
            roll_out = measured(rollout_jobs,
                workers=min(self.workers, len(rollout_jobs)),
                device=self.device,
                models={},
                binary=True,
                batch_wait_ms=self.batch_wait_ms,
            )
        except Exception as err:
            self.stats['fallbacks'] += 1
            print(f'[v36-search] fallback to greedy: {err}', file=sys.stderr, flush=True)
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            return {
                'choice': greedy,
                'greedy': greedy,
                'searched': False,
                'overridden': False,
                'confirmed': False,
                'searchMode': active_mode,
                **record(False),
                'searchFallback': str(err)[:160],
                'top1Prob': round(top1_prob, 4),
                'latencyMs': round(elapsed_ms, 1),
            }

        values_by_cand = collections.defaultdict(dict)
        valid_rollouts = 0
        for (cand_idx, k), value in values(owners, rollout_jobs, roll_out):
            values_by_cand[cand_idx][k] = value
            valid_rollouts += 1

        chosen, info = self.select_search_choice(
            cand_indices,
            greedy,
            values_by_cand,
            margin=float(preset['margin']),
            z=float(preset['z']),
        )
        stage2_ms = None
        alt = info.get('resample_alt')
        if gate and alt is not None and valid_rollouts == len(rollout_jobs):
            before = time.perf_counter()
            pair = [greedy, alt]
            extra, keys = build_rollout_jobs(search_ctx, pair, belief_weights, dict(preset, samples=32),
                                             self.revision, world_seed, start_k=16)
            output = measured(extra, workers=self.workers, device=self.device,
                              models={}, binary=True, batch_wait_ms=self.batch_wait_ms)
            for (ci, k), value in values(keys, extra, output):
                values_by_cand[ci][k] = value
            if all(len(values_by_cand[c]) == 32 for c in pair):
                chosen, info = self.select_search_choice(pair, greedy, values_by_cand,
                    margin=preset['margin'], z=preset['z'], original_m=len(cand_indices)-1)
            stage2_ms = (time.perf_counter()-before)*1000
        # On near-certain losses, extend the same CRN stream, then try
        # one card/target path shared across all original worlds. Seeded policy
        # sampling is the last resort. Never optimize a path per hidden world.
        survival_probe = False
        two_ply_escape = False
        plan = None
        if (
            critical_endgame
            and not info['overridden']
            and req_type == 'action'
            and req_stage == 'direction'
            and info['means']
            and info['means'].get(int(greedy), 0.0) <= -0.95
            and max(info['means'].values()) <= -0.80
        ):
            def retry_root(stochastic):
                probe_vals = collections.defaultdict(dict)
                if stochastic:
                    probe_jobs = [dict(job, evaluationSeed=job['resample']['seed'])
                                  for job in rollout_jobs]
                    probe_owners = owners
                else:
                    n = int(preset['samples'])
                    probe_jobs, probe_owners = build_rollout_jobs(
                        search_ctx, cand_indices, belief_weights, dict(preset,samples=3*n),
                        self.revision, world_seed, start_k=n)
                    for c, vals in values_by_cand.items():
                        probe_vals[c].update(vals)
                probe_out = measured(probe_jobs,
                    workers=min(self.workers, len(rollout_jobs)),
                    device=self.device,
                    models={},
                    binary=True,
                    batch_wait_ms=self.batch_wait_ms,
                    evaluation_temperature=float(stochastic),
                )
                for (cand_idx, k), value in values(probe_owners, probe_jobs, probe_out):
                    probe_vals[cand_idx][k] = value
                p_chosen, p_info = self.select_search_choice(
                    cand_indices,
                    greedy,
                    probe_vals,
                    margin=float(preset['margin']),
                    z=float(preset['z']),
                )
                return p_chosen, p_info

            # Exhaust cheap common-world root alternatives before the card/target product.
            try:
                alt, trial = retry_root(False)
                if trial['overridden']:
                    chosen, info = alt, trial
                    survival_probe = True
            except Exception as err:
                if preset.get('strict'):
                    raise
                print(f'[v36-search] extended sample skipped: {err}', file=sys.stderr, flush=True)
            if not info['overridden']:
                try:
                    start_state = search_ctx['snapshot']
                    start_config = search_ctx['startConfig']
                    hero_ids = start_config.get('heroIds') or [p['hero']['id'] for p in start_state.get('players', [])]
                    base_cfg = {
                        'seed': int(start_config.get('seed', 1)) % (2 ** 31),
                        'heroIds': list(hero_ids),
                        'start': int(start_state.get('current', 0)),
                        'startState': start_state,
                        'startConfig': {**start_config, 'heroIds': list(hero_ids), 'ruleVariant': 'standard'},
                        'revision': self.revision,
                        'ruleVariant': 'standard',
                        'decisionMode': 'hierarchical-v3',
                        'mixedSeatsV3': True,
                        'menuVersion': 'hero-menus-v3.3',
                        'enablePublicFaceMemory': True,
                        'seatPolicies': ['model'] * 6,
                        'profile': False,
                        'capture': False,
                    }
                    prefix = list(search_ctx.get('prefix') or [])
                    hop_items = [
                        (c_idx, prefix + [{'playerId': seat, 'type': req_type, 'stage': req_stage, 'index': int(c_idx)}])
                        for c_idx in cand_indices if c_idx != greedy
                    ]
                    sub_nodes = []
                    expanded_cards = set()
                    for hop in range(2):
                        if not hop_items:
                            break
                        probe_jobs = [
                            {
                                **base_cfg,
                                'forced': f_pref,
                                'returnChoices': True,
                                'branch': {
                                    'seats': [seat],
                                    'expand': True,
                                    'mode': 'v36-team',
                                    'maxTop1Prob': 1.01,
                                    'minCandProb': 0.0,
                                    'topK': 4,
                                    'beliefMode': 'uniform',
                                    'allowResponse': False,
                                    'allowHealing': False,
                                    'allowOptional': False,
                                },
                            }
                            for _, f_pref in hop_items
                        ]
                        p_out = self._runtime.run(
                            self.model, self.vocabulary, probe_jobs,
                            workers=min(self.workers, len(probe_jobs)),
                            device=self.device, models={}, binary=True, batch_wait_ms=self.batch_wait_ms,
                        )
                        next_hop = []
                        for (c_idx, f_pref), res in zip(hop_items, p_out['results']):
                            if hop == 1:
                                # Score card-only paths too when targeting is automatic.
                                sub_nodes.append((c_idx,f_pref,'action',None,[None]))
                            binfo = (res or {}).get('branchInfo') or {}
                            if res is None or res.get('forcedUsed', 0) != len(f_pref) or binfo.get('status') != 'node' or not res.get('recorded'):
                                continue
                            rec = res['recorded'][0]
                            gate = rec['record']
                            if int(gate['seat']) != seat:
                                continue
                            s_stage = gate.get('stage')
                            s_cands = [int(c) for c in rec['search']['candIndices']]
                            s_pref = res['choices']
                            if (gate['requestType'] != 'action' or
                                    canonical_prefix(s_pref[:len(f_pref)]) != canonical_prefix(f_pref)):
                                continue
                            # The client auto-executes singletons without sending an HTTP request.
                            skipped = s_pref[len(f_pref):]
                            if any(x['playerId'] != seat or x['type'] != 'action' or
                                   x.get('stage') not in ('card','skill') or x['index'] != 0 for x in skipped):
                                continue
                            if s_stage in ('card', 'skill') and hop == 0:
                                expanded_cards.add(c_idx)
                                for branch in card_branches(seat,s_stage,s_cands,s_pref):
                                    next_hop.append((c_idx,branch))
                            elif s_stage == 'targets' and len(s_cands) >= 2:
                                if hop == 1:
                                    sub_nodes.pop()
                                sub_nodes.append((c_idx,s_pref,gate['requestType'],s_stage,s_cands[:3]))
                        hop_items = next_hop

                    if sub_nodes:
                        samples = int(preset['samples'])
                        horizon = int(preset['horizon'])
                        r2_jobs, r2_owners = [], []
                        paths = {}
                        for branch_id,(c_idx, s_pref, s_req, s_stage, s_cands) in enumerate(sub_nodes):
                            for sc in s_cands:
                                entry = {'playerId': seat, 'type': s_req, 'index': sc}
                                if s_stage is not None:
                                    entry['stage'] = s_stage
                                fp2 = s_pref if sc is None else s_pref + [entry]
                                paths[branch_id,sc] = canonical_prefix(fp2)
                                for k in range(samples):
                                    r_seed = (710202605 + world_seed * 100003 + k * 97) % (2 ** 31)
                                    resample = {'seat': seat, 'seed': r_seed, 'strictPublic': True}
                                    if belief_weights is not None:
                                        resample['weights'] = belief_weights
                                    r2_jobs.append({
                                        **base_cfg,
                                        'forced': fp2,
                                        'resample': resample,
                                        'rolloutHorizon': horizon,
                                        'rolloutValueMode': 'priv',
                                    })
                                    r2_owners.append((c_idx, (branch_id,sc), k))
                        if r2_jobs:
                            r2_out = measured(r2_jobs,
                                workers=min(self.workers, len(r2_jobs)),
                                device=self.device, models={}, binary=True, batch_wait_ms=self.batch_wait_ms,
                            )
                            sub_vals = collections.defaultdict(lambda: collections.defaultdict(dict))
                            for (c_idx, sc, k), value in values(r2_owners, r2_jobs, r2_out):
                                sub_vals[c_idx][sc][k] = value
                            updated_vals = {c: dict(v) for c, v in values_by_cand.items()}
                            best_paths = {}
                            for c_idx, sc_map in sub_vals.items():
                                best_sc, best_mean = None, -2.0
                                for sc, kmap in sc_map.items():
                                    if len(kmap) == samples:
                                        m = sum(kmap.values()) / len(kmap)
                                        if m > best_mean:
                                            best_mean = m
                                            best_sc = sc
                                prior = values_by_cand.get(c_idx,{})
                                if best_sc is not None and prior and best_mean > sum(prior.values())/len(prior) + (1e-3 if preset.get('track1') else 0):
                                    updated_vals[c_idx] = sc_map[best_sc]
                                    best_paths[c_idx] = best_sc
                            if best_paths:
                                p_chosen, p_info = self.select_search_choice(
                                    cand_indices, greedy, updated_vals,
                                    margin=float(preset['margin']), z=float(preset['z']),
                                )
                                if p_info['overridden'] and p_chosen in best_paths:
                                    chosen, info = p_chosen, p_info
                                    two_ply_escape = True
                                    path = paths[best_paths[chosen]]
                                    first = len(prefix)+1 if chosen in expanded_cards else len(path)-1
                                    plan = dict(path=path, next=first, turn=turn_key(search_ctx), mode=active_mode)
                except Exception as err:
                    if preset.get('strict'):
                        raise
                    print(f'[v36-search] 2-ply escape skipped: {err}', file=sys.stderr, flush=True)

            if not info['overridden']:
                try:
                    alt, trial = retry_root(True)
                    if trial['overridden']:
                        chosen, info = alt, trial
                        survival_probe = True
                except Exception as err:
                    if preset.get('strict'):
                        raise
                    print(f'[v36-search] survival probe skipped: {err}', file=sys.stderr, flush=True)

        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        self.stats['searchedNodes'] += 1
        self.stats['totalRollouts'] += len(rollout_jobs)
        self.stats['validRollouts'] += valid_rollouts
        self.stats['totalSearchMs'] += elapsed_ms
        if info['overridden']:
            self.stats['overrides'] += 1
        if info['confirmed']:
            self.stats['confirmed'] += 1

        return {
            'choice': int(chosen),
            'greedy': int(greedy),
            'searched': True,
            'overridden': bool(info['overridden']),
            'confirmed': bool(info['confirmed']),
            'stage2Ms': stage2_ms,
            'criticalEndgame': bool(critical_endgame),
            'survivalProbe': bool(survival_probe),
            'twoPlyEscape': bool(two_ply_escape),
            **({'_plan': plan} if plan else {}),
            'searchMode': active_mode,
            'horizon': int(preset['horizon']),
            'top1Prob': round(top1_prob, 4),
            'candIndices': [int(c) for c in cand_indices],
            'candProbs': [round(float(probs[c]), 4) for c in cand_indices],
            'means': info['means'],
            'qDiff': info['q_diff'],
            'tStat': info['t_stat'],
            'shared': info['shared'],
            **record(info['shared'] >= 4),
            'validRollouts': valid_rollouts,
            'totalRollouts': len(rollout_jobs),
            'latencyMs': round(elapsed_ms, 1),
        }


def canonical_prefix(entries):
    return [{k:v for k,v in entry.items() if k != 'candidatesHash'} for entry in entries]


def turn_key(ctx):
    raw = json.dumps([ctx['startConfig'],ctx['snapshot']], sort_keys=True, separators=(',',':'))
    return hashlib.sha256(raw.encode()).digest()


def follow_commitment(plan, ctx, seat, count, mode):
    if not plan or mode != plan['mode'] or not is_searchable_request(ctx,count):
        return None
    prefix = ctx.get('prefix') or []
    path = plan['path']
    pos = len(prefix)
    if (ctx.get('seat') != seat or ctx.get('requestType') != 'action'
            or turn_key(ctx) != plan['turn'] or pos != plan['next'] or pos >= len(path)
            or prefix != path[:pos]):
        return None
    step = path[pos]
    if (step['playerId'] != seat or step['type'] != 'action'
            or step.get('stage') != ctx.get('stage') or not 0 <= step['index'] < count):
        return None
    remaining = dict(plan, next=pos+1) if pos+1 < len(path) else None
    return dict(choice=step['index'], searched=False, committed=True, searchMode=mode,
                overridden=False, latencyMs=0., _plan=remaining)


def card_branches(seat, stage, candidates, prefix):
    return [prefix + [dict(playerId=seat,type='action',stage=stage,index=i)]
            for i in candidates[:3]]


def create_handler(engine):
    sessions = collections.OrderedDict()
    sessions_lock = threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        def reply(self, status, value):
            payload = json.dumps(value, ensure_ascii=False).encode('utf-8')
            self.send_response(status)
            self.send_header('Content-Type', 'application/json; charset=utf-8')
            self.send_header('Cache-Control', 'no-store')
            self.send_header('Content-Length', str(len(payload)))
            self.end_headers()
            try:
                self.wfile.write(payload)
            except BrokenPipeError:
                pass

        def read_json(self):
            size = int(self.headers.get('Content-Length', 0))
            if not 0 < size <= MAX_BODY_BYTES:
                raise ValueError('Invalid request size')
            raw = self.rfile.read(size)
            data = json.loads(raw)
            if not isinstance(data, dict):
                raise ValueError('Expected JSON object')
            return raw, data

        def do_GET(self):
            if self.path == '/health':
                self.reply(200, engine.health())
            elif self.path == '/draft/info':
                self.reply(200, engine.draft.info())
            else:
                self.reply(404, {'error': 'Not found'})

        def do_POST(self):
            if self.path == '/config':
                try:
                    _, data = self.read_json()
                    mode = data.get('searchMode')
                    engine.set_mode(mode)
                    self.reply(200, engine.health())
                except Exception as err:
                    self.reply(400, {'error': str(err)})
                return

            if self.path.startswith('/draft/'):
                try:
                    _, data = self.read_json()
                    if self.path == '/draft/normal-deal':
                        self.reply(200, engine.draft.normal_deal(data))
                    elif self.path == '/draft/normal-pick':
                        self.reply(200, engine.draft.normal_pick(data))
                    elif self.path == '/draft/bp-start':
                        self.reply(200, engine.draft.bp_start(data))
                    elif self.path == '/draft/bp-step':
                        self.reply(200, engine.draft.bp_step(data))
                    elif self.path == '/draft/bp-ai':
                        self.reply(200, engine.draft.bp_ai(data))
                    elif self.path == '/draft/seating-solve':
                        self.reply(200, engine.draft.seating_solve(data))
                    else:
                        self.reply(404, {'error': 'Not found'})
                except Exception as err:
                    traceback.print_exc(file=sys.stderr)
                    self.reply(400, {'error': str(err)})
                return

            if self.path != '/choose':
                self.reply(404, {'error': 'Not found'})
                return

            try:
                raw, data = self.read_json()
                key = data.get('session')
                sequence = data.get('sequence')
                seat = data.get('seat')
                if not isinstance(key, str) or not 16 <= len(key) <= 100:
                    raise ValueError('Invalid session')
                if type(sequence) is not int or sequence < 0 or type(seat) is not int or not 0 <= seat < 6:
                    raise ValueError('Invalid sequence or seat')

                now = time.monotonic()
                digest = hashlib.sha256(raw).hexdigest()
                with sessions_lock:
                    for expired in [k for k, st in sessions.items() if now - st['time'] > SESSION_SECONDS]:
                        del sessions[expired]
                    state = sessions.get(key)
                    if state and sequence == state['sequence'] - 1 and digest == state['request']:
                        state['time'] = now
                        sessions.move_to_end(key)
                        self.reply(200, state['response'])
                        return
                    expected = state['sequence'] if state else 0
                    if sequence != expected:
                        raise ValueError(f'Stale decision (expected {expected}, got {sequence}); restart the game')

                observation = data.get('observation')
                search_ctx = data.get('searchContext')
                requested_mode = data.get('searchMode')
                mode = requested_mode if requested_mode in SEARCH_PRESETS else engine.get_mode()
                decision = follow_commitment(state.get('plan') if state else None, search_ctx,
                                             seat, len(observation['candidates']), mode)
                if decision is None:
                    decision = engine.choose(seat, observation, search_ctx=search_ctx, requested_mode=mode)
                else:
                    engine.validate_observation(observation)
                    validate_v3_routing(observation)
                next_plan = decision.pop('_plan',None)
                health_snap = engine.health()
                response = {
                    **decision,
                    'sequence': sequence,
                    'protocol': health_snap['protocol'],
                    'architecture': health_snap['architecture'],
                    'checkpointSha256': health_snap['checkpointSha256'],
                    'label': health_snap['label'],
                }
                with sessions_lock:
                    if sessions.get(key) is not state:
                        raise ValueError('Concurrent session update; retry with current sequence')
                    if key not in sessions and len(sessions) >= SESSION_LIMIT:
                        sessions.popitem(last=False)
                    sessions[key] = {'sequence': sequence + 1, 'time': time.monotonic(), 'request': digest, 'response': response, 'plan': next_plan}
                    sessions.move_to_end(key)
            except Exception as err:
                traceback.print_exc(file=sys.stderr)
                self.reply(400, {'error': str(err)})
                return

            self.reply(200, response)

        def log_message(self, *_):
            pass

    return Handler


def main():
    parser = argparse.ArgumentParser(description='Local V3.6 + Belief-Guided Team Search server')
    parser.add_argument('--checkpoint', type=Path, default=DEFAULT_CHECKPOINT)
    parser.add_argument('--source-root', type=Path, default=DEFAULT_SOURCE_ROOT)
    parser.add_argument('--host', default='127.0.0.1')
    parser.add_argument('--port', type=int, default=4175)
    parser.add_argument('--device',choices=['cpu','cuda','auto'],default='cpu')
    parser.add_argument('--mode', choices=list(SEARCH_PRESETS.keys()), default='search')
    parser.add_argument('--workers', type=int, default=24)
    parser.add_argument('--threads', type=int, default=4)
    parser.add_argument('--batch-wait-ms', type=int, default=2)
    parser.add_argument('--label', default=None)
    parser.add_argument('--vdraft-checkpoint', type=Path, default=DEFAULT_VDRAFT_CHECKPOINT)
    parser.add_argument('--bp-checkpoint', type=Path, default=DEFAULT_BP_CHECKPOINT)
    args = parser.parse_args()

    t0 = time.perf_counter()
    engine = V36SearchEngine(
        args.checkpoint,
        args.source_root,
        mode=args.mode, device=args.device,
        workers=args.workers,
        threads=args.threads,
        batch_wait_ms=args.batch_wait_ms,
        label=args.label,
        vdraft_path=args.vdraft_checkpoint,
        bp_path=args.bp_checkpoint,
    )
    boot_ms = round((time.perf_counter() - t0) * 1000.0, 1)
    print(json.dumps({**engine.health(), 'bootMs': boot_ms, 'listen': f'http://{args.host}:{args.port}'}, ensure_ascii=False), flush=True)

    server = ThreadingHTTPServer((args.host, args.port), create_handler(engine))
    server.daemon_threads = True
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
        engine.close()


if __name__ == '__main__':
    main()

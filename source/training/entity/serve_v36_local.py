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
DEFAULT_V39_CHECKPOINT = DEFAULT_MODELS_DIR / 'v9-student-256x4-72h.pt'
DEFAULT_CHECKPOINT = DEFAULT_V39_CHECKPOINT if DEFAULT_V39_CHECKPOINT.exists() else (DEFAULT_MODELS_DIR / 'v8-exit-g08-72h.pt')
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

# Temporary online inference guardrail (removable via --no-guard-gem-only-refine
# once S3/S4 feature + training fixes land): heroes with zero crystal-spending
# skills/hooks/inherited abilities should not refine blue crystals.
GEM_ONLY_HEROES = frozenset({
    'sage',            # 贤者
    'berserker',       # 狂战士
    'magicalGirl',     # 魔法少女
    'holidayMage',     # 节日魔导（继承毁灭风暴）
    'gluttonousGirl',  # 农暴食少女（继承美食风暴）
    'plagueMage',      # 瘟疫法师
    'holyLancer',      # 圣枪骑士
    'magicSwordsman',  # 魔剑士
    'beastWarrior',    # 兽灵武士
    'bloodWitch',      # 血之巫女
    'soulWarlock',     # 灵魂术士
    'starfallWitch',   # 星坠女巫
    'swordWitch',      # 剑之魔女
    'headMaid',        # 女仆长
    'slothGirl',       # 怠惰少女（规则禁提炼，兜底列入）
})


def gem_only_refine_blocked(observation):
    """Return candidate indices that would refine useless crystals for gem-only heroes."""
    hero = (observation.get('v3') or {}).get('hero')
    if hero not in GEM_ONLY_HEROES:
        return set()

    own_team_gem = None
    for ent in observation.get('entities') or ():
        if ent.get('kind') == 'team' and (ent.get('categorical') or {}).get('team') == 'own':
            own_team_gem = int((ent.get('numbers') or {}).get('gem') or 0)
            break

    blocked = set()
    for idx, cand in enumerate(observation.get('candidates') or ()):
        cat = cand.get('categorical') or {}
        nums = cand.get('numbers') or {}
        if cat.get('direction') == 'refine' and own_team_gem is not None and own_team_gem <= 0:
            blocked.add(idx)
        elif cat.get('type') == 'refine' and int(nums.get('crystal') or 0) > 0:
            blocked.add(idx)
    return blocked


EXTRA_ACTION_SKILLS = {
    'swordShadow', 'divinePursuit', 'thoughtlessStrike', 'envyPursuit', 'speedBlessing',
    'manaTide', 'techniqueIntent', 'spellExcitation', 'doubleShadow',
}
SPEED_BLESSING_EXEMPT_HEROES = {
    'adventurer', 'trickAdventurer', 'witchHunter', 'magicArcher', 'windSwordmaster',
    'bloodSwordSpirit', 'swordEmperor', 'swordWitch', 'chronicler', 'mystic',
}


def useless_extra_action_blocked(observation):
    """Mask only pure extra actions with no playable follow-up and a legal decline."""
    entities = observation['entities']
    question = next((e.get('categorical') for e in entities if e.get('kind') == 'question'), None) or {}
    skill = question.get('skill')
    if question.get('type') != 'skillChoice' or skill not in EXTRA_ACTION_SKILLS:
        return set()
    values = [(c.get('categorical') or {}).get('value') for c in observation['candidates']]
    accept = {i for i, value in enumerate(values) if value is True}
    if not accept or not any(value is False for value in values):
        return set()

    hero = (observation.get('v3') or {}).get('hero')
    player = {}
    opponent_counts = []
    hand, covered, state = [], [], {}
    for entity in entities:
        kind = entity.get('kind')
        cat = entity.get('categorical') or {}
        nums = entity.get('numbers') or {}
        if kind == 'extraAction' and cat.get('type') != 'attack':
            return set()  # An earlier action could replenish the hand.
        if kind == 'player':
            if nums.get('seat') == 0:
                player = nums
            elif cat.get('team') == 'opponent':
                opponent_counts.append(nums.get('handCount'))
        if 0 not in ((entity.get('refs') or {}).get('owner') or ()):
            continue
        if kind == 'heroState':
            state[cat.get('field')] = nums.get('value', cat.get('value'))
        elif kind == 'card':
            zone = cat.get('zone')
            if zone == 'status' and cat.get('effect') == 'absoluteRealm':
                return set()
            if zone == 'hand':
                hand.append(cat)
            elif zone == 'covered':
                covered.append(cat)

    attacks = [c for c in hand if c.get('type') == 'attack']
    if skill == 'manaTide':
        if hero != 'prayer' or (state.get('form') == 'prayer' and (state.get('prayerRunes') or 0) > 0):
            return set()
        for card in hand:
            if card.get('type') == 'spell' and card.get('name') != 'holyLight':
                return set()
            if {'powerBlessing', 'speedBlessing'}.intersection(card.get('uniqueSkills') or ()):
                return set()
        return accept
    if skill == 'techniqueIntent':
        if (player.get('gem') or 0) > 0 and state.get('severanceUsed') is not True:
            return set()  # Sword Severance can still draw a card.
        return accept if not any('J' in (c.get('fates') or ()) for c in attacks) else set()
    if skill == 'doubleShadow' and state.get('hitElement'):
        attacks = [c for c in attacks if state['hitElement'] in (c.get('elements') or ())]
    if skill == 'envyPursuit' and player.get('handCount') is not None and opponent_counts:
        if all(n is not None and n <= player['handCount'] for n in opponent_counts):
            return accept
    if skill == 'speedBlessing':
        if hero in SPEED_BLESSING_EXEMPT_HEROES:
            return set()
        if hero == 'elfArcher' and state.get('form') == 'elfBlessing':
            if any(c.get('pile') == 'blessing' and c.get('type') == 'attack' for c in covered):
                return set()
    return set() if attacks else accept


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


def teamwork_alternative(observation, stage, greedy, order):
    """Return a legal comparison action, or None to retain the normal gate."""
    candidates = observation.get('candidates', [])
    if len(candidates) < 2:
        return None
    nums = candidates[greedy].get('numbers', {})
    if stage == 'direction' and nums.get('candSynthStarvesNextAlly', 0) > 0 and not nums.get('candImmediateSynthWin'):
        return next((i for i in order if i != greedy), None)
    if stage == 'card' and nums.get('candAllyHighRiskMissing'):
        entities = observation.get('entities', [])
        for i in order:
            c = candidates[i]
            if i == greedy or c.get('numbers', {}).get('candAllyMissingRisk'):
                continue
            for idx in c.get('refs', {}).get('cards', []):
                if entities[idx].get('categorical', {}).get('type') == 'attack':
                    return i
    return None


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


def _extract_live_teams(search_ctx, observation=None):
    """Read real-time own/opponent team morale & cups from observation first, fallback to turn snapshot."""
    if isinstance(observation, dict):
        own_nums = opp_nums = None
        for ent in observation.get('entities') or ():
            if ent.get('kind') != 'team':
                continue
            side = (ent.get('categorical') or {}).get('team')
            nums = ent.get('numbers') or {}
            if side == 'own':
                own_nums = nums
            elif side == 'opponent':
                opp_nums = nums
        if own_nums is not None and opp_nums is not None:
            return own_nums, opp_nums
    if not isinstance(search_ctx, dict):
        return None, None
    snap = search_ctx.get('snapshot')
    if not isinstance(snap, dict):
        return None, None
    teams = snap.get('teams')
    players = snap.get('players')
    seat = search_ctx.get('seat')
    if not isinstance(teams, dict) or not isinstance(players, list) or not isinstance(seat, int):
        return None, None
    if not 0 <= seat < len(players):
        return None, None
    team_name = players[seat].get('team')
    if team_name not in ('red', 'blue'):
        return None, None
    own = teams.get(team_name) or {}
    enemy = teams.get('blue' if team_name == 'red' else 'red') or {}
    return own, enemy


def is_critical_endgame(search_ctx, observation=None):
    """Pure game-end proximity check (no card/hero heuristics) using real-time observation first."""
    own, enemy = _extract_live_teams(search_ctx, observation)
    if own is None or enemy is None:
        return False
    return (
        int(own.get('morale', 15)) <= 2
        or int(enemy.get('morale', 15)) <= 2
        or int(own.get('cups', 0)) >= 4
        or int(enemy.get('cups', 0)) >= 4
    )


def _enemy_morale(search_ctx, observation=None):
    _, enemy = _extract_live_teams(search_ctx, observation)
    if enemy is None:
        return 15
    return int(enemy.get('morale', 15))


def canonical_prefix(entries):
    return [{k: v for k, v in entry.items() if k != 'candidatesHash'} for entry in entries]


def turn_key(ctx):
    raw = json.dumps([ctx['startConfig'], ctx['snapshot']], sort_keys=True, separators=(',', ':'))
    return hashlib.sha256(raw.encode()).digest()


def follow_commitment(plan, ctx, seat, count, mode):
    if not plan or mode != plan['mode'] or not is_searchable_request(ctx, count):
        return None
    prefix = canonical_prefix(ctx.get('prefix') or [])
    path = plan['path']
    pos = len(prefix)
    if (ctx.get('seat') != seat or ctx.get('requestType') != 'action'
            or turn_key(ctx) != plan['turn'] or pos < plan['next'] or pos >= len(path)
            or prefix != path[:pos]):
        return None
    step = path[pos]
    if (step['playerId'] != seat or step['type'] != 'action'
            or step.get('stage') != ctx.get('stage') or not 0 <= step['index'] < count):
        return None
    remaining = dict(plan, next=pos + 1) if pos + 1 < len(path) else None
    return dict(choice=step['index'], searched=False, committed=True, searchMode=mode,
                overridden=False, confirmed=False, latencyMs=0.0, _plan=remaining)


def card_branches(seat, stage, candidates, prefix):
    return [prefix + [dict(playerId=seat, type='action', stage=stage, index=i)]
            for i in candidates[:3]]


def select_two_ply_paths(sub_nodes, greedy, values_by_cand, probs, seat, *, max_paths=8):
    """Deterministically cap 2-ply sub-paths (<= max_paths) via fair round-robin across directions and card branches."""
    by_dir_branch = collections.defaultdict(list)
    seen = set()
    for branch_id, (c_idx, s_pref, s_req, s_stage, s_cands) in enumerate(sub_nodes):
        branch_paths = []
        for sc in s_cands:
            if sc is None:
                fp2 = canonical_prefix(s_pref)
            else:
                entry = {'playerId': seat, 'type': s_req, 'index': int(sc)}
                if s_stage is not None:
                    entry['stage'] = s_stage
                fp2 = canonical_prefix(s_pref + [entry])
            dedup_key = (c_idx, json.dumps(fp2, sort_keys=True, separators=(',', ':')))
            if dedup_key in seen:
                continue
            seen.add(dedup_key)
            branch_paths.append((c_idx, (branch_id, sc), fp2))
        if branch_paths:
            by_dir_branch[c_idx].append(branch_paths)
    if not by_dir_branch:
        return []

    # Interleave across card branches within each direction first, then across directions.
    by_dir = {}
    for c_idx, branches in by_dir_branch.items():
        interleaved = []
        b_pos = [0] * len(branches)
        while True:
            moved = False
            for bi, blist in enumerate(branches):
                if b_pos[bi] < len(blist):
                    interleaved.append(blist[b_pos[bi]])
                    b_pos[bi] += 1
                    moved = True
            if not moved:
                break
        by_dir[c_idx] = interleaved

    def _dir_priority(c):
        vals = values_by_cand.get(c) or {}
        mean_v = (sum(vals.values()) / len(vals)) if vals else -2.0
        p_v = float(probs[c]) if 0 <= c < len(probs) else 0.0
        return (-mean_v, -p_v, c)

    dir_order = ([greedy] if greedy in by_dir else []) + sorted(
        (c for c in by_dir if c != greedy),
        key=_dir_priority,
    )
    selected = []
    idx_by_dir = {c: 0 for c in dir_order}
    while len(selected) < max_paths:
        progressed = False
        for c in dir_order:
            pos = idx_by_dir[c]
            if pos < len(by_dir[c]):
                selected.append(by_dir[c][pos])
                idx_by_dir[c] = pos + 1
                progressed = True
                if len(selected) >= max_paths:
                    break
        if not progressed:
            break
    return selected


_PFM_ALLOWED_KEYS = frozenset({'faceKey', 'count', 'category', 'type', 'name', 'element', 'elements'})
_PFM_FORBIDDEN_KEYS = frozenset({'cardId', 'card_id', 'id'})


def sanitize_public_face_memory(search_ctx):
    """Validate and sanitize printed-face-only PublicFaceMemory from searchContext (never allows cardId)."""
    if not isinstance(search_ctx, dict):
        return None
    raw = search_ctx.get('publicFaceMemory')
    if raw is None:
        raw = search_ctx.get('startPublicFaceMemory')
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise ValueError('Invalid publicFaceMemory payload')
    hands = raw.get('hands')
    if not isinstance(hands, dict):
        raise ValueError('Invalid publicFaceMemory.hands')
    clean_hands = {}
    for seat_key, entries in hands.items():
        if str(seat_key) not in ('0', '1', '2', '3', '4', '5') or not isinstance(entries, list):
            raise ValueError(f'Invalid publicFaceMemory seat: {seat_key}')
        clean_entries = []
        for item in entries:
            if not isinstance(item, dict):
                raise ValueError('Invalid publicFaceMemory entry')
            if _PFM_FORBIDDEN_KEYS.intersection(item.keys()):
                raise ValueError('Forbidden card identifier in publicFaceMemory')
            extra = set(item.keys()) - _PFM_ALLOWED_KEYS
            if extra:
                raise ValueError(f'Unexpected publicFaceMemory keys: {sorted(extra)}')
            face_key = item.get('faceKey')
            count = item.get('count')
            if not isinstance(face_key, str) or not face_key:
                raise ValueError('Invalid publicFaceMemory faceKey')
            if type(count) is not int or not 1 <= count <= 150:
                raise ValueError('Invalid publicFaceMemory count')
            elements = item.get('elements', [])
            if not isinstance(elements, list) or any(not isinstance(e, str) for e in elements):
                raise ValueError('Invalid publicFaceMemory elements')
            clean_item = {'faceKey': face_key, 'count': count, 'elements': list(elements)}
            for opt_key in ('category', 'type', 'name', 'element'):
                val = item.get(opt_key)
                if val is not None and not isinstance(val, str):
                    raise ValueError(f'Invalid publicFaceMemory {opt_key}')
                clean_item[opt_key] = val
            clean_entries.append(clean_item)
        if clean_entries:
            clean_hands[str(seat_key)] = clean_entries
    return {'version': 1, 'hands': clean_hands}


def build_rollout_jobs(search_ctx, cand_indices, belief_weights, preset, revision, seed_counter):
    start_state = search_ctx['snapshot']
    start_config = search_ctx['startConfig']
    hero_ids = start_config.get('heroIds') or [p['hero']['id'] for p in start_state.get('players', [])]
    if len(hero_ids) != 6:
        raise ValueError('Snapshot startConfig missing 6 heroIds')
    start_config = {**start_config, 'heroIds': list(hero_ids), 'ruleVariant': 'standard'}
    start_pfm = sanitize_public_face_memory(search_ctx)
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
        for k in range(samples):
            # Common Random Numbers (CRN): identical resampling seed k across sibling candidates.
            r_seed = (710202605 + seed_counter * 100003 + k * 97) % (2 ** 31)
            resample = {'seat': seat, 'seed': r_seed, 'strictPublic': True}
            if belief_weights is not None:
                resample['weights'] = belief_weights
            job = {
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
            }
            if start_pfm is not None:
                job['startPublicFaceMemory'] = start_pfm
            jobs.append(job)
            owners.append((int(cand_idx), k))
    return jobs, owners


STYLE_INFO = {
    'balanced': ('竞技均衡', '均衡', '稳健控场与星杯运营，攻守兼备'),
    'burst': ('激斗爆发', '爆发', '积极提炼与技能连携，主打爽快血战'),
}
ENCODER_FLAGS = dict(tacticalV34='number:candMissingMatch', cardCountV36='number:unseen_light',
                     tacticalV38='number:enemySynthThreat', refineV41='number:candTeamGemRatio',
                     teamCoordV42='number:candSynthLeavesStones', obsV40='number:candAllyHandSpace', historyV40='kind=turnSummary',
                     keepLegacyHistory32='meta:keepLegacyHistory32', cleanUnansweredMissing='meta:cleanUnansweredMissing')


def route_for(style, mode, ctx, obs):
    if mode == 'fast':
        return 'Fast'
    if style == 'balanced':
        return 'Balanced'
    own, enemy = _extract_live_teams(ctx, obs)
    if own and own.get('morale', 99) <= 2:
        return 'RivalV39'
    # A turn snapshot stores stones as achievements. Encoded live team rows split them.
    stones = (enemy.get('gem', 0) + enemy.get('crystal', 0)
              if enemy and ('gem' in enemy or 'crystal' in enemy)
              else len((enemy or {}).get('achievements') or []))
    warning = enemy and enemy.get('cups') == 3 and stones >= 3
    return 'CritV39' if warning or (ctx and is_critical_endgame(ctx, obs)) else 'Self'


def route_jobs(jobs, route, seat, macro):
    for job in jobs:
        if macro:
            job.update(macroSeats=list(range(6)), ySeats=list(range(6)), winSeats=list(range(6)))
        if route in ('CritV39', 'RivalV39'):
            job['leafModel'] = 'v39'
        if route == 'RivalV39':
            players = job['startState']['players']
            team = players[seat]['team']
            job['seatPolicies'] = ['model' if p['team'] == team else 'model:v39' for p in players]


class V36SearchEngine:
    """Thread-safe wrapper owning the neural policy and warm GameRuntime pool."""

    def __init__(self, checkpoint_path, source_root, *, burst_checkpoint=None, default_style='balanced', macro_v3=True, teamwork_search_gate=True, mode='search', workers=24, threads=4, batch_wait_ms=2, label=None, vdraft_path=None, bp_path=None, device='cpu', guard_gem_only_refine=True, guard_useless_extra_action=True):
        entity_dir = str(source_root / 'training' / 'entity')
        if entity_dir not in sys.path:
            sys.path.insert(0, entity_dir)

        from draft.service import DraftService
        from model import SCHEMA, TACTICAL_V38_SENTINEL, EntityPolicy, collate
        from pool import GameRuntime, spawn_simulator
        from search_v36 import select_search_choice
        from serve import validate_observation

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
        self.draft = DraftService(vdraft_path=vdraft_path, bp_path=bp_path, device='cpu')

        self.SCHEMA = SCHEMA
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
        self.model.to(self.device).eval()
        self.digest = checkpoint_hash.hexdigest()
        self.macro_v3 = macro_v3
        self.teamwork_search_gate = teamwork_search_gate
        self.styles = {'balanced': (self.model, self.vocabulary, self.digest)}
        if burst_checkpoint:
            with Path(burst_checkpoint).open('rb') as source:
                digest = hashlib.file_digest(source, 'sha256').hexdigest()
                source.seek(0)
                burst, vocab = EntityPolicy.restore(torch.load(source, map_location='cpu', weights_only=False))
            self.styles['burst'] = (burst.to(self.device).eval(), vocab, digest)
        self.default_style = default_style if default_style in self.styles else 'balanced'
        self.architecture = checkpoint.get('architecture', 'entity-v3.6')
        self.decision_mode = checkpoint.get('transfer', {}).get('decision_mode', 'hierarchical-v3')
        self.revision = checkpoint.get('revision', 'v8-exit-distill')
        self.workers = workers
        self.threads = threads
        self.batch_wait_ms = batch_wait_ms
        self.mode = mode if mode in SEARCH_PRESETS else 'search'
        self.label = label or f'{checkpoint_path.stem}'
        self.guard_useless_extra_action = bool(guard_useless_extra_action)
        self.guard_gem_only_refine = bool(guard_gem_only_refine)

        self._config_lock = threading.Lock()
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix='v36-runtime')
        self._runtime = None
        self._seed_counter = 0
        self.stats = {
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
            'humanTurnSearchedNodes': 0,
            'humanTurnOverrides': 0,
            'publicFaceMemoryRequests': 0,
            'twoPlyEscapeTriggered': 0,
            'twoPlyEscapeOverridden': 0,
            'planCommitHits': 0,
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

    def style_for(self, requested):
        style = self.default_style if requested is None else requested
        if not isinstance(style, str) or style not in self.styles:
            raise ValueError('Unknown or disabled aiStyle')
        return style

    def health(self):
        mode = self.get_mode()
        preset = SEARCH_PRESETS[mode]
        searched = self.stats['searchedNodes']
        total_r = self.stats['totalRollouts']
        attempted_r = self.stats['attempted_rollouts']
        invalid_r = self.stats['invalid_rollouts']
        invalid_rate = round(invalid_r / attempted_r, 4) if attempted_r else 0.0
        return {
            'protocol': 'entity-v3.6',
            'schema': self.SCHEMA,
            'architecture': self.architecture,
            'decisionMode': self.decision_mode,
            'checkpointSha256': self.digest,
            'macroV3': self.macro_v3,
            'aiStyle': self.default_style,
            'aiStyles': {
                key: dict(label=STYLE_INFO[key][0], shortLabel=STYLE_INFO[key][1],
                          description=STYLE_INFO[key][2], checkpointSha256=digest,
                          encoderFlags={name: token in vocab.ids for name, token in ENCODER_FLAGS.items()})
                for key, (_, vocab, digest) in self.styles.items()
            },
            'revision': self.revision,
            'label': f'{self.label} · {preset["label"]}',
            'baseLabel': self.label,
            'device': self.device,
            **({'cudaDeviceName': self.cuda_device_name} if self.cuda_device_name else {}),
            'workers': self.workers,
            'threads': self.threads,
            'hasBeliefHead': bool(getattr(self.model, 'v36_ctde', False)),
            'hasTacticalV38': bool(self.TACTICAL_V38_SENTINEL in self.vocabulary.ids),
            'draftReady': bool(self.draft.trained),
            'hasBpPolicy': bool(self.draft.bp_model is not None),
            'guardUselessExtraAction': self.guard_useless_extra_action,
            'guardGemOnlyRefine': bool(self.guard_gem_only_refine),
            'searchMode': mode,
            'searchPresets': {
                k: {'label': v['label'], 'description': v['description'], 'horizon': v['horizon'], 'samples': v['samples']}
                for k, v in SEARCH_PRESETS.items()
            },
            'stats': {
                'totalDecisions': self.stats['totalDecisions'],
                'searchedNodes': searched,
                'effective_search_nodes': self.stats['effective_search_nodes'],
                'overrides': self.stats['overrides'],
                'confirmed': self.stats['confirmed'],
                'fallbacks': self.stats['fallbacks'],
                'guardedExtraActionDecisions': self.stats['guardedExtraActionDecisions'],
                'guardedDecisions': self.stats['guardedDecisions'],
                'attempted_rollouts': attempted_r,
                'invalid_rollouts': invalid_r,
                'invalid_rollout_rate': invalid_rate,
                'avgSearchMs': round(self.stats['totalSearchMs'] / searched, 1) if searched else 0.0,
                'validRate': round(self.stats['validRollouts'] / total_r, 4) if total_r else 1.0,
                'humanTurnSearchedNodes': self.stats.get('humanTurnSearchedNodes', 0),
                'humanTurnOverrides': self.stats.get('humanTurnOverrides', 0),
                'publicFaceMemoryRequests': self.stats.get('publicFaceMemoryRequests', 0),
                'twoPlyEscapeTriggered': self.stats.get('twoPlyEscapeTriggered', 0),
                'twoPlyEscapeOverridden': self.stats.get('twoPlyEscapeOverridden', 0),
                'planCommitHits': self.stats.get('planCommitHits', 0),
                **{key: self.stats.get(key, 0) for key in (
                    'macroSteps', 'macroFallbacks', 'twoPlyEscapeSkipped', 'survivalProbeSkipped')},

            },
        }

    def choose(self, seat, observation, search_ctx=None, requested_mode=None, ai_style=None):
        self.validate_observation(observation)
        validate_v3_routing(observation)
        active_mode = requested_mode if requested_mode in SEARCH_PRESETS else self.get_mode()
        preset = SEARCH_PRESETS[active_mode]
        style = self.style_for(ai_style)
        route = route_for(style, active_mode, search_ctx, observation)
        decision = self._executor.submit(self._choose_on_worker, seat, observation, search_ctx,
                                         active_mode, preset, style, route).result()
        decision.update(aiStyle=style, route=route, checkpointSha256=self.styles[style][2])
        return decision

    def _choose_on_worker(self, seat, observation, search_ctx, active_mode, preset, style='balanced', route='Balanced'):
        model, vocabulary, _ = self.styles[style] if style == 'burst' else (self.model, self.vocabulary, self.digest)

        def run(jobs, **kwargs):
            route_jobs(jobs, route, seat, self.macro_v3)
            models = {'v39': (self.model, self.vocabulary)} if route in ('CritV39', 'RivalV39') else {}
            output = self._runtime.run(model, vocabulary, jobs, models=models, **kwargs)
            for row in output['results']:
                counts = row.get('macroStats') or {}
                for key, field in (('macroSteps', 'steps'), ('macroFallbacks', 'fallback')):
                    self.stats[key] = self.stats.get(key, 0) + counts.get(field, 0)
            return output

        t0 = time.perf_counter()
        num_cands = len(observation['candidates'])
        batch = self.collate([observation], vocabulary, self.device)
        with torch.inference_mode():
            logits, belief_delta = model.policy_and_belief_logits(batch)
            if not torch.isfinite(logits).all():
                raise ValueError('Model returned nonfinite candidate scores')
            scores = logits[0, :num_cands].clone()
            raw_greedy = int(scores.argmax(-1).item())
            raw_blocked = gem_only_refine_blocked(observation) if self.guard_gem_only_refine else set()
            extra_blocked = useless_extra_action_blocked(observation) if self.guard_useless_extra_action else set()
            raw_blocked.update(extra_blocked)
            blocked = raw_blocked if (raw_blocked and len(raw_blocked) < num_cands) else set()
            if blocked:
                if raw_greedy in blocked:
                    self.stats['guardedDecisions'] += 1
                    if raw_greedy in extra_blocked:
                        self.stats['guardedExtraActionDecisions'] += 1
                for idx in blocked:
                    scores[idx] = -float('inf')
            probs = scores.softmax(-1).cpu().tolist()
            greedy = int(scores.argmax(-1).item())
            belief_exp = (
                belief_delta[0].clamp(-6.0, 6.0).exp().cpu().tolist()
                if belief_delta is not None else None
            )

        if not 0 <= greedy < num_cands:
            raise ValueError('Model returned an invalid candidate')

        self.stats['totalDecisions'] += 1
        top1_prob = float(probs[greedy])
        order = sorted(
            (idx for idx in range(num_cands) if idx not in blocked),
            key=lambda idx: -probs[idx],
        )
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
            and is_critical_endgame(search_ctx, observation)
        )
        top_k = max(2, int(preset['top_k']))
        if critical_endgame:
            eff_max_top1 = 1.01
            eff_min_p = 0.0
            if req_type == 'action' and req_stage == 'direction':
                eff_top_k = min(num_cands, 8)
            elif req_type == 'action' and req_stage in ('card', 'targets'):
                eff_top_k = min(num_cands, 5)
            else:
                eff_top_k = top_k
        else:
            eff_max_top1 = float(preset['max_top1_prob'])
            eff_min_p = float(preset['min_cand_prob'])
            eff_top_k = top_k

        cand_indices = [greedy] + [
            idx for idx in order
            if idx != greedy and idx not in blocked and probs[idx] >= eff_min_p
        ][:eff_top_k - 1]

        if (searchable and req_type == 'action' and getattr(self, 'teamwork_search_gate', True)
                and any('isImmediateNextAlly' in e.get('numbers', {}) for e in observation.get('entities', []))):
            alternative = teamwork_alternative(observation, req_stage, greedy, order)
            if alternative is not None:
                eff_max_top1 = 1.01
                if alternative not in cand_indices:
                    cand_indices = [greedy, alternative, *cand_indices[1:]][:eff_top_k]
        can_search = (
            searchable
            and top1_prob < eff_max_top1
            and len(cand_indices) >= 2
        )

        if not can_search:
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            return {
                'choice': greedy,
                'greedy': greedy,
                'searched': False,
                'overridden': False,
                'confirmed': False,
                'searchMode': active_mode,
                'top1Prob': round(top1_prob, 4),
                'attempted_rollouts': 0,
                'invalid_rollouts': 0,
                'invalid_rollout_rate': 0.0,
                'effective_search_nodes': 0,
                'latencyMs': round(elapsed_ms, 1),
            }

        belief_weights = (
            {str((seat + offset) % 6): belief_exp[offset - 1] for offset in range(1, 6)}
            if belief_exp is not None else None
        )
        # Deterministic per-state CRN world seed so identical game states always get identical worlds.
        world_key = [
            int(search_ctx['startConfig'].get('seed', 1)),
            int(seat),
            canonical_prefix(list(search_ctx.get('prefix') or [])),
        ]
        world_seed = int.from_bytes(
            hashlib.sha256(json.dumps(world_key, sort_keys=True, separators=(',', ':')).encode()).digest()[:4],
            'big',
        )
        self._seed_counter += 1
        rollout_jobs = []
        try:
            rollout_jobs, owners = build_rollout_jobs(
                search_ctx, cand_indices, belief_weights, preset, self.revision, world_seed,
            )
            roll_out = run(rollout_jobs,
                workers=min(self.workers, len(rollout_jobs)),
                device=self.device,
                binary=True,
                batch_wait_ms=self.batch_wait_ms,
            )
        except Exception as err:
            self.stats['fallbacks'] += 1
            attempted_on_err = len(rollout_jobs)
            invalid_on_err = attempted_on_err
            if attempted_on_err:
                self.stats['totalRollouts'] += attempted_on_err
                self.stats['attempted_rollouts'] += attempted_on_err
                self.stats['invalid_rollouts'] += invalid_on_err
            print(f'[v36-search] fallback to greedy: {err}', file=sys.stderr, flush=True)
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            return {
                'choice': greedy,
                'greedy': greedy,
                'searched': False,
                'overridden': False,
                'confirmed': False,
                'searchMode': active_mode,
                'searchFallback': str(err)[:160],
                'top1Prob': round(top1_prob, 4),
                'attempted_rollouts': attempted_on_err,
                'invalid_rollouts': invalid_on_err,
                'invalid_rollout_rate': round(invalid_on_err / attempted_on_err, 4) if attempted_on_err else 0.0,
                'effective_search_nodes': 0,
                'latencyMs': round(elapsed_ms, 1),
            }

        values_by_cand = collections.defaultdict(dict)
        attempted_rollouts = len(rollout_jobs)
        valid_rollouts = 0
        for (cand_idx, k), result, job in zip(owners, roll_out['results'], rollout_jobs):
            if result is None or result.get('failed'):
                continue
            if result.get('forcedUsed', 0) != len(job['forced']):
                continue
            if result.get('terminated') and result.get('rewards') is not None:
                values_by_cand[cand_idx][k] = float(result['rewards'][str(job['resample']['seat'])])
                valid_rollouts += 1
            elif result.get('rolloutLeafValue') is not None:
                values_by_cand[cand_idx][k] = max(-1.0, min(1.0, float(result['rolloutLeafValue'])))
                valid_rollouts += 1
        invalid_rollouts = attempted_rollouts - valid_rollouts

        chosen, info = self.select_search_choice(
            cand_indices,
            greedy,
            values_by_cand,
            margin=float(preset['margin']),
            z=float(preset['z']),
            statewise_dominance=bool(critical_endgame),
        )
        # Critical-endgame 2-ply hierarchical sub-stage lookahead (S6-0d):
        # Fires on true near-defeat dead-end nodes (g_mean <= -0.95 and max_mean <= -0.80)
        # where 1-ply found no safe escape, exploring all candidate directions (including greedy's
        # own sub-stages) capped deterministically at <=4 sub-paths (<=64 rollouts at samples=16).
        survival_probe = False
        two_ply_escape = False
        plan = None
        g_mean = info['means'].get(int(greedy), 0.0) if info['means'] else 0.0
        max_mean = max(info['means'].values()) if info['means'] else 0.0
        should_two_ply = (
            critical_endgame
            and not info['overridden']
            and req_type == 'action'
            and req_stage == 'direction'
            and bool(info['means'])
            and g_mean <= -0.95
            and max_mean <= -0.80
        )
        if should_two_ply:
            self.stats['twoPlyEscapeTriggered'] = self.stats.get('twoPlyEscapeTriggered', 0) + 1
            try:
                start_state = search_ctx['snapshot']
                start_config = search_ctx['startConfig']
                hero_ids = start_config.get('heroIds') or [p['hero']['id'] for p in start_state.get('players', [])]
                start_pfm = sanitize_public_face_memory(search_ctx)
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
                    **({'startPublicFaceMemory': start_pfm} if start_pfm is not None else {}),
                }
                prefix = canonical_prefix(list(search_ctx.get('prefix') or []))
                hop_items = [
                    (c_idx, prefix + [{'playerId': seat, 'type': req_type, 'stage': req_stage, 'index': int(c_idx)}], True)
                    for c_idx in cand_indices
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
                        for _, f_pref, _ in hop_items
                    ]
                    p_out = run(probe_jobs,
                        workers=min(self.workers, len(probe_jobs)),
                        device=self.device, binary=True, batch_wait_ms=self.batch_wait_ms,
                    )
                    next_hop = []
                    for (c_idx, f_pref, on_greedy_branch), res in zip(hop_items, p_out['results']):
                        added_card_only = False
                        if hop == 1 and not on_greedy_branch:
                            # Score non-greedy card-only paths too when targeting is automatic/singleton.
                            sub_nodes.append((c_idx, f_pref, 'action', None, [None]))
                            added_card_only = True
                        binfo = (res or {}).get('branchInfo') or {}
                        if res is None or res.get('forcedUsed', 0) != len(f_pref) or binfo.get('status') != 'node' or not res.get('recorded'):
                            continue
                        rec = res['recorded'][0]
                        gate = rec['record']
                        if int(gate['seat']) != seat:
                            continue
                        s_stage = gate.get('stage')
                        s_cands = [int(c) for c in rec['search']['candIndices']]
                        s_greedy = int(rec['choice'])
                        s_pref = res['choices']
                        if (gate.get('requestType') != 'action'
                                or canonical_prefix(s_pref[:len(f_pref)]) != canonical_prefix(f_pref)):
                            continue
                        skipped = s_pref[len(f_pref):]
                        if any(x['playerId'] != seat or x['type'] != 'action'
                               or x.get('stage') not in ('card', 'skill') or x['index'] != 0 for x in skipped):
                            continue
                        if s_stage in ('card', 'skill') and hop == 0:
                            expanded_cards.add(c_idx)
                            for b_idx, branch in enumerate(card_branches(seat, s_stage, s_cands, s_pref)):
                                b_cand = s_cands[b_idx]
                                next_hop.append((c_idx, branch, on_greedy_branch and (b_cand == s_greedy)))
                        elif len(s_cands) >= 2 and s_stage != 'fees':
                            if added_card_only:
                                sub_nodes.pop()
                            # Skip the exact (greedy_card, greedy_target) leaf already evaluated in 1-ply!
                            eval_cands = [sc for sc in s_cands[:3] if not (on_greedy_branch and sc == s_greedy)]
                            if eval_cands:
                                sub_nodes.append((c_idx, s_pref, gate['requestType'], s_stage, eval_cands))
                    hop_items = next_hop

                selected_paths = select_two_ply_paths(
                    sub_nodes, greedy, values_by_cand, probs, seat, max_paths=4,
                )
                if selected_paths:
                    samples = int(preset['samples'])
                    horizon = int(preset['horizon'])
                    r2_jobs, r2_owners = [], []
                    paths = {}
                    for c_idx, sc_key, fp2 in selected_paths:
                        paths[sc_key] = fp2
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
                            r2_owners.append((c_idx, sc_key, k))
                    if r2_jobs:
                        r2_attempted = len(r2_jobs)
                        attempted_rollouts += r2_attempted
                        r2_accounted = False
                        try:
                            r2_out = run(r2_jobs,
                                workers=min(self.workers, len(r2_jobs)),
                                device=self.device, binary=True, batch_wait_ms=self.batch_wait_ms,
                            )
                            r2_valid = 0
                            sub_vals = collections.defaultdict(lambda: collections.defaultdict(dict))
                            for (c_idx, sc_key, k), result, job in zip(r2_owners, r2_out['results'], r2_jobs):
                                if result is None or result.get('failed') or result.get('forcedUsed', 0) != len(job['forced']):
                                    continue
                                if result.get('terminated') and result.get('rewards') is not None:
                                    sub_vals[c_idx][sc_key][k] = float(result['rewards'][str(seat)])
                                    r2_valid += 1
                                elif result.get('rolloutLeafValue') is not None:
                                    sub_vals[c_idx][sc_key][k] = max(-1.0, min(1.0, float(result['rolloutLeafValue'])))
                                    r2_valid += 1
                            valid_rollouts += r2_valid
                            invalid_rollouts += r2_attempted - r2_valid
                            r2_accounted = True
                        except Exception:
                            if not r2_accounted:
                                invalid_rollouts += r2_attempted
                            raise
                        updated_vals = {c: dict(v) for c, v in values_by_cand.items()}
                        best_paths = {}
                        best_means = {}
                        for c_idx, sc_map in sub_vals.items():
                            best_sc, best_m = None, -2.0
                            for sc_key, kmap in sc_map.items():
                                if len(kmap) == samples:
                                    m = sum(kmap.values()) / len(kmap)
                                    if m > best_m:
                                        best_m = m
                                        best_sc = sc_key
                            prior = values_by_cand.get(c_idx) or {}
                            prior_m = (sum(prior.values()) / len(prior)) if prior else -2.0
                            if best_sc is not None and prior and best_m > prior_m:
                                updated_vals[c_idx] = sc_map[best_sc]
                                best_paths[c_idx] = best_sc
                                best_means[c_idx] = best_m
                        if best_paths:
                            p_chosen, p_info = self.select_search_choice(
                                cand_indices, greedy, updated_vals,
                                margin=float(preset['margin']), z=float(preset['z']),
                                statewise_dominance=True,
                            )
                            if p_info['overridden'] and p_chosen in best_paths:
                                chosen, info = p_chosen, p_info
                                two_ply_escape = True
                                survival_probe = True
                                path = paths[best_paths[chosen]]
                                first = len(prefix) + 1 if chosen in expanded_cards else len(path) - 1
                                plan = dict(path=path, next=first, turn=turn_key(search_ctx), mode=active_mode)
                            elif p_chosen == greedy and greedy in best_paths:
                                g_pick, g_info = self.select_search_choice(
                                    [0, 1], 0,
                                    {0: values_by_cand[greedy], 1: updated_vals[greedy]},
                                    margin=float(preset['margin']), z=float(preset['z']),
                                    statewise_dominance=True,
                                )
                                if g_info['overridden']:
                                    chosen = greedy
                                    info = {
                                        **info,
                                        'means': {**info['means'], int(greedy): round(float(best_means[greedy]), 4)},
                                        'q_diff': g_info['q_diff'],
                                        't_stat': g_info['t_stat'],
                                        'shared': g_info['shared'],
                                    }
                                    two_ply_escape = True
                                    survival_probe = True
                                    path = paths[best_paths[greedy]]
                                    first = len(prefix) + 1 if greedy in expanded_cards else len(path) - 1
                                    plan = dict(path=path, next=first, turn=turn_key(search_ctx), mode=active_mode)
            except Exception as err:
                self.stats['twoPlyEscapeSkipped'] = self.stats.get('twoPlyEscapeSkipped', 0) + 1
                print(f'[v36-search] 2-ply escape skipped: {err}', file=sys.stderr, flush=True)

            if not info['overridden'] and not two_ply_escape and g_mean <= -0.95 and max_mean <= -0.80:
                probe_cands = set(cand_indices[:3])
                probe_pairs = [
                    (owner, job) for owner, job in zip(owners, rollout_jobs)
                    if owner[0] in probe_cands
                ]
                probe_owners = [o for o, _ in probe_pairs]
                probe_jobs = [j for _, j in probe_pairs]
                probe_attempted = len(probe_jobs)
                attempted_rollouts += probe_attempted
                probe_accounted = False
                try:
                    probe_out = run(probe_jobs,
                        workers=min(self.workers, len(probe_jobs)),
                        device=self.device,
                        binary=True,
                        batch_wait_ms=self.batch_wait_ms,
                        evaluation_temperature=1.0,
                    )
                    probe_valid = 0
                    probe_vals = collections.defaultdict(dict)
                    for (cand_idx, k), result, job in zip(probe_owners, probe_out['results'], probe_jobs):
                        if result is None or result.get('failed'):
                            continue
                        if result.get('forcedUsed', 0) != len(job['forced']):
                            continue
                        if result.get('terminated') and result.get('rewards') is not None:
                            probe_vals[cand_idx][k] = float(result['rewards'][str(job['resample']['seat'])])
                            probe_valid += 1
                        elif result.get('rolloutLeafValue') is not None:
                            probe_vals[cand_idx][k] = max(-1.0, min(1.0, float(result['rolloutLeafValue'])))
                            probe_valid += 1
                    valid_rollouts += probe_valid
                    invalid_rollouts += probe_attempted - probe_valid
                    probe_accounted = True
                    p_chosen, p_info = self.select_search_choice(
                        [c for c in cand_indices if c in probe_cands],
                        greedy,
                        probe_vals,
                        margin=float(preset['margin']),
                        z=float(preset['z']),
                        statewise_dominance=True,
                    )
                    if p_info['overridden'] and p_info['means'].get(int(p_chosen), -1.0) > -0.95:
                        chosen, info = p_chosen, p_info
                        survival_probe = True
                except Exception as err:
                    self.stats['survivalProbeSkipped'] = self.stats.get('survivalProbeSkipped', 0) + 1
                    if not probe_accounted:
                        invalid_rollouts += probe_attempted
                    print(f'[v36-search] survival probe skipped: {err}', file=sys.stderr, flush=True)

        if two_ply_escape:
            self.stats['twoPlyEscapeOverridden'] = self.stats.get('twoPlyEscapeOverridden', 0) + 1

        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        effective_node = 1 if int(info.get('shared') or 0) >= 4 else 0
        invalid_rate = round(invalid_rollouts / attempted_rollouts, 4) if attempted_rollouts else 0.0
        self.stats['searchedNodes'] += 1
        self.stats['effective_search_nodes'] += effective_node
        self.stats['totalRollouts'] += attempted_rollouts
        self.stats['validRollouts'] += valid_rollouts
        self.stats['attempted_rollouts'] += attempted_rollouts
        self.stats['invalid_rollouts'] += invalid_rollouts
        self.stats['totalSearchMs'] += elapsed_ms
        if info['overridden']:
            self.stats['overrides'] += 1
        if info['confirmed']:
            self.stats['confirmed'] += 1
        is_human_ctx = bool(isinstance(search_ctx, dict) and (search_ctx.get('humanTurn') or search_ctx.get('viaShadowPrefix')))
        if is_human_ctx:
            self.stats['humanTurnSearchedNodes'] = self.stats.get('humanTurnSearchedNodes', 0) + 1
            if info['overridden']:
                self.stats['humanTurnOverrides'] = self.stats.get('humanTurnOverrides', 0) + 1
        pfm_raw = search_ctx.get('publicFaceMemory') if isinstance(search_ctx, dict) else None
        if isinstance(pfm_raw, dict) and pfm_raw.get('hands'):
            self.stats['publicFaceMemoryRequests'] = self.stats.get('publicFaceMemoryRequests', 0) + 1

        return {
            'choice': int(chosen),
            'greedy': int(greedy),
            'searched': True,
            'overridden': bool(info['overridden']),
            'confirmed': bool(info['confirmed']),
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
            'validRollouts': valid_rollouts,
            'totalRollouts': attempted_rollouts,
            'attempted_rollouts': attempted_rollouts,
            'invalid_rollouts': invalid_rollouts,
            'invalid_rollout_rate': invalid_rate,
            'effective_search_nodes': effective_node,
            'latencyMs': round(elapsed_ms, 1),
        }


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
                style = engine.style_for(data.get('aiStyle'))
                decision = follow_commitment(
                    state.get('plan') if state and state['aiStyle'] == style else None,
                    search_ctx,
                    seat,
                    len(observation['candidates']) if isinstance(observation, dict) and isinstance(observation.get('candidates'), list) else 0,
                    mode,
                )
                if decision is None:
                    decision = engine.choose(seat, observation, search_ctx=search_ctx, requested_mode=mode, ai_style=style)
                else:
                    engine.validate_observation(observation)
                    validate_v3_routing(observation)
                    engine.stats['planCommitHits'] = engine.stats.get('planCommitHits', 0) + 1
                next_plan = decision.pop('_plan', None)
                health_snap = engine.health()
                response = {
                    **decision,
                    'sequence': sequence,
                    'protocol': health_snap['protocol'],
                    'architecture': health_snap['architecture'],
                    'checkpointSha256': engine.styles[style][2],
                    'aiStyle': style,
                    'route': decision.get('route') or state['response']['route'],
                    'label': health_snap['label'],
                }
                with sessions_lock:
                    if sessions.get(key) is not state:
                        raise ValueError('Concurrent session update; retry with current sequence')
                    if key not in sessions and len(sessions) >= SESSION_LIMIT:
                        sessions.popitem(last=False)
                    sessions[key] = {'sequence': sequence + 1, 'time': time.monotonic(), 'request': digest, 'response': response, 'plan': next_plan, 'aiStyle': style}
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
    parser.add_argument('--burst-checkpoint', type=Path)
    parser.add_argument('--default-style', choices=list(STYLE_INFO), default='balanced')
    parser.add_argument('--teamwork-search-gate', action=argparse.BooleanOptionalAction, default=True)
    parser.add_argument('--macro-v3', action=argparse.BooleanOptionalAction, default=True)
    parser.add_argument('--checkpoint', type=Path, default=DEFAULT_CHECKPOINT)
    parser.add_argument('--source-root', type=Path, default=DEFAULT_SOURCE_ROOT)
    parser.add_argument('--host', default='127.0.0.1')
    parser.add_argument('--port', type=int, default=4175)
    parser.add_argument('--mode', choices=list(SEARCH_PRESETS.keys()), default='search')
    parser.add_argument('--workers', type=int, default=24)
    parser.add_argument('--threads', type=int, default=4)
    parser.add_argument('--device', choices=['auto', 'cpu', 'cuda'], default='cpu')
    parser.add_argument('--batch-wait-ms', type=int, default=2)
    parser.add_argument('--label', default=None)
    parser.add_argument('--vdraft-checkpoint', type=Path, default=DEFAULT_VDRAFT_CHECKPOINT)
    parser.add_argument('--bp-checkpoint', type=Path, default=DEFAULT_BP_CHECKPOINT)
    parser.add_argument(
        '--no-guard-gem-only-refine',
        action='store_true',
        help='Disable temporary guardrail blocking crystal refinement for pure-gem heroes',
    )
    parser.add_argument(
        '--no-guard-useless-extra-action', action='store_true',
        help='Disable guardrail blocking pure extra actions without a playable follow-up',
    )
    args = parser.parse_args()

    t0 = time.perf_counter()
    engine = V36SearchEngine(
        args.checkpoint,
        args.source_root,
        burst_checkpoint=args.burst_checkpoint, default_style=args.default_style, macro_v3=args.macro_v3, teamwork_search_gate=args.teamwork_search_gate,
        mode=args.mode,
        workers=args.workers,
        threads=args.threads,
        batch_wait_ms=args.batch_wait_ms,
        label=args.label,
        vdraft_path=args.vdraft_checkpoint,
        bp_path=args.bp_checkpoint,
        device=args.device,
        guard_useless_extra_action=not args.no_guard_useless_extra_action,
        guard_gem_only_refine=not args.no_guard_gem_only_refine,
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

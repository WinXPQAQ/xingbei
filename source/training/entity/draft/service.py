"""Thread-safe HTTP service backend for Normal 6-layout Draft, SimpleBP, Official CM02, and Blind Seating."""
import collections
import random
import secrets
import threading
import time
from pathlib import Path

import torch

from .bp_env import (
    BLUE_CM_SEATS,
    CM_LAYOUT_IDX,
    CM_TEAMS,
    PASS_ACTION,
    RED_CM_SEATS,
    new_cm02_bp,
    new_simple_bp,
)
from .bp_policy import BPPolicyValueNet
from .bp_search import DraftEvaluator, choose_bp_action
from .hero_pools import (
    ALL_HEROES,
    LAYOUT_ID_TO_IDX,
    MUTUALLY_EXCLUSIVE_GROUPS,
    SEAT_LAYOUTS,
    SPECIAL_HEROES,
    STANDARD_HEROES,
    draw_normal_seat_hands,
    layout_local_roles,
    seat_names_for_teams,
)
from .seating_solver import (
    choose_normal_seat_hero,
    place_team_heroes,
    sample_seating_from_solution,
    solve_blind_seating,
)
from .vdraft_model import DraftValueNet

ROLE_NAMES = ('独行位', '二连首动', '二连尾动')


class DraftService:
    """Manages trained V_draft + BPPolicyValueNet models and stateful BP sessions."""

    def __init__(self, vdraft_path=None, bp_path=None, *, device='cpu', max_sessions=256):
        self.device = device
        self.max_sessions = max_sessions
        self._lock = threading.Lock()
        self._sessions = collections.OrderedDict()
        self.vdraft = None
        self.bp_model = None
        self.evaluator = None
        self.vdraft_meta = None
        self.bp_meta = None
        self.load_models(vdraft_path, bp_path)

    def load_models(self, vdraft_path=None, bp_path=None):
        with self._lock:
            if vdraft_path and Path(vdraft_path).is_file():
                ckpt = torch.load(vdraft_path, map_location='cpu', weights_only=False)
                self.vdraft = DraftValueNet.from_checkpoint(ckpt, device=self.device)
                self.vdraft_meta = {
                    'path': str(vdraft_path),
                    'valRosters': ckpt.get('valRosters'),
                    'valSeating': ckpt.get('valSeating'),
                    'trainRecords': ckpt.get('trainRecords'),
                    'trainedAt': ckpt.get('trainedAt'),
                }
            if bp_path and Path(bp_path).is_file():
                bckpt = torch.load(bp_path, map_location='cpu', weights_only=False)
                self.bp_model = BPPolicyValueNet.from_checkpoint(bckpt, device=self.device)
                self.bp_meta = {
                    'path': str(bp_path),
                    'cm02': bckpt.get('cm02'),
                    'simple_bp': bckpt.get('simple_bp'),
                    'trainedAt': bckpt.get('trainedAt'),
                }
            if self.vdraft is not None:
                self.evaluator = DraftEvaluator(self.vdraft, bp_model=self.bp_model, device=self.device)
            else:
                self.evaluator = None

    @property
    def trained(self):
        return self.vdraft is not None

    def info(self):
        return {
            'trained': self.trained,
            'hasVdraft': self.vdraft is not None,
            'hasBpPolicy': self.bp_model is not None,
            'vdraft': self.vdraft_meta,
            'bpPolicy': self.bp_meta,
            'standardHeroes': list(STANDARD_HEROES),
            'specialHeroes': list(SPECIAL_HEROES),
            'allHeroes': list(ALL_HEROES),
            'mutuallyExclusiveGroups': [sorted(g) for g in MUTUALLY_EXCLUSIVE_GROUPS],
            'vdraftNumHeroes': self.vdraft.num_heroes if self.vdraft is not None else 0,
            'seatLayouts': [
                {
                    'idx': i,
                    'id': lid,
                    'teams': list(teams),
                    'seatNames': seat_names_for_teams(teams),
                    'roles': [ROLE_NAMES[r] for r in layout_local_roles(i)],
                    'isStandardCm': (i == 0),
                }
                for i, (lid, teams) in enumerate(SEAT_LAYOUTS)
            ],
        }

    def normal_pick(self, payload):
        """Seat-aware AI hero picker for frontend-dealt pools (supports both Normal 1v5 and Multi-Control 3v3)."""
        teams_raw = payload.get('teams')
        layout_req = payload.get('layoutId')
        if teams_raw is not None:
            t_tuple = tuple(teams_raw)
            from .hero_pools import TEAMS_TO_LAYOUT_IDX
            if t_tuple not in TEAMS_TO_LAYOUT_IDX:
                raise ValueError('不支持的非二连座次安排')
            layout_idx = TEAMS_TO_LAYOUT_IDX[t_tuple]
        elif layout_req in LAYOUT_ID_TO_IDX:
            layout_idx = LAYOUT_ID_TO_IDX[layout_req]
        else:
            layout_idx = 0

        layout_id, teams = SEAT_LAYOUTS[layout_idx]
        pools_raw = payload.get('pools') or {}
        human_seats = set(int(s) for s in (payload.get('humanSeats') or []))
        known_raw = payload.get('knownSeats') or {}
        known_seats = {int(k): v for k, v in known_raw.items() if v}
        mode = payload.get('mode', 'normal')
        temperature = float(payload.get('temperature', 0.018))
        max_drop = float(payload.get('maxDrop', 0.030))
        rng = random.Random()

        ai_seats = [s for s in range(6) if s not in human_seats and str(s) in pools_raw]
        choices = {}
        details = {}

        if self.vdraft is None:
            used = set(known_seats.values())
            for s in ai_seats:
                cands = [h for h in pools_raw[str(s)] if h not in used]
                chosen = rng.choice(cands)
                choices[str(s)] = chosen
                used.add(chosen)
                details[str(s)] = [{'heroId': h, 'winProb': 0.5, 'selectProb': round(1.0 / len(cands), 4), 'viable': True} for h in cands]
            return {'trained': False, 'layoutIdx': layout_idx, 'layoutId': layout_id, 'choices': choices, 'details': details}

        # Multi-control mode: if AI controls all 3 seats of one team, jointly optimize 3-hero synergy + seat fit!
        if mode == 'multi' and len(ai_seats) == 3 and len({teams[s] for s in ai_seats}) == 1:
            ai_team = teams[ai_seats[0]]
            # Step 1: prune each seat to top-4 individually by marginal V_draft (max 4^3 = 64 combos -> < 2 ms!).
            top_per_seat = []
            for s in ai_seats:
                res = choose_normal_seat_hero(
                    self.vdraft, layout_idx, s, pools_raw[str(s)],
                    temperature=temperature, max_drop=max_drop, rng=rng, device=self.device,
                )
                details[str(s)] = res['candidates']
                ranked = sorted(res['candidates'], key=lambda x: -x['winProb'])
                top_per_seat.append([x['heroId'] for x in ranked[:4]])
            import itertools
            combos = [c for c in itertools.product(*top_per_seat) if len(set(c)) == 3]
            rosters = []
            for c in combos:
                row = [None] * 6
                for s, h in zip(ai_seats, c):
                    row[s] = h
                rosters.append(row)
            from .vdraft_model import encode_rosters
            ht, lt = encode_rosters(rosters, [layout_idx] * len(rosters), device=self.device, max_hero_idx=self.vdraft.num_heroes)
            red_probs = self.vdraft.predict_probs(ht, lt).detach().cpu().tolist()
            own_scores = [p if ai_team == 'red' else (1.0 - p) for p in red_probs]
            best_sc = max(own_scores)
            viable = [i for i, sc in enumerate(own_scores) if sc >= best_sc - max_drop * 0.7]
            import math
            exps = [math.exp((own_scores[i] - best_sc) / max(temperature, 1e-4)) for i in viable]
            z = sum(exps)
            u, acc = rng.random(), 0.0
            pick_idx = viable[0]
            for idx, e in zip(viable, exps):
                acc += e / z
                if u <= acc:
                    pick_idx = idx
                    break
            for s, h in zip(ai_seats, combos[pick_idx]):
                choices[str(s)] = h
            return {
                'trained': True,
                'layoutIdx': layout_idx,
                'layoutId': layout_id,
                'teamSynergyWinProb': round(own_scores[pick_idx], 4),
                'choices': choices,
                'details': details,
            }

        # Standard normal mode: each AI seat picks independently from its own X candidates without peeking at others.
        for s in ai_seats:
            res = choose_normal_seat_hero(
                self.vdraft, layout_idx, s, pools_raw[str(s)],
                known_seats=known_seats,
                temperature=temperature, max_drop=max_drop, rng=rng, device=self.device,
            )
            choices[str(s)] = res['chosen']
            details[str(s)] = res['candidates']
        return {'trained': True, 'layoutIdx': layout_idx, 'layoutId': layout_id, 'choices': choices, 'details': details}

    def normal_deal(self, payload):
        """Deal X (3..10) distinct heroes per seat on chosen/random 2-pair layout and precompute AI seat picks."""
        x = int(payload.get('candidatesPerSeat', 5))
        if not 3 <= x <= 10:
            raise ValueError('每人候选将数须在 3 到 10 之间')
        include_special = bool(payload.get('includeSpecial', True))
        layout_req = payload.get('layoutId', 'random')
        human_seat_req = payload.get('humanSeat', 'random')
        temperature = float(payload.get('temperature', 0.018))
        max_drop = float(payload.get('maxDrop', 0.030))
        rng = random.Random()

        if layout_req == 'random' or layout_req is None:
            layout_idx = rng.randrange(len(SEAT_LAYOUTS))
        elif layout_req in LAYOUT_ID_TO_IDX:
            layout_idx = LAYOUT_ID_TO_IDX[layout_req]
        else:
            raise ValueError(f'未知座次: {layout_req}')

        if human_seat_req == 'random' or human_seat_req is None:
            human_seat = rng.randrange(6)
        else:
            human_seat = int(human_seat_req)
            if not 0 <= human_seat < 6:
                raise ValueError('玩家座次须在 0..5 之间')

        layout_id, teams = SEAT_LAYOUTS[layout_idx]
        seat_names = seat_names_for_teams(teams)
        roles = [ROLE_NAMES[r] for r in layout_local_roles(layout_idx)]
        hands = draw_normal_seat_hands(x, include_special=include_special, rng=rng)

        # Each AI seat chooses from its own X candidates strictly based on layout + seat (no peeking at others!).
        ai_picks = {}
        ai_details = {}
        human_scores = None
        for s in range(6):
            if self.vdraft is not None:
                res = choose_normal_seat_hero(
                    self.vdraft, layout_idx, s, hands[s],
                    temperature=temperature, max_drop=max_drop, rng=rng, device=self.device,
                )
                if s == human_seat:
                    human_scores = res['candidates']
                else:
                    ai_picks[str(s)] = res['chosen']
                    ai_details[str(s)] = res['candidates']
            else:
                if s == human_seat:
                    human_scores = [{'heroId': h, 'winProb': 0.5, 'selectProb': round(1.0 / len(hands[s]), 4), 'viable': True} for h in hands[s]]
                else:
                    ai_picks[str(s)] = rng.choice(hands[s])
                    ai_details[str(s)] = [{'heroId': h, 'winProb': 0.5, 'selectProb': round(1.0 / len(hands[s]), 4), 'viable': True} for h in hands[s]]

        return {
            'trained': self.trained,
            'layoutIdx': layout_idx,
            'layoutId': layout_id,
            'teams': list(teams),
            'seatNames': seat_names,
            'seatRoles': roles,
            'humanSeat': human_seat,
            'candidatesPerSeat': x,
            'includeSpecial': include_special,
            'humanCandidates': list(hands[human_seat]),
            'humanCandidateStats': human_scores,
            'aiChoices': ai_picks,
            'aiDetails': ai_details,
        }

    def _put_session(self, sid, entry):
        with self._lock:
            self._sessions[sid] = entry
            self._sessions.move_to_end(sid)
            while len(self._sessions) > self.max_sessions:
                self._sessions.popitem(last=False)

    def _get_session(self, sid):
        with self._lock:
            entry = self._sessions.get(sid)
            if entry is None:
                raise ValueError('BP 会话不存在或已过期，请重新开始')
            self._sessions.move_to_end(sid)
            return entry

    def bp_start(self, payload):
        mode = payload.get('mode', 'simple_bp')
        if mode not in ('simple_bp', 'cm02'):
            raise ValueError(f'不支持的 BP 模式: {mode}')
        human_team = payload.get('humanTeam', 'red')
        if human_team not in ('red', 'blue', 'none'):
            raise ValueError('humanTeam 须为 red / blue / none')
        rng = random.Random()
        if mode == 'cm02':
            # Official CM02: strictly non-special 50-hero pool, 27 -> 9+9+9 piles.
            state = new_cm02_bp(rng=rng)
            include_special = False
        else:
            pool_size = int(payload.get('poolSize', 18))
            include_special = bool(payload.get('includeSpecial', False))
            if not 12 <= pool_size <= (44 if not include_special else 60):
                raise ValueError('角色池数量超出合法范围')
            state = new_simple_bp(pool_size=pool_size, include_special=include_special, rng=rng)

        sid = secrets.token_hex(12)
        self._put_session(sid, {
            'state': state,
            'mode': mode,
            'humanTeam': human_team,
            'createdAt': time.time(),
            'lastEvalRed': 0.5,
        })
        return {
            'sessionId': sid,
            'trained': self.trained,
            'hasBpPolicy': self.bp_model is not None,
            'humanTeam': human_team,
            'state': state.to_dict(),
        }

    def bp_step(self, payload):
        sid = payload.get('sessionId')
        action = payload.get('action')
        entry = self._get_session(sid)
        state = entry['state']
        if state.is_terminal:
            raise ValueError('BP 已结束')
        if state.mode == 'cm02' and state.phase == 'pile_select':
            action = int(action)
        nxt = state.step_action(action)
        entry['state'] = nxt
        out = {
            'sessionId': sid,
            'trained': self.trained,
            'state': nxt.to_dict(),
        }
        if nxt.is_terminal and self.evaluator is not None:
            out['terminalValueRed'] = round(self.evaluator.evaluate_terminal(nxt), 4)
        return out

    def bp_ai(self, payload):
        sid = payload.get('sessionId')
        sims = int(payload.get('simulations', 120))
        sims = max(16, min(400, sims))
        entry = self._get_session(sid)
        state = entry['state']
        if state.is_terminal:
            raise ValueError('BP 已结束')

        t0 = time.perf_counter()
        rng = random.Random()
        if self.evaluator is not None:
            res = choose_bp_action(state, self.evaluator, simulations=sims, temperature=0.0, rng=rng)
            action = res['action']
            val_red = res.get('rootValueRed', 0.5)
            visits = res.get('visits') or {}
            action_vals = res.get('actionValuesRed') or {}
            top = sorted(visits.items(), key=lambda kv: -kv[1])[:5]
            top_cands = [
                {'action': a, 'visits': v, 'valueRed': action_vals.get(a)}
                for a, v in top
            ]
        else:
            legal = state.legal_actions()
            action = PASS_ACTION if (PASS_ACTION in legal and rng.random() < 0.7) else rng.choice(legal)
            val_red = 0.5
            top_cands = []

        nxt = state.step_action(action)
        entry['state'] = nxt
        entry['lastEvalRed'] = val_red
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 1)

        out = {
            'sessionId': sid,
            'trained': self.trained,
            'decision': {
                'team': state.current_team,
                'actionType': state.current_action_type,
                'targetSeat': state.target_seat,
                'action': action,
                'rootValueRed': val_red,
                'topCandidates': top_cands,
                'latencyMs': elapsed_ms,
            },
            'state': nxt.to_dict(),
        }
        if nxt.is_terminal and self.evaluator is not None:
            out['terminalValueRed'] = round(self.evaluator.evaluate_terminal(nxt), 4)
        return out

    def seating_solve(self, payload):
        """Solve blind 6x6 Nash seating for SimpleBP (or any 3v3 hero sets on any 6-layout)."""
        red_heroes = list(payload.get('redHeroes') or [])
        blue_heroes = list(payload.get('blueHeroes') or [])
        if len(red_heroes) != 3 or len(blue_heroes) != 3:
            raise ValueError('排座需要红蓝各 3 名英雄')
        layout_idx = int(payload.get('layoutIdx', CM_LAYOUT_IDX))
        teams = SEAT_LAYOUTS[layout_idx][1]
        human_team = payload.get('humanTeam', 'red')
        human_order = payload.get('humanOrder')
        rng = random.Random()

        if self.vdraft is not None:
            sol = solve_blind_seating(
                self.vdraft, red_heroes, blue_heroes, layout_idx=layout_idx, device=self.device,
            )
            ai_red = sample_seating_from_solution(sol, 'red', rng=rng)
            ai_blue = sample_seating_from_solution(sol, 'blue', rng=rng)
            nash_val = round(float(sol['nashValue']), 4)
            rand_val = round(float(sol['randomSeatingValue']), 4)
        else:
            ai_red = list(red_heroes)
            ai_blue = list(blue_heroes)
            rng.shuffle(ai_red)
            rng.shuffle(ai_blue)
            nash_val = 0.5
            rand_val = 0.5

        final_red = list(human_order) if (human_team == 'red' and human_order) else ai_red
        final_blue = list(human_order) if (human_team == 'blue' and human_order) else ai_blue
        if set(final_red) != set(red_heroes) or set(final_blue) != set(blue_heroes):
            raise ValueError('排座英雄与已选 3 人不一致')

        final_hero_ids = place_team_heroes(teams, final_red, final_blue)
        final_red_wr = nash_val
        if self.vdraft is not None:
            from .vdraft_model import encode_rosters
            ht, lt = encode_rosters([final_hero_ids], [layout_idx], device=self.device, max_hero_idx=self.vdraft.num_heroes)
            final_red_wr = round(float(self.vdraft.predict_probs(ht, lt)[0].item()), 4)

        return {
            'trained': self.trained,
            'layoutIdx': layout_idx,
            'layoutId': SEAT_LAYOUTS[layout_idx][0],
            'teams': list(teams),
            'redOrder': final_red,
            'blueOrder': final_blue,
            'finalHeroIds': final_hero_ids,
            'nashValueRed': nash_val,
            'randomSeatingValueRed': rand_val,
            'actualMatchupRedWR': final_red_wr,
        }

"""Exact Ban/Pick state machines for both Xingbei 3v3 BP modes (fixed Standard CM seat layout RBBRRB):

1. SimpleBPState (赛事常用简化版 BP):
   - Configurable hero pool size X (default 18) and `include_special` (50 Standard vs 70 Full).
   - Fixed 10-step captain sequence:
     红禁1 -> 蓝禁2 -> 红选1 -> 蓝选2 -> 红选1 -> 蓝禁1 -> 红选1 -> 蓝选1
   - After picks complete, both captains secretly arrange their 3 heroes into Red seats [0, 3, 4]
     and Blue seats [1, 2, 5] (blind seating solved via 6x6 Nash equilibrium over V_draft).

2. CM02BPState (官方比赛 CM02 模式):
   - Strictly non-special (50 Standard competition heroes, mutual exclusivity enforced).
   - Phase 1 (`pile_select`): 27 heroes split into three 9-hero piles; Red picks 1 pile, Blue picks 1 pile -> 18-hero pool.
   - Phase 2 (`bp`):
     Initial bans: 红禁1 -> 蓝禁2 (15 remain)
     Direct seat-bound picks: 红1(seat 0) -> 蓝1(seat 1) -> 红2(seat 3) -> 蓝2(seat 2) -> 蓝3(seat 5) -> 红3(seat 4)
     Insert Ban: Each team has exactly 1 Insert Ban, optionally usable right before any opponent pick.
"""
from dataclasses import dataclass, field
import random

from .hero_pools import SEAT_LAYOUTS, draw_cm02_piles, draw_legal_pool

CM_LAYOUT_IDX = 0
CM_TEAMS = SEAT_LAYOUTS[CM_LAYOUT_IDX][1]  # ('red', 'blue', 'blue', 'red', 'red', 'blue')
RED_CM_SEATS = (0, 3, 4)
BLUE_CM_SEATS = (1, 2, 5)

PASS_ACTION = '__PASS__'

# Mode 1: Tournament Simple BP (10 steps: 4 bans + 6 unseated picks).
SIMPLE_BP_SCHEDULE = (
    ('red', 'ban'),     # 0: 红禁1
    ('blue', 'ban'),    # 1: 蓝禁1/2
    ('blue', 'ban'),    # 2: 蓝禁2/2
    ('red', 'pick'),    # 3: 红选1
    ('blue', 'pick'),   # 4: 蓝选1/2
    ('blue', 'pick'),   # 5: 蓝选2/2
    ('red', 'pick'),    # 6: 红选2
    ('blue', 'ban'),    # 7: 蓝禁3
    ('red', 'pick'),    # 8: 红选3
    ('blue', 'pick'),   # 9: 蓝选3
)

# Mode 2: Official CM02 seat-bound pick schedule (after 3 initial bans: R_ban, B_ban, B_ban).
CM02_INIT_BANS = (
    ('red', 'ban'),
    ('blue', 'ban'),
    ('blue', 'ban'),
)
CM02_PICK_SCHEDULE = (
    ('red', 0),   # 红1
    ('blue', 1),  # 蓝1
    ('red', 3),   # 红2
    ('blue', 2),  # 蓝2
    ('blue', 5),  # 蓝3
    ('red', 4),   # 红3 (last-pick counter)
)


def other_team(team):
    return 'blue' if team == 'red' else 'red'


@dataclass(frozen=True)
class SimpleBPState:
    """Immutable state for Tournament Simple BP (before blind seating)."""
    pool: tuple
    include_special: bool = False
    step: int = 0
    red_bans: tuple = ()
    blue_bans: tuple = ()
    red_picks: tuple = ()
    blue_picks: tuple = ()
    history: tuple = ()

    @property
    def mode(self):
        return 'simple_bp'

    @property
    def is_terminal(self):
        return self.step >= len(SIMPLE_BP_SCHEDULE)

    @property
    def current_team(self):
        return None if self.is_terminal else SIMPLE_BP_SCHEDULE[self.step][0]

    @property
    def current_action_type(self):
        return None if self.is_terminal else SIMPLE_BP_SCHEDULE[self.step][1]

    @property
    def target_seat(self):
        return None

    @property
    def red_insert_ban_left(self):
        return 0

    @property
    def blue_insert_ban_left(self):
        return 0

    @property
    def seats(self):
        return (None, None, None, None, None, None)

    def available_heroes(self):
        used = set(self.red_bans) | set(self.blue_bans) | set(self.red_picks) | set(self.blue_picks)
        return [h for h in self.pool if h not in used]

    def legal_actions(self):
        if self.is_terminal:
            return []
        return self.available_heroes()

    def step_action(self, action):
        if self.is_terminal:
            raise ValueError('SimpleBPState is already terminal')
        avail = set(self.available_heroes())
        if action not in avail:
            raise ValueError(f'Illegal SimpleBP action: {action}')
        team, kind = SIMPLE_BP_SCHEDULE[self.step]
        rb, bb = self.red_bans, self.blue_bans
        rp, bp = self.red_picks, self.blue_picks
        if kind == 'ban':
            if team == 'red':
                rb = rb + (action,)
            else:
                bb = bb + (action,)
        else:
            if team == 'red':
                rp = rp + (action,)
            else:
                bp = bp + (action,)
        return SimpleBPState(
            pool=self.pool,
            include_special=self.include_special,
            step=self.step + 1,
            red_bans=rb,
            blue_bans=bb,
            red_picks=rp,
            blue_picks=bp,
            history=self.history + ((team, kind, action, None),),
        )

    def state_key(self):
        return (
            'simple_bp',
            self.step,
            frozenset(self.red_bans),
            frozenset(self.blue_bans),
            frozenset(self.red_picks),
            frozenset(self.blue_picks),
        )

    def to_dict(self):
        return {
            'mode': 'simple_bp',
            'layoutId': 'rbbrrb',
            'includeSpecial': self.include_special,
            'pool': list(self.pool),
            'step': self.step,
            'totalSteps': len(SIMPLE_BP_SCHEDULE),
            'isTerminal': self.is_terminal,
            'currentTeam': self.current_team,
            'actionType': self.current_action_type,
            'redBans': list(self.red_bans),
            'blueBans': list(self.blue_bans),
            'redPicks': list(self.red_picks),
            'bluePicks': list(self.blue_picks),
            'legalActions': self.legal_actions(),
            'history': [
                {'team': t, 'type': k, 'heroId': a, 'seat': s}
                for (t, k, a, s) in self.history
            ],
        }


def new_simple_bp(*, pool_size=18, include_special=False, pool=None, rng=None):
    if pool is None:
        pool = draw_legal_pool(pool_size, include_special=include_special, enforce_exclusivity=True, rng=rng)
    if len(pool) < 10:
        raise ValueError('Simple BP requires at least 10 heroes in the pool')
    return SimpleBPState(pool=tuple(pool), include_special=bool(include_special))


@dataclass(frozen=True)
class CM02BPState:
    """Immutable state for Official CM02 BP (Phase 1: 9+9+9 pile select, Phase 2: init bans + seat picks + insert ban)."""
    piles: tuple = ()            # 3 tuples of 9 heroes during pile phase (kept for reference)
    chosen_piles: tuple = ()     # tuple of chosen pile indices (length 0, 1, or 2)
    pool: tuple = ()             # 18-hero merged pool once pile phase completes
    init_ban_idx: int = 0        # 0..3
    pick_idx: int = 0            # 0..6
    awaiting_insert_ban: bool = False
    red_insert_ban_left: int = 1
    blue_insert_ban_left: int = 1
    red_bans: tuple = ()
    blue_bans: tuple = ()
    seats: tuple = (None, None, None, None, None, None)  # exact 6 CM seats
    history: tuple = ()

    @property
    def mode(self):
        return 'cm02'

    @property
    def phase(self):
        if len(self.pool) == 0:
            return 'pile_select'
        if self.pick_idx >= len(CM02_PICK_SCHEDULE):
            return 'done'
        return 'bp'

    @property
    def is_terminal(self):
        return self.phase == 'done'

    @property
    def current_team(self):
        if self.phase == 'pile_select':
            return 'red' if len(self.chosen_piles) == 0 else 'blue'
        if self.phase == 'done':
            return None
        if self.init_ban_idx < len(CM02_INIT_BANS):
            return CM02_INIT_BANS[self.init_ban_idx][0]
        pick_team, _ = CM02_PICK_SCHEDULE[self.pick_idx]
        if self.awaiting_insert_ban:
            return other_team(pick_team)
        return pick_team

    @property
    def current_action_type(self):
        if self.phase == 'pile_select':
            return 'pile'
        if self.phase == 'done':
            return None
        if self.init_ban_idx < len(CM02_INIT_BANS):
            return 'ban'
        if self.awaiting_insert_ban:
            return 'insert_ban'
        return 'pick'

    @property
    def target_seat(self):
        if self.phase != 'bp' or self.init_ban_idx < len(CM02_INIT_BANS) or self.awaiting_insert_ban:
            return None
        return CM02_PICK_SCHEDULE[self.pick_idx][1]

    @property
    def red_picks(self):
        return tuple(self.seats[s] for s in RED_CM_SEATS if self.seats[s] is not None)

    @property
    def blue_picks(self):
        return tuple(self.seats[s] for s in BLUE_CM_SEATS if self.seats[s] is not None)

    def available_heroes(self):
        used = set(self.red_bans) | set(self.blue_bans) | {h for h in self.seats if h is not None}
        return [h for h in self.pool if h not in used]

    def legal_actions(self):
        if self.phase == 'done':
            return []
        if self.phase == 'pile_select':
            return [i for i in range(len(self.piles)) if i not in self.chosen_piles]
        avail = self.available_heroes()
        if self.awaiting_insert_ban:
            return [PASS_ACTION] + avail
        return avail

    def _enter_pick_step(self, next_pick_idx, r_ib, b_ib):
        """Determine whether the opponent can insert-ban before `next_pick_idx`."""
        if next_pick_idx >= len(CM02_PICK_SCHEDULE):
            return False
        pick_team, _ = CM02_PICK_SCHEDULE[next_pick_idx]
        opp = other_team(pick_team)
        opp_ib = r_ib if opp == 'red' else b_ib
        return opp_ib > 0

    def step_action(self, action):
        if self.phase == 'done':
            raise ValueError('CM02BPState is already terminal')

        if self.phase == 'pile_select':
            pile_idx = int(action)
            if pile_idx not in self.legal_actions():
                raise ValueError(f'Illegal pile selection: {action}')
            team = self.current_team
            new_chosen = self.chosen_piles + (pile_idx,)
            new_pool = ()
            if len(new_chosen) == 2:
                merged = list(self.piles[new_chosen[0]]) + list(self.piles[new_chosen[1]])
                new_pool = tuple(merged)
            return CM02BPState(
                piles=self.piles,
                chosen_piles=new_chosen,
                pool=new_pool,
                init_ban_idx=0,
                pick_idx=0,
                awaiting_insert_ban=False,
                red_insert_ban_left=self.red_insert_ban_left,
                blue_insert_ban_left=self.blue_insert_ban_left,
                red_bans=self.red_bans,
                blue_bans=self.blue_bans,
                seats=self.seats,
                history=self.history + ((team, 'pile', pile_idx, None),),
            )

        avail = set(self.available_heroes())

        # Initial 3 bans: R_ban, B_ban, B_ban.
        if self.init_ban_idx < len(CM02_INIT_BANS):
            if action not in avail:
                raise ValueError(f'Illegal CM02 init ban: {action}')
            team = CM02_INIT_BANS[self.init_ban_idx][0]
            rb = self.red_bans + ((action,) if team == 'red' else ())
            bb = self.blue_bans + ((action,) if team == 'blue' else ())
            next_init = self.init_ban_idx + 1
            await_ib = False
            if next_init >= len(CM02_INIT_BANS):
                await_ib = self._enter_pick_step(0, self.red_insert_ban_left, self.blue_insert_ban_left)
            return CM02BPState(
                piles=self.piles,
                chosen_piles=self.chosen_piles,
                pool=self.pool,
                init_ban_idx=next_init,
                pick_idx=0,
                awaiting_insert_ban=await_ib,
                red_insert_ban_left=self.red_insert_ban_left,
                blue_insert_ban_left=self.blue_insert_ban_left,
                red_bans=rb,
                blue_bans=bb,
                seats=self.seats,
                history=self.history + ((team, 'ban', action, None),),
            )

        # Insert-ban decision window right before opponent's pick.
        if self.awaiting_insert_ban:
            team = self.current_team
            if action == PASS_ACTION:
                return CM02BPState(
                    piles=self.piles,
                    chosen_piles=self.chosen_piles,
                    pool=self.pool,
                    init_ban_idx=self.init_ban_idx,
                    pick_idx=self.pick_idx,
                    awaiting_insert_ban=False,
                    red_insert_ban_left=self.red_insert_ban_left,
                    blue_insert_ban_left=self.blue_insert_ban_left,
                    red_bans=self.red_bans,
                    blue_bans=self.blue_bans,
                    seats=self.seats,
                    history=self.history + ((team, 'insert_ban_pass', PASS_ACTION, None),),
                )
            if action not in avail:
                raise ValueError(f'Illegal CM02 insert ban: {action}')
            r_ib = self.red_insert_ban_left - (1 if team == 'red' else 0)
            b_ib = self.blue_insert_ban_left - (1 if team == 'blue' else 0)
            rb = self.red_bans + ((action,) if team == 'red' else ())
            bb = self.blue_bans + ((action,) if team == 'blue' else ())
            return CM02BPState(
                piles=self.piles,
                chosen_piles=self.chosen_piles,
                pool=self.pool,
                init_ban_idx=self.init_ban_idx,
                pick_idx=self.pick_idx,
                awaiting_insert_ban=False,
                red_insert_ban_left=r_ib,
                blue_insert_ban_left=b_ib,
                red_bans=rb,
                blue_bans=bb,
                seats=self.seats,
                history=self.history + ((team, 'insert_ban', action, None),),
            )

        # Seat-bound Pick step.
        if action not in avail:
            raise ValueError(f'Illegal CM02 pick: {action}')
        team, seat = CM02_PICK_SCHEDULE[self.pick_idx]
        new_seats = list(self.seats)
        new_seats[seat] = action
        next_pick = self.pick_idx + 1
        await_ib = self._enter_pick_step(next_pick, self.red_insert_ban_left, self.blue_insert_ban_left)
        return CM02BPState(
            piles=self.piles,
            chosen_piles=self.chosen_piles,
            pool=self.pool,
            init_ban_idx=self.init_ban_idx,
            pick_idx=next_pick,
            awaiting_insert_ban=await_ib,
            red_insert_ban_left=self.red_insert_ban_left,
            blue_insert_ban_left=self.blue_insert_ban_left,
            red_bans=self.red_bans,
            blue_bans=self.blue_bans,
            seats=tuple(new_seats),
            history=self.history + ((team, 'pick', action, seat),),
        )

    def state_key(self):
        return (
            'cm02',
            self.chosen_piles,
            self.init_ban_idx,
            self.pick_idx,
            self.awaiting_insert_ban,
            self.red_insert_ban_left,
            self.blue_insert_ban_left,
            frozenset(self.red_bans),
            frozenset(self.blue_bans),
            self.seats,
        )

    def to_dict(self):
        return {
            'mode': 'cm02',
            'layoutId': 'rbbrrb',
            'includeSpecial': False,
            'phase': self.phase,
            'piles': [list(p) for p in self.piles],
            'chosenPiles': list(self.chosen_piles),
            'pool': list(self.pool),
            'initBanIdx': self.init_ban_idx,
            'pickIdx': self.pick_idx,
            'awaitingInsertBan': self.awaiting_insert_ban,
            'redInsertBanLeft': self.red_insert_ban_left,
            'blueInsertBanLeft': self.blue_insert_ban_left,
            'isTerminal': self.is_terminal,
            'currentTeam': self.current_team,
            'actionType': self.current_action_type,
            'targetSeat': self.target_seat,
            'redBans': list(self.red_bans),
            'blueBans': list(self.blue_bans),
            'seats': list(self.seats),
            'legalActions': self.legal_actions(),
            'history': [
                {'team': t, 'type': k, 'action': a, 'seat': s}
                for (t, k, a, s) in self.history
            ],
        }


def new_cm02_bp(*, piles=None, pool=None, rng=None):
    """Create a fresh CM02 BP state.
    - Default: draws 27 standard heroes into 3 piles of 9 (Phase 1: pile select).
    - If `pool` (18 heroes) is provided directly, starts right at Phase 2 (BP).
    """
    if pool is not None:
        if len(pool) < 11:
            raise ValueError('CM02 BP pool requires at least 11 heroes')
        return CM02BPState(pool=tuple(pool))
    if piles is None:
        piles = draw_cm02_piles(rng=rng)
    assert len(piles) == 3 and all(len(p) == 9 for p in piles)
    return CM02BPState(piles=tuple(tuple(p) for p in piles))

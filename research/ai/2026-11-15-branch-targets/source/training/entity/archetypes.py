"""Python mirror of archetypes.mjs: deterministic 6-seat synergy rosters over all 70 heroes."""
import json
from pathlib import Path

_DATA = json.loads(Path(__file__).with_name('archetypes.json').read_text())
ARCHETYPES = _DATA['archetypes']
TEAM_TEMPLATES = _DATA['team_templates']
MATCHUP_PAIRS = _DATA['matchup_pairs']
ALL_HEROES = sorted({hero for pool in ARCHETYPES.values() for hero in pool})

# Seat teams: 0=red, 1=blue, 2=blue, 3=red, 4=red, 5=blue
RED_SEATS = (0, 3, 4)
BLUE_SEATS = (1, 2, 5)


def _make_rng(seed):
    state = (seed & 0xFFFFFFFF) or 1

    def next_float():
        nonlocal state
        state = (state * 1664525 + 1013904223) & 0xFFFFFFFF
        return state / 4294967296.0

    return next_float


def _pick_from(pool, used, rng):
    avail = [h for h in pool if h not in used]
    src = avail if avail else [h for h in ALL_HEROES if h not in used]
    choice = src[int(rng() * len(src))]
    used.add(choice)
    return choice


def synergy_roster(index):
    """Deterministic 6-hero synergy matchup roster, bit-for-bit aligned with archetypes.mjs."""
    rng = _make_rng(20261204 + index * 2654435761)
    a_idx, b_idx = MATCHUP_PAIRS[index % len(MATCHUP_PAIRS)]
    flip = (index // len(MATCHUP_PAIRS)) % 2 == 1
    red_tpl = TEAM_TEMPLATES[b_idx if flip else a_idx]
    blue_tpl = TEAM_TEMPLATES[a_idx if flip else b_idx]
    used = set()
    heroes = [None] * 6
    for i in range(3):
        heroes[RED_SEATS[i]] = _pick_from(ARCHETYPES[red_tpl[i]], used, rng)
    for i in range(3):
        heroes[BLUE_SEATS[i]] = _pick_from(ARCHETYPES[blue_tpl[i]], used, rng)
    return heroes

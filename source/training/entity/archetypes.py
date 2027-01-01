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


HERO_ARCHETYPES = {}
for _arch_name, _pool in ARCHETYPES.items():
    for _hero in _pool:
        HERO_ARCHETYPES.setdefault(_hero, []).append(_arch_name)


def synergy_roster_for_hero(index, target_hero, learner_team='red'):
    """Build a coherent 6-hero synergy matchup with `target_hero` placed in a matching slot on `learner_team`."""
    rng = _make_rng(20261205 + index * 2654435761)
    hero_archs = HERO_ARCHETYPES.get(target_hero)
    if not hero_archs:
        return synergy_roster(index)
    target_arch = hero_archs[index % len(hero_archs)]
    matching_templates = [ti for ti, tpl in enumerate(TEAM_TEMPLATES) if target_arch in tpl]
    if not matching_templates:
        return synergy_roster(index)
    own_tpl_idx = matching_templates[index % len(matching_templates)]
    # Pair against a contrasting template (prefer matched pairs containing own_tpl_idx, else stone_econ templates 6/7/8).
    paired_opps = [
        b if a == own_tpl_idx else a
        for a, b in MATCHUP_PAIRS
        if a == own_tpl_idx or b == own_tpl_idx
    ]
    opp_pool = paired_opps if paired_opps else [6, 7, 8, 0]
    opp_tpl_idx = opp_pool[(index // max(1, len(matching_templates))) % len(opp_pool)]

    own_tpl = list(TEAM_TEMPLATES[own_tpl_idx])
    opp_tpl = list(TEAM_TEMPLATES[opp_tpl_idx])
    own_seats = RED_SEATS if learner_team == 'red' else BLUE_SEATS
    opp_seats = BLUE_SEATS if learner_team == 'red' else RED_SEATS

    # Put target_hero in a matching archetype slot on learner_team; rotate slot index deterministically.
    match_slots = [i for i, a in enumerate(own_tpl) if a == target_arch]
    chosen_slot = match_slots[index % len(match_slots)]

    used = {target_hero}
    heroes = [None] * 6
    heroes[own_seats[chosen_slot]] = target_hero
    for i in range(3):
        if i == chosen_slot:
            continue
        heroes[own_seats[i]] = _pick_from(ARCHETYPES[own_tpl[i]], used, rng)
    for i in range(3):
        heroes[opp_seats[i]] = _pick_from(ARCHETYPES[opp_tpl[i]], used, rng)
    return heroes


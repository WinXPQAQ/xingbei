"""Official Xingbei 3v3 hero pools (50 Standard vs 20 Special/Trick), mutual-exclusivity rules, and 6 two-pair seat layouts."""
import random

# 6 valid non-triple, non-alternating 3v3 seat layouts (seat 0 = Red first player).
SEAT_LAYOUTS = (
    ('rbbrrb', ('red', 'blue', 'blue', 'red', 'red', 'blue')),  # 0: Standard CM (122112)
    ('rbrrbb', ('red', 'blue', 'red', 'red', 'blue', 'blue')),  # 1
    ('rbrbbr', ('red', 'blue', 'red', 'blue', 'blue', 'red')),  # 2
    ('rbbrbr', ('red', 'blue', 'blue', 'red', 'blue', 'red')),  # 3
    ('rrbbrb', ('red', 'red', 'blue', 'blue', 'red', 'blue')),  # 4
    ('rrbrbb', ('red', 'red', 'blue', 'red', 'blue', 'blue')),  # 5
)

LAYOUT_ID_TO_IDX = {lid: idx for idx, (lid, _) in enumerate(SEAT_LAYOUTS)}
TEAMS_TO_LAYOUT_IDX = {teams: idx for idx, (_, teams) in enumerate(SEAT_LAYOUTS)}

# 50 official competition heroes (Base 24 + v2/Stardust 3 + v3 4 + 10th Anniv 6 + Exp1 5 + Exp2a 6 + Exp2b 2).
# Cardinal/Lawgiver enters pool as Cardinal only; Starfall Witch uses competition variant.
STANDARD_HEROES = (
    # Base (24)
    'windSwordmaster', 'berserker', 'marksman', 'sealer', 'magicalGirl', 'assassin',
    'guardianAngel', 'saint', 'magicSwordsman', 'holyLancer', 'elementalist', 'adventurer',
    'plagueMage', 'adjudicator', 'priest', 'prayer', 'sage', 'talismanMaster',
    'brave', 'swordEmperor', 'fighter', 'soulWarlock', 'bloodWitch', 'butterflyDancer',
    # v2 + Stardust (3)
    'redLotusKnight', 'magicArcher', 'magicLancer',
    # v3 (4)
    'valkyrie', 'heroicPuppet', 'azureFlameWitch', 'bard',
    # 10th Anniversary (6)
    'elfArcher', 'yinYangMaster', 'bloodSwordSpirit', 'beastWarrior', 'holyArcher', 'moonGoddess',
    # 10th Exp 1 (5)
    'battleMage', 'witchHunter', 'inquisitor', 'templar', 'starfallWitch',
    # 10th Exp 2a (6)
    'nobleLady', 'defiler', 'mystic', 'godEater', 'barrierMaster', 'headMaid',
    # 10th Exp 2b (2)
    'chronicler', 'cardinal',
)

# 20 original special / promo ("特典" / "其他") starting heroes from the 70-hero v1/v2 training pool.
LEGACY_SPECIAL_HEROES_20 = (
    'mischiefGirl', 'holyAdjudicator', 'orchestraLeader', 'swordChild', 'slothGirl',
    'spiritTide', 'gluttonousGirl', 'trickAdventurer', 'primalArcher', 'trickHolyArcher',
    'enviousGirl', 'ranger', 'apprenticeProducer', 'delinquentGirl', 'curseTalisman',
    'greedyGirl', 'holidayMage', 'missionary', 'heretic', 'swordWitch',
)

# 22 special / promo ("特典" / "其他") starting heroes (append-only: elderPriest, sinBishop).
SPECIAL_HEROES = LEGACY_SPECIAL_HEROES_20 + ('elderPriest', 'sinBishop')

# Canonical append-only hero vocabularies (index 0 is reserved for [EMPTY] mask token).
# Indices 1..70 are permanently frozen to ALL_70_HEROES; new heroes append at 71..72!
ALL_70_HEROES = tuple(sorted(STANDARD_HEROES + LEGACY_SPECIAL_HEROES_20))
ALL_HEROES = ALL_70_HEROES + ('elderPriest', 'sinBishop')
assert len(STANDARD_HEROES) == 50 and len(set(STANDARD_HEROES)) == 50
assert len(SPECIAL_HEROES) == 22 and len(set(SPECIAL_HEROES)) == 22
assert len(ALL_70_HEROES) == 70
assert len(ALL_HEROES) == 72 and len(set(ALL_HEROES)) == 72
assert set(STANDARD_HEROES).isdisjoint(set(SPECIAL_HEROES))

STANDARD_HERO_SET = frozenset(STANDARD_HEROES)
SPECIAL_HERO_SET = frozenset(SPECIAL_HEROES)
EMPTY_HERO_IDX = 0
HERO_TO_IDX = {h: i + 1 for i, h in enumerate(ALL_HEROES)}
IDX_TO_HERO = {i + 1: h for i, h in enumerate(ALL_HEROES)}

# Warm-start / fallback proxy mapping for newly added heroes when queried against a legacy 70-hero checkpoint.
NEW_HERO_PROXIES = {
    'elderPriest': 'heretic',
    'sinBishop': None,  # Neutral/mean proxy (structurally very different from missionary)
}

# Official rulebook Section 3.(1) mutually exclusive hero groups (cannot co-exist in the same draft pool).
MUTUALLY_EXCLUSIVE_GROUPS = (
    frozenset(('redLotusKnight', 'templar')),
    frozenset(('saint', 'nobleLady')),
    frozenset(('windSwordmaster', 'swordChild')),
    frozenset(('adventurer', 'trickAdventurer')),
    frozenset(('holyArcher', 'trickHolyArcher', 'primalArcher')),
    frozenset(('talismanMaster', 'curseTalisman')),
    frozenset(('adjudicator', 'holyAdjudicator')),
    frozenset(('heretic', 'elderPriest')),
    frozenset(('missionary', 'sinBishop')),
)

_CONFLICTS = {}
for _grp in MUTUALLY_EXCLUSIVE_GROUPS:
    for _h in _grp:
        _CONFLICTS.setdefault(_h, set()).update(_grp - {_h})
HERO_CONFLICTS = {h: frozenset(s) for h, s in _CONFLICTS.items()}


def layout_teams(layout_idx):
    return SEAT_LAYOUTS[int(layout_idx)][1]


def layout_team_bits(layout_idx):
    """Return tuple of 6 ints: 0=red, 1=blue."""
    return tuple(0 if t == 'red' else 1 for t in SEAT_LAYOUTS[int(layout_idx)][1])


def layout_local_roles(layout_idx):
    """Classify each seat on the 6-seat circle into its structural role:
    0 = solo (neither neighbor is ally)
    1 = pair_first (next seat is ally; opens a 2-ally consecutive block)
    2 = pair_second (prev seat is ally; closes a 2-ally consecutive block)
    """
    teams = SEAT_LAYOUTS[int(layout_idx)][1]
    roles = []
    for s in range(6):
        prev_same = teams[(s - 1) % 6] == teams[s]
        next_same = teams[(s + 1) % 6] == teams[s]
        if not prev_same and not next_same:
            roles.append(0)
        elif next_same and not prev_same:
            roles.append(1)
        elif prev_same and not next_same:
            roles.append(2)
        else:
            raise ValueError(f'Triple seat found in layout {layout_idx}')
    return tuple(roles)


def layout_next_ally_gap(layout_idx):
    """Steps forward (1..5) until the next allied seat acts."""
    teams = SEAT_LAYOUTS[int(layout_idx)][1]
    gaps = []
    for s in range(6):
        for d in range(1, 6):
            if teams[(s + d) % 6] == teams[s]:
                gaps.append(d)
                break
    return tuple(gaps)


def seat_names_for_teams(teams):
    nums = ('一', '二', '三')
    r = b = 0
    out = []
    for t in teams:
        if t == 'red':
            out.append(f'红{nums[r]}')
            r += 1
        else:
            out.append(f'蓝{nums[b]}')
            b += 1
    return out


def pool_candidates(include_special=False):
    return ALL_HEROES if include_special else STANDARD_HEROES


def draw_legal_pool(size, *, include_special=False, enforce_exclusivity=True, rng=None):
    """Sample `size` unique heroes respecting official mutual-exclusivity replacement rules."""
    r = rng if rng is not None else random.Random()
    base = list(pool_candidates(include_special))
    r.shuffle(base)
    chosen = []
    blocked = set()
    for h in base:
        if enforce_exclusivity and h in blocked:
            continue
        chosen.append(h)
        if enforce_exclusivity and h in HERO_CONFLICTS:
            blocked.update(HERO_CONFLICTS[h])
        if len(chosen) == size:
            break
    if len(chosen) < size:
        raise ValueError(f'Cannot draw {size} legal heroes (include_special={include_special}, got {len(chosen)})')
    return chosen


def draw_cm02_piles(rng=None):
    """Official CM02: draw 27 non-special mutually-compatible heroes and split into three 9-hero piles."""
    pool27 = draw_legal_pool(27, include_special=False, enforce_exclusivity=True, rng=rng)
    return (tuple(pool27[0:9]), tuple(pool27[9:18]), tuple(pool27[18:27]))


def draw_normal_seat_hands(candidates_per_seat=5, *, include_special=True, rng=None):
    """Normal mode: deal `candidates_per_seat` (3..10) distinct heroes to each of the 6 seats."""
    if not 3 <= candidates_per_seat <= 10:
        raise ValueError('candidates_per_seat must be between 3 and 10')
    total = 6 * candidates_per_seat
    pool = list(pool_candidates(include_special))
    if total > len(pool):
        # Fall back to full 72-hero pool if 6 * X > 50 (e.g. X=9 or 10 without special).
        pool = list(ALL_HEROES)
    r = rng if rng is not None else random.Random()
    drawn = r.sample(pool, total)
    return [tuple(drawn[i * candidates_per_seat:(i + 1) * candidates_per_seat]) for i in range(6)]

"""Unit tests for Xingbei Draft/BP suite (hero pools, V_draft, 6x6 Nash seating, CM02 & SimpleBP, MCTS)."""
import random
import sys
from pathlib import Path

import numpy as np
import torch

ENTITY_DIR = Path(__file__).resolve().parent.parent
if str(ENTITY_DIR) not in sys.path:
    sys.path.insert(0, str(ENTITY_DIR))

from draft.bp_env import CM02_PICK_SCHEDULE, PASS_ACTION, new_cm02_bp, new_simple_bp
from draft.bp_policy import BPPolicyValueNet, collate_bp_states, encode_bp_state
from draft.bp_search import BPMCTS, DraftEvaluator, choose_bp_action
from draft.hero_pools import (
    ALL_70_HEROES,
    ALL_HEROES,
    HERO_CONFLICTS,
    SEAT_LAYOUTS,
    SPECIAL_HERO_SET,
    STANDARD_HERO_SET,
    draw_cm02_piles,
    draw_legal_pool,
    draw_normal_seat_hands,
    layout_local_roles,
)
from draft.seating_solver import choose_normal_seat_hero, solve_blind_seating, solve_zero_sum_nash
from draft.vdraft_model import DraftValueNet, encode_rosters, expand_vdraft_checkpoint
from draft.bp_policy import expand_bp_policy_checkpoint


def test_hero_pools_and_layouts():
    assert len(ALL_70_HEROES) == 70
    assert len(ALL_HEROES) == 72
    assert ALL_HEROES[:70] == ALL_70_HEROES
    assert len(STANDARD_HERO_SET) == 50
    assert len(SPECIAL_HERO_SET) == 22
    assert 'elderPriest' in HERO_CONFLICTS['heretic'] and 'sinBishop' in HERO_CONFLICTS['missionary']
    assert len(SEAT_LAYOUTS) == 6
    for idx, (lid, teams) in enumerate(SEAT_LAYOUTS):
        assert teams[0] == 'red' and teams.count('red') == 3 and teams.count('blue') == 3
        roles = layout_local_roles(idx)
        # Each team has exactly 1 solo, 1 pair_first, 1 pair_second!
        red_roles = sorted(roles[s] for s in range(6) if teams[s] == 'red')
        blue_roles = sorted(roles[s] for s in range(6) if teams[s] == 'blue')
        assert red_roles == [0, 1, 2], f'{lid} red roles {red_roles}'
        assert blue_roles == [0, 1, 2], f'{lid} blue roles {blue_roles}'

    rng = random.Random(42)
    for _ in range(50):
        piles = draw_cm02_piles(rng=rng)
        flat = [h for p in piles for h in p]
        assert len(flat) == 27 and len(set(flat)) == 27
        assert all(h in STANDARD_HERO_SET for h in flat)
        for h in flat:
            assert HERO_CONFLICTS.get(h, frozenset()).isdisjoint(flat)

        pool_sp = draw_legal_pool(20, include_special=True, rng=rng)
        assert len(pool_sp) == 20 and len(set(pool_sp)) == 20
        for h in pool_sp:
            assert HERO_CONFLICTS.get(h, frozenset()).isdisjoint(pool_sp)

        hands = draw_normal_seat_hands(5, include_special=True, rng=rng)
        assert len(hands) == 6 and len({h for row in hands for h in row}) == 30
    print('PASS test_hero_pools_and_layouts')


def test_nash_solver():
    # Rock-Paper-Scissors shifted to [0, 1]: exact Nash value = 0.5, uniform (1/3, 1/3, 1/3).
    rps = np.array([[0.5, 0.0, 1.0], [1.0, 0.5, 0.0], [0.0, 1.0, 0.5]])
    v, p, q, exp = solve_zero_sum_nash(rps)
    assert abs(v - 0.5) < 1e-4 and exp < 1e-4
    assert np.allclose(p, [1 / 3, 1 / 3, 1 / 3], atol=1e-3)
    assert np.allclose(q, [1 / 3, 1 / 3, 1 / 3], atol=1e-3)

    # Random 6x6 zero-sum game: exploitability < 1e-4.
    rng = np.random.default_rng(7)
    for _ in range(20):
        M = rng.uniform(0.3, 0.7, size=(6, 6))
        v, p, q, exp = solve_zero_sum_nash(M)
        assert exp < 1e-4 and abs(p.sum() - 1.0) < 1e-6 and abs(q.sum() - 1.0) < 1e-6
    print('PASS test_nash_solver')


def test_vdraft_and_seating():
    model = DraftValueNet(d_model=64, n_heads=4, n_layers=2, ffn_dim=128)
    model.eval()
    h_t, l_t = encode_rosters([
        ['berserker', 'windSwordmaster', 'marksman', 'sealer', 'guardianAngel', 'priest'],
        ['berserker', None, None, None, None, None],
    ], [0, 2])
    probs = model.predict_probs(h_t, l_t)
    assert probs.shape == (2,) and torch.isfinite(probs).all()

    sol = solve_blind_seating(
        model, ['berserker', 'sealer', 'guardianAngel'], ['windSwordmaster', 'marksman', 'priest'], layout_idx=0,
    )
    assert sol['exploitability'] < 1e-4 and 0.0 <= sol['nashValue'] <= 1.0

    pick = choose_normal_seat_hero(
        model, layout_idx=1, seat=3,
        candidates=['berserker', 'sealer', 'priest', 'marksman', 'sage'],
        known_seats={0: 'windSwordmaster'},
        rng=random.Random(1),
    )
    assert pick['chosen'] in ['berserker', 'sealer', 'priest', 'marksman', 'sage']
    # Verify 70 -> 72 zero-regression checkpoint expansion for V_draft and BPPolicyValueNet.
    m70 = DraftValueNet(num_heroes=70, d_model=64, n_heads=4, n_layers=2, ffn_dim=128)
    m70.eval()
    ckpt72 = expand_vdraft_checkpoint(m70.export_checkpoint(), target_num_heroes=72)
    m72 = DraftValueNet.from_checkpoint(ckpt72)
    p70 = m70.predict_probs(h_t, l_t)
    p72 = m72.predict_probs(h_t, l_t)
    assert torch.allclose(p70, p72, atol=1e-6), f'V_draft expansion drift: {(p70 - p72).abs().max()}'
    h_new, l_new = encode_rosters([['elderPriest', 'sinBishop', 'priest', 'sage', 'berserker', 'sealer']], [0])
    assert torch.isfinite(m72.predict_probs(h_new, l_new)).all()

    bp70 = BPPolicyValueNet(num_heroes=70, d_model=64, n_heads=4, n_layers=2, ffn_dim=128)
    bp70.eval()
    bp_ckpt72 = expand_bp_policy_checkpoint(bp70.export_checkpoint(), target_num_heroes=72)
    bp72 = BPPolicyValueNet.from_checkpoint(bp_ckpt72)
    assert bp72.num_heroes == 72
    print('PASS test_vdraft_and_seating')


def test_simple_bp_state():
    st = new_simple_bp(pool_size=18, include_special=True, rng=random.Random(11))
    expected_steps = [
        ('red', 'ban'), ('blue', 'ban'), ('blue', 'ban'),
        ('red', 'pick'), ('blue', 'pick'), ('blue', 'pick'),
        ('red', 'pick'), ('blue', 'ban'), ('red', 'pick'), ('blue', 'pick'),
    ]
    for exp_team, exp_type in expected_steps:
        assert not st.is_terminal
        assert st.current_team == exp_team and st.current_action_type == exp_type
        st = st.step_action(st.legal_actions()[0])
    assert st.is_terminal
    assert len(st.red_bans) == 1 and len(st.blue_bans) == 3
    assert len(st.red_picks) == 3 and len(st.blue_picks) == 3
    print('PASS test_simple_bp_state')


def test_cm02_state_with_piles_and_insert_ban():
    st = new_cm02_bp(rng=random.Random(22))
    assert st.phase == 'pile_select' and st.current_team == 'red' and st.legal_actions() == [0, 1, 2]
    st = st.step_action(1)
    assert st.phase == 'pile_select' and st.current_team == 'blue' and st.legal_actions() == [0, 2]
    st = st.step_action(0)
    assert st.phase == 'bp' and len(st.pool) == 18
    assert all(h in STANDARD_HERO_SET for h in st.pool)

    # 3 initial bans: R, B, B
    assert (st.current_team, st.current_action_type) == ('red', 'ban')
    st = st.step_action(st.legal_actions()[0])
    assert (st.current_team, st.current_action_type) == ('blue', 'ban')
    st = st.step_action(st.legal_actions()[0])
    assert (st.current_team, st.current_action_type) == ('blue', 'ban')
    st = st.step_action(st.legal_actions()[0])

    # Before Red's Pick 0 (seat 0 = 红1): Blue gets insert_ban option!
    assert (st.current_team, st.current_action_type) == ('blue', 'insert_ban')
    assert PASS_ACTION in st.legal_actions()
    # Blue chooses PASS (saves insert ban).
    st = st.step_action(PASS_ACTION)
    assert st.blue_insert_ban_left == 1
    assert (st.current_team, st.current_action_type, st.target_seat) == ('red', 'pick', 0)
    st = st.step_action(st.legal_actions()[0])

    # Before Blue's Pick 1 (seat 1 = 蓝1): Red uses insert ban!
    assert (st.current_team, st.current_action_type) == ('red', 'insert_ban')
    red_ib_hero = [a for a in st.legal_actions() if a != PASS_ACTION][0]
    st = st.step_action(red_ib_hero)
    assert st.red_insert_ban_left == 0 and red_ib_hero in st.red_bans
    assert (st.current_team, st.current_action_type, st.target_seat) == ('blue', 'pick', 1)
    st = st.step_action(st.legal_actions()[0])

    # Before Red's Pick 2 (seat 3 = 红2): Blue uses its insert ban!
    assert (st.current_team, st.current_action_type) == ('blue', 'insert_ban')
    blue_ib_hero = [a for a in st.legal_actions() if a != PASS_ACTION][0]
    st = st.step_action(blue_ib_hero)
    assert st.blue_insert_ban_left == 0 and blue_ib_hero in st.blue_bans
    assert (st.current_team, st.current_action_type, st.target_seat) == ('red', 'pick', 3)
    st = st.step_action(st.legal_actions()[0])

    # Now both insert bans are spent -> remaining picks proceed directly in exact CM02 order: 蓝2(2), 蓝3(5), 红3(4)!
    for team, seat in (('blue', 2), ('blue', 5), ('red', 4)):
        assert (st.current_team, st.current_action_type, st.target_seat) == (team, 'pick', seat)
        st = st.step_action(st.legal_actions()[0])

    assert st.is_terminal and all(h is not None for h in st.seats) and len(set(st.seats)) == 6
    assert len(st.red_bans) == 2 and len(st.blue_bans) == 3  # 1+1 red bans, 2+1 blue bans
    print('PASS test_cm02_state_with_piles_and_insert_ban')


def test_bp_policy_and_mcts():
    vdraft = DraftValueNet(d_model=64, n_heads=4, n_layers=2, ffn_dim=128)
    bp_net = BPPolicyValueNet(d_model=64, n_heads=4, n_layers=2, ffn_dim=128)
    vdraft.eval()
    bp_net.eval()
    ev = DraftEvaluator(vdraft, bp_model=bp_net)

    # Test CM02 end-to-end including pile selection!
    st = new_cm02_bp(rng=random.Random(33))
    while not st.is_terminal:
        res = choose_bp_action(st, ev, simulations=16, temperature=0.0, rng=random.Random(1))
        st = st.step_action(res['action'])
    assert st.is_terminal and all(h is not None for h in st.seats)

    # Test SimpleBP end-to-end!
    st2 = new_simple_bp(pool_size=16, include_special=True, rng=random.Random(44))
    while not st2.is_terminal:
        res = choose_bp_action(st2, ev, simulations=16, temperature=0.0, rng=random.Random(2))
        st2 = st2.step_action(res['action'])
    assert st2.is_terminal and len(st2.red_picks) == 3 and len(st2.blue_picks) == 3
    print('PASS test_bp_policy_and_mcts')


if __name__ == '__main__':
    test_hero_pools_and_layouts()
    test_nash_solver()
    test_vdraft_and_seating()
    test_simple_bp_state()
    test_cm02_state_with_piles_and_insert_ban()
    test_bp_policy_and_mcts()
    print('ALL DRAFT/BP SUITE TESTS PASSED!')

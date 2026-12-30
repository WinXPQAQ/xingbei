"""Fast PUCT-MCTS BP engine, V_draft/V_nash terminal cache, CM02 9+9+9 pile minimax, and greedy/random baselines."""
import math
import random

import numpy as np
import torch

from .bp_env import CM_LAYOUT_IDX, PASS_ACTION
from .bp_policy import collate_bp_states, encode_bp_state
from .seating_solver import place_team_heroes, solve_blind_seating
from .vdraft_model import encode_rosters


class DraftEvaluator:
    """Cached exact evaluator for BP terminal states + fast V_draft heuristic prior/value for cold-start search."""

    def __init__(self, vdraft_model, bp_model=None, *, device='cpu', max_cache=65536):
        self.vdraft = vdraft_model
        self.bp_model = bp_model
        self.device = device
        self.max_cache = max_cache
        self._terminal_cache = {}
        self._marginal_cache = {}
        self._precompute_cm_marginals()

    def _precompute_cm_marginals(self):
        """Precompute single-hero marginal winrates on Standard CM for ultra-fast cold-start priors & greedy baseline."""
        from .hero_pools import ALL_HEROES
        rosters = []
        keys = []
        for h in ALL_HEROES:
            for s in range(6):
                row = [None] * 6
                row[s] = h
                rosters.append(row)
                keys.append((h, s))
        h_t, l_t = encode_rosters(rosters, [CM_LAYOUT_IDX] * len(rosters), device=self.device, max_hero_idx=self.vdraft.num_heroes)
        probs = self.vdraft.predict_probs(h_t, l_t).detach().cpu().tolist()
        # Store Red win probability when hero h sits at seat s (with others EMPTY).
        for (h, s), p in zip(keys, probs):
            self._marginal_cache[(h, s)] = float(p)
        # Also per-hero mean own winrate across Red seats [0,3,4] and Blue seats [1,2,5].
        self.hero_red_strength = {}
        self.hero_blue_strength = {}
        for h in ALL_HEROES:
            self.hero_red_strength[h] = sum(self._marginal_cache[(h, s)] for s in (0, 3, 4)) / 3.0
            self.hero_blue_strength[h] = sum(1.0 - self._marginal_cache[(h, s)] for s in (1, 2, 5)) / 3.0

    def hero_seat_value_for_team(self, hero, seat, team):
        p_red = self._marginal_cache[(hero, seat)]
        return p_red if team == 'red' else (1.0 - p_red)

    def evaluate_terminal(self, state):
        """Return exact Red win probability P(Red wins) in [0, 1] at a terminal BP state."""
        assert state.is_terminal
        if state.mode == 'cm02':
            key = ('cm02', state.seats)
            cached = self._terminal_cache.get(key)
            if cached is not None:
                return cached
            h_t, l_t = encode_rosters([list(state.seats)], [CM_LAYOUT_IDX], device=self.device, max_hero_idx=self.vdraft.num_heroes)
            val = float(self.vdraft.predict_probs(h_t, l_t)[0].item())
        else:
            key = ('simple_bp', tuple(sorted(state.red_picks)), tuple(sorted(state.blue_picks)))
            cached = self._terminal_cache.get(key)
            if cached is not None:
                return cached
            sol = solve_blind_seating(
                self.vdraft, list(state.red_picks), list(state.blue_picks),
                layout_idx=CM_LAYOUT_IDX, device=self.device,
            )
            val = float(sol['nashValue'])
        if len(self._terminal_cache) >= self.max_cache:
            self._terminal_cache.clear()
        self._terminal_cache[key] = val
        return val

    def evaluate_partial_heuristic(self, state):
        """Fast V_draft partial-roster value & heuristic action priors (used when bp_model is None)."""
        legal = state.legal_actions()
        team = state.current_team
        atype = state.current_action_type

        # Build partial roster estimate using V_draft's [EMPTY] capability.
        if state.mode == 'cm02':
            base = list(state.seats)
        else:
            # Place unseated picks in arbitrary team slots for fast mid-draft value estimate.
            base = [None] * 6
            for s, h in zip((0, 3, 4), state.red_picks):
                base[s] = h
            for s, h in zip((1, 2, 5), state.blue_picks):
                base[s] = h

        h_t, l_t = encode_rosters([base], [CM_LAYOUT_IDX], device=self.device)
        val_red = float(self.vdraft.predict_probs(h_t, l_t)[0].item())

        # Compute smart action scores in one batch where helpful!
        if atype == 'pick':
            slot = state.target_seat if state.mode == 'cm02' else next(
                s for s in ((0, 3, 4) if team == 'red' else (1, 2, 5)) if base[s] is None
            )
            rosters = []
            for h in legal:
                row = list(base)
                row[slot] = h
                rosters.append(row)
            ht, lt = encode_rosters(rosters, [CM_LAYOUT_IDX] * len(rosters), device=self.device)
            p_red = self.vdraft.predict_probs(ht, lt).detach().cpu().tolist()
            scores = [p if team == 'red' else (1.0 - p) for p in p_red]
            priors = _softmax(scores, temp=0.04)
            return dict(zip(legal, priors)), val_red

        # Ban / Insert-Ban heuristic: prioritize banning heroes that give the OPPONENT the biggest boost!
        opp = 'blue' if team == 'red' else 'red'
        opp_slot = next((s for s in ((0, 3, 4) if opp == 'red' else (1, 2, 5)) if base[s] is None), None)
        if state.mode == 'cm02' and atype == 'insert_ban':
            from .bp_env import CM02_PICK_SCHEDULE
            opp_slot = CM02_PICK_SCHEDULE[state.pick_idx][1]
        hero_actions = [a for a in legal if a != PASS_ACTION]
        if opp_slot is not None and hero_actions:
            rosters = []
            for h in hero_actions:
                row = list(base)
                row[opp_slot] = h
                rosters.append(row)
            ht, lt = encode_rosters(rosters, [CM_LAYOUT_IDX] * len(rosters), device=self.device)
            p_red = self.vdraft.predict_probs(ht, lt).detach().cpu().tolist()
            # Threat to us = opponent's win prob if opponent picks h!
            threats = [(p if opp == 'red' else (1.0 - p)) for p in p_red]
            if PASS_ACTION in legal:
                # Give PASS a healthy baseline prior (~35%) so MCTS explores saving Insert Ban!
                hero_priors = _softmax(threats, temp=0.04)
                priors = {PASS_ACTION: 0.35}
                for h, pr in zip(hero_actions, hero_priors):
                    priors[h] = 0.65 * pr
                return priors, val_red
            return dict(zip(hero_actions, _softmax(threats, temp=0.04))), val_red

        u = 1.0 / max(len(legal), 1)
        return {a: u for a in legal}, val_red

    @torch.inference_mode()
    def evaluate_nonterminal(self, state):
        """Return (prior_dict[action -> prob], P(Red wins)) using BPPolicyValueNet if loaded, else V_draft heuristic."""
        if self.bp_model is None:
            return self.evaluate_partial_heuristic(state)
        enc = encode_bp_state(state)
        batch = collate_bp_states([enc], device=self.device)
        logits, val_red, _ = self.bp_model(batch)
        probs = torch.softmax(logits[0], dim=-1).cpu().tolist()
        priors = {}
        n = len(enc['hero_ids'])
        for i, h in enumerate(state.pool):
            if enc['legal_mask'][i]:
                priors[h] = float(probs[i])
        if enc['legal_mask'][n]:
            priors[PASS_ACTION] = float(probs[batch['max_n']])
        total = sum(priors.values())
        if total > 1e-12:
            for k in priors:
                priors[k] /= total
        else:
            legal = state.legal_actions()
            priors = {a: 1.0 / len(legal) for a in legal}
        return priors, float(val_red[0].item())


def _softmax(scores, temp=0.05):
    m = max(scores)
    exps = [math.exp((s - m) / max(temp, 1e-6)) for s in scores]
    z = sum(exps)
    return [e / z for e in exps]


class _MCTSNode:
    __slots__ = ('state', 'priors', 'N', 'W', 'children', 'expanded', 'terminal_val')

    def __init__(self, state):
        self.state = state
        self.priors = None
        self.N = {}         # action -> visit count
        self.W = {}         # action -> total value from state.current_team's perspective in [0, 1]
        self.children = {}  # action -> _MCTSNode
        self.expanded = False
        self.terminal_val = None


class BPMCTS:
    """Zero-sum PUCT-MCTS over CM02BPState or SimpleBPState."""

    def __init__(self, evaluator, *, c_puct=1.35, dirichlet_alpha=0.0, dirichlet_eps=0.0):
        self.eval = evaluator
        self.c_puct = float(c_puct)
        self.dirichlet_alpha = float(dirichlet_alpha)
        self.dirichlet_eps = float(dirichlet_eps)

    def search(self, root_state, *, simulations=160, temperature=0.0, rng=None):
        """Run `simulations` PUCT playouts from `root_state` (must be in BP phase, not pile_select).

        Returns dict:
            action: chosen action
            policy: dict[action -> visit probability]
            rootValueRed: estimated P(Red wins)
            actionValuesRed: dict[action -> Q(Red wins)]
            visits: dict[action -> visit count]
        """
        r = rng if rng is not None else random.Random()
        root = _MCTSNode(root_state)
        self._expand(root)

        # Optional Dirichlet root noise during AlphaZero self-play exploration.
        if self.dirichlet_eps > 0.0 and self.dirichlet_alpha > 0.0 and root.priors:
            acts = list(root.priors.keys())
            noise = np.random.dirichlet([self.dirichlet_alpha] * len(acts))
            for a, n_val in zip(acts, noise):
                root.priors[a] = (1.0 - self.dirichlet_eps) * root.priors[a] + self.dirichlet_eps * float(n_val)

        for _ in range(simulations):
            path = []
            node = root
            while node.expanded and not node.state.is_terminal:
                action = self._select_action(node)
                path.append((node, action))
                child = node.children.get(action)
                if child is None:
                    child = _MCTSNode(node.state.step_action(action))
                    node.children[action] = child
                node = child

            if node.state.is_terminal:
                if node.terminal_val is None:
                    node.terminal_val = self.eval.evaluate_terminal(node.state)
                val_red = node.terminal_val
            else:
                val_red = self._expand(node)

            for parent, action in reversed(path):
                v_team = val_red if parent.state.current_team == 'red' else (1.0 - val_red)
                parent.N[action] = parent.N.get(action, 0) + 1
                parent.W[action] = parent.W.get(action, 0.0) + v_team

        legal = root_state.legal_actions()
        visits = {a: root.N.get(a, 0) for a in legal}
        total_v = sum(visits.values())
        if total_v == 0:
            policy = {a: 1.0 / len(legal) for a in legal}
        elif temperature <= 1e-4:
            best_n = max(visits.values())
            best_acts = [a for a in legal if visits[a] == best_n]
            chosen = r.choice(best_acts)
            policy = {a: visits[a] / total_v for a in legal}
            return self._pack_result(root, chosen, policy, visits)
        else:
            inv_t = 1.0 / temperature
            weights = {a: (visits[a] ** inv_t) for a in legal}
            w_sum = sum(weights.values())
            policy = {a: weights[a] / max(w_sum, 1e-12) for a in legal}

        u = r.random()
        acc = 0.0
        chosen = legal[-1]
        for a in legal:
            acc += policy[a]
            if u <= acc:
                chosen = a
                break
        return self._pack_result(root, chosen, policy, visits)

    def _expand(self, node):
        if node.state.is_terminal:
            node.terminal_val = self.eval.evaluate_terminal(node.state)
            node.expanded = True
            return node.terminal_val
        priors, val_red = self.eval.evaluate_nonterminal(node.state)
        node.priors = priors
        node.expanded = True
        return val_red

    def _select_action(self, node):
        total_n = sum(node.N.values())
        sqrt_n = math.sqrt(total_n + 1.0)
        # First-Play Urgency (FPU): use current node's mean value slightly discounted.
        if total_n > 0:
            fpu = (sum(node.W.values()) / total_n) - 0.03
        else:
            fpu = 0.5
        best_a = None
        best_score = -1e18
        for a, p in node.priors.items():
            n_a = node.N.get(a, 0)
            q_a = (node.W[a] / n_a) if n_a > 0 else fpu
            u_a = self.c_puct * p * sqrt_n / (1.0 + n_a)
            sc = q_a + u_a
            if sc > best_score:
                best_score = sc
                best_a = a
        return best_a

    def _pack_result(self, root, chosen, policy, visits):
        is_red = root.state.current_team == 'red'
        action_vals_red = {}
        total_w = 0.0
        total_n = 0
        for a, n in visits.items():
            if n > 0:
                q_team = root.W[a] / n
                action_vals_red[a] = round(q_team if is_red else (1.0 - q_team), 4)
                total_w += root.W[a]
                total_n += n
        root_team_v = (total_w / total_n) if total_n > 0 else 0.5
        root_red_v = root_team_v if is_red else (1.0 - root_team_v)
        return {
            'action': chosen,
            'policy': {a: round(p, 5) for a, p in policy.items()},
            'visits': visits,
            'rootValueRed': round(root_red_v, 4),
            'actionValuesRed': action_vals_red,
        }


def choose_cm02_pile(state, evaluator, *, simulations=40, rng=None, search_depth=4):
    """Exact 3x2 minimax pile selection for CM02 Phase 1 (27 -> 9+9+9 -> 18 pool)."""
    assert state.mode == 'cm02' and state.phase == 'pile_select'
    ab = BeamAlphaBetaBP(evaluator)

    def eval_pool_state(bp_state):
        res = ab.search(bp_state, depth=min(search_depth, 4), root_beam=5, inner_beam=3)
        return float(res['rootValueRed'])

    if len(state.chosen_piles) == 1:
        legal = state.legal_actions()
        scores = {}
        for p_idx in legal:
            nxt = state.step_action(p_idx)
            scores[p_idx] = eval_pool_state(nxt)
        best = min(legal, key=lambda p: scores[p])
        return {
            'action': best,
            'rootValueRed': round(scores[best], 4),
            'pileValuesRed': {str(k): round(v, 4) for k, v in scores.items()},
        }

    legal = state.legal_actions()
    pair_vals = {}
    red_scores = {}
    for rp in legal:
        s1 = state.step_action(rp)
        blue_vals = []
        for bp in s1.legal_actions():
            key = (min(rp, bp), max(rp, bp))
            if key not in pair_vals:
                pair_vals[key] = eval_pool_state(s1.step_action(bp))
            blue_vals.append(pair_vals[key])
        red_scores[rp] = min(blue_vals)
    best = max(legal, key=lambda p: red_scores[p])
    return {
        'action': best,
        'rootValueRed': round(red_scores[best], 4),
        'pileValuesRed': {str(k): round(v, 4) for k, v in red_scores.items()},
    }


class BeamAlphaBetaBP:
    """Zero-sum Beam Alpha-Beta Minimax over CM02 & SimpleBP using batched V_draft ordering and exact V_draft/V_nash leaves.

    Why Beam Alpha-Beta dominates shallow MCTS for 18-hero BP:
      - Zero sampling noise: evaluates top-K synergy/counter branches deterministically.
      - Exact lookahead across Red/Blue bans, double-picks, and CM02 Insert-Ban timing tradeoffs.
      - Solves the last 5-6 BP plies all the way to exact terminal V_draft / V_nash!
    """

    def __init__(self, evaluator):
        self.eval = evaluator
        self._tt = {}
        self.nodes = 0

    def _base_roster(self, state):
        if state.mode == 'cm02':
            return list(state.seats)
        base = [None] * 6
        for s, h in zip((0, 3, 4), state.red_picks):
            base[s] = h
        for s, h in zip((1, 2, 5), state.blue_picks):
            base[s] = h
        return base

    def _heuristic_leaf_red(self, state):
        if state.is_terminal:
            return self.eval.evaluate_terminal(state)
        base = self._base_roster(state)
        # Look one ply ahead on partial picks/bans to avoid horizon bias when Red/Blue have unequal pick counts!
        red_cnt = len(state.red_picks)
        blue_cnt = len(state.blue_picks)
        if red_cnt == blue_cnt:
            ht, lt = encode_rosters([base], [CM_LAYOUT_IDX], device=self.eval.device)
            return float(self.eval.vdraft.predict_probs(ht, lt)[0].item())
        # If one side has fewer picks at the horizon, simulate their immediate best available fill
        # so the leaf value does NOT artificially favor whichever side happened to pick last!
        lag_team = 'red' if red_cnt < blue_cnt else 'blue'
        avail = state.available_heroes()
        if not avail:
            ht, lt = encode_rosters([base], [CM_LAYOUT_IDX], device=self.eval.device)
            return float(self.eval.vdraft.predict_probs(ht, lt)[0].item())
        slots = (0, 3, 4) if lag_team == 'red' else (1, 2, 5)
        slot = next((s for s in slots if base[s] is None), None)
        if slot is None:
            ht, lt = encode_rosters([base], [CM_LAYOUT_IDX], device=self.eval.device)
            return float(self.eval.vdraft.predict_probs(ht, lt)[0].item())
        rosters = []
        for h in avail:
            row = list(base)
            row[slot] = h
            rosters.append(row)
        ht, lt = encode_rosters(rosters, [CM_LAYOUT_IDX] * len(rosters), device=self.eval.device)
        p_red = self.eval.vdraft.predict_probs(ht, lt).detach().cpu().tolist()
        return max(p_red) if lag_team == 'red' else min(p_red)

    def _ordered_candidates(self, state, beam_width):
        legal = state.legal_actions()
        if len(legal) <= 1:
            return legal
        team = state.current_team
        atype = state.current_action_type
        base = self._base_roster(state)

        if atype == 'pick':
            if state.mode == 'cm02':
                slot = state.target_seat
                rosters = []
                for h in legal:
                    row = list(base)
                    row[slot] = h
                    rosters.append(row)
                ht, lt = encode_rosters(rosters, [CM_LAYOUT_IDX] * len(rosters), device=self.eval.device)
                p_red = self.eval.vdraft.predict_probs(ht, lt).detach().cpu().tolist()
                scores = [p if team == 'red' else (1.0 - p) for p in p_red]
            else:
                # SimpleBP: evaluate each candidate across all open seats of `team` and take its best seat score!
                open_slots = [s for s in ((0, 3, 4) if team == 'red' else (1, 2, 5)) if base[s] is None]
                slot = open_slots[0]
                rosters = []
                for h in legal:
                    for s in open_slots:
                        row = list(base)
                        row[s] = h
                        rosters.append(row)
                ht, lt = encode_rosters(rosters, [CM_LAYOUT_IDX] * len(rosters), device=self.eval.device)
                p_red = self.eval.vdraft.predict_probs(ht, lt).detach().cpu().tolist()
                k_slots = len(open_slots)
                scores = []
                for i in range(len(legal)):
                    chunk = p_red[i * k_slots:(i + 1) * k_slots]
                    scores.append(max(chunk) if team == 'red' else max(1.0 - p for p in chunk))
            order = sorted(range(len(legal)), key=lambda i: -scores[i])
            return [legal[i] for i in order[:beam_width]]

        # Ban or Insert-Ban: rank by threat if opponent picks the hero into their next seat!
        opp = 'blue' if team == 'red' else 'red'
        hero_actions = [a for a in legal if a != PASS_ACTION]
        if state.mode == 'cm02' and atype == 'insert_ban':
            from .bp_env import CM02_PICK_SCHEDULE
            opp_slot = CM02_PICK_SCHEDULE[state.pick_idx][1]
        elif state.mode == 'cm02':
            from .bp_env import CM02_PICK_SCHEDULE
            opp_slot = next((s for t, s in CM02_PICK_SCHEDULE[state.pick_idx:] if t == opp), None)
        else:
            opp_slot = next((s for s in ((0, 3, 4) if opp == 'red' else (1, 2, 5)) if base[s] is None), None)

        if opp_slot is not None and hero_actions:
            rosters = []
            for h in hero_actions:
                row = list(base)
                row[opp_slot] = h
                rosters.append(row)
            ht, lt = encode_rosters(rosters, [CM_LAYOUT_IDX] * len(rosters), device=self.eval.device)
            p_red = self.eval.vdraft.predict_probs(ht, lt).detach().cpu().tolist()
            threats = [p if opp == 'red' else (1.0 - p) for p in p_red]
            order = sorted(range(len(hero_actions)), key=lambda i: -threats[i])
            top_bans = [hero_actions[i] for i in order[:max(2, beam_width - (1 if PASS_ACTION in legal else 0))]]
            return ([PASS_ACTION] + top_bans) if PASS_ACTION in legal else top_bans
        return legal[:beam_width]

    def _alphabeta(self, state, depth, alpha, beta, inner_beam):
        self.nodes += 1
        if state.is_terminal:
            return self.eval.evaluate_terminal(state)
        if depth <= 0:
            return self._heuristic_leaf_red(state)

        tt_key = (state.state_key(), depth, inner_beam)
        cached = self._tt.get(tt_key)
        if cached is not None:
            return cached

        maximizing = (state.current_team == 'red')
        # Insert-ban windows don't advance pick_idx, so preserve depth budget on PASS to evaluate true next-pick swing!
        is_ib = (state.current_action_type == 'insert_ban')
        cands = self._ordered_candidates(state, inner_beam)

        if maximizing:
            val = -1.0
            for a in cands:
                next_d = depth if (is_ib and a == PASS_ACTION) else (depth - 1)
                v = self._alphabeta(state.step_action(a), next_d, alpha, beta, inner_beam)
                if v > val:
                    val = v
                if val > alpha:
                    alpha = val
                if beta <= alpha:
                    break
        else:
            val = 2.0
            for a in cands:
                next_d = depth if (is_ib and a == PASS_ACTION) else (depth - 1)
                v = self._alphabeta(state.step_action(a), next_d, alpha, beta, inner_beam)
                if v < val:
                    val = v
                if val < beta:
                    beta = val
                if beta <= alpha:
                    break

        if len(self._tt) < 65536:
            self._tt[tt_key] = val
        return val

    def search(self, root_state, *, depth=4, root_beam=6, inner_beam=3, temperature=0.0, rng=None):
        """Search from `root_state` with Beam Alpha-Beta and return exact candidate Red winrates."""
        self.nodes = 0
        self._tt.clear()
        maximizing = (root_state.current_team == 'red')
        is_ib = (root_state.current_action_type == 'insert_ban')

        # Auto-deepen cleanly in late draft where remaining plies <= 6 to solve to EXACT terminal V_draft/V_nash!
        picks_left = 6 - (len(root_state.red_picks) + len(root_state.blue_picks))
        eff_depth = depth
        eff_inner = inner_beam
        if picks_left <= 2:
            eff_depth = max(depth, 5)
            eff_inner = max(inner_beam, 4)
        elif picks_left <= 3:
            eff_depth = max(depth, 5)

        cands = self._ordered_candidates(root_state, root_beam)
        action_vals = {}
        alpha, beta = -1.0, 2.0
        for a in cands:
            next_d = eff_depth if (is_ib and a == PASS_ACTION) else (eff_depth - 1)
            # Full window at root so every root candidate gets an accurate exact score for UI/logging!
            v = self._alphabeta(root_state.step_action(a), next_d, -1.0, 2.0, eff_inner)
            action_vals[a] = float(v)
            if maximizing:
                alpha = max(alpha, v)
            else:
                beta = min(beta, v)

        if maximizing:
            best_a = max(cands, key=lambda a: action_vals[a])
        else:
            best_a = min(cands, key=lambda a: action_vals[a])

        # Optional smooth sampling among near-tied top moves (for self-play diversity).
        chosen = best_a
        if temperature > 1e-4 and len(cands) > 1:
            r = rng if rng is not None else random.Random()
            own_s = [action_vals[a] if maximizing else (1.0 - action_vals[a]) for a in cands]
            probs = _softmax(own_s, temp=temperature)
            u, acc = r.random(), 0.0
            for a, p in zip(cands, probs):
                acc += p
                if u <= acc:
                    chosen = a
                    break

        best_val = action_vals[best_a]
        # Build synthetic visit counts proportional to rank for uniform API compatibility.
        ranked = sorted(cands, key=lambda a: (-action_vals[a] if maximizing else action_vals[a]))
        visits = {a: max(1, (len(ranked) - i) * 20) for i, a in enumerate(ranked)}
        total_v = sum(visits.values())
        return {
            'action': chosen,
            'policy': {a: round(visits[a] / total_v, 5) for a in ranked},
            'visits': visits,
            'rootValueRed': round(best_val, 4),
            'actionValuesRed': {a: round(v, 4) for a, v in action_vals.items()},
            'nodes': self.nodes,
        }


def choose_bp_action(state, evaluator, *, simulations=120, temperature=0.0, rng=None, engine='alphabeta'):
    """Unified entry point for AI captain action across BOTH SimpleBP and CM02 (including pile_select)."""
    if state.mode == 'cm02' and state.phase == 'pile_select':
        return choose_cm02_pile(state, evaluator, simulations=min(48, max(24, simulations // 4)), rng=rng)
    if engine == 'alphabeta':
        depth = 4 if simulations >= 80 else 3
        root_beam = 6 if simulations >= 100 else 5
        inner_beam = 3 if simulations >= 80 else 2
        return BeamAlphaBetaBP(evaluator).search(
            state, depth=depth, root_beam=root_beam, inner_beam=inner_beam, temperature=temperature, rng=rng,
        )
    mcts = BPMCTS(evaluator)
    return mcts.search(state, simulations=simulations, temperature=temperature, rng=rng)


def choose_greedy_baseline(state, evaluator):
    """Strong single-step heuristic baseline (picks/bans highest V_draft immediate impact; never looks ahead)."""
    if state.mode == 'cm02' and state.phase == 'pile_select':
        return state.legal_actions()[0]
    priors, _ = evaluator.evaluate_partial_heuristic(state)
    # For insert_ban, trigger only if top threat exceeds heuristic threshold.
    if PASS_ACTION in priors:
        best_hero = max((a for a in priors if a != PASS_ACTION), key=lambda a: priors[a])
        return best_hero if priors[best_hero] > 0.14 else PASS_ACTION
    return max(priors.keys(), key=lambda a: priors[a])


def choose_random_baseline(state, rng):
    legal = state.legal_actions()
    return rng.choice(legal)

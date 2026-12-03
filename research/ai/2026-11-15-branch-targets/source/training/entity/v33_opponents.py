"""Reusable V3.3 team routing helpers for mixed evaluations and multi-style League."""
import json
from pathlib import Path
import torch

from champions import ChampionPool, MENU_VERSION, SEAT_FORMS
from model import EntityPolicy

TEAMS = ('red', 'blue', 'blue', 'red', 'red', 'blue')


class ChampionTeamRouter:
    """Assigns a ChampionPool's per-hero models to selected seats without colliding with learner keys."""

    def __init__(self, pool_directory, *, prefix='champ'):
        self.pool = ChampionPool(pool_directory)
        self.prefix = prefix
        self._snapshot = None

    def reload(self):
        self._snapshot = json.loads(self.pool.index.read_text())
        live = {r['sha256'] for r in [self._snapshot['shared'], *self._snapshot['heroes'].values()]}
        self.pool.cache = {k: v for k, v in self.pool.cache.items() if k in live}
        return self._snapshot

    @property
    def snapshot(self):
        return self._snapshot if self._snapshot is not None else self.reload()

    def model_key_for_hero(self, hero, models_out):
        snap = self.snapshot
        has_hero = hero in snap['heroes']
        name = f'{self.prefix}:{hero}' if has_hero else f'{self.prefix}:shared'
        if name not in models_out:
            models_out[name] = (
                self.pool.weights(snap['heroes'][hero], hero)
                if has_hero
                else self.pool.weights(snap['shared'])
            )
        return 'model:' + name

    def assign_seats(self, hero_ids, seats, seat_policies, seat_transforms, models_out):
        for seat in seats:
            hero = hero_ids[seat]
            seat_policies[seat] = self.model_key_for_hero(hero, models_out)
            forms = SEAT_FORMS.get(hero, ())
            if forms:
                seat_transforms[str(seat)] = {
                    form: self.model_key_for_hero(form, models_out) for form in forms
                }


def load_unified_checkpoint(path):
    cp = torch.load(path, map_location='cpu', weights_only=False)
    model, vocab = EntityPolicy.restore(cp)
    return model, vocab, cp


def build_mirrored_team_configs(
    *,
    pairs,
    seed_base,
    revision,
    roster_fn,
    candidate_side_fn,
    opponent_side_fn,
    opponent_label,
    menu_version=MENU_VERSION,
):
    """Build 2*pairs mirrored red/blue configs under hierarchical-v3 mixedSeatsV3."""
    configs = []
    models = {}
    for pair_idx in range(pairs):
        heroes = list(roster_fn(pair_idx))
        seed = seed_base + pair_idx
        start = pair_idx % 6
        for mirror in (0, 1):
            candidate_team = 'red' if mirror == 0 else 'blue'
            cand_seats = [s for s in range(6) if TEAMS[s] == candidate_team]
            opp_seats = [s for s in range(6) if TEAMS[s] != candidate_team]
            seat_policies = [None] * 6
            seat_transforms = {}
            candidate_side_fn(heroes, cand_seats, seat_policies, seat_transforms, models)
            opponent_side_fn(heroes, opp_seats, seat_policies, seat_transforms, models)
            cfg = dict(
                seed=seed,
                heroIds=heroes,
                start=start,
                revision=revision,
                ruleVariant='standard',
                decisionMode='hierarchical-v3',
                mixedSeatsV3=True,
                menuVersion=menu_version,
                profile=True,
                capture=False,
                seatPolicies=seat_policies,
                opponent=opponent_label,
                candidateTeam=candidate_team,
                candidateSeats=cand_seats,
            )
            if seat_transforms:
                cfg['seatTransformPolicies'] = seat_transforms
            configs.append(cfg)
    return configs, models

"""Frozen V3.9, paired R0 telemetry. Run with checkpoint and output directory."""
import argparse
import json
import random
import time
from pathlib import Path
import torch
from model import collate, collate_privileged
from eval_health import file_sha256, summarize_match
from league import catalog
from pool import GameRuntime
from v33_opponents import build_mirrored_team_configs, load_unified_checkpoint

BASE = 1958000000
HEROES = sorted(set(catalog()['registeredHeroes']) - {'slothGirl','lawgiver'})


def panel(pairs, opponent, seed_base=BASE):
    rng = random.Random(seed_base)
    rosters = []
    while len(rosters) < pairs:
        row = rng.sample(HEROES, len(HEROES))
        rosters.extend(row[i:i+6] for i in range(0,len(row),6))
    def side(policy):
        def assign(heroes, seats, policies, transforms, models):
            for i in seats:
                policies[i] = policy
        return assign
    jobs, _ = build_mirrored_team_configs(pairs=pairs, seed_base=seed_base, revision='s5-r0',
        roster_fn=rosters.__getitem__, candidate_side_fn=side('model'),
        opponent_side_fn=side(opponent), opponent_label=opponent)
    for job in jobs:
        job.update(measureUltimates=True, profile=False)
    return jobs



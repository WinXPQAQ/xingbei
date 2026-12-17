"""Combine two disjoint B20 vs V3.9 panels, resampling whole mirrored pairs."""
import json
import random
import sys
from pathlib import Path


def combine(reports):
    wins = {}
    identity = None
    for r in reports:
        panel, = [v for k,v in r['opponents'].items() if 'v9-student-256x4-72h#' in k]
        current = (r['candidate']['sha256'], panel['opponent_identity']['sha256'])
        if identity is not None and current != identity:
            raise ValueError('Checkpoint mismatch')
        identity = current
        if panel['truncated'] or len(panel['pair_outcomes']) != 400:
            raise ValueError('Incomplete panel')
        for seed,w,g in panel['pair_outcomes']:
            if seed in wins or g != 2 or w not in (0,1,2):
                raise ValueError('Duplicate or invalid mirror')
            wins[seed] = w
    rng = random.Random(20261203)
    values = list(wins.values())
    n = len(values)
    boot = sorted(sum(rng.choices(values,k=n))/(2*n) for _ in range(10000))
    return dict(wins=sum(values), games=2*n, rate=sum(values)/(2*n), ci=[boot[249],boot[9749]])


if __name__ == '__main__':
    print(json.dumps(combine([json.loads(Path(p).read_text()) for p in sys.argv[1:]])))

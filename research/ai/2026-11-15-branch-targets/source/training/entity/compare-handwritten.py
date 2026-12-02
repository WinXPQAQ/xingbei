"""Evaluate a handwritten hero against the incumbent in a pinned V3 champion pool."""
import argparse
import asyncio
import json
from pathlib import Path
import torch
from champions import ChampionPool
from pool import run_games
from specialists import configurations

async def compare(args):
    configs = configurations(args.hero, args.games, 0, 'handwritten-comparison', evaluation=True,
                             eval_seed=args.seed, decision_mode='hierarchical-v3')
    snapshot, incumbent, models = ChampionPool(args.champions).pin(configs, args.hero)
    arms = []
    for handwritten in (False, True):
        rollout = await run_games(*incumbent, [dict(c, handwrittenComparison=handwritten) for c in configs],
                                  workers=args.workers, device=args.device, models=models, binary=True)
        rows = []
        for c, result in zip(configs, rollout['results']):
            focal = c['focusSeat']
            route = f"{focal}/{args.hero}/handwritten-v3"
            if not result['terminated'] or result['truncated']:
                raise ValueError(f"Truncated at {c['seed']}")
            rows.append(dict(seed=c['seed'], seat=focal, heroes=c['heroIds'], won=result['rewards'][str(focal)]==1,
                             routes=result['heroRoutes'], teacherDecisions=result['heroRoutes'].get(route,0),
                             forfeits=len(result['inabilityForfeits'])))
        if handwritten and not any(r['teacherDecisions'] for r in rows):
            raise ValueError('No decisions by the focal handwritten hero')
        arms.append(rows)
    return dict(hero=args.hero, pool=snapshot['id'], incumbent=snapshot['heroes'].get(args.hero,snapshot['shared']),
                network=arms[0], handwritten=arms[1])

if __name__ == '__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('champions',type=Path); p.add_argument('hero'); p.add_argument('output',type=Path)
    p.add_argument('--games',type=int,default=36); p.add_argument('--workers',type=int,default=2)
    p.add_argument('--device',default='cpu'); p.add_argument('--seed',type=int,default=794100000)
    args=p.parse_args()
    if args.games<=0 or args.games%6 or args.workers<=0: p.error('Use positive workers and complete six-seat rotations')
    if not (args.champions/'current.json').is_file(): p.error('Missing champion pool')
    torch.set_num_threads(2)
    report=asyncio.run(compare(args))
    with args.output.open('x') as out: json.dump(report,out)
    print({k:sum(r['won'] for r in report[k]) for k in ('network','handwritten')})

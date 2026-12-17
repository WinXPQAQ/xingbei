"""Aggregate identical mirror clusters, including paired differences between search paths."""
from collections import Counter
from pathlib import Path
import json,sys
import numpy as np


def estimate(scores):
    rng=np.random.default_rng(1957000000)
    draws=rng.choice(scores,(10000,len(scores))).mean(1)
    return dict(mean=float(np.mean(scores)),ci=np.quantile(draws,[.025,.975]).tolist())


def report(root):
    stats=Counter()
    heroes=set()
    adaptive={}
    for i in range(5):
        part=json.loads((root/f'adaptive-{i}.json').read_text())
        match=part['matches']['harvest_self']
        s=match['search_stats']
        stats.update({k:v for k,v in s.items() if isinstance(v,int)})
        r=match['search']
        assert r['completed']==60 and not r['truncated']
        stats.update(turns=r['refine']['total_turns'],stones=r['refine']['total_refine'],
                     forfeits=r['inability_forfeits'])
        heroes.update(h for h,v in r['by_hero'].items() if v['refine'] or v['refine_actions'])
        for seed,w,n in r['pair_outcomes']:
            assert seed not in adaptive and n==2
            adaptive[seed]=w/2
    assert len(adaptive)==150
    live=json.loads((root/'B.json').read_text())
    games=live['games']
    assert len(games)==300
    obs={}
    for x,y in zip(games[::2],games[1::2]):
        assert x['seed']==y['seed'] and x['side']!=y['side'] and x['roster']==y['roster']
        assert x['start']==y['start'] and max(x['nodes'],y['nodes'])<=30
        obs[x['seed']]=(x['win']+y['win'])/2
    assert obs.keys()==adaptive.keys()
    v=live['candidate']
    assert live['opponent']['nodes']==0
    return dict(adaptive=dict(estimate(list(adaptive.values())),wins=int(2*sum(adaptive.values())),
        stats=stats,active=len(heroes),refine_rate=stats['stones']/stats['turns'],
        invalid_rollout_rate=stats['invalid_rollouts']/stats['rollouts'],
        override_rate=stats['overrides']/stats['nodes_searched']),
        live=dict(estimate(list(obs.values())),wins=live['wins'],stats=v,forfeits=live['forfeits'],
        changed_games=sum(bool(g['changed']) for g in games),override_rate=v['overrides']/v['nodes']),
        adaptive_minus_live=estimate([adaptive[k]-obs[k] for k in sorted(obs)]))


if __name__=='__main__':
    print(json.dumps(report(Path(sys.argv[1])),indent=2))

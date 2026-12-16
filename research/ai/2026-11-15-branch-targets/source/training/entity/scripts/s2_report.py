"""Verify aggregate outcomes and compare identical non-blind seed panels."""
import csv,json,sys
from pathlib import Path
from collections import Counter
from hashlib import sha256
p=Path(sys.argv[1])
def get(n):
    d=json.loads((p/(n+'.json')).read_text())
    assert d['pairs']==400 and d['seed_base']==1952000000
    ck=p/(n+'.pt')
    if ck.exists():
        assert sha256(ck.read_bytes()).hexdigest()==d['candidate']['sha256']
    for o in d['opponents'].values():
        assert o['completed']==800 and not o['truncated']
        assert {x[0] for x in o['pair_outcomes']}==set(range(1952000000,1952000400))
        assert len(o['pair_outcomes'])==400 and sum(x[1] for x in o['pair_outcomes'])==o['wins']
        assert len(o['by_hero'])==72
    return d['opponents']
data={k:get(k) for k in ('r10','r20','baseline52')}
with (p/'heroes.csv').open('w') as f:
    w=csv.writer(f)
    w.writerow(['opponent','hero','games','wins_r10','wins_r20','delta_pp_r20_r10','wins_v39','delta_pp_r20_v39'])
    for k,o in data['r10'].items():
        for h,a in o['by_hero'].items():
            b=data['r20'][k]['by_hero'][h]
            c=data['baseline52'].get(k,{}).get('by_hero',{}).get(h)
            n=a['games']
            assert n==b['games'] and (not c or n==c['games'])
            w.writerow([k,h,n,a['wins'],b['wins'],100*(b['wins']-a['wins'])/n,
                        c['wins'] if c else '',100*(b['wins']-c['wins'])/n if c else ''])
for n,opps in data.items():
    totals=Counter()
    for k,o in opps.items():
        r=o['refine']
        routes={a:b['count'] for a,b in o['victory_routes']['candidate_wins'].items()}
        totals.update(routes)
        totals.update(wins=o['wins'],stones=r['total_refine'],turns=r['total_turns'])
        print(n,k,o['wins'],o['wins']/8,o['paired_seed_interval95'],routes,r['refine_per_turn'],r['active_heroes'],o['hero_balance']['min'])
    print(n,totals,totals['stones']/totals['turns'])

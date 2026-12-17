"""Recompute paired harvest statistics and validate tensor/report agreement."""
import json
import sys
from pathlib import Path
from collections import Counter

import numpy as np
import torch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from s3_harvest import gate, SHA, sha256_file


def aggregate(folder):
    total = Counter()
    pairs = {}
    for i, file in enumerate(sorted(folder.glob('s3-g1-shard-*.json'))):
        rep = json.loads(file.read_text())
        pack = file.with_suffix('.pt')
        assert rep['sha256'] == sha256_file(pack)
        data = torch.load(pack, map_location='cpu', weights_only=True)
        assert data['candidate']['sha256'] == SHA
        m = rep['metrics']
        assert m['shard']==i and m['seed']==1520000000+1000*i
        assert gate(m)['clean'] and (i or all(gate(m).values()))
        match = rep['matches']['harvest_self']
        st = match['search_stats']
        rows = data['targets']
        parents = [r for r in rows if 'critical_endgame' in r]
        assert len(parents)==m['nodes'] and len(rows)==m['targets']
        assert sum(r['critical_endgame'] for r in parents)==m['critical']
        seeds = set()
        for seed,w,n in match['search']['pair_outcomes']:
            assert seed not in pairs and n==2
            pairs[seed]=w/2
            seeds.add(seed)
        assert len(seeds)==30 and seeds=={r['game_seed'] for r in rows}
        total.update({k:m[k] for k in ('wins','completed','nodes','children','targets','critical','rollouts',
                       'refine_legal','refine_searched','seconds','errors','truncated')})
        total.update(refined=st['adaptive_refined_nodes'], overrides=st['overrides'],
                     refine_selected=sum(r['choice']==r['refine_index'] for r in parents))
        print(i,m['wins'],m['targets'],round(m['per_min'],2),round(m['refined_rate'],4),round(m['override_rate'],4))
    x = np.array(list(pairs.values()))
    assert x.sum()*2==total['wins']
    ci = np.quantile(np.random.default_rng(1520000000).choice(x,(10000,len(x))).mean(1),[.025,.975])
    total.update(win_rate=x.mean(),se=x.std(ddof=1)/len(x)**.5,per_min=total['targets']*60/total['seconds'],
                 refined_rate=total['refined']/total['nodes'],override_rate=total['overrides']/total['nodes'],
                 per_node=total['rollouts']/total['nodes'])
    print(json.dumps(dict(total,ci=ci.tolist()), indent=2))


if __name__=='__main__':
    aggregate(Path(sys.argv[1]))

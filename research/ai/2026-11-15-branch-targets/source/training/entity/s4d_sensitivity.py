"""Post hoc roster sensitivity; never replace the full panel."""
from pathlib import Path
import json,sys
import numpy as np
from search_v36 import build_harvest_configs


def check(path):
    cfg=build_harvest_configs(150,1956000000,'s4d')
    games=json.loads(Path(path).read_text())['games']
    assert len(games)==len(cfg)
    pairs=[]
    affected=other=excluded=0
    for i in range(0,300,2):
        pair=games[i:i+2]
        skip=bool(set(cfg[i]['heroIds']) & {'cardinal','swordChild'})
        for r,j in zip(pair,cfg[i:i+2]):
            assert (r['seed'],r['side'])==(j['seed'],j['candidateTeam'])
            if sum(c['invalid'] for c in r['stats']):
                affected+=1
                other+=int(not skip)
        if skip:
            excluded+=1
        else:
            pairs.append(sum(r['win'] for r in pair)/2)
    boot=np.random.default_rng(1956000000).choice(pairs,(10000,len(pairs))).mean(1)
    return dict(affected_games=affected,outside=other,excluded_pairs=excluded,wins=int(sum(pairs)*2),
                games=len(pairs)*2,rate=np.mean(pairs),ci=np.quantile(boot,[.025,.975]).tolist())


if __name__=='__main__':
    for name in sys.argv[1:]:
        print(name,check(name))

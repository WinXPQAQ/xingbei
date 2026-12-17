"""Paired cross-panel replication. Keep independent and pooled estimates separate."""
from pathlib import Path
import json,sys
import numpy as np
from s4c_pair import combine
from run_v40_ladder import paired_upper


def merge(reports, key):
    assert len({r['candidate']['sha256'] for r in reports})==1
    selected=[r['opponents'][key] for r in reports]
    assert all(v['completed']==800 and not v['truncated'] for v in selected)
    return {field:sum([v[field] for v in selected],[]) for field in ('pair_outcomes','hero_pairs')}


def delta(a,b):
    def rows(r):
        x={s:w/2 for s,w,g in r['pair_outcomes'] if g==2}
        assert len(x)==len(r['pair_outcomes'])
        return x
    x,y=rows(a),rows(b)
    assert x.keys()==y.keys()
    d=np.array([x[s]-y[s] for s in sorted(x)])
    boot=np.random.default_rng(20261216).choice(d,(10000,len(d))).mean(1)
    return dict(diff=d.mean(),ci=np.quantile(boot,[.025,.975]).tolist(),
                lower95=float(np.quantile(boot,.05)),upper95=paired_upper(a,b,len(d)))


def report(old,new):
    results={}
    for path,seed in [(old,1954000000),(new,1955000000)]:
        r,v=[json.loads((path/(name+'.json')).read_text()) for name in ('r20','v39')]
        assert all(x['seed_base']==seed and x['pairs']==400 for x in (r,v))
        results[seed]=(r,v)
    c,b=map(list,zip(*results.values()))
    out=dict(direct=combine(c))
    for k in c[-1]['opponents']:
        a=merge(c,k)
        w=sum(row[1] for row in a['pair_outcomes'])
        z=dict(wins=w,rate=w/1600)
        if k in b[-1]['opponents']:
            base=merge(b,k)
            z.update(pooled=delta(a,base),independent=delta(c[-1]['opponents'][k],b[-1]['opponents'][k]))
            if k=='handwritten-v3':
                z['p10_upper95']=paired_upper(a,base,800,p10=True)
        out[k]=z
    return out


if __name__=='__main__':
    print(json.dumps(report(*map(Path,sys.argv[1:])),indent=2))

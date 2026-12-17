import json, tarfile, sys
from pathlib import Path
from collections import Counter
import numpy as np
p=Path(sys.argv[1])
with tarfile.open(p/'games.tar.gz') as tf:
    rs=[json.load(tf.extractfile(f)) for f in tf if f.isfile()]
assert len(rs)==300
results={(r['seed'],r['side']):r['win'] for r in rs}
scores=np.array([results[i,'red']+results[i,'blue'] for i in range(1951000000,1951000150)])
print('pair scores',Counter(scores.tolist()))
print('wins',scores.sum(),'interval',np.quantile(np.random.default_rng(1951000000).choice(scores/2,(10000,150)).mean(1),[.025,.975]))
for a in (0,1):
    rows=np.array([v for r in rs for v in r['records'] if v[0]==a])
    print('new' if a else 'old',len(rows),rows[:,2:].sum(0))
    for label,mask in [('all',rows[:,1]>=0),('regular',rows[:,6]==0),('critical',rows[:,6]==1)]:
        print(label,len(rows[mask]),rows[mask,1].mean(),np.quantile(rows[mask,1],.95))

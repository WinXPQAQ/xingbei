"""CPU replay of saved policies. Cluster by mirrored seed, preserve row weighting."""
import sys
from pathlib import Path
import numpy as np
import torch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from s3_exit import partition, load_unified_checkpoint, PreparedObservations

torch.set_num_threads(4)
root = Path.home()/'codex_doc/xingbei-ai'
run = 'daphne-s1.oMUvzWtv'
_,rows = partition([r for f in sorted((root/'daphne-s3'/run/'s3').glob('s3-g1-shard-*.pt'))
                    for r in torch.load(f,weights_only=True,map_location='cpu')['targets']])
_,idx = np.unique([r['game_seed'] for r in rows],return_inverse=True)
assert len(rows)==2807 and idx.max()==44
counts = np.bincount(idx)
draw = np.random.default_rng(1954).multinomial(45,np.ones(45)/45,10000)
gains = {}
for arm in ('C1','C2','C3','C4'):
    model,vocab,_ = load_unified_checkpoint(root/'daphne-s3c'/run/'s3c'/(arm+'.pt'))
    model.eval().requires_grad_(False)
    prep = PreparedObservations([r['observation'] for r in rows],vocab)
    delta = []
    for i in range(0,len(rows),128):
        chunk = rows[i:i+128]
        logits = model.policy_logits(prep.collate([r['observation'] for r in chunk],'cpu'))
        for x,r in zip(logits,chunk):
            q = r['means']
            delta.append(q[max(q,key=lambda a:float(x[a]))]-q[r['greedy']])
    gains[arm] = np.array(delta)
gains['C4-C2'] = gains['C4']-gains['C2']
gains['C1-C4'] = gains['C1']-gains['C4']
for name,d in gains.items():
    bootstrap = (draw@np.bincount(idx,weights=d))/(draw@counts)
    print(name,d.sum(),d.mean(),np.quantile(bootstrap,[.025,.975]),flush=True)

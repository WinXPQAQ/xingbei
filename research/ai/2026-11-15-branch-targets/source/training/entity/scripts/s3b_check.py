import sys
from pathlib import Path
from collections import Counter
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import torch
from s3_exit import load_unified_checkpoint, partition, PreparedObservations, build_mass_preserving_targets

root = Path.home()/'codex_doc/xingbei-ai'
run = 'daphne-s1.oMUvzWtv'
torch.set_num_threads(4)
model,vocab,_ = load_unified_checkpoint(root/'daphne-s1b'/run/'outputs/M1b-kd.pt')
model.eval().requires_grad_(False)
rows = [r for f in sorted((root/'daphne-s3'/run/'s3').glob('s3-g1-shard-*.pt'))
        for r in torch.load(f,weights_only=True,map_location='cpu')['targets']]
_,val = partition(rows)
assert len(val)==2807
prep = PreparedObservations([r['observation'] for r in val],vocab)
for mode in ('legacy','B1','B2','B3'):
    stats = Counter()
    for start in range(0,len(val),128):
        chunk = val[start:start+128]
        b = prep.collate([r['observation'] for r in chunk],'cpu')
        x = model.policy_logits(b)
        valid = ~b['mask'][:,b['entities']:]
        y,_,_,use = build_mass_preserving_targets(x,valid,chunk,shrink_mode='snr' if mode=='legacy' else 'none',
            target_mode='soft_q' if mode=='legacy' else 'mirror_descent',alpha_ov=.35 if mode=='B2' else .25,staged=mode=='B3')
        assert use.all()
        for r,p,q in zip(chunk,x.softmax(-1),y):
            g,c = r['greedy'],r['choice']
            if r['is_override']:
                stats['hit'] += int(q.argmax()==c)
                stats['p'] += float(q[c])/260
            else:
                stats['off'] += int(q.argmax()!=g)
                stats['flip'] += int(q.argmax()!=g and p.argmax()==g)
                stats['drop'] += int(q[g]+1e-6<p[g])
    print(mode,stats,flush=True)
    if mode!='legacy':
        assert stats['flip']==stats['drop']==0

"""Count eligible rows and audit MD-plus on the fixed search split."""
from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from s3_exit import partition, load_unified_checkpoint, PreparedObservations
from distill_search import paired_t, build_mass_preserving_targets
import torch

torch.set_num_threads(4)
root = Path.home()/'codex_doc/xingbei-ai'
run = 'daphne-s1.oMUvzWtv'
train,val = partition([r for f in sorted((root/'daphne-s3'/run/'s3').glob('s3-g1-shard-*.pt'))
                       for r in torch.load(f,weights_only=True,map_location='cpu')['targets']])
for group in (train,val):
    any_count = top_count = 0
    for r in group:
        if r['is_override']:
            continue
        sm,g = r['means'], r['greedy']
        qualified = [a for a in sm if sm[a]-sm[g]>=.08 and paired_t(r,a,g)>=1.5]
        any_count += bool(qualified)
        top_count += max(sm,key=sm.get) in qualified
    print(len(group),any_count,top_count,flush=True)
model,vocab,_ = load_unified_checkpoint(root/'daphne-s1b'/run/'outputs/M1b-kd.pt')
model.eval().requires_grad_(False)
prep = PreparedObservations([r['observation'] for r in val],vocab)
clear = off = drop = flip = unlock = 0
for i in range(0,len(val),128):
    rows = val[i:i+128]
    b = prep.collate([r['observation'] for r in rows],'cpu')
    logits = model.policy_logits(b)
    valid = ~b['mask'][:,b['entities']:]
    old,new = [build_mass_preserving_targets(logits,valid,rows,target_mode='mirror_descent',
               staged=True,md_plus=flag)[0] for flag in (False,True)]
    for r,p,q,base in zip(rows,logits.softmax(-1),new,old):
        if r['is_override']:
            continue
        g = r['greedy']
        unlock += int(q.argmax()!=base.argmax())
        if r['means'][g] >= max(r['means'].values()):
            clear += 1
            off += int(q.argmax()!=g)
            flip += int(q.argmax()!=g and p.argmax()==g)
            drop += int(q[g]+1e-6<p[g])
print(clear,off,flip,drop,unlock)
assert clear==1358 and flip==drop==0

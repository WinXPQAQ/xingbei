"""Guarded S1-A. No teacher targets or actor updates. Run from isolated entity directory."""
from pathlib import Path
import json, random, time
import numpy as np
import torch
from torch.nn.functional import mse_loss
from distill_student import collect_teacher_dataset, load_unified_checkpoint
from model import collate_privileged
from prepared import PreparedObservations
from run_v40_ladder import sha256_file, write_json_atomic

BASE = Path('/tmp/daphne-s0.AkdP6P0Q/outputs/s0-384x6.pt')
MODELS = Path('/tmp/v40-staging/models')
OUT = Path.cwd().parents[2] / 'outputs'
SEED = 1580000000
TRAINABLE = ('critic.', 'v34_critic_cond.', 'value.', 'v36_priv_critic.')


def split(data):
    train, val = [], []
    rng = random.Random(SEED)
    for n in range(8):
        chunk = data[n*400:(n+1)*400]
        assert len(chunk) == 400
        # 200 balanced, 80 synergy, 40 HW, 80 historical. Keep mirrors together.
        for lo, hi, stride in ((0,200,1),(200,280,1),(280,320,2),(320,400,2)):
            units = list(range(lo,hi,stride))
            rng.shuffle(units)
            for i, j in enumerate(units):
                (val if i < len(units)//10 else train).extend(chunk[j:j+stride])
    assert len(val)==320 and len(train)==2880
    assert not {s for s,_ in val}.intersection(s for s,_ in train)
    return train,val


def metrics(y,p):
    p = np.clip(p.astype(float),1e-7,1-1e-7)
    u,inv,c = np.unique(p,return_inverse=True,return_counts=True)
    ranks = (c.cumsum()-(c-1)/2)[inv]
    pos = y == 1
    n = int(pos.sum())
    auc = (ranks[pos].sum()-n*(n+1)/2)/(n*(len(p)-n))
    return dict(brier=float(np.mean((p-y)**2)),nll=float(-np.mean(y*np.log(p)+(1-y)*np.log1p(-p))),auc=float(auc))


def grouped_ci(seeds,y,new,ref):
    ids,ix = np.unique(seeds,return_inverse=True)
    rng = np.random.default_rng(SEED)
    w = rng.multinomial(len(ids), np.full(len(ids),1/len(ids)),size=4000)
    diff = (new-y)**2-(ref-y)**2
    return np.quantile((w@np.bincount(ix,weights=diff))/(w@np.bincount(ix)),[.025,.975]).tolist()


def batches(games,vocab):
    rows = [r for _,g in games for r in g]
    random.Random(SEED).shuffle(rows)
    for i in range(0,len(rows),512):
        part = rows[i:i+512]
        obs = [r['observation'] for r in part]
        b = PreparedObservations(obs,vocab).collate(obs,'cpu')
        priv = collate_privileged(part)
        assert priv is not None and priv['mask'].all()
        assert all(r['terminal'] in (-1,1) for r in part)
        yield b,priv,torch.tensor([(r['terminal']+1)/2 for r in part]),[r['seed'] for r in part]


def step(model,batch,device):
    def move(d):
        return {k:v.to(device) if torch.is_tensor(v) else v for k,v in d.items()}
    b,pr,y,seeds = batch
    b = move(b)
    with torch.autocast('cuda',dtype=torch.bfloat16,enabled=device=='cuda'):
        pub = model.value_logits(b)
        priv = model.value_logits(b,privileged=move(pr))
    return pub.float()*2,priv.float()*2,y.to(device),seeds


@torch.no_grad()
def evaluate(model,valid,device):
    model.eval()
    results = []
    for batch in valid:
        a,b,y,seeds = step(model,batch,device)
        results.append(np.column_stack([seeds,y.cpu().numpy(),a.sigmoid().cpu().numpy(),b.sigmoid().cpu().numpy()]))
    s,y,p,q = np.concatenate(results).T
    # The checkpoint uses a 1.55 value scale. Also report the scaled, clipped values consumed by H12.
    raw_p,raw_q = p,q
    gap = 2*model.value_scale*np.abs(p-q).mean()
    p,q = [np.clip((x-.5)*model.value_scale+.5,0,1) for x in (p,q)]
    stats = dict(n=len(s),pub=metrics(y,p),priv=metrics(y,q),abs_value_gap=float(gap),
                 normalized_pub=metrics(y,raw_p), normalized_priv=metrics(y,raw_q),
                 fuse_rms=model.v36_priv_critic['fuse'][2].weight.square().mean().sqrt().item())
    return stats,(s,y,p,q)


def main():
    OUT.mkdir(exist_ok=True)
    if (OUT/'offline.json').exists():
        return
    torch.manual_seed(SEED)
    torch.set_num_threads(2)
    assert sha256_file(BASE)=='bd0593f5c919f2d9d98e032492af2fdee2a5a524dc081e4d88271b77fd94f1e8'
    model,vocab,ck = load_unified_checkpoint(BASE)
    assert model.value_scale == 1.55
    opponents = ['v9-student-256x4-72h.pt','v8-exit-g09-72h.pt','morale-opponent-72h.pt']
    games = []
    for n in range(8):
        rows = collect_teacher_dataset(model,vocab,games=400,seed_base=SEED+400*n,
            hist_opponents=['unified:'+str(MODELS/opponents[n%3])],workers=96,device='cuda')
        assert len(rows)==400
        games.extend(rows)
        print('collected',len(games),time.time(),flush=True)
    train,val = split(games)
    valid = list(batches(val,vocab))
    training = list(batches(train,vocab))
    print('train/valid rows',sum(len(b[2]) for b in training),sum(len(b[2]) for b in valid),flush=True)
    del train,val,games
    model.cuda()
    main_params,private = [],[]
    for k,v in model.named_parameters():
        v.requires_grad_(k.startswith(TRAINABLE))
        if v.requires_grad:
            (private if k.startswith('v36_priv_critic.') else main_params).append(v)
    opt = torch.optim.AdamW([dict(params=private,lr=3e-4),dict(params=main_params,lr=5e-5)])
    history = []
    best = (float('inf'),float('inf'))
    for epoch in range(5):
        if epoch:
            model.train()
            random.Random(SEED+epoch).shuffle(training)
            # Accumulate to avoid fitting near-duplicate trajectory steps in separate updates.
            for i in range(0,len(training),8):
                group=training[i:i+8]
                count=sum(len(batch[2]) for batch in group)
                opt.zero_grad(set_to_none=True)
                for batch in group:
                    a,b,target,_ = step(model,batch,'cuda')
                    term=target*2-1
                    loss=sum(mse_loss(model.value_scale*torch.tanh(x/2),term,reduction='sum') for x in (a,b))
                    (loss/(2*count)).backward()
                torch.nn.utils.clip_grad_norm_(main_params+private,1.,error_if_nonfinite=True)
                opt.step()
        stats,values = evaluate(model,valid,'cuda')
        print(epoch,json.dumps(stats),flush=True)
        history.append(stats)
        if not epoch:
            before = values[-1]
            continue
        score = stats['priv']['brier'],stats['priv']['nll']
        if score < best:
            best,chosen = score,epoch
            s,labels,p,q = values
            saved = {k:v.cpu().clone() for k,v in model.state_dict().items()}
    drift = [k for k,v in saved.items() if not k.startswith(TRAINABLE) and not torch.equal(v,ck['state'][k])]
    assert not drift
    report = dict(history=history,best_epoch=chosen,changed_frozen=drift,
                  priv_changed=sum(not torch.equal(v,ck['state'][k]) for k,v in saved.items() if k.startswith('v36_priv_critic.')),
                  ci_vs_pub=grouped_ci(s,labels,q,p),ci_vs_before=grouped_ci(s,labels,q,before))
    np.savez_compressed(OUT/'validation.npz',seed=s,y=labels,pub=p,priv=q,before=before)
    path = OUT/'s1-384x6.pt'
    torch.save(dict(ck,state=saved,s1_critic=report),path)
    report['sha256']=sha256_file(path)
    write_json_atomic(OUT/'offline.json',report)


if __name__=='__main__':
    main()

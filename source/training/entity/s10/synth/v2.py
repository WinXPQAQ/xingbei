"""One shuffled pass, sparse outcome labels, validation-only selection and calibration."""
import argparse
import hashlib
import json
import time
from collections import defaultdict
from pathlib import Path

import numpy as np
import torch
import torch.nn.functional as F

from model import EntityPolicy
from s10.synth.data import digest, load_data
from s10.synth.net import LegalNet, load_export
from s10.synth.train import SEED, atomic, calibration, collate, evaluate, prepare, schedule


def sparse(rows):
    groups = defaultdict(list)
    for i,r in enumerate(rows):
        groups[r['seed']].append(i)
    mask = np.zeros(len(rows), dtype=bool)
    for seed, indices in groups.items():
        rng = np.random.default_rng(seed)
        mask[rng.choice(indices, min(12,len(indices)), replace=False)] = True
    return mask


def warm(net, vocab, path):
    base, old = EntityPolicy.restore(torch.load(path, map_location='cpu', weights_only=True))
    assert vocab.symbols[:len(old.symbols)] == old.symbols
    src = base.state_dict()
    state = net.state_dict()
    for k, v in state.items():
        if k.startswith('aux.'):
            continue
        if v.shape == src[k].shape:
            v.copy_(src[k])
        else:
            assert k.endswith(('.features.weight','.roles.weight'))
            v[:len(old.symbols)].copy_(src[k])
    net.load_state_dict(state, strict=True)


def objective(heads, choice, y, aux, keep):
    logits,z,a = heads
    ce = F.cross_entropy(logits,choice)
    denom = keep.sum().clamp_min(1)
    def masked(b):
        return (b * keep).sum() / denom
    win = masked(F.binary_cross_entropy_with_logits(z,y,reduction='none'))
    kind = masked(F.binary_cross_entropy_with_logits(a[:,:2],aux[:,:2],reduction='none').mean(1))
    dynamic = F.mse_loss(a[:,2].sigmoid(),aux[:,2]) + F.mse_loss(a[:,3].tanh(),aux[:,3])
    return ce + win + .25*(kind + dynamic)


@torch.inference_mode()
def predict(net, rows, device):
    net.eval()
    vals = []
    for i in range(0,len(rows),256):
        x,_,y,_ = collate(rows[i:i+256], device)
        vals.append(torch.stack([y,2*net.value_logits(x)],1).cpu())
    y,z = torch.cat(vals).double().numpy().T
    if not np.isfinite(z).all():
        raise ValueError('Nonfinite value')
    return y,z


def stats(y,z,t=1.):
    return calibration(y,np.exp(-np.logaddexp(0.,-z/t)))


def temperature(y,z):
    # Convex NLL in inverse temperature, constrain T to [0.05,100].
    lo,hi = .01,20.
    for _ in range(50):
        b = (lo+hi)/2
        if np.sum(z*(np.exp(-np.logaddexp(0.,-z*b))-y)) > 0:
            hi = b
        else:
            lo = b
    return 2/(lo+hi)


def fit(arm, rows, val, vocab, args, signature, batches, mask):
    start = time.monotonic()
    torch.manual_seed(SEED)
    net = LegalNet(arm,vocab)
    if arm == 'C1':
        warm(net,vocab,args.v)
    net.to(args.device)
    groups = [[],[]]
    for k,p in net.named_parameters():
        groups[int(k.startswith(('critic.','value.','v34_critic_cond.','aux.')))].append(p)
    rates = (5e-5,2e-5) if arm == 'C1' else (2e-4,8e-5)
    opt = torch.optim.AdamW([dict(params=p,lr=lr,weight_decay=wd)
                             for p,lr,wd in zip(groups,rates,(.01,.05))],fused=args.device=='cuda')
    resume = args.work/(arm+'.resume.pt')
    curve, best, previous = [], None, 0.
    cuda = args.device=='cuda'
    if resume.exists():
        state = torch.load(resume,map_location='cpu',weights_only=True)
        assert state['signature']==signature and state['arm']==arm
        net.load_state_dict(state['net'])
        opt.load_state_dict(state['opt'])
        curve,best,previous = state['curve'],state['best'],state['seconds']
        assert state['next']==[b.tolist() for b in batches[curve[-1]['step']:curve[-1]['step']+1]]
        torch.set_rng_state(state['cpu'])
        if cuda:
            torch.cuda.set_rng_state(state['cuda'])
        del state
    first = curve[-1]['step'] if curve else 0
    for step in range(first,len(batches)):
        net.train()
        idx = batches[step]
        x,c,y,a = collate([rows[i] for i in idx],args.device)
        keep = torch.as_tensor(mask[idx],device=args.device)
        opt.zero_grad(set_to_none=True)
        for g,lr in zip(opt.param_groups,rates):
            g['lr'] = schedule(step,len(batches),lr)
        with torch.autocast('cuda',dtype=torch.bfloat16,enabled=cuda):
            loss = objective(net(x,training_heads=True),c,y,a,keep)
        loss.backward()
        torch.nn.utils.clip_grad_norm_(net.parameters(),1.,error_if_nonfinite=True)
        opt.step()
        done = step+1
        if done%256 and done!=len(batches):
            continue
        # Score the actual rounded export, with FP32 accumulation on reload.
        candidate = net.export(vocab)
        scored = LegalNet(arm,vocab)
        scored.load_state_dict(candidate['state'])
        point = dict(step=done,**stats(*predict(scored.to(args.device),val,args.device)))
        del scored
        if not curve or point['brier'] < min(r['brier'] for r in curve):
            best = candidate
        curve.append(point)
        atomic(resume,dict(signature=signature,arm=arm,net=net.state_dict(),opt=opt.state_dict(),
                           curve=curve,best=best,seconds=previous+time.monotonic()-start,
                           cpu=torch.get_rng_state(),cuda=torch.cuda.get_rng_state() if cuda else None,
                           next=[b.tolist() for b in batches[done:done+1]]))
        print(arm,point,flush=True)
    path = args.out/(arm+'.pt')
    atomic(path,best)
    selected,_ = load_export(path,args.device)
    y,z = predict(selected,val,args.device)
    point = min(curve,key=lambda r:r['brier'])
    assert abs(point['brier']-stats(y,z)['brier']) < 1e-7
    t = temperature(y,z)
    return dict(curve=curve,best=point,temperature=t,valScaled=stats(y,z,t),
                val=evaluate(path,val,args),rates=rates,bytes=path.stat().st_size,sha256=digest(path),
                seconds=previous+time.monotonic()-start,resumedAt=first)


def main(args):
    torch.set_num_threads(1)
    torch.use_deterministic_algorithms(True)
    torch.backends.mha.set_fastpath_enabled(False)
    args.work.mkdir(parents=True,exist_ok=True)
    meta = json.loads((args.data/'manifest.json').read_bytes())
    assert meta['smoke']==bool(args.steps)
    assert digest(args.v)==meta['blocks'][0]['config']['weights']['V']
    vocab,tr,va,te = load_data(args.data)
    splits = [prepare(r,vocab)[0] for r in (tr,va,te)]
    assert [len(s) for s in splits]==([1,1,1] if args.steps else [6000,240,240])
    assert len(set.union(*splits))==sum(map(len,splits))
    mask = sparse(tr)
    order = np.random.default_rng(SEED).permutation(len(tr))
    batches = [order[i:i+args.batch_size] for i in range(0,len(tr),args.batch_size)]
    if args.steps:
        # Include an outcome even in a one-step smoke.
        i = np.flatnonzero(mask[order])[0]
        order[0],order[i] = order[i],order[0]
        batches = batches[:args.steps]
    sig = dict(recipe='S10-C-v2',data=meta['digest'],seed=SEED,vocab=vocab.digest,
               rows=list(map(len,(tr,va,te))),steps=len(batches),batch=args.batch_size,
               order=hashlib.sha256(order.tobytes()).hexdigest(),masked=int(mask.sum()),
               used=int(mask[np.concatenate(batches)].sum()),device=args.device,torch=str(torch.__version__))
    results = {arm:fit(arm,tr,va,vocab,args,sig,batches,mask) for arm in ('C1','C2')}
    winner = min(results,key=lambda k:results[k]['best']['brier'])
    atomic(args.work/'locked.json',dict(recipe=sig,winner=winner,models=results))
    for arm,r in results.items():
        path = args.out/(arm+'.pt')
        net,_ = load_export(path,args.device)
        y,z = predict(net,te,args.device)
        r['test'] = evaluate(path,te,args)
        r['testRaw'] = stats(y,z)
        r['testScaled'] = stats(y,z,r['temperature'])
        print(arm,r['testRaw'],r['testScaled'],flush=True)
    atomic(args.out/'metrics.json',dict(recipe=sig,winner=winner,models=results))


if __name__=='__main__':
    p = argparse.ArgumentParser()
    for key in ('v','out','data','work'):
        p.add_argument('--'+key,type=Path,required=True)
    p.add_argument('--slice',choices=['C'],required=True)
    p.add_argument('--device',choices=['cpu','cuda'],required=True)
    p.add_argument('--batch-size',type=int,default=128)
    p.add_argument('--steps',type=int,default=0)
    main(p.parse_args())

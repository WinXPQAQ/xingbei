"""Search-major, half-epoch selection on fixed held-out seed groups."""
import json
import random
import torch
from distill_search import stage_key, build_mass_preserving_targets, pairwise_rank_loss, evaluate_distillation
from learning import parameter_groups
from model import EntityPolicy
from prepared import PreparedObservations
from s3_exit import (BASE, SHA, SEED, anchor_loss, confirm, dataset, load_unified_checkpoint,
                     save, sha256_file, split_anchors, write_json_atomic)
from s3b_anchor import CACHE, DEST


def eligible(m):
    return m['val_anchor_kl'] <= .025 and m['val_belief_mse'] <= .005 and m['val_cf_retention'] >= .94


def passed(m):
    return bool(m) and eligible(m) and m['val_net_q_gain'] >= .002 and m['val_expected_regret'] <= .0556


def weight(r):
    key = stage_key(r)
    if key in ('action/targets','response'):
        return .5
    if r['is_override'] and key in ('action/direction','action/card'):
        return 1.5
    return 1.


def run(name,teacher,ck,prep,train,val,obs,hold,device='cuda'):
    meta = DEST/(name+'.json')
    if meta.exists():
        result = json.loads(meta.read_text())
        if result['best']:
            assert sha256_file(DEST/(name+'.pt')) == result['sha']
        return result
    model, _ = EntityPolicy.restore(ck)
    model.to(device).train()
    groups = parameter_groups(model)
    for p in groups['critic']:
        p.requires_grad_(False)
    model.v36_belief_head.requires_grad_(False)
    new = [p for k,p in model.named_parameters() if k.startswith('v39_cand_')]
    ids = set(map(id,new))
    old = [p for p in groups['actor'] if p.requires_grad and id(p) not in ids]
    assert old and new
    opt = torch.optim.AdamW([dict(params=old, lr=1.5e-5), dict(params=new, lr=8e-5)], weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt,372)
    torch.manual_seed(SEED)
    order, sample = random.Random(SEED), random.Random(SEED+1)
    curve = []
    best = None
    frozen = [k for k,p in model.named_parameters() if not p.requires_grad]
    path = DEST/(name+'.pt')
    for ep in range(6):
        shuffled = list(train)
        order.shuffle(shuffled)
        for i in range(0,len(train),256):
            rows = shuffled[i:i+256]
            a = prep.collate(sample.choices(obs,k=256),device)
            b = prep.collate([r['observation'] for r in rows],device)
            av,bv = [~x['mask'][:,x['entities']:] for x in (a,b)]
            with torch.no_grad():
                t,tb = teacher.policy_and_belief_logits(a)
                soft,_,_,use = build_mass_preserving_targets(teacher.policy_logits(b),bv,rows,
                    target_mode='mirror_descent',alpha_ov=.35 if name=='B2' else .25,staged=name=='B3')
            s,sb = model.policy_and_belief_logits(a)
            kd = anchor_loss(t,s,av,a['v3_action_family']) + .25*torch.nn.functional.mse_loss(sb,tb)
            logits = model.policy_logits(b)
            lp = logits.log_softmax(-1).masked_fill(~bv,0)
            kl = (soft*(soft.clamp_min(1e-9).log()-lp)).sum(-1)
            weights = [weight(r) if name=='B3' else 1. for r in rows]
            search = (kl*use*kl.new_tensor(weights)).sum()/use.sum().clamp_min(1)
            if name!='B2':
                search += .25*pairwise_rank_loss(logits,rows,bv.sum(1).tolist(),verified_only=True,weights=weights)
            loss = .6*kd+.4*search
            opt.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(old+new,1.,error_if_nonfinite=True)
            opt.step()
            sched.step()
            if sched.last_epoch%31:
                continue
            m = evaluate_distillation(model,teacher,prep,val,prep,hold,device=device)
            m.update(step=sched.last_epoch,epoch=sched.last_epoch/62)
            curve.append(m)
            write_json_atomic(DEST/(name+'-curve.json'),curve)
            print(name,m['step'],m['val_net_q_gain'],m['val_cf_retention'],flush=True)
            if eligible(m) and (not best or m['val_net_q_gain'] > best['val_net_q_gain']):
                state = {k:v.cpu() for k,v in model.state_dict().items()}
                assert frozen and all(torch.equal(state[k],ck['state'][k]) for k in frozen)
                save(dict(ck,state=state),path)
                best = m
    assert len(curve)==12
    result = dict(best=best,passed=passed(best),sha=sha256_file(path) if best else None,frozen=len(frozen))
    write_json_atomic(meta,result)
    return result


def offline():
    assert sha256_file(BASE)==SHA
    teacher,vocab,ck = load_unified_checkpoint(BASE)
    train,val,_ = dataset(vocab)
    assert (len(train),len(val),sum(r['is_override'] for r in val))==(15711,2807,260)
    data = torch.load(CACHE,map_location='cpu',weights_only=False)
    assert len(data)==2000 and sum(t=='G07' for _,t,_ in data)==400
    obs,hold = split_anchors(data)
    random.Random(SEED).shuffle(hold)
    teacher.cuda().eval().requires_grad_(False)
    prep = PreparedObservations(obs+hold+[r['observation'] for r in train+val],vocab)
    base = evaluate_distillation(teacher,teacher,prep,val,prep,hold)
    arms = {n:run(n,teacher,ck,prep,train,val,obs,hold) for n in ('B1','B2','B3')}
    selected = sorted([n for n,v in arms.items() if v['passed']],
                      key=lambda n:-arms[n]['best']['val_net_q_gain'])[:2]
    write_json_atomic(DEST/'offline.json',dict(base=base,arms=arms,selected=selected))
    return selected


if __name__=='__main__':
    torch.set_num_threads(2)
    names = offline()
    if names:
        confirm(names,DEST,1954000000)
    else:
        print('STOP offline gate')

"""Three matched policy arms, fixed paired search holdout, final epoch evaluation."""
import json
import random
import time
from pathlib import Path
import torch
from distill_student import collect_teacher_dataset, dual_temp_kl
from distill_search import evaluate_distillation, build_mass_preserving_targets, pairwise_rank_loss
from model import EntityPolicy, upgrade_checkpoint_v39_interactions
from prepared import PreparedObservations
from learning import parameter_groups
from run_v40_ladder import write_json_atomic, sha256_file
from s1_critic import BASE, MODELS, OUT, load_unified_checkpoint
from scripts.s0_run import targets

SEED = 1590000000
ARMS = ('M0','M1a','M1b')


def split(rows):
    seeds = sorted({r['game_seed'] for r in rows})
    random.Random(SEED).shuffle(seeds)
    held = set(seeds[:round(len(seeds)*.15)])
    return [r for r in rows if r['game_seed'] not in held],[r for r in rows if r['game_seed'] in held]


def rms(model):
    return {k:float(v.detach().square().mean().sqrt()) for k,v in model.named_parameters()
            if k.startswith('v39_cand_') and k.endswith('attn.out_proj.weight') and '.attn.' not in k}


def prepare(model,vocab):
    cache = OUT/'anchors.pt'
    if not cache.exists():
        games = collect_teacher_dataset(model,vocab,games=1200,seed_base=SEED,workers=96,
            hist_opponents=['unified:'+str(MODELS/'morale-opponent-72h.pt')])
        assert len(games)==1200
        obs = [r['observation'] for _,rows in games for r in rows]
        tmp = cache.with_suffix('.tmp')
        torch.save(obs,tmp)
        tmp.replace(cache)
    else:
        obs = torch.load(cache,map_location='cpu',weights_only=False)
    return obs


def main():
    OUT.mkdir(exist_ok=True)
    torch.set_num_threads(2)
    assert sha256_file(BASE).startswith('bd0593f5c919')
    teacher,vocab,ck = load_unified_checkpoint(BASE)
    rows=[]
    for f in targets:
        shard=torch.load(f,map_location='cpu',weights_only=True)
        assert shard['symbols']==vocab.symbols
        rows.extend(shard['targets'])
    train,val=split(rows)
    assert len(rows)==10970 and len({r['game_seed'] for r in val})==27
    # Avoid nondeterministic GPU index_add_ atomics for the exact equality test.
    check = PreparedObservations([r['observation'] for r in val],vocab)
    teacher.eval()
    for name in ARMS:
        torch.manual_seed(SEED)
        upgraded=upgrade_checkpoint_v39_interactions(ck,cand_entity_attn=name!='M0',cand_self_attn=name=='M1b')
        student,_=EntityPolicy.restore(upgraded)
        student.eval()
        with torch.no_grad():
            for i in range(0,len(val),128):
                b=check.collate([r['observation'] for r in val[i:i+128]],'cpu')
                x,y=teacher.policy_logits(b),student.policy_logits(b)
                assert torch.equal(x,y), (name,i,(x-y).abs().max())
        print(name,'CPU FP32 step0 max_abs_diff=0.0',flush=True)
    obs=prepare(teacher,vocab)
    teacher,vocab,ck = load_unified_checkpoint(BASE)
    teacher.cuda().eval().requires_grad_(False)
    prep=PreparedObservations(obs+[r['observation'] for r in rows],vocab)
    report=dict(train=len(train),val=len(val),anchors=len(obs),held=sorted({r['game_seed'] for r in val}),arms={})
    print('split',report,flush=True)
    for name in ARMS:
        dest=OUT/(name+'-kd.pt')
        meta=dest.with_suffix('.json')
        if dest.exists() and meta.exists():
            report['arms'][name]=json.loads(meta.read_text())
            continue
        torch.manual_seed(SEED)
        upgraded=upgrade_checkpoint_v39_interactions(ck,cand_entity_attn=name!='M0',cand_self_attn=name=='M1b')
        student,_=EntityPolicy.restore(upgraded)
        student.cuda().eval()
        info=dict(max_abs_diff=0.,check_device="cpu",initial=rms(student))
        print(name,info,flush=True)
        groups=parameter_groups(student)
        for p in groups['critic']:
            p.requires_grad_(False)
        new=[p for k,p in student.named_parameters() if k.startswith('v39_cand_')]
        ids=set(map(id,new))
        old=[p for p in groups['actor'] if id(p) not in ids]
        opt=torch.optim.AdamW([dict(params=old,lr=1.5e-5),dict(params=new,lr=1.5e-4)],weight_decay=1e-4)
        rng=random.Random(SEED)
        student.train()
        torch.manual_seed(SEED)
        for ep in range(2):
            ordered=list(obs)
            rng.shuffle(ordered)
            for i in range(0,len(obs),384):
                chunk=ordered[i:i+384]
                sample=rng.choices(train,k=round(len(chunk)*3/7) or 1)
                a=prep.collate(chunk,'cuda')
                b=prep.collate([r['observation'] for r in sample],'cuda')
                av,bv=[~t['mask'][:,t['entities']:] for t in (a,b)]
                with torch.no_grad():
                    t=teacher.policy_logits(a)
                    soft,_,_,use=build_mass_preserving_targets(teacher.policy_logits(b),bv,sample,tau_q=.10)
                kd=dual_temp_kl(t,student.policy_logits(a),av)[0]
                logits=student.policy_logits(b)
                lp=logits.log_softmax(-1).masked_fill(~bv,0)
                soft=soft.masked_fill(~bv,0)
                kl=(soft*(soft.clamp_min(1e-9).log()-lp)).sum(-1)
                rank=pairwise_rank_loss(logits,sample,bv.sum(1).tolist())
                loss=.7*kd+.3*((kl*use).sum()/use.sum().clamp_min(1)+.25*rank)
                opt.zero_grad(set_to_none=True)
                loss.backward()
                torch.nn.utils.clip_grad_norm_(groups['actor'],1.,error_if_nonfinite=True)
                opt.step()
            print(name,ep+1,time.time(),rms(student),flush=True)
        info.update(rms=rms(student),**evaluate_distillation(student,teacher,prep,val,prep,obs[:1024]))
        upgraded['state']={k:t.cpu() for k,t in student.state_dict().items()}
        torch.save(upgraded,dest)
        info['sha']=sha256_file(dest)
        write_json_atomic(meta,info)
        report['arms'][name]=info
        print(name,json.dumps(info),flush=True)
    write_json_atomic(OUT/'stage1.json',report)


if __name__=='__main__':
    main()

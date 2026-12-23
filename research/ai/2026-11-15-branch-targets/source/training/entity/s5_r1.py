"""Run from entity with expanded init.pt in OUT and original student as BASE."""
import json
import random
import time
import torch
from learning import training_samples, make_optimizers
from model import collate
from pool import GameRuntime
from prepared import PreparedObservations
from reinforce import update
from s5_config import TARGET, GEM, P_WAKE
from collections import Counter
from s5_refine_eval import HEROES
from v33_opponents import load_unified_checkpoint, MENU_VERSION, TEAMS

ENERGY = {h:'gem' if h in GEM | {'prayer','magicArcher','brave'} else 'crystal' for h in TARGET}
OPTIONS = dict(workers=20, device='cuda', binary=True, batch_wait_ms=2)


def schedule(n):
    if not 1 <= n <= 15:
        raise ValueError(n)
    return dict(warm_rate=.30 if n <= 5 else .25 if n <= 10 else 0.,
                epsilon=.15 if n <= 5 else max(0., (11-n)*.03),
                style='refine_ult' if n <= 10 else 'win',
                style_weight=.10 if n <= 5 else .05 if n <= 10 else 0.,
                sil_weight=2. if n <= 10 else 0., sat_weight=.5 if n <= 10 else 0.,
                new_vocab_start=3334, new_vocab_lr_mult=100. if n <= 5 else 1.,
                bad_refine_weight=10., bc_kl_weight=.030, replay_kl_weight=.030,
                skill_kl_mult=2., ordinary_kl_mult=1.)


def configs(arm, n):
    replay = arm == 'bank'
    seed = 1678000000 if replay else 1800000000 + (n-1)*256
    rng = random.Random(seed)
    if arm == 'J':
        phase = schedule(n)
        epsilon = phase['epsilon']
        quota = 256 * phase['warm_rate']
        count = round(quota*n) - round(quota*(n-1))
        # The same seeded permutation spans both halves of a split ten.
        opponents = []
        for block in range(seed//10, (seed+255)//10+1):
            cycle = ['model:v39']*4 + ['self']*5 + ['handwritten-v3']
            random.Random(block).shuffle(cycle)
            opponents.extend(cycle[max(0,seed-block*10):seed+256-block*10])
    else:
        opponents = ['self']*200 if replay else [
            ('model:v39','handwritten-v3','self')[(i+n)%3] for i in range(256)]
        rng.shuffle(opponents)
        epsilon = 0. if replay else min(.15,(20-n)*.01875)
        count = round(76.8*n)-round(76.8*(n-1))
        if n >= 21:
            epsilon = 0.
            count = round(51.2*(n-20))-round(51.2*(n-21)) if n <= 25 else 0
    warm = set(rng.sample(range(256),count))
    jobs = []
    for i, opp in enumerate(opponents):
        heroes = rng.sample(HEROES,6)
        policies = ['model' if opp == 'self' or t == ('blue' if i%2 else 'red') else opp for t in TEAMS]
        if not replay and rng.random() < .6:
            focus = rng.choice(TARGET)
            seat = rng.choice([j for j,p in enumerate(policies) if p == 'model'])
            if focus in heroes:
                heroes[heroes.index(focus)] = heroes[seat]
            heroes[seat] = focus
        jobs.append(dict(seed=seed+i,heroIds=heroes,start=(seed+i)%6,revision='s5-r16',
            decisionMode='hierarchical-v3',mixedSeatsV3=True,menuVersion=MENU_VERSION,
            profile=False,seatPolicies=policies,opponent=opp,privilegedCritic=True,
            s5=dict(warmEnergy=ENERGY,gemOnly=sorted(GEM),warm=not replay and i in warm,epsilon=epsilon)))
    return jobs


@torch.no_grad()
def check(base, init):
    from s4_probes import cases
    def logits(path, expanded):
        model, vocab, _ = load_unified_checkpoint(path)
        if expanded:
            assert len(vocab.symbols) == 3342
        return [model.eval().policy_logits(collate([c['observation']],vocab,'cpu'))
                for c in cases(expanded, expanded)]
    a,b = logits(base,False),logits(init,True)
    assert len(a) == len(b) == 21
    diff = max((x-y).abs().max().item() for x,y in zip(a,b))
    print('max_logit_diff',diff,flush=True)
    assert diff == 0
    return diff


def run(runtime, model, vocab, jobs, opponents):
    results = runtime.run(model,vocab,jobs,models=opponents,trajectory=True,
                          opponent_temperature=1.,**OPTIONS)['results']
    assert len(results)==len(jobs) and all(r['terminated'] and not r['truncated'] and not r.get('failed') for r in results)
    return results


def load_segment(args, init, vocab):
    model,_,cp = load_unified_checkpoint(args.resume or init)
    if args.resume and (cp.get('arm') != args.arm or cp.get('round') != args.start_round-1
                        or list(cp['symbols']) != list(vocab.symbols)):
        raise ValueError('Incompatible resume arm, round or vocabulary')
    return model,cp


@torch.no_grad()
def bad_stats(model,vocab,rows,device):
    # One observation per rollout step after the update, independent of PPO early stop.
    bad = [r for r in rows if r.get('bad_refine_index',-1)>=0]
    if not bad:
        return 0,None
    training = model.training
    model.eval()
    total = 0.
    try:
        for i in range(0,len(bad),128):
            chunk = bad[i:i+128]
            batch = collate([r['observation'] for r in chunk],vocab,device)
            probs = model.policy_logits(batch).float().softmax(-1)
            total += probs[range(len(chunk)),[r['bad_refine_index'] for r in chunk]].sum().item()
    finally:
        model.train(training)
    return len(bad),total/len(bad)


def train(args):
    init = args.out/'init.pt'
    assert torch.cuda.is_available() and torch.cuda.is_bf16_supported()
    anchor,vocab,_ = load_unified_checkpoint(init)
    model,cp = load_segment(args,init,vocab)
    opponents = {'v39':load_unified_checkpoint(args.base)[:2]}
    with GameRuntime() as rt:
        torch.manual_seed(1678000000)
        bank = run(rt,anchor,vocab,configs('bank',1),{})
        replay = [dict(observation=d['observation'],focus_direction=d.get('focus_direction',False),
                       kl_exempt=d.get('kl_exempt',False),
                       bad_refine_index=d.get('bad_refine_index',-1))
                  for r in bank for d in r['trajectory']]
        del bank
        prep = PreparedObservations([d['observation'] for d in replay],vocab)
        print('bank',len(replay),sum(d['focus_direction'] for d in replay),sum(d['bad_refine_index']>=0 for d in replay),flush=True)
        arm = args.arm
        assert arm == 'J' and args.start_round == 1 and args.end_round == 15 and not args.resume
        model.to('cuda')
        opt = make_optimizers(model,actor_lr=2e-5,critic_lr=5e-5)
        history = []
        for n in range(args.start_round,args.end_round+1):
            start = time.monotonic()
            jobs = configs(arm,n)
            seed = jobs[0]['seed']
            torch.manual_seed(seed)
            random.seed(seed)
            results = run(rt,model,vocab,jobs,opponents)
            settings = schedule(n)
            style, style_weight = settings.pop('style'), settings.pop('style_weight')
            settings.pop('warm_rate')
            settings.pop('epsilon')
            rows = training_samples(results,method='gae',style=style,style_weight=style_weight)
            metrics = update(model,vocab,opt,rows,batch_size=256,epochs=2,device='cuda',
                target_kl=.025,normalize_advantage=True,entropy_weight=.004,
                critic_mode='grouped',critic_updates=32,critic_loss='mse',
                bc_anchor=anchor,replay_rows=replay,replay_prepared=prep,
                use_bf16=True,**settings)
            assert metrics['amp_bf16'] and metrics['actor_updates'] > 0
            bank_count,bank_mean = bad_stats(model,vocab,replay,'cuda')
            norms = model.actor.features.weight.detach().norm(dim=1)
            count,p_mean = bad_stats(model,vocab,rows,'cuda')
            torch.cuda.synchronize()
            log = dict(bf16=True,arm=arm,n=n,seed=seed,games=len(results),warm=sum(j['s5']['warm'] for j in jobs),
                epsilon=jobs[0]['s5']['epsilon'],forfeits=sum(bool(r.get('inabilityForfeits')) for r in results),
                focus_direction=sum(bool(d.get('focus_direction')) for d in rows),
                replay_exempt=sum(bool(d['kl_exempt'] and d['bad_refine_index']<0) for d in replay),
                exempt=sum(bool(d.get('kl_exempt') and d.get('bad_refine_index',-1)<0) for d in rows),
                bad_refine_states=count,bad_refine_p_mean=p_mean,**settings,
                replay_bad_states=bank_count,replay_bad_p_mean=bank_mean,
                v41_norm_mean=norms[3334:3342].mean().item(),
                crys_only_norm=norms[vocab.ids['number:candRefineCrystalOnly']].item(),
                bad_refine=sum(bool(d.get('gem_only_bad_refine')) for d in rows),
                style=style,style_weight=style_weight,p_wake=P_WAKE,
                opponents=dict(Counter(j['opponent'] for j in jobs)),
                bad_refine_hinge_active=metrics['bad_refine_hinge_active'],
                sat_skill_active=metrics['sat_skill_active'],sil_active=metrics['sil_active'],
                probes_skipped_awake=sum(bool(d.get('skipped_awake')) for d in rows),
                probes=sum(bool(d.get('probed_refine') and d.get('focus_direction')) for d in rows),
                sil=sum(bool(d.get('sil')) for d in rows),seconds=round(time.monotonic()-start,2),
                **{k:metrics[k] for k in ['samples','actor_updates','stopped_early','stopping_kl','approx_kl','bc_kl','replay_kl']})
            print(json.dumps(log),flush=True)
            history.append(log)
            (args.out/f'{arm}-train.json').write_text(json.dumps(history,indent=2,allow_nan=False))
            torch.save(dict(cp,arm=arm,round=n,state=model.state_dict()),args.out/f'{arm}.pt')
            del results,rows

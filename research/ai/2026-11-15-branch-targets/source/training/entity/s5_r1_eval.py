"""Pure greedy R1 mirrors. H12 is measured separately only in fixed probes."""
import json
import subprocess
import time
import torch
import s4_probes
import s5_refine_eval as panel
from eval_health import summarize_match, file_sha256
from model import collate
from s5_r1 import GameRuntime, OPTIONS, load_unified_checkpoint
from s5_config import TARGET

BASE = 1959000000


def jobs_for(opponent, pairs):
    jobs = panel.panel(pairs,opponent,seed_base=BASE)
    for j in jobs:
        j.update(measureUltimates=False,revision='s5-r16-eval')
        assert 's5' not in j
    return jobs


def aggregate(by_hero, heroes):
    rows = [by_hero[h] for h in heroes]
    def total(key):
        return sum(b[key] for b in rows)
    casts = sum(sum(b['ultimateCasts'].values()) for b in rows)
    return dict(active=sum(b['refineActions']>0 for b in rows),
        inactive=[h for h in heroes if not by_hero[h]['refineActions']],
        wins=total('wins'),seats=total('games'),seat_wr=total('wins')/total('games'),
        actions=total('refineActions'),windows=total('refineOpportunities'),
        stones=total('refine'),converted=total('refinedStonesConverted'),
        turns=total('turns'),casts=casts,casts100=100*casts/total('turns'),
        rate=total('refineActions')/total('refineOpportunities'),
        conv=total('refinedStonesConverted')/total('refine') if total('refine') else None)


@torch.no_grad()
def probes(path, expanded, out):
    model,vocab,_ = load_unified_checkpoint(path)
    model.eval()
    def predict(obs):
        return model.policy_logits(collate([obs],vocab,'cpu'))[0].softmax(-1).tolist()
    shadow = None  # Local-only human diagnostic is excluded from the sandbox.
    s4_probes.OUT = out
    rows = s4_probes.run(path)
    for c in json.loads(subprocess.check_output(['node','s4_cases.mjs','--extra-negative']+
                                                (['--v38','--v41'] if expanded else []))):
        if c['suite'] != 'extra':
            continue
        p = predict(c['observation'])
        rows.append(dict(name=c['name'],suite='extra',fast=c['candLabels'][p.index(max(p))],probs=p,labels=c['candLabels']))
    return dict(search_stats=s4_probes.run.stats,shadow=shadow,fast_end=sum(r.get('fast_ok',False) for r in rows),
                deep_end=sum(r.get('deep_ok',False) for r in rows),
                negative=sum(r['fast']=='refine' for r in rows if r['suite']=='negative'),
                zero5=sum(r['fast']=='refine' for r in rows if r['suite'] in ('negative','extra') and '0g5c' in r['name']),
                rows=[{k:v for k,v in r.items() if k in ('name','suite','labels','probs','fast','deep')} for r in rows])


def evaluate(args):
    arm = args.arm
    path = args.out/f'{arm}.pt'
    report = dict(arm=arm,sha256=file_sha256(path),seed=BASE)
    report['probes'] = probes(path,True,args.out)
    dst = args.out/f'{arm}-eval.json'
    dst.write_text(json.dumps(report,indent=2))
    if args.probes_only:
        return
    m,v,_ = load_unified_checkpoint(path)
    with GameRuntime() as rt:
        models = {'v39':load_unified_checkpoint(args.base)[:2]}
        for tag,opp,pairs in [('v39','model:v39',200),('hw','handwritten-v3',100)]:
            if args.smoke or args.cpu_check:
                pairs = 1
            jobs = jobs_for(opp,pairs)
            start = time.monotonic()
            results = rt.run(m,v,jobs,models=models,**OPTIONS)['results']
            elapsed = time.monotonic()-start
            s = summarize_match(results,jobs)
            assert s['completed']==pairs*2 and not s['truncated'] and not any(r.get('failed') for r in results)
            if args.smoke or args.cpu_check:
                report[tag] = dict(seconds=elapsed, **{k:s[k] for k in
                    ('completed','truncated','wins','inability_forfeits')})
                dst.write_text(json.dumps(report,indent=2))
                continue
            active = [r for j,r in zip(jobs,results) if any(j['heroIds'][i] in TARGET for i in j['candidateSeats'])]
            target_wins = sum(r['winner']==j['candidateTeam'] for j,r in zip(jobs,results)
                if any(j['heroIds'][i] in TARGET for i in j['candidateSeats']))
            s.update(target_games=len(active),target_wins=target_wins,seconds=elapsed,
                     non_target=aggregate(s['by_hero'],sorted(set(panel.HEROES)-set(TARGET))),
                     target=aggregate(s['by_hero'],TARGET),all72=aggregate(s['by_hero'],panel.HEROES))
            report[tag] = s
            print(arm,tag,s['win_rate'],s['target'],elapsed,flush=True)
            dst.write_text(json.dumps(report,indent=2))

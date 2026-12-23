"""K=16 terminal paired ablation at paid directions and binary offers from pure mirrors."""
from collections import Counter
from model import collate
import argparse
import json
import random
import statistics
import time
from pathlib import Path
import torch
from s5_r1_eval import jobs_for, GameRuntime, OPTIONS, TARGET, load_unified_checkpoint

SEED = 1960000000


def branches(index, sample):
    job, point, prefix = sample
    alternative = point.get('alternative', 1-prefix[-1]['index'])
    assert prefix[-1]['type']=='skillChoice' or prefix[-1].get('stage')=='direction'
    decline = prefix[:-1]+[dict(prefix[-1],index=alternative)]
    return [dict(job,forced=path,capturePaidChoices=True,
                 resample=dict(seat=point['seat'],seed=SEED+index*16+k,strictPublic=True))
            for k in range(16) for path in (prefix,decline)]


def payment(point, result):
    return next((p for p in result['paidChoices']
                 if p['seat']==point['seat'] and p['offset']==point['offset']), None)


def score(point, jobs, results):
    assert len(results)==len(jobs)==32
    diffs = []
    for i in range(0,32,2):
        wins = []
        for j,r in zip(jobs[i:i+2],results[i:i+2]):
            if not r.get('terminated') or r.get('truncated') or r.get('failed') or r.get('inabilityForfeits'):
                break
            paid = payment(point,r)
            if r['forcedUsed'] != len(j['forced']) or (paid is not None) != (len(wins)==0):
                break
            if paid and paid['skill'] != point['skill']:
                break
            wins.append(int(r['winner']==j['candidateTeam']))
        if len(wins)==2:
            diffs.append(wins[0]-wins[1])
    return dict(point,seed=jobs[0]['seed'],diffs=diffs,valid=len(diffs),gain=statistics.mean(diffs) if diffs else None)


@torch.inference_mode()
def alternatives(model, vocab, result, point):
    record = next((r for r in result.get('recorded',[]) if r['record']['offset']==point['offset']), None)
    if not record:  # A single legal direction bypasses inference.
        return []
    logits = model.policy_logits(collate([record['observation']],vocab,OPTIONS['device']))[0]
    candidates = record['record']['candidates']
    order = logits[:len(candidates)].argsort(descending=True,stable=True).tolist()
    assert order[0] == record['choice']
    return [(i, candidates[i]) for i in order[1:]]


def select_points(samples, run, limit=30):
    # Check other skill directions by replaying them in the original world.
    # Never inspect the result of the game when ranking alternatives.
    counts = Counter()
    chosen = []
    for job, point, prefix, options in samples:
        if counts[point['hero']] >= 5:
            continue
        if 'direction' in point:
            for i,c in options:
                if c.get('skillId'):
                    forced = prefix[:-1]+[dict(prefix[-1],index=i)]
                    r, = run([dict(job,forced=forced,capturePaidChoices=True)])
                    assert r['forcedUsed']==len(forced) and r['terminated'] and not r['truncated']
                    if payment(point,r):
                        continue
                point = dict(point,alternative=i,alternativeDirection=c['direction'],
                             alternativeSkill=c.get('skillId'))
                break
            else:
                continue
        chosen.append((job,point,prefix))
        counts[point['hero']] += 1
        if len(chosen)==limit:
            break
    return chosen


def summary(rows):
    complete = [r for r in rows if r['valid']==16]
    converted = [r for r in complete if r['converted']>0]
    def avg(group):
        return statistics.mean(r['gain'] for r in group) if group else None
    return dict(points=len(rows), complete=len(complete), gain=avg(complete),
                converted_points=len(converted), converted_gain=avg(converted))


def main(argv=None):
    p = argparse.ArgumentParser()
    p.add_argument('base',type=Path)
    p.add_argument('out',type=Path)
    p.add_argument('arm',choices=list('GH'))
    p.add_argument('--checkpoint',type=Path)
    p.add_argument('--workers',type=int,choices=range(1,21),default=20)
    p.add_argument('--cpu-check',action='store_true')
    args = p.parse_args(argv)
    args.out.mkdir(exist_ok=True)
    OPTIONS.update(workers=args.workers,device='cpu' if args.cpu_check else 'cuda')
    torch.set_num_threads(1)
    model,vocab,_ = load_unified_checkpoint(args.checkpoint or args.out/f'{args.arm}.pt')
    models = {'v39':load_unified_checkpoint(args.base)[:2]}
    start = time.monotonic()
    samples = []
    with GameRuntime() as rt:
        def run(jobs):
            return rt.run(model,vocab,jobs,models=models,**OPTIONS)['results']
        for opponent,pairs in [('model:v39',200),('handwritten-v3',100)]:
            jobs = jobs_for(opponent,pairs)
            if args.cpu_check:
                jobs = jobs[:2]
            for i in range(0,len(jobs),80):
                batch = jobs[i:i+80]
                replay = run([dict(j,returnChoices=True,capturePaidChoices=True) for j in batch])
                for j,r in zip(batch,replay,strict=True):
                    assert r['terminated'] and not r['truncated']
                    for point in r['paidChoices']:
                        if point['seat'] in j['candidateSeats'] and point['hero'] in TARGET:
                            opts = alternatives(model,vocab,r,point) if 'direction' in point else []
                            converted = r['heroBehavior'][str(point['seat'])]['refinedStonesConverted']
                            samples.append((j,dict(point,converted=converted),r['choices'][:point['offset']+1],opts))
        print('eligible',len(samples),flush=True)
        random.Random(SEED).shuffle(samples)
        if args.cpu_check:
            print('cpu: 4 mirrors completed')
            return
        rows = []
        for index,sample in enumerate(select_points(samples,run)):
            jobs = branches(index,sample)
            row = score(sample[1],jobs,run(jobs))
            row['opponent'] = sample[0]['opponent']
            rows.append(row)
            print(index,row['hero'],row['valid'],row['gain'],flush=True)
    gains = [r['gain'] for r in rows if r['valid']==16]
    ci = None
    if gains:
        rng = random.Random(SEED+1000)
        boot = sorted(statistics.mean(rng.choices(gains,k=len(gains))) for _ in range(10000))
        ci = [boot[250],boot[9749]]
    subset = [r['gain'] for r in rows if r['valid']==16 and r['converted']>0]
    report = dict(converted_points=len(subset),converted_gain=statistics.mean(subset) if subset else None,
                  active_points=sum('direction' in r for r in rows),arm=args.arm,eligible=len(samples),seed=SEED,points=rows,complete=len(gains),
                  invalid_pairs=sum(16-r['valid'] for r in rows),seconds=time.monotonic()-start,
                  gain=statistics.mean(gains) if gains else None,point_interval95=ci)
    report.update(workers=args.workers, by_hero={h:summary([r for r in rows if r['hero']==h])
                                                for h in sorted(TARGET)})
    (args.out/'ult-cf.json').write_text(json.dumps(report,indent=2))


if __name__ == '__main__':
    main()

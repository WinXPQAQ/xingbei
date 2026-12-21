"""Frozen V3.9, paired R0 telemetry. Run with checkpoint and output directory."""
import argparse
import json
import random
import time
from pathlib import Path
import torch
from model import collate, collate_privileged
from eval_health import file_sha256, summarize_match
from league import catalog
from pool import GameRuntime
from v33_opponents import build_mirrored_team_configs, load_unified_checkpoint

BASE = 1958000000
HEROES = sorted(set(catalog()['registeredHeroes']) - {'slothGirl','lawgiver'})


def panel(pairs, opponent, seed_base=BASE):
    rng = random.Random(seed_base)
    rosters = []
    while len(rosters) < pairs:
        row = rng.sample(HEROES, len(HEROES))
        rosters.extend(row[i:i+6] for i in range(0,len(row),6))
    def side(policy):
        def assign(heroes, seats, policies, transforms, models):
            for i in seats:
                policies[i] = policy
        return assign
    jobs, _ = build_mirrored_team_configs(pairs=pairs, seed_base=seed_base, revision='s5-r0',
        roster_fn=rosters.__getitem__, candidate_side_fn=side('model'),
        opponent_side_fn=side(opponent), opponent_label=opponent)
    for job in jobs:
        job.update(measureUltimates=True, profile=False)
    return jobs


@torch.inference_mode()
def values(model, vocab, frames):
    output = []
    for start in range(0,len(frames),64):
        chunk = frames[start:start+64]
        active = [f for f in chunk if 'terminal' not in f]
        if active:
            batch = collate([x['observation'] for x in active], vocab, 'cuda')
            priv = collate_privileged([x['privileged'] for x in active], 'cuda')
            pred = iter(((model.predict_values(batch, privileged=priv).clamp(-1,1)+1)/2).tolist())
        output.extend(f['terminal'] if 'terminal' in f else next(pred) for f in chunk)
    return output


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('checkpoint', type=Path)
    parser.add_argument('out', type=Path)
    parser.add_argument('--pairs', type=int, default=200, choices=range(1,201), metavar='1..200')
    parser.add_argument('--workers', type=int, default=24)
    args = parser.parse_args()
    args.out.mkdir(exist_ok=True, parents=True)
    torch.set_num_threads(1)
    model,vocab,_ = load_unified_checkpoint(args.checkpoint)
    assert model.v36_ctde and '4090' in torch.cuda.get_device_name()
    with GameRuntime() as runtime:
        for opponent in ('model','handwritten-v3'):
            jobs = panel(args.pairs, opponent)
            results = []
            start = time.monotonic()
            for i in range(0,len(jobs),80):
                batch = runtime.run(model,vocab,jobs[i:i+80],workers=args.workers,
                                    device='cuda',binary=True,batch_wait_ms=2)['results']
                frames = [dict(f, owner=r['heroBehavior'][str(f['id'])]) for r in batch for f in r.pop('ultimateFrames')]
                vs = iter(values(model,vocab,[f[k] for f in frames for k in ('before','after')]))
                for r in batch:
                    for b in r['heroBehavior'].values():
                        b['deltas'] = []
                # Preserve game boundaries even for terminal casts.
                for f in frames:
                    before,after = next(vs),next(vs)
                    f['owner']['deltas'].append(after-before)
                results.extend(batch)
                print(opponent,len(results),len(frames),round(time.monotonic()-start,2),flush=True)
            summary = summarize_match(results,jobs)
            assert summary['completed'] == len(jobs) and not summary['truncated']
            assert all(not r.get('failed') for r in results)
            for h,b in summary['by_hero'].items():
                ds = [v for j,r in zip(jobs,results) for s in j['candidateSeats']
                      if j['heroIds'][s]==h for v in r['heroBehavior'][str(s)]['deltas']]
                assert len(ds) == sum(b['ultimateCasts'].values()), (h,len(ds),b)
                b.update(scored=len(ds), V_priv_delta_signed=sum(ds)/len(ds) if ds else None,
                         V_priv_delta_pos=sum(max(0,x) for x in ds)/len(ds) if ds else None)
            summary.update(seconds=time.monotonic()-start,seed=BASE,sha256=file_sha256(args.checkpoint))
            (args.out/(opponent+'.json')).write_text(json.dumps(summary,indent=2))
if __name__ == '__main__': main()

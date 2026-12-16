"""Paired H12 duel: identical public actor, route every simulated world by root owner."""
from collections import Counter
import json
import time
import numpy as np
import torch
from pool import GameRuntime
from s1_critic import BASE, OUT, TRAINABLE, load_unified_checkpoint, write_json_atomic, sha256_file
from search_v36 import run_team_search, build_harvest_configs
from v33_opponents import TEAMS

SEED = 1949000000
PARAMS = dict(samples=8, max_top1_prob=.84, min_cand_prob=.05, top_k=3, margin=.075,
              z=1.65, rollout_horizon=12, rollout_value_mode='priv', max_nodes_per_game=30,
              full_chain_search=True, belief_mode='model')


class Duel:
    def __init__(self, runtime, base, warm):
        self.runtime = runtime
        self.models = (base, warm)
        self.counts = Counter()

    def run(self, model, vocab, jobs, **kwargs):
        if 'resample' not in jobs[0]:
            return self.runtime.run(model,vocab,jobs,**kwargs)
        groups = ([],[])
        for i,job in enumerate(jobs):
            owner = TEAMS[job['resample']['seat']] == job['warmTeam']
            groups[int(owner)].append(i)
        results = [None]*len(jobs)
        for name, net, indices in zip(('base','warm'),self.models,groups):
            if not indices:
                continue
            group = [jobs[i] for i in indices]
            out = self.runtime.run(net,vocab,group,**dict(kwargs,workers=min(kwargs['workers'],len(group))))
            self.counts[name+'_worlds'] += len(indices)
            for i,r in zip(indices,out['results']):
                results[i] = r
                self.counts[name+'_leaves'] += int(r.get('rolloutLeafValue') is not None)
        return dict(results=results)


def configs(pairs):
    jobs = build_harvest_configs(pairs,SEED,'s1-h12')
    for job in jobs:
        job['warmTeam'] = job['candidateTeam']
        # run_team_search salts worlds by candidateTeam. Hold that salt fixed across mirrors.
        job['candidateTeam'] = 'red'
        job['candidateSeats'] = list(range(6))
    return jobs


def main():
    torch.set_num_threads(2)
    base,vocab,a = load_unified_checkpoint(BASE)
    path = OUT/'s1-384x6.pt'
    digest = sha256_file(path)
    assert digest == json.loads((OUT/'offline.json').read_text())['sha256']
    warm,v,b = load_unified_checkpoint(path)
    assert v.symbols == vocab.symbols
    assert all(torch.equal(x,b['state'][k]) for k,x in a['state'].items() if not k.startswith(TRAINABLE))
    jobs = configs(150)
    records = []
    totals = Counter()
    with GameRuntime() as rt:
        for start in range(0,len(jobs),30):
            chunk = jobs[start:start+30]
            f = OUT/f'duel-{start//30:02}.json'
            if not f.exists():
                duel = Duel(rt,base,warm)
                results, decisions, stats, _, secs = run_team_search(
                    duel,base,vocab,chunk,models={},workers=128,device='cuda',**PARAMS)
                games = []
                for cfg,r,ds in zip(chunk,results,decisions):
                    if not r.get('terminated') or r.get('truncated') or r.get('winner') not in TEAMS:
                        raise ValueError((cfg,r.get('truncationReason')))
                    games.append(dict(seed=cfg['seed'],warm=cfg['warmTeam'],winner=r['winner'],
                                      heroes=cfg['heroIds'],start=cfg['start'],decisions=ds))
                assert len(games)==30 and duel.counts['base_leaves'] and duel.counts['warm_leaves']
                write_json_atomic(f,dict(games=games,counts=duel.counts,stats=stats,seconds=secs,sha=digest))
            part = json.loads(f.read_text())
            assert part['sha']==digest
            records.extend(part['games'])
            totals.update(part['counts'])
            print('completed',len(records),totals,time.time(),flush=True)
    wins = np.array([g['winner']==g['warm'] for g in records],int).reshape(-1,2).sum(1)
    boot = np.random.default_rng(SEED).choice(wins,(10000,150)).sum(1)/300
    summary = dict(wins=int(wins.sum()),games=len(records),pairs=len(wins),rate=float(wins.mean()/2),
                   pair_counts=np.bincount(wins,minlength=3).tolist(),ci=np.quantile(boot,[.025,.975]).tolist(),
                   counts=totals,params=PARAMS,seed=SEED,sha=digest)
    write_json_atomic(OUT/'duel.json',summary)
    print(summary)


if __name__=='__main__':
    main()

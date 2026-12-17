"""Evaluate the live service decision path, batching only across separate games."""
import collections, queue, threading, time, subprocess, json
from concurrent.futures import Future, ThreadPoolExecutor, as_completed
from types import SimpleNamespace
import torch
import numpy as np
import serve_v36_local as srv
from model import collate
from pool import GameRuntime
from search_v36 import build_harvest_configs, select_search_choice
from s4d import D, B20, p
from v33_opponents import load_unified_checkpoint

SEED = 1956000000
PRESET = dict(srv.SEARCH_PRESETS['deep'], samples=8)
assert PRESET['horizon']==12


class Broker:
    def __init__(self, policy):
        self.policy = policy
        self.q = queue.Queue()
        self.thread = threading.Thread(target=self.loop, daemon=True)
        self.thread.start()

    def run(self, net, vocab, jobs, **kw):
        f = Future()
        key = (net.slot, kw.get('evaluation_temperature',0), not self.policy and 'branch' in jobs[0])
        self.q.put((key,f,jobs))
        return f.result()

    def loop(self):
        with GameRuntime() as rt:
            while True:
                item = self.q.get()
                if item is None:
                    return
                batch = [item]
                time.sleep(.003)
                while not self.q.empty() and len(batch)<48:
                    batch.append(self.q.get())
                for key in sorted({x[0] for x in batch}):
                    group = [(f,j) for k,f,j in batch if k==key]
                    model,vocab = nets[key[0]]
                    jobs = [j for _,js in group for j in js]
                    try:
                        if self.policy:
                            with torch.inference_mode():
                                logits,belief = model.policy_and_belief_logits(collate(jobs,vocab,'cuda'))
                                logits = logits.cpu()
                                if belief is not None:
                                    belief = belief.cpu()
                                for i,(f,js) in enumerate(group):
                                    f.set_result((logits[i:i+1,:len(js[0]['candidates'])],
                                                  None if belief is None else belief[i:i+1]))
                        else:
                            results = rt.run(model,vocab,jobs,workers=min(128,len(jobs)),device='cuda',
                                models={},binary=True,batch_wait_ms=2,evaluation_temperature=key[1])['results']
                            assert len(results)==len(jobs)
                            offset=0
                            for f,js in group:
                                f.set_result(dict(results=results[offset:offset+len(js)]))
                                offset+=len(js)
                    except Exception as e:
                        for f,_ in group:
                            if not f.done():
                                f.set_exception(e)

    def close(self):
        self.q.put(None)
        self.thread.join()


class Proxy:
    def __init__(self, slot):
        self.slot=slot

    def policy_and_belief_logits(self, obs):
        return policy.run(self,None,obs)


def engine(slot):
    return SimpleNamespace(model=Proxy(slot),vocabulary=nets[slot][1],device='cuda',
        collate=lambda obs,*args:obs,workers=128,batch_wait_ms=2,revision='s4d',
        stats=collections.Counter(),select_search_choice=select_search_choice,_runtime=rollout)


def play(cfg):
    side=cfg['candidateTeam']
    label='B' if cfg['teacher'] else 'A'
    path=D/'games'/f"{label}-{cfg['seed']}-{side}.json"
    if path.exists():
        return json.loads(path.read_text())
    engines=[engine(int(cfg['teacher'])),engine(1)]
    plans=[None,None]
    counters=[collections.Counter(),collections.Counter()]
    nodes=0
    changed=set()
    with subprocess.Popen(['node','s4d_live.mjs'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True) as proc:
        try:
            print(json.dumps(cfg),file=proc.stdin,flush=True)
            for line in proc.stdout:
                msg=json.loads(line)
                if 'terminated' in msg:
                    assert msg['terminated'] and msg['winner'] in ('red','blue'), msg
                    for seat,b in msg['behavior'].items():
                        c=counters[int(int(seat) in cfg['candidateSeats'])]
                        stones=b['refineGem']+b['refineCrystal']
                        c.update(turns=b['turns'],stones=stones,actions=b['rootActions'].get('refine',0))
                        if stones:
                            c['hero:'+b['hero']]+=stones
                    out=dict(seed=cfg['seed'],side=side,win=int(msg['winner']==side),stats=counters,
                             forfeits=bool(msg['forfeits']),nodes=nodes,changed=sorted(changed),
                             roster=cfg['heroIds'],start=cfg['start'])
                    p.write_json_atomic(path,out)
                    return out
                a=int(msg['candidate'])
                ctx=msg['ctx']
                seat=ctx['seat']
                assert (ctx['snapshot']['players'][seat]['team']==side)==bool(a)
                if ctx['snapshot']['players'][seat]['hero']['id'] != cfg['heroIds'][seat]:
                    changed.add(seat)
                c=counters[a]
                d=srv.follow_commitment(plans[a],ctx,seat,len(msg['labels']),'deep')
                if d is None:
                    deep=nodes<30 and (a or not cfg['teacher'])
                    mode='deep' if deep else 'fast'
                    d=srv.V36SearchEngine._choose_on_worker(engines[a],seat,msg['observation'],ctx,
                            mode,PRESET if deep else srv.SEARCH_PRESETS['fast'])
                plans[a]=d.pop('_plan',None)
                nodes+=int(d['searched'])
                c.update(decisions=1,nodes=int(d['searched']),fallback=int('searchFallback' in d),
                         invalid=d.get('totalRollouts',0)-d.get('validRollouts',0),
                         attempted_rollouts=d.get('attempted_rollouts',0),
                         invalid_rollouts=d.get('invalid_rollouts',0),
                         effective_search_nodes=d.get('effective_search_nodes',0),
                         commits=int(d.get('committed',False)),overrides=int(d['overridden']))
                print(d['choice'],file=proc.stdin,flush=True)
        finally:
            proc.stdin.close()
    raise RuntimeError('missing terminal result')


def summarize(rows):
    assert len(rows)==300 and all(r['nodes']<=30 for r in rows)
    for x,y in zip(rows[::2],rows[1::2]):
        assert x['seed']==y['seed'] and x['side']!=y['side']
    scores=np.array([r['win'] for r in rows]).reshape(-1,2).mean(1)
    boot=np.random.default_rng(SEED).choice(scores,(10000,150)).mean(1)
    stats=[]
    for i in range(2):
        c=collections.Counter()
        for r in rows:
            c.update(r['stats'][i])
        c['invalid_rollout_rate']=c['invalid_rollouts']/max(1,c['attempted_rollouts'])
        stats.append(dict(c,active=sum(k.startswith('hero:') for k in c),rate=c['stones']/c['turns']))
    return dict(wins=sum(r['win'] for r in rows),ci=np.quantile(boot,[.025,.975]).tolist(),
                nodes=sum(r['nodes'] for r in rows),forfeits=sum(r['forfeits'] for r in rows),
                opponent=stats[0],candidate=stats[1],games=rows)


def run(jobs, labels, directory, preset, seed):
    global policy, rollout, nets, D, PRESET, SEED
    D, PRESET, SEED = directory, preset, seed
    torch.set_num_threads(1)
    torch.manual_seed(SEED)
    (D/'games').mkdir(exist_ok=True)
    nets=[load_unified_checkpoint(path)[:2] for path in (p.inc,B20)]
    for network,vocab in nets:
        network.cuda().eval().requires_grad_(False)
    assert [len(v.symbols) for _,v in nets]==[3328,3342]
    policy,rollout=Broker(True),Broker(False)
    try:
        for label in labels:
            start=time.time()
            with ThreadPoolExecutor(max_workers=48) as pool:
                fs=[pool.submit(play,dict(cfg,teacher=label=='B')) for cfg in jobs]
                for i,f in enumerate(as_completed(fs)):
                    print(label,i+1,f.result()['nodes'],round(time.time()-start,2),flush=True)
            result=summarize([f.result() for f in fs])
            if label=='B':
                assert result['opponent'].get('nodes',0)==0
            p.write_json_atomic(D/f'{label}.json',result)
    finally:
        policy.close()
        rollout.close()


if __name__=='__main__':
    run(build_harvest_configs(150,SEED,'s4d'), ('A','B'), D, PRESET, SEED)

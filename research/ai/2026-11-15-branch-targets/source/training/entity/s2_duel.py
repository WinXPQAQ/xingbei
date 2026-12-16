"""Full game, every online decision. Batch only sibling-world simulation across games."""
import collections, queue, time, threading, sys, subprocess, json
from concurrent.futures import ThreadPoolExecutor, Future, as_completed
from types import SimpleNamespace
from pathlib import Path
import torch
import numpy as np
import serve_v36_local as new
import s2_old as old
from model import collate
from pool import GameRuntime
from search_v36 import build_harvest_configs, select_search_choice
from s2_old_choice import select_search_choice as legacy
from scripts.s0_run import inc
from s1_critic import load_unified_checkpoint,write_json_atomic,OUT

D=OUT.parent/'s2'/'games'
D.mkdir(exist_ok=True,parents=True)

class Broker:
    def __init__(self):
        self.q=queue.Queue()
        self.thread=threading.Thread(target=self.loop,daemon=True)
        self.thread.start()

    def run(self,net,vocab,jobs,**kw):
        future=Future()
        self.q.put((future,jobs,(kw.get('evaluation_temperature',0),'branch' in jobs[0])))
        return future.result()

    def loop(self):
        with GameRuntime() as rt:
            while True:
                req=self.q.get()
                if req is None:return
                batch=[req]
                time.sleep(.002)
                while not self.q.empty() and len(batch)<12:
                    batch.append(self.q.get())
                for temp in sorted(set(r[2] for r in batch)):
                    group=[r for r in batch if r[2]==temp]
                    jobs=[j for _,js,_ in group for j in js]
                    try:
                        result=rt.run(model,vocabulary,jobs,workers=min(96,len(jobs)),device='cuda',
                            models={},binary=True,batch_wait_ms=2,evaluation_temperature=temp[0])['results']
                        off=0
                        for f,js,_ in group:
                            f.set_result(dict(results=result[off:off+len(js)]))
                            off+=len(js)
                    except Exception as e:
                        for f,_,_ in group:f.set_exception(e)

    def close(self):
        self.q.put(None)
        self.thread.join()

def play(cfg):
    side=cfg['candidateTeam']
    f=D/f"{cfg['seed']}-{side}.json"
    if f.exists():return json.loads(f.read_text())
    engines=[SimpleNamespace(model=model,vocabulary=vocabulary,device='cuda',collate=collate,
        workers=96,batch_wait_ms=2,revision='s2-live',stats=collections.Counter(),_seed_counter=0,
        select_search_choice=fn,_runtime=broker) for fn in (legacy,select_search_choice)]
    plan=None
    records=[]
    with subprocess.Popen(['node','s2_live.mjs'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True) as p:
        try:
            print(json.dumps(cfg),file=p.stdin,flush=True)
            for line in p.stdout:
                msg=json.loads(line)
                if 'terminated' in msg:
                    assert msg['terminated'] and msg['winner'] in ('red','blue'),msg
                    out=dict(seed=cfg['seed'],side=side,win=int(msg['winner']==side),records=records)
                    write_json_atomic(f,out)
                    return out
                c=msg['ctx']
                seat=c['seat']
                a=int(c['snapshot']['players'][seat]['team']==side)
                srv=(old,new)[a]
                t=time.perf_counter()
                d=new.follow_commitment(plan,c,seat,len(msg['labels']),'deep') if a else None
                if d is None:
                    d=srv.V36SearchEngine._choose_on_worker(engines[a],seat,msg['observation'],c,'deep',srv.SEARCH_PRESETS['deep'])
                plan=d.pop('_plan',None)
                records.append([a,round(1000*(time.perf_counter()-t),2),int(d['searched']),int(d.get('twoPlyEscape',False)),
                    int(d.get('committed',False)),int('searchFallback' in d),int(d.get('criticalEndgame',False))])
                if cfg['seed']==1951000000 and len(records)%10==0:
                    print('progress',side,len(records),records[-1],flush=True)
                print(d['choice'],file=p.stdin,flush=True)
            raise RuntimeError('Game ended without result')
        finally:
            p.stdin.close()

if __name__=='__main__':
    torch.set_num_threads(1)
    torch.manual_seed(1951000000)
    model,vocabulary,_=load_unified_checkpoint(inc)
    model.cuda().eval().requires_grad_(False)
    jobs=build_harvest_configs(150,1951000000,'s2-live')
    assert all(jobs[i]['seed']==jobs[i+1]['seed'] and jobs[i]['heroIds']==jobs[i+1]['heroIds'] for i in range(0,300,2))
    broker=Broker()
    t=time.time()
    try:
        with ThreadPoolExecutor(max_workers=18) as pool:
            fs=[pool.submit(play,c) for c in jobs]
            for i,f in enumerate(as_completed(fs)):
                r=f.result()
                print('done',i+1,r['seed'],r['side'],len(r['records']),round(time.time()-t,2),flush=True)
    finally:
        broker.close()
    results=[f.result() for f in fs]
    scores=np.array([r['win'] for r in results]).reshape(-1,2).mean(1)
    ci=np.quantile(np.random.default_rng(1951000000).choice(scores,(10000,150)).mean(1),[.025,.975])
    rows=np.array([x for r in results for x in r['records']])
    summary=dict(wins=sum(r['win'] for r in results),ci=ci.tolist(),seconds=time.time()-t)
    for a,name in enumerate(('old','new')):
        x=rows[rows[:,0]==a]
        summary[name]=dict(n=len(x),ms=x[:,1].mean(),p95=np.quantile(x[:,1],.95),
            searched_ms=x[x[:,2]==1,1].mean(),counts=x[:,2:].sum(0).tolist())
    print(summary)
    write_json_atomic(D.parent/'duel.json',summary)

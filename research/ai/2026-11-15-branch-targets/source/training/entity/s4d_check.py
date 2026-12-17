"""Replay a frozen matchup locally until the first rejected rollout."""
import json,sys,subprocess
from pathlib import Path
from s4_probes import srv, DOC
from search_v36 import build_harvest_configs,select_search_choice
from pool import GameRuntime
from v33_opponents import load_unified_checkpoint
from model import collate
from types import SimpleNamespace
from collections import Counter
import torch


class Trace:
    def run(self,net,vocab,jobs,**kw):
        out=runtime.run(net,vocab,jobs,**kw)
        for j,r in zip(jobs,out['results']):
            if r.get('failed') or r.get('forcedUsed')!=len(j['forced']):
                print('Rejected',j['forced'],r.get('error'),r.get('forcedUsed'),r.get('truncationReason'),flush=True)
                proc.terminate()
                raise SystemExit
        return out


if __name__=='__main__':
    torch.set_num_threads(4)
    cfg=build_harvest_configs(150,1956000000,'s4d')[int(sys.argv[1])*2]
    engines=[]
    for path in (DOC/'models/v9-student-256x4-72h.pt',DOC/'daphne-s4b/s4b-r20.pt'):
        net,vocab,_=load_unified_checkpoint(path)
        engines.append(SimpleNamespace(model=net.eval(),vocabulary=vocab,device='cpu',collate=collate,
            workers=16,batch_wait_ms=2,revision='s4d',stats=Counter(),_runtime=Trace(),
            select_search_choice=select_search_choice))
    with GameRuntime() as runtime, subprocess.Popen(['node','s4d_live.mjs'],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True) as proc:
        print(json.dumps(cfg),file=proc.stdin,flush=True)
        nodes=0
        for line in proc.stdout:
            m=json.loads(line)
            if 'terminated' in m:break
            c=m['ctx']
            d=srv.V36SearchEngine._choose_on_worker(engines[int(m['candidate'])],c['seat'],m['observation'],c,'deep',dict(srv.SEARCH_PRESETS['deep'],samples=8))
            nodes+=d['searched']
            print(nodes,d.get('validRollouts'),d.get('totalRollouts'),flush=True)
            if nodes==30:break
            print(d['choice'],file=proc.stdin,flush=True)

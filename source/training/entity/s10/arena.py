"""One CUDA consumer. Each Node process has one outstanding packet at most."""
import argparse
import gzip
import tempfile
import json
import os
import hashlib
import subprocess
import threading
from collections import Counter
from pathlib import Path
from queue import Queue, Empty
from time import monotonic

import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
os.environ.setdefault('CUBLAS_WORKSPACE_CONFIG',':4096:8')
import torch
from binary_wire import decode_tensor
from s10.seed_groups import check_training,team as training_team
from model import collate, prepare_observation
from batching import collate_gpu
from s10.synth.net import load_head, load_unified

HERE = Path(__file__).parent
TEMP = 1.2018878110274684


def opponent_paths(folder, opponent):
    if opponent not in ('V','M') or folder.is_symlink():
        raise ValueError('Invalid asset request')
    from s10.bundle import EXPECTED
    paths={}
    for key in ('VM' if opponent=='M' else 'V'):
        path=folder/(key+'.pt')
        if path.is_symlink() or hashlib.sha256(path.read_bytes()).hexdigest()!=EXPECTED[key]:
            raise ValueError('Unexpected opponent '+key)
        paths[key]=path
    return paths


def flags(symbols):
    import model
    names = dict(
                 tacticalV38='TACTICAL_V38', refineV41='REFINE_V41', obsV40='OBS_V40',
                 historyV40='HISTORY_V40', keepLegacyHistory32='HISTORY_V40_LEGACY',
                 cleanUnansweredMissing='CLEAN_MISSING_V40')
    return dict({k:getattr(model,v+'_SENTINEL') in symbols for k,v in names.items()},
                tacticalV34=True, cardCountV36=True, teamCoordV42='number:candSynthLeavesStones' in symbols)


@torch.inference_mode()
def read_packets(p, inbox, vocab, timer, rival):
    try:
        for line in p.stdout:
            msg = json.loads(line)
            if 'error' in msg:
                raise RuntimeError(msg['error'])
            if 'opponent' in msg:
                tick=monotonic()
                timer['opponentProgress']=tick
                timer['rivalBusy']=True
                try:
                    choice=rival.choose(**msg['opponent'])
                finally:
                    timer['rivalBusy']=False
                timer['rivalMs']+=(monotonic()-tick)*1000
                timer['rivalCalls']+=1
                send(p,choice)
                timer['opponentProgress']=monotonic()
                continue
            if 'batch' not in msg:
                inbox.put((p,msg))
                continue
            items = []
            for mode, (entry,) in zip(msg['modes'],msg['batch'],strict=True):
                assert mode in ('policy','value','both')
                body = p.stdout.read(entry['length'])
                tick=monotonic()
                obs = decode_tensor(entry['meta'],body,vocab,pipeline=True,value_only=mode=='value')
                obs = prepare_observation(obs, vocab, pack_route=True)
                timer["decodeMs"]+=(monotonic()-tick)*1000
                items.append((mode,obs))
            assert 0 < len(items) <= 64
            inbox.put((p,items))
        if p.wait():
            raise RuntimeError('worker failed')
    except Exception as exc:
        inbox.put((p,exc))


def send(p,data):
    p.stdin.write(json.dumps(data,allow_nan=False,separators=(',',':')).encode()+b'\n')
    p.stdin.flush()


def predict(models, vocab, items, timer, profile=False):
    # Match search.py: build both inputs before either forward, sharing
    # the all-both layout. Keep allocations alive through both heads.
    pi=[i for i,(mode,_) in enumerate(items) if mode!='value']
    vi=[i for i,(mode,_) in enumerate(items) if mode!='policy']
    def batch(ids):
        param=next(models[0].parameters())
        x=collate_gpu([items[i][1] for i in ids],param.device,policy=ids is pi)
        x['weights']=x['weights'].to(param.dtype)
        return x
    if profile:
        begin,split,end=(torch.cuda.Event(enable_timing=True) for _ in range(3))
        begin.record()
    tick=monotonic()
    y=batch(pi) if pi else None
    x=y if pi==vi else batch(vi) if vi else None
    if profile:
        split.record()
    else:
        timer['collateMs']+=(monotonic()-tick)*1000
    tick=monotonic()
    answers=[[None,None] for _ in items]
    policy=models[0].policy_logits(y).float() if pi else None
    values=torch.tanh(models[1].value_logits(x).float()/getattr(models[1],'value_temperature',TEMP)) if vi else None
    if profile:
        end.record()
    if pi and vi:
        # Both heads are queued on the same stream. Use one blocking transfer.
        host=torch.cat((policy.flatten(),values.flatten())).cpu()
        policy=host[:policy.numel()].view_as(policy)
        values=host[policy.numel():]
    elif pi:
        policy=policy.cpu()
    else:
        values=values.cpu()
    for j,i in enumerate(pi):
        answers[i][0]=policy[j,:items[i][1]['actions']].tolist()
    if vi:
        for i,v in zip(vi,values.tolist(),strict=True):
            answers[i][1]=v
    if profile:
        timer['collateMs']+=begin.elapsed_time(split)
        timer['forwardMs']+=split.elapsed_time(end)
    else:
        timer['forwardMs']+=(monotonic()-tick)*1000
    return answers


HARD=('invalid','fallback','liveForfeit','unexpectedSimForfeit')

def counts(rows):
    totals=Counter()
    breakdown=Counter()
    for r in rows:
        s=r['stats']
        if s['forfeit']!=s['liveForfeit'] or sum(s['simForfeitBreakdown'].values())!=s['simForfeit']:
            raise RuntimeError('Inconsistent forfeit counters')
        totals.update({k:s[k] for k in (*HARD,'simForfeit')})
        breakdown.update(s['simForfeitBreakdown'])
    return dict(totals,simForfeitBreakdown=dict(breakdown))


def atomic(path, data):
    tmp = path.with_suffix('.tmp')
    tmp.write_text(json.dumps(data,allow_nan=False,indent=2))
    tmp.replace(path)


def recording_config(folder,unified,critic,n,max_batch,batch_window):
    def digest(path):
        return hashlib.sha256(path.read_bytes()).hexdigest()
    model=digest(folder) if unified else {name:digest(folder/name) for name in ('C2_actor.pt','C1_critic.pt')}
    return dict(model=model,temperature=getattr(critic,'value_temperature',TEMP),workers=n,
                max_batch=max_batch,batch_window=batch_window,tau_q=.1,variant='v5-old-fpu')


def receive(inbox,deadline,active,timers):
    # Leave batching and message order untouched. Only extend idle waits when
    # a rival request started or completed during the previous interval.
    if deadline is not None:
        return inbox.get(timeout=max(0,deadline-monotonic()))
    start=since=monotonic()
    while True:
        try:
            return inbox.get(timeout=min(60,max(0,start+300-since)))
        except Empty:
            now=monotonic()
            if now-start>=300 or not any(
                timers[p].get('opponentProgress',-1)>=since or
                (since==start and timers[p].get('rivalBusy')) for p in active):
                raise
            since=now


def save_trace(dest, result, tag):
    """Write private prefix separately, publishing the public file last."""
    data=result.pop('decisionTrace')
    traces=dest/'traces'
    traces.mkdir(exist_ok=True, mode=0o700)
    assert not traces.is_symlink()
    sizes={}
    for key in ('anchor','public'):
        path=traces/f'{tag}.{key}.json.gz'
        if path.exists():
            raise FileExistsError(path)
        payload=gzip.compress(json.dumps(data[key],allow_nan=False,separators=(',',':')).encode(),compresslevel=3,mtime=0)
        with tempfile.NamedTemporaryFile(dir=traces,delete=False) as f:
            f.write(payload)
        os.replace(f.name,path)
        sizes[key]=len(payload)
    return sizes


@torch.inference_mode()
def run(folder, dest, jobs, n, audit=False, profile=False, paths=None, rival_workers=4, fast=False, batch_window=.0015, max_batch=96, unified=False, value_temp=None, record=False, smoke=False, trace_mode="off"):
    dest.mkdir(exist_ok=True,parents=True)
    assert not dest.is_symlink()
    torch.set_num_threads(1)
    torch.manual_seed(7154)
    if fast:
        raise ValueError('Non-deterministic probe retired')
    torch.use_deterministic_algorithms(True)
    torch.backends.mha.set_fastpath_enabled(True)
    os.environ['XINGBEI_COLLATE_MODE']='gpu'
    torch.set_float32_matmul_precision('highest')
    with torch.inference_mode(False), torch.no_grad():
        if unified:
            actor,vocab=load_unified(folder,'cuda')
            if value_temp is not None:
                actor.value_temperature=value_temp
            critic,other=actor,vocab
        else:
            critic,other=load_head(folder/'C1_critic.pt','critic','cuda')
            actor,vocab=load_head(folder/'C2_actor.pt','actor','cuda')
    from model import SCHEMA
    token=[[1],[1.0],[],[]]
    row=dict(schema=SCHEMA,wire='sparse-v1',vocabulary=vocab.digest,question=6,
             entities=[token]*8,candidates=[token]*2,
             v3=dict(hero='sage',form=None,ordinary=[True]*2,actionFamily=[0]*2,
                     roster=['sage']*6,teams=[0,1]*3))
    for op in (critic.value_logits,actor.policy_logits):
        dummy=collate([row]*16,vocab,'cuda')
        dummy['weights']=dummy['weights'].half()
        op(dummy)
    del dummy
    torch.cuda.synchronize()
    assert vocab.symbols==other.symbols
    cfg=dict(C=dict(flags=flags(vocab.symbols),symbols=vocab.symbols))
    if record:
        record_config=recording_config(folder,unified,critic,n,max_batch,batch_window)
        if paths:
            record_config.update(opponent=list(paths)[-1])
    rivals={}
    workers,active,inbox=[],{},Queue()
    todo=iter(jobs)
    timers={}
    results=[]
    completions=[]
    stats=Counter()
    shadow=[]
    replicas={}
    start=monotonic()

    def dispatch(p):
        seed=next(todo,None)
        if seed is None:
            active.pop(p,None)
            send(p,None)
        else:
            duel=None
            if paths:
                seed,team,*replica=seed
                replicas[p]=replica[0] if replica else None
                timers[p]['rivalMs']=timers[p]['rivalCalls']=0
                rival=rivals[p]
                rival.reset(team)
                duel=dict(team=team,flags=flags(rival.symbols))
            active[p]=(seed,monotonic())
            if trace_mode!='off' and (record or not 2004000000<=seed<2004200000):
                raise ValueError('synthetic development trace only')
            send(p,dict(cfg=cfg,arm='C2',task=dict(traceMode=trace_mode,record=record,duel=duel,pcrSeed=seed,audit=audit and seed==2004000001)))

    try:
        for _ in range(min(n,len(jobs))):
            p=subprocess.Popen(['node',HERE/'search.mjs'],stdin=subprocess.PIPE,stdout=subprocess.PIPE)
            workers.append(p)
            timers[p]=Counter()
            if paths:
                from s10.rival import Rival
                with torch.inference_mode(False):
                    rivals[p]=Rival(paths,workers=rival_workers)
            threading.Thread(target=read_packets,args=(p,inbox,vocab,timers[p],rivals.get(p)),daemon=True).start()
            dispatch(p)
        while active:
            group=[]
            size=0
            deadline=None
            while len(group)<len(active) and size<max_batch:
                try:
                    p,msg=receive(inbox,deadline,active,timers)
                except Empty:
                    if not group:
                        raise TimeoutError('No worker packets')
                    break
                if isinstance(msg,Exception):
                    raise msg
                if isinstance(msg,list):
                    deadline=deadline or monotonic()+batch_window
                    group.append((p,msg))
                    size+=len(msg)
                elif 'profile' in msg:
                    send(p,True)
                else:
                    r=msg['result']
                    seed,t=active[p]
                    faults={k:r['stats'][k] for k in HARD}
                    if r['seed']!=seed or not r['winner'] or any(faults.values()):
                        raise RuntimeError(f"result gate seed={seed} match={r['seed']==seed} winner={bool(r['winner'])} {faults}")
                    now=monotonic()
                    if trace_mode!='off':
                        tag=f"{seed}-{r.get('team','self')}-{replicas.get(p)}"
                        save_trace(dest,r,tag)
                    completions.append(now-start)
                    r['seconds']=now-t
                    if paths:
                        rivals[p].finish(r)
                        r.update(rivalMs=timers[p]['rivalMs'],rivalCalls=timers[p]['rivalCalls'])
                    if paths and not record:
                        replica=replicas[p]
                        if replica is not None:
                            r['replica']=replica
                        pair=[x for x in results if x['seed']==seed and x.get('replica')==replica]+[r]
                        if len(pair)==2:
                            assert len({x['initial'] for x in pair})==1 and {x['team'] for x in pair}=={'red','blue'}
                            name=str(seed) if replica is None else f'{seed}-rep{replica}'
                            atomic(dest/f'{name}.json',dict(opponent=list(paths)[-1],pair=pair))
                    else:
                        if record:
                            from s10.pcr_data import write_game
                            write_game(dest,r,vocab.symbols,smoke=smoke,config=record_config)
                        atomic(dest/f'{seed}.json',r)
                    print(game_line(r),flush=True)
                    results.append(r)
                    dispatch(p)
            if group:
                items=[x for _,packet in group for x in packet]
                answers=[]
                for i in range(0,size,max_batch):
                    answers.extend(predict((actor,critic),vocab,items[i:i+max_batch],stats,profile))
                    stats['batches']+=1
                stats['views']+=size
                stats['combined']+=int(len(group)>1)
                assert len(answers)==size and len({p for p,_ in group})==len(group)
                for p,packet in group:
                    reply=answers[:len(packet)]
                    if audit and n>1 and active[p][0]==2004000001:
                        baseline=predict((actor,critic),vocab,packet,Counter())
                        dz=dv=0.
                        for (a,x),(b,y) in zip(baseline,reply,strict=True):
                            assert (a is None)==(b is None) and (x is None)==(y is None)
                            if a is not None:
                                dz=max(dz,max(abs(l-r) for l,r in zip(a,b,strict=True)))
                            if x is not None:
                                dv=max(dv,abs(x-y))
                        shadow.append([len(packet),size,dz,dv])
                    send(p,reply)
                    del answers[:len(packet)]
        for p in workers:
            assert p.wait(timeout=10)==0
    finally:
        for p in workers:
            if p.poll() is None:
                p.kill()
            p.wait()
        for rival in rivals.values():
            rival.engine.close()
    assert stats['views']==sum(r['stats']['views'] for r in results) and len(results)==len(jobs)
    stats["decodeMs"]=sum(t["decodeMs"] for t in timers.values())
    stats['workerSeconds']=sum(r['seconds'] for r in results)
    stats['rivalMs']=sum(r.get('rivalMs',0) for r in results)
    stats['rivalCalls']=sum(r.get('rivalCalls',0) for r in results)
    wall=monotonic()-start
    summary=dict(stats,fast=fast,seconds=wall,avgB=stats['views']/stats['batches'],games=len(results),
                 secGame=wall/len(results),games55min=int(len(results)*3300/wall),
                 peakBytes=torch.cuda.max_memory_allocated())
    summary.update(meanActive=stats['workerSeconds']/wall,deterministic=True,mha=True,
                   collateMode='gpu',maxBatch=max_batch,batchWindow=batch_window,
                   games55min=len(results)*3300/wall,simPerSec=sum(r['simulations'] for r in results)/wall,
                   completionSeconds=completions,steady=steady_rate(completions,n))
    summary.update(counts(results))
    if not paths:
        write_games(dest,results)
    print(summary)
    atomic(dest/('match_bench.json' if paths else 'pcr_bench.json'),summary)
    if shadow:
        atomic(dest/'shadow.json',shadow)


def game_line(r):
    line=f"{r['seed']} {r['winner']} {r['decisions']} {round(r['seconds'],2)}"
    if r['stats']['simForfeit']:
        line+=' simForfeitBreakdown='+json.dumps(r['stats']['simForfeitBreakdown'],separators=(',',':'))
    return line


def write_games(dest,rows):
    import tempfile
    keys=('seed','winner','reason','seconds','turns','decisions','deep','simulations')
    with tempfile.NamedTemporaryFile(mode='w',dir=dest,delete=False) as f:
        tmp=Path(f.name)
        try:
            for r in rows:
                item={k:r[k] for k in keys}
                item.update(counts([r]),views=r['stats']['views'])
                print(json.dumps(item,allow_nan=False,separators=(',',':')),file=f)
            f.close()
            tmp.replace(dest/'games.jsonl')
        finally:
            tmp.unlink(missing_ok=True)


def steady_rate(times, workers):
    # From first completion to the last completion that still has a replacement.
    end=len(times)-workers
    if end<2:
        return None
    seconds=times[end-1]-times[0]
    return dict(games=end-1,seconds=seconds,games55min=(end-1)*3300/seconds)


def pending(dest,opponent,span):
    seeds=[]
    for seed in span:
        file=dest/f'{seed}.json'
        if file.exists():
            saved=json.loads(file.read_text())
            pair=saved['pair']
            assert saved['opponent']==opponent and len(pair)==2
            assert {x['team'] for x in pair}=={'red','blue'} and len({x['initial'] for x in pair})==1
            assert all(x['seed']==seed and x['winner'] in ('red','blue') and not any(x['stats'][k] for k in HARD) and not x['macros']['fallback'] and not any(x['faults'].values()) for x in pair)
            print('resume skip',seed)
        else:
            seeds.extend((seed,team) for team in ('red','blue'))
    return seeds


def parse_args(argv=None):
    parser=argparse.ArgumentParser()
    parser.add_argument('--h200',action='store_true')
    group=parser.add_mutually_exclusive_group(required=True)
    group.add_argument('--models',type=Path)
    group.add_argument('--model',type=Path)
    parser.add_argument('--value-temp',type=float)
    parser.add_argument('--record-training',action='store_true')
    parser.add_argument('--smoke',action='store_true')
    parser.add_argument('--dest',type=Path)
    parser.add_argument('--with-pcr',action='store_true')
    parser.add_argument('--seed-start',type=int)
    parser.add_argument('--seed-end',type=int)
    parser.add_argument('--pcr-workers',type=int)
    parser.add_argument('--rival-workers',type=int)
    parser.add_argument('--workers',type=int)
    parser.add_argument('--pcr-count',type=int)
    parser.add_argument('--batch-window',type=float,default=.0015)
    parser.add_argument('--max-batch',type=int,default=96)
    parser.add_argument('--ladder',action='store_true')
    parser.add_argument('--profile',action='store_true')
    parser.add_argument('--opponent',choices=['V','M'])
    parser.add_argument('--audit',action='store_true')
    parser.add_argument('--confirm-holdout',action='store_true')
    parser.add_argument('--asset-dir',type=Path,default=os.getenv('H200_BORROW_ASSET_DIR') or None)
    parser.add_argument('--verify-assets',choices=['V','M'])
    parser.add_argument('--decision-trace',choices=['off','critical','full'],default='off')
    args=parser.parse_args(argv)
    if args.decision_trace!='off' and (args.record_training or args.h200):
        parser.error('traces are local synthetic evaluation only')
    if args.value_temp is not None and (not args.model or not 0<args.value_temp<float('inf')):
        parser.error('invalid temperature')
    if args.smoke and not args.record_training:
        parser.error('smoke requires recording')
    if args.record_training:
        if args.audit or args.with_pcr or args.seed_end is not None or args.confirm_holdout or args.ladder:
            parser.error('recording requires standalone PCR')
        if args.smoke:
            if args.opponent or args.seed_start is not None or (args.pcr_count or 4)>4:
                parser.error('invalid smoke seeds')
        elif args.seed_start is None or not 2004200000<=args.seed_start<=2**32-(args.pcr_count or 4):
            parser.error('training seed required')
        else:
            try:
                check_training(args.seed_start,args.seed_start+(args.pcr_count or 4),args.opponent)
            except ValueError as exc:
                parser.error(str(exc))
    if args.verify_assets:
        return args
    if not 0<=args.batch_window<=.1 or not 1<=args.max_batch<=256:
        parser.error('invalid batching')
    if args.pcr_count is not None and ((args.opponent and not args.record_training) or args.audit or not 1<=args.pcr_count<=(96 if args.h200 else 4)):
        parser.error('invalid PCR count')
    if args.ladder and (args.h200 or not args.opponent or args.with_pcr):
        parser.error('local standalone duel only')
    if args.dest is None:
        parser.error('missing --dest')
    for key,default in [('workers',10 if args.h200 and args.opponent else 16 if args.h200 else 4),
                        ('rival_workers',2 if args.h200 else 4),('pcr_workers',16 if args.h200 else 4)]:
        if getattr(args,key) is None:
            setattr(args,key,default)
        if getattr(args,key)<1:
            parser.error('nonpositive '+key)
    if args.record_training:
        if args.opponent and args.h200 and args.workers*(1+args.rival_workers)>30:
            parser.error('excessive workers')
        return args
    if args.opponent:
        lo,hi=(2004000100,2004000120) if args.h200 or args.ladder else (2004000010,2004000012)
        if args.confirm_holdout:
            if not (args.h200 or args.ladder) or args.seed_start is None or args.seed_end is None:
                parser.error('explicit ladder range required')
            hi=2004000140
        if args.seed_start is None:
            args.seed_start=lo
        if args.seed_end is None:
            args.seed_end=hi
        if not lo<=args.seed_start<args.seed_end<=hi or args.audit:
            parser.error('invalid duel range or audit')
        if args.h200 and args.workers*(args.rival_workers+1)>30:
            parser.error('duel concurrency exceeds 30 processes')
    elif not args.record_training and (args.with_pcr or args.seed_start is not None or args.seed_end is not None):
        parser.error('duel options require an opponent')
    return args


def execute(args):
    seeds=range(2004000200,2004000216) if args.h200 else range(2004000000,2004000004)
    extra={}
    if args.model or args.record_training:
        extra=dict(unified=bool(args.model),value_temp=args.value_temp,record=args.record_training,smoke=args.smoke)
    if args.record_training:
        first=2004000000 if args.smoke else args.seed_start
        seeds=range(first,first+(args.pcr_count or 4))
    if args.decision_trace!='off':
        extra['trace_mode']=args.decision_trace
    if args.pcr_count:
        seeds=range(seeds.start,seeds.start+args.pcr_count)
    if args.audit and args.workers==1:
        seeds=[2004000001]
    paths=None
    dest=args.dest
    if args.opponent:
        paths=opponent_paths(args.asset_dir or args.models or args.model.parent,args.opponent)
        if args.with_pcr:
            run(args.models or args.model,dest/'pcr',seeds,args.pcr_workers,profile=args.profile,**extra)
            torch.cuda.reset_peak_memory_stats()
        if args.h200 or args.with_pcr:
            dest=dest/'duel'
        if args.record_training:
            seeds=[(seed,training_team(seed)) for seed in seeds]
        else:
            seeds=pending(dest,args.opponent,range(args.seed_start,args.seed_end))
    if seeds:
        run(args.models or args.model,dest,seeds,args.workers,args.audit,args.profile,paths,args.rival_workers,batch_window=args.batch_window,max_batch=args.max_batch,**extra)


if __name__=='__main__':
    args=parse_args()
    if args.verify_assets:
        print('Verified',*opponent_paths(args.asset_dir or args.models,args.verify_assets))
        raise SystemExit(0)
    assert args.h200
    assert ('H200' if args.h200 else '4090') in torch.cuda.get_device_name()
    if args.h200:
        os.environ.update(XINGBEI_WIRE_MODE='typed',XINGBEI_DECODE_MODE='packed',
                          XINGBEI_DIAGNOSTIC_DIR='/dev/null')
    execute(args)

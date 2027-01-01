"""Launch independent paired arena workers on one borrowed slice."""
import argparse
from collections import Counter
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from s10.seed_groups import check_training,team


def parse(argv=None):
    p=argparse.ArgumentParser()
    group=p.add_mutually_exclusive_group(required=True)
    group.add_argument('--model',type=Path)
    group.add_argument('--models',type=Path)
    p.add_argument('--dest',type=Path,required=True)
    p.add_argument('--asset-dir',type=Path,default=os.getenv('H200_BORROW_ASSET_DIR') or None)
    p.add_argument('--value-temp',type=float)
    p.add_argument('--confirm-holdout',action='store_true')
    p.add_argument('--record-training',action='store_true')
    p.add_argument('--opponent',choices=['V','M'],required=True)
    for key in ('seed-start','seed-end','procs','workers','rival-workers'):
        p.add_argument('--'+key,type=int,required=True)
    p.add_argument('--profile',action='store_true')
    a=p.parse_args(argv)
    if a.value_temp is not None and (not a.model or not 0<a.value_temp<float('inf')):
        p.error('invalid temperature')
    if a.record_training:
        if a.confirm_holdout or a.seed_end-a.seed_start>96:
            p.error('invalid training slice')
        try:
            check_training(a.seed_start,a.seed_end,a.opponent)
        except ValueError as exc:
            p.error(str(exc))
    elif not 2004000100<=a.seed_start<a.seed_end<=(2004000140 if a.confirm_holdout else 2004000120):
        p.error('outside development slice')
    if min(a.procs,a.workers,a.rival_workers)<1 or a.procs>a.seed_end-a.seed_start or a.procs*a.workers*(1+a.rival_workers)>24:
        p.error('invalid concurrency')
    return a


def spans(a):
    q,r=divmod(a.seed_end-a.seed_start,a.procs)
    start=a.seed_start
    for i in range(a.procs):
        end=start+q+(i<r)
        yield a.dest/f'p{i}',start,end
        start=end


def parallel(commands):
    jobs=[]
    try:
        for cmd in commands:
            jobs.append(subprocess.Popen(cmd,start_new_session=True))
        while True:
            codes=[j.poll() for j in jobs]
            if any(c for c in codes):
                raise RuntimeError(f'arena failed {codes}')
            if None not in codes:
                return
            time.sleep(.2)
    except BaseException:
        for sig in (signal.SIGTERM,signal.SIGKILL):
            for j in jobs:
                try:
                    os.killpg(j.pid,sig)
                except ProcessLookupError:
                    pass
            if sig==signal.SIGTERM:
                time.sleep(1)
        for j in jobs:
            j.wait()
        raise


def summary(a,seconds):
    if a.dest.is_symlink() or any(p.is_symlink() for p in a.dest.rglob('*')):
        raise ValueError('symlink')
    if a.record_training:
        from s10.pcr_data import read_game
        sizes=[]
        for dest,start,end in spans(a):
            for seed in range(start,end):
                folder=dest/'duel'
                meta,g=read_game(folder/f'{seed}.bin.json')
                if (g['seed']!=seed or meta['config']['opponent']!=a.opponent or not g['steps']
                        or any(s['team']!=team(seed) for s in g['steps'])):
                    raise ValueError('invalid training shard')
                sizes.append((folder/f'{seed}.bin.gz').stat().st_size)
        return dict(opponent=a.opponent,seconds=seconds,games=len(sizes),bytesPerGame=sizes)
    totals=Counter()
    pairs=[]
    for dest,start,end in spans(a):
        for seed in range(start,end):
            data=json.loads((dest/'duel'/f'{seed}.json').read_text())
            rows=data['pair']
            if (data['opponent']!=a.opponent or len(rows)!=2 or
                {g['team'] for g in rows}!={'red','blue'} or
                not rows[0]['initial'] or rows[0]['initial']!=rows[1]['initial']):
                raise ValueError(f'invalid pair {seed}')
            pair=dict(seed=seed,wins=0)
            for g in rows:
                s=g['stats']
                b=s['simForfeitBreakdown']
                if (g['seed']!=seed or g['winner'] not in ('red','blue') or g['reason'] not in ('cups','morale')
                    or any(s[k]!=0 for k in ('fallback','invalid','liveForfeit','unexpectedSimForfeit','forfeit'))
                    or any(g['faults'].values()) or g['macros']['fallback'] or sum(b.values())!=s['simForfeit']
                    or any(k!='cardinal:activation:activationEndedWithoutContinuation' or type(v)!=int or v<1 for k,v in b.items())):
                    raise ValueError(f'failed gate {seed}')
                totals.update(b)
                won=g['team']==g['winner']
                pair['wins']+=won
                pair[g['team']]=dict(winner=g['winner'],won=won,reason=g['reason'],simForfeitBreakdown=b)
            pairs.append(pair)
    wins=sum(p['wins'] for p in pairs)
    return dict(opponent=a.opponent,seconds=seconds,pairs=pairs,wins=wins,losses=2*len(pairs)-wins,
                simForfeit=sum(totals.values()),simForfeitBreakdown=dict(totals))


def main(a):
    a.dest.mkdir(parents=True,exist_ok=True)
    if a.dest.is_symlink() or any(a.dest.iterdir()):
        raise ValueError('fresh destination required')
    commands=[]
    for dest,start,end in spans(a):
        cmd=[sys.executable,'-B','-u',str(Path(__file__).with_name('arena.py')),'--h200',
             '--model' if a.model else '--models',str(a.model or a.models),'--asset-dir',str(a.asset_dir or a.models or a.model.parent),'--dest',str(dest),
             '--opponent',a.opponent,'--seed-start',str(start),
             '--workers',str(a.workers),'--rival-workers',str(a.rival_workers)]
        cmd+=['--record-training','--pcr-count',str(end-start)] if a.record_training else ['--seed-end',str(end)]
        if a.confirm_holdout:
            cmd.append('--confirm-holdout')
        if a.value_temp is not None:
            cmd+=['--value-temp',str(a.value_temp)]
        commands.append(cmd+(['--profile'] if a.profile else []))
    start=time.monotonic()
    parallel(commands)
    data=summary(a,time.monotonic()-start)
    with tempfile.NamedTemporaryFile('w',dir=a.dest,delete=False) as f:
        json.dump(data,f,allow_nan=False)
    os.replace(f.name,a.dest/'slice_summary.json')
    print(json.dumps(data),flush=True)


if __name__=='__main__':
    def terminate(sig, frame):
        raise SystemExit(128+sig)
    signal.signal(signal.SIGTERM,terminate)
    main(parse())

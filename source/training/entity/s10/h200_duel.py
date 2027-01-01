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


def parse(argv=None):
    p=argparse.ArgumentParser()
    for key in ('models','dest','asset-dir'):
        p.add_argument('--'+key,type=Path,required=key!='asset-dir')
    p.add_argument('--opponent',choices=['V','M'],required=True)
    for key in ('seed-start','seed-end','procs','workers','rival-workers'):
        p.add_argument('--'+key,type=int,required=True)
    p.add_argument('--profile',action='store_true')
    a=p.parse_args(argv)
    if not 2004000100<=a.seed_start<a.seed_end<=2004000120:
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
             '--models',str(a.models),'--asset-dir',str(a.asset_dir or a.models),'--dest',str(dest),
             '--opponent',a.opponent,'--seed-start',str(start),'--seed-end',str(end),
             '--workers',str(a.workers),'--rival-workers',str(a.rival_workers)]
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

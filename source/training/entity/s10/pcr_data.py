"""Synthetic whole-game training shards. No replay or evaluation input."""
import gzip
import hashlib
import json
import math
from pathlib import Path
import random
import tempfile
from s10.synth.data import labels


def guard(seed,smoke=False):
    if type(seed)!=int or not (2004000000<=seed<=2004000003 if smoke else 2004200000<=seed<2**32):
        raise ValueError('invalid training seed')


def stage_choice(top,d,count):
    # Python accepts negative indices and bools; neither is an action index.
    if type(d)!=int or not 0<=d<len(top) or count<2:
        raise ValueError('invalid stage')
    choice=top[d]
    if type(choice)!=int or not 0<=choice<count:
        raise ValueError('invalid stage choice')
    return choice


def policy(arms,top,d,count,tau=.1):
    choice=stage_choice(top,d,count)
    if not 0<tau<math.inf or not 1<=len(arms)<=12:
        raise ValueError('invalid target')
    best,=[a['q'] for a in arms if a['path']==top]
    mass=[0.]*count
    for a in arms:
        path=a['path']
        if not (-1<=a['q']<=1 and type(a['n'])==int and a['n']>0):
            raise ValueError('invalid arm')
        if path[:d]==top[:d]:
            if len(path)<=d or type(path[d])!=int or not 0<=path[d]<count:
                raise ValueError('invalid prefix')
            weight=a['n']*math.exp(min(0,a['q']-best)/tau)
            # A wider subtree must not receive extra credit for duplicate alternatives.
            mass[path[d]]=max(mass[path[d]],weight)
    pi=[m/sum(mass) for m in mass]
    if not (abs(sum(pi)-1)<=1e-6 and min(pi)>=0 and pi[choice]>=max(pi)-1e-12):
        raise ValueError(f'nonmodal or invalid target depth={d}')
    return pi


def compact_game(r,smoke=False):
    seed=r['seed']
    guard(seed,smoke)
    if r['winner'] not in ('red','blue') or any(r['stats'][k] for k in ('liveForfeit','unexpectedSimForfeit','invalid','fallback')):
        raise ValueError('failed PCR')
    data=r['training']
    steps=data['steps']
    if 'team' in r:
        from s10.seed_groups import team
        if not steps or r['team']!=team(seed) or any(s['team']!=r['team'] for s in steps):
            raise ValueError('unexpected recording side')
    selected=set(random.Random(seed).sample(range(len(steps)),min(12,len(steps))))
    end=dict(turns=r['turns'],winner=r['winner'],before=data['before'],cups=r['reason']=='cups')
    keep=[]
    for i,s in enumerate(steps):
        if not s['heavy'] and i not in selected:
            continue
        win,aux=labels(s,end)
        s=dict(s,frames=[dict(f) for f in s['frames']])
        for j,f in enumerate(s['frames']):
            f.update(has_policy=s['heavy'],has_value=i in selected and j==0,win=win,aux=aux)
            if s['heavy']:
                f['pi']=policy(s['arms'],s['topPath'],f['depth'],len(f['obs']['candidates']))
        keep.append(s)
    return dict(seed=seed,steps=keep)


def atomic(path,body):
    with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as f:
        f.write(body)
    Path(f.name).replace(path)


def encode(x):
    return json.dumps(x,allow_nan=False,separators=(',',':')).encode()


def write_game(dest,r,symbols,smoke=False,config=None):
    game=compact_game(r,smoke)
    seed=game['seed']
    body=gzip.compress(encode(game),mtime=0)
    meta=dict(format='s10-pcr-1',seed=seed,smoke=smoke,symbols=symbols,config=config or {},
              sha256=hashlib.sha256(body).hexdigest(),steps=len(game['steps']))
    meta['config_sha256']=hashlib.sha256(encode(meta['config'])).hexdigest()
    atomic(dest/f'{seed}.bin.gz',body)
    atomic(dest/f'{seed}.bin.json',encode(meta))
    del r['training']


def read_game(path):
    path=Path(path)
    if path.is_symlink() or path.with_suffix('.gz').is_symlink():
        raise ValueError('symlink')
    meta=json.loads(path.read_bytes())
    guard(meta['seed'])
    if meta['format']!='s10-pcr-1' or meta['smoke'] or hashlib.sha256(encode(meta['config'])).hexdigest()!=meta['config_sha256']:
        raise ValueError('invalid shard')
    body=path.with_suffix('.gz').read_bytes()
    if hashlib.sha256(body).hexdigest()!=meta['sha256']:
        raise ValueError('checksum')
    game=json.loads(gzip.decompress(body))
    if game['seed']!=meta['seed'] or len(game['steps'])!=meta['steps']:
        raise ValueError('wrong game')
    return meta,game

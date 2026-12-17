"""Guard child. Publish each shard only after validating the paired results."""
import json, subprocess, sys
from pathlib import Path
import torch
from run_v40_ladder import sha256_file, write_json_atomic

ROOT=Path.cwd().parents[2]
OUT=ROOT/'s3'
BASE=ROOT/'outputs/M1b-kd.pt'
SHA='52073cfd6c28649181182916efb0e5d1e164a83102fce3812f3fbe77136fa0a3'
FOCUS='adjudicator,chronicler,butterflyDancer,prayer,trickHolyArcher,plagueMage,valkyrie,bloodSwordSpirit,brave,holidayMage,magicSwordsman,marksman'

def gate(m):
    return dict(clean=m['completed']==60 and not m['truncated'] and not m['errors'],
                throughput=m['per_min']>=50,adaptive=.25<=m['refined_rate']<=.70,
                override=m['override_rate']>=.035,search=m['wins']>=30)

def shard(i):
    prefix=OUT/f's3-g1-shard-{i:02d}'
    pt=prefix.with_suffix('.pt')
    dest=prefix.with_suffix('.json')
    seed=1520000000+i*1000
    if not dest.exists():
        tmp=prefix.with_suffix('.pending')
        raw=prefix.with_suffix('.raw')
        cmd=[sys.executable,'-u','search_v36.py','--candidate',f'unified:{BASE}',
            '--seed-base',str(seed),*"""--suite harvest --pairs 30 --workers 128 --device cuda
            --rollout-horizon 12 --rollout-value-mode priv --samples 8 --samples-refine 24
            --refine-gap 0.12 --refine-alt-tol 0.03 --max-nodes-per-game 30 --full-chain-search
            --save-all-searched --tail-probe-prob 0.20 --high-conf-audit-rate 0.08
            --synergy-fraction 0.50 --focus-fraction 0.25 --focus-heroes""".split(),FOCUS,
            '--output',str(raw),'--save-targets',str(tmp)]
        print('START',*cmd,flush=True)
        subprocess.run(cmd,check=True)
        r=json.loads(raw.read_text())
        pack=torch.load(tmp,map_location='cpu',weights_only=True)
        assert pack['candidate']['sha256']==r['candidate']['sha256']==SHA
        assert pack['seed_base']==r['seed_base']==seed
        match=r['matches']['harvest_self']
        st=match['search_stats']
        ev=match['search']
        n=st['nodes_searched']
        targets=len(pack['targets'])
        assert targets==n+st.get('chain_child_targets_saved',0)
        m=dict(shard=i,seed=seed,nodes=n,targets=targets,seconds=r['total_wall_seconds'],
               per_min=60*targets/r['total_wall_seconds'],refined_rate=st.get('adaptive_refined_nodes',0)/n,
               override_rate=st.get('overrides',0)/n,completed=ev['completed'],wins=ev['wins'],
               truncated=ev['truncated'],errors=sum(st.get(k,0) for k in
               ('rollout_rule_errors','real_forced_mismatch','abnormal_branch_fallback'))+ev['inability_forfeits'],
               critical=st['critical_endgame_nodes'],refine_legal=st['refine_legal_nodes'],
               refine_searched=st['refine_candidate_nodes'],children=targets-n,rollouts=st['rollouts'])
        r.update(metrics=m,gate=gate(m),command=cmd,sha256=sha256_file(tmp))
        tmp.replace(pt)
        write_json_atomic(dest,r)
        raw.unlink()
    r=json.loads(dest.read_text())
    assert r['sha256']==sha256_file(pt) and r['seed_base']==seed and r['candidate']['sha256']==SHA
    print(r['metrics'],r['gate'],flush=True)
    return r

if __name__=='__main__':
    OUT.mkdir(exist_ok=True)
    assert sha256_file(BASE)==SHA
    for i in range(10):
        r=shard(i)
        if (i==0 and not all(r['gate'].values())) or not r['gate']['clean']:
            print('STOP',i,r['gate'],flush=True)
            break

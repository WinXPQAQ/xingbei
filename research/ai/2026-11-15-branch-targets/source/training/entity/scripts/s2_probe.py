"""First matching low-morale action per archived game. Compare both directions."""
from pathlib import Path
import json,sys,time
exec(Path(__file__).with_name('s0_probe.py').read_text().split('for tag, ckpt in ')[0])
D=Path.home()/'codex_doc/xingbei-ai'
B=D/'daphne-s2'
if '--legacy' in sys.argv:
    sys.argv.remove('--legacy')
    sys.path.insert(0,str(B))
    sys.path.insert(1,str(src/'training/entity'))
    import s2_old as srv
    import s2_old_choice
    sys.modules['search_v36']=s2_old_choice
held={}
for r in map(json.loads,(B/'unseen.jsonl').open()):
    ctx=r['ctx']
    s=ctx['snapshot']
    m=s['teams'][s['players'][ctx['seat']]['team']]['morale']
    key=r['id'].split('-')[0]
    order=(m,'synthesize' not in r['labels'])
    if key not in held or order<held[key][0]:
        held[key]=(order,dict(name=r['id'],observation=r['observation'],searchContext=ctx,candLabels=r['labels'],morale=m))
tests=cases+[v for _,v in held.values()]
for path in sys.argv[1:] or [D/'models/v9-student-256x4-72h.pt']:
    engine=srv.V36SearchEngine(Path(path),src,mode='deep',workers=16,threads=4)
    for rnd,rows in enumerate((tests,tests[::-1])):
        for c in rows:
            ctx=c['searchContext']
            ds=[]
            for mode in ('fast','deep'):
                t=time.perf_counter()
                d=engine.choose(ctx['seat'],c['observation'],search_ctx=ctx,requested_mode=mode)
                ds.append(round(1000*(time.perf_counter()-t),2))
            action=c['candLabels'][d['choice']]
            ok=(action=='synthesize')==bool(c.get('expectSynth')) if c in cases else None
            print(json.dumps(dict(model=Path(path).stem,rnd=rnd,id=c['name'],morale=c.get('morale',1),times=ds,
                action=action,ok=ok,**{k:v for k,v in d.items() if k not in ('_plan','latencyMs')})),flush=True)
    engine.close()

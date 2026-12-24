import run_track1 as t, json, subprocess, time
from types import SimpleNamespace
t.torch.set_num_threads(1)
cfg=t.build_harvest_configs(36,1962101000,'track1')[68:]
m,v=t.network()
eng=SimpleNamespace(model=m,vocabulary=v,device='cpu',collate=t.collate,stats=t.collections.Counter())
js=(t.ENTITY/'s4d_live.mjs').read_text()
js="import {restoreSnapshot} from './snapshot.mjs';let cache=[],n,checks,errors;\n"+js.replace('prefix=[];',"""checks++;
    try{restoreSnapshot(startConfig,snapshot)}catch(e){errors.push([checks,String(e)])}
    prefix=[];""").replace('send({ctx,labels,observation,candidate}); index=await read();',"""const key=JSON.stringify(observation);
      if(cfg.candidateTeam==='red'){send({observation});index=await read();cache.push([key,index])}
      else {if(cache[n][0]!==key)throw Error('mirror mismatch');index=cache[n][1]}
      n++;""").replace('send({winner:', 'send({checks,errors,n,winner:').replace('behavior:r.heroBehavior,','').replace('await play(await read());',"""for(const c of await read()){checks=n=0;errors=[];if(c.candidateTeam==='red')cache=[];await play({...c,teacher:true})}process.exit(0)""")
with subprocess.Popen(['node','--input-type=module','-e',js],cwd=t.ENTITY,stdin=-1,stdout=-1,text=True) as p:
 print(json.dumps(cfg),file=p.stdin,flush=True)
 for c in cfg:
  for line in p.stdout:
   x=json.loads(line)
   if 'checks' in x:
    print(json.dumps(dict(seed=c['seed'],side=c['candidateTeam'],**x)),flush=True);break
   d=t.srv.V36SearchEngine._choose_on_worker(eng,0,x['observation'],{},'fast',t.srv.SEARCH_PRESETS['fast'])
   assert not d['searched']
   print(d['choice'],file=p.stdin,flush=True)
  else:raise RuntimeError('EOF')

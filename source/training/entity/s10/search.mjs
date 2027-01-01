import {countSimulation,forfeitStats} from './forfeits.mjs';
import {RuleError} from '../../../src/errors.js';
import assert from 'node:assert/strict';
import {isDeepStrictEqual as equal} from 'node:util';
import {createInterface} from 'node:readline';
import {createEntityEncoder} from '../observation.mjs';
import {createWireEncoder} from '../wire.mjs';
import {encodeTensorWire} from '../binary-wire.mjs';
import {resolveDecision} from '../../decision-runner.mjs';
import {DECISION_MODE_V3} from '../../decision-space.mjs';
import {sampleCovered} from './covered.mjs';
import {resume} from './resume.mjs';
import {observe,metrics} from './joint_stats.mjs';
import {canonical} from './canonical.mjs';
import {node,select,backup,best,sign} from './puct.mjs';

const input=createInterface({input:process.stdin})[Symbol.asyncIterator]();
const read=async()=>JSON.parse((await input.next()).value);
const send=x=>process.stdout.write(JSON.stringify(x)+'\n');
const stop=Symbol();
const now=()=>performance.now();
const options={hierarchical:true,mode:DECISION_MODE_V3,macroV3:false};
const sum=a=>a.reduce((s,x)=>s+x,0);
let phase='startup';
async function main(){
  const msg=await read();if(!msg)return false;
  const {cfg,task,k,steps,gid,arm,variant,verify}=msg;
  let legacy;
  if(verify){
    const {execFileSync}=await import('node:child_process');
    const cwd=new URL('../',import.meta.url);
    const source=execFileSync('git',['show','671e608:./wire.mjs'],{cwd,encoding:'utf8'})
      .replace('./observation.mjs',new URL('observation.mjs',cwd).href);
    legacy=(await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'))).createWireEncoder;
  }
  const enc=Object.fromEntries(Object.entries(cfg).map(([id,{flags,symbols}])=>{
    const encode=createEntityEncoder({...flags,borrowTokens:true});
    const pack=createWireEncoder(symbols,{borrowTokens:true});
    const oracle=legacy?.(symbols);
    return [id,ctx=>{
      const raw=encode(ctx);
      const {body,observation}=encodeTensorWire(pack(raw));
      if(oracle){
        const prev=encodeTensorWire(oracle(raw));
        assert(body.equals(prev.body)&&equal(observation,prev.observation));
        stats.byteChecks++;
      }
      return {body,meta:{...observation,v3:ctx.v3}};
    }];
  }));
  const stats={retentionChecks:0,retentionRejected:0,reserveRejected:0,sampleExhausted:0,...forfeitStats(),both:0,byteChecks:0,fallback:0,invalid:0,forfeit:0,sampleMs:0,ipcMs:0,restoreMs:0,encodeMs:0,views:0,batches:0};
  let queue=[],running=false;
  async function flush(){
    while(queue.length){
      const batch=queue.splice(0,64),t=now();
      send({modes:batch.map(r=>r.mode),batch:batch.map(r=>r.inputs.map(x=>({length:x.body.length,meta:x.meta})))});
      for(const r of batch)for(const x of r.inputs)process.stdout.write(x.body);
      const scores=await read();
      stats.ipcMs+=now()-t; stats.views+=batch.length;stats.batches++;
      assert.equal(scores.length,batch.length);
      batch.forEach((r,i)=>r.resolve(scores[i]));
      await new Promise(r=>setImmediate(r));
    }
    running=false;
  }
  function query(ctx,mode='both'){
    stats[mode]=(stats[mode]??0)+1;
    const t=now(),inputs=(arm!=='V'||mode==='value'?['C']:mode==='policy'?['V']:['V','C']).map(id=>enc[id](ctx));
    if(ctx.full)inputs.push(enc.C(ctx.full));
    stats.encodeMs+=now()-t;
    return new Promise(resolve=>{
      queue.push({mode,inputs,resolve});
      if(!running){running=true;setImmediate(flush);}
    });
  }
  if(task.pcrSeed){
    const {play}=await import('./pcr.mjs');
    const label='seed-'+task.pcrSeed+(task.duel?'-'+task.duel.team:'');
    phase=label;
    let record;
    if(task.record){
      const encode=createEntityEncoder(cfg.C.flags),pack=createWireEncoder(cfg.C.symbols);
      record=x=>({...pack(encode(x)),v3:structuredClone(x.v3)});
    }
    const result=await play(task.pcrSeed,query,stats,x=>{phase=label+' '+x;},task.audit?[]:undefined,
      task.duel,async opponent=>{send({opponent});return read();},undefined,record,task.traceMode);
    send({profile:true});await read();
    send({result});
    return true;
  }
  if(variant){
    const {experiment}=await import(variant.startsWith('v5')?'./atomic.mjs':'./quiet.mjs');
    const result=await experiment({online:msg.online,verify,task,k,steps,gid,arm,variant,query,stats,phase:x=>{phase=x;},
      profile:async()=>{send({profile:true});await read();}});
    send({result});
    return true;
  }
  const worlds=Array.from({length:k},(_,i)=>({seed:7154+i,tree:{},roots:new Map(),depths:[]}));
  let side;
  async function path(w,play=null){
    let holder=w.tree,root=true,turn=0,trace,red,record,terminal=false;
    const edges=[],prefix=[],pv=[],rootEdges=[];
    try{
      const g=await resume(task,{turns:64,onRestore(ms){stats.restoreMs+=ms;},onTurn(g,n){turn=n;},
        sample(g,id,request){
          g.automaticDecision=()=>{stats.fallback++;throw Error('fallback');};
          const t=now();
          sampleCovered(g,id,w.seed,false,request,stats);
          side=sign(g.player(id).team);
          stats.sampleMs+=now()-t;
          if(play){trace=observe(g,id);play.game=g;}
        },
        async decide(g,id,r){
          if(play&&turn>=4&&r.type==='action')throw stop;
          const action=await resolveDecision(g,id,r,async ctx=>{
            const stage=ctx.request.stage??ctx.request.type;
            if(ctx.candidates.length===1)return 0;
            const team=g.player(id).team;
            const fresh=!holder.tree || holder.tree instanceof Promise;
            if(!holder.tree){
              holder.tree??=query(ctx).then(([z,v])=>node(id,team,stage,z,v));
              holder.tree=await holder.tree;
            }
            if(holder.tree instanceof Promise)holder.tree=await holder.tree;
            const n=holder.tree;
            assert(n.seat===id&&n.side===sign(team)&&n.stage===stage&&n.edges.length===ctx.candidates.length);
            if(!play&&!root&&fresh){red=n.v;throw stop;}
            let e;
            if(play)e=root?n.edges[play[prefix.length]]:best(n.edges);
            else {e=select(n,root);edges.push(e);}
            if(root){prefix.push(e.i);rootEdges.push([n,e]);}
            pv.push([turn,id,stage,e.i]);
            holder=e;
            return e.i;
          },options);
          if(root){
            const key=prefix.join('.');
            if(play)assert.equal(key,play.join('.'));
            if(!w.roots.has(key)){
              const leaf=canonical(g,id,r,action);
              const ref=canonical(g,id,r,task.choice);
              w.roots.set(key,{key,prefix,leaf,ref,family:action?.type??r.type,
                n:0,w:0,first:w.depths.length+1,pv:[],deep:-1});
            }
            record=w.roots.get(key);
            for(let i=rootEdges.length-1;i>=0;i--){
              const [,e]=rootEdges[i];
              e.done=i===rootEdges.length-1||rootEdges[i+1][0].edges.every(x=>x.done);
            }
          }
          if(play)trace.decision(g,id,r,action,root);
          root=false;
          return action;
        }});
      assert(g.winner);
      if(g.inabilityArchives.length)countSimulation(g,stats,task.cfg.seed,w.seed);
      red=sign(g.winner);terminal=true;
      if(play)return metrics(trace,g,gid,turn,{},[]);
    }catch(err){
      if(err!==stop)throw err;
      if(play)return metrics(trace,play.game,gid,turn,{},[]);
    }
    assert(record&&!root);
    return ()=>{
      backup(edges,red);
      record.n++;record.w+=side*red;
      if(turn>record.deep){record.deep=turn;record.pv=pv;record.terminal=terminal;}
      w.depths.push(turn);
    };
  }
  phase='search';
  const started=now();
  for(let i=0;i<steps;i+=2){
    const commits=await Promise.all(worlds.flatMap(w=>[path(w),path(w)]));
    commits.forEach(f=>f());
  }
  const elapsed=now()-started,profile={...stats};
  phase='selection';
  const roots=new Map();
  for(const w of worlds)for(const a of w.roots.values()){
    a.match=equal(a.leaf,a.ref);
    let pointer=w.tree;
    const line=[];
    for(const i of a.prefix){
      const n=pointer.tree;
      line.push([n.seat,n.stage,i]);
      pointer=n.edges[i];
    }
    while(pointer.tree && pointer.tree.edges.some(e=>e.n)){
      const n=pointer.tree;
      pointer=best(n.edges);
      line.push([n.seat,n.stage,pointer.i]);
    }
    a.line=line;
    if(!roots.has(a.key))roots.set(a.key,{...a,w:0,n:0,worlds:0,first:0});
    const b=roots.get(a.key);
    assert(b.match===a.match&&a.n>0);
    if(line.length>b.line.length)b.line=line;
    b.w+=a.w;b.n+=a.n;b.worlds++;b.first=Math.max(b.first,a.first);
    if(a.deep>b.deep){b.pv=a.pv;b.deep=a.deep;b.terminal=a.terminal;}
  }
  const ranked=[...roots.values()].sort((a,b)=>b.n-a.n||b.w/b.n-a.w/a.n);
  assert.equal(sum(ranked.map(r=>r.n)),k*steps);
  const top=ranked[0],refs=ranked.filter(r=>r.match),solo=ranked.find(r=>!r.match);
  const detail=rows=>{
    if(!rows.length)return null;
    const a=rows[0],n=sum(rows.map(r=>r.n));
    return {family:a.family,n,q:sum(rows.map(r=>r.w))/n,depth:a.deep,pv:a.pv,principal:a.line,terminal:a.terminal};
  };
  phase='h4';
  send({profile:true});await read();
  const scored=await Promise.all(worlds.map(w=>path(w,[...top.prefix])));
  const counts=Object.fromEntries(['chain','win','loss','fiveLoss','net','offer','accept','refuse','refill'].map(key=>[key,sum(scored.map(r=>r[key]))]));
  const hist=[];
  for(const w of worlds)for(const d of w.depths)hist[d]=(hist[d]??0)+1;
  const first=worlds.map(w=>Math.min(...[...w.roots.values()].filter(a=>a.match).map(a=>a.first)));
  send({result:{gid,k,steps,arm,elapsed,profile,stats,hist:Array.from(hist,x=>x??0),roots:roots.size,
    ref:detail(refs),solo:detail(solo?[solo]:[]),top:detail([top]),hit:top.match,counts,
    visited:first.filter(Number.isFinite).length,early:first.filter(x=>x<=60).length}});
  return true;
}
const safeCode=/^(?:liveForfeit [0-9]+|unexpectedSimForfeit [0-9]+ [a-zA-Z0-9_:-]+(?: [0-9Na-]+){4}|resume\/[a-zA-Z0-9_-]+|unsupported hidden reserve(?: [a-zA-Z0-9_-]+){0,2}|covered sample exhausted|missing covered sample|unsupported draw for hidden reserve|invalid covered sample|Unavailable committed activation parameter: [a-zA-Z0-9_-]+|fallback)$/;
(async()=>{while(await main()){}process.stdin.destroy();})().catch(e=>{
  const code=e instanceof RuleError?'RuleError':safeCode.test(e.message)?e.message:e.name;
  const trace=e.stack.split('\n').slice(1).map(x=>x.match(/[^/\\()\s]+\.m?js:\d+/)?.[0]).filter(Boolean).slice(0,5).join(' ');
  send({error:phase+' '+code+' '+trace});
  process.exitCode=1;
  process.stdin.destroy();
});

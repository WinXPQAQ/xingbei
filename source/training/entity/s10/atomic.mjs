import {playableCards} from '../../../src/playable-cards.js';
import {countSimulation} from './forfeits.mjs';
import assert from 'node:assert/strict';
import {isDeepStrictEqual as equal} from 'node:util';
import {decisionCandidates} from '../../candidates.mjs';
import {scratch} from './reset.mjs';
import {captureSnapshot} from '../snapshot.mjs';
import {v3ActivationMenu} from '../../v3-activation.mjs';
import {resume} from './resume.mjs';
import {prepare} from './sampled_root.mjs';
import {resolveDecision} from '../../decision-runner.mjs';
import {DECISION_MODE_V3} from '../../decision-space.mjs';
import {observe,metrics} from './joint_stats.mjs';
import {canonical} from './canonical.mjs';
import {node,select,backup,best,sign} from './puct.mjs';
import {guardStats} from '../../../src/resolution/activation-guard.js';
import {schedule,estimate,trim,minFirst} from './halving.mjs';

const opts={hierarchical:true,mode:DECISION_MODE_V3,macroV3:false};
const stop=Symbol(),stopCheck=Symbol();
const sum=a=>a.reduce((s,x)=>s+x,0);
const rank=(a,b)=>b.q-a.q||a.id-b.id;
const strategic=new Set(['direction','targets','element+targets','response','healing','weakness']);
const triggers=new Set(['skillChoice','playerChoice','effectChoice']);

// For large unordered PCR fees, bound pending branches by prefix mass.
// Keep the highest-probability path per command; no target floors apply here.
export async function pool(g,id,r,query,task,online){
  const n=r.type==='overflow'?g.player(id).hand.length:r.valid?.length;
  const count=r.type==='overflow'?n-g.player(id).handLimit:r.count;
  const bounded=task.pcr&&['cardChoice','overflow'].includes(r.type)&&
    (r.validSets||Array.from({length:count},(_,i)=>n-i).reduce((a,b)=>a*b,1)>4096);
  // A skill may admit thousands of fee permutations. Enumerate all of
  // them, preserving the first canonical path and the later target floors.
  const actions=task.pcr&&r.type==='action';
  const byLeaf=new Map(),buckets=new Map();
  let enumerated=0;
  const cache=new Map(),rows=[],stack=[[]];
  while(stack.length){
    if(bounded)stack.sort((a,b)=>b.bound-a.bound);
    await Promise.all(stack.splice(0,bounded?32:actions?512:stack.length).map(async partial=>{
      const path=[],parts=[];
      let p=1,order=0,direction;
      const cmd=await resolveDecision(g,id,r,async ctx=>{
        const stage=ctx.request.stage??ctx.request.type;
        const key=path.join('.');
        let edges=cache.get(key);
        if(!edges){
          edges=ctx.candidates.length===1?[{i:0,p:1}]:
            node(id,g.player(id).team,stage,(await query(ctx,'policy'))[0],0).edges.sort((a,b)=>b.p-a.p);
          cache.set(key,edges);
        }
        const j=partial[path.length]??0;
        if(path.length>=partial.length)
          for(let i=edges.length-1;i>0;i--){
            const next=[...parts,i];
            if(bounded)next.bound=p*edges[i].p;
            stack.push(next);
          }
        if(stage==='direction'){order=j;direction=ctx.candidates[edges[j].i].direction;}
        path.push(edges[j].i);parts.push(j);p*=edges[j].p;
        return edges[j].i;
      },opts);
      const leaf=canonical(g,id,r,cmd);
      const card=cmd?.type==='play'&&playableCards(g.player(id))[cmd.index];
      const group=direction==='attack'&&card?.type==='attack'&&card.category==='basic'&&!cmd.declaration?.skillId
        ?JSON.stringify([cmd.targetId,card.elements.includes('dark'),JSON.parse(leaf.index).slice(4,7),cmd.fees]):null;
      rows.push({direction,skill:cmd?.skillId,group,path,p,rank:order,target:cmd?.targetId??cmd?.targetIds?.[0],leaf,
        match:!task.pcr&&equal(leaf,canonical(g,id,r,task.choice)),family:cmd?.type??r.type});
      if(bounded){
        const row=rows.pop(),key=JSON.stringify(leaf);
        if(!byLeaf.has(key)||byLeaf.get(key).p<p)byLeaf.set(key,row);
      }else if(actions){
        enumerated++;
        const key=JSON.stringify(leaf,(_,v)=>v&&typeof v==='object'&&!Array.isArray(v)
          ?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
        const bucket=buckets.get(key)??[];
        if(bucket.some(other=>equal(other,leaf)))rows.pop();
        else{bucket.push(leaf);buckets.set(key,bucket);}
      }else assert(rows.length<=4096);
    }));
    if(bounded&&byLeaf.size>=task.pcr.cap){
      const floor=[...byLeaf.values()].sort((a,b)=>b.p-a.p)[task.pcr.cap-1].p;
      for(let i=stack.length-1;i>=0;i--)if(stack[i].bound<=floor)stack.splice(i,1);
    }
  }
  if(bounded)rows.push(...byLeaf.values());
  const unique=actions?rows:rows.filter((x,i)=>rows.findIndex(y=>equal(y.leaf,x.leaf))===i);
  // Merge only attack classes. Reference labels never determine which card is played.
  const groups=new Map(),distinct=[];
  for(const x of unique){
    if(!x.group||unique.length<=12){distinct.push(x);continue;}
    const old=groups.get(x.group);
    const keep=!old||old.p<x.p?x:old;
    keep.match=!!(old?.match||x.match);
    groups.set(x.group,keep);
  }
  distinct.push(...groups.values());
  assert(task.pcr||distinct.some(a=>a.match),'missing reference');
  const kept=task.pcr?trim(distinct,task.pcr.cap):online?trim(distinct,12):distinct;
  return {arms:kept.map((a,id)=>({...a,id})),size:enumerated||rows.length,folded:0};
}

function table(a,worlds){
  const rows=worlds.map(w=>w.list[a.id]);
  const values=rows.map(x=>x.w/x.n);
  assert(values.every(Number.isFinite));
  return {id:a.id,family:a.family,match:a.match,...estimate(values),values,
    n:sum(rows.map(x=>x.n)),min:Math.min(...rows.map(x=>x.n)),
    initial:estimate(rows.map(x=>x.first.q)).q,
    firstDepth:rows.map(x=>x.first.turn),firstLoss:sum(rows.map(x=>x.first.loss)),
    poison:sum(rows.map(x=>x.first.poisonRebounds)),duel:sum(rows.map(x=>x.first.deathMatch)),
    events:Object.fromEntries(['poisonRebounds','deathMatch','refill','mirrorRebounds'].map(key=>
      [key,rows.filter(x=>x[key]).length])),
    maxDepth:Math.max(...rows.map(x=>x.deep)),line:rows.reduce((x,y)=>x.deep>=y.deep?x:y).line};
}
function compare(rows){
  const top=rows[0];
  return rows.map(({values,...row})=>({...row,vsBest:estimate(values.map((q,i)=>q-top.values[i]))}));
}

export async function experiment({online=false,verify,fresh=false,task,k,steps,gid,arm,variant,query,stats,phase,profile}){
  const wave=variant==='v5-wave',legacy=variant!=='v5'&&variant!=='v5-wave';
  const started=performance.now();
  let root,team,rootSeat;
  const worlds=[],hist=[],rounds=[];
  const startGuard={...guardStats};
  stats.hits=0;
  phase('preflight');
  for(let i=0;i<k;i++){
    const w=await prepare(task,(task.pcr?.world??7154)+i,true,i?null:async(g,id,r)=>{
      rootSeat=id;team=g.player(id).team;
      root=await pool(g,id,r,query,task,online);
      if(task.pcr)stats.maxRootPaths=Math.max(stats.maxRootPaths??0,root.size);
    },verify,stats);
    w.list=root.arms.map(()=>({w:0,n:0,deep:-1}));

    worlds.push(w);
  }
  stats.preflightMs=performance.now()-started;
  stats.reused=stats.skipped=stats.overflow=0;
  if(!steps)return root;
  const free=[],side=sign(team);
  async function simulate(w,a,play=false){
    const record=w.list[a.id],path=[],pv=[],seen=new Map();
    let cursor=record,turn=0,expanded=null,first=true,trace,game,red;
    // A clean action boundary has no suspended resolution. Reuse only if
    // every PUCT reservation follows the stored prefix, otherwise replay.
    const cache=!fresh&&!play&&record.clean;
    if(cache){
      for(const step of cache.prefix){
        const e=step.tree?select(step.menu,false,step.c):step.edge;
        if(step.tree)path.push(e);
        if(e!==step.edge||step.tree&&!e.n){
          for(const x of path)x.busy--;
          path.length=0;cursor=record;break;
        }
        cursor=e;
      }
    }
    const skip=cache&&cursor===cache.cursor;
    const prefix=[];
    if(skip){stats.skipped++;first=false;pv.push(...cache.pv);for(const [k,v] of cache.seen)seen.set(k,v);}
    let scratchGame;
    try{
      game=await resume(skip?cache.view:w.view,{turns:64,validated:w.validated,
        restore(cfg,state){
          if(fresh)free.length=0;
          if(free.length)stats.reused++;
          scratchGame=scratch(cfg,state,free);
          if(verify)assert.deepEqual(captureSnapshot(scratchGame),captureSnapshot(scratch(cfg,state,[])));
          return scratchGame;
        },
        onRestore(ms){stats.restoreMs+=ms;},onTurn(g,n){turn=n+(skip?1:0);},
        sample(g,id,request){
          const t=performance.now();
          if(skip){
            g.random=cache.rng.clone();g.publicFaceMemory.hands=structuredClone(cache.hands);
            trace=observe(g,rootSeat);Object.assign(trace,structuredClone(cache.trace));
          }else w.sample(g,id,request);
          stats.sampleMs+=performance.now()-t;
          g.automaticDecision=()=>{stats.fallback++;throw Error('fallback');};
          if(!skip)trace=observe(g,id);
          game=g;
        },
        async decide(g,id,r){
          let depth=0;
          if(!play&&!g.turn.state?.completed&&!g.turn.state?.activationDone&&!record.clean&&turn===1&&r.type==='action'&&
             !g.activeTrigger&&!g.pendingDamageSequences.length&&!g.field.length){
            const fields=Object.fromEntries(Object.entries(trace).filter(([,v])=>typeof v!=='function'));
            record.clean={prefix:[...prefix],cursor,pv:[...pv],seen:[...seen],trace:structuredClone(fields),
              rng:g.random.clone(),hands:structuredClone(g.publicFaceMemory.hands),
              view:{cfg:task.cfg,state:captureSnapshot(g),seat:id,request:r}};
          }
          if(!first&&r.type==='overflow'){
            stats.overflow++;
            const cost=xs=>xs.reduce((v,i)=>{
              const c=g.player(id).hand[i];
              return v+(c.name==='holyLight'?1000:c.type==='attack'?1:0);
            },0);
            const cmd=decisionCandidates(g,r).reduce((a,b)=>cost(a)<=cost(b)?a:b);
            trace.decision(g,id,r,cmd,false);
            return cmd;
          }
          if(play&&turn>=4&&r.type==='action')throw stop;
          const boundary=!play&&!first&&expanded!==null&&turn>expanded&&r.type==='action';
          if(boundary){
            if(!cursor.value){
              const menu=v3ActivationMenu(g,id);
              const player=g.player(id),seats=Array.from({length:6},(_,i)=>g.player((id+i)%6));
              const ctx={game:g,playerId:id,request:{...r,stage:'direction',
                previewOnly:!!(menu.routes.length||menu.skip&&!menu.direct)},candidates:[],
                v3:{hero:player.hero.id,form:player.hero.state.form??null,ordinary:[],actionFamily:[],
                  roster:seats.map(p=>p.hero.id),teams:seats.map(p=>p.team===player.team?0:1)}};
              if(verify)await resolveDecision(g,id,r,async full=>{
                ctx.full=full;cursor.value=query(ctx,'value');throw stopCheck;
              },opts).catch(e=>{if(e!==stopCheck)throw e;});
              else cursor.value=query(ctx,'value');
            }
            red=sign(g.player(id).team)*(await cursor.value)[1];throw stop;
          }
          const cmd=await resolveDecision(g,id,r,async ctx=>{
            if(first)return a.path[depth++];
            const stage=ctx.request.stage??ctx.request.type;
            const actor=g.player(id).team;
            if(ctx.candidates.length===1)return 0;
            const key=turn+'/'+id;
            const trigger=triggers.has(stage)&&(seen.get(key)??0)<2;
            if(trigger)seen.set(key,(seen.get(key)??0)+1);
            const tree=strategic.has(stage)||trigger;
            const dir=stage==='direction',c=dir?1:1.25;
            if(!cursor.output)cursor.output=query(ctx,legacy&&tree?'both':'policy');
            else stats.hits++;
            const [z,v]=await cursor.output;
            assert.equal(z.length,ctx.candidates.length);
            cursor.menu??=node(id,actor,stage,z,v??0,dir?1:1.4,dir ? .02 : .1);
            const n=cursor.menu;n.parentMean=!legacy;
            assert(n.stage===stage&&n.seat===id);
            const greedy=()=>n.edges.reduce((a,b)=>a.p>=b.p?a:b);
            let e;
            if(!play&&tree&&(expanded===null||expanded===turn)){
              if(expanded===null)e=select(n,false,c);
              else {e=greedy();e.busy++;}
              path.push(e);
              if(!e.n)expanded=turn;
            }else e=play?best(n.edges):greedy();
            if(!record.clean)prefix.push({menu:n,tree,edge:e,c});
            pv.push([turn,id,stage,e.i]);
            cursor=e;
            return e.i;
          },opts);
          if(first){
            assert(depth===a.path.length&&equal(canonical(g,id,r,cmd),a.leaf));
          }
          trace.decision(g,id,r,cmd,first);first=false;
          return cmd;
        }});
      assert(game.winner);
      red=sign(game.winner);
    }catch(e){if(e!==stop)throw e;}
    assert(!first);
    if(game.inabilityArchives.length)countSimulation(game,stats,task.cfg.seed,task.pcr?.world);
    const result=metrics(trace,game,gid,turn,{},side*red);
    free.push(scratchGame);
    if(play)return result;
    assert(game.winner||turn>expanded);
    return ()=>{
      backup(path,red);
      (record.depths??=[]).push(turn);record.n++;record.w+=side*red;
      record.first??=result;
      for(const key of ['poisonRebounds','deathMatch','refill','mirrorRebounds'])record[key]||=result[key];
      record.poisonVisits=(record.poisonVisits??0)+Number(result.poisonRebounds>0);
      if(turn>record.deep){record.deep=turn;record.line=pv;}
      hist[turn]=(hist[turn]??0)+1;
      return red;
    };
  }
  let active=root.arms,top,conditional;
  for(const [n,m] of schedule(active.length,steps,task.pcr?.min??minFirst(active.length,steps))){
    phase('sh-'+n);
    assert.equal(active.length,n);
    const jobs=active.flatMap(a=>worlds.map(w=>[w,a]));
    let next=0;
    async function worker(){
      while(next<jobs.length){
        const [w,a]=jobs[next++];
        for(let i=0;i<m;i++){
          const commit=await simulate(w,a);
          commit();
        }
      }
    }
    if(wave){
      for(let i=0;i<m;i++)for(let j=0;j<jobs.length;j+=64){
        const commits=await Promise.all(jobs.slice(j,j+64).map(([w,a])=>simulate(w,a)));
        commits.forEach(f=>f());
      }
    }else await Promise.all(Array.from({length:Math.min(64,jobs.length)},worker));
    const rows=active.map(a=>table(a,worlds)).sort(rank);
    if(!rounds.length){
      const ref=rows.find(x=>x.match),alt=rows.find(x=>!x.match);
      if(ref&&alt){
        const subset=worlds.filter(w=>w.list[ref.id].first.poisonRebounds);
        const pair=subset.map(w=>[w.list[ref.id].first.q,w.list[alt.id].first.q]);
        conditional={visits:sum(worlds.map(w=>w.list[ref.id].poisonVisits)),total:k*m,
          n:pair.length,ref:pair.length?estimate(pair.map(x=>x[0])).q:null,
          alt:pair.length?estimate(pair.map(x=>x[1])).q:null};
      }
    }
    rounds.push({m,arms:compare(rows)});
    active=rows.slice(0,Math.ceil(n/2)).map(r=>root.arms[r.id]);
  }
  top=active[0];
  assert(sum(Array.from(hist,x=>x??0))===steps*k);
  for(const w of worlds)assert(sum(w.list.map(x=>x.n))===steps);
  if(task.captureRoots)task.captureRoots(root.arms.map(a=>{
    const {n,q}=table(a,worlds);
    return {...a,n,q};
  }),top.id);
  if(task.pcr&&task.record){
    const arms=root.arms.map(({id,path,p})=>{
      const {n,q}=table(root.arms[id],worlds);
      return {id,path,p,n,q};
    });
    return {arms,path:top.path,leaf:top.leaf,rounds:rounds.map(r=>r.arms.map(({id,n,q})=>[id,n,q]))};
  }
  if(task.pcr)return {path:top.path,leaf:top.leaf,rounds:rounds.map(r=>r.arms.map(({id,n,q})=>[id,n,q]))};
  stats.guard=Object.fromEntries(Object.keys(guardStats).map(key=>[key,guardStats[key]-startGuard[key]]));
  const elapsed=performance.now()-started,measured={...stats};
  await profile();
  phase('h4');
  const scores=await Promise.all(worlds.map(w=>simulate(w,top,true)));
  const counts=Object.fromEntries(['chain','win','loss','fiveLoss','net','offer','accept','refuse','poisonRebounds','deathMatch'].map(key=>[key,sum(scores.map(r=>r[key]))]));
  const visited=root.arms.some(a=>a.match)?k:0;
  const winnerDepths=worlds.flatMap(w=>w.list[top.id].depths);
  return {online,winnerDepths,gid,k,arm,variant,steps,elapsed,profile:measured,stats,counts,rounds,conditional,top:top.id,hit:top.match,
    roots:root.arms.length,raw:root.size,folded:root.folded,visited,early:null,nested:!!task.entry,hist:Array.from(hist,x=>x??0)};
}

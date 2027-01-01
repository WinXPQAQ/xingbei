import {forfeitStats} from './forfeits.mjs';
// Synthetic only. Recreate suspended requests from a turn boundary and a
// checked command prefix. No replay records, prompts or reference labels.
import assert from 'node:assert/strict';
import {Game} from '../../../src/engine.js';
import {roster} from '../rosters.mjs';
import {captureSnapshot} from '../snapshot.mjs';
import {resolveDecision} from '../../decision-runner.mjs';
import {DECISION_MODE_V3} from '../../decision-space.mjs';
import {experiment} from './atomic.mjs';
import {resume} from './resume.mjs';
import {canonical} from './canonical.mjs';

export function turnEntry(g){
  const triggerOrder=[];
  for(const refs of g.triggers.groups.values()){
    const source=refs[0]?.entry;
    const card=source?.card??source?.sourceCard;
    if(card)triggerOrder.push(card.id);
  }
  return {begin:true,state:captureSnapshot(g),rng:g.random.clone(),prefix:[],triggerOrder};
}

export async function play(seed,query,stats,phase,trace,duel,ask,heroIds=roster(seed),record=null,traceMode="off"){
  const training=record?{before:[],steps:[]}:null;
  const score=g=>Math.max(0,g.teams.red.morale)-Math.max(0,g.teams.blue.morale);
  Object.assign(stats,forfeitStats());
  const cfg={seed,heroIds};
  const live=new Game(cfg);
  const rival=duel&&(await import('./duel.mjs')).opponent(live,cfg,duel,ask);
  live.setup();
  const log=traceMode==="off"?null:(await import("./decision-trace.mjs")).recorder(live,cfg,traceMode);
  live.current=seed%6;
  live.automaticDecision=()=>{stats.fallback++;throw Error('fallback');};
  let turns=0,decisions=0,own=0,deep=0,entry,random=seed>>>0;
  const totals={hits:0,overflow:0,skipped:0,reused:0,preflightMs:0};
  await resume({live},{turns:500,onTurn(g){
    rival?.turn();
    turns++;
    if(training)training.before.push(score(g));
    entry=turnEntry(g);
  },async decide(g,seat,request){
    let choice;
    const capture=log?.begin(turns,seat,request,!!rival&&!rival.ours(seat));
    if(rival&&!rival.ours(seat)){
      decisions++;
      choice=await resolveDecision(g,seat,request,log?async x=>log.pick(x,await rival.pick(x)):x=>rival.pick(x),
        {hierarchical:true,mode:DECISION_MODE_V3,macroV3:true});
    }else{
      random=(Math.imul(1664525,random)+1013904223)>>>0;
      own++;
      const ladder=!!rival&&!record;
      const heavy=ladder||random<0x40000000;
      deep+=Number(heavy);
      const pcr={cap:heavy?12:6,min:heavy?2:1,world:7154+4*decisions++};
      const task={cfg,state:captureSnapshot(g),seat,request,entry,pcr,record:!!record};
      if(capture)task.captureRoots=log.roots;
      const skill=/^[a-zA-Z0-9_-]+$/.test(request.skillId??'')?' '+request.skillId:'';
      const mark=x=>phase('pcr-'+decisions+'-'+request.type+'-'+x+skill);
      const top=await experiment({task,k:ladder?6:heavy?4:1,steps:ladder?48:heavy?40:16,gid:'PCR',
        arm:'C2',variant:'v5-old-fpu',query,stats,phase:mark});
      for(const key of Object.keys(totals))totals[key]+=stats[key];
      let i=0;
      const frames=training?[]:null;
      choice=await resolveDecision(g,seat,request,async x=>{
        if(record&&x.candidates.length>1&&(heavy||!frames.length))
          frames.push({depth:i,obs:record(x)});
        const index=top.path[i++];
        if(log)log.pick(x,index);
        return rival?rival.pick(x,index):index;
      },
        {hierarchical:true,mode:DECISION_MODE_V3,macroV3:false});
      assert.equal(i,top.path.length);
      assert.deepEqual(canonical(g,seat,request,choice),top.leaf);
      if(frames?.length)training.steps.push({step:decisions,turn:turns,team:g.player(seat).team,
        score:score(g),heavy,topPath:top.path,arms:heavy?top.arms:undefined,frames});
      rival?.paid(choice);
      trace?.push({step:decisions,turns,seat,type:request.type,path:top.path,rounds:top.rounds,views:stats.views,batches:stats.batches});
    }
    // The engine can mutate hand-backed menus as soon as this choice returns.
    log?.finish(choice);
    const frozen={...request};
    for(const key of ['cards','revealedCards','counterTargets'])
      if(request[key])frozen[key]=request[key].map(({id})=>({id}));
    if(request.choices)frozen.choices=request.choices.map(c=>({value:structuredClone(c.value)}));
    entry.prefix.push({seat,request:frozen,choice:structuredClone(choice)});
    return choice;
  }});
  stats.liveForfeit=stats.forfeit=live.inabilityArchives.length;
  if(stats.liveForfeit)throw Error('liveForfeit '+stats.liveForfeit);
  assert(live.winner);
  const enemy=live.winner==='red'?'blue':'red';
  const cups=live.teams[live.winner].cups>=5;
  assert(cups||live.teams[enemy].morale<=0);
  Object.assign(stats,totals);
  if(training)training.before.push(score(live));
  return {...rival?.end(),...(log?{decisionTrace:log.close()}:{}),training:training??undefined,trace,seed,turns,decisions,deep,simulations:rival&&!record?deep*288:deep*160+(own-deep)*16,
    winner:live.winner,reason:cups?'cups':'morale',stats,profile:{...stats}};
}

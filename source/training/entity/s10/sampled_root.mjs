import {captureSnapshot} from '../snapshot.mjs';
import {sampleCovered} from './covered.mjs';
import {resume} from './resume.mjs';
import assert from 'node:assert/strict';
const stop=Symbol();
const zones=g=>[g.deck,g.discard,...g.players.flatMap(p=>[p.hand,p.covered])];
function patch(g){
  const cards=zones(g).map(a=>a.map(c=>[c.id,c.location,c.coveredVisibility,c.discardVisibility,c.lastHolderId,c.publicIdentity]));
  const rng=g.random.clone();
  return game=>{
    const dest=zones(game);
    // Restore an already validated deal, without replacing live card identities
    // held by a suspended resolution or emitting any new gameplay event.
    cards.forEach((a,i)=>{
      const row=dest[i];
      row.length=a.length;
      for(let j=0;j<a.length;j++){
        const [id,loc,cv,dv,last,pub]=a[j],c=game.cards.get(id);
        row[j]=c;
        c.setLocation(loc);
        c.coveredVisibility=cv;c.discardVisibility=dv;c.lastHolderId=last;c.publicIdentity=pub;
      }
    });
    game.random=rng.clone();
  };
}
export async function prepare(task,seed,cache,visit,verify=true,stats){
  let snap,apply,rng;
  try{
    await resume(task,{turns:1,sample(g,id,request){
      sampleCovered(g,id,seed,false,request,stats);
      g.assertCardLocations();
      snap=captureSnapshot(g);
      rng=g.random.clone();
      apply=patch(g);
    },async decide(g,id,r){
      if(visit)await visit(g,id,r);
      throw stop;
    }});
  }catch(e){if(e!==stop)throw e;}
  assert(snap);
  const direct=!task.entry;
  const view=cache&&direct?{...task,state:snap,pre:null}:task;
  const sample=cache?apply:(g,id,request)=>sampleCovered(g,id,seed,false,request,stats);
  if(cache&&verify){
    try{
      await resume(view,{turns:1,validated:true,sample(g,id,request){
        sample(g,id,request);
        g.assertCardLocations();
        assert.deepEqual(captureSnapshot(g),snap);
        assert.equal(g.random.clone()(),rng());
        throw stop;
      }});
    }catch(e){if(e!==stop)throw e;}
  }
  return {view,sample,seed,validated:cache};
}

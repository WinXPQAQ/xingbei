import {createHash} from 'node:crypto';
import {createEntityEncoder} from '../observation.mjs';
import {macro,counters} from '../macro-solvers.mjs';
import {PublicFaceMemory} from '../../public-hand-memory.mjs';
import {captureSnapshot} from '../snapshot.mjs';

export function opponent(game,cfg,{team,flags},ask){
  game.publicFaceMemory=new PublicFaceMemory();
  const encode=createEntityEncoder(flags),prefix=[],macros=counters();
  const style={turns:0,spell:0,focus:0,hits:0,refines:0,gems:0,crystals:0,threat:0};
  const enemy=team==='red'?'blue':'red';
  let snapshot,publicFaceMemory,deck,canSearch,initial,last;
  const record=game.recordPublicAction;
  game.recordPublicAction=function(e){
    if(e.type==='damage'&&e.amount>0&&e.sourceId!=null&&e.targetId!=null&&
      this.player(e.sourceId).team===team&&this.player(e.targetId).team===enemy){
      if(e.result==='spell')style.spell+=e.amount;
      style.hits++;
      if(last&&last.src!==e.sourceId&&last.dst===e.targetId)style.focus++;
      last={src:e.sourceId,dst:e.targetId};
    }
    return record.call(this,e);
  };
  return {
    turn(){
      snapshot=captureSnapshot(game);
      initial??=createHash('sha256').update(JSON.stringify(snapshot)).digest('hex').slice(0,16);
      publicFaceMemory=game.publicFaceMemory.toJSON();
      prefix.length=0;deck=game.deck.length;canSearch=true;
      if(game.player(game.current).team===team){
        style.turns++;
        if(game.teams[enemy].cups===4)style.threat++;
      }
    },
    ours:id=>game.player(id).team===team,
    async pick(input,pathIndex){
      const {playerId:seat,request,candidates}=input;
      if(game.deck.length>deck)canSearch=false;
      deck=game.deck.length;
      let index=pathIndex??(candidates.length===1?0:macro(input,macros));
      if(index==null){
        const obs=encode(input);
        obs.v3=input.v3;
        index=await ask({obs,ctx:{seat,canSearch,snapshot,publicFaceMemory,prefix,
          startConfig:{...cfg,start:cfg.seed%6,heroRules:true,ruleVariant:'standard'},
          requestType:request.type,stage:request.stage,optional:request.optional}});
      }
      prefix.push({playerId:seat,type:request.type,stage:request.stage,index});
      return index;
    },
    paid(c){
      if(c?.type==='refine'){
        style.refines++;
        style.gems+=c.stones.gem;
        style.crystals+=c.stones.crystal;
      }
    },
    end:()=>({team,initial,style,macros})
  };
}

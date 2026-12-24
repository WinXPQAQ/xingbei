import {subchoiceGate} from './branch.mjs';
import {createEntityEncoder} from './observation.mjs';
import {createInterface} from 'node:readline';

import {driveGame} from '../driver.mjs';
const lines=createInterface({input:process.stdin})[Symbol.asyncIterator]();
const read=async()=>JSON.parse((await lines.next()).value);
const send=o=>console.log(JSON.stringify(o));
const enc=createEntityEncoder({tacticalV34:true,cardCountV36:true});
const expanded=createEntityEncoder({tacticalV34:true,cardCountV36:true,tacticalV38:true,refineV41:true});
async function play(cfg){
  const startConfig=cfg.startConfig??{seed:cfg.seed,heroIds:cfg.heroIds,start:cfg.start,heroRules:true,ruleVariant:'standard'};
  let diagTurn=0;let snapshot,prefix,deck,canSearch;
  function onTurn(game){
    diagTurn++;snapshot=JSON.parse(JSON.stringify({
      players:game.players.map(p=>p.toJSON()),cards:[...game.cards.values()].map(c=>c.toJSON()),
      ...Object.fromEntries(['deck','discard','field','outside'].map(k=>[k,game[k].map(c=>c.id)])),
      current:game.current,winner:game.winner,teams:game.teams,turn:game.turn.state,
      extraTurns:game.turn.extraTurns??[],followupTurns:game.turn.followupTurns??[],
      resumePlayerId:game.turn.resumePlayerId??null,publicHistory:game.publicHistory}));
    prefix=[]; deck=game.deck.length; canSearch=true;
  }
  const r=await driveGame({...cfg,decisionMode:'hierarchical-v3',enablePublicFaceMemory:true},async input=>{
    const {game,playerId:seat,request,candidates}=input;
    if(game.deck.length>deck)canSearch=false;
    deck=game.deck.length;
    const step={playerId:seat,type:request.type};
    if(request.stage!=null)step.stage=request.stage;
    let index=0;
    if(candidates.length>1){
      const candidate=cfg.candidateSeats.includes(seat);
      const observation=(candidate || cfg.teacher ? expanded : enc)(input);observation.v3=input.v3;
      const ctx={diagTurn,diagHero:game.player(seat).hero.id,seat,skillId:request.skillId ?? null,subGate:subchoiceGate(request,candidates.length),canSearch,snapshot,startConfig,prefix,requestType:request.type,stage:request.stage,optional:request.optional};
      const labels=candidates.map(c=>c?.direction??c?.type??c?.key??'?');
      send({ctx,labels,observation,candidate}); index=await read();
    }
    prefix.push({...step,index});return index;
  },null,onTurn);
  send({winner:r.winner,terminated:r.terminated,turns:r.turns,behavior:r.heroBehavior,forfeits:r.inabilityForfeits});
}
await play(await read());

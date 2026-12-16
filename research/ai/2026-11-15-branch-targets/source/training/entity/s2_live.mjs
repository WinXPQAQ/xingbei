import {createEntityEncoder} from './observation.mjs';
import {createInterface} from 'node:readline';
import {readFileSync} from 'node:fs';
import {driveGame} from '../driver.mjs';
const lines=createInterface({input:process.stdin})[Symbol.asyncIterator]();
const read=async()=>JSON.parse((await lines.next()).value);
const send=o=>console.log(JSON.stringify(o));
const enc=createEntityEncoder({tacticalV34:true,cardCountV36:true});
async function play(cfg,historical=false){
  const startConfig=cfg.startConfig??{seed:cfg.seed,heroIds:cfg.heroIds,start:cfg.start,heroRules:true,ruleVariant:'standard'};
  let snapshot,prefix,deck,canSearch;
  function onTurn(game){
    snapshot=JSON.parse(JSON.stringify({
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
      const observation=enc(input);observation.v3=input.v3;
      const ctx={seat,canSearch,snapshot,startConfig,prefix,requestType:request.type,stage:request.stage,optional:request.optional};
      const labels=candidates.map(c=>c?.direction??c?.type??c?.key??'?');
      if(historical){
        if(request.type==='action' && request.stage==='direction' && canSearch)send({id:cfg.id,ctx,labels,observation});
        throw Error('end probe');
      }
      send({ctx,labels,observation}); index=await read();
    }
    prefix.push({...step,index});return index;
  },null,onTurn);
  send({winner:r.winner,terminated:r.terminated,turns:r.turns});
}
if(process.argv[2]){
  for(const line of readFileSync(process.argv[2],'utf8').trim().split('\n')){
    const {config,state,gameId,sequence}=JSON.parse(line);
    if(!Object.values(state.teams).some(t=>t.morale<=2||t.cups>=4))continue;
    try{await play({id:gameId.slice(0,8)+'-'+sequence,seed:config.seed,heroIds:config.heroIds,startConfig:config,startState:state},true)}
    catch(e){if(e.message!=='end probe')console.error(e.message)}
  }
}else await play(await read());

import {heroEnergyNeeds} from './observation.mjs';
import {solve} from './macro-v3.mjs';
export function project({game,playerId:id,request:r,candidates:c}){
  const actor=game.player(id),{hero,team}=actor,s=hero.state,skill=r.skillId??c[0]?.skillId;
  const players=game.players.map(q=>({id:q.id,enemy:q.team!==team,room:q.handLimit-q.hand.length,healing:q.healing}));
  const {targetId,transferTargetId,actual,amount,skillId}=r.context??{};
  const needs=r.stage==='fees'?heroEnergyNeeds(actor):{};
  return {players,p:players[id],h:hero.id,kind:r.type,stage:r.stage,skill,c,
    ctx:{targetId,transferTargetId,actual,amount,skillId},optional:r.optional,count:r.count,
    last:(r.remainingMax??r.remainingCount??1)===1,
    saveGem:r.stage==='fees'&&!game.players.some(q=>q.team!==team?
      ['adventurer','trickAdventurer'].includes(q.hero.id):['trickAdventurer','delinquentGirl'].includes(q.hero.id)),
    gem:needs.needsGem,mixed:needs.needsGem&&needs.acceptsCrystal,
    energy:actor.energy.gem+actor.energy.crystal,blue:s.blueSoul,rebirth:s.rebirth,cannon:s.cannon,
    shortFaith:skill==='autoFillReward'&&s.faith<hero.cannonCost(game,actor),
    souls:actor.covered.filter(x=>x.location.pile==='swordSoul').map(x=>x.id),
    hand:actor.hand.map(x=>({attack:x.type==='attack',keep:x.name==='holyLight'?5:x.type==='attack'?2:1})),
    morale:game.teams[team].morale,enemyMorale:game.teams[team==='red'?'blue':'red'].morale,
    cupWin:game.ruleVariant!=='morale-only-v1'&&game.teams[team].cups>=4,
    shelter:game.players.some(q=>q.team!==team?
      (['cardinal','lawgiver'].includes(q.hero.id)&&q.hero.state.relics>0)||(q.hero.id==='templar'&&q.hero.state.form):
      q.hero.id==='butterflyDancer'&&q.hero.state.witherProtection)};
}
export function macro(input,stats){
  const result=solve(project(input));
  if(!result)return null;
  const {i,key}=result;
  if(!Number.isInteger(i)||i<0||i>=input.candidates.length){stats.fallback++;throw Error('invalid '+key);}
  stats[key]=(stats[key]??0)+1;
  stats.steps++;
  return i;
}
export const counters=()=>({steps:0,fallback:0});

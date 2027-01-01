import {teacherIndex} from '../teacher.mjs';
import {heroEnergyNeeds} from './observation.mjs';
function teacher(input){
  try {return teacherIndex(input,'handwritten-v3');}
  catch(e){if(!/cannot complete|unrepresented/.test(e.message))throw e;return -1;}
}
export function macro(input,stats) {
  const {game,request:r,playerId:id,candidates:c,decisionScope:scope={}}=input;
  const p=game.player(id), h=p.hero.id, skill=r.skillId??c[0]?.skillId;
  function best(score) {
    const a=c.map(score), m=Math.max(...a);
    return Number.isFinite(m)?a.indexOf(m):-1;
  }
  let i=null;
  if(r.stage==='fees' && c.every(x=>x.type==='refine')){
    if(h==='sage') i=best(({stones:s})=>4*s.gem-s.crystal);
    else if(h==='swordEmperor') i=best(({stones:s})=>4*s.crystal+s.gem);
    else if(stats.tree)i=teacher(input);
    else {
      const needs=heroEnergyNeeds(p);
      i=best(({stones:s})=>needs.needsGem ? 4*s.gem+(needs.acceptsCrystal?1:-1)*s.crystal : 4*s.crystal+s.gem);
    }
  } else if (r.type==='healing'){
    const ctx=r.context;
    if(h==='sage' && ['arcaneCodex','holyCodex'].includes(ctx?.skillId) && ctx.amount>3 &&
       game.teams[p.team].morale>Math.max(0,p.hand.length+4-p.handLimit))
      i=best(x=>ctx.amount-x>3?x:-Infinity);
    else i=teacher(input);
  } else if(r.type==='overflow') i=teacher(input);
  else if(h==='sage' && r.stage==='costCards' && ['arcaneCodex','holyCodex'].includes(skill)){
    if(!scope.counted){
      stats.codex++;
      if(Math.max(...r.remainingCounts)+r.selectedIndices.length>=5)stats.possible++;
      scope.counted=true;
    }
    i=best(x=>x.complete?(x.cardIds.length>=5?10:-1):0);
  } else if(h==='swordEmperor' && skill==='swordQiSlash'){
    if(r.type==='numberChoice' && c.every(Number.isInteger)){
      stats.slash++;
      const enemies=game.players.filter(q=>q.team!==p.team && q.id!==r.context?.targetId);
      i=best(x=>enemies.some(q=>q.healing<x||q.hand.length+x>q.handLimit)?x:-x);
    } else if(r.type==='playerChoice') i=best(x=>{
      const q=game.player(x);return q.team===p.team?-Infinity:q.hand.length-q.handLimit-q.healing;
    });
  } else if(h==='swordEmperor' && r.type==='action' && r.stage==='coveredCards' && ['angelSoul','demonSoul'].includes(skill)){
    const e=p.energy.gem+p.energy.crystal;
    // Direction has already committed the soul. All swordSoul fees are equivalent.
    if(e>0 && e%2===Number(skill==='angelSoul')){
      i=c.findIndex(x=>x.skillId===skill && p.covered.some(card=>
        card.location.pile==='swordSoul' && card.id===x.declaration?.fee?.cardId));
      if(i>=0)stats[skill]++;
    }
  } else if(h==='swordEmperor' && skill==='unyielding' && !p.hand.some(x=>x.type==='attack'))i=c.indexOf(false);
  if(i===null)return null;
  if(!Number.isInteger(i)||i<0||i>=c.length){stats.fallback++;return null;}
  stats.steps++;
  return i;
}
export const counters=()=>({slash:0,angelSoul:0,demonSoul:0,steps:0,fallback:0,codex:0,possible:0});

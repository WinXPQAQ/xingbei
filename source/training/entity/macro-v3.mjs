// Engine-free. All indices refer to the current legal menu only.
export const version='macro-v3';
export function solve(v) {
  const {c,h,kind,stage,skill,players,p,ctx,hand}=v;
  const hit=(key,i)=>i<0?null:{key,i};
  const best=(key,score)=>{
    const a=c.map(score),m=Math.max(...a);
    return Number.isFinite(m)?hit(key,a.indexOf(m)):null;
  };
  if(stage==='direction'){
    // Spell summaries do not certify a committed target or absence of protection.
    if(p.room>=3 && (v.cupWin || (v.enemyMorale===1&&!v.shelter)))
      return hit('instant',c.findIndex(x=>x.direction==='synthesize'));
    return null;
  }
  if(stage==='fees' && v.saveGem && c.length>1 && c.every(x=>x.type==='synthesize'&&Number.isInteger(x.gemCount)))
    return best('synthFees',x=>-x.gemCount);
  if(stage==='fees' && c.every(x=>x.type==='refine')){
    if(['apprenticeProducer','elementalist','assassin'].includes(h)||v.mixed)return null;
    return best('fees',({stones:s})=>v.gem?4*s.gem-s.crystal:4*s.crystal+s.gem);
  }
  if(kind==='healing' && c.every(Number.isInteger)){
    if(h==='sage'&&['holyCodex','arcaneCodex'].includes(ctx.skillId)&&ctx.amount>3&&v.morale>Math.max(0,4-p.room))
      return best('codexHeal',x=>ctx.amount-x>3?x:-Infinity);
    return best('heal',x=>x);
  }
  const discard=a=>a?.length===1 && hand[a[0]] ? -hand[a[0]].keep:-Infinity;
  if(kind==='overflow')return best('overflow',a=>Array.isArray(a)&&a.length?
    a.reduce((sum,k)=>sum-(hand[k]?.keep??Infinity),0):-Infinity);
  if(kind==='cardChoice'&&v.optional&&v.count===1&&c.includes(null)&&
    ['royalPressure','trickTreatCost','jealousResponse','blackHoleResponse'].includes(skill)){
    if(v.morale<=2-p.room-(skill==='royalPressure'?0:p.healing))return best('urgent',discard);
  }
  if(h==='sage'&&stage==='costCards'&&['holyCodex','arcaneCodex'].includes(skill))
    return best('codex',x=>x.complete?(x.cardIds.length>=5?10:-1):0);
  if(h==='swordEmperor'){
    if(skill==='swordQiSlash'){
      if(kind==='numberChoice'&&c.every(Number.isInteger))
        return best('slash',x=>players.some(q=>q.enemy&&q.id!==ctx.targetId&&(q.healing<x||q.room<x))?x:-x);
      if(kind==='playerChoice'&&v.last)
        return best('slashTarget',id=>players[id]?.enemy?-players[id].room-players[id].healing:-Infinity);
    }
    if(stage==='coveredCards'&&['angelSoul','demonSoul'].includes(skill)&&v.energy>0&&v.energy%2===Number(skill==='angelSoul'))
      return hit(skill,c.findIndex(x=>x.skillId===skill&&v.souls.includes(x.declaration?.fee?.cardId)));
    if(skill==='unyielding'&&!hand.some(x=>x.attack))return hit('noAttack',c.indexOf(false));
  }
  if(skill==='soulTransfer'&&kind==='numberChoice'&&c.includes(0)){
    const n=Math.min(ctx.actual-players[ctx.targetId]?.room,players[ctx.transferTargetId]?.room,v.blue);
    return best(skill,x=>x<=Math.max(0,n)?x:-Infinity);
  }
  if(skill==='trickFill'&&v.cannon===0)return hit(skill,c.indexOf('crystal'));
  if(skill==='autoFillReward'&&v.cannon>0&&v.shortFaith&&(p.healing||p.room>0))return hit(skill,c.indexOf('faith'));
  if(c.every(x=>x?.type==='activate'&&x.skillId===skill&&Number.isInteger(x.count))){
    if(skill==='holyContract'&&c.every(x=>x.targetId!=null&&x.targetId===c[0].targetId))
      return best(skill,x=>4*x.gain-x.count);
    if(['hopeFugue','preaching','stealth','witchWrath'].includes(skill)){
      const room=p.room+(skill==='witchWrath'?v.rebirth-2:skill==='stealth'?-1:0);
      return best(skill,x=>x.count<=room?x.count:-x.count);
    }
  }
  return null;
}

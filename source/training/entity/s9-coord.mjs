export const TEAM_COORD_V42_SYMBOLS = Object.freeze([
  'allyNeedsGem','allyNeedsAnyEnergy','allyCanRefineClean','isImmediateNextAlly',
  'candSynthLeavesStones','candSynthTeamCups','candSynthStarvesImmediateAlly',
  'candSynthStarvesNextAlly','candSynthStarvesGemCore','candSynthHasSafeAlternative'
].map(k=>'number:'+k));
export const TEAM_COORD_V42_SENTINEL = TEAM_COORD_V42_SYMBOLS[4];

export function cupWarn(game) {
  return Object.keys(game.teams).some(t=>game.teams[t].cups>=3 && game.stoneCounts(t).total>=3);
}

const paidCache=new WeakMap();
const paidOffers=new WeakMap();
function methodOffers(hero) {
  const proto=Object.getPrototypeOf(hero);
  if(!paidOffers.has(proto)){
    const ids=[];
    for(const {value} of Object.values(Object.getOwnPropertyDescriptors(proto))){
      if(typeof value!=='function'||value===hero.constructor)continue;
      const chunks=value.toString().split(/\.offerSkill\s*\(/).slice(1);
      for(const chunk of chunks){
        const id=chunk.match(/^[^,]+,\s*['"](\w+)['"]/);
        if(id && /\.(?:paySkillEnergy|payEnergy)\s*\(/.test(chunk))ids.push(id[1]);
      }
    }
    paidOffers.set(proto,ids);
  }
  return paidOffers.get(proto);
}
export function paidOptions({game,playerId,request,candidates}) {
  const paid=new Set(methodOffers(game.player(playerId).hero));
  for(const {skill} of game.player(playerId).getSkills()){
    if(!skill?.id)continue;
    if(!paidCache.has(skill))paidCache.set(skill,Object.values(skill).some(fn=>
      typeof fn==='function' && /\b(?:paySkillEnergy|payEnergy)\s*\(|\benergy\s*:\s*['"](?:gem|crystal|any)['"]/.test(fn.toString())));
    if(paidCache.get(skill))paid.add(skill.id);
  }
  return candidates.flatMap((c,i)=>{
    if(c==null||c===false||c.value===false||c.mode==='skip'||c.cancel||c.pass)return [];
    if(request.type==='energyChoice')return [i];
    const id=c.skillId??request.prefix?.skillId??request.skillId;
    return paid.has(id) && (c.skillId||c===true||request.type==='skillChoice'||request.type==='response')?[i]:[];
  });
}

export function allyFlags(game,p,offset,needs) {
  const n=p.energy.gem+p.energy.crystal, room=n<game.getEnergyLimit(p.id);
  return {
    allyNeedsGem:Number(room&&needs.needsGem&&p.energy.gem<needs.minGemCost),
    allyNeedsAnyEnergy:Number(room&&(needs.needsGem||needs.acceptsCrystal)&&n<Math.min(needs.minGemCost,needs.minAnyCost)),
    allyCanRefineClean:Number(room&&p.handLimit-p.hand.length>=2),
    isImmediateNextAlly:Number(offset===1)
  };
}

export function synthFlags(game,id,entities,energyNeeds) {
  const team=game.player(id).team, t=game.teams[team], stones=game.stoneCounts(team);
  const wins=t.cups>=4||Object.values(game.teams).some(e=>e!==t&&e.morale<=1);
  let next=0,gem=0;
  for(let i=1;!wins&&i<=4;i++){
    const p=game.player((id+i)%6);
    if(p.team!==team)continue;
    const a=entities[i].numbers,n=energyNeeds(p);
    if(!next&&stones.total<5&&a.allyCanRefineClean&&(a.allyNeedsGem||a.allyNeedsAnyEnergy)
      &&((n.needsGem&&stones.gem)||(n.acceptsCrystal&&stones.total)))next=1/i;
    if(a.allyNeedsGem&&p.handLimit-p.hand.length>=1&&stones.gem&&stones.total===3)gem=1;
  }
  return {candSynthLeavesStones:Math.max(0,stones.total-3)/5,candSynthTeamCups:t.cups/5,
    candSynthStarvesImmediateAlly:Number(next===1),candSynthStarvesNextAlly:next,candSynthStarvesGemCore:gem,
    candSynthHasSafeAlternative:Number(Boolean(game.legalCards(id).length||game.legalSkillActions(id).length||game.canRefine(id)))};
}

// Capture-only contrast strata. Never choose the action or supply a training label.
export function stoneMustKind({game, playerId, request, candidates}) {
  if (request.type !== 'action' || request.stage !== 'direction' ||
      !candidates.some(c => c.direction === 'synthesize') ||
      !candidates.some(c => c.direction !== 'synthesize')) return null;
  const team = game.player(playerId).team;
  if (game.teams[team].cups === 4) return 'cups';
  if (game.teams[team === 'red' ? 'blue' : 'red'].morale === 1) return 'morale';
  if (game.stoneCounts(team).total === 5) return 'five';
  // One full ally cannot cancel a potential handoff to the other ally.
  const allies = game.players.filter(p => p.id !== playerId && p.team === team);
  if (allies.length && allies.every(p => p.hand.length >= p.handLimit ||
      p.energy.gem + p.energy.crystal >= game.getEnergyLimit(p.id))) return 'full';
  return null;
}

export function teamWindow(input, observation) {
  const {request, candidates, game, playerId} = input;
  const options = observation.candidates;
  const skill = observation.entities[observation.question].categorical.skill;
  if (options.length < 2) return null;
  if (request.type === 'action' && request.stage === 'direction' &&
      options.some(c => c.numbers.candSynthStarvesNextAlly > 0 && !c.numbers.candImmediateSynthWin)) return 'stone';
  if (request.type === 'action' && request.stage === 'card') {
    const attacks = options.filter(c => c.refs.cards?.some(i => {
      const card = observation.entities[i].categorical;
      return card.type === 'attack' && !card.elements.includes('dark');
    }));
    if (attacks.some(c => c.numbers.candAllyMissingRisk >= .35) &&
        attacks.some(c => !c.numbers.candAllyMissingRisk)) return 'door';
  }
  if (request.type === 'playerChoice' && ['gospelHealing','ragingTide','angelBond','holyShield','prayerRiteTarget'].includes(skill)) {
    const sides = new Set(candidates.filter(id => Number.isInteger(id) && id >= 0 && id < 6)
      .map(id => game.player(id).team === game.player(playerId).team));
    if (sides.size === 2) return 'target';
  }
  return null;
}

import test from 'node:test';
import assert from 'node:assert/strict';
import {finishingSpell,refineSpellTarget} from './spells.mjs';

function position(hero, skill, type='playerChoice') {
  const actors = [3,5,6,6].map((n,id)=>({id,team:id<2?'red':'blue',hand:Array(n),handLimit:6,healing:id===2?2:0,
    energy:{gem:1,crystal:1},hero:{id:id===0?hero:'sage',state:{judgment:3}},getBasicEffects:()=>[]}));
  return {actors, playerId:0, game:{player:id=>actors[id],teams:{red:{morale:5},blue:{morale:1}},
    getHealingLimit:()=>3,getEnergyLimit:()=>3}, request:{type,skillId:skill,context:{amount:2}},
    candidates:type==='playerChoice'?[0,1,2,3]:actors.map(p=>({type:'skill',skillId:skill,cardIds:[],targetIds:[p.id]}))};
}
test('preserve the card payment and select the exposed enemy for targetable damage',()=>{
  for(const [hero,skill] of [['elementalist','fireball'],['prayer','darkCurse'],['magicalGirl','destructionStorm'],
    ['holidayMage','destructionStorm'],['adjudicator','finalJudgment'],['soulWarlock','soulTreasure'],
    ['talismanMaster','thunderTalisman'],['plagueMage','deathTouch']]){
    const x=position(hero,skill,'action');
    if(skill==='deathTouch')for(const c of x.candidates)c.mode='fire:3:2';
    x.candidates[3].cardIds=['reserved'];
    assert.equal(refineSpellTarget(x,2),2,skill);
    x.candidates[3].cardIds=[];
    assert.equal(refineSpellTarget(x,2),3,skill);
  }
});
test('damage reactions and healing reactions use different recipient rankings',()=>{
  for(const [hero,skill] of [['mystic','suppressionTarget'],['spiritTide','ragingTide'],['curseTalisman','fireTalisman'],
    ['elfArcher','earthArrow'],['battleMage','entropyTargets'],['primalArcher','primalBurstTarget']])
    assert.equal(refineSpellTarget(position(hero,skill),2),3,skill);
  for(const [hero,skill] of [['saint','frostPrayer'],['guardianAngel','angelBond'],['elementalist','freeze'],
    ['holyArcher','meteorHolyTarget'],['trickHolyArcher','trickFillTarget']])
    assert.equal(refineSpellTarget(position(hero,skill),2),1,skill);
});
test('a visible finishing opportunity is selected consistently at both V3 nodes',()=>{
  const x=position('adjudicator','finalJudgment','action');
  const commands=x.candidates;
  x.request.stage='direction';x.candidates=[{direction:'attack'},{direction:'heroSkill',skillId:'finalJudgment'}];
  x.summaries=[{}, {targetIds:[0,1,2,3]}];assert.equal(finishingSpell(x),1);
  x.request.stage='targets';x.candidates=commands;assert.equal(finishingSpell(x),3);
});

test('conditional skills distinguish payment, enemy damage, healing and direct draw',()=>{
  for(const [hero,skill] of [['holyAdjudicator','divineJudgmentTarget'],['magicLancer','phantomStars'],
    ['inquisitor','graceTarget'],['orchestraLeader','movementdamage'],['yinYangMaster','darkRitual'],
    ['bloodSwordSpirit','bloodBarrier'],['moonGoddess','medusaDamage'],['headMaid','prisonTarget']])
    assert.equal(refineSpellTarget(position(hero,skill),2),3,hero);
  for(const [hero,skill] of [['nobleLady','lessonHealing'],['valkyrie','heroicSummon'],['lawgiver','silverGraceTarget']])
    assert.equal(refineSpellTarget(position(hero,skill),2),1,hero);
  const x=position('sage','slothDrawTarget');x.actors[3].hand.length=4;
  assert.equal(refineSpellTarget(x,3),2);
  assert.equal(refineSpellTarget(position('defiler','ragingHeartTarget'),1),2);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {refineAttack} from './attacks.mjs';
function fixture(hero, skills, {enemyCount=6,healing=0,shield=false,spirit=0,souls=0}={}) {
  const players=[{id:0,team:'red',hand:[{type:'attack'},{type:'attack'}],handLimit:6,healing,hero:{state:{spirit,souls}}},
    {team:'blue',hand:Array(enemyCount),handLimit:6,healing:0,getStatus:()=>shield?[{}]:[]}];
  return {playerId:0,v3:{hero},game:{player:i=>players[i],getHealingLimit:()=>3},
    candidates:[{direction:'attack'},...skills.map(skillId=>({direction:'attack',skillId}))],
    summaries:[{},...skills.map(()=>({targetIds:[1]}))]};
}
test('attack declaration depends on payoff at a legal target',()=>{
  for(const [hero,skill,opts,expected] of [
    ['windSwordmaster','stormArt',{shield:true},1],['windSwordmaster','galeArt',{},1],
    ['redLotusKnight','scarletCovenant',{healing:3},0],['redLotusKnight','scarletCovenant',{},1],
    ['marksman','precisionShot',{enemyCount:5},0],['marksman','precisionShot',{},1],
    ['fighter','chargedStrike',{spirit:5},0],['fighter','chargedStrike',{spirit:0},1],
    ['berserker','bloodBlade',{enemyCount:2},1],['berserker','bloodBlade',{enemyCount:4},0],
  ]) assert.equal(refineAttack(fixture(hero,[skill],opts),0),expected,hero+'/'+skill);
});
test('reverse iaido chooses the smallest sufficient soul payment for the morale hit',()=>{
  const x=fixture('beastWarrior',[],{enemyCount:3,souls:3});
  x.candidates=[0,1,2,3].map(count=>({type:'play',targetId:1,declaration:{},skillId:'reverseIaido',count}));
  assert.equal(refineAttack(x,0),2);
});
test('hero attack resources are used only in the intended situations',()=>{
  for (const [hero,skill] of [
    ['magicSwordsman','hadesTremor'],['holyLancer','heavenSpear'],['templar','divineMight'],
    ['brave','stillMind'],['brave','roar'],['cardinal','prayerRite'],['witchHunter','witchSting'],
    ['barrierMaster','wildGodRite']]) {
    const x=fixture(hero,[skill],{healing:3,enemyCount:skill==='witchSting'?1:6});
    const actor=x.game.player(0), enemy=x.game.player(1);
    actor.hero.state={silverBullets:2,ritual:2};actor.energy={gem:0,crystal:0};
    x.game.players=[actor,enemy,{team:'red',hand:Array(6),handLimit:6,healing:0}];
    x.game.teams={blue:{morale:2}};x.game.getEnergyLimit=()=>3;
    assert.equal(refineAttack(x,0),1,skill);
  }
});

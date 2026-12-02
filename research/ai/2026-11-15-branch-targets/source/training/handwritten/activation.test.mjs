import assert from 'node:assert/strict';
import test from 'node:test';
import { refineActivation } from './activation.mjs';

function decide(hero, candidates, actors, baseline=0) {
  return refineActivation({v3:{hero}, game:{
    player:id=>actors[id], players:actors, cards:new Map([['eternalMovement-0',{location:{zone:'outside'}}]])
  }, playerId:0, candidates}, baseline);
}
const player = (team, count, healing=0) => ({team, hand:Array(count), handLimit:6, healing});
const skip = {direction:'activate', mode:'skip'};
for (const [hero, skillId] of [['missionary','preaching'], ['bard','hopeFugue']]) {
  test(hero+' draws before transferring only with space', () => {
    const roots = [skip,...[0,1].map(count=>({direction:'activate', skillId, count}))];
    assert.equal(decide(hero, roots, [player('red',4)]),2);
    assert.equal(decide(hero, roots, [player('red',6)]),0);
    assert.equal(decide(hero, roots, [player('red',6)],2),1);
  });
}
test('magic eye can remove a final enemy card without discarding an ally card',()=>{
  const actors=[player('red',5),player('red',1),player('blue',4),player('blue',1)];
  const roots=[skip,...['draw','discard'].map(mode=>({direction:'activate',skillId:'magicEye',mode}))];
  assert.equal(decide('magicArcher',roots,actors),2);
  const commands=[1,2,3].map(targetId=>({type:'activate', skillId:'magicEye',mode:'discard',targetId}));
  assert.equal(decide('magicArcher',commands,actors),2);
});
test('priest gives usable healing to the ally with overflow risk',()=>{
  const actors=[player('red',3,3),player('red',2,3),player('red',6)];
  const commands=[{targetId:1,count:3,gain:1},{targetId:2,count:2,gain:2}].map(a=>({...a,type:'activate',skillId:'holyContract'}));
  assert.equal(decide('priest',commands,actors),1);
});
test('form activations budget draws at the limit that will apply after transforming',()=>{
  function choose(hero,skillId,handCount,rebirth,params) {
    const actor=player('red',handCount);actor.hand.fill({type:'attack'});actor.hero={state:{rebirth}};
    const actors=[actor,player('blue',2)];
    return refineActivation({game:{player:i=>actors[i],players:actors},playerId:0,v3:{hero},request:{stage:'direction'},
      candidates:[skip,...params.map(p=>({direction:'activate',skillId,...p}))]},0);
  }
  const draws=[0,1,2].map(count=>({count}));
  assert.equal(choose('azureFlameWitch','witchWrath',3,0,draws),2);
  assert.equal(choose('azureFlameWitch','witchWrath',3,2,draws),3);
  assert.equal(choose('assassin','stealth',5,0,draws.slice(0,2)),1);
  assert.equal(choose('beastWarrior','iaidoStance',6,0,[{mode:'draw'},{mode:'skip'}]),2);
});

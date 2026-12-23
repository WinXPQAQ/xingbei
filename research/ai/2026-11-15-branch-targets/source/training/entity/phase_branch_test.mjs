import assert from 'node:assert/strict';
import { createBranchControl, TARGET16_HEROES, GEM_ONLY_HEROES } from './branch.mjs';
function gate(hero, type, gem, enabled = true) {
  const branch = createBranchControl({seat:0, mode:'v36-team', expand:true,
    probeTarget16Refine:enabled, allowSkillSubchoices:enabled, topK:2});
  const game = { player:()=>({hero:{id:hero},team:'red',energy:{gem:0,crystal:0}}),
    getEnergyLimit:()=>3, stoneCounts:()=>({gem}) };
  return branch.step({game,playerId:0,turn:1,request:{type,stage:'direction'},
    candidates:[{direction:'synthesize'},{direction:'refine'}]}).gate;
}
for (const h of TARGET16_HEROES) {
  assert.equal(gate(h,'action',1).maxTop1Prob,1.01);
  assert.deepEqual(gate(h,'action',1).forceCandIndices,[1]);
  assert.equal(gate(h,'action',1).topK,3);
  assert.equal(Boolean(gate(h,'action',0).forceCandIndices),!GEM_ONLY_HEROES.has(h));
  assert.equal(gate(h,'action',1,false).forceCandIndices,undefined);
}
for (const h of ['swordEmperor','windSwordmaster','swordWitch']) {
  for (const type of ['playerChoice','numberChoice','skillChoice']) {
    assert.equal(gate(h,type,1,false),undefined);
    const g=gate(h,type,1);
    if (type!=='playerChoice') assert.equal(g.maxTop1Prob,.88);
    else {
      assert.equal(g.maxTop1Prob,1.01);
      assert.equal(g.minCandProb,0);
    }
  }
}
console.log(JSON.stringify([[...TARGET16_HEROES],[...GEM_ONLY_HEROES]]));
import {subchoiceGate} from './branch.mjs';
for (const [type,skillId,maxTop1Prob,topK] of [
  ['playerChoice',null,1.01,5], ['numberChoice','swordQiSlash',1.01,4],
  ['numberChoice','holySword',.88,4], ['skillChoice','swordShadow',.98,2],
  ['skillChoice','swordOath',.88,2],
]) {
  assert.deepEqual(subchoiceGate({type,skillId},6),{maxTop1Prob,topK,minCandProb:0});
  assert.equal(subchoiceGate({type,skillId},1),null);
}

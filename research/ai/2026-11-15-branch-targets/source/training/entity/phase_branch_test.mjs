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
    if (type==='skillChoice' && h==='windSwordmaster') assert.equal(g.maxTop1Prob,.82);
    else {
      assert.equal(g.maxTop1Prob,1.01);
      assert.equal(g.minCandProb,0);
    }
  }
}
console.log(JSON.stringify([[...TARGET16_HEROES],[...GEM_ONLY_HEROES]]));

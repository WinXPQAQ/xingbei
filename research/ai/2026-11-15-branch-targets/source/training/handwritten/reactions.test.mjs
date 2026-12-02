import assert from 'node:assert/strict';
import test from 'node:test';
import {urgentReaction} from './reactions.mjs';
const policy={cardScore:(_g,_id,card)=>card.value};
function setup(skill, sourceTeam='blue'){
  const actor={hand:[{value:9},{value:1}],handLimit:2,healing:0,team:'red'};
  const game={player:id=>id===0?actor:{team:sourceTeam},teams:{red:{morale:1},blue:{morale:1}}};
  return {game,playerId:0,candidates:[null,[0],[1]],
    request:{type:'cardChoice',optional:true,count:1,skillId:skill,context:{sourceId:1}}};
}
test('responding seat pays its cheaper card to avoid lethal spell overflow',()=>{
  for(const skill of ['trickTreatCost','jealousResponse','blackHoleResponse']){
    const x=setup(skill);assert.equal(urgentReaction(x,0,policy),2);
    x.game.player(0).healing=2;assert.equal(urgentReaction(x,0,policy),0);
  }
});
test('royal pressure considers draw overflow before the source team loses morale',()=>{
  const x=setup('royalPressure');assert.equal(urgentReaction(x,0,policy),2);
  x.game.player(0).handLimit=4;assert.equal(urgentReaction(x,1,policy),0);
  const y=setup('royalPressure','red');y.game.player(0).handLimit=4;
  assert.equal(urgentReaction(y,0,policy),2);
});

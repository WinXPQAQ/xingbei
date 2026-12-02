import test from 'node:test';
import assert from 'node:assert/strict';
import {Game} from '../../src/engine.js';
import {attackDeclarations} from '../v3-attacks.mjs';
import {plannedDeclaration} from './declarations.mjs';

test('ranger commits the planned target and bullet, preserving real card zones',async()=>{
  const game=new Game({seed:44,heroIds:['ranger','sage','priest','berserker','marksman','sealer']}).setup();
  const card=game.deck.find(c=>c.type==='attack');
  game.moveCard(card.id,{zone:'hand',playerId:0});
  const bullet=game.deck.find(c=>c.element==='fire');
  game.moveCard(bullet.id,{zone:'hand',playerId:0});
  game.coverCards(0,[bullet],'bullets');
  await game.beginTurn(0);
  const routes=attackDeclarations(game,0,game.legalCards(0));
  const commands=routes.find(r=>r.skillId==='bulletShot').commands;
  const play=commands.find(c=>c.cardIds[0]===card.id&&c.cardIds[1]===bullet.id);
  const root={game,playerId:0,v3:{hero:'ranger'},decisionScope:{},candidates:[{direction:'attack'},{direction:'attack',skillId:'bulletShot'}]};
  const policy={chooseAiRuleDecision(request,view){
    assert.equal(view.field.at(-1).location.zone,'field');
    assert.equal(request.context.targetId,play.targetId);
    assert.ok(!view.player(0).hand.includes(card));
    return bullet.id;
  }};
  assert.equal(plannedDeclaration(root,0,play,policy),1);
  const i=plannedDeclaration({...root,candidates:commands},0,play,policy);
  assert.equal(commands[i].targetId,play.targetId);
  assert.deepEqual(commands[i].cardIds,play.cardIds);
  assert.equal(card.location.zone,'hand');
  assert.equal(bullet.location.zone,'covered');
  assert.equal(plannedDeclaration({...root,decisionScope:{}},0,play,{chooseAiRuleDecision:()=>null}),null);
});

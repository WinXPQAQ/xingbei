import test from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../src/engine.js';
import { ExclusiveCard } from '../src/card.js';
import { v3ActivationMenu } from './v3-activation.mjs';

function commands(hero, skill, size, gem, crystal, healing, attack = false) {
  const heroIds = [hero, ...['sage','berserker','priest','sealer','marksman','guardianAngel'].filter(h => h !== hero).slice(0,5)];
  const game = new Game({seed:17, heroIds}).setup();
  const player = game.player(0);
  game.startTurn(0);
  player.energy = {gem, crystal};
  game.changeHealing(0, healing - player.healing);
  for (const card of [...player.hand]) game.moveCard(card.id, {zone:'deck'});
  for (let i=0; i<size; i++) {
    const dest = {zone:'hand', playerId:0};
    if (!attack && hero === 'priest') game.registerCard(new ExclusiveCard({id:'ex'+i, name:'fixture'}), dest);
    else game.moveCard(game.deck.find(c => attack ? c.type === 'attack' : c.name === 'holyLight').id, dest);
  }
  const result = v3ActivationMenu(game, 0).routes.flatMap(r => r.commands).filter(c => c.skillId === skill);
  assert.equal(game.turn.state.activationDone, false);
  assert.equal(player.hand.length, size);
  return result.length;
}

for (const n of [0,1,2,5,6]) test('judgmentRitual spends last gem '+n, () =>
  assert.equal(commands('adjudicator','judgmentRitual',n,1,0,0),0));
for (const fee of [[0,0,0],[1,0,0],[0,1,1],[0,1,1],[1,1,2],[1,0,1],[0,0,1]].entries())
  test('darkRelease no safe discard '+fee[0], () =>
    assert.equal(commands('magicLancer','darkRelease',6,...fee[1]),0));
for (const gem of [0,1]) test('holyContract loses both targets '+gem, () =>
  assert.equal(commands('priest','holyContract',2,gem,1-gem,1),0));
test('preserve playable hands and spare energy', () => {
  assert.equal(commands('adjudicator','judgmentRitual',0,1,1,0),1);
  assert.equal(commands('magicLancer','darkRelease',6,0,0,0,true),1);
  assert.equal(commands('priest','holyContract',2,0,1,1,true),2);
});

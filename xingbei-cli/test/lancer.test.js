import test from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../src/engine.js';

function position(cards, phantom = false) {
  const heroIds = ['spiritTide','azureFlameWitch','defiler','gluttonousGirl','magicLancer','witchHunter'];
  const game = new Game({ seed:1962101033, heroIds, start:4, heroRules:true });
  const player = game.player(4);
  for (const name of cards) {
    const card = game.deck.find(c => c.name === name || c.type === name);
    game.moveCard(card.id, {zone:'hand', playerId:4});
  }
  if (phantom) player.hero.state.form = 'phantom';
  game.startTurn(4);
  return game;
}

test('magicLancer: known dead end, legal attack and hand-limit overflow', async () => {
  for (const cards of [['poison'], ['thunderStrike'], Array(6).fill('attack')]) {
    const game = position(cards);
    const choose = r => r.skillId === 'darkRelease' ? true : game.automaticDecision(r, {});
    await game.activateAsync(4, {choose, overflow:'first'});
    assert.equal(game.player(4).hero.state.released, cards[0] !== 'poison');
    assert.equal(game.player(4).hand.length, Math.min(5,cards.length));
    assert.equal(game.winner, null);
    assert.ok(game.hasOrdinaryContinuation(4));
    assert.equal(game.inabilityArchives.length, 0);
    game.assertCardLocations();
  }
});

test('phantomStars keeps a self-damage draw only when empty and unable to act', async () => {
  for (const empty of [true,false]) {
    const game = position(empty ? [] : ['fireStrike'], true);
    game.changeHealing(4, 2);
    const limits = [];
    const choose = r => {
      if (r.type === 'healing' && r.playerId === 4) {
        limits.push(r.choices.at(-1).value);
        return limits.at(-1);
      }
      if (r.type === 'playerChoice') return 1;
      if (r.type === 'skillChoice') return r.skillId === 'phantomStars';
      return game.automaticDecision(r, {});
    };
    await game.activateAsync(4, {choose});
    assert.deepEqual(limits, [empty ? 1 : 2]);
    assert.equal(game.player(4).hero.state.form, null);
    assert.ok(game.player(4).hand.length);
    assert.equal(game.inabilityArchives.length, 0);
  }
});

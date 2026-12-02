import assert from 'node:assert/strict';
import test from 'node:test';
import { Game } from '../../src/engine.js';
import { buildDecisionSpace, DECISION_MODE_V3, isOrderInvariantTargets } from '../decision-space.mjs';
import { resolveDecision } from '../decision-runner.mjs';
import { holyOptions, reboundOptions } from './sage-v3.mjs';

const sage = 0;
const mode = DECISION_MODE_V3;
function sageGame(cards, others = ['berserker', 'magicArcher', 'marksman', 'sealer', 'priest']) {
  const game = new Game({ seed: 17, heroIds: ['sage', ...others] }).setup();
  for (const card of [...game.player(sage).hand]) game.moveCard(card.id, { zone: 'outside' });
  for (const id of cards) game.moveCard(id, { zone: 'hand', playerId: sage });
  return game;
}

function collectCodexLeaves(rootNode, skillId, unordered = false) {
  const route = rootNode.candidates.find(choice => choice.skillId === skillId);
  assert.ok(route, `Missing root for ${skillId}`);
  const leaves = [], visited = new Set();
  let maxWidth = 0;
  const walk = node => {
    if (node.done) { leaves.push(node.value); return; }
    const p = node.request.prefix ?? {};
    const k = JSON.stringify([node.request.stage, [...(p.cardIds ?? [])].sort(),
      unordered ? [...(p.targetIds ?? [])].sort((a, b) => a - b) : (p.targetIds ?? [])]);
    if (visited.has(k)) return;
    visited.add(k);
    maxWidth = Math.max(maxWidth, node.candidates.length);
    for (const c of node.candidates) walk(node.next(c));
  };
  walk(rootNode.next(route));
  return { route, leaves, maxWidth };
}

test('Sage V3.3 routes Arcane Codex through targets then autoregressive distinct-element costs without pruning', async () => {
  // Two equivalent wind attacks (c49, c50), one wind spell (c140), plus earth, water, fire and light.
  const game = sageGame(['c49', 'c50', 'c140', 'c91', 'c7', 'c28', 'c112']);
  game.gainEnergy(sage, 'gem');
  await game.beginTurn(sage);
  const root = buildDecisionSpace(game, sage, { type: 'action' }, { mode });
  // Single Arcane Codex root (no self/enemy split, all 6 targets legal).
  const arcaneRoots = root.candidates.filter(c => c.skillId === 'arcaneCodex');
  assert.equal(arcaneRoots.length, 1);
  assert.equal(arcaneRoots[0].mode, undefined);
  const targetStep = root.next(arcaneRoots[0]);
  assert.equal(targetStep.request.stage, 'targets');
  assert.equal(targetStep.candidates.length, 6);
  // Every seat including allies is selectable.
  assert.deepEqual(targetStep.candidates.map(c => c.targetIds[0]).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5]);
  // After choosing target, costCards proceeds autoregressively with max width <= 6 (merged c49/c50).
  const costStep = targetStep.next(targetStep.candidates[1]);
  assert.equal(costStep.request.stage, 'costCards');
  assert.equal(costStep.candidates.length, 6);
  const { leaves, maxWidth } = collectCodexLeaves(root, 'arcaneCodex', false);
  assert.ok(maxWidth <= 6);
  // All legal sizes 2, 3, 4, 5 are reachable (no heuristic M/M-1/M-2 pruning).
  assert.deepEqual([...new Set(leaves.map(a => a.cardIds.length))].sort(), [2, 3, 4, 5]);
  assert.ok(leaves.some(a => a.cardIds.length === 5 && a.cardIds.includes('c49')));
  assert.ok(leaves.some(a => a.cardIds.length === 5 && a.cardIds.includes('c140')));
  assert.ok(leaves.every(a => !a.cardIds.includes('c50')));
});

test('Sage V3.3 Holy Codex allows full distinct-element sizes up to 7 and deduplicates targets unless a healing listener is present', async () => {
  const hand7 = ['c49', 'c91', 'c7', 'c28', 'c70', 'c112', 'c1'];
  const game = sageGame(hand7);
  game.gainEnergy(sage, 'gem');
  await game.beginTurn(sage);
  assert.equal(isOrderInvariantTargets(game, 'holyCodex'), true);
  const root = buildDecisionSpace(game, sage, { type: 'action' }, { mode });
  const holyRoot = root.candidates.find(c => c.skillId === 'holyCodex');
  assert.ok(holyRoot);
  // Step 1 is costCards (since target count depends on X).
  const step1 = root.next(holyRoot);
  assert.equal(step1.request.stage, 'costCards');
  assert.equal(step1.candidates.length, 7);
  // Drive teacher through a 6-card Holy Codex targeting 4 players (previously pruned at 5 cards & ally-only!).
  const expected6 = { type: 'skill', skillId: 'holyCodex', cardIds: hand7.slice(0, 6), targetIds: [5, 2, 0, 3] };
  let cur = root;
  while (!cur.done) cur = cur.next(cur.candidates[cur.teacherIndex(expected6)]);
  assert.equal(cur.value.cardIds.length, 6);
  assert.deepEqual(cur.value.targetIds, [0, 2, 3, 5]); // canonical unordered
  // Execute a 5-card Holy Codex and verify Wisdom Codex triggers on 4 self-damage.
  const expected5 = { type: 'skill', skillId: 'holyCodex', cardIds: hand7.slice(0, 5), targetIds: [0, 3, 4] };
  let cur5 = root;
  while (!cur5.done) cur5 = cur5.next(cur5.candidates[cur5.teacherIndex(expected5)]);
  await game.activateAsync(sage);
  await game.executeAction(sage, cur5.value);
  assert.equal(game.player(sage).energy.gem, 2);
  assert.equal(game.turn.state.completed, true);

  // Even with only 3 distinct-element elements across 4 cards (where validCounts=[3] has 1 targetCount group),
  // holyCodex still keeps costCards before targets (never flipping order).
  const hand4 = sageGame(['c49', 'c140', 'c91', 'c7']);
  hand4.gainEnergy(sage, 'gem');
  await hand4.beginTurn(sage);
  const root4 = buildDecisionSpace(hand4, sage, { type: 'action' }, { mode });
  const holy4 = root4.next(root4.candidates.find(c => c.skillId === 'holyCodex'));
  assert.equal(holy4.request.stage, 'costCards');

  // With Inquisitor in the game, Holy Codex preserves exact target order.
  const orderedGame = sageGame(hand7.slice(0, 5), ['inquisitor', 'magicArcher', 'marksman', 'sealer', 'priest']);
  orderedGame.gainEnergy(sage, 'gem');
  await orderedGame.beginTurn(sage);
  assert.equal(isOrderInvariantTargets(orderedGame, 'holyCodex'), false);
  const orderedRoot = buildDecisionSpace(orderedGame, sage, { type: 'action' }, { mode });
  const orderedCmd = { type: 'skill', skillId: 'holyCodex', cardIds: hand7.slice(0, 5), targetIds: [4, 1, 0] };
  let n = orderedRoot;
  while (!n.done) n = n.next(n.candidates[n.teacherIndex(orderedCmd)]);
  assert.deepEqual(n.value.targetIds, [4, 1, 0]);
});

test('Sage V3.3 lossless helpers enumerate all distinct-element and same-element sets without heuristic truncation', () => {
  const card = (id, ...elements) => ({ id, getTraits: () => ({ elements }) });
  const basics = [card('fire', 'fire'), card('water', 'water'), card('earth', 'earth'), card('wind', 'wind'), card('thunder', 'thunder'), card('light', 'light')];
  const sizes = new Set(holyOptions(null, sage, basics).map(({ x }) => x));
  assert.deepEqual([...sizes].sort(), [3, 4, 5, 6]);
  const fourFire = ['f1', 'f2', 'f3', 'f4'].map(id => card(id, 'fire'));
  const reboundSizes = new Set(reboundOptions(null, sage, fourFire).filter(o => !o.skip).map(o => o.x));
  assert.deepEqual([...reboundSizes].sort(), [2, 3, 4]);
});

test('Sage V3.3 Spell Rebound routes variable same-element sets through autoregressive selectCards without blowing up on 7 fire cards', async () => {
  // 7 distinct fire cards in a fate-relevant game: previously 121 packed options -> now <= 8/step!
  const game = sageGame(['c28', 'c33', 'c37', 'c41', 'c45', 'c125', 'c126'], ['templar', 'magicArcher', 'marksman', 'sealer', 'priest']);
  const indices = [0, 1, 2, 3, 4, 5, 6];
  const validSets = [];
  for (let mask = 1; mask < (1 << 7); mask++) {
    const set = indices.filter(i => (mask >> i) & 1);
    if (set.length >= 2) validSets.push(set);
  }
  const request = { type: 'cardChoice', playerId: sage, skillId: 'spellRebound', optional: true,
    valid: indices, validSets };
  const fees = buildDecisionSpace(game, sage, request, { mode });
  assert.equal(fees.request.stage, 'selectCards');
  assert.ok(fees.candidates.length <= 8, `Expected <= 8 candidates, got ${fees.candidates.length}`);
  assert.equal(fees.next(null).value, null);
  // Every size 2..7 is reachable via teacherIndex without heuristic pruning.
  for (const size of [2, 3, 4, 5, 6, 7]) {
    const target = indices.slice(0, size);
    let cur = fees;
    while (!cur.done) {
      assert.ok(cur.candidates.length <= 8);
      cur = cur.next(cur.candidates[cur.teacherIndex(target)]);
    }
    assert.equal(cur.value.length, size);
  }
  // Target selection is not intercepted/pruned (all 6 legal targets available).
  const targetRequest = { type: 'playerChoice', playerId: sage, skillId: 'spellRebound',
    choices: game.players.map(player => ({ value: player.id })) };
  assert.equal(buildDecisionSpace(game, sage, targetRequest, { mode }), null);
});

test('handwritten-v3 Sage lethal Arcane Codex avoids discarding Demon Blade before dealing winning damage', async () => {
  const { teacherIndex } = await import('../teacher.mjs');
  const game = sageGame(['c28', 'c91', 'c49', 'c7', 'c70'], ['godEater', 'magicArcher', 'marksman', 'sealer', 'priest']);
  const blade = game.cards.get('demonBlade-1');
  game.moveCard(blade.id, { zone: 'hand', playerId: sage });
  // Place Demon Blade first in hand so naive extend-first would discard it first.
  const hand = game.player(sage).hand;
  hand.splice(hand.indexOf(blade), 1);
  hand.unshift(blade);
  game.gainEnergy(sage, 'gem');
  game.teams.red.morale = 1;
  game.teams.blue.morale = 1;
  const enemy = game.player(1);
  enemy.healing = 0;
  while (enemy.hand.length < enemy.handLimit) game.moveCard(game.deck[0].id, { zone: 'hand', playerId: 1 });
  await game.beginTurn(sage);
  await game.activateAsync(sage);
  const action = await resolveDecision(game, sage, { type: 'action' }, input => teacherIndex(input, 'handwritten-v3'), { mode });
  assert.equal(action.skillId, 'arcaneCodex');
  assert.ok(!action.cardIds.includes(blade.id), 'Must not pay Demon Blade when safe cards already win');
  await game.executeAction(sage, action, { choose: r => r.defaultValue, chooseResponse: () => null });
  assert.equal(game.winner, 'red');
});

test('V3 classifies choices by request ownership and candidate meaning', async () => {
  const game = sageGame(['c49', 'c91', 'c7', 'c28', 'c112']);
  game.gainEnergy(sage, 'gem');
  game.addStones(game.player(sage).team, 'gem', 2);
  await game.beginTurn(sage);
  let mixed = false;
  await resolveDecision(game, sage, { type: 'action' }, ({ request, candidates, v3 }) => {
    assert.equal(v3.hero, 'sage');
    assert.equal(v3.ordinary.length, candidates.length);
    if (request.stage === 'direction') {
      mixed = true;
      assert.ok(candidates.some(candidate => candidate.direction === 'refine'));
      for (const [index, candidate] of candidates.entries())
        assert.equal(v3.ordinary[index], !['refine', 'heroSkill'].includes(candidate.direction));
      return candidates.findIndex(candidate => candidate.skillId === 'arcaneCodex');
    }
    assert.ok(v3.ordinary.every(value => !value));
    return 0;
  }, { mode });
  assert.ok(mixed);
  const healing = { type: 'healing', playerId: sage, skillId: 'arcaneCodex',
    choices: [{ value: 0 }, { value: 1 }] };
  await resolveDecision(game, sage, healing, ({ v3 }) => {
    assert.deepEqual(v3.ordinary, [true, true]);
    return 0;
  }, { mode });
  const discard = { type: 'cardChoice', playerId: sage, valid: [0, 1], count: 1, purpose: 'discard' };
  for (const [request, isOrdinary] of [[discard, true], [{ ...discard, skillId: 'wisdomCodex' }, false]]) {
    await resolveDecision(game, sage, request, ({ v3 }) => {
      assert.deepEqual(v3.ordinary, [isOrdinary, isOrdinary]);
      return 0;
    }, { mode });
  }
  await resolveDecision(game, sage, healing, ({ v3 }) => {
    assert.equal(v3, undefined);
    return 0;
  }, { mode: 'hierarchical-v2' });
});

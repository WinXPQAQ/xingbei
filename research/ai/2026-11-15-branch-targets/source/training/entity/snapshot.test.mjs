import test from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../../src/engine.js';
import { driveGame } from '../driver.mjs';
import { DECISION_MODE_V3 } from '../decision-space.mjs';
import { teacherIndex } from '../teacher.mjs';
import { restoreSnapshot } from './snapshot.mjs';

function captureGameSnapshot(game) {
  return JSON.parse(JSON.stringify({
    players: game.players.map(p => p.toJSON()),
    cards: [...game.cards.values()].map(c => c.toJSON()),
    deck: game.deck.map(c => c.id),
    discard: game.discard.map(c => c.id),
    field: game.field.map(c => c.id),
    outside: game.outside.map(c => c.id),
    current: game.current,
    winner: game.winner,
    teams: game.teams,
    turn: game.turn.state,
    extraTurns: game.turn.extraTurns ?? [],
    followupTurns: game.turn.followupTurns ?? [],
    resumePlayerId: game.turn.resumePlayerId ?? null,
    publicHistory: game.publicHistory,
  }));
}

test('restoreSnapshot restores cardinal -> lawgiver transformation, triggers, handLimit, teams, and rollout round-trip', async () => {
  const heroIds = ['cardinal', 'holyLancer', 'berserker', 'sealer', 'guardianAngel', 'priest'];
  const game = new Game({ seed: 2026121801, heroIds, ruleVariant: 'standard' }).setup();
  const seat = 0;

  // Simulate mid-game state before transformation and then Cardinal -> Lawgiver via replaceHero.
  game.teams.red.cups = 2;
  game.teams.blue.cups = 1;
  game.teams.red.morale = 11;
  game.teams.blue.morale = 12;
  game.player(seat).hero.state.relics = 2;
  game.player(seat).hero.state.silverBullets = 1;
  game.player(seat).healing = 1; // < healingLimit (2) so Lawgiver's modifyOtherHandLimit reduces 0-healing players' handLimit to 5
  game.player(2).healing = 1;    // non-zero healing keeps handLimit at 6
  game.replaceHero(seat, 'lawgiver', structuredClone(game.player(seat).hero.state));
  game.current = seat;
  game.assertCardLocations();

  assert.equal(game.player(seat).hero.id, 'lawgiver');
  assert.equal(game.player(1).handLimit, 5);
  assert.equal(game.player(2).handLimit, 6);

  const snapshot = captureGameSnapshot(game);
  const startConfig = { ...game.initialConfig, heroIds: [...heroIds], ruleVariant: 'standard' };
  const restored = restoreSnapshot(startConfig, snapshot);

  assert.equal(restored.player(seat).hero.id, 'lawgiver');
  assert.deepEqual(restored.player(seat).hero.state, game.player(seat).hero.state);
  assert.equal(restored.cards.size, game.cards.size);
  assert.ok(restored.cards.has(`royalOrb:${seat}`));
  assert.deepEqual(restored.teams, game.teams);
  for (let i = 0; i < 6; i++) {
    assert.equal(restored.player(i).handLimit, game.player(i).handLimit);
  }
  const skillIds = restored.player(seat).hero.skills.map(s => s.id);
  assert.ok(skillIds.includes('holyBloodStrike'));
  assert.ok(skillIds.includes('castling'));
  assert.ok(!skillIds.includes('authorityReversal'));
  restored.assertCardLocations();

  // Verify reverse transformation snapshot (lawgiver -> cardinal) also restores cleanly.
  const lawgiverStart = ['lawgiver', 'holyLancer', 'berserker', 'sealer', 'guardianAngel', 'priest'];
  const revGame = new Game({ seed: 2026121802, heroIds: lawgiverStart, ruleVariant: 'standard' }).setup();
  revGame.player(0).hero.state.silverBullets = 2;
  revGame.replaceHero(0, 'cardinal', structuredClone(revGame.player(0).hero.state));
  revGame.assertCardLocations();
  const revRestored = restoreSnapshot(
    { ...revGame.initialConfig, heroIds: [...lawgiverStart], ruleVariant: 'standard' },
    captureGameSnapshot(revGame),
  );
  assert.equal(revRestored.player(0).hero.id, 'cardinal');
  assert.equal(revRestored.player(0).hero.state.silverBullets, 2);
  assert.equal(revRestored.cards.size, revGame.cards.size);
  revRestored.assertCardLocations();

  // Verify full rollout round-trip via driveGame from the transformed snapshot with resampling.
  let seenLawgiverDecision = false;
  let leafReached = false;
  const result = await driveGame({
    seed: startConfig.seed,
    heroIds: [...heroIds],
    start: seat,
    startState: snapshot,
    startConfig,
    ruleVariant: 'standard',
    decisionMode: DECISION_MODE_V3,
    enablePublicFaceMemory: true,
    resample: { seat, seed: 710202605, strictPublic: true },
    rolloutHorizon: 2,
    turnLimit: 12,
  }, async input => {
    if (input.playerId === seat) {
      assert.equal(input.game.player(seat).hero.id, 'lawgiver');
      assert.equal(input.v3?.hero, 'lawgiver');
      seenLawgiverDecision = true;
    }
    if (input.rolloutLeaf) {
      leafReached = true;
      const err = new Error('Rollout leaf reached');
      err.branchStop = 'rolloutLeaf';
      throw err;
    }
    return teacherIndex(input, 'handwritten-v3');
  });

  assert.ok(seenLawgiverDecision);
  assert.ok(result.terminated || leafReached || result.turns >= 2);
  assert.notEqual(result.failed, true);
});

test('restoreSnapshot restores swordChild -> windSwordmaster transformation, oath state, extra turn, and rollout round-trip', async () => {
  const heroIds = ['swordChild', 'berserker', 'marksman', 'sealer', 'guardianAngel', 'priest'];
  const game = new Game({ seed: 2026121803, heroIds, ruleVariant: 'standard' }).setup();
  const seat = 0;

  game.teams.red.cups = 1;
  game.teams.blue.cups = 2;
  game.gainEnergy(seat, 'crystal', 2);
  game.replaceHero(seat, 'windSwordmaster', { oathEmpowered: 'waiting' });
  game.turn.addExtraTurn(seat);
  game.current = seat;
  game.assertCardLocations();

  const snapshot = captureGameSnapshot(game);
  const startConfig = { ...game.initialConfig, heroIds: [...heroIds], ruleVariant: 'standard' };
  const restored = restoreSnapshot(startConfig, snapshot);

  assert.equal(restored.player(seat).hero.id, 'windSwordmaster');
  assert.equal(restored.player(seat).hero.state.oathEmpowered, 'waiting');
  assert.deepEqual(restored.turn.extraTurns, [seat]);
  assert.equal(restored.cards.size, game.cards.size);
  assert.deepEqual(restored.teams, game.teams);
  const skillIds = restored.player(seat).hero.skills.map(s => s.id);
  assert.ok(skillIds.includes('oathAwakening'));
  assert.ok(skillIds.includes('oathAttackBonus'));
  assert.ok(skillIds.includes('windFury'));
  assert.ok(!skillIds.includes('swordOath'));
  restored.assertCardLocations();

  // Verify oathAwakening trigger actually fires on beginTurn (waiting -> active).
  await restored.beginTurn(seat);
  assert.equal(restored.player(seat).hero.state.oathEmpowered, 'active');

  // Verify full rollout round-trip via driveGame from the transformed snapshot with resampling.
  let seenWindSwordmasterDecision = false;
  let sawActiveOath = false;
  let leafReached = false;
  const result = await driveGame({
    seed: startConfig.seed,
    heroIds: [...heroIds],
    start: seat,
    startState: snapshot,
    startConfig,
    ruleVariant: 'standard',
    decisionMode: DECISION_MODE_V3,
    enablePublicFaceMemory: true,
    resample: { seat, seed: 710202699, strictPublic: true },
    rolloutHorizon: 2,
    turnLimit: 12,
  }, async input => {
    if (input.playerId === seat) {
      assert.equal(input.game.player(seat).hero.id, 'windSwordmaster');
      assert.equal(input.v3?.hero, 'windSwordmaster');
      seenWindSwordmasterDecision = true;
      if (input.game.player(seat).hero.state.oathEmpowered === 'active') {
        sawActiveOath = true;
      }
    }
    if (input.rolloutLeaf) {
      leafReached = true;
      const err = new Error('Rollout leaf reached');
      err.branchStop = 'rolloutLeaf';
      throw err;
    }
    return teacherIndex(input, 'handwritten-v3');
  });

  assert.ok(seenWindSwordmasterDecision);
  assert.ok(sawActiveOath);
  assert.ok(result.terminated || leafReached || result.turns >= 2);
  assert.notEqual(result.failed, true);
});

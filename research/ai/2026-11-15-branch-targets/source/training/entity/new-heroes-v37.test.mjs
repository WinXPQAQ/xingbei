import test from 'node:test';
import assert from 'node:assert/strict';
import { Game, Timing } from '../../src/engine.js';
import { AI_POLICY_VERSION } from '../../src/ai.js';
import { resolveSync } from '../../src/resolution/decisions.js';
import { buildDecisionSpace, DECISION_MODE_V3, v3CardKey } from '../decision-space.mjs';
import { v3ActivationMenu, executeV3Activation } from '../v3-activation.mjs';
import { driveGame, resampleHidden } from '../driver.mjs';
import { teacherIndex } from '../teacher.mjs';
import { encodeEntities } from './observation.mjs';
import { publicUnseenPoolCounts } from './belief.mjs';

test('sinBishop general interfaces: FATE_HEROES, relatedTargets, context card/target binding, and zero hidden leakage', async () => {
  const g = new Game({
    seed: 707,
    heroIds: ['sinBishop', 'berserker', 'marksman', 'priest', 'guardianAngel', 'sealer'],
  }).setup();
  const bishop = g.player(0);
  await g.beginTurn(0, { choose: r => (r.skillId === 'eucharist' ? false : r.defaultValue) });
  // Waypoint placed on seat 5 (previous of 0); next holder after transfer will be seat 4.
  assert.equal(bishop.hero.holder(g), 5);
  assert.equal(bishop.hero.previous(g, 5), 4);

  // 1. FATE_HEROES keeps S-fate distinct from non-S-fate cards with identical name/element.
  const sFire = [...g.cards.values()].find(c => c.name === 'fireStrike' && c.fate === 'S');
  const nonSFire = [...g.cards.values()].find(c => c.name === 'fireStrike' && c.fate !== 'S');
  assert.ok(sFire && nonSFire);
  assert.notEqual(v3CardKey(g, 0, sFire), v3CardKey(g, 0, nonSFire));

  // 2. relatedTargets populates availabletargets on 0-target faithShackle & spiritualAuthority roots.
  bishop.energy.crystal = 1;
  if (!bishop.hand.some(c => c.fate === 'S')) {
    g.moveCard(sFire.id, { zone: 'hand', playerId: 0 });
  }
  const root = buildDecisionSpace(g, 0, { type: 'action' }, { mode: DECISION_MODE_V3 });
  const obs = encodeEntities({
    game: g, playerId: 0, request: root.request, candidates: root.candidates, summaries: root.summaries, v3: { hero: 'sinBishop' },
  }, { tacticalV34: true, cardCountV36: true });
  for (const sid of ['faithShackle', 'spiritualAuthority']) {
    const idx = root.candidates.findIndex(c => c.direction === 'heroSkill' && c.skillId === sid);
    assert.ok(idx >= 0, `Missing root for ${sid}`);
    const cand = obs.candidates[idx];
    assert.deepEqual(cand.refs.availabletargets, [4], `${sid} should link next waypoint holder (seat 4) via availabletargets`);
  }

  // 3. Hidden penanceCost -> gospel: bishop sees discarded card in question.refs.card & entities,
  //    while unseen card counts remain aligned with publicUnseenPoolCounts and other seats see nothing.
  bishop.healing = 1;
  const hiddenCard = bishop.hand[0];
  let checkedGospel = false;
  resolveSync(
    bishop.hero.discardWithGospel(g, bishop, 0, [hiddenCard], 'penanceCost', { overflow: 'first' }, 'hidden'),
    req => {
      if (req.skillId === 'gospel') {
        assert.equal(req.context.cardId, hiddenCard.id);
        assert.equal(req.context.targetId, 5);
        assert.ok(req.revealedCards?.some(c => c.id === hiddenCard.id));
        const bishopObs = encodeEntities({
          game: g, playerId: 0, request: req, candidates: [true, false], v3: { hero: 'sinBishop' },
        }, { tacticalV34: true, cardCountV36: true });
        const q = bishopObs.entities[bishopObs.question];
        assert.equal(q.refs.card.length, 1, 'gospel question should bind discarded card entity');
        assert.equal(bishopObs.entities[q.refs.card[0]].categorical.name, hiddenCard.name);
        assert.deepEqual(q.refs.target, [5], 'gospel question should bind waypoint holder');
        // Unseen total in observation must match strictly public unseen pool (hidden discard NOT subtracted).
        const piles = bishopObs.entities.find(e => e.kind === 'piles');
        const pubPoolSum = publicUnseenPoolCounts(g, 0).reduce((a, b) => a + b, 0);
        assert.equal(piles.numbers.unseen_total, pubPoolSum);
        // Another observer (seat 1) must NOT see the hidden discard.
        const oppObs = encodeEntities({
          game: g, playerId: 1, request: { type: 'action' }, candidates: [],
        }, { tacticalV34: true, cardCountV36: true });
        assert.ok(!oppObs.entities.some(e => e.kind === 'card' && e.categorical.zone === 'discard' && e.categorical.name === hiddenCard.name && g.discard.filter(c => c.discardVisibility === 'public' && c.name === hiddenCard.name).length === 0));
        checkedGospel = true;
        return false;
      }
      return req.defaultValue;
    },
  );
  assert.ok(checkedGospel);

  // 4. Off-turn oracleTarget binds selected attack card and exposes tacticalV34 attack features.
  const atk = [...g.cards.values()].find(c => c.type === 'attack' && c.location.zone === 'deck');
  g.moveCard(atk.id, { zone: 'hand', playerId: 0 });
  bishop.hero.state.devotion = 3;
  bishop.hero.state.oracleUsed = false;
  g.turn.state.playerId = 1; // simulate off-turn trigger
  let checkedOracleTarget = false;
  resolveSync(bishop.hero.triggerOracle(g, bishop, { overflow: 'first' }), req => {
    if (req.skillId === 'oracle') return true;
    if (req.skillId === 'oracleAttack') return [bishop.hand.indexOf(atk)];
    if (req.skillId === 'oracleTarget') {
      assert.equal(req.context?.cardId, atk.id);
      const tObs = encodeEntities({
        game: g, playerId: 0, request: req, candidates: req.choices.map(c => c.value), v3: { hero: 'sinBishop' },
      }, { tacticalV34: true, cardCountV36: true });
      const q = tObs.entities[tObs.question];
      assert.equal(q.refs.card.length, 1);
      assert.equal(tObs.entities[q.refs.card[0]].categorical.name, atk.name);
      assert.ok(tObs.candidates.every(c => c.numbers.candTargetHandSpace !== undefined));
      checkedOracleTarget = true;
      return req.choices[0].value;
    }
    return req.type === 'response' ? null : req.defaultValue;
  });
  assert.ok(checkedOracleTarget);
  g.assertCardLocations();
});

test('elderPriest general interfaces: apocalypse V3 activation menu, empty-hand guard, and dreamFace secrecy', async () => {
  const g = new Game({
    seed: 808,
    heroIds: ['elderPriest', 'berserker', 'marksman', 'priest', 'guardianAngel', 'sealer'],
  }).setup();
  const ep = g.player(0);
  ep.energy.crystal = 1;
  g.addStones('red', 'crystal', 1);
  await g.beginTurn(0);
  await g.activateAsync(0, { activationSkill: null });
  resolveSync(g.skillActionSteps(0, { skillId: 'enterDream', cardIds: [], targetIds: [] }, { overflow: 'first' }), req => {
    if (req.skillId === 'dreamFace') return 'thunderFire';
    if (req.skillId === 'dreamOmenCards') return req.valid.slice(0, req.count);
    if (req.skillId === 'enterDreamAction') return 'spell';
    return req.defaultValue;
  });

  // dreamFace must be visible to owner (seat 0) and strictly hidden from seat 1.
  const ownObs = encodeEntities({ game: g, playerId: 0, request: { type: 'action' }, candidates: [] });
  const oppObs = encodeEntities({ game: g, playerId: 1, request: { type: 'action' }, candidates: [] });
  assert.ok(ownObs.entities.some(e => e.kind === 'heroState' && e.categorical.field === 'dreamFace' && e.categorical.value === 'thunderFire'));
  assert.ok(!oppObs.entities.some(e => e.kind === 'heroState' && e.categorical.field === 'dreamFace'));
  // Mutating dreamFace must leave opponent observation byte-identical.
  const oppBefore = JSON.stringify(oppObs);
  ep.hero.state.dreamFace = 'earthWater';
  const oppAfter = JSON.stringify(encodeEntities({ game: g, playerId: 1, request: { type: 'action' }, candidates: [] }));
  assert.equal(oppAfter, oppBefore);
  ep.hero.state.dreamFace = 'thunderFire';

  // Start next own turn: apocalypse exposes 7 element routes when ordinary continuation exists.
  g.turn.state.skipped = true;
  resolveSync(g.turn.end());
  g.current = 0;
  await g.beginTurn(0);
  const menu = v3ActivationMenu(g, 0);
  const apoRoutes = menu.routes.filter(r => r.root.skillId === 'apocalypse');
  assert.equal(apoRoutes.length, 7);
  // Execute one committed apocalypse route cleanly.
  const chosen = apoRoutes[0].commands[0];
  await executeV3Activation(g, 0, chosen, {
    overflow: 'first',
    choose: req => (req.type === 'overflow'
      ? Array.from({ length: Math.max(0, req.player.hand.length - req.player.handLimit) }, (_, i) => i)
      : req.defaultValue),
  });
  assert.equal(g.turn.state.activationDone, true);

  // Empty hand + no ordinary continuation -> apocalypse must be blocked (preventing malicious inability).
  const g2 = new Game({
    seed: 809,
    heroIds: ['elderPriest', 'berserker', 'marksman', 'priest', 'guardianAngel', 'sealer'],
  });
  const ep2 = g2.player(0);
  ep2.hero.state.dreamFace = 'thunderFire';
  g2.moveCard(ep2.hero.state.dreamCardId, { zone: 'field' });
  ep2.hero.addOmens(g2, ep2, g2.deck.slice(0, 3));
  await g2.beginTurn(0);
  const choices2 = g2.activationChoices(0);
  const apo2 = choices2.find(c => c.id === 'apocalypse');
  assert.ok(apo2?.blockedReason, 'apocalypse must be blocked when empty-handed with no ordinary continuation');
  g2.assertCardLocations();
});

test('elderPriest + sinBishop 36-game strictPublic resampling & V3 stress test: zero crashes or card leaks', async () => {
  const pool = ['elderPriest', 'sinBishop', 'berserker', 'priest', 'sealer', 'marksman', 'sage', 'guardianAngel', 'missionary', 'heretic', 'spiritTide', 'mystic'];
  for (let i = 0; i < 36; i++) {
    const heroIds = i % 3 === 0
      ? ['sinBishop', 'elderPriest', pool[(i + 2) % pool.length], pool[(i + 3) % pool.length], pool[(i + 4) % pool.length], pool[(i + 5) % pool.length]]
      : i % 3 === 1
        ? ['elderPriest', 'berserker', 'sinBishop', 'priest', 'sealer', 'sage']
        : ['sinBishop', 'mystic', 'spiritTide', 'elderPriest', 'guardianAngel', 'marksman'];
    // Ensure unique 6 heroes
    const unique = [];
    for (const h of [...heroIds, ...pool]) {
      if (!unique.includes(h)) unique.push(h);
      if (unique.length === 6) break;
    }
    const res = await driveGame({
      seed: 91000 + i,
      heroIds: unique,
      start: i % 6,
      turnLimit: 240,
      decisionMode: DECISION_MODE_V3,
      seatDecisionModes: Array(6).fill(DECISION_MODE_V3),
      enablePublicFaceMemory: true,
    }, input => {
      if (input.turn === 4 && input.request.type === 'action' && input.request.stage === 'direction') {
        // Exercise strictPublic hidden resampling mid-game on a clone-like check? Better: test resampleHidden on a fresh state below.
      }
      encodeEntities(input, { tacticalV34: true, cardCountV36: true });
      return teacherIndex(input, i % 2 === 0 ? 'handwritten-v3' : AI_POLICY_VERSION);
    });
    assert.ok(!res.failed, `Game ${i} failed`);
    assert.equal(res.inabilityForfeits.length, 0, `Game ${i} hit inability forfeit: ${JSON.stringify(res.inabilityForfeits)}`);
  }
  // Direct strictPublic resample check mid-game with elderPriest + sinBishop.
  for (let s = 0; s < 6; s++) {
    const res = await driveGame({
      seed: 92000 + s,
      heroIds: ['sinBishop', 'elderPriest', 'priest', 'sealer', 'sage', 'berserker'],
      start: s,
      turnLimit: 120,
      decisionMode: DECISION_MODE_V3,
      seatDecisionModes: Array(6).fill(DECISION_MODE_V3),
      enablePublicFaceMemory: true,
      resample: { seat: s, seed: 777 + s, strictPublic: true },
    }, input => {
      encodeEntities(input, { tacticalV34: true, cardCountV36: true });
      return teacherIndex(input, 'handwritten-v3');
    });
    assert.ok(!res.failed, `Resampled game seat=${s} failed`);
    assert.equal(res.inabilityForfeits.length, 0, `Resampled game seat=${s} inability forfeit`);
  }
});

test('own-turn oracle encodes attack and target before waypoint transfer', () => {
  const g = new Game({ seed: 707, heroIds: ['sinBishop', 'berserker', 'marksman', 'priest', 'guardianAngel', 'sealer'] });
  g.startTurn(0);
  const p = g.player(0);
  p.energy.crystal = 1;
  p.hero.state.devotion = 3;
  const atk = g.deck.find(c => c.type === 'attack');
  g.moveCard(atk.id, { zone: 'hand', playerId: 0 });
  const other = g.deck.find(c => c.type === 'attack' && c.name !== atk.name);
  g.moveCard(other.id, { zone: 'hand', playerId: 0 });
  const seen = [];
  resolveSync(g.skillActionSteps(0, { skillId: 'spiritualAuthority', targetIds: [] }, { overflow: 'first' }), req => {
    if (req.skillId === 'oracle') return true;
    if (['oracleAttack', 'oracleTarget'].includes(req.skillId)) {
      seen.push(req.skillId);
      assert.equal(p.hero.holder(g), 5);
      const space = buildDecisionSpace(g, 0, req, { mode: DECISION_MODE_V3 });
      const obs = encodeEntities({
        game: g, playerId: 0, request: space?.request ?? req,
        candidates: space ? space.candidates : req.choices.map(c => c.value),
        summaries: space?.summaries, v3: { hero: 'sinBishop' },
      }, { tacticalV34: true, cardCountV36: true });
      assert.ok(obs.candidates.length >= 2);
      if (req.skillId === 'oracleAttack') {
        assert.equal(req.purpose, 'attack');
        return [p.hand.indexOf(atk)];
      }
      assert.equal(req.context.cardId, atk.id);
      const ref = obs.entities[obs.question].refs.card[0];
      assert.equal(obs.entities[ref].categorical.name, atk.name);
      return 1;
    }
    return req.type === 'response' ? null : req.defaultValue;
  });
  assert.deepEqual(seen, ['oracleAttack', 'oracleTarget']);
  assert.equal(p.hero.holder(g), 4);
  assert.deepEqual(g.turn.state.pendingActions.map(a => a.sourceSkillId), ['spiritualAuthority']);
  g.assertCardLocations();
});

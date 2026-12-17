import test from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../../src/engine.js';
import { publicBeliefs, publicTacticalBeliefs } from '../../src/ai/public-history.js';
import {
  encodeEntities,
  createEntityEncoder,
  TACTICAL_V34_SENTINEL,
  TACTICAL_V34_SYMBOLS,
  CARD_COUNT_V36_SENTINEL,
  CARD_COUNT_V36_SYMBOLS,
  TACTICAL_V38_SENTINEL,
  TACTICAL_V38_SYMBOLS,
} from './observation.mjs';
import { privilegedState, publicUnseenPoolCounts, CARD_CLASSES } from './belief.mjs';
import { createBranchControl } from './branch.mjs';
import { PublicFaceMemory, printedFaceKey } from '../public-hand-memory.mjs';
import { resampleHidden } from '../driver.mjs';
import { resolveDecision } from '../decision-runner.mjs';
import { DECISION_MODE_V3 } from '../decision-space.mjs';
import { ARCHETYPES, synergyRoster } from './archetypes.mjs';
import { HERO_IDS } from './rosters.mjs';

function makeGame(heroIds = ['bloodWitch', 'adventurer', 'greedyGirl', 'plagueMage', 'sage', 'slothGirl'], seed = 20261204) {
  return new Game({ seed, heroIds }).setup();
}

test('publicTacticalBeliefs calibrates open-door decay, acceptCost, relay, and recentFocus without hidden info', () => {
  const g = makeGame();
  // Seat 1 (blue) eats an unanswered wind attack with acceptCost=2 and then draws 2 cards.
  g.publicHistory.append({ type: 'unanswered', playerId: 1, elements: ['wind'], acceptCost: 2 });
  g.publicHistory.append({ type: 'gain', playerId: 1 });
  g.publicHistory.append({ type: 'gain', playerId: 1 });
  g.recordPublicAction({ type: 'damage', sourceId: 0, targetId: 1, amount: 2, result: 'attack' });

  const legacy = publicBeliefs(g).get(1);
  const tac = publicTacticalBeliefs(g);
  const gap1 = tac.missing.get(1);
  const rel1 = tac.relay.get(1);

  // Legacy decays 0.35 * 0.62^2 ~= 0.134; calibrated V3.4 preserves strong open-door belief (> 0.50).
  assert.ok(legacy.wind < 0.20, `expected legacy decay < 0.20, got ${legacy.wind}`);
  assert.ok(gap1.wind > 0.50, `expected calibrated wind open-door > 0.50 after 2 draws, got ${gap1.wind}`);
  assert.ok(rel1.wind > 0.65, `expected strong wind relay > 0.65 after 2 draws, got ${rel1.wind}`);
  assert.ok((tac.recentFocus.get(1) ?? 0) > 0.80, 'expected recentFocus on damaged enemy');

  // Higher acceptCost yields strictly higher open-door & light-missing evidence than acceptCost=0.
  const gLow = makeGame();
  gLow.publicHistory.append({ type: 'unanswered', playerId: 1, elements: ['wind'], acceptCost: 0 });
  const gHigh = makeGame();
  gHigh.publicHistory.append({ type: 'unanswered', playerId: 1, elements: ['wind'], acceptCost: 2 });
  assert.ok(publicTacticalBeliefs(gHigh).missing.get(1).wind > publicTacticalBeliefs(gLow).missing.get(1).wind);
  assert.ok(publicTacticalBeliefs(gHigh).missing.get(1).light > publicTacticalBeliefs(gLow).missing.get(1).light);
});

test('tacticalV34 candidate features detect open-door match, relay, overflow, refine cap, and stay strictly hidden-free', () => {
  const g = makeGame(['berserker', 'adventurer', 'greedyGirl', 'priest', 'sage', 'slothGirl'], 42);
  // Put a wind attack in seat 0 hand and make seat 1 near-overflow with a wind open-door.
  const p0 = g.player(0);
  const p1 = g.player(1);
  const windAtk = [...g.cards.values()].find(c => c.type === 'attack' && c.elements.includes('wind') && c.location.zone === 'deck');
  assert.ok(windAtk);
  g.moveCard(windAtk.id, { zone: 'hand', playerId: 0 });
  while (p1.hand.length < p1.handLimit) {
    const filler = g.deck.find(c => c.id !== windAtk.id);
    g.moveCard(filler.id, { zone: 'hand', playerId: 1 });
  }
  g.publicHistory.append({ type: 'unanswered', playerId: 1, elements: ['wind'], acceptCost: 1 });
  g.recordPublicAction({ type: 'damage', sourceId: 3, targetId: 1, amount: 2, result: 'attack' });
  g.addStones('red', 'gem', 3);
  g.addStones('red', 'crystal', 2); // 5 stones total (cap)

  const windIdx = p0.hand.indexOf(windAtk);
  const input = {
    game: g,
    playerId: 0,
    request: { type: 'action', stage: 'complete' },
    candidates: [
      { type: 'play', index: windIdx, targetId: 1 },
      { type: 'play', index: windIdx, targetId: 2 },
      { type: 'play', index: windIdx }, // card-only stage before target
      { type: 'refine', stones: { gem: 1, crystal: 0 } },
    ],
  };

  // Base encoder must NOT emit V3.4 symbols (bit-for-bit legacy compatibility).
  const baseObs = encodeEntities(input, { tacticalV34: false });
  for (const tok of [...baseObs.entities, ...baseObs.candidates]) {
    for (const key of Object.keys(tok.numbers ?? {})) {
      assert.ok(!TACTICAL_V34_SYMBOLS.includes('number:' + key), `unexpected V3.4 symbol in base encoder: ${key}`);
    }
  }

  // V3.4 encoder emits accurate tactical interaction numbers.
  const v34Obs = encodeEntities(input, { tacticalV34: true });
  const cHit1 = v34Obs.candidates[0].numbers;
  const cHit2 = v34Obs.candidates[1].numbers;
  const cCardOnly = v34Obs.candidates[2].numbers;
  const cRefine = v34Obs.candidates[3].numbers;

  assert.ok(cHit1.candMissingMatch > 0.65, `expected strong open-door match on seat 1, got ${cHit1.candMissingMatch}`);
  assert.ok(cHit1.candRelayMatch >= 0.85, `expected strong relay match on seat 1, got ${cHit1.candRelayMatch}`);
  assert.ok(cHit1.candAllyFocus > 0.7, `expected ally focus on seat 1, got ${cHit1.candAllyFocus}`);
  assert.equal(cHit1.candTargetHandSpace, 0);
  assert.ok(cHit1.candPredictedOverflow >= 2, `expected overflow >= 2 on full-hand seat 1, got ${cHit1.candPredictedOverflow}`);
  assert.equal(cHit2.candMissingMatch, undefined);
  assert.ok(cCardOnly.candMaxEnemyMissing > 0.65);
  assert.ok(cCardOnly.candMaxRelayMatch >= 0.85);
  assert.equal(cRefine.candTeamStoneRatio, 1);
  assert.equal(cRefine.candTeamStoneFull, 1);
  assert.ok(TACTICAL_V34_SYMBOLS.includes(TACTICAL_V34_SENTINEL));

  // Hidden-information invariance: mutating opponent hidden hands & deck must NOT change V3.4 obs.
  const snapBefore = JSON.stringify(v34Obs);
  const origP1Names = p1.hand.map(c => c.name);
  for (const c of p1.hand) c.name = c.name === 'fireStrike' ? 'waterStrike' : 'fireStrike';
  g.deck.reverse();
  const snapAfter = JSON.stringify(encodeEntities(input, { tacticalV34: true }));
  for (let i = 0; i < p1.hand.length; i++) p1.hand[i].name = origP1Names[i];
  assert.equal(snapAfter, snapBefore);
});

test('decision-runner populates v3 roster, teams, and actionFamily accurately', async () => {
  const g = makeGame();
  await g.beginTurn(0, { choose: req => req.defaultValue });
  let seenV3 = null;
  await resolveDecision(g, 0, { type: 'action' }, async input => {
    if (!seenV3 && input.candidates.length > 1) seenV3 = { v3: input.v3, n: input.candidates.length };
    return 0;
  }, { mode: DECISION_MODE_V3 });
  assert.ok(seenV3);
  assert.deepEqual(seenV3.v3.roster, ['bloodWitch', 'adventurer', 'greedyGirl', 'plagueMage', 'sage', 'slothGirl']);
  assert.deepEqual(seenV3.v3.teams, [0, 1, 1, 0, 0, 1]);
  assert.equal(seenV3.v3.actionFamily.length, seenV3.n);
  assert.ok(seenV3.v3.actionFamily.every(f => Number.isInteger(f) && f >= 0 && f <= 5));
});

test('archetypes.json covers all 70 training heroes and synergyRoster yields valid unique 6-hero lineups', () => {
  const covered = new Set(Object.values(ARCHETYPES).flat());
  for (const h of HERO_IDS) {
    assert.ok(covered.has(h), `hero missing from archetypes.json: ${h}`);
  }
  for (const h of covered) {
    assert.ok(HERO_IDS.includes(h), `unknown/non-starting hero in archetypes.json: ${h}`);
  }
  for (let i = 0; i < 100; i++) {
    const r = synergyRoster(i);
    assert.equal(r.length, 6);
    assert.equal(new Set(r).size, 6, `duplicate hero in synergyRoster(${i}): ${r}`);
    for (const h of r) assert.ok(HERO_IDS.includes(h));
  }
});

test('cardCountV36 public card counting obeys 150-card conservation, duplicate-face invariance, and leak-free publicPool', () => {
  const g = makeGame(['berserker', 'adventurer', 'greedyGirl', 'priest', 'sage', 'slothGirl'], 12345);
  g.publicFaceMemory = new PublicFaceMemory();
  const p0 = g.player(0);
  // Put a known holyLight in seat 1 hand via PublicFaceMemory reveal, and discard one card publicly + one card hidden.
  const hl = g.deck.find(c => c.name === 'holyLight');
  assert.ok(hl);
  g.moveCard(hl.id, { zone: 'hand', playerId: 1 }, { faceShown: true });
  const pubDisc = g.deck.find(c => c.name === 'fireStrike');
  const hidDisc = g.deck.find(c => c.name === 'waterStrike');
  assert.ok(pubDisc && hidDisc);
  g.moveCard(pubDisc.id, { zone: 'discard' }, { visibility: 'public' });
  g.moveCard(hidDisc.id, { zone: 'discard' }, { visibility: 'hidden' });

  const input = {
    game: g,
    playerId: 0,
    request: { type: 'action', stage: 'complete' },
    candidates: [{ type: 'purchase' }],
  };

  // V3.4-only mode must NOT emit V3.6 symbols.
  const v34Only = encodeEntities(input, { tacticalV34: true, cardCountV36: false });
  for (const tok of v34Only.entities) {
    for (const key of Object.keys(tok.numbers ?? {})) {
      assert.ok(!CARD_COUNT_V36_SYMBOLS.includes('number:' + key), `unexpected V3.6 symbol: ${key}`);
    }
  }
  assert.ok(CARD_COUNT_V36_SYMBOLS.includes(CARD_COUNT_V36_SENTINEL));

  const obs = encodeEntities(input, { tacticalV34: true, cardCountV36: true });
  const piles = obs.entities.find(e => e.kind === 'piles').numbers;
  const expectedUnseen = 150 - p0.hand.filter(c => c.category === 'basic').length - 1 - 1;
  assert.equal(piles.unseen_total, expectedUnseen);
  const elemSum = ['dark', 'water', 'fire', 'wind', 'thunder', 'earth', 'light']
    .reduce((acc, e) => acc + piles[`unseen_${e}`], 0);
  assert.equal(elemSum, piles.unseen_total);
  assert.equal(obs.entities[1].numbers.known_holyLight, 1);
  assert.equal(obs.entities[1].numbers.known_light, 1);

  // Strict anti-leakage 1: swap unrevealed opponent hand card with deck -> obs & publicPool identical, privileged changes.
  const snapBefore = JSON.stringify(obs);
  const poolBefore = JSON.stringify(publicUnseenPoolCounts(g, 0));
  const privBefore = JSON.stringify(privilegedState(g, 0));
  const p2 = g.player(2);
  const swapCardHand = p2.hand[0];
  const swapCardDeck = g.deck.find(c => c.name !== swapCardHand.name);
  assert.ok(swapCardHand && swapCardDeck);
  g.moveCard(swapCardHand.id, { zone: 'deck' });
  g.moveCard(swapCardDeck.id, { zone: 'hand', playerId: 2 });
  assert.equal(JSON.stringify(encodeEntities(input, { tacticalV34: true, cardCountV36: true })), snapBefore);
  assert.equal(JSON.stringify(publicUnseenPoolCounts(g, 0)), poolBefore);
  assert.notEqual(JSON.stringify(privilegedState(g, 0)), privBefore);

  // Strict anti-leakage 2 (P2 #6): swap hidden discard with a different-class deck card -> publicPool & obs identical!
  const deckOther = g.deck.find(c => c.name === 'earthStrike');
  assert.ok(deckOther);
  const obsBeforeHiddenSwap = JSON.stringify(encodeEntities(input, { tacticalV34: true, cardCountV36: true }));
  const poolBeforeHiddenSwap = JSON.stringify(privilegedState(g, 0).pool);
  g.moveCard(hidDisc.id, { zone: 'deck' });
  g.moveCard(deckOther.id, { zone: 'discard' }, { visibility: 'hidden' });
  assert.equal(JSON.stringify(encodeEntities(input, { tacticalV34: true, cardCountV36: true })), obsBeforeHiddenSwap);
  assert.equal(JSON.stringify(privilegedState(g, 0).pool), poolBeforeHiddenSwap);

  // Strict anti-leakage 3 (P1 #1): identical-face duplicate copies c1/c2 — reveal c1, then publicly discard c1 vs c2
  // MUST produce bit-for-bit identical V3.6 observations and publicPool!
  const runDupBranch = discardFirst => {
    const gg = makeGame(['berserker', 'adventurer', 'greedyGirl', 'priest', 'sage', 'slothGirl'], 999);
    gg.publicFaceMemory = new PublicFaceMemory();
    const darks = gg.deck.filter(c => c.name === 'darkStrike' && c.fate === 'S');
    assert.ok(darks.length >= 2);
    const [c1, c2] = darks;
    gg.moveCard(c1.id, { zone: 'hand', playerId: 1 });
    gg.moveCard(c2.id, { zone: 'hand', playerId: 1 });
    gg.queueExposure(1, [c1], { reason: 'show', visibility: 'public' });
    gg.moveCard((discardFirst ? c1 : c2).id, { zone: 'discard' }, { visibility: 'public' });
    const inp = { game: gg, playerId: 0, request: { type: 'action', stage: 'complete' }, candidates: [{ type: 'purchase' }] };
    return {
      obs: JSON.stringify(encodeEntities(inp, { tacticalV34: true, cardCountV36: true })),
      pool: JSON.stringify(publicUnseenPoolCounts(gg, 0)),
    };
  };
  const b1 = runDupBranch(true);
  const b2 = runDupBranch(false);
  assert.equal(b1.obs, b2.obs, 'Duplicate-face public discard leaked card.id!');
  assert.equal(b1.pool, b2.pool, 'Duplicate-face public discard leaked into publicPool!');

  const privObj = privilegedState(g, 0);
  assert.equal(privObj.hands.length, 5);
  assert.equal(privObj.hands[0].length, CARD_CLASSES.length);
  assert.equal(privObj.pool.length, CARD_CLASSES.length);
  assert.equal(privObj.deck.length, CARD_CLASSES.length);
});

test('createBranchControl supports v36-team multi-seat gating while preserving legacy single-seat mode', () => {
  const g = makeGame();
  const teamCtrl = createBranchControl({ seats: [0, 3, 4], expand: true, mode: 'v36-team', maxTop1Prob: 0.8, topK: 3 });
  assert.equal(teamCtrl.owns(0), true);
  assert.equal(teamCtrl.owns(3), true);
  assert.equal(teamCtrl.owns(1), false);
  // Action/response/healing with >=2 candidates emit searchGate; overflow and single-candidate are skipped.
  const sAct = teamCtrl.step({ game: g, playerId: 3, turn: 5, request: { type: 'action', stage: 'direction' }, candidates: [{ direction: 'attack' }, { direction: 'refine' }] });
  assert.ok(sAct.gate);
  assert.equal(sAct.gate.seat, 3);
  assert.equal(sAct.gate.numCandidates, 2);
  const sResp = teamCtrl.step({ game: g, playerId: 4, turn: 5, request: { type: 'response' }, candidates: [null, { index: 0 }] });
  assert.ok(sResp.gate);
  assert.equal(sResp.gate.requestType, 'response');
  const sOver = teamCtrl.step({ game: g, playerId: 0, turn: 5, request: { type: 'overflow', optional: true }, candidates: [[0], [1]] });
  assert.equal(sOver.gate, undefined);
  const sOne = teamCtrl.step({ game: g, playerId: 0, turn: 5, request: { type: 'action', stage: 'direction' }, candidates: [{ direction: 'attack' }] });
  assert.equal(sOne.gate, undefined);
  const sEnemy = teamCtrl.step({ game: g, playerId: 1, turn: 5, request: { type: 'action', stage: 'direction' }, candidates: [{ direction: 'attack' }, { direction: 'refine' }] });
  assert.equal(sEnemy.gate, undefined);
  teamCtrl.markNode(sResp.gate);
  assert.throws(() => teamCtrl.stop('node'), /Branch stopped/);
  assert.equal(teamCtrl.info().status, 'node');
  assert.equal(teamCtrl.info().seat, 4);
  assert.equal(teamCtrl.info().requestType, 'response');

  // Legacy mode still works with single `seat` parameter.
  const legCtrl = createBranchControl({ seat: 0, expand: true });
  assert.equal(legCtrl.owns(0), true);
  assert.equal(legCtrl.owns(3), false);
});

test('resampleHidden strictPublic prevents hidden-discard and duplicate-face leakage and resets discardVisibility', () => {
  // 1. Hidden discard swap invariance: swapping a hidden basic discard with a deck card
  // yields the exact same resampled hands, hidden discard, and deck under the same resample seed.
  const buildHiddenDiscardGame = swap => {
    const g = makeGame(['berserker', 'adventurer', 'greedyGirl', 'priest', 'sage', 'slothGirl'], 20261205);
    g.publicFaceMemory = new PublicFaceMemory();
    const fire = g.deck.find(c => c.name === 'fireStrike');
    const water = g.deck.find(c => c.name === 'waterStrike');
    assert.ok(fire && water);
    const chosenDisc = swap ? water : fire;
    g.moveCard(chosenDisc.id, { zone: 'discard' }, { visibility: 'hidden' });
    resampleHidden(g, 0, 123456, null, { strictPublic: true });
    for (const p of g.players) {
      for (const c of p.hand) assert.equal(c.discardVisibility ?? null, null);
    }
    for (const c of g.deck) assert.equal(c.discardVisibility ?? null, null);
    const hiddenDisc = g.discard.filter(c => c.discardVisibility === 'hidden');
    assert.equal(hiddenDisc.length, 1);
    return {
      hands: g.players.map(p => p.hand.map(c => c.id)),
      deck: g.deck.map(c => c.id),
      discard: g.discard.map(c => ({ id: c.id, vis: c.discardVisibility })),
    };
  };
  const rA = buildHiddenDiscardGame(false);
  const rB = buildHiddenDiscardGame(true);
  assert.deepEqual(rA, rB, 'strictPublic resample leaked hidden discard identity!');

  // 2. Duplicate-face printed multiset locking: revealing c1 (out of identical-face pair c1, c2)
  // locks one copy of that printed face in seat 1's hand regardless of whether c1 or c2 was shown,
  // and produces bit-for-bit identical resampled hands & deck!
  const buildDupFaceGame = revealSecond => {
    const g = makeGame(['berserker', 'adventurer', 'greedyGirl', 'priest', 'sage', 'slothGirl'], 20261206);
    g.publicFaceMemory = new PublicFaceMemory();
    const dupes = g.deck.filter(c => c.name === 'darkStrike' && c.fate === 'S');
    assert.ok(dupes.length >= 2);
    const [c1, c2] = dupes;
    g.moveCard(c1.id, { zone: 'hand', playerId: 1 });
    g.moveCard(c2.id, { zone: 'hand', playerId: 1 });
    g.queueExposure(1, [revealSecond ? c2 : c1], { reason: 'show', visibility: 'public' });
    const weights = Object.fromEntries([1, 2, 3, 4, 5].map(s => [s, new Array(CARD_CLASSES.length).fill(1.0)]));
    resampleHidden(g, 0, 987654, weights, { strictPublic: true });
    const seat1Faces = g.players[1].hand.map(printedFaceKey);
    assert.ok(seat1Faces.includes(printedFaceKey(c1)), 'Revealed printed face must remain in seat 1 hand');
    return {
      hands: g.players.map(p => p.hand.map(c => c.id)),
      deck: g.deck.map(c => c.id),
    };
  };
  assert.deepEqual(buildDupFaceGame(false), buildDupFaceGame(true), 'strictPublic resample leaked duplicate-face card.id!');
});

test('tacticalV38 public endgame and energy features detect lethal synthesis threat without hidden leakage', () => {
  const g = makeGame(['berserker', 'windSwordmaster', 'marksman', 'sealer', 'guardianAngel', 'priest'], 20261212);
  g.teams.red.morale = 1;
  g.teams.blue.morale = 5;
  g.teams.red.cups = 3;
  g.teams.blue.cups = 3;
  g.teams.red.achievements = ['gem', 'gem', 'crystal'];
  g.teams.blue.achievements = ['gem', 'gem', 'crystal'];
  const p0 = g.player(0);
  const p1 = g.player(1);
  while (p0.hand.length > 0) g.moveCard(p0.hand[p0.hand.length - 1].id, { zone: 'deck' });
  const atk = g.deck.find(c => c.type === 'attack' && c.element === 'fire');
  assert.ok(atk);
  g.moveCard(atk.id, { zone: 'hand', playerId: 0 });
  while (p1.hand.length > 3) g.moveCard(p1.hand[p1.hand.length - 1].id, { zone: 'deck' });
  while (p1.hand.length < 3) g.moveCard(g.deck[0].id, { zone: 'hand', playerId: 1 });

  const input = {
    game: g,
    playerId: 0,
    request: { type: 'action', stage: 'complete' },
    candidates: [
      { type: 'play', index: 0, targetId: 1 },
      { type: 'play', index: 0, targetId: 2 },
      { type: 'synthesize' },
      { type: 'refine', stones: { gem: 1, crystal: 0 } },
    ],
  };

  // Legacy tacticalV38=false emits zero V3.8 symbols.
  const legacyObs = encodeEntities(input, { tacticalV34: true, cardCountV36: true, tacticalV38: false });
  for (const tok of [...legacyObs.entities, ...legacyObs.candidates]) {
    for (const key of Object.keys(tok.numbers ?? {})) {
      assert.ok(!TACTICAL_V38_SYMBOLS.includes('number:' + key), `unexpected V3.8 symbol when disabled: ${key}`);
    }
  }

  const v38Obs = encodeEntities(input, { tacticalV34: true, cardCountV36: true, tacticalV38: true });
  // Seat 1 (offset 1, Blue) acts before next ally (offset 3) and threatens lethal synthesis (2.0 / 1 = 2.0).
  assert.equal(v38Obs.entities[1].numbers.actsBeforeNextAlly, 1);
  assert.equal(v38Obs.entities[1].numbers.enemySynthThreat, 2);
  // Attack on seat 1 blocks lethal synthesis; attack on seat 2 (hand=4) does not; synthesize leaves lethal open.
  assert.equal(v38Obs.candidates[0].numbers.candBlocksLethalSynth, 2);
  assert.equal(v38Obs.candidates[1].numbers.candBlocksLethalSynth, undefined);
  assert.equal(v38Obs.candidates[2].numbers.candLeavesLethalOpen, 1);
  assert.equal(v38Obs.candidates[2].numbers.candImmediateSynthWin, undefined);
  assert.equal(v38Obs.candidates[3].numbers.candLeavesLethalOpen, 1);
  assert.equal(v38Obs.candidates[3].numbers.candEnergyDeficit, 1);
  assert.ok(TACTICAL_V38_SYMBOLS.includes(TACTICAL_V38_SENTINEL));

  // When enemy morale == 1, synthesize becomes candImmediateSynthWin and does NOT leave lethal open.
  g.teams.blue.morale = 1;
  const winObs = encodeEntities(input, { tacticalV34: true, cardCountV36: true, tacticalV38: true });
  assert.equal(winObs.candidates[2].numbers.candImmediateSynthWin, 1);
  assert.equal(winObs.candidates[2].numbers.candLeavesLethalOpen, undefined);
  g.teams.blue.morale = 5;

  // Strict hidden-information invariance: mutating opponent hidden hands & deck changes nothing.
  const before = JSON.stringify(v38Obs);
  const saved = p1.hand.map(c => c.name);
  for (const c of p1.hand) c.name = c.name === 'fireStrike' ? 'waterStrike' : 'fireStrike';
  g.deck.reverse();
  const after = JSON.stringify(encodeEntities(input, { tacticalV34: true, cardCountV36: true, tacticalV38: true }));
  for (let i = 0; i < p1.hand.length; i++) p1.hand[i].name = saved[i];
  assert.equal(after, before);
});

test('v41 public refine facts across root, fees, full energy and hidden permutations', async () => {
  const { REFINE_V41_SYMBOLS, REFINE_V41_SENTINEL } = await import('./observation.mjs');
  const keys = REFINE_V41_SYMBOLS.map(k => k.slice(7));
  assert.equal(keys.length,8);
  assert.equal(REFINE_V41_SENTINEL, 'number:candTeamGemRatio');
  for (const [gem,crystal,full] of [[0,5,false],[2,0,false],[1,1,false],[1,1,true],[0,0,false]]) {
    const game = makeGame();
    game.teams.red.achievements = [...Array(gem).fill('gem'), ...Array(crystal).fill('crystal')];
    const limit = game.getEnergyLimit(0);
    const own = game.player(0).energy;
    own.gem = full ? limit-1 : 0;
    own.crystal = full ? 1 : 0;
    for (const stage of ['direction','fees']) {
      const root = stage==='direction';
      const candidates = root ? [{type:'direction',direction:'refine'},{type:'direction',direction:'synthesize'}]
        : [{type:'refine',stones:{gem:0,crystal:1}},{type:'synthesize',gemCount:0}];
      const input = {game,playerId:0,request:{type:'action',stage},candidates};
      const opts = {tacticalV34:true,cardCountV36:true,tacticalV38:true,refineV41:true};
      const obs = createEntityEncoder(opts)(input);
      assert.deepEqual(keys.map(k=>obs.candidates[0].numbers[k]),[gem/5,crystal/5,Number(gem>0),
        gem+crystal ? gem/(gem+crystal) : 0,full?0:limit,own.gem,own.crystal,root?Number(!gem&&crystal>0):1]);
      for (const k of keys) {
        assert.ok(!(k in obs.candidates[1].numbers));
        assert.ok(!JSON.stringify(encodeEntities(input,{...opts,refineV41:false})).includes(k));
      }
      const before = JSON.stringify(obs);
      const hidden = game.deck[0].id;
      game.moveCard(game.player(1).hand[0].id, {zone:'deck'});
      game.moveCard(hidden, {zone:'hand',playerId:1});
      game.player(1).hand.reverse();
      game.deck.reverse();
      assert.equal(JSON.stringify(encodeEntities(input,opts)),before);
    }
  }
});

import { trackEnergy, valueFrame } from './entity/refine-telemetry.mjs';
import { PublicHandMemory, PublicFaceMemory, printedFaceKey } from './public-hand-memory.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { resolveDecision } from './decision-runner.mjs';
import { DECISION_MODE_V2, DECISION_MODE_V3 } from './decision-space.mjs';
import { boundaryState, digest, phaseClass } from './entity/replay.mjs';
import { executeV3Activation } from './v3-activation.mjs';
import { attackExecutionOptions } from './v3-attacks.mjs';
import { Game } from '../src/engine.js';
import { resolveAsync } from '../src/resolution/decisions.js';
import { decisionPlayer } from './candidates.mjs';
import { classOf, CARD_CLASSES } from './entity/belief.mjs';
import { restoreSnapshot } from './entity/snapshot.mjs';

function lcg(seed) {
  let state = seed >>> 0;
  const random = () => ((state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  random.clone = () => lcg(state);
  return random;
}

function shuffleSample(cards, random) {
  cards.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return cards;
}

// Preserve known membership, without preserving hidden hand or deck ordering.
// Optional weights come from a belief model that sees only the searcher's
// observation: weights[playerId][class], a multiplicative correction to the
// remaining pool. Unknown hand slots are filled card by card with probability
// proportional to remaining[class] * weight[class]; all-ones weights equal the
// uniform deal, and without weights every arrangement is equally likely.
export function resampleHidden(game, seat, seed, weights = null, { strictPublic = false } = {}) {
  const random = lcg((seed * 2654435761 + 12345) >>> 0);
  const deckKnown = game.deck.filter(c => c.publicIdentity);
  const pool = game.deck.filter(c => !c.publicIdentity);
  // Under strictPublic mode, hidden discards (e.g. overflow dark discards) also enter
  // the unseen resampling pool so search never leaks which basic card was dark-discarded.
  const keptDiscard = [];
  let hiddenDiscardSlots = 0;
  if (strictPublic) {
    for (const card of game.discard) {
      if (card.discardVisibility === 'hidden' && !card.publicIdentity && card.category === 'basic') {
        pool.push(card);
        hiddenDiscardSlots++;
      } else {
        keptDiscard.push(card);
      }
    }
  }
  const hands = [];
  if (strictPublic) {
    // Track known cards strictly by publicIdentity + printed face multiset (never card.id).
    const requiredFaces = [];
    for (const player of game.players) {
      if (player.id === seat) continue;
      const known = [];
      for (const card of player.hand) {
        if (card.publicIdentity) known.push(card);
        else pool.push(card);
      }
      const faceReqs = new Map();
      for (const entry of game.publicFaceMemory?.entries?.(player.id) ?? []) {
        faceReqs.set(entry.faceKey, entry.count);
      }
      hands.push({ player, known, faceReqs, totalLen: player.hand.length, missing: 0 });
    }
    shuffleSample(pool, random);
    // Satisfy printed-face multisets from the shuffled pool without ever peeking at card.id.
    const claimed = new Array(pool.length).fill(false);
    for (const h of hands) {
      for (const [fk, need] of h.faceReqs.entries()) {
        let got = 0;
        for (let i = 0; i < pool.length && got < need && h.known.length < h.totalLen; i++) {
          if (!claimed[i] && printedFaceKey(pool[i]) === fk) {
            claimed[i] = true;
            h.known.push(pool[i]);
            got++;
          }
        }
      }
      h.missing = Math.max(0, h.totalLen - h.known.length);
    }
    const remPool = pool.filter((_, i) => !claimed[i]);
    pool.splice(0, pool.length, ...remPool);
  } else {
    for (const player of game.players) {
      if (player.id === seat) continue;
      const known = [];
      for (const card of player.hand) {
        if (card.publicIdentity || game.publicHandMemory?.knows(player.id, card)) known.push(card);
        else pool.push(card);
      }
      hands.push({ player, known, missing: player.hand.length - known.length });
    }
    shuffleSample(pool, random);
  }
  if (weights) {
    const order = shuffleSample([...hands], random);
    const classes = pool.map(classOf);
    const remaining = new Array(CARD_CLASSES.length).fill(0);
    for (const c of classes) remaining[c]++;
    const used = new Array(pool.length).fill(false);
    for (const { player, known, missing } of order) {
      const w = weights[player.id];
      if (!w || w.length !== CARD_CLASSES.length) throw new Error('Belief weights missing for a player');
      const drawn = [];
      for (let slot = 0; slot < missing; slot++) {
        let total = 0;
        for (let c = 0; c < remaining.length; c++) if (remaining[c]) total += remaining[c] * Math.max(w[c], 1e-6);
        let pick = random() * total, chosen = -1;
        for (let c = 0; c < remaining.length && chosen < 0; c++) {
          if (!remaining[c]) continue;
          pick -= remaining[c] * Math.max(w[c], 1e-6);
          if (pick <= 0) chosen = c;
        }
        if (chosen < 0) chosen = remaining.findLastIndex(n => n > 0);
        const index = classes.findIndex((c, i) => c === chosen && !used[i]);
        used[index] = true; remaining[chosen]--;
        drawn.push(pool[index]);
      }
      const cards = shuffleSample(known.concat(drawn), random);
      player.hand.splice(0, player.hand.length, ...cards);
      for (const card of cards) { card.setLocation({ zone: 'hand', playerId: player.id }); card.discardVisibility = null; }
    }
    let leftover = shuffleSample(pool.filter((_, i) => !used[i]), random);
    if (strictPublic && hiddenDiscardSlots > 0) {
      const newHidden = leftover.slice(0, hiddenDiscardSlots);
      leftover = leftover.slice(hiddenDiscardSlots);
      for (const card of newHidden) {
        card.setLocation({ zone: 'discard' });
        card.discardVisibility = 'hidden';
      }
      const disc = keptDiscard.concat(newHidden);
      game.discard.splice(0, game.discard.length, ...disc);
    }
    const deck = shuffleSample(deckKnown.concat(leftover), random);
    game.deck.splice(0, game.deck.length, ...deck);
    for (const card of deck) { card.setLocation({ zone: 'deck' }); card.discardVisibility = null; }
    game.random = lcg(Math.floor(random() * 2 ** 32));
    game.assertCardLocations();
    return;
  }
  let offset = 0;
  for (const { player, known, missing } of hands) {
    const cards = shuffleSample(known.concat(pool.slice(offset, offset + missing)), random);
    offset += missing;
    player.hand.splice(0, player.hand.length, ...cards);
    for (const card of cards) { card.setLocation({ zone: 'hand', playerId: player.id }); card.discardVisibility = null; }
  }
  let leftover = pool.slice(offset);
  if (strictPublic && hiddenDiscardSlots > 0) {
    const newHidden = leftover.slice(0, hiddenDiscardSlots);
    leftover = leftover.slice(hiddenDiscardSlots);
    for (const card of newHidden) {
      card.setLocation({ zone: 'discard' });
      card.discardVisibility = 'hidden';
    }
    const disc = keptDiscard.concat(newHidden);
    game.discard.splice(0, game.discard.length, ...disc);
  }
  const deck = shuffleSample(deckKnown.concat(leftover), random);
  game.deck.splice(0, game.deck.length, ...deck);
  for (const card of deck) { card.setLocation({ zone: 'deck' }); card.discardVisibility = null; }
  game.random = lcg(Math.floor(random() * 2 ** 32));
  game.assertCardLocations();
}

// Trusted simulator-side callback. Raw game/request never crosses into the
// learner: a separate encoder must construct its detached observation.
const skillChoices = new Set(['skillChoice', 'playerChoice', 'cardChoice', 'numberChoice',
  'effectChoice', 'energyChoice', 'bindingChoice']);

export function exemptRequest(request) {
  if (request.type !== 'action') return skillChoices.has(request.type);
  const intent = request.intent ?? request.prefix?.intent ?? request.prefix;
  return request.stage === 'direction' || ['heroSkill', 'activate'].includes(intent?.type ?? intent) ||
    Boolean(request.skillId || intent?.skillId || request.prefix?.skillId);
}

export async function driveGame({ phase2 = null, capturePaidChoices = false, s5 = null, resumeAction = false, humanStones = null, measureUltimates = false, seed, heroIds, teams = null, start = 0, turnLimit = 500, decisionLimit = 10000, profile = false, replay = null, capture = false, captureSeat = null, returnChoices = false, trackPublicHands = false, enablePublicFaceMemory = false, forced = null, focalTurn = null, continuationSeed = null, resample = null, rolloutHorizon = null, startState = null, startConfig = null, revision = null, decisionMode = 'flat', seatDecisionModes = null, ruleVariant = process.env.XINGBEI_TRAINING_RULE_VARIANT ?? 'standard' }, select, onBoundary = null, onTurn = null) {
  if (replay && (replay.config.ruleVariant ?? 'standard') !== ruleVariant) throw new Error('Replay rule variant mismatch');
  const diagnosticDirectory = process.env.XINGBEI_DIAGNOSTIC_DIR ?? path.join(homedir(), '.local/share/xingbei-ml/rule-failures');
  const started = performance.now();
  const timings = { candidatesMs: 0, decisionWaitMs: 0, invariantsMs: 0 };
  const timed = (key, fn) => {
    if (!profile) return fn();
    const start = performance.now();
    try { return fn(); } finally { timings[key] += performance.now() - start; }
  };
  const modeForSeat = playerId => seatDecisionModes?.[playerId] ?? decisionMode;
  // startState: continue a recorded game (e.g. a human game snapshot taken just
  // before a turn) instead of dealing a new one. Public hand memory then starts
  // empty: cards revealed before the snapshot are treated as unknown.
  const game = startState ? restoreSnapshot(startConfig, startState)
    : new Game({ seed, ruleVariant, ...(teams ? { teams } : {}), ...(heroIds ? { heroIds } : {}) });
  if (trackPublicHands || (resample && !resample.strictPublic)) game.publicHandMemory = new PublicHandMemory();
  if (enablePublicFaceMemory || resample?.strictPublic) game.publicFaceMemory = new PublicFaceMemory();
  if (!startState) { game.setup(); game.current = start; }
  if (s5?.warm) {
    for (const p of game.players) {
      const kind = s5.warmEnergy[p.hero.id];
      if (p.hero.id === 'mystic') game.coverDeck(p.id, 2, 'word');
      if (kind && p.energy.gem + p.energy.crystal < game.getEnergyLimit(p.id)) game.gainEnergy(p.id, kind);
    }
  }
  game.automaticDecision = request => { throw new Error(`Forbidden automatic fallback: ${request.type}`); };
  let firstActionValue = null;
  let lastRoot = -1;
  let decisions = 0, turns = 0, maxCandidates = 0;
  let engineRequests = 0, replayedEngineRequests = 0;
  const kinds = {};
  const diagnosticChoices = [];
  const choices = [], boundaries = [], focalBoundaries = [];
  let diagProgress=null; let restored = !replay, pendingDecision = null, forcedUsed = 0, reshuffled = false, resampled = false, resampleTurn = null;
  const publicTeamState = team => ({
    morale: game.teams[team].morale,
    cups: game.teams[team].cups,
    healing: game.players.filter(player => player.team === team).reduce((total, player) => total + player.healing, 0),
  });
  const publicBehavior = { schema: 'team-behavior-v1', seats: Object.fromEntries(game.players.map(player => [player.id, player.team])), teams: {} };
  // S5 uses terminal ledger totals for training only.
  const heroBehavior = Object.fromEntries(game.players.map(p => [p.id, {hero:p.hero.id,turns:0,rootActions:{},skillNotes:{},coveredAdded:0,enemyAttackDamage:0,enemySpellDamage:0,refineGem:0,refineCrystal:0}]));
  const ultimateFrames = measureUltimates ? [] : null;
  // Match actual payment to the root or to a binary trigger, never both.
  const roots = new Map();
  const paidChoices = [];
  const offers = new Map();
  const energyEvent = trackEnergy(game, heroBehavior, ultimateFrames, capturePaidChoices ? (id, skill) => {
    const root = roots.get(id);
    const offer = root?.skill === skill && root.turn === turns ? root : offers.get(id);
    if (offer?.turn === turns && offer.skill === skill) {
      paidChoices.push(offer);
      if (offer === root) roots.delete(id);
      offers.delete(id);
    }
  } : null);
  // Keep each form's public skill counts while preserving the per-seat totals.
  const skillNotesByForm = {};
  function resetPublicBehavior() {
    for (const team of Object.keys(game.teams)) publicBehavior.teams[team] = {
      start: publicTeamState(team), turns: 0, attackAttempts: 0, attackHits: 0,
      attackDamage: 0, spellDamage: 0, healingSpent: 0, holyLightBlocks: 0,
    };
  }
  resetPublicBehavior();
  const recordPublicAction = game.recordPublicAction;
  game.recordPublicAction = function (event) {
    recordPublicAction.call(this, event);
    if (!restored) return;
    if (event.type === "refine" && event.targetId != null) return; // Gift already counted by gainEnergy.
    const actorId = event.actorId ?? event.sourceId ?? event.playerId;
    if (['energy','refine','turn'].includes(event.type)) energyEvent(event);
    const actor = heroBehavior[actorId];
    if (actor) {
      if (event.type === 'turn') actor.turns++;
      if (event.type === 'skillNote') {
        actor.skillNotes[event.skillId] = (actor.skillNotes[event.skillId] ?? 0) + 1;
        const form = game.player(actorId).hero.id;
        const counts = (skillNotesByForm[actorId] ??= {})[form] ??= {};
        counts[event.skillId] = (counts[event.skillId] ?? 0) + 1;
      }
      if (event.type === 'cover') actor.coveredAdded += event.count ?? 0;
      if (event.type === 'refine') { actor.refineGem += event.gem ?? 0; actor.refineCrystal += event.crystal ?? 0; }
      if (event.type === 'damage' && event.targetId != null && game.player(event.targetId).team !== game.player(actorId).team)
        actor[event.result === 'attack' ? 'enemyAttackDamage' : 'enemySpellDamage'] += Math.max(0, event.amount ?? 0);
    }
    const team = actorId == null ? null : publicBehavior.seats[actorId];
    const own = publicBehavior.teams[team];
    if (!own) return;
    const opponentTarget = event.targetId != null && publicBehavior.seats[event.targetId] !== team;
    if (event.type === 'turn') own.turns++;
    if (event.type === 'attack' && opponentTarget) own.attackAttempts++;
    if (event.type === 'attackResult' && opponentTarget && event.result === 'hit') own.attackHits++;
    if (event.type === 'damage' && opponentTarget) {
      const key = event.result === 'attack' ? 'attackDamage' : 'spellDamage';
      own[key] += Math.max(0, event.amount ?? 0);
    }
    // These are actual public payments/responses, with no counterfactual claim
    // about how much morale would have been lost without them.
    if (event.type === 'healing' && event.result === 'prevent') own.healingSpent += Math.max(0, event.amount ?? 0);
    if (event.type === 'response' && event.card === 'holyLight' && event.result === 'cancel') own.holyLightBlocks++;
  };
  const limit = Symbol('decisionLimit');
  async function pick(playerId, request, candidates, extra = {}) {
    pendingDecision = {playerId, type:request.type, skillId:request.skillId, purpose:request.purpose, count:request.count, stage:request.stage, prefix:request.prefix, selectedIndices:request.selectedIndices, candidates};
    if (decisions >= decisionLimit) throw limit;
    if (!candidates.length) throw new Error(`Empty candidates: ${request.type}`);
    decisions++;
    kinds[request.type] = (kinds[request.type] ?? 0) + 1;
    maxCandidates = Math.max(maxCandidates, candidates.length);
    const start = profile ? performance.now() : 0;
    let index;
    if (!restored) {
      const entry = replay.choices[choices.length];
      if (!entry || entry.playerId !== playerId || entry.type !== request.type || (entry.stage ?? null) !== (request.stage ?? null) || entry.candidatesHash !== digest(candidates)) throw new Error('Replay decision diverged');
      index = entry.index;
    } else if (phase2?.path && choices.length <= phase2.branchOffset) {
      if (choices.length === phase2.branchOffset) {
        if (playerId !== resample.seat || request.stage !== 'direction') throw Error('Validation branch mismatch');
        resampled = true;
        resampleTurn = turns;
        resampleHidden(game, playerId, resample.seed, null, {strictPublic:true});
      }
      index = phase2.path[choices.length];
    } else if (phase2?.gemFee && resampled && turns === resampleTurn && playerId === resample.seat &&
               request.stage === 'fees' && candidates.some(c => c.type === 'refine')) {
      index = candidates.findIndex(c => c.type === 'refine' && c.stones.gem > 0);
      if (index < 0) throw Error('Missing gem payment');
    } else if (resumeAction && humanStones && turns === 1 && !firstActionValue && request.stage === 'fees' && playerId === startState.current) {
      index = candidates.findIndex(c => c.type === 'refine' && c.stones.gem === humanStones.gem && c.stones.crystal === humanStones.crystal);
    } else if (forced && forcedUsed < forced.length) {
      // Exact within-turn prefix of a branch: removes batch-dependent drift.
      // Resample just before the searched seat's own final forced choice: its
      // candidates depend only on its own state, and every later request
      // (including immediate responses) is built from the resampled state.
      if (resample && !resampled && forcedUsed === forced.length - 1 && playerId === resample.seat) {
        resampled = true; resampleTurn = turns; resampleHidden(game, resample.seat, resample.seed, resample.weights ?? null, { strictPublic: !!resample.strictPublic });
      }
      const entry = forced[forcedUsed++];
      if (entry.playerId !== playerId || entry.type !== request.type || (entry.stage ?? null) !== (request.stage ?? null) ||
          (entry.candidatesHash && entry.candidatesHash !== digest(candidates))) {
        diagProgress={forcedUsed,resampled,playerId,type:request.type,stage:request.stage,expected:entry};
        const error = new Error('Forced branch prefix diverged'); error.branchStop = 'forcedDiverged'; throw error;
      }
      index = entry.index;
    } else {
      if (resample && !resampled && playerId === resample.seat && request.type === 'action') {
        resampled = true; resampleTurn = turns; resampleHidden(game, resample.seat, resample.seed, resample.weights ?? null, { strictPublic: !!resample.strictPublic });
      }
      const isTurnRoot = request.type === 'action' && (!request.stage || request.stage === 'direction');
      const rolloutLeaf = Boolean(
        rolloutHorizon > 0 && resampled && resampleTurn != null && isTurnRoot &&
        turns >= resampleTurn + rolloutHorizon
      );
      const gemOnly = s5 && s5.gemOnly.includes(game.player(playerId).hero.id);
      const refineIndex = s5 && request.type === 'action' ? candidates.findIndex(c => c.direction === 'refine') : -1;
      const refine = s5 ? {
        klCandidate: exemptRequest(request),
        hero: game.player(playerId).hero.id, ordinal: heroBehavior[playerId].refineActions,
        direction: request.type === 'action' && request.stage === 'direction',
        gemOnlyNoGem: gemOnly && refineIndex >= 0 && game.stoneCounts(game.player(playerId).team).gem === 0,
        refineIndex,
        root: request.type !== 'action' ? -1 : candidates.findIndex(c => c.direction === 'refine' &&
          (!gemOnly || game.stoneCounts(game.player(playerId).team).gem > 0)),
        fees: request.type !== 'action' ? [] : candidates.flatMap((c,i) => c.type === 'refine' &&
          (!gemOnly || !c.stones.crystal) ? [i] : []),
      } : null;
      const cfRoot = capturePaidChoices && !forced && request.stage === 'direction' &&
        candidates.some(c => c.skillId) ? {offset:choices.length, candidates} : null;
      let phaseRoot;
      if (phase2 && isTurnRoot && turns !== lastRoot) {
        const previous = lastRoot;
        lastRoot = turns;
        const h = resampled ? turns - resampleTurn : null;
        const player = game.player(playerId);
        // A3 mirrors rolloutHorizon (>=). Training retains exact turn offsets only.
        if (!phase2.leaves || phase2.leaves.some(k => previous < resampleTurn + k && k <= h)) {
          phaseRoot = {turn: turns, h, offset: choices.length, type: request.type, stage: request.stage,
            hero: player.hero.id, stones: game.stoneCounts(player.team),
            free: game.getEnergyLimit(playerId) - player.energy.gem - player.energy.crystal,
            directions: candidates.map(c => c.direction),
            converted: resampled ? heroBehavior[resample.seat].refinedStonesConverted : 0};
        }
      }
      index = await select({ game, playerId, request, candidates, turn: turns, refine, cfRoot, phaseRoot, ...(rolloutLeaf ? { rolloutLeaf: true } : {}), ...extra });
    }
    if (phase2?.path) index = phase2.path[choices.length];
    if (profile) timings.decisionWaitMs += performance.now() - start;
    if (!Number.isInteger(index) || index < 0 || index >= candidates.length) throw new Error(`Invalid candidate index ${index}`);
    if (capturePaidChoices && request.stage === 'direction') {
      roots.delete(playerId);
      const c = candidates[index];
      if (c.skillId && ['activate','heroSkill'].includes(c.direction)) {
        roots.set(playerId, {seat:playerId, hero:game.player(playerId).hero.id,
          skill:c.skillId, turn:turns, offset:choices.length, direction:c.direction});
      }
    }
    if (capturePaidChoices && request.type === 'skillChoice') {
      offers.delete(playerId);
      if (candidates.length === 2 && candidates[index] === true && candidates[1-index] === false) {
        offers.set(playerId, {seat:playerId, hero:game.player(playerId).hero.id,
          skill:request.skillId, turn:turns, offset:choices.length});
      }
    }
    diagnosticChoices.push({ playerId, requestType: request.type, skillId: request.skillId, stage:request.stage, prefix:request.prefix, selectedIndices:request.selectedIndices, candidates, index });
    choices.push({ playerId, type:request.type, ...(request.stage ? {stage:request.stage} : {}), candidatesHash:digest(candidates), index });
    return index;
  }
  async function chooseDecision(playerId, request) {
    engineRequests++;
    if (!restored) replayedEngineRequests++;
    pendingDecision = { playerId, type: request.type, skillId: request.skillId, purpose: request.purpose, count: request.count };
    if (request.type === 'action') {
      // No selectable action at all: the seat cannot act. Forfeit and archive
      // instead of stopping training; coverage gaps are fixed from archives.
      try { return await resolveAction(playerId, request); }
      catch (error) {
        if (!/^Empty (conditional decision|candidates)/.test(error?.message ?? '')) throw error;
        game.winner = game.player(playerId).team === 'red' ? 'blue' : 'red';
        game.inabilityArchives.push(JSON.parse(JSON.stringify({ version: 1, initialConfig: game.initialConfig,
          reason: 'noSelectableAction', responsiblePlayerId: playerId, targetId: playerId, skillId: 'noSelectableAction',
          evidence: { error: error.message, decisionMode: modeForSeat(playerId) }, winner: game.winner, turn: game.turn.state, current: game.current,
          teams: game.teams, players: game.players.map(p => p.toJSON()), cards: [...game.cards.values()],
          deck: game.deck.map(c => c.id), discard: game.discard.map(c => c.id), log: game.log.slice(-60) })));
        return { type: 'forfeit' };
      }
    }
    return resolveAction(playerId, request);
  }
  function resolveAction(playerId, request) {
    const mode = modeForSeat(playerId);
    return resolveDecision(game, playerId, request, input => {
      const { request: current, candidates, ...extra } = input;
      return pick(playerId, current, candidates, extra);
    }, {
      hierarchical: ['hierarchical-v1', DECISION_MODE_V2, DECISION_MODE_V3].includes(mode),
      mode,
      measureCandidates: operation => timed('candidatesMs', operation),
    });
  }
  async function decide(request) {
    const playerId = decisionPlayer(request);
    const value = await chooseDecision(playerId, request);
    if (request.type === 'overflow' && !request.resolveInternally) return game.resolveOverflowWithDecisions(playerId, value, options);
    return value;
  }
  const options = { overflow: 'defer', choose: decide, chooseResponse: decide, chooseTarget: decide, resolveOverflow: decide };
  let reason = null;
  const config = {seed,heroIds,start,turnLimit,decisionLimit,revision,decisionMode,ruleVariant,
    ...(seatDecisionModes ? { seatDecisionModes } : {})};
  function boundary() {
    if (game.winner || game.players.some(p=>p.pendingOverflow) || game.processingRuleEvents || game.pendingRuleEvents.length) return;
    if (!restored && turns === replay.turns) {
      if (choices.length !== replay.choices.length || digest(boundaryState(game)) !== replay.hash || revision !== replay.revision) throw new Error('Replay boundary mismatch');
      restored = true;
      resetPublicBehavior();
      onBoundary?.(game);
    }
    // Branch-target experiments: positions immediately before the focal seat's
    // turn. Only counts are kept; the caller slices this game's choice list.
    if (restored && captureSeat != null && game.current === captureSeat)
      focalBoundaries.push({ turns, choiceCount: choices.length, hash: digest(boundaryState(game)),
        energy: { ...game.player(captureSeat).energy }, phase: phaseClass(game) ?? 'early' });
    if (restored && capture) {
      const category = phaseClass(game);
      if (category && !boundaries.some(b=>b.category===category)) boundaries.push({category, turns, hash:digest(boundaryState(game)), choices:[...choices], revision, config});
    }
  }
  try {
    boundary();
    while (!game.winner && turns < turnLimit) {
      onTurn?.(game);
      turns++;
      const id = game.current;
      if (!resumeAction || turns > 1) await game.beginTurn(id, { ...options, chooseWeakness: decide }, options);
      while (game.turn.needsAction()) {
        // Adjudicate genuine post-activation inability before asking a policy
        // for candidates. Malformed candidates in an actionable state still fail.
        await resolveAsync(game.restoreRandomInability(id, options), decide);
        if (game.winner) break;
        const action = await chooseDecision(id, { type: 'action' });
        if (restored) {
          const key = action.type === 'skill' ? action.skillId : action.type;
          heroBehavior[id].rootActions[key] = (heroBehavior[id].rootActions[key] ?? 0) + 1;
        }
        if (action.type === 'forfeit') break;
        if (action.type === 'pass') game.skipExtraActions(id);
        else if (action.type === 'activate') {
          if (modeForSeat(id) === DECISION_MODE_V3) await executeV3Activation(game,id,action,options);
          else await game.activateAsync(id, { ...options, intent:action.intent });
        }
        else {
          // v2 direct ordinary action: run the (effect-free for this hero) activation first.
          const ordinary = action.type === 'play' || (action.type === 'skill' && game.skillActionSpec(id, action)?.type !== 'special');
          if ([DECISION_MODE_V2, DECISION_MODE_V3].includes(modeForSeat(id)) && ordinary && game.turn.state && !game.turn.state.activationDone)
            await game.activateAsync(id, { ...options, intent: action, ...(modeForSeat(id) === DECISION_MODE_V3 ? {activationSkill:null} : {}) });
          const execution = modeForSeat(id) === DECISION_MODE_V3 ? attackExecutionOptions(game,id,action,options) : options;
          try { await game.executeAction(id, action, execution); }
          catch (error) { if (!error.actionInvalidated) throw error; }
        }
        if (resumeAction && !firstActionValue && (action.type !== 'activate' || game.winner || !game.turn.needsAction())) firstActionValue = game.winner
          ? {terminal:Number(game.winner === game.player(id).team)} : valueFrame(game, id, null);
        timed('invariantsMs', () => game.assertCardLocations());
        if (!game.winner && game.players.some(player => player.pendingOverflow)) throw new Error('Unresolved overflow after action');
      }
      await game.endTurnWithDecisions(options);
      timed('invariantsMs', () => game.assertCardLocations());
      if (restored && continuationSeed != null && !reshuffled && focalTurn != null && turns >= focalTurn) {
        // Continuation sample k: the focal player cannot know the deck order,
        // so the remaining deck and later randomness are redrawn after the turn.
        reshuffled = true;
        let state = (continuationSeed * 2654435761 + 97) >>> 0;
        const random = () => ((state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32);
        for (let i = game.deck.length - 1; i > 0; i--) {
          const j = Math.floor(random() * (i + 1));
          [game.deck[i], game.deck[j]] = [game.deck[j], game.deck[i]];
        }
        const next = (seed => { let st = seed >>> 0; const r = () => ((st = (st * 1664525 + 1013904223) >>> 0) / 2 ** 32); r.clone = () => { const c = next(st); return c; }; return r; });
        game.random = next(Math.floor(random() * 2 ** 32));
      }
      boundary();
    }
    if (!restored) throw new Error('Replay boundary was not reached');
    if (!game.winner) reason = 'turnLimit';
  } catch (error) {
    if (error !== limit && !error?.branchStop) {
      if(error instanceof Error) error.diagProgress={forcedUsed,resampled,turns}; if (resumeAction) throw error; // Never archive a human snapshot.
      fs.mkdirSync(diagnosticDirectory, { recursive: true });
      fs.writeFileSync(`${diagnosticDirectory}/failure-${seed}-${process.pid}-${Date.now()}.json`, JSON.stringify({ seed, start, turns, decisions, error: error.stack, current: game.current, turn: game.turn.state, teams: game.teams, players: game.players.map(p => ({ id:p.id,name:p.name,team:p.team,hero:p.hero.id,state:p.hero.state,handLimit:p.handLimit,hand:p.hand,covered:p.covered,statuses:p.statuses,healing:p.healing,energy:p.energy })), config, pendingDecision, replayPrefix:choices, reproduction:"node training/reproduce.mjs FAILURE.json", choices:diagnosticChoices, deck:game.deck.map(c => c.id), discard:game.discard.map(c => c.id), cards:[...game.cards.values()], log:game.log, publicHistory:game.publicHistory }, null, 2));
      throw error;
    }
    reason = error?.branchStop ? 'branchStop' : 'decisionLimit';
  } finally {
    game.recordPublicAction = recordPublicAction;
  }
  for (const team of Object.keys(game.teams)) publicBehavior.teams[team].end = publicTeamState(team);
  if (!resumeAction && game.inabilityArchives.length) fs.mkdirSync(diagnosticDirectory, { recursive: true });
  const inabilityForfeits = game.inabilityArchives.map((archive,index) => {
    if (resumeAction) return {skillId:archive.skillId};
    const file = `${diagnosticDirectory}/inability-forfeit-${seed}-${Date.now()}-${process.pid}-${index}.json`;
    fs.writeFileSync(file,JSON.stringify({...archive,config,revision,replayPrefix:choices,choices:diagnosticChoices,reproduction:'node training/reproduce.mjs ARCHIVE.json'},null,2),{flag:'wx'});
    return {file,skillId:archive.skillId,responsiblePlayerId:archive.responsiblePlayerId,targetId:archive.targetId};
  });
  // User ruling: inability forfeits are terminal losses, archived without
  // interrupting the training run. Other simulator errors still propagate.
  return { diagProgress, ...(phase2 ? { resampleTurn } : {}), seed, start, heroIds, revision, ruleVariant, inabilityForfeits, ...(capture ? {boundaries}:{}), ...(captureSeat != null || returnChoices ? {focalBoundaries, choices} : {}), forcedUsed, replayedDecisions:replay?.choices.length ?? 0,
    engineRequests, replayedEngineRequests, turns, replayedTurns: replay?.turns ?? 0, decisions, maxCandidates, kinds,
    ...(profile ? { profile: { ...timings, elapsedMs: performance.now()-started } } : {}), winner: game.winner, terminated: !!game.winner, truncated: !game.winner, truncationReason: reason,
    ...(trackPublicHands ? {publicHandEvents: game.publicHandMemory.events} : {}),
    publicBehavior, heroBehavior, skillNotesByForm, ...(capturePaidChoices ? {paidChoices} : {}), ...(firstActionValue ? {firstActionValue} : {}), ...(ultimateFrames ? {ultimateFrames} : {}),
    rewards: game.winner ? Object.fromEntries(game.players.map(player => [player.id, player.team === game.winner ? 1 : -1])) : null };
}

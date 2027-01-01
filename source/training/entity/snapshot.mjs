// Restore a recorded game state into a live engine (human game snapshots).
// The restored game includes hidden cards as recorded; callers that search
// from it must resample what the searching seat cannot see.
// Browser- and Node-compatible (no node:* imports).
import { Game } from '../../src/engine.js';

const ACTIVE_TRIGGER_BOOL_KEYS = [
  'hit', 'forcedHit', 'forceHitRequested', 'canCounter', 'canHolyLight', 'canDarkStrike',
  'bloodBlade', 'hadesTremor', 'puppetMissMode', 'disableHolyStrike', 'extraSpell',
  'moraleLoss', 'sameElement', 'specialAction', 'soulTransfer', 'requiresCounterSkill',
  'isCounter', 'shieldable', 'triggered',
];

const ACTIVE_TRIGGER_STR_KEYS = ['skillId', 'stage', 'purpose', 'damageType'];

const ACTIVE_TRIGGER_NUM_KEYS = [
  'amount', 'count', 'chainDepth', 'direction', 'point',
  'sourceHandCount', 'targetHandCount', 'battleRunes', 'magicRunes',
  'actual', 'drawCount',
];

const ACTIVE_TRIGGER_SEAT_KEYS = [
  'actorId', 'sourceId', 'targetId', 'chainOriginId', 'transferTargetId',
];

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function checkEqual(actual, expected, label) {
  if (actual !== expected) throw new Error(`Snapshot mismatch (${label}): expected ${expected}, got ${actual}`);
}

function isValidSeat(value) {
  return Number.isInteger(value) && value >= 0 && value < 6;
}

export function isPublicCardInGame(game, cardId) {
  if (typeof cardId !== 'string' || !game?.cards?.get) return false;
  const card = game.cards.get(cardId);
  if (!card) return false;
  if (card.publicIdentity === true) return true;
  const zone = card.location?.zone;
  if (zone === 'field') return true;
  if (zone === 'discard' && card.discardVisibility === 'public') return true;
  if (zone === 'covered' && card.coveredVisibility === 'public') return true;
  if (zone === 'status' && card.attachment?.data?.hidden !== true) return true;
  return false;
}

export function serializeActiveTrigger(game, trigger = game?.activeTrigger) {
  if (!trigger || typeof trigger !== 'object') return null;
  const rawCtx = trigger.context && typeof trigger.context === 'object' ? trigger.context : {};
  const context = {};

  for (const key of ACTIVE_TRIGGER_BOOL_KEYS) {
    if (typeof rawCtx[key] === 'boolean') context[key] = rawCtx[key];
  }
  for (const key of ACTIVE_TRIGGER_STR_KEYS) {
    if (typeof rawCtx[key] === 'string') context[key] = rawCtx[key];
  }
  for (const key of ACTIVE_TRIGGER_NUM_KEYS) {
    if (typeof rawCtx[key] === 'number' && Number.isFinite(rawCtx[key])) context[key] = rawCtx[key];
  }
  for (const key of ACTIVE_TRIGGER_SEAT_KEYS) {
    if (isValidSeat(rawCtx[key])) context[key] = rawCtx[key];
  }

  if (rawCtx.attackTraits && typeof rawCtx.attackTraits === 'object') {
    const elements = Array.isArray(rawCtx.attackTraits.elements)
      ? rawCtx.attackTraits.elements.filter(e => typeof e === 'string')
      : [];
    const fates = Array.isArray(rawCtx.attackTraits.fates)
      ? rawCtx.attackTraits.fates.filter(f => typeof f === 'string')
      : [];
    context.attackTraits = { elements, fates };
  }
  if (rawCtx.previousAttackTraits && typeof rawCtx.previousAttackTraits === 'object') {
    const fates = Array.isArray(rawCtx.previousAttackTraits.fates)
      ? rawCtx.previousAttackTraits.fates.filter(f => typeof f === 'string')
      : [];
    context.previousAttackTraits = { fates };
  }

  const rawCardId = typeof rawCtx.card?.id === 'string'
    ? rawCtx.card.id
    : (typeof rawCtx.cardId === 'string' ? rawCtx.cardId : null);
  if (rawCardId && isPublicCardInGame(game, rawCardId)) {
    context.cardId = rawCardId;
  }

  if (Array.isArray(rawCtx.selectedCardIds)) {
    const publicIds = [];
    for (const item of rawCtx.selectedCardIds) {
      const id = typeof item === 'string' ? item : (typeof item?.id === 'string' ? item.id : null);
      if (id && isPublicCardInGame(game, id)) publicIds.push(id);
    }
    if (publicIds.length) context.selectedCardIds = publicIds;
  }

  return {
    timing: typeof trigger.timing === 'string' ? trigger.timing : null,
    ownerId: isValidSeat(trigger.ownerId) ? trigger.ownerId : null,
    skillId: typeof trigger.skillId === 'string' ? trigger.skillId : null,
    context,
  };
}

export function serializePendingDamageSequences(sequences) {
  if (!Array.isArray(sequences)) return [];
  const out = [];
  for (const frame of sequences) {
    if (!frame || typeof frame !== 'object' || !Array.isArray(frame.remaining)) continue;
    const remaining = [];
    for (const hit of frame.remaining) {
      if (!hit || typeof hit !== 'object' || !isValidSeat(hit.targetId)) continue;
      remaining.push({
        targetId: hit.targetId,
        sourceId: isValidSeat(hit.sourceId) ? hit.sourceId : null,
        amount: typeof hit.amount === 'number' && Number.isFinite(hit.amount) ? hit.amount : 0,
        damageType: typeof hit.damageType === 'string' ? hit.damageType : null,
        skillId: typeof hit.skillId === 'string' ? hit.skillId : null,
      });
    }
    if (remaining.length) out.push({ remaining });
  }
  return out;
}

export function captureSnapshot(game) {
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
    activeTrigger: serializeActiveTrigger(game),
    pendingDamageSequences: serializePendingDamageSequences(game.pendingDamageSequences),
  }));
}

export function restoreSnapshot(config, s, {validated=false}={}) {
  const g = new Game({ ...config, ruleVariant: 'standard' });
  for (const p of s.players) {
    if (g.player(p.id).hero.id !== p.hero.id) {
      g.replaceHero(p.id, p.hero.id, structuredClone(p.hero.state));
      checkEqual(g.player(p.id).hero.id, p.hero.id, 'hero.id');
    }
    Object.assign(g.player(p.id).hero.state, structuredClone(p.hero.state));
    g.player(p.id).healing = p.healing; g.player(p.id).energy = { ...p.energy }; g.player(p.id).pendingOverflow = p.pendingOverflow;
  }
  checkEqual(g.cards.size, s.cards.length, 'cards.size');
  for (const c of [...g.cards.values()]) g.moveCard(c.id, { zone: 'outside' });
  for (const c of s.cards) {
    check(g.cards.has(c.id), `Snapshot references unknown card ${c.id}`);
    const card = g.cards.get(c.id);
    card.attachment = structuredClone(c.attachment);
    g.moveCard(c.id, c.location, { animate: false });
    card.coveredVisibility = c.coveredVisibility; card.discardVisibility = c.discardVisibility;
  }
  // Restore order within registered zones, without changing their membership.
  const order = (zone, ids) => {
    if (validated) {
      // Only for a frozen, already checked search root. Membership was
      // validated before the loop; restore the permutation without sorting.
      checkEqual(zone.length, ids.length, 'cached zone size');
      for (let i=0;i<ids.length;i++) zone[i]=g.cards.get(ids[i]);
      return;
    }
    const a = [...zone.map(c => c.id)].sort();
    const b = [...ids].sort();
    check(a.length === b.length && a.every((id, i) => id === b[i]), 'Snapshot zone membership mismatch');
    const rank = new Map(ids.map((id, i) => [id, i]));
    zone.sort((x, y) => rank.get(x.id) - rank.get(y.id));
  };
  g.teams = structuredClone(s.teams);
  for (const p of s.players) {
    const current = g.player(p.id);
    order(current.hand, p.hand.map(c => c.id));
    order(current.covered, p.covered.map(c => c.id));
    if (Array.isArray(p.statuses)) order(current.statuses, p.statuses.map(c => c.id));
    checkEqual(current.handLimit, p.handLimit, 'handLimit');
  }
  for (const zone of ['deck', 'discard', 'field', 'outside']) order(g[zone], s[zone]);
  g.current = s.current; g.winner = s.winner; g.turn.state = structuredClone(s.turn);
  g.turn.extraTurns = structuredClone(s.extraTurns ?? []); g.turn.followupTurns = structuredClone(s.followupTurns ?? []);
  g.turn.resumePlayerId = s.resumePlayerId;
  Object.assign(g.publicHistory, structuredClone(s.publicHistory));
  g.activeTrigger = s.activeTrigger ? serializeActiveTrigger(g, s.activeTrigger) : null;
  if (g.activeTrigger?.context?.cardId && isPublicCardInGame(g, g.activeTrigger.context.cardId)) {
    const restoredCard = g.cards.get(g.activeTrigger.context.cardId);
    if (restoredCard) g.activeTrigger.context.card = restoredCard;
  }
  g.pendingDamageSequences = Array.isArray(s.pendingDamageSequences)
    ? serializePendingDamageSequences(s.pendingDamageSequences)
    : [];
  g.pendingRuleEvents = []; if (!validated) g.assertCardLocations();
  return g;
}

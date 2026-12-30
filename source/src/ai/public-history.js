// Observation only: never stores hidden card identities, hidden traits, or deck order.
// Kept separately from presentation snapshots (which contain private hands).
export class PublicHistory {
  constructor(limit = 256) {
    this.limit = limit;
    this.sequence = 0;
    this.events = [];
    this.actions = [];
    this.actionSequence = 0;
    this.turnSummaries = [];
    this.turnSummaryLimit = 24;
  }
  _updateTurnSummary(event) {
    if (!event || !event.type) return;
    if (event.type === 'turn' && event.playerId != null) {
      this.turnSummaries.push({
        actorId: event.playerId,
        mainAction: 'other',
        dmgDealt: 0,
        redMoraleDelta: 0,
        blueMoraleDelta: 0,
        refinedStones: 0,
        paidSkills: 0,
        lightsSpent: 0,
        shieldsNet: 0,
        cupsGained: 0,
      });
      if (this.turnSummaries.length > this.turnSummaryLimit) this.turnSummaries.shift();
      return;
    }
    const cur = this.turnSummaries.at(-1);
    if (!cur) return;
    const t = event.type;
    if (t === 'attack' && !event.counter && cur.mainAction === 'other') cur.mainAction = 'attack';
    else if ((t === 'spell' || t === 'magic') && cur.mainAction === 'other') cur.mainAction = 'spell';
    else if (t === 'skillAction' && cur.mainAction === 'other') cur.mainAction = 'skill';
    else if (t === 'synthesize') {
      if (cur.mainAction === 'other') cur.mainAction = 'synthesize';
      cur.cupsGained += 1;
    } else if (t === 'refine') {
      if (cur.mainAction === 'other') cur.mainAction = 'refine';
      cur.refinedStones += Math.max(0, Number(event.gem ?? 0)) + Math.max(0, Number(event.crystal ?? 0));
    } else if (t === 'stones' && cur.mainAction === 'other' && (event.gem > 0 || event.crystal > 0)) {
      cur.mainAction = 'purchase';
    } else if (t === 'forfeit' && cur.mainAction === 'other') {
      cur.mainAction = 'unable';
    } else if (t === 'damage' && (event.amount ?? 0) > 0) {
      cur.dmgDealt += Number(event.amount);
    } else if (t === 'morale' && event.amount) {
      if (event.team === 'red') cur.redMoraleDelta += Number(event.amount);
      else if (event.team === 'blue') cur.blueMoraleDelta += Number(event.amount);
    } else if (t === 'energy' && ((event.gem ?? 0) < 0 || (event.crystal ?? 0) < 0)) {
      cur.paidSkills += 1;
    } else if (t === 'response' && event.card === 'holyLight') {
      cur.lightsSpent += 1;
    } else if (t === 'effect' && event.effectId === 'holyShield') {
      if (event.result === 'attached') cur.shieldsNet += 1;
      else if (event.result === 'removed') cur.shieldsNet -= 1;
    }
  }
  // A separate bounded stream preserves frozen policies' legacy event window.
  action(event) {
    this.actions.push(Object.freeze({ ...event, ...Object.fromEntries(['elements','fates','uniqueSkills'].filter(k=>event[k]).map(k=>[k,Object.freeze([...event[k]])])), sequence: ++this.actionSequence }));
    if(this.actions.length > this.limit) this.actions.shift();
    this._updateTurnSummary(event);
  }
  append(event) {
    this.events.push(Object.freeze({ ...event, sequence: ++this.sequence }));
    if (this.events.length > this.limit) this.events.shift();
  }
  move(from, to, publicTraits = null) {
    if (from.zone === 'hand') this.append({ type: 'leave', playerId: from.playerId, elements: publicTraits ? Object.freeze([...publicTraits.elements]) : null });
    if (to.zone === 'hand') this.append({ type: 'gain', playerId: to.playerId });
  }
  attack(context, game = null) {
    // Forced hits, lightning/storm restrictions and shields are not evidence of a missing element.
    if (context.forcedHit || !context.canCounter || context.card.name === 'darkStrike') return;
    let acceptCost = 0;
    if (game) {
      const target = game.player(context.targetId), actor = game.player(context.actorId);
      let amount = context.amount ?? 2;
      if (actor.hero.id === 'berserker' && actor.hero.skills.length) {
        amount += Number(context.sourceHandCount > 3);
        if (context.bloodBlade) amount += target.hand.length === 2 ? 2 : target.hand.length === 3 ? 1 : 0;
      }
      const heal = Math.min(target.healing, target.hero.id === 'priest' ? 1 : amount);
      acceptCost = Math.max(0, target.hand.length + amount - heal - target.handLimit);
    }
    this.append({
      type: 'unanswered',
      playerId: context.targetId,
      elements: Object.freeze([...context.attackTraits.elements]),
      acceptCost,
      canHolyLight: context.canHolyLight !== false,
    });
  }
}

const cache = new WeakMap();
export function publicBeliefs(game) {
  const history = game.publicHistory;
  if (!history) return new Map();
  const previous = cache.get(history);
  if (previous?.sequence === history.sequence) return previous.beliefs;
  // Recompute a bounded window; no persistence across games, resets or hidden-state access.
  const beliefs = new Map();
  for (const event of history.events) {
    if (event.type === 'turn') {
      for (const gap of beliefs.values()) for (const key of Object.keys(gap)) gap[key] *= 0.92;
      continue;
    }
    if (!beliefs.has(event.playerId)) beliefs.set(event.playerId, {});
    const gap = beliefs.get(event.playerId);
    const decay = event.type === 'gain' ? 0.62 : event.type === 'leave' ? 0.88 : 1;
    for (const key of Object.keys(gap)) gap[key] *= decay;
    if (event.type === 'unanswered') {
      for (const element of event.elements) gap[element] = Math.min(0.7, (gap[element] ?? 0) + 0.35 * (1 - (gap[element] ?? 0)));
      gap.light = Math.min(0.5, (gap.light ?? 0) + 0.12);
    } else if (event.type === 'leave' && event.elements) {
      for (const element of event.elements) gap[element] = Math.min(0.7, (gap[element] ?? 0) + 0.10);
    }
  }
  cache.set(history, { sequence: history.sequence, beliefs });
  return beliefs;
}

const tacticalCache = new WeakMap();
const ORDINARY_ELEMENTS = ['water', 'fire', 'wind', 'thunder', 'earth'];
const NEGATIVE_EFFECTS = new Set([
  'weakness', 'poison', 'sharedFate', 'fivefoldBinding',
  'waterSeal', 'fireSeal', 'windSeal', 'thunderSeal', 'earthSeal',
]);

// Reconstruct or return bounded public turn summaries (supports legacy snapshots lacking turnSummaries).
export function summarizePublicTurns(game, maxTurns = 12) {
  const history = game?.publicHistory;
  if (!history) return [];
  if (Array.isArray(history.turnSummaries) && history.turnSummaries.length > 0) {
    return history.turnSummaries.slice(-maxTurns);
  }
  const tmp = new PublicHistory(history.limit ?? 256);
  for (const act of history.actions ?? []) tmp._updateTurnSummary(act);
  return tmp.turnSummaries.slice(-maxTurns);
}

// Calibrated V3.4 public open-door ("空门") and ally focus-fire tracker.
// Uses strictly public history events/actions; never accesses hidden hands or deck.
// S6-1A: keeps legacy `missing` untouched for backward compatibility while also exposing
// decoupled `unansweredMissing` (strictly true unanswered attacks, zero leave pollution)
// and `leaveMissing` (strictly public card departures).
export function publicTacticalBeliefs(game) {
  const history = game.publicHistory;
  if (!history) {
    return {
      missing: new Map(),
      relay: new Map(),
      recentFocus: new Map(),
      unansweredMissing: new Map(),
      leaveMissing: new Map(),
    };
  }
  const prev = tacticalCache.get(history);
  if (prev?.sequence === history.sequence && prev?.actionSequence === history.actionSequence) {
    return prev.value;
  }
  const missing = new Map();
  const relay = new Map();
  const unansweredMissing = new Map();
  const leaveMissing = new Map();
  const ensure = (map, id) => {
    let entry = map.get(id);
    if (!entry) { entry = {}; map.set(id, entry); }
    return entry;
  };
  for (const event of history.events) {
    if (event.type === 'turn') {
      for (const gap of missing.values()) for (const k of Object.keys(gap)) gap[k] *= 0.95;
      for (const rel of relay.values()) for (const k of Object.keys(rel)) rel[k] *= 0.78;
      for (const gap of unansweredMissing.values()) for (const k of Object.keys(gap)) gap[k] *= 0.95;
      for (const gap of leaveMissing.values()) for (const k of Object.keys(gap)) gap[k] *= 0.95;
      continue;
    }
    const gap = ensure(missing, event.playerId);
    const rel = ensure(relay, event.playerId);
    const uGap = ensure(unansweredMissing, event.playerId);
    const lGap = ensure(leaveMissing, event.playerId);
    if (event.type === 'gain') {
      // ~16% per element in the 150-card deck => drawing 2 cards leaves ~70% chance still missing.
      for (const k of Object.keys(gap)) gap[k] *= 0.84;
      for (const k of Object.keys(rel)) rel[k] *= 0.86;
      for (const k of Object.keys(uGap)) uGap[k] *= 0.84;
      for (const k of Object.keys(lGap)) lGap[k] *= 0.84;
    } else if (event.type === 'leave') {
      for (const k of Object.keys(gap)) gap[k] *= 0.94;
      for (const k of Object.keys(uGap)) uGap[k] *= 0.94;
      for (const k of Object.keys(lGap)) lGap[k] *= 0.94;
      if (event.elements) {
        for (const element of event.elements) {
          if (ORDINARY_ELEMENTS.includes(element) || element === 'light') {
            gap[element] = Math.min(0.92, (gap[element] ?? 0) + 0.10 * (1 - (gap[element] ?? 0)));
            lGap[element] = Math.min(0.92, (lGap[element] ?? 0) + 0.10 * (1 - (lGap[element] ?? 0)));
          }
        }
      }
    } else if (event.type === 'unanswered') {
      const acceptCost = Number(event.acceptCost ?? 0);
      const evidence = acceptCost > 0
        ? Math.min(0.88, 0.62 + 0.10 * acceptCost)
        : 0.45;
      const lightEv = acceptCost > 0 ? 0.45 : 0.18;
      for (const element of event.elements ?? []) {
        if (ORDINARY_ELEMENTS.includes(element)) {
          gap[element] = Math.min(0.95, (gap[element] ?? 0) + evidence * (1 - (gap[element] ?? 0)));
          uGap[element] = Math.min(0.95, (uGap[element] ?? 0) + evidence * (1 - (uGap[element] ?? 0)));
          rel[element] = Math.max(rel[element] ?? 0, acceptCost > 0 ? 1.0 : 0.85);
        }
      }
      if (event.canHolyLight !== false) {
        gap.light = Math.min(0.88, (gap.light ?? 0) + lightEv * (1 - (gap.light ?? 0)));
        uGap.light = Math.min(0.88, (uGap.light ?? 0) + lightEv * (1 - (uGap.light ?? 0)));
      }
    }
  }

  // Track recent public enemy-inflicted offensive pressure (damage, shield break, debuffs) per target.
  const recentFocus = new Map();
  const isEnemyAction = (srcId, dstId) => {
    if (dstId == null || srcId == null || srcId === dstId) return false;
    const src = game.players?.[srcId], dst = game.players?.[dstId];
    return !!(src && dst && src.team !== dst.team);
  };
  const bumpFocus = (id, strength) => {
    if (id == null) return;
    recentFocus.set(id, Math.min(1.5, Math.max(recentFocus.get(id) ?? 0, strength)));
  };
  for (const act of history.actions) {
    if (act.type === 'turn') {
      for (const [id, val] of recentFocus.entries()) {
        const next = val * 0.78;
        if (next < 0.02) recentFocus.delete(id);
        else recentFocus.set(id, next);
      }
      continue;
    }
    if (act.type === 'damage' && (act.amount ?? 0) > 0 && isEnemyAction(act.sourceId, act.targetId)) {
      bumpFocus(act.targetId, Math.min(1.2, 0.45 + 0.25 * act.amount));
    } else if (act.type === 'effect' && act.effectId === 'holyShield' && act.result === 'removed' && act.playerId != null && (act.sourceId == null || isEnemyAction(act.sourceId, act.playerId))) {
      bumpFocus(act.playerId, 0.75);
    } else if (act.type === 'effect' && act.result === 'attached' && NEGATIVE_EFFECTS.has(act.effectId) && isEnemyAction(act.sourceId ?? act.playerId, act.targetId)) {
      bumpFocus(act.targetId, act.effectId === 'sharedFate' ? 1.1 : 0.7);
    }
  }

  const value = { missing, relay, recentFocus, unansweredMissing, leaveMissing };
  tacticalCache.set(history, { sequence: history.sequence, actionSequence: history.actionSequence, value });
  return value;
}

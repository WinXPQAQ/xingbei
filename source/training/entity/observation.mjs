import {allyFlags,synthFlags} from './s9-coord.mjs';
export {TEAM_COORD_V42_SENTINEL,TEAM_COORD_V42_SYMBOLS} from './s9-coord.mjs';
import { hiddenEffectFor } from "../../src/card-visibility.js";
import { createDeck } from "../../src/cards.js";
import { playableCards } from "../../src/playable-cards.js";
import { describeActivationInteractions } from "../../src/ai/activation-interactions.js";
import { estimateActionCapabilities } from '../../src/ai/action-capability.js';
import { declaredState } from './hero-state.mjs';
import { publicBeliefs, publicTacticalBeliefs, summarizePublicTurns } from '../../src/ai/public-history.js';

// entities-v7 additions (zero-initialized in migrated checkpoints):
// - per player: public evidence that they lack an element (no hidden state;
//   'unanswered' attacks and public departures, as in the rule AI's beliefs);
// - observer only: shape of the own hand for set-based skills (largest
//   same-element group, number of distinct elements over all own cards).
const V3_STONE_OPTIONS = new Set(['adventurerParadise', 'trickParadiseCost', 'graceStones', 'shadowMeteor',
  'wishStone', 'banishingStone', 'warGodRadiance']);
const BELIEF_ELEMENTS = ['water', 'fire', 'wind', 'thunder', 'earth', 'light'];
const RELAY_ELEMENTS = ['water', 'fire', 'wind', 'thunder', 'earth'];
const ALL_ELEMENTS = ['dark', 'water', 'fire', 'wind', 'thunder', 'earth', 'light'];
const COUNTED_SPELLS = ['holyLight', 'magicBullet', 'holyShield', 'poison', 'weakness'];
const BASE_DECK_TOTALS = (() => {
  const elements = Object.fromEntries(ALL_ELEMENTS.map(e => [e, 0]));
  const spells = Object.fromEntries(COUNTED_SPELLS.map(n => [n, 0]));
  let total = 0, attack = 0;
  for (const card of createDeck()) {
    total++;
    if (card.element && Object.prototype.hasOwnProperty.call(elements, card.element)) elements[card.element]++;
    if (card.type === 'attack') attack++;
    if (Object.prototype.hasOwnProperty.call(spells, card.name)) spells[card.name]++;
  }
  return Object.freeze({ total, attack, elements: Object.freeze(elements), spells: Object.freeze(spells) });
})();
export const SHAPE_SYMBOLS = ['number:handSameGroup', 'number:handDistinct',
  ...BELIEF_ELEMENTS.map(element => `number:missing_${element}`)];
export const TACTICAL_V34_SENTINEL = 'number:candMissingMatch';
export const TACTICAL_V34_SYMBOLS = Object.freeze([
  'number:recentFocus',
  'number:effectiveToughness',
  ...RELAY_ELEMENTS.map(element => `number:relay_${element}`),
  'number:candMissingMatch',
  'number:candUncounterable',
  'number:candLightMissing',
  'number:candRelayMatch',
  'number:candAllyFocus',
  'number:candTargetHandSpace',
  'number:candTargetNoShield',
  'number:candPredictedOverflow',
  'number:candMaxEnemyMissing',
  'number:candMaxRelayMatch',
  'number:candTeamStoneRatio',
  'number:candTeamStoneFull',
  'number:candOwnHasEnergy',
]);
export const CARD_COUNT_V36_SENTINEL = 'number:unseen_light';
export const CARD_COUNT_V36_SYMBOLS = Object.freeze([
  ...ALL_ELEMENTS.map(element => `number:unseen_${element}`),
  'number:unseen_total',
  'number:unseen_attack',
  ...COUNTED_SPELLS.map(name => `number:unseen_${name}`),
  'number:unseen_holyLight_ratio',
  'number:unseen_attack_ratio',
  ...ALL_ELEMENTS.map(element => `number:known_${element}`),
  'number:known_attack',
  'number:known_holyLight',
  'number:known_magicBullet',
]);
export const REFINE_V41_SENTINEL = 'number:candTeamGemRatio';
export const REFINE_V41_SYMBOLS = Object.freeze([
    'number:candTeamGemRatio',
    'number:candTeamCrystalRatio',
    'number:candTeamHasGem',
    'number:candTeamGemShare',
    'number:candOwnEnergySpace',
    'number:candOwnGemCount',
    'number:candOwnCrystalCount',
    'number:candRefineCrystalOnly',
]);
export const TACTICAL_V38_SENTINEL = 'number:enemySynthThreat';
export const TACTICAL_V38_SYMBOLS = Object.freeze([
  'number:enemySynthThreat',
  'number:actsBeforeNextAlly',
  'number:candBlocksLethalSynth',
  'number:candImmediateSynthWin',
  'number:candLeavesLethalOpen',
  'number:candEnergyDeficit',
]);
export const OBS_V40_SENTINEL = 'number:candAllyHandSpace';
export const OBS_V40_SYMBOLS = Object.freeze([
  'number:unansweredMissingCount',
  'number:maxUnansweredMissing',
  'number:candEnemyUnansweredMatch',
  'number:candMaxEnemyUnanswered',
  'number:candAllyMissingRisk',
  'number:candAllyHighRiskMissing',
  'number:candAllyOverflowDanger',
  'number:candIsSelf',
  'number:candAllyHandSpace',
  'number:candAllyHealing',
  'number:candAllyHealingHeadroom',
  'number:candAllyHasShield',
  'number:candAllyDebuffCount',
  'number:candAllyEnergySpace',
  'number:candAllyOpenDoorScore',
  'number:teamPersonalEnergyTotal',
  'number:allyWithEnergyCount',
  'number:allyRefinedRecentCount',
  'number:candRefineUnlocksPaidSkill',
  'number:candRefineLeavesTeamStones',
  'number:candEnemyMoralePressure',
]);
export const HISTORY_V40_SENTINEL = 'kind=turnSummary';
export const HISTORY_V40_LEGACY_SENTINEL = 'meta:keepLegacyHistory32';
export const CLEAN_MISSING_V40_SENTINEL = 'meta:cleanUnansweredMissing';
export const HISTORY_V40_SYMBOLS = Object.freeze([
  'kind=turnSummary',
  'mainAction=attack',
  'mainAction=spell',
  'mainAction=skill',
  'mainAction=purchase',
  'mainAction=synthesize',
  'mainAction=refine',
  'mainAction=unable',
  'mainAction=other',
  'number:turnDmgDealt',
  'number:turnMoraleDelta',
  'number:turnRefinedStones',
  'number:turnPaidSkills',
  'number:turnLightsSpent',
  'number:turnShieldsBroken',
  'number:turnCupsGained',
]);

const NEGATIVE_STATUS_EFFECTS = new Set([
  'weakness', 'poison', 'sharedFate', 'fivefoldBinding',
  'waterSeal', 'fireSeal', 'windSeal', 'thunderSeal', 'earthSeal',
]);

const energyNeedsCache = new Map();
function collectFnSource(obj, seen = new Set()) {
  if (!obj || typeof obj !== 'object' || seen.has(obj)) return '';
  seen.add(obj);
  let out = '';
  for (const val of Object.values(obj)) {
    if (typeof val === 'function') out += val.toString() + '\n';
    else if (val && typeof val === 'object' && !Array.isArray(val)) out += collectFnSource(val, seen);
  }
  return out;
}

// Pure dynamic skill introspection for paid-skill energy thresholds (zero hardcoded hero tables).
export function heroEnergyNeeds(player) {
  const skills = player.getSkills();
  const skillIds = skills.map(({ skill }) => (typeof skill === 'string' ? skill : skill?.id ?? '')).join(',');
  const cacheKey = `${player.hero.id}|${skillIds}`;
  const cached = energyNeedsCache.get(cacheKey);
  if (cached) return cached;
  let needsGem = false, acceptsCrystal = false;
  let minGemCost = Infinity, minAnyCost = Infinity;
  const scanSource = src => {
    if (!src) return;
    for (const m of src.matchAll(/(?:paySkillEnergy|canPayEnergy|payEnergy|hasEnergy)\([^,]+,\s*['"]gem['"](?:\s*,\s*(\d+))?|energy\s*:\s*['"]gem['"]|energy\.gem\s*>=\s*(\d+)|energy\.gem\s*>\s*(\d+)/g)) {
      needsGem = true;
      const cost = m[1] ? Number(m[1]) : m[2] ? Number(m[2]) : m[3] ? Number(m[3]) + 1 : 1;
      if (cost > 0 && cost < minGemCost) minGemCost = cost;
    }
    for (const m of src.matchAll(/(?:paySkillEnergy|canPayEnergy|payEnergy|hasEnergy)\([^,]+,\s*['"](?:crystal|any)['"](?:\s*,\s*(\d+))?|(?:paySkillEnergy|canPayEnergy|payEnergy|hasEnergy)\([^,]+,\s*(\d+)\s*[,)]|energy\s*:\s*['"](?:crystal|any)['"]|energy\.crystal\s*>=\s*(\d+)|energy\.crystal\s*>\s*(\d+)|energyTotal\([^)]*\)\s*>=\s*(\d+)/g)) {
      acceptsCrystal = true;
      const cost = m[1] ? Number(m[1]) : m[2] ? Number(m[2]) : m[3] ? Number(m[3]) : m[4] ? Number(m[4]) + 1 : m[5] ? Number(m[5]) : 1;
      if (cost > 0 && cost < minAnyCost) minAnyCost = cost;
    }
  };
  for (const { skill } of skills) {
    if (skill && typeof skill === 'object') scanSource(collectFnSource(skill));
  }
  const proto = Object.getPrototypeOf(player.hero);
  if (proto) {
    for (const k of Object.getOwnPropertyNames(proto)) {
      if (k !== 'constructor' && typeof proto[k] === 'function') scanSource(proto[k].toString());
    }
  }
  const result = Object.freeze({
    needsGem,
    acceptsCrystal,
    minGemCost: Number.isFinite(minGemCost) ? minGemCost : 1,
    minAnyCost: Number.isFinite(minAnyCost) ? minAnyCost : 1,
  });
  energyNeedsCache.set(cacheKey, result);
  return result;
}
function handShape(game, player) {
  const counts = new Map();
  for (const card of player.hand) for (const element of card.getTraits({ game, playerId: player.id }).elements)
    counts.set(element, (counts.get(element) ?? 0) + 1);
  return { handSameGroup: Math.max(0, ...counts.values()), handDistinct: counts.size };
}

export const ENTITY_SCHEMA = 'entities-v7';
const snapshotKeys = new WeakMap();
export const entitySnapshotKey = observation => snapshotKeys.get(observation);
// Trusted boundary. Only explicitly visible fields leave this module. Entity
// references are local array offsets, never engine card IDs or deck positions.
function buildEntityState({ game, playerId, request }, tacticalV34 = false, cardCountV36 = false, tacticalV38 = false, obsV40 = false, historyV40 = false, keepLegacyHistory32 = false, teamCoordV42 = false) {
  const entities = [], cards = new Map(), skills = new Map(), publicPlayers = [], seenBasicIds = new Set();
  const seat = id => (id - playerId + 6) % 6;
  const playerRef = id => id == null ? [] : [seat(id)];
  const ownTeam = game.player(playerId).team;
  const side = team => team === ownTeam ? 'own' : 'opponent';
  const add = (kind, categorical = {}, numbers = {}, refs = {}) => {
    entities.push({ kind, categorical, numbers, refs }); return entities.length - 1;
  };
  for (let offset = 0; offset < 6; offset++) {
    const p = game.player((playerId + offset) % 6);
    add('player', { hero: p.hero.id, team: side(p.team) }, { seat: offset,
      coveredCount: p.covered.length, handCount: p.hand.length, handLimit: p.handLimit, healing: p.healing,
      healingLimit: game.getHealingLimit(p.id), energyLimit: game.getEnergyLimit(p.id),
      gem: p.energy.gem, crystal: p.energy.crystal });
    if(teamCoordV42 && offset && p.team===ownTeam)Object.assign(entities[offset].numbers,allyFlags(game,p,offset,heroEnergyNeeds(p)));
  }
  const recentTurns6 = obsV40 ? summarizePublicTurns(game, 6) : null;
  for (const [team, data] of Object.entries(game.teams)) {
    const teamNumbers = { morale: data.morale, cups: data.cups,
      gem: game.stoneCounts(team).gem, crystal: game.stoneCounts(team).crystal };
    if (obsV40 && team === ownTeam) {
      let personalEnergySum = 0;
      let allyWithEnergy = 0;
      for (const p of game.players) {
        if (p.team !== ownTeam) continue;
        const tot = p.energy.gem + p.energy.crystal;
        personalEnergySum += tot;
        if (p.id !== playerId && tot >= 1) allyWithEnergy++;
      }
      const refinedAllies = new Set();
      for (const ts of recentTurns6) {
        if (ts.actorId !== playerId && game.player(ts.actorId)?.team === ownTeam && ts.refinedStones > 0) {
          refinedAllies.add(ts.actorId);
        }
      }
      teamNumbers.teamPersonalEnergyTotal = personalEnergySum / 9;
      teamNumbers.allyWithEnergyCount = allyWithEnergy;
      teamNumbers.allyRefinedRecentCount = refinedAllies.size;
    }
    add('team', { team: side(team) }, teamNumbers);
  }
  const addCard = card => {
    if (cards.has(card.id)) return cards.get(card.id);
    const owner = card.location.playerId;
    const hidden = hiddenEffectFor(card,playerId) && !(request.playerId===playerId && request.revealedCards?.some(c=>c.id===card.id));
    const traits = hidden ? {elements:[],fates:[]} : card.getTraits({ game, playerId: owner ?? playerId });
    const pile = card.location.zone === 'covered' ? card.location.pile : null;
    const numbers = {};
    // Public notes are an ordered score: first/second/third notes determine
    // different parts of the movement, and the oldest note leaves first.
    if (pile === 'notes' && card.coveredVisibility === 'public') {
      numbers.pilePosition = game.player(owner).covered
        .filter(note => note.location.pile === 'notes').findIndex(note => note.id === card.id);
    }
    const index = add('card', { name: hidden ? "hiddenEffect" : card.name, type: hidden ? null : card.type, category: hidden ? null : card.category,
      zone: card.location.zone, pile, elements: [...traits.elements], fates: [...traits.fates], uniqueSkills: hidden ? [] : [...card.uniqueSkills],
      effect: card.attachment?.effectId ?? null, sourceSkill: card.attachment?.sourceSkillId ?? null }, numbers,
      { owner: playerRef(owner), source: playerRef(card.attachment?.sourcePlayerId) });
    if (!hidden && card.category === 'basic' && !(card.location.zone === 'discard' && card.discardVisibility === 'hidden')) seenBasicIds.add(card.id);
    cards.set(card.id, index); return index;
  };
  game.player(playerId).hand.forEach(addCard);
  game.player(playerId).covered.filter(c => c.coveredVisibility !== "concealed").forEach(addCard);
  [...game.cards.values()].filter(c => c.publicIdentity).forEach(addCard);
  for (const p of game.players) p.covered.filter(c => c.coveredVisibility === 'public').forEach(addCard);
  if (request.playerId === playerId) (request.revealedCards ?? []).forEach(addCard);
  for (let offset = 0; offset < 6; offset++) game.player((playerId + offset) % 6).statuses.forEach(addCard);
  game.field.forEach(addCard);
  game.discard.filter(card => card.discardVisibility === 'public').forEach(addCard);
  for (let offset = 0; offset < 6; offset++) {
    const p = game.player((playerId + offset) % 6);
    const skillIds = [];
    for (const { skill } of p.getSkills()) {
      const id = typeof skill === 'string' ? skill : skill.id;
      skillIds.push(id);
      skills.set(`${p.id}:${id}`, add('skill', { skill: id }, {}, { owner: playerRef(p.id) }));
    }
    const fields = declaredState(p, playerId);
    publicPlayers.push({ id: p.id, team: p.team, hero: p.hero.id, skillIds, coveredCount: p.covered.length,
      heroState: Object.fromEntries(fields.filter(f => f.visibility === 'public' && ['number', 'enum', 'boolean'].includes(f.type)).map(f => [f.key, f.value])) });
    for (const field of fields) {
      const refs = { owner: playerRef(p.id) };
      // A public skill can still be resolving after its card has moved into
      // another seat's hidden zone. Link only entities visible to this observer.
      if (field.type === 'card' && field.value != null) {
        const card = game.cards.get(field.value);
        if (!card) throw new Error(`State references unknown card: ${field.key}`);
        if (cards.has(card.id)) refs.card = [cards.get(card.id)];
        else if (card.location.zone === 'outside') refs.card = [addCard(card)];
      }
      if (field.type === 'player') refs.target = playerRef(field.value);
      if (field.type === 'players') refs.participants = field.value.map(seat);
      add('heroState', { field: field.key, value: ['enum','boolean'].includes(field.type) ? field.value : null },
        field.type === 'number' ? { value: field.value } : {}, refs);
    }
  }
  const owner = game.player(playerId);
  const knownCard = card => {
    const traits = card.getTraits({ game, playerId });
    return { name: card.name, type: card.type, elements: [...traits.elements],
      fates: [...traits.fates], uniqueSkills: [...card.uniqueSkills], reserve: card.location.zone !== 'hand' };
  };
  const actionQuery = game.turn.state?.playerId === playerId && !game.turn.state.completed && !game.turn.state.actionType;
  const legal = actionQuery ? game.legalCards(playerId) : [];
  const drawSpecial = actionQuery && game.canDrawSpecial(playerId);
  const capabilityState = {
    observer: playerId,
    teams: Object.fromEntries(Object.entries(game.teams).map(([team, data]) => [team, { morale: data.morale, cups: data.cups }])),
    publicBarriers: game.players.filter(player => player.hero.id === 'barrierMaster').map(player => ({ id: player.id,
      cards: player.covered.filter(card => card.coveredVisibility === 'public' && card.location.pile === 'barrier')
        .map(card => ({ name: card.name, elements: [...card.getTraits({ game, playerId: player.id }).elements] })) })),
    players: publicPlayers.map(player => {
      const original = game.player(player.id);
      return { ...player, count: original.hand.length, limit: original.handLimit,
        healing: original.healing, energy: { ...original.energy },
        effects: original.statuses.map(card => ({ name: card.attachment?.effectId, category: card.category })),
        ...(player.id === playerId ? { hand: playableCards(owner).filter(card => cards.has(card.id)).map(knownCard),
          action: actionQuery ? {
            attacks: legal.filter(entry => entry.card.type === 'attack').length,
            spells: legal.filter(entry => entry.card.type === 'spell').length,
            skills: game.legalSkillActions(playerId).length,
            purchase: drawSpecial,
            synthesize: drawSpecial && game.stoneCounts(owner.team).total >= 3,
            refine: game.canRefine(playerId),
          } : null } : {}),
      };
    }),
  };
  for (const capability of estimateActionCapabilities(capabilityState))
    Object.assign(entities[seat(capability.playerId)].numbers, capability.numbers);
  const tactical = (tacticalV34 || obsV40) ? publicTacticalBeliefs(game) : null;
  const beliefs = tactical ? tactical.missing : publicBeliefs(game);
  for (let offset = 0; offset < 6; offset++) {
    const id = (playerId + offset) % 6, gap = offset ? beliefs.get(id) ?? {} : {};
    for (const element of BELIEF_ELEMENTS) if (gap[element]) entities[offset].numbers[`missing_${element}`] = gap[element];
    if (tacticalV34 && tactical) {
      const targetPlayer = game.player(id);
      const handSpace = Math.max(0, targetPlayer.handLimit - targetPlayer.hand.length);
      const hasShield = targetPlayer.getStatus('holyShield').length > 0;
      entities[offset].numbers.effectiveToughness = handSpace + targetPlayer.healing + (hasShield ? 2 : 0);
      const focusVal = tactical.recentFocus.get(id) ?? 0;
      if (focusVal > 0) entities[offset].numbers.recentFocus = focusVal;
      if (offset) {
        const rel = tactical.relay.get(id) ?? {};
        for (const element of RELAY_ELEMENTS) if (rel[element]) entities[offset].numbers[`relay_${element}`] = rel[element];
      }
    }
    if (obsV40 && tactical) {
      const uGap = tactical.unansweredMissing.get(id) ?? {};
      let uCount = 0, maxU = 0;
      for (const element of RELAY_ELEMENTS) {
        const v = uGap[element] ?? 0;
        if (v > 0.35) uCount++;
        if (v > maxU) maxU = v;
      }
      if (uCount > 0) entities[offset].numbers.unansweredMissingCount = uCount;
      if (maxU > 0) entities[offset].numbers.maxUnansweredMissing = maxU;
    }
  }
  Object.assign(entities[0].numbers, handShape(game, game.player(playerId)));
  const v38Meta = tacticalV38 ? (() => {
    const enemyTeam = ownTeam === 'red' ? 'blue' : 'red';
    const ownData = game.teams[ownTeam];
    const enemyData = game.teams[enemyTeam];
    const enemyStones = game.stoneCounts(enemyTeam).total;
    const enemySynthLethal = ownData.morale <= 1 || enemyData.cups >= 4;
    const ownSynthWins = enemyData.morale <= 1 || ownData.cups >= 4;
    let firstAllyOffset = 6;
    for (let offset = 1; offset < 6; offset++) {
      if (game.player((playerId + offset) % 6).team === ownTeam) {
        firstAllyOffset = offset;
        break;
      }
    }
    const synthThreats = new Map();
    let maxActsBeforeThreat = 0;
    let hasImmediateLethalEnemy = false;
    for (let offset = 1; offset < 6; offset++) {
      const p = game.player((playerId + offset) % 6);
      if (p.team !== enemyTeam) continue;
      const actsBefore = offset < firstAllyOffset;
      if (actsBefore) entities[offset].numbers.actsBeforeNextAlly = 1;
      if (enemyStones >= 3 && p.hand.length <= p.handLimit - 3) {
        const threat = (enemySynthLethal ? 2.0 : 1.0) / offset;
        entities[offset].numbers.enemySynthThreat = threat;
        synthThreats.set(p.id, { threat, lethal: enemySynthLethal, actsBefore });
        if (actsBefore) {
          if (threat > maxActsBeforeThreat) maxActsBeforeThreat = threat;
          if (enemySynthLethal) hasImmediateLethalEnemy = true;
        }
      }
    }
    return { synthThreats, maxActsBeforeThreat, hasImmediateLethalEnemy, ownSynthWins };
  })() : null;
  const pilesNumbers = { deckCount: game.deck.length, discardCount: game.discard.length };
  if (cardCountV36) {
    const unseenElements = { ...BASE_DECK_TOTALS.elements };
    const unseenSpells = { ...BASE_DECK_TOTALS.spells };
    let unseenTotal = BASE_DECK_TOTALS.total;
    let unseenAttack = BASE_DECK_TOTALS.attack;
    for (const cardId of seenBasicIds) {
      const card = game.cards.get(cardId);
      if (!card || card.category !== 'basic') continue;
      unseenTotal--;
      if (card.element && Object.prototype.hasOwnProperty.call(unseenElements, card.element)) unseenElements[card.element]--;
      if (card.type === 'attack') unseenAttack--;
      if (Object.prototype.hasOwnProperty.call(unseenSpells, card.name)) unseenSpells[card.name]--;
    }
    for (let offset = 1; offset < 6; offset++) {
      const p = game.player((playerId + offset) % 6);
      const knownElements = Object.fromEntries(ALL_ELEMENTS.map(e => [e, 0]));
      let knownAttack = 0, knownHolyLight = 0, knownMagicBullet = 0;
      // 1. Public-identity cards in hand (already subtracted via seenBasicIds).
      for (const card of p.hand) {
        if (!card.publicIdentity) continue;
        const printed = card.getPrintedTraits();
        for (const el of printed.elements) {
          if (Object.prototype.hasOwnProperty.call(knownElements, el)) knownElements[el]++;
        }
        if (card.type === 'attack') knownAttack++;
        if (card.name === 'holyLight') knownHolyLight++;
        if (card.name === 'magicBullet') knownMagicBullet++;
      }
      // 2. Non-publicIdentity revealed faces tracked purely by printed face multiset (never card.id).
      const faceEntries = game.publicFaceMemory?.entries?.(p.id) ?? [];
      for (const entry of faceEntries) {
        const cnt = Number.isFinite(entry.expected) ? entry.expected : entry.count;
        if (!(cnt > 0)) continue;
        for (const el of entry.elements) {
          if (Object.prototype.hasOwnProperty.call(knownElements, el)) knownElements[el] += cnt;
        }
        if (entry.type === 'attack') knownAttack += cnt;
        if (entry.name === 'holyLight') knownHolyLight += cnt;
        if (entry.name === 'magicBullet') knownMagicBullet += cnt;
        if (entry.category === 'basic') {
          unseenTotal -= cnt;
          if (entry.element && Object.prototype.hasOwnProperty.call(unseenElements, entry.element)) unseenElements[entry.element] -= cnt;
          if (entry.type === 'attack') unseenAttack -= cnt;
          if (Object.prototype.hasOwnProperty.call(unseenSpells, entry.name)) unseenSpells[entry.name] -= cnt;
        }
      }
      for (const el of ALL_ELEMENTS) {
        if (knownElements[el] > 0) entities[offset].numbers[`known_${el}`] = knownElements[el];
      }
      if (knownAttack > 0) entities[offset].numbers.known_attack = knownAttack;
      if (knownHolyLight > 0) entities[offset].numbers.known_holyLight = knownHolyLight;
      if (knownMagicBullet > 0) entities[offset].numbers.known_magicBullet = knownMagicBullet;
    }
    unseenTotal = Math.max(0, unseenTotal);
    unseenAttack = Math.max(0, unseenAttack);
    for (const el of ALL_ELEMENTS) pilesNumbers[`unseen_${el}`] = Math.max(0, unseenElements[el]);
    pilesNumbers.unseen_total = unseenTotal;
    pilesNumbers.unseen_attack = unseenAttack;
    for (const name of COUNTED_SPELLS) pilesNumbers[`unseen_${name}`] = Math.max(0, unseenSpells[name]);
    const denom = Math.max(1, unseenTotal);
    pilesNumbers.unseen_holyLight_ratio = pilesNumbers.unseen_holyLight / denom;
    pilesNumbers.unseen_attack_ratio = unseenAttack / denom;
  }
  add('piles', {}, pilesNumbers);
  const cardRef = id => {
    if (id == null) return [];
    if (!cards.has(id)) throw new Error('Request references a non-visible card');
    return [cards.get(id)];
  };
  const skillRef = (id, ownerId = playerId) => skills.has(`${ownerId}:${id}`) ? [skills.get(`${ownerId}:${id}`)] : [];
  const handIds = game.player(playerId).hand.map(card => card.id);
  const playableIds = playableCards(game.player(playerId)).map(card => card.id);
  const indexes = (values, playable = false) => values.flatMap(index => cardRef((playable ? playableIds : handIds)[index]));
  const turn = game.turn.state;
  if (turn) {
    add('turn', { phase: turn.phase, route: turn.route, actionType: turn.actionType, skipped: turn.skipped,
      usedSkills: Object.entries(turn.usedSkills ?? {}).filter(([,v]) => v).map(([key]) => {
        const match = /^(doubleEcho|manaTide):([0-5])$/.exec(key);
        return match ? `${match[1]}:${seat(Number(match[2]))}` : key;
      }),
      activationDone: turn.playerId === playerId ? turn.activationDone : null,
      seekingAction: turn.playerId === playerId ? turn.seekingAction ?? false : null,
      requiredActivationSkill: turn.playerId === playerId ? turn.requiredActivationSkill ?? null : null },
      { completed: turn.completed, attackCount: turn.attackCount }, { owner: playerRef(turn.playerId) });
    for (const [position, action] of (turn.pendingActions ?? []).entries())
      add('extraAction', { type: action.type, element: action.element, fate: action.fate, sourceSkill: action.sourceSkillId }, { position }, { owner: playerRef(turn.playerId) });
    if (turn.playerId === playerId) add('reservation', { skill: turn.reservedSkillId ?? null },
      { energy: turn.reservedEnergy ?? 0, healing: turn.reservedHealing ?? 0 },
      // Activation skills can move reserved cards before the action is revalidated.
      // Keep only currently visible references; never reveal a new hidden zone.
      { cards: (turn.reservedCardIds ?? []).filter(id => cards.has(id)).flatMap(cardRef), targets: (turn.reservedTargetIds ?? []).map(seat) });
    if (turn.playerId === playerId && turn.activationIntent) {
      const intent = turn.activationIntent;
      add('activationIntent', { type: intent.type, skill: intent.skillId ?? null, mode: intent.mode ?? null }, {}, {
        cards: intent.cardIds ? intent.cardIds.filter(id => cards.has(id)).flatMap(cardRef)
          : intent.index == null ? [] : indexes([intent.index], true),
        targets: intent.targetIds?.map(seat) ?? playerRef(intent.targetId),
        skill: skillRef(intent.skillId),
      });
    }
  }
  for (const [position, id] of (game.turn.extraTurns ?? []).entries())
    add('extraTurn', {}, { position }, { owner: playerRef(id) });
  for (const [position, id] of game.turn.followupTurns.entries()) add('followupTurn', {}, { position }, { owner: playerRef(id) });
  if (game.turn.resumePlayerId != null) add('resumeTurn', {}, {}, { owner: playerRef(game.turn.resumePlayerId) });
  const history = [];
  if (historyV40) {
    // S6-1A (1A.1): Dual-layer compact public history (<= 24 tokens total: <=12 filtered micro + <=12 turn summaries).
    // When keepLegacyHistory32 is enabled (Stage 1B frozen-Actor mode), preserve legacy 32 micro tokens so a masked
    // frozen V3.9 Actor has exact 0.000000 drift on every midgame turn while Critic reads all 12 turnSummaries.
    const microActions = keepLegacyHistory32
      ? (game.publicHistory?.actions ?? []).slice(-32)
      : (game.publicHistory?.actions ?? []).filter(event => event.type !== 'skillNote').slice(-12);
    for (const [position, event] of microActions.entries()) {
      const categorical = {}, numbers = { position }, refs = {};
      for (const key of ['type','card','elements','fates','uniqueSkills','counter','result','skillId','accepted','effectId'])
        if (event[key] !== undefined) categorical[key] = Array.isArray(event[key]) ? [...event[key]] : event[key];
      for (const key of ['amount','count','gem','crystal']) if (event[key] !== undefined) numbers[key] = event[key];
      for (const key of ['playerId','actorId','sourceId','targetId']) if (event[key] != null) refs[key.slice(0,-2)] = playerRef(event[key]);
      if (event.team != null) categorical.team = side(event.team);
      history.push({ kind: 'history', categorical, numbers, refs });
    }
    const turnSummaries = summarizePublicTurns(game, 12);
    for (const [position, ts] of turnSummaries.entries()) {
      const actorTeam = game.player(ts.actorId)?.team ?? ownTeam;
      const moraleDelta = ownTeam === 'red'
        ? (ts.redMoraleDelta - ts.blueMoraleDelta)
        : (ts.blueMoraleDelta - ts.redMoraleDelta);
      history.push({
        kind: 'turnSummary',
        categorical: { team: side(actorTeam), mainAction: ts.mainAction ?? 'other' },
        numbers: {
          position,
          turnDmgDealt: ts.dmgDealt ?? 0,
          turnMoraleDelta: moraleDelta,
          turnRefinedStones: ts.refinedStones ?? 0,
          turnPaidSkills: ts.paidSkills ?? 0,
          turnLightsSpent: ts.lightsSpent ?? 0,
          turnShieldsBroken: ts.shieldsNet ?? 0,
          turnCupsGained: ts.cupsGained ?? 0,
        },
        refs: { actor: playerRef(ts.actorId) },
      });
    }
  } else {
    for (const [position, event] of (game.publicHistory?.actions ?? []).slice(-32).entries()) {
      const categorical = {}, numbers = { position }, refs = {};
      for (const key of ['type','card','elements','fates','uniqueSkills','counter','result','skillId','accepted','effectId'])
        if (event[key] !== undefined) categorical[key] = Array.isArray(event[key]) ? [...event[key]] : event[key];
      for (const key of ['amount','count','gem','crystal']) if (event[key] !== undefined) numbers[key] = event[key];
      for (const key of ['playerId','actorId','sourceId','targetId']) if (event[key] != null) refs[key.slice(0,-2)] = playerRef(event[key]);
      if (event.team != null) categorical.team = side(event.team);
      history.push({ kind: 'history', categorical, numbers, refs });
    }
  }
  return { entities, history, cards, skills, publicPlayers, turn, playableIds, tactical, v38Meta,
    seat, playerRef, cardRef, skillRef, indexes };
}

// Each result owns its token containers and arrays. Consumers may retain or
// modify an observation without changing a cached snapshot or another sample.
function copyEntity(token) {
  const copyFields = fields => Object.fromEntries(Object.entries(fields).map(([key, value]) =>
    [key, Array.isArray(value) ? [...value] : value]));
  return { kind: token.kind, categorical: copyFields(token.categorical),
    numbers: { ...token.numbers }, refs: copyFields(token.refs) };
}

function encodeWithState({ game, playerId, request, candidates, continuations, summaries, v3 }, state, borrowTokens = false, tacticalV34 = false, tacticalV38 = false, refineV41 = false, obsV40 = false, teamCoordV42 = false, cleanUnansweredMissing = false) {
  const { cards, skills, publicPlayers, turn, playableIds, tactical, v38Meta, seat, playerRef, cardRef, skillRef, indexes } = state;
  // The worker packs board tokens synchronously. Only the question and tail are edited.
  const entities = borrowTokens ? state.entities.slice() : state.entities.map(copyEntity);
  const add = (kind, categorical = {}, numbers = {}, refs = {}) => {
    entities.push({ kind, categorical, numbers, refs }); return entities.length - 1;
  };
  const event = game.activeTrigger;
  const context = { ...event?.context, ...request.context };
  // A played card's current owner/printed traits do not identify the selected
  // element of this attack. Resolution supplies its public, effective traits.
  const attackTraits = request.attackTraits ?? context.attackTraits;
  const contextCardId = context.card?.id ?? context.cardId;
  // Never serialize the raw context: it can contain hidden cards and callbacks.
  const flags = {};
  for (const key of ['hit','forcedHit','forceHitRequested','canCounter','canHolyLight','canDarkStrike','bloodBlade',
    'hadesTremor','puppetMissMode','disableHolyStrike','extraSpell','moraleLoss','sameElement','specialAction','soulTransfer','requiresCounterSkill'])
    if (context[key] !== undefined || request[key] !== undefined) flags[key] = request[key] ?? context[key];
  const selected = request.prefix ?? request.selectedIndices;
  const intent = request.intent ?? selected?.intent ?? null;
  const exercise = game.aiExercise;
  const question = add('question', { type: request.type, stage: request.stage ?? 'complete', skill: request.skillId ?? context.skillId ?? null,
    intent: typeof intent === 'string' ? intent : intent?.type ?? null, intentSkill: intent?.skillId ?? null,
    remainingCounts: request.remainingCounts ?? [],
    timing: event?.timing ?? null, ...flags,
    ...(exercise ? {objective:exercise.objective} : {}),
    attackElements: [...(attackTraits?.elements ?? [])], attackFates: [...(attackTraits?.fates ?? [])],
    previousAttackFates: context.previousAttackTraits?.fates ?? [],
    continuationStage: context.stage ?? null, triggered: context.triggered ?? null,
    purpose: request.purpose ?? context.purpose ?? null, damageType: context.damageType ?? (request.type === 'response' ? request.attack ? 'attack' : 'spell' : null),
    optional: !!request.optional, required: !!request.required, blocked: !!request.blockedReason, counter: request.isCounter ?? context.isCounter ?? null, shieldable: request.shieldable ?? context.shieldable ?? null },
    { ...(exercise ? {initialGems:exercise.initialGems, gemRetentionBonus:exercise.gemRetentionBonus, rewardScale:exercise.rewardScale,
      maxOwnMoraleLoss:exercise.maxOwnMoraleLoss, ownMoraleLossSoFar:exercise.startingOwnMorale-game.teams[game.player(playerId).team].morale} : {}),
      amount: request.damage ?? context.amount ?? 0, count: request.count ?? context.count ?? 0,
      selectedCount: Array.isArray(selected) ? selected.length : (selected?.selectedCardIds ?? selected?.cardIds ?? []).length,
      remainingCount: request.remainingCount ?? null,
      remainingMin: request.remainingMin ?? null, remainingMax: request.remainingMax ?? null,
      chainDepth: request.chainDepth ?? context.chainDepth ?? 0, direction: request.direction ?? 0,
      point: context.point ?? 0, sourceHandCount: context.sourceHandCount ?? 0, targetHandCount: context.targetHandCount ?? 0,
      battleRunes: context.battleRunes ?? 0, magicRunes: context.magicRunes ?? 0,
      actual: context.actual ?? 0, drawCount: context.drawCount ?? 0 },
    { actor: playerRef(request.actor?.id ?? context.actorId ?? context.sourceId),
      target: playerRef(request.target?.id ?? request.targetId ?? context.targetId),
      chainOrigin: playerRef(request.chainOriginId ?? context.chainOriginId),
      protectedTarget: playerRef(request.protectedTargetId), transferTarget: playerRef(context.transferTargetId), recipient: playerRef(request.recipientId), nextTarget: playerRef(request.nextTarget?.id),
      participants: (request.participants ?? []).map(seat),
      selectedCards: Array.isArray(selected) ? indexes(selected)
        : (selected?.selectedCardIds ?? selected?.cardIds ?? (context.selectedCardIds ?? []).filter(id => cards.has(id))).flatMap(cardRef),
      selectedTargets: (selected?.selectedTargetIds ?? selected?.targetIds ?? request.selectedTargetIds ?? []).map(seat),
      card: cardRef(request.attack?.id ?? (cards.has(contextCardId) ? contextCardId : null)) });
  // Dynamic tail, never cached with the board prefix. Innermost suspended
  // sequence resumes first; amounts are declared, not post-mitigation forecasts.
  for (const [order, hit] of (game.getPendingDamage?.() ?? []).entries()) {
    add('pendingDamage', { skill: hit.skillId, damageType: hit.damageType },
      { amount: hit.amount, depth: hit.depth, order },
      { actor: playerRef(hit.sourceId), target: playerRef(hit.targetId) });
  }
  entities.push(...(borrowTokens ? state.history : state.history.map(copyEntity)));
  const candidate = value => {
    const categorical = { type: request.type }, numbers = {}, refs = {};
    if (value == null) categorical.type = 'decline';
    else if (request.type === 'action') {
      categorical.type = value.type; categorical.skill = value.skillId ?? null; categorical.mode = value.mode ?? null;
      categorical.direction = value.direction ?? null;
      categorical.intent = typeof value.intent === 'string' ? value.intent : value.intent?.type ?? null;
      categorical.intentSkill = value.intent?.skillId ?? null;
      if (value.intent?.skillId) refs.intentSkill = skillRef(value.intent.skillId);
      if (value.complete != null) categorical.finish = !!value.complete;
      numbers.selectedCount = (value.selectedCardIds ?? value.cardIds ?? []).length;
      if (value.count != null) numbers.count = value.count;
      // These slots already exist in deployed vocabularies. Activation modes
      // and named attack modes were previously encoded as their prompt values.
      if ((value.declaration || value.type === 'activate' || value.direction === 'activate'
          || ((value.type === 'play' || value.direction === 'attack') && value.skillId)) && value.mode != null)
        categorical.value = value.mode;
      if (value.element) categorical.elements = [value.element];
      if (value.attackDamageDelta != null) numbers.actualDelta = value.attackDamageDelta;
      if (value.spellDamage != null) numbers.amount = value.spellDamage;
      if (value.gain != null) numbers.actual = value.gain;
      if (value.targetCount != null) numbers.targetCount = value.targetCount;
      refs.cards = (value.selectedCardIds ?? value.cardIds)?.flatMap(cardRef) ?? (value.index == null ? [] : indexes([value.index], true));
      refs.targets = (value.selectedTargetIds ?? value.targetIds)?.map(seat) ?? playerRef(value.targetId);
      if (value.skillId && skills.has(`${playerId}:${value.skillId}`)) refs.skill = [skills.get(`${playerId}:${value.skillId}`)];
      numbers.gem = value.stones?.gem ?? value.gemCount ?? 0; numbers.crystal = value.stones?.crystal ?? 0;
    } else if (request.type === 'response') {
      refs.cards = indexes([value.index], true); refs.targets = playerRef(value.targetId);
      categorical.asAttack = !!request.valid?.find(item => item.index === value.index)?.asAttack;
    } else if (['cardChoice','overflow'].includes(request.type)) {
      refs.cards = indexes(value);
      if (request.stage === 'selectCards') categorical.finish = value.length === 0;
    }
    else if (['target','playerChoice'].includes(request.type)) refs.targets = playerRef(value);
    else if (request.type === 'effectChoice') refs.cards = cardRef(value);
    else if (request.type === 'energyChoice') { numbers.gem = value.gem; numbers.crystal = value.crystal; }
    else if (request.skillId === 'activationRoute') {
      categorical.skill = value;
      if (skills.has(`${playerId}:${value}`)) refs.skill = [skills.get(`${playerId}:${value}`)];
    }
    // Optional choices over the God Eater's two public blade entities use the
    // same card references across seats; entity IDs are never vocabulary items.
    else if (['bladeControl','resonanceBlades'].includes(request.skillId) && cards.has(value))
      refs.cards = cardRef(value);
    else if (typeof value === 'number') numbers.value = value;
    else if (['string','boolean'].includes(typeof value)) categorical.value = value;
    else throw new Error(`Unsupported candidate ${request.type}`);
    if (v3) {
      // Old checkpoints have a finite vocabulary. Express variable rule modes
      // with existing count/element/target slots, including relative seat IDs.
      const skill = value?.skillId ?? request.skillId;
      const setting = value?.mode ?? value;
      if (typeof setting === 'string') {
        const parts = setting.split(':');
        if (V3_STONE_OPTIONS.has(skill) && /^\d+:\d+$/.test(setting))
          [numbers.gem, numbers.crystal] = parts.map(Number);
        else if (skill === 'deathTouch' && parts.length === 3) {
          categorical.elements = [parts[0]]; numbers.count = Number(parts[1]); numbers.healing = Number(parts[2]);
        } else if (skill === 'dissonance' && parts.length === 2) {
          categorical.value = parts[0]; numbers.count = Number(parts[1]);
        } else if (skill === 'entropyCost' && /^[0-5]:(crystal|gem)$/.test(setting)) {
          refs.targets = playerRef(Number(parts[0])); numbers[parts[1]] = 1;
          categorical.value = parts[1];
        } else if ((skill === 'divineSpur' || skill === 'holyOracle') && /^\d+$/.test(setting))
          numbers.count = Number(setting);
      }
    }
    if (refineV41 === true && request.type === 'action' &&
        (value?.direction === 'refine' || value?.type === 'refine')) {
      const own = game.player(playerId);
      const stones = game.stoneCounts(own.team);
      const payment = value.stones ?? stones;
      Object.assign(numbers, {
        candTeamGemRatio: stones.gem / 5,
        candTeamCrystalRatio: stones.crystal / 5,
        candTeamHasGem: Number(stones.gem > 0),
        candTeamGemShare: stones.total ? stones.gem / stones.total : 0,
        candOwnEnergySpace: Math.max(0, game.getEnergyLimit(playerId) - own.energy.gem - own.energy.crystal),
        candOwnGemCount: own.energy.gem,
        candOwnCrystalCount: own.energy.crystal,
        candRefineCrystalOnly: Number(payment.gem === 0 && payment.crystal > 0),
      });
    }
    if ((tacticalV34 || obsV40) && tactical && value != null) {
      const ownPlayer = game.player(playerId);
      const ownTeam = ownPlayer.team;
      const enemyTeam = ownTeam === 'red' ? 'blue' : 'red';
      // Contextual refine board facts (strictly public, no hardcoded hero lists).
      if (request.type === 'action' && (value.direction === 'refine' || value.type === 'refine')) {
        const stones = game.stoneCounts(ownTeam);
        const stonesTotal = stones.total;
        if (tacticalV34) {
          numbers.candTeamStoneRatio = stonesTotal / 5;
          if (stonesTotal >= 5) numbers.candTeamStoneFull = 1;
          if (ownPlayer.energy.gem + ownPlayer.energy.crystal > 0) numbers.candOwnHasEnergy = 1;
        }
        if (obsV40) {
          const ownEnergySpace = Math.max(0, game.getEnergyLimit(playerId) - ownPlayer.energy.gem - ownPlayer.energy.crystal);
          let addGem = 0, addCrystal = 0;
          if (value.stones) {
            addGem = Number(value.stones.gem ?? 0);
            addCrystal = Number(value.stones.crystal ?? 0);
          } else {
            const maxAdd = Math.min(2, ownEnergySpace, stonesTotal);
            addGem = Math.min(stones.gem, maxAdd);
            addCrystal = Math.min(stones.crystal, Math.max(0, maxAdd - addGem));
          }
          const refineCount = addGem + addCrystal;
          const needs = heroEnergyNeeds(ownPlayer);
          const curGem = ownPlayer.energy.gem;
          const curTotal = curGem + ownPlayer.energy.crystal;
          const unlocks = (
            (needs.needsGem && curGem < needs.minGemCost && (curGem + addGem) >= needs.minGemCost) ||
            (needs.acceptsCrystal && curTotal < needs.minAnyCost && (curTotal + refineCount) >= needs.minAnyCost)
          );
          if (unlocks) numbers.candRefineUnlocksPaidSkill = 1;
          numbers.candRefineLeavesTeamStones = Math.max(0, stonesTotal - refineCount) / 5;
          numbers.candEnemyMoralePressure = (15 - Math.max(0, game.teams[enemyTeam]?.morale ?? 15)) / 15;
        }
      }
      // Resolve visible candidate/prefix card (strictly observer's own or publicly visible card).
      const isVisibleCard = c => c != null && (!hiddenEffectFor(c, playerId)
        || (request.playerId === playerId && request.revealedCards?.some(r => r.id === c.id)));
      const resolveCard = obj => {
        if (!obj || typeof obj !== 'object') return null;
        if (obj.index != null && playableIds[obj.index] != null) {
          const c = game.cards.get(playableIds[obj.index]) ?? null;
          return isVisibleCard(c) ? c : null;
        }
        const cid = obj.cardIds?.[0] ?? obj.selectedCardIds?.[0];
        if (cid != null && cards.has(cid)) {
          const c = game.cards.get(cid) ?? null;
          return isVisibleCard(c) ? c : null;
        }
        return null;
      };
      const rawAttack = request.attack && cards.has(request.attack.id) ? request.attack : null;
      const rawCtx = contextCardId && cards.has(contextCardId) ? game.cards.get(contextCardId) : null;
      const candCard = resolveCard(value) ?? resolveCard(request.prefix)
        ?? (isVisibleCard(rawAttack) ? rawAttack : null)
        ?? (isVisibleCard(rawCtx) ? rawCtx : null);
      let targetId = null;
      if (request.type === 'action' || request.type === 'response') {
        if (typeof value.targetId === 'number') targetId = value.targetId;
        else if (Array.isArray(value.targetIds) && value.targetIds.length === 1) targetId = value.targetIds[0];
        else if (Array.isArray(value.selectedTargetIds) && value.selectedTargetIds.length === 1) targetId = value.selectedTargetIds[0];
      } else if (['target', 'playerChoice'].includes(request.type) && typeof value === 'number') {
        targetId = value;
      }
      const validResp = request.type === 'response'
        ? request.valid?.find(item => item.index === value.index) ?? null
        : null;
      const isMagicPassResp = request.type === 'response' && Boolean(request.magic);
      const isAttackCand = (
        (request.type === 'action' && (value.type === 'play' || value.direction === 'attack' || value.declaration) && candCard?.type === 'attack') ||
        (request.type === 'response' && Boolean(request.attack) && (Boolean(validResp?.asAttack) || candCard?.type === 'attack')) ||
        (['target', 'playerChoice'].includes(request.type) && candCard?.type === 'attack')
      );
      const computeAllyOpenDoorRisk = cardElems => {
        if (!obsV40 || context.forcedHit || request.forcedHit) return;
        let maxRisk = 0, highRisk = 0, maxOverflow = 0;
        for (const ally of game.players) {
          if (ally.team !== ownTeam || ally.id === playerId) continue;
          const aGap = tactical.unansweredMissing.get(ally.id) ?? {};
          let elemRisk = 0;
          for (const elem of cardElems) {
            if (RELAY_ELEMENTS.includes(elem) && (aGap[elem] ?? 0) > elemRisk) elemRisk = aGap[elem];
          }
          if (elemRisk > maxRisk) maxRisk = elemRisk;
          if (elemRisk >= 0.35 && ((ally.handLimit - ally.hand.length) <= 2 || ally.healing === 0)) {
            highRisk = 1;
          }
          if (elemRisk >= 0.25) {
            const allyShield = ally.getStatus('holyShield').length > 0;
            if (!allyShield) {
              const allyHeal = ally.hero.id === 'priest' ? Math.min(1, ally.healing) : ally.healing;
              const ov = Math.max(0, ally.hand.length + 2 - allyHeal - ally.handLimit);
              if (ov > maxOverflow) maxOverflow = ov;
            }
          }
        }
        if (maxRisk > 0) numbers.candAllyMissingRisk = maxRisk;
        if (highRisk > 0) numbers.candAllyHighRiskMissing = 1;
        if (maxOverflow > 0) numbers.candAllyOverflowDanger = maxOverflow;
      };
      if (targetId != null && targetId >= 0 && targetId < game.players.length) {
        const targetPlayer = game.player(targetId);
        if (targetPlayer.team !== ownTeam) {
          const handSpace = Math.max(0, targetPlayer.handLimit - targetPlayer.hand.length);
          const hasShield = targetPlayer.getStatus('holyShield').length > 0;
          if (tacticalV34) {
            numbers.candTargetHandSpace = handSpace;
            numbers.candTargetNoShield = hasShield ? 0 : 1;
            const focusVal = tactical.recentFocus.get(targetId) ?? 0;
            if (focusVal > 0) numbers.candAllyFocus = focusVal;
          }
          // Open-door ("空门") and ally relay element matching for attacks.
          if (isAttackCand && candCard) {
            const cardElems = value.element ? [value.element] : candCard.getTraits({ game, playerId }).elements;
            const uncounterable = candCard.name === 'darkStrike' || cardElems.includes('dark');
            if (uncounterable) {
              if (tacticalV34) numbers.candUncounterable = 1;
            } else {
              if (tacticalV34) {
                const tGap = (cleanUnansweredMissing ? tactical.unansweredMissing : tactical.missing).get(targetId) ?? {};
                const tRel = tactical.relay.get(targetId) ?? {};
                let bestMiss = 0, bestRel = 0;
                for (const elem of cardElems) {
                  if (RELAY_ELEMENTS.includes(elem)) {
                    if ((tGap[elem] ?? 0) > bestMiss) bestMiss = tGap[elem];
                    if ((tRel[elem] ?? 0) > bestRel) bestRel = tRel[elem];
                  }
                }
                if (bestMiss > 0) numbers.candMissingMatch = bestMiss;
                if (bestRel > 0) numbers.candRelayMatch = bestRel;
              }
              if (obsV40) {
                const tUGap = tactical.unansweredMissing.get(targetId) ?? {};
                let bestU = 0;
                for (const elem of cardElems) {
                  if (RELAY_ELEMENTS.includes(elem) && (tUGap[elem] ?? 0) > bestU) bestU = tUGap[elem];
                }
                if (bestU > 0) numbers.candEnemyUnansweredMatch = bestU;
                computeAllyOpenDoorRisk(cardElems);
              }
            }
            if (tacticalV34) {
              const lightMiss = tactical.missing.get(targetId)?.light ?? 0;
              if (lightMiss > 0) numbers.candLightMissing = lightMiss;
            }
          }
          // Public predicted overflow ("爆牌") damage estimate.
          if (tacticalV34) {
            let estDmg = 0, isSpellDmg = false;
            if (value.spellDamage != null) { estDmg = Number(value.spellDamage); isSpellDmg = true; }
            else if (isMagicPassResp) { estDmg = Number(request.damage ?? 2) + 1; isSpellDmg = true; }
            else if (isAttackCand) { estDmg = Math.max(0, 2 + Number(value.attackDamageDelta ?? 0)); }
            else if (candCard?.name === 'magicBullet') { estDmg = 2; isSpellDmg = true; }
            else if ((request.damage ?? context.amount ?? 0) > 0) {
              estDmg = Number(request.damage ?? context.amount);
              isSpellDmg = context.damageType === 'spell';
            }
            if (estDmg > 0) {
              const blocked = hasShield && (!isSpellDmg || candCard?.name === 'magicBullet');
              const healAvail = targetPlayer.hero.id === 'priest' ? Math.min(1, targetPlayer.healing) : targetPlayer.healing;
              const netDmg = blocked ? 0 : Math.max(0, estDmg - healAvail);
              const overflow = Math.max(0, targetPlayer.hand.length + netDmg - targetPlayer.handLimit);
              if (overflow > 0) numbers.candPredictedOverflow = overflow;
              if (tacticalV38 && v38Meta && !blocked) {
                const th = v38Meta.synthThreats.get(targetId);
                if (th && targetPlayer.hand.length + netDmg > targetPlayer.handLimit - 3) {
                  numbers.candBlocksLethalSynth = th.threat;
                }
              }
            } else if (tacticalV38 && v38Meta) {
              const th = v38Meta.synthThreats.get(targetId);
              if (th && (candCard?.name === 'weakness' || candCard?.name === 'poison' || value.type === 'skill' || value.direction === 'heroSkill')) {
                numbers.candBlocksLethalSynth = th.threat;
              }
            }
          }
        } else if (obsV40) {
          // S6-1A (1A.2): Symmetric public ally-target features (gospelHealing, angelWall, holyShield, ragingTide, etc.).
          numbers.candIsSelf = Number(targetId === playerId);
          numbers.candAllyHandSpace = Math.max(0, targetPlayer.handLimit - targetPlayer.hand.length);
          numbers.candAllyHealing = targetPlayer.healing;
          numbers.candAllyHealingHeadroom = Math.max(0, game.getHealingLimit(targetId) - targetPlayer.healing);
          numbers.candAllyHasShield = Number(targetPlayer.getStatus('holyShield').length > 0);
          let debuffs = 0;
          for (const st of targetPlayer.statuses) {
            if (NEGATIVE_STATUS_EFFECTS.has(st.attachment?.effectId)) debuffs++;
          }
          if (debuffs > 0) numbers.candAllyDebuffCount = debuffs;
          numbers.candAllyEnergySpace = Math.max(0, game.getEnergyLimit(targetId) - targetPlayer.energy.gem - targetPlayer.energy.crystal);
          const aUGap = tactical.unansweredMissing.get(targetId) ?? {};
          let openDoor = 0;
          for (const elem of RELAY_ELEMENTS) openDoor += aUGap[elem] ?? 0;
          openDoor += 0.5 * (aUGap.light ?? 0);
          if (openDoor > 0) numbers.candAllyOpenDoorScore = openDoor;
        }
      } else if (isAttackCand && candCard) {
        // Card-selection stage before choosing target: expose strongest enemy open-door & relay match + ally risk.
        const cardElems = value.element ? [value.element] : candCard.getTraits({ game, playerId }).elements;
        const uncounterable = candCard.name === 'darkStrike' || cardElems.includes('dark');
        if (uncounterable) {
          if (tacticalV34) numbers.candUncounterable = 1;
        } else {
          const allowedTargets = Array.isArray(value.targets) ? value.targets
            : Array.isArray(value.validTargetIds) ? value.validTargetIds
            : Array.isArray(request.validTargets) ? request.validTargets
            : null;
          const enemyCandidates = allowedTargets
            ? allowedTargets.map(id => game.player(id)).filter(opp => opp && opp.team !== ownTeam)
            : game.players.filter(opp => opp.team !== ownTeam);
          if (tacticalV34) {
            let maxMiss = 0, maxRel = 0;
            for (const opp of enemyCandidates) {
              const tGap = (cleanUnansweredMissing ? tactical.unansweredMissing : tactical.missing).get(opp.id) ?? {};
              const tRel = tactical.relay.get(opp.id) ?? {};
              for (const elem of cardElems) {
                if (RELAY_ELEMENTS.includes(elem)) {
                  if ((tGap[elem] ?? 0) > maxMiss) maxMiss = tGap[elem];
                  if ((tRel[elem] ?? 0) > maxRel) maxRel = tRel[elem];
                }
              }
            }
            if (maxMiss > 0) numbers.candMaxEnemyMissing = maxMiss;
            if (maxRel > 0) numbers.candMaxRelayMatch = maxRel;
          }
          if (obsV40) {
            let maxU = 0;
            for (const opp of enemyCandidates) {
              const tUGap = tactical.unansweredMissing.get(opp.id) ?? {};
              for (const elem of cardElems) {
                if (RELAY_ELEMENTS.includes(elem) && (tUGap[elem] ?? 0) > maxU) maxU = tUGap[elem];
              }
            }
            if (maxU > 0) numbers.candMaxEnemyUnanswered = maxU;
            computeAllyOpenDoorRisk(cardElems);
          }
        }
        if (tacticalV34 && tacticalV38 && v38Meta && v38Meta.maxActsBeforeThreat > 0) {
          numbers.candBlocksLethalSynth = v38Meta.maxActsBeforeThreat;
        }
      }
    }
    if(teamCoordV42 && request.type==='action' && (value?.direction??value?.type)==='synthesize')
      Object.assign(numbers,synthFlags(game,playerId,entities,heroEnergyNeeds));
    if (tacticalV38 && v38Meta && value != null && request.type === 'action') {
      const dirOrType = value.direction ?? value.type;
      const ownPlayer = game.player(playerId);
      if (dirOrType === 'synthesize' && v38Meta.ownSynthWins) {
        numbers.candImmediateSynthWin = 1;
      }
      if (v38Meta.hasImmediateLethalEnemy && !numbers.candImmediateSynthWin
        && (dirOrType === 'synthesize' || dirOrType === 'purchase' || dirOrType === 'refine')) {
        numbers.candLeavesLethalOpen = 1;
      }
      if (dirOrType === 'attack' && numbers.candBlocksLethalSynth == null && v38Meta.maxActsBeforeThreat > 0) {
        numbers.candBlocksLethalSynth = v38Meta.maxActsBeforeThreat;
      }
      if (dirOrType === 'refine') {
        const eLimit = game.getEnergyLimit(playerId);
        const eCur = ownPlayer.energy.gem + ownPlayer.energy.crystal;
        if (eLimit > 0 && eCur < eLimit) {
          numbers.candEnergyDeficit = (eLimit - eCur) / eLimit;
        }
      }
    }
    return { kind: 'candidate', categorical, numbers, refs };
  };
  if (request.prefix) {
    const token = candidate(request.prefix);
    token.kind = 'decisionPrefix';
    entities.push(token);
  }
  const encoded = candidates.map(candidate);
  // Show feasible continuations without exposing hidden state. Multi-card sets
  // stay sets; target ordering remains on the actual target-choice tokens.
  continuations?.forEach((values, index) => {
    const tokens = values.map(candidate);
    encoded[index].numbers.continuations = values.length;
    for (const role of ['cards', 'targets']) encoded[index].refs['available' + role] =
      [...new Set(tokens.flatMap(token => token.refs[role] ?? []))];
  });
  // Summaries enumerate available entities, never Cartesian products of full
  // commands. The high-level policy can inspect its continuations without
  // paying the cost of materializing every card/target/fee combination.
  summaries?.forEach((summary, index) => {
    if (!encoded[index]) throw new Error('Summary without candidate');
    const token = encoded[index];
    token.refs.availablecards = [...new Set((summary.cardIds ?? []).flatMap(cardRef))];
    token.refs.availableskills = [...new Set((summary.skillIds ?? []).flatMap(id => skillRef(id)))];
    token.refs.availabletargets = [...new Set((summary.targetIds ?? []).map(seat))];
    if (summary.count != null) token.numbers.continuations = summary.count;
    if (summary.intent != null) {
      token.categorical.intent = typeof summary.intent === 'string' ? summary.intent : summary.intent.type;
      token.categorical.intentSkill = summary.intent?.skillId ?? null;
    }
  });
  // Describe public opportunities, not predicted choices or heuristic scores.
  // Missing declarations remain explicitly incomplete, never "no interaction".
  const previews = new Map();
  const activationPreview = (actorId, intent) => {
    const description = describeActivationInteractions({ players: publicPlayers }, actorId, intent);
    const key = JSON.stringify([actorId, description]);
    if (previews.has(key)) return previews.get(key);
    const refs = [add('activationPreview', { coverage: description.coverage },
      { schemaVersion: description.schemaVersion }, { actor: playerRef(actorId) })];
    const events = description.events.map(event => add('activationEvent', {
      type: event.kind, skill: event.skillId, damageType: event.damageType ?? null, potential: true,
      optional: event.optional ?? null,
    }, { amount: event.amount ?? null }, {
      actor: playerRef(event.sourceId), target: playerRef(event.targetId), skill: skillRef(event.skillId, event.sourceId),
    }));
    refs.push(...events);
    for (const reaction of description.interactions) {
      const numbers = { coveredCount: publicPlayers.find(p => p.id === reaction.ownerId)?.coveredCount ?? 0 };
      for (const field of ['priority', 'whenActual', 'coveredCost', 'actualDelta'])
        if (Number.isFinite(reaction[field])) numbers[field] = reaction[field];
      refs.push(add('activationInteraction', { skill: reaction.skillId, timing: reaction.timing,
        condition: reaction.condition, modeled: reaction.modeled === true, optional: reaction.optional === true,
        hiddenDependent: reaction.hiddenCondition === true }, numbers, {
        owner: playerRef(reaction.ownerId), actor: playerRef(actorId), target: playerRef(reaction.targetId),
        skill: skillRef(reaction.skillId, reaction.ownerId), event: events[reaction.eventIndex] == null ? [] : [events[reaction.eventIndex]],
      }));
    }
    previews.set(key, refs);
    return refs;
  };
  candidates.forEach((value, index) => {
    if (request.type === 'action' && (value?.type === 'activate' || value?.direction === 'activate'))
      encoded[index].refs.activationPreview = activationPreview(playerId, value.intent ?? null);
  });
  if (request.previewOnly) activationPreview(playerId,null);
  if (turn?.phase === 'activation') entities[question].refs.activationPreview =
    activationPreview(turn.playerId, turn.playerId === playerId ? turn.activationIntent ?? null : null);
  return { schema: ENTITY_SCHEMA, question, entities, candidates: encoded };
}

export function encodeEntities(input, { tacticalV34 = false, cardCountV36 = false, tacticalV38 = false, refineV41 = false, obsV40 = false, historyV40 = false, keepLegacyHistory32 = false, teamCoordV42 = false, cleanUnansweredMissing = false } = {}) {
  return encodeWithState(input, buildEntityState(input, tacticalV34, cardCountV36, tacticalV38, obsV40, historyV40, keepLegacyHistory32, teamCoordV42), false, tacticalV34, tacticalV38, refineV41, obsV40, teamCoordV42, cleanUnansweredMissing);
}

// The decision driver supplies a new scope for each engine request. Only pure
// subchoices within that scope reuse state; callers without a scope stay uncached.
export function createEntityEncoder({ borrowTokens = false, tacticalV34 = false, cardCountV36 = false, tacticalV38 = false, refineV41 = false, obsV40 = false, historyV40 = false, keepLegacyHistory32 = false, teamCoordV42 = false, cleanUnansweredMissing = false } = {}) {
  const snapshots = new WeakMap();
  return input => {
    const scope = input.decisionScope;
    if (scope == null || typeof scope !== 'object') return encodeWithState(input, buildEntityState(input, tacticalV34, cardCountV36, tacticalV38, obsV40, historyV40, keepLegacyHistory32, teamCoordV42), borrowTokens, tacticalV34, tacticalV38, refineV41, obsV40, teamCoordV42, cleanUnansweredMissing);
    const root = input.rootRequest ?? input.request;
    const visibility = JSON.stringify([input.request.playerId,
      (input.request.revealedCards ?? []).map(card => card.id)]);
    let cached = snapshots.get(scope);
    if (!cached || cached.game !== input.game || cached.playerId !== input.playerId
      || cached.root !== root || cached.visibility !== visibility) {
      cached = { game: input.game, playerId: input.playerId, root, visibility,
        state: buildEntityState(input, tacticalV34, cardCountV36, tacticalV38, obsV40, historyV40, keepLegacyHistory32, teamCoordV42), transportKey: {} };
      snapshots.set(scope, cached);
    }
    const observation = encodeWithState(input, cached.state, borrowTokens, tacticalV34, tacticalV38, refineV41, obsV40, teamCoordV42, cleanUnansweredMissing);
    snapshotKeys.set(observation, cached.transportKey);
    return observation;
  };
}

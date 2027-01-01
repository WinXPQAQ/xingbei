// V3 training integration:
// attackDeclarations(game, playerId, legalCards) -> [{skillId, commands, summary}].
// Add each skillId as an exclusive named attack direction. Its completion node
// selects one command (attack card, exact target and first declaration cost).
// plainAttack(game, playerId, play) commits an ordinary attack at the target leaf.
// attackExecutionOptions(game, playerId, action, options) scopes commitments to execution.
import { Timing } from '../src/timing.js';
import { playableCards } from '../src/playable-cards.js';

// Only optional decisions owned by the person declaring the actual attack.
// Hit/miss triggers, counter declarations, other seats and passive modifiers
// continue through their original rule windows.
const offers = new Set([
  'bloodBlade', 'bloodyRoar', 'chargedStrike', 'divineMight', 'elfSwordDance',
  'galeArt', 'hadesTremor', 'heavenSpear', 'historicalCompilation', 'prayerRite',
  'precisionShot', 'roar', 'scarletCovenant', 'stillMind', 'stormArt',
  'stunningBlow', 'wildGodRite', 'windSword', 'witchSting',
]);
const costs = new Set([
  'angelSoul', 'annihilate', 'bulletShot', 'demonSoul', 'devour', 'elementShot',
  'holyJudgment', 'magicPierce', 'meteorHolyShot', 'reverseIaido', 'ruinRebuttal',
  'soulConvert',
]);
const optional = id => offers.has(id) || costs.has(id);
const targetsOf = commands => [...new Set(commands.map(command => command.targetId))];

// These audited cost prompts are the first operation of their declaration.
// They build choices before paying, drawing, revealing or modifying the turn.
// Some predicates depend on the hand *after* playing this card. Unplayed cards
// in a playable reserve likewise stop being available as covered-card fees.
function afterPlaying(game, original, card) {
  const view = Object.create(game);
  const player = Object.create(original);
  player.hand = original.hand.filter(c => c !== card);
  player.covered = original.covered.filter(c => c !== card);
  Object.defineProperty(player, "game", {value:view});
  view.players = [...game.players];
  view.players[player.id] = player;
  return { view, player };
}

function declineValue(request) {
  if (request.type === 'skillChoice') return false;
  if (request.type === 'effectChoice' || request.type === 'cardChoice') return null;
  // Zero souls IS a distinct attack for reverse Iaido.
  return request.skillId === 'holyJudgment' ? 0 : 'skip';
}

function feeOptions(payload, chooseFee) {
  const {definition} = payload;
  if (offers.has(definition.id) && !chooseFee) return [{value:true}];
  const iterator = definition.resolve(payload);
  const first = iterator.next();
  iterator.return();
  if (first.done) return [];
  const request = first.value;
  if (request.playerId !== payload.context.actorId || (request.skillId !== definition.id &&
      !(definition.id === 'bloodyRoar' && request.skillId === 'delinquentRoar')))
    throw new Error('Unexpected declaration prompt for ' + definition.id);
  if (chooseFee) {
    const answer = chooseFee({...request, context:{...payload.context, ...request.context}}, payload.game);
    if (request.type === 'cardChoice') {
      const index = Array.isArray(answer) && answer.length === 1 ? answer[0] : null;
      return request.valid.includes(index) ? [{cardId:request.cards[index].id, fromHand:true}] : [];
    }
    if (answer === declineValue(request) || !request.choices.some(c => c.value === answer)) return [];
    return [request.type === 'effectChoice' ? {cardId:answer} : {value:answer}];
  }
  if (request.type === 'cardChoice') {
    if (request.count !== 1 || !request.optional) throw new Error('Unexpected declaration fee');
    return request.valid.map(index => ({cardId:request.cards[index].id, fromHand:true}));
  }
  const skip = declineValue(request);
  return request.choices.filter(c => c.value !== skip).map(c =>
    request.type === 'effectChoice' ? {cardId:c.value} : {value:c.value});
}

export function attackDeclarations(game, playerId, legalCards, equivalentCard, preference) {
  const original = game.player(playerId);
  if (!original.getSkills().some(({skill}) => optional(skill.id ?? skill)) &&
      !legalCards.some(({card}) => card.name === 'chronicle')) return [];
  const routes = new Map();
  const seen = new Set();
  for (const {card, index, targets} of legalCards) {
    if (card.type !== 'attack') continue;
    if (equivalentCard) {
      // Target legality can differ for two cards under a restricted extra action.
      const key = JSON.stringify([equivalentCard(card), targets]);
      if (seen.has(key)) continue;
      seen.add(key);
    }
    const {view, player} = afterPlaying(game, original, card);
    if (preference) {
      // The isolated tactical policy sees played cards through the public field.
      const exposed = Object.create(card);
      Object.defineProperty(exposed, 'location', {value:{zone:'field'}});
      view.field = [...game.field, exposed];
    }
    const traits = card.getTraits({game, playerId, purpose:'attack'});
    const required = game.turn.state?.completed && game.turn.nextAction()?.element;
    const elements = traits.elements.length > 1 ? traits.elements.filter(e => !required || e === required) : [null];
    for (const targetId of targets) for (const element of elements) {
      const context = {actorId:playerId, sourceId:playerId, targetId, card,
        attackTraits:element ? {...traits, elements:[element]} : traits,
        isCounter:false, point:1, amount:2, damageType:'attack',
        actionSourceSkillId:game.turn.nextAction()?.sourceSkillId ?? null};
      const timing = Timing.ATTACK_DECLARED;
      const earlier = [];
      for (const entry of game.triggers.get(timing, context)) {
        const id = entry.definition.id;
        // The public Chronicle card lets its attacker make this choice even
        // when the Chronicler who registered the trigger is seated elsewhere.
        if (!optional(id) || (entry.player.id !== playerId && id !== 'historicalCompilation')) continue;
        const payload = {...entry, game:view, player:entry.player.id === playerId ? player : entry.player,
          context, timing, options:{}};
        if (entry.definition.filter && !entry.definition.filter(payload)) continue;
        if (preference && !preference.skills.includes(id)) continue;
        const fees = feeOptions(payload, preference?.choose);
        if (!fees.length) continue;
        if (!routes.has(id)) routes.set(id, []);
        const commands = routes.get(id);
        const distinct = new Set();
        for (const fee of fees) {
          if (fee.cardId && equivalentCard) {
            const key = equivalentCard(game.cards.get(fee.cardId));
            if (distinct.has(key)) continue;
            distinct.add(key);
          }
          commands.push({type:'play', skillId:id, index, targetId,
            cardIds:fee.cardId ? [card.id, fee.cardId] : [card.id],
            ...(typeof fee.value === 'number' ? {count:fee.value} : {}),
            ...(typeof fee.value === 'string' ? {mode:fee.value} : {}),
            ...(element ? {element} : {}),
            ...(id === 'holyJudgment' ? {attackDamageDelta:fee.value - 1, spellDamage:1} : {}),
            ...(id === 'divineMight' ? {attackDamageDelta:Number(traits.fates.includes('S')), spellDamage:0} : {}),
            declaration:{cardId:card.id, skillId:id, fee, earlier:[...earlier]}});
        }
        earlier.push(id);
      }
    }
  }
  return [...routes].map(([skillId,commands]) => ({skillId, commands, summary:{
    skillIds:[skillId], cardIds:[...new Set(commands.flatMap(c => c.cardIds))], targetIds:targetsOf(commands),
  }}));
}

export function plainAttack(game, playerId, play) {
  const actor = game.player(playerId);
  const card = playableCards(actor)[play.index];
  if (card?.type !== 'attack' || (card.name !== 'chronicle' &&
      !actor.getSkills().some(({skill}) => optional(skill.id ?? skill)))) return play;
  return {...play, declaration:{cardId:card.id, skillId:null}};
}

export function attackExecutionOptions(game, playerId, action, options) {
  const plan = action?.declaration;
  if (!plan) return options;
  const consumed = new Set();
  return {...options, ...(action.element ? {element:action.element} : {}), choose(request) {
    const active = game.activeTrigger;
    const id = active?.skillId, ctx = active?.context;
    if (request.playerId !== playerId || ctx?.actorId !== playerId ||
        (active.ownerId !== playerId && id !== 'historicalCompilation') ||
        active.timing !== Timing.ATTACK_DECLARED || ctx.isCounter !== false ||
        ctx.card?.id !== plan.cardId || ctx.targetId !== action.targetId ||
        !optional(id) || consumed.has(id)) return options.choose?.(request);
    // Follow-up questions in this same rule, e.g. how many cards to draw after
    // accepting Roar, retain their own decisions. Other seats are never bound.
    consumed.add(id);
    const skip = declineValue(request);
    if (id !== plan.skillId) {
      if (plan.skillId && !plan.earlier.includes(id)) return options.choose?.(request);
      if (request.required) return options.choose?.(request);
      return skip;
    }
    const fee = plan.fee;
    if (fee.fromHand) {
      const index = request.valid.find(i => request.cards[i].id === fee.cardId);
      if (index !== undefined) return [index];
    } else {
      const value = fee.cardId ?? fee.value;
      if (request.choices?.some(c => c.value === value)) return value;
    }
    // A card-exposure effect can change available fees between the root and
    // declaration. Commit whenever the new state still permits that skill.
    if (request.type === 'cardChoice' && request.valid.length)
      return options.choose?.({...request, optional:false});
    const remaining = request.choices?.filter(c => c.value !== skip);
    if (remaining?.length) return options.choose?.({...request, choices:remaining, optional:false, required:true});
    return skip;
  }};
}

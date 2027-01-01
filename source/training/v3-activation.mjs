// v3ActivationMenu(game, id) returns { routes: [{ root, commands }], direct, skip }.
// A route is one root option. Its complete commands can differ by payment/target.
// executeV3Activation(game, id, action, options) resolves the whole activation.
import { forkActivationGame } from '../src/resolution/activation-guard.js';
import { Timing } from '../src/timing.js';
import { coveredCards } from '../src/heroes/shared/covered.js';
import { ELEMENT_NAMES } from '../src/cards.js';
import { canSkipFugueDraw } from '../src/heroes/bard/index.js';
import { canContinueWithHand, safePaidRemovalChoices } from '../src/inability.js';
import { canUseDiscardEye } from '../src/heroes/magic-archer/index.js';

const othersOnTeam = (game, player) => game.players.filter(p => p.team === player.team && p !== player);
// Payment composition is settled by the engine: crystal first, then gem.
const crystalFirst = payments => payments.reduce((best, fee) => fee.crystal > best.crystal ? fee : best);
const countsFrom = (minimum, maximum) =>
  Array.from({ length: maximum - minimum + 1 }, (_, index) => minimum + index);
const byMode = modes => modes.map(mode => ({ mode }));
const byCount = counts => counts.map(count => ({ count }));
const byTarget = players => players.map(p => ({ targetId: p.id }));

// Read-only view of the position immediately after one known payment or form
// change. No RNG, card movement, foreign hand inspection or simulated draw.
function afterPreparation(game, player, { payment, form } = {}) {
  const view = Object.create(game), actor = Object.create(player);
  Object.defineProperty(actor, 'game', { value: view });
  view.turn = Object.create(game.turn);
  view.turn.game = view;
  view.turn.state = { ...game.turn.state, activationDone: true, route: 'normal' };
  if (payment) actor.energy = { gem: player.energy.gem - payment.gem, crystal: player.energy.crystal - payment.crystal };
  if (form) {
    actor.hero = Object.create(player.hero);
    actor.hero.state = { ...player.hero.state, form };
  }
  view.players = game.players.map(p => p === player ? actor : p);
  return view;
}

// Split named modes at the turn root. Target/fee combinations for a mode are
// one compact follow-up. Further costs, random draws and opponent decisions
// remain at the rule's own suspension point.
function namedRoutes(game, p, skillId, ordinary) {
  const single = (parameters = {}, variants = [{}]) => ({
    root: { skillId, ...parameters },
    commands: variants.map(args => ({ type: 'activate', skillId, ...parameters, ...args })),
  });
  const split = variants => variants.map(parameters => single(parameters));
  switch (skillId) {
    case 'charge':
      return [single()];
    case 'magicEye': {
      const discard = ordinary && canUseDiscardEye(game, p);
      return [...(discard ? [single({ mode: 'discard' }, byTarget(game.players.filter(target => target.hand.length)))] : []),
        single({ mode: 'draw', count: 3 })];
    }
    case 'petalDance':
      return split(byMode(game.canPayEnergy(p.id, 'gem') ? ['crystal', 'gem'] : ['crystal']));
    case 'stellarRevelation':
      return split(byMode([
        ...(p.hero.laws().length < 3 && p.hand.length ? ['add'] : []),
        ...(coveredCards(p, 'rune').length ? ['invoke'] : []),
      ]));
    case 'iaidoStance': {
      const canKeep = ordinary && game.usableHandCards(p.id).length > 0;
      return split(byMode([...(canKeep ? ['skip'] : []), 'draw',
        ...(canKeep && p.hand.length > 1 ? ['discard'] : [])]));
    }
    case 'witchWrath': {
      const view = afterPreparation(game, p, { form: 'flame' });
      return split(byCount(countsFrom(view.hasOrdinaryContinuation(p.id) ? 0 : 1, 2)));
    }
    case 'hopeFugue': {
      const payments = [{ gem: 0, crystal: 1 }, { gem: 1, crystal: 0 }]
        .filter(fee => fee.gem <= p.energy.gem && fee.crystal <= p.energy.crystal);
      const safe = payments.filter(payment => {
        const view = afterPreparation(game, p, { payment });
        return canSkipFugueDraw(view, view.player(p.id));
      });
      return [...(safe.length ? [single({ count: 0 }, [{ stones: crystalFirst(safe) }])] : []),
        ...(payments.length ? [single({ count: 1 }, [{ stones: crystalFirst(payments) }])] : [])];
    }
    case 'stealth':
      return split(byCount(p.hand.length ? [0, 1] : [1]));
    case 'preaching': {
      const mustDraw = !ordinary || !p.hand.length || (p.hand.length === 1 && !(typeof p.hero.hasDonorCard==='function' ? p.hero.hasDonorCard(game) : p.hero.holder(game)!=null && game.player(p.hero.holder(game)).hand.length>0));
      return split(byCount(mustDraw ? [1] : [0, 1]));
    }
    case 'twistedLove':
      return split(byMode(['normal', 'raging']));
    case 'bladeControl':
      return split(p.hero.absent(game).map(card => ({ mode: card.name, cardIds: [card.id] })));
    case 'sacrifice':
    case 'apocalypse':
      // A last-card flip can require hidden choices beyond the continuation proof.
      if (!ordinary && (skillId === 'sacrifice' ? p.hero.prophecies(p) : p.hero.omens(p)).length <= 1) return [];
      // When activation must supply the next action, the rule guard filters
      // the concealed-pile elements at resolution. Ask once it has the legal set.
      return ordinary ? split(byMode(Object.keys(ELEMENT_NAMES))) : [single()];
    case 'bloodPrayer':
      return [single({}, byCount(countsFrom(1, p.healing)))];
    case 'soulLink':
      return [single({}, byTarget(othersOnTeam(game, p)))];
    case 'shadowHole':
      return [single({}, byTarget(game.players.filter(target => target.team !== p.team)))];
    case 'holyContract': {
      const variants = othersOnTeam(game, p).flatMap(target => countsFrom(1, p.healing).map(count => ({
        targetId: target.id, count, gain: Math.max(0, Math.min(count, 4 - target.healing)),
      })));
      return [single({}, variants)];
    }
    case 'provenceConcerto': {
      const stones = game.stoneCounts(p.team);
      return [single({}, countsFrom(0, 2).filter(gem => gem <= stones.gem && 2 - gem <= stones.crystal)
        .map(gem => ({ stones: { gem, crystal: 2 - gem } })))];
    }
    case 'spiritualGift': {
      const payments = safePaidRemovalChoices(game, p.id, { healingGain: 1 });
      return payments.length ? [single({}, [{ stones: crystalFirst(payments.map(option => option.payment)) }])] : [];
    }
    case 'exorcismRite': {
      // authorityReversal closes over the real hero, even in a projected game.
      const state = p.hero.state, before = state.silverBullets;
      let canDiscardSelf;
      try {
        state.silverBullets = before - 2;
        canDiscardSelf = p.hand.some(card =>
          card.getTraits({ game, playerId: p.id }).fates.includes('S') ||
          (p.hand.length > 1 && canContinueWithHand(game, p.id,
            p.hand.filter(c => c.id !== card.id), { afterActivation: true })));
      } finally {
        state.silverBullets = before;
      }
      return [single({}, byTarget(game.players.filter(target => target.team === p.team && target.hand.length &&
        (target !== p || canDiscardSelf))))];
    }
    case 'heavenSin':
    case 'adjudicate': {
      const energy = { ...p.energy };
      if (energy.crystal) energy.crystal--;
      else energy.gem--;
      return canContinueWithHand(game, p.id, p.hand, { energy, afterActivation: true }) ? [single()] : [];
    }
    default:
      return [single()];
  }
}

// Preselection skips the ordinary skillChoice. At the three ambiguous
// boundaries ask the uncommitted guard on a copy, never the V3 menu itself.
// An intervening decision or an unknown proof cannot establish a ban.
function blockedAtOffer(game, p, skillId) {
  if (skillId === 'darkRelease') {
    if (p.hand.length !== 6) return false;
  } else if (skillId === 'judgmentRitual' || skillId === 'holyContract') {
    if (p.energy.gem + p.energy.crystal !== 1) return false;
  } else return false;
  if (game.legalCards(p.id).length) return false;
  let fork;
  try { fork = forkActivationGame(game); } catch { return false; }
  delete fork.activationProbe;
  const iterator = fork.turn.activate(p.id, {});
  try {
    for (const request of iterator) {
      if (request.type === 'presentation') continue;
      return request.type === 'skillChoice' && request.playerId === p.id &&
        request.skillId === skillId && request.activationBlockedChoices?.includes(true);
    }
  } finally {
    iterator.return();
  }
  return false;
}

export function v3ActivationMenu(game, playerId) {
  const p = game.player(playerId);
  const state = game.turn.state;
  if (!state || state.playerId !== playerId || state.activationDone || state.completed || !game.canActivate(playerId))
    return { routes: [], direct: false, skip: false };

  const ordinary = game.hasOrdinaryContinuation(playerId);
  const routes = game.activationChoices(playerId).filter(choice => !choice.blockedReason && !blockedAtOffer(game, p, choice.id))
    .flatMap(choice => namedRoutes(game, p, choice.id, ordinary)).filter(route => route.commands.length);
  const heroSkills = new Set(p.hero.getSkills());
  const external = game.triggers.get(Timing.ACTIVATION, state)
    .some(entry => entry.player.id !== playerId || !heroSkills.has(entry.definition));
  // With an external activation effect, the board can change before the next
  // action. Finish the activation before presenting cards/targets in that case.
  return { routes, direct: ordinary && !routes.length && !external, skip: ordinary };
}

function committedValue(game, id, action, request) {
  if (request.playerId !== id || game.activeTrigger?.timing !== Timing.ACTIVATION ||
      game.activeTrigger.ownerId !== id || game.activeTrigger.skillId !== action.skillId) return undefined;
  if (request.type === 'playerChoice' && action.targetId != null) {
    const targetRequests = {
      magicEye: 'magicEyeTarget', shadowHole: 'shadowHoleTarget', exorcismRite: 'exorcismTarget',
      soulLink: 'soulLink', holyContract: 'holyContract',
    };
    if (request.skillId === targetRequests[action.skillId]) return action.targetId;
  }
  if (request.type === 'energyChoice' && ['spiritualGift', 'hopeFugue'].includes(action.skillId)) return action.stones;
  if (request.type !== 'numberChoice') return undefined;
  switch (action.skillId) {
    case 'magicEye': return request.skillId === 'magicEyeMode' ? action.mode : undefined;
    case 'preaching': return request.skillId === 'preachingDraw' ? action.count : undefined;
    case 'twistedLove': return request.skillId === 'twistedForm' ? (action.mode === 'normal' ? null : 'raging') : undefined;
    case 'sacrifice': return request.skillId === 'sacrificeElement' ? action.mode : undefined;
    case 'apocalypse': return request.skillId === 'apocalypseElement' ? action.mode : undefined;
    case 'provenceConcerto': return request.skillId === 'concertoStones' ? action.stones.gem : undefined;
  }
  if (request.skillId !== action.skillId) return undefined;
  switch (action.skillId) {
    case 'bladeControl': return action.cardIds[0];
    case 'witchWrath':
    case 'hopeFugue':
    case 'stealth':
    case 'bloodPrayer':
    case 'holyContract': return action.count;
    case 'iaidoStance':
    case 'petalDance':
    case 'stellarRevelation': return action.mode;
  }
}

export async function executeV3Activation(game, playerId, action, options) {
  if (action.type !== 'activate') throw new Error('Expected V3 activation command');
  const activationSkill = action.skillId ?? null;
  if (activationSkill === null && action.mode !== 'skip') throw new Error('V3 activation must name a skill or skip');
  const consumed = new Set();
  return game.activateAsync(playerId, {
    ...options, activationSkill,
    choose(request) {
      const key = request.type + '/' + request.skillId;
      if (consumed.has(key)) return options.choose?.(request);
      const selected = committedValue(game, playerId, action, request);
      if (selected === undefined) return options.choose?.(request);
      const offered = request.choices?.find(c => c.value === selected ||
        (request.type === 'energyChoice' && c.value.gem === selected.gem && c.value.crystal === selected.crystal));
      if (!offered && request.activationBlockedChoices?.some(value => JSON.stringify(value) === JSON.stringify(selected)))
        return options.choose?.(request);
      if (!offered) throw new Error('Unavailable committed activation parameter: ' + request.skillId);
      // A rule may reuse its ID for a later independent question (e.g. the
      // bard's draw and reward). Only the committed prefix is prepaid.
      consumed.add(key);
      return offered.value;
    },
  });
}

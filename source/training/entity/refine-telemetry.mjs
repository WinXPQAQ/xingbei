import { createEntityEncoder } from './observation.mjs';
import { privilegedState } from './belief.mjs';

const encode = createEntityEncoder({ tacticalV34: true, cardCountV36: true });
export function valueFrame(game, playerId, skillId) {
  const player = game.player(playerId);
  const seats = game.players.map((_, i) => game.player((playerId + i) % 6));
  const request = { type: 'skillChoice', skillId, playerId, choices: [{value:true},{value:false}] };
  const observation = encode({ game, playerId, request, candidates: [true, false] });
  observation.v3 = {hero: player.hero.id, form: player.hero.state.form ?? null,
    ordinary:[false,false], roster:seats.map(p=>p.hero.id), teams:seats.map(p=>Number(p.team!==player.team)), actionFamily:[0,0]};
  return { observation, privileged: privilegedState(game, playerId) };
}

// FIFO by colour. Reconcile unreported losses (e.g. crystal conversion)
// without ever treating those losses as casts.
export function energyLedger(stats, initial) {
  const queues = {};
  for (const k of ['gem','crystal']) queues[k] = Array(initial[k]).fill(false);
  Object.assign(stats, {refineOpportunities:0, refineActions:0, energySpentGem:0,
    energySpentCrystal:0, ultimateCasts:{}, refinedStonesConverted:0, refinedStones:0, convertedByAction:[], convertedGem:0});
  return (event, balance) => {
    const debit = [];
    const refine = event.type === 'refine';
    if (refine) stats.convertedByAction[stats.refineActions++] = 0;
    // Blood Rose flips a crystal into a gem without emitting a debit.
    const flip = !refine && event.gem === 1 && balance.crystal === queues.crystal.length - 1;
    const converted = flip && queues.crystal.shift();
    for (const [k, q] of Object.entries(queues)) {
      const delta = event[k] ?? 0;
      const before = balance[k] - delta;
      if (before < 0) throw Error('Invalid energy balance');
      while (q.length > before) q.shift();
      while (q.length < before) q.push(false);
      if (delta > 0) {
        if (refine) stats.refinedStones += delta;
        q.push(...Array(delta).fill(refine ? {index:stats.refineActions-1, kind:k} : converted));
      }
      if (delta < 0) {
        stats[k === 'gem' ? 'energySpentGem' : 'energySpentCrystal'] -= delta;
        for (const source of q.splice(0, -delta)) {
          debit.push({colour:k,source:source || null});
          if (!source) continue;
          stats.refinedStonesConverted++;
          stats.convertedByAction[source.index]++;
          if (source.kind === 'gem') stats.convertedGem++;
        }
      }
    }
    return debit;
  };
}

export function trackEnergy(game, behavior, frames, onCast = null) {
  const ledgers = game.players.map(p => energyLedger(behavior[p.id], p.energy));
  const stack = [];
  const effect = game.resolveSkillEffect;
  const mark = () => {
    const scope = stack.at(-1);
    if (frames && scope && !scope.before) scope.before = valueFrame(game, scope.id, scope.skill);
  };
  function record(event) {
    const id = event.playerId, p = game.player(id), b = behavior[id];
    if (event.type === 'turn') {
      if (game.canRefine(id)) b.refineOpportunities++;
      return;
    }
    const debit = ledgers[id](event, p.energy);
    if (!(event.gem < 0 || event.crystal < 0)) return;
    const scope = stack.at(-1);
    if (scope?.paid) return;
    const key = scope?.skill ?? game.activeTrigger?.skillId ?? 'unscoped';
    // Entropy Shift can charge an ally. Attribute the cast to the caster.
    const casts = behavior[scope?.id ?? id].ultimateCasts;
    casts[key] = (casts[key] ?? 0) + 1;
    onCast?.(scope?.id ?? id, key, debit, id);
    if (scope) scope.paid = true;
  }
  game.resolveSkillEffect = function* (definition, payload, ...args) {
    const id = payload.player.id;
    const scope = {id, skill:definition.id};
    stack.push(scope);
    const direct = definition.id === 'adventurerParadise' && payload.player.hero.id === 'trickAdventurer';
    const start = direct && {...payload.player.energy};
    try {
      if (direct) mark();
      return yield* effect.call(this, definition, payload, ...args);
    } finally {
      if (direct) {
        const {gem, crystal} = payload.player.energy;
        record({type:'energy', playerId:id, gem:gem-start.gem, crystal:crystal-start.crystal});
      }
      stack.pop();
      if (scope.paid && scope.before) frames.push({id, skill:scope.skill, before:scope.before,
        after:game.winner ? {terminal:Number(game.winner === payload.player.team)} : valueFrame(game,id,scope.skill)});
    }
  };
  if (frames) {
    const pay = game.payEnergy, paySkill = game.paySkillEnergy;
    game.payEnergy = function(id,...args) { mark(); return pay.call(this,id,...args); };
    game.paySkillEnergy = function*(id,...args) { mark(); return yield* paySkill.call(this,id,...args); };
  }
  return record;
}

// Estimated morale loss from overflow. Only public counts and healing are used.
function overflowAfter(player, damage, healing = 0) {
  return Math.max(0, player.hand.length + Math.max(0, damage - healing) - player.handLimit);
}

export function sagePlan({game, playerId, request, candidates}) {
  const sage = game.player(playerId);
  const morale = game.teams[sage.team].morale;
  const elements = sage.hand.map(card => card.getTraits({game, playerId}).elements);
  if (request.skillId === 'wisdomCodex' && ['cardSet', 'selectCards'].includes(request.stage) &&
      candidates.every(fee => Array.isArray(fee) && fee.length === 1)) {
    const scores = candidates.map(([discard]) => {
      const remaining = elements.filter((_, i) => i !== discard);
      const counts = new Map();
      for (const group of remaining) for (const element of group)
        counts.set(element, (counts.get(element) ?? 0) + 1);
      const largest = Math.max(0, ...counts.values());
      return (sage.energy.gem ? 3 : 1) * Math.min(remaining.length, counts.size)
        + 2 * Math.max(0, largest - 1) + Number(counts.has('light'));
    });
    return {index:scores.indexOf(Math.max(...scores)), reason:'retain-codex-diversity-and-rebound-set'};
  }
  if (request.type === 'healing' && request.context.damageType === 'spell') {
    const scores = candidates.map(healing => {
      const taken = request.context.amount - healing;
      const overflow = overflowAfter(sage, taken);
      const rebound = taken === 1 && elements.some((group, i) =>
        elements.slice(i + 1).some(other => other.some(element => group.includes(element))));
      const gained = taken > 3 ? Math.min(2, Math.max(0, game.getEnergyLimit(playerId) - sage.energy.gem - sage.energy.crystal)) : 0;
      const loss = request.context.moraleLoss === false ? 0 : overflow;
      return (loss >= morale ? -1000 : 0) - loss * 4 + gained * 2 + Number(rebound)
        + Math.min(Math.max(0, sage.handLimit - sage.hand.length), taken) - healing * .2;
    });
    return {index:scores.indexOf(Math.max(...scores)), reason:'weigh-healing-against-draws-and-codex'};
  }
  if (candidates.every(action => action?.type === 'refine' && action.stones)) {
    const scores = candidates.map(({stones}) => stones.gem * 3 - stones.crystal);
    return {index:scores.indexOf(Math.max(...scores)), reason:'reserve-gems-for-codex'};
  }
  const refine = candidates.findIndex(action => action?.direction === 'refine');
  const codexRoot = candidates.findIndex(action => action?.direction === 'heroSkill' &&
    action.skillId === 'arcaneCodex' && (action.mode == null || action.mode === 'enemy'));
  // Demon Blade deals 3 spell damage to Sage upon leaving hand before Arcane
  // Codex damages the target; avoid paying it when safe cards already win or
  // when its 3 damage would defeat Sage first.
  const isDemonBlade = card => card?.category !== 'basic' && card?.name === 'demonBlade';
  const demonBladeLethal = overflowAfter(sage, 3, sage.healing) >= morale;
  const safeElements = sage.hand.filter(card => !isDemonBlade(card))
    .map(card => card.getTraits({game, playerId}).elements);
  // One representative element per card is a conservative count for multi-element cards.
  const safeDamage = new Set(safeElements.map(group => group[0]).filter(Boolean)).size - 1;
  const fullDamage = new Set(elements.map(group => group[0]).filter(Boolean)).size - 1;
  const damage = demonBladeLethal ? safeDamage : fullDamage;
  const arcaneStep = candidates.every(action => action?.type === 'skill' && action.skillId === 'arcaneCodex');
  if (arcaneStep) {
    if (request.stage === 'targets') {
      const winning = candidates.findIndex(action => {
        const target = game.player(action.targetIds[0]);
        return target.team !== sage.team && damage > 0
          && overflowAfter(target, damage, target.healing) >= game.teams[target.team].morale;
      });
      if (winning >= 0) return {index:winning, reason:'codex-target-takes-damage-first'};
    } else if (request.stage === 'costCards') {
      const target = candidates[0].targetIds?.length ? game.player(candidates[0].targetIds[0]) : null;
      if (target && target.team !== sage.team) {
        const enemyMorale = game.teams[target.team].morale;
        const complete = candidates.findIndex(action => action.complete &&
          overflowAfter(target, action.cardIds.length - 1, target.healing) >= enemyMorale);
        if (complete >= 0) return {index:complete, reason:'codex-target-takes-damage-first'};
        const safeLethal = safeDamage > 0 && overflowAfter(target, safeDamage, target.healing) >= enemyMorale;
        if (safeLethal || (!demonBladeLethal && fullDamage > 0 && overflowAfter(target, fullDamage, target.healing) >= enemyMorale)) {
          const safeExtend = candidates.findIndex(action => !action.complete &&
            !isDemonBlade(game.cards.get(action.cardIds.at(-1))));
          if (safeExtend >= 0) return {index:safeExtend, reason:'codex-target-takes-damage-first'};
          if (!demonBladeLethal) {
            const extend = candidates.findIndex(action => !action.complete);
            if (extend >= 0) return {index:extend, reason:'codex-target-takes-damage-first'};
          }
        }
      }
    } else {
      const winning = candidates.findIndex(action => {
        const target = game.player(action.targetIds[0]);
        return target.team !== sage.team && overflowAfter(target, (action.cardIds?.length ?? 0) - 1, target.healing)
          >= game.teams[target.team].morale && (!demonBladeLethal || !action.cardIds?.some(id => isDemonBlade(game.cards.get(id))));
      });
      if (winning >= 0) return {index:winning, reason:'codex-target-takes-damage-first'};
    }
  }
  if (refine < 0 && codexRoot < 0) return null;
  const lethal = game.players.some(target => target.team !== sage.team &&
    damage > 0 && overflowAfter(target, damage, target.healing) >= game.teams[target.team].morale);
  if (lethal && codexRoot >= 0) return {index:codexRoot, reason:'codex-can-finish-enemy'};
  if (lethal && refine >= 0 && !sage.energy.gem && game.stoneCounts(sage.team).gem && damage >= 2 && morale > 2)
    return {index:refine, reason:'prepare-codex-for-visible-overflow-lethal'};
  return null;
}

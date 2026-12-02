// Compare named attack routes only when the tactical policy chose an attack.
// A root summary lists legal targets. The completion scores the actual
// card/target/fee and keeps the tactical policy's choice on ties.
function declarationValue(game, hero, skill, actor, target, fee) {
  const count = target.hand.length;
  const netDamage = Math.max(0, count + 2 - target.healing - target.handLimit);
  if (hero === 'witchHunter' && skill === 'witchSting')
    return count === 1 ? 4 : 1;
  if (hero === 'magicSwordsman' && skill === 'hadesTremor') {
    const handAfterHit = Math.max(0, actor.handLimit - 2);
    const netCards = handAfterHit - (actor.hand.length - 1);
    return netCards > 0 ? 1 + netCards + Number(netDamage > 0) : 0;
  }
  if (hero === 'holyLancer' && skill === 'heavenSpear')
    return actor.healing > 2 && count > 0 && netDamage >= game.teams[target.team].morale ? 4 : 0;
  if (hero === 'templar' && skill === 'divineMight')
    return count > 0 && netDamage > 0 ? 2 + netDamage : 0;
  if (hero === 'barrierMaster' && skill === 'wildGodRite')
    return actor.hero.state.ritual < 3 ? 1 : 0;
  if (hero === 'brave') {
    if (skill === 'stillMind' && actor.energy.gem + actor.energy.crystal < game.getEnergyLimit(actor.id))
      return 1 + netDamage;
    if (skill === 'roar' && count + 4 - target.healing > target.handLimit)
      return 2 + Number(count === 0);
  }
  if (hero === 'cardinal' && skill === 'prayerRite' && actor.hero.state.silverBullets > 1)
    return Number(game.players.some(p => p.team === actor.team && p.hand.length >= p.handLimit - 1
      && p.healing === 0 && game.getHealingLimit(p.id) > 0));
  if (hero === 'windSwordmaster') {
    if (skill === 'stormArt' && target.getStatus('holyShield').length) return 2 + netDamage;
    if (skill === 'galeArt' && actor.hand.filter(card => card.type === 'attack').length >= 2) return 2;
  }
  if (hero === 'redLotusKnight' && skill === 'scarletCovenant')
    return actor.healing < game.getHealingLimit(actor.id) ? 1 : 0;
  if (hero === 'berserker') {
    if (skill === 'bloodBlade') return (count === 2 ? 2 : count === 3 ? 1 : 0);
    if (skill === 'bloodyRoar') return count > 0 ? 2 + netDamage : 0;
  }
  if (hero === 'marksman' && skill === 'precisionShot') {
    // Force-hit leaves one damage. Prefer it when that point already costs
    // morale, and no healing can absorb it.
    return count >= target.handLimit && !target.healing ? 3 : 0;
  }
  if (hero === 'fighter') {
    const spirit = actor.hero.state.spirit;
    const freeAfterAttack = actor.handLimit - actor.hand.length + 1;
    if (skill === 'chargedStrike' && spirit + 1 <= freeAfterAttack)
      return 1 + Number(count <= 1);
    if (skill === 'stunningBlow' && spirit - 1 <= freeAfterAttack && count > 1)
      return 1 + netDamage;
  }
  if (hero === 'beastWarrior' && skill === 'reverseIaido') {
    // Need strictly more discards than enemy cards to reduce morale.
    const needed = Math.max(0, count - 1);
    if (actor.hero.state.souls < needed || (fee != null && fee < needed)) return 0;
    return Math.max(0, 3 - (fee ?? needed) * .5 - netDamage);
  }
  return 0;
}

export function refineAttack(input, baseline) {
  const {candidates, game, playerId, summaries, v3} = input;
  const chosen = candidates[baseline];
  const root = chosen?.direction === 'attack';
  const namedStep = chosen?.type === 'play' && chosen.skillId != null;
  if (!root && !namedStep) return baseline;
  const actor = game.player(playerId);
  let result = baseline, best = 0;
  for (const i of [baseline, ...candidates.keys()]) {
    const option = candidates[i];
    if (!option?.skillId || (root ? option.direction !== 'attack' : option.type !== 'play')) continue;
    const targets = option.targetId != null ? [option.targetId] : summaries?.[i]?.targetIds ?? [];
    for (const id of targets) {
      const target = game.player(id);
      if (actor.team === target.team) continue;
      const score = declarationValue(game, v3.hero, option.skillId, actor, target, option.count);
      if (score > best) { best = score; result = i; }
    }
  }
  return result;
}

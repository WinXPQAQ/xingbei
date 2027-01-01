// Several optional discards are answered by the *affected seat*. Evaluate
// its own hand and the publicly visible damage, even when a teammate or an
// opponent owns the skill. Retain the tactical card valuation for the fee.
export function urgentReaction(input, baseline, policy) {
  const {request, candidates, game, playerId} = input;
  if (request.type !== 'cardChoice' || !request.optional || request.count !== 1) return baseline;
  const skip = candidates.indexOf(null);
  if (skip < 0) return baseline;
  const actor = game.player(playerId);
  const morale = game.teams[actor.team].morale;
  const overflow = incoming => Math.max(0, actor.hand.length + incoming - actor.handLimit);
  if (request.skillId === 'royalPressure') {
    const source = game.player(request.context.sourceId);
    if (morale > overflow(2)) {
      if (game.teams[source.team].morale !== 1) return baseline;
      if (source.team !== actor.team) return skip;
    }
  } else if (['trickTreatCost','jealousResponse','blackHoleResponse'].includes(request.skillId)) {
    if (morale > overflow(Math.max(0, 2 - actor.healing))) return baseline;
  } else return baseline;
  if (baseline !== skip) return baseline;
  let best = skip, cost = Infinity;
  for (const [i, set] of candidates.entries()) {
    if (!Array.isArray(set) || set.length !== 1) continue;
    const value = policy.cardScore(game, playerId, actor.hand[set[0]]);
    if (value < cost) { best = i; cost = value; }
  }
  return best;
}

// Counterfactual branch control for one focal seat during one turn.
// The driver replays an exact forced prefix (all choices up to and including
// the branched label). This control only finds the next strategic node of the
// focal turn, records its observation and stops the game. Rules and
// candidates are never changed.
//
// Labels are per candidate; several candidates may share one label. For skill
// costs only the decision to stop or add another card is branched.
// Reaction decisions (opt-in via reactions=true): healing amount, and the
// first card of a wisdom-codex discard / spell-rebound set.
export function reactionLabels({ request, candidates, game, playerId }) {
  if (request.type === 'healing') return candidates.map(value => 'heal:' + value);
  if (request.type === 'cardChoice' && ['wisdomCodex', 'spellRebound'].includes(request.skillId)
      && !(request.selectedIndices ?? []).length) {
    const hand = Array.isArray(request.cards) ? request.cards : game.player(playerId).hand;
    return candidates.map(value => value === null ? 'skip' : Array.isArray(value) && value.length
      ? 'card:' + hand[value[0]].name + ':' + hand[value[0]].getTraits({ game, playerId }).elements.join('+') : 'done');
  }
  return null;
}
export function strategicLabels({ request, candidates }) {
  if (request.type !== 'action') return null;
  if (request.stage === 'direction') return candidates.map(candidate => candidate.direction);
  if (request.stage === 'skill') return candidates.map(candidate => 'skill:' + candidate.skillId);
  if (request.stage === 'targets') return candidates.map(candidate =>
    'target:' + (candidate.targetIds ? candidate.targetIds.join(',') : candidate.targetId));
  if (request.stage === 'targetCount') return candidates.map(candidate => 'count:' + candidate.targetCount);
  if (request.stage === 'costCards' && candidates.some(candidate => candidate.complete) && candidates.length > 1)
    return candidates.map(candidate => candidate.complete ? `stop:${candidate.cardIds.length}` : `more:${candidate.cardIds.length}`);
  return null;
}
const distinct = labels => [...new Set(labels)];

export function createBranchControl({ seat, focalTurn, expand = false, reactions = false }) {
  // focalTurn null: stop at the seat's next strategic node in any turn (search).
  if (!Number.isInteger(seat) || (focalTurn != null && !Number.isInteger(focalTurn))) throw new Error('Invalid branch control');
  let status = 'running', labels = null, stage = null, turn = null, requestType = null, context = null;
  const stop = reason => {
    status = reason;
    const error = new Error(`Branch stopped: ${reason}`);
    error.branchStop = reason;
    throw error;
  };
  return {
    seat,
    stop,
    step(input) {
      if (!expand || status !== 'running' || (focalTurn != null && input.turn !== focalTurn)) return {};
      const reaction = reactions ? reactionLabels(input) : null;
      if (!reaction && input.game.turn.state?.playerId !== seat) return {};
      const current = reaction ?? (reactions === 'only' ? null : strategicLabels(input));
      if (!current || distinct(current).length < 2) return {};
      labels = current; stage = input.request.stage ?? null; turn = input.turn; requestType = input.request.type;
      const ctx = input.request.context ?? {}, me = input.game.player(seat);
      context = { damageType: ctx.damageType ?? null, amount: ctx.amount ?? null, skillId: input.request.skillId ?? ctx.skillId ?? null,
        healing: me.healing, hand: me.hand.length, handLimit: me.handLimit, gem: me.energy.gem };
      return { record: { labels, stage } };
    },
    info() {
      return { status: status === 'running' ? 'complete' : status, labels, stage, turn, requestType, context };
    },
  };
}

// Counterfactual branch control for one focal seat during one turn.
// The driver replays an exact forced prefix (all choices up to and including
// the branched label). This control only finds the next strategic node of the
// focal turn, records its observation and stops the game. Rules and
// candidates are never changed.
//
// Labels are per candidate; several candidates may share one label. For skill
// costs only the decision to stop or add another card is branched.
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

export function isV36Searchable({ request, candidates }) {
  if (!candidates || candidates.length < 2) return false;
  if (request.type === 'action') return true;
  if (request.type === 'response' || request.type === 'healing') return true;
  if (request.optional === true && request.type !== 'overflow') return true;
  return false;
}

export function createBranchControl({
  seat = null,
  seats = null,
  focalTurn = null,
  expand = false,
  mode = 'legacy',
  maxTop1Prob = 0.82,
  minCandProb = 0.05,
  topK = 3,
  beliefMode = 'model',
  allowResponse = true,
  allowHealing = true,
  allowOptional = true,
} = {}) {
  const seatList = Array.isArray(seats) ? seats : (seat != null ? [seat] : []);
  if (!seatList.length || seatList.some(s => !Number.isInteger(s)) || (focalTurn != null && !Number.isInteger(focalTurn))) {
    throw new Error('Invalid branch control');
  }
  const seatSet = new Set(seatList);
  let status = 'running', labels = null, stage = null, turn = null, activeSeat = seatList[0], requestType = null;
  const stop = reason => {
    status = reason;
    const error = new Error(`Branch stopped: ${reason}`);
    error.branchStop = reason;
    throw error;
  };
  return {
    seat: seatList[0],
    seats: seatList,
    mode,
    owns(playerId) {
      return seatSet.has(playerId);
    },
    markNode(meta) {
      activeSeat = meta.seat;
      requestType = meta.requestType ?? null;
      stage = meta.stage ?? null;
      turn = meta.turn ?? null;
      labels = meta.labels ?? null;
    },
    stop,
    step(input) {
      if (!expand || status !== 'running' || (focalTurn != null && input.turn !== focalTurn)) return {};
      if (!seatSet.has(input.playerId)) return {};
      if (mode === 'v36-team') {
        const reqType = input.request.type;
        if (!input.candidates || input.candidates.length < 2) return {};
        const allowed = (
          reqType === 'action'
          || (allowResponse && reqType === 'response')
          || (allowHealing && reqType === 'healing')
          || (allowOptional && input.request.optional === true && reqType !== 'overflow')
        );
        if (!allowed) return {};
        return {
          gate: {
            seat: input.playerId,
            hero: input.game.player(input.playerId).hero.id,
            requestType: reqType,
            stage: input.request.stage ?? null,
            turn: input.turn,
            numCandidates: input.candidates.length,
            maxTop1Prob,
            minCandProb,
            topK,
            beliefMode,
          },
        };
      }
      if (input.game.turn.state?.playerId !== input.playerId) return {};
      const current = strategicLabels(input);
      if (!current || distinct(current).length < 2) return {};
      activeSeat = input.playerId; requestType = input.request.type;
      labels = current; stage = input.request.stage; turn = input.turn;
      return { record: { labels, stage } };
    },
    info() {
      return { status: status === 'running' ? 'complete' : status, seat: activeSeat, requestType, labels, stage, turn };
    },
  };
}

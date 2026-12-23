export const PAID_SKILL_CHOICES = new Set([
      'adjudicate', 'angelSong', 'animalCompanion', 'banishingRealm', 'charge',
      'compassion', 'curseReshape', 'deathMatch', 'dominate', 'doubleEcho',
      'elfRitual', 'elfSwordDance', 'entropyShift', 'envyPursuit', 'eucharist',
      'flamePrayer', 'forbiddenPower', 'friendshipBond', 'greed', 'hadesTremor',
      'heavenSin', 'heroicSummon', 'holyContract', 'holyScripture', 'hopeFugue',
      'iaidoStance', 'judgmentRitual', 'magicEye', 'manaEntropy', 'manaTide',
      'mass', 'naplesSolo', 'pastPresent', 'petEnhancement', 'prayer', 'rend',
      'runeReconstruction', 'soulAmplify', 'spiritCollapse', 'spiritualGift',
      'stealth', 'swordAfterimage', 'swordSeverance', 'swordShadow', 'temperance',
      'trueShadow', 'twistedLove', 'unyielding', 'warGodBody', 'wishFulfillment',
      'wordExtra',
  ]);
export const HIGH_CONF_NUMBER_CHOICES = new Set(['swordQiSlash']);

export function subchoiceGate({type, skillId}, count) {
  if (count < 2) return null;
  const width = {playerChoice:5, numberChoice:4, skillChoice:2}[type];
  if (!width) return null;
  const maxTop1Prob = type === 'playerChoice' || (type === 'numberChoice' && HIGH_CONF_NUMBER_CHOICES.has(skillId))
    ? 1.01 : type === 'skillChoice' && PAID_SKILL_CHOICES.has(skillId) ? 0.98 : 0.88;
  return {maxTop1Prob, minCandProb:0, topK:Math.min(count,width)};
}

export const TARGET16_HEROES = new Set(['swordEmperor', 'mystic', 'sinBishop', 'spiritTide', 'swordWitch', 'brave', 'magicArcher', 'holyAdjudicator', 'prayer', 'bard', 'bloodWitch', 'elderPriest', 'gluttonousGirl', 'magicSwordsman', 'redLotusKnight', 'swordChild']);
export const GEM_ONLY_HEROES = new Set(['beastWarrior', 'berserker', 'bloodWitch', 'gluttonousGirl', 'headMaid', 'holidayMage', 'holyLancer', 'magicSwordsman', 'magicalGirl', 'plagueMage', 'sage', 'slothGirl', 'soulWarlock', 'starfallWitch', 'swordWitch']);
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
  unlockCriticalEndgame = false,
  probeTarget16Refine = false,
  allowSkillSubchoices = false,
  probeRefineRate = 0.0,
  tailProbeProb = 0.0,
  highConfAuditRate = 0.0,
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
        const sub = allowSkillSubchoices && ['playerChoice', 'numberChoice', 'skillChoice'].includes(reqType);
        const allowed = sub || (
          reqType === 'action'
          || (allowResponse && reqType === 'response')
          || (allowHealing && reqType === 'healing')
          || (allowOptional && input.request.optional === true && reqType !== 'overflow')
        );
        if (!allowed) return {};
        const player = input.game.player(input.playerId);
        const ownTeam = input.game.teams?.[player.team];
        const enemyTeam = input.game.teams?.[player.team === 'red' ? 'blue' : 'red'];
        const criticalEndgame = Boolean(
          unlockCriticalEndgame
          && (sub || reqType === 'action' || reqType === 'response' || reqType === 'healing')
          && ownTeam && enemyTeam
          && (ownTeam.morale <= 2 || enemyTeam.morale <= 2 || ownTeam.cups >= 4 || enemyTeam.cups >= 4)
        );
        const effStage = input.request.stage ?? null;
        let forceCandIndices = null;
        let effMaxTop1 = criticalEndgame ? 1.01 : maxTop1Prob;
        if (
          !criticalEndgame
          && probeRefineRate > 0
          && reqType === 'action'
          && effStage === 'direction'
          && (player.energy.gem + player.energy.crystal) < 3
        ) {
          const refineIdx = input.candidates.findIndex(c => c.direction === 'refine');
          if (refineIdx >= 0 && (((input.turn * 37 + input.playerId * 17) % 100) < Math.round(probeRefineRate * 100))) {
            forceCandIndices = [refineIdx];
            effMaxTop1 = Math.max(effMaxTop1, 0.985);
          }
        }
        let width = criticalEndgame && reqType === 'action' && effStage === 'direction' ? Math.max(topK, 4) : topK;
        let floor = criticalEndgame ? 0 : minCandProb;
        const target = TARGET16_HEROES.has(player.hero.id);
        if (sub) {
          const gate = subchoiceGate(input.request, input.candidates.length);
          effMaxTop1 = gate.maxTop1Prob;
          floor = gate.minCandProb;
          width = gate.topK;
        }
        if (probeTarget16Refine && target && reqType === 'action' && effStage === 'direction'
            && player.energy.gem + player.energy.crystal < input.game.getEnergyLimit(input.playerId)) {
          const idx = input.candidates.findIndex(c => c.direction === 'refine');
          if (GEM_ONLY_HEROES.has(player.hero.id) && !input.game.stoneCounts(player.team).gem) {
            forceCandIndices = null;
          } else if (idx >= 0) {
            forceCandIndices = [idx];
            effMaxTop1 = 1.01;
            width = Math.max(width, 3);
          }
        }
        return {
          gate: {
            seat: input.playerId,
            hero: player.hero.id,
            requestType: reqType,
            skillId: input.request.skillId ?? null,
            stage: effStage,
            turn: input.turn,
            numCandidates: input.candidates.length,
            maxTop1Prob: effMaxTop1,
            minCandProb: floor,
            topK: width,
            beliefMode,
            criticalEndgame,
            refineIndex: reqType === 'action' && effStage === 'direction'
              ? input.candidates.findIndex(c => c?.direction === 'refine') : -1,
            ...(forceCandIndices ? { forceCandIndices } : {}),
            ...(tailProbeProb > 0 ? { tailProbeProb } : {}),
            ...(highConfAuditRate > 0 ? { highConfAuditRate } : {}),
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

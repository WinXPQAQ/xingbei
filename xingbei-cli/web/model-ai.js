export const modelEnabled = window.XINGBEI_MODEL === true;
export const isV36Model = modelEnabled && window.XINGBEI_MODEL_PROTOCOL === 'entity-v3.6';

let v36Module = null;
let legacyModules = null;

if (isV36Model) {
  v36Module = await import('/web/v36-ai.js');
} else if (modelEnabled) {
  const [cand, obs, prev, teach] = await Promise.all([
    import('/training/candidates.mjs'),
    import('/training/observation.mjs'),
    import('/training/preview.mjs'),
    import('/training/teacher.mjs'),
  ]);
  legacyModules = { ...cand, ...obs, ...prev, ...teach };
}

const clients = new WeakMap();

export function installModel(game, isHuman, session, gate, hooks = {}) {
  if (!modelEnabled) return;
  if (isV36Model) return v36Module.installV36Model(game, isHuman, session, gate, hooks);
  const { decisionPlayer } = legacyModules;
  const id = [...crypto.getRandomValues(new Uint8Array(24))].map(n => n.toString(16).padStart(2, '0')).join('');
  clients.set(game, { id, sequence: 0, session, gate });
  const original = game.interactiveDecision.bind(game);
  game.interactiveDecision = async (request, options) => {
    const playerId = decisionPlayer(request);
    if (isHuman(playerId)) return original(request, options);
    const result = await modelChoice(game, playerId, request);
    if (request.type === 'overflow') return game.resolveOverflowWithDecisions(playerId, result, options);
    return result;
  };
}

export async function modelChoice(game, playerId, request = { type: 'action' }) {
  if (isV36Model) return v36Module.v36Choice(game, playerId, request);
  const { actionCandidates, decisionCandidates, encodeDecision, enrichPreview, teacherIndex } = legacyModules;
  const client = clients.get(game);
  await client.gate();
  client.session.assert();
  const candidates = request.type === 'action' ? actionCandidates(game, playerId) : decisionCandidates(game, request);
  const input = { game, playerId, request, candidates };
  const baselineVersion = window.XINGBEI_MODEL_BASELINE;
  if (!['v1.5', 'experimental/hero-foundation-1'].includes(baselineVersion)) throw new Error('模型基础策略身份缺失');
  const baseline = teacherIndex(input, baselineVersion);
  const observation = encodeDecision(input);
  enrichPreview(observation);
  const sequence = client.sequence;
  const response = await fetch('/api/model/choose', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ session: client.id, sequence, seat: playerId, baselineVersion, baseline, observation }),
    signal: AbortSignal.timeout(30000),
  });
  client.session.assert();
  const result = await response.json();
  client.session.assert();
  if (!response.ok || result.sequence !== sequence || !Number.isInteger(result.choice) || result.choice < 0 || result.choice >= candidates.length) {
    throw new Error(`模型推理失败，请重新开始：${result.error || '无效返回'}`);
  }
  client.sequence++;
  return candidates[result.choice];
}

export function markTurnBoundary(game) {
  if (isV36Model) v36Module.markV36TurnBoundary(game);
}

export function invalidateTurnSearch(game) {
  if (isV36Model) v36Module.invalidateV36TurnSearch(game);
}

export function executeModelAction(game, actorId, action, baseOptions) {
  if (isV36Model) return v36Module.executeV36Action(game, actorId, action, baseOptions);
  return null;
}

export function getModelMeta() {
  return isV36Model ? v36Module.getV36Meta() : null;
}

export function nextSearchMode(current) {
  return isV36Model ? v36Module.nextV36Mode(current) : null;
}

export function setSearchMode(mode) {
  return isV36Model ? v36Module.setV36SearchMode(mode) : null;
}

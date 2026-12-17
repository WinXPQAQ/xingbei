import { resolveDecision } from '/training/decision-runner.mjs';
import { DECISION_MODE_V3 } from '/training/decision-space.mjs';
import { decisionPlayer } from '/training/candidates.mjs';
import { createEntityEncoder } from '/training/entity/observation.mjs';
import { PublicFaceMemory } from '/training/public-hand-memory.mjs';
import { executeV3Activation } from '/training/v3-activation.mjs';
import { attackExecutionOptions } from '/training/v3-attacks.mjs';
import { Cancelled } from './session.js';

const clients = new WeakMap();
const MODE_ORDER = ['search', 'deep', 'fast'];
const RETRYABLE_HTTP_STATUS = new Set([408, 429, 500, 502, 503, 504]);
const CHOOSE_RETRY_DELAYS_MS = [500, 1200, 2200, 3500];
const CONFIG_RETRY_DELAYS_MS = [400, 1000];

async function parseJsonResponse(response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function waitBackoff(session, ms) {
  if (session?.delay) {
    await session.delay(ms);
  } else {
    await new Promise(resolve => setTimeout(resolve, ms));
  }
}

function isSessionResetError(status, parsed, sequence) {
  return status === 400
    && sequence > 0
    && typeof parsed?.error === 'string'
    && /Stale decision \(expected 0, got \d+\)/i.test(parsed.error);
}

const state = {
  meta: window.XINGBEI_MODEL_META ?? {
    label: 'V3.6',
    baseLabel: 'V3.6',
    searchMode: 'search',
    searchPresets: {
      fast: { label: '极速', description: '纯神经网络直出' },
      search: { label: '思考(H6)', description: '信念引导1轮前瞻' },
      deep: { label: '深度(H12)', description: '信念引导2轮前瞻' },
    },
  },
};

export function getV36Meta() {
  return state.meta;
}

export function nextV36Mode(current = state.meta.searchMode) {
  const index = MODE_ORDER.indexOf(current);
  return MODE_ORDER[(index + 1) % MODE_ORDER.length];
}

export async function setV36SearchMode(mode) {
  const body = JSON.stringify({ searchMode: mode });
  let lastError = null;
  for (let attempt = 1; attempt <= CONFIG_RETRY_DELAYS_MS.length + 1; attempt++) {
    let response = null;
    let data = null;
    let retriable = false;
    try {
      response = await fetch('/api/model/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal: AbortSignal.timeout(10000),
      });
      data = await parseJsonResponse(response);
    } catch (err) {
      retriable = true;
      lastError = new Error(`切换 AI 模式网络异常：${err?.message || '连接中断'}`);
    }
    if (!retriable) {
      if (response.ok && data) {
        state.meta = {
          label: data.label,
          baseLabel: data.baseLabel ?? state.meta.baseLabel,
          searchMode: data.searchMode,
          searchPresets: data.searchPresets ?? state.meta.searchPresets,
          hasBeliefHead: data.hasBeliefHead,
          hasTacticalV38: Boolean(data.hasTacticalV38),
          checkpointSha256: data.checkpointSha256 ?? state.meta.checkpointSha256 ?? null,
          revision: data.revision ?? state.meta.revision ?? null,
          stats: data.stats,
        };
        window.XINGBEI_MODEL_META = { ...(window.XINGBEI_MODEL_META ?? {}), ...state.meta };
        return state.meta;
      }
      if (RETRYABLE_HTTP_STATUS.has(response.status) || (response.ok && !data)) {
        retriable = true;
        lastError = new Error(data?.error || `AI 服务暂不可达 (HTTP ${response.status})`);
      } else {
        throw new Error(data?.error || `切换 AI 模式失败 (HTTP ${response.status})`);
      }
    }
    if (attempt <= CONFIG_RETRY_DELAYS_MS.length) {
      await waitBackoff(null, CONFIG_RETRY_DELAYS_MS[attempt - 1]);
    }
  }
  throw lastError || new Error('切换 AI 模式失败');
}

export function captureSnapshot(game) {
  return JSON.parse(JSON.stringify({
    players: game.players.map(p => p.toJSON()),
    cards: [...game.cards.values()].map(c => c.toJSON()),
    deck: game.deck.map(c => c.id),
    discard: game.discard.map(c => c.id),
    field: game.field.map(c => c.id),
    outside: game.outside.map(c => c.id),
    current: game.current,
    winner: game.winner,
    teams: game.teams,
    turn: game.turn.state,
    extraTurns: game.turn.extraTurns ?? [],
    followupTurns: game.turn.followupTurns ?? [],
    resumePlayerId: game.turn.resumePlayerId ?? null,
    publicHistory: game.publicHistory,
  }));
}

function randomSessionId() {
  return [...crypto.getRandomValues(new Uint8Array(24))]
    .map(n => n.toString(16).padStart(2, '0'))
    .join('');
}

export function installV36Model(game, isHuman, session, gate, hooks = {}) {
  if (!game.publicFaceMemory) game.publicFaceMemory = new PublicFaceMemory();
  const originalInteractive = game.interactiveDecision.bind(game);
  const client = {
    id: randomSessionId(),
    sequence: 0,
    session,
    gate,
    isHuman,
    hooks,
    encoder: createEntityEncoder({
      tacticalV34: true,
      cardCountV36: true,
      tacticalV38: Boolean(state.meta.hasTacticalV38),
    }),
    turnSnapshot: null,
    turnStartConfig: null,
    turnForcedPrefix: [],
    turnSearchable: false,
    turnDeckSize: game.deck.length,
    originalInteractive,
  };
  clients.set(game, client);

  game.interactiveDecision = async (request, options = {}) => {
    const playerId = decisionPlayer(request);
    if (isHuman(playerId)) {
      client.turnSearchable = false;
      const { choose, ...humanOpts } = options ?? {};
      return originalInteractive(request, humanOpts);
    }
    // Preserve executeV3Activation / attackExecutionOptions pre-committed interceptors.
    if (!['response', 'target', 'overflow'].includes(request.type)
      && typeof options?.choose === 'function'
      && !options.choose._v36Fallback) {
      const committed = await options.choose(request);
      if (committed !== undefined) return committed;
    }
    const result = await v36Choice(game, playerId, request);
    if (request.type === 'overflow' && !request.resolveInternally) {
      return game.resolveOverflowWithDecisions(playerId, result, options);
    }
    return result;
  };
}

export function markV36TurnBoundary(game) {
  const client = clients.get(game);
  if (!client) return;
  const startHeroIds = game.initialConfig?.heroIds ?? game.players.map(p => p.hero.id);
  const canSnap = !game.winner
    && !client.isHuman(game.current)
    && !game.turn.state
    && !game.players.some(p => p.pendingOverflow)
    && !game.processingRuleEvents
    && !(game.pendingRuleEvents?.length)
    && game.players.every((p, i) => p.hero.id === startHeroIds[i]);
  if (canSnap) {
    client.turnSnapshot = captureSnapshot(game);
    client.turnStartConfig = {
      ...(game.initialConfig ?? {}),
      seed: game.initialConfig?.seed ?? 1,
      heroIds: [...startHeroIds],
      ruleVariant: 'standard',
    };
    client.turnForcedPrefix = [];
    client.turnSearchable = true;
    client.turnDeckSize = game.deck.length;
  } else {
    client.turnSnapshot = null;
    client.turnStartConfig = null;
    client.turnForcedPrefix = [];
    client.turnSearchable = false;
  }
}

export function invalidateV36TurnSearch(game) {
  const client = clients.get(game);
  if (client) client.turnSearchable = false;
}

export async function v36Choice(game, playerId, request = { type: 'action' }) {
  const client = clients.get(game);
  if (!client) throw new Error('V3.6 模型未安装到当前对局');

  return resolveDecision(game, playerId, request, async input => {
    // Detect deck reshuffle mid-turn (browser RNG diverges from snapshot seed after a reshuffle).
    if (game.deck.length > client.turnDeckSize) {
      client.turnSearchable = false;
    } else {
      client.turnDeckSize = game.deck.length;
    }

    const reqType = input.request.type;
    const stage = input.request.stage ?? null;
    const recordForced = chosenIndex => {
      if (!client.turnSearchable) return;
      const entry = { playerId, type: reqType, index: chosenIndex };
      if (stage != null) entry.stage = stage;
      client.turnForcedPrefix.push(entry);
    };

    if (input.candidates.length === 1) {
      recordForced(0);
      return 0;
    }

    await client.gate();
    client.session.assert();

    const observation = client.encoder(input);
    observation.v3 = input.v3;

    const searchableType = reqType === 'action'
      || reqType === 'response'
      || reqType === 'healing'
      || (input.request.optional === true && reqType !== 'overflow');
    const searchContext = (
      client.turnSearchable
      && searchableType
      && client.turnSnapshot
      && state.meta.searchMode !== 'fast'
    ) ? {
      canSearch: true,
      snapshot: client.turnSnapshot,
      startConfig: client.turnStartConfig,
      prefix: client.turnForcedPrefix,
      seat: playerId,
      requestType: reqType,
      stage,
      optional: input.request.optional === true,
    } : null;

    let sequence = client.sequence;
    const buildPayloadBody = () => JSON.stringify({
      session: client.id,
      sequence,
      seat: playerId,
      observation,
      searchContext,
      searchMode: state.meta.searchMode,
    });
    let payloadBody = buildPayloadBody();
    let resyncedSession = false;
    let recoveredFromRetry = false;
    let result = null;

    while (true) {
      const maxAttempts = CHOOSE_RETRY_DELAYS_MS.length + 1;
      let lastError = null;
      let gotValidResult = false;

      try {
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          client.session.assert();
          client.hooks.onThinking?.({
            active: true,
            playerId,
            searchable: Boolean(searchContext),
            searchMode: state.meta.searchMode,
            requestType: reqType,
            stage,
            reconnecting: recoveredFromRetry || attempt > 1,
            attempt,
            maxAttempts,
          });

          let response = null;
          let parsed = null;
          let retriable = false;
          let failureReason = '';

          try {
            response = await fetch('/api/model/choose', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: payloadBody,
              signal: AbortSignal.timeout(60000),
            });
            client.session.assert();
            parsed = await parseJsonResponse(response);
            client.session.assert();
          } catch (err) {
            if (err instanceof Cancelled || client.session.cancelled) throw err;
            retriable = true;
            failureReason = err?.name === 'TimeoutError'
              ? 'AI 推理响应超时'
              : (err?.message || '网络连接中断');
          }

          if (!retriable) {
            // If the inference server restarted or evicted an idle session, seamlessly rotate
            // to a fresh stateless session ID once without breaking the active game.
            if (isSessionResetError(response.status, parsed, sequence) && !resyncedSession) {
              resyncedSession = true;
              recoveredFromRetry = true;
              client.id = randomSessionId();
              client.sequence = 0;
              sequence = 0;
              payloadBody = buildPayloadBody();
              attempt--;
              continue;
            }

            const validChoice = response.ok
              && parsed
              && parsed.sequence === sequence
              && Number.isInteger(parsed.choice)
              && parsed.choice >= 0
              && parsed.choice < input.candidates.length;

            if (validChoice) {
              result = parsed;
              gotValidResult = true;
              if (attempt > 1) recoveredFromRetry = true;
              break;
            }

            if (RETRYABLE_HTTP_STATUS.has(response.status) || (response.ok && !parsed)) {
              retriable = true;
              failureReason = parsed?.error || `服务暂不可达 (HTTP ${response.status})`;
            } else {
              throw new Error(`V3.6 模型推理失败，请重新开始：${parsed?.error || `无效返回 (HTTP ${response.status})`}`);
            }
          }

          recoveredFromRetry = true;
          lastError = new Error(`AI 服务连接中断：${failureReason}`);
          if (attempt < maxAttempts) {
            client.hooks.onThinking?.({
              active: true,
              playerId,
              searchable: Boolean(searchContext),
              searchMode: state.meta.searchMode,
              requestType: reqType,
              stage,
              reconnecting: true,
              attempt,
              maxAttempts,
            });
            await waitBackoff(client.session, CHOOSE_RETRY_DELAYS_MS[attempt - 1]);
          }
        }
      } finally {
        client.hooks.onThinking?.({ active: false, playerId });
      }

      if (gotValidResult) {
        if (recoveredFromRetry) client.hooks.onReconnected?.({ playerId });
        break;
      }

      if (typeof client.hooks.onModelDisconnect === 'function') {
        const shouldRetry = await client.hooks.onModelDisconnect({
          playerId,
          error: lastError,
          requestType: reqType,
          stage,
        });
        client.session.assert();
        if (shouldRetry) continue;
      }
      throw lastError;
    }
    client.sequence++;
    recordForced(result.choice);

    game.onModelDecision?.({
      seat: playerId,
      requestType: reqType,
      stage,
      candidateCount: input.candidates.length,
      choice: result.choice,
      greedy: result.greedy,
      searched: Boolean(result.searched),
      overridden: Boolean(result.overridden),
      confirmed: Boolean(result.confirmed),
      searchMode: result.searchMode ?? state.meta.searchMode,
      top1Prob: result.top1Prob ?? null,
      candIndices: result.candIndices ?? null,
      candProbs: result.candProbs ?? null,
      means: result.means ?? null,
      qDiff: result.qDiff ?? null,
      tStat: result.tStat ?? null,
      latencyMs: result.latencyMs ?? null,
      checkpointSha256: result.checkpointSha256 ?? state.meta.checkpointSha256 ?? null,
    });

    if (result.searched) {
      client.hooks.onSearchResult?.({
        playerId,
        requestType: reqType,
        stage,
        candidates: input.candidates,
        result,
      });
    }
    return result.choice;
  }, {
    hierarchical: true,
    mode: DECISION_MODE_V3,
  });
}

export async function executeV36Action(game, actorId, action, baseOptions = {}) {
  const client = clients.get(game);
  if (!client) throw new Error('V3.6 模型未安装到当前对局');

  const fallbackDecide = async request => {
    const pid = decisionPlayer(request);
    if (client.isHuman(pid)) {
      client.turnSearchable = false;
      return client.originalInteractive(request, baseOptions);
    }
    const val = await v36Choice(game, pid, request);
    if (request.type === 'overflow' && !request.resolveInternally) {
      return game.resolveOverflowWithDecisions(pid, val, baseOptions);
    }
    return val;
  };
  fallbackDecide._v36Fallback = true;
  const v3Opts = { ...baseOptions, choose: fallbackDecide };

  if (action.type === 'forfeit') return;
  if (action.type === 'pass') {
    game.skipExtraActions(actorId);
    return;
  }
  if (action.type === 'activate') {
    await executeV3Activation(game, actorId, action, v3Opts);
    return;
  }
  const ordinary = action.type === 'play'
    || (action.type === 'skill' && game.skillActionSpec(actorId, action)?.type !== 'special');
  if (ordinary && game.turn.state && !game.turn.state.activationDone) {
    await game.activateAsync(actorId, { ...v3Opts, intent: action, activationSkill: null });
  }
  const execution = attackExecutionOptions(game, actorId, action, v3Opts);
  await game.executeAction(actorId, action, execution);
}

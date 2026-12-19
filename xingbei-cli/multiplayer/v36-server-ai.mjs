// Server-side V3.9 GPU AI adapter for multiplayer AI fill seats.
// Dynamically loads sourceRoot training encoders when MODEL_URL/MODEL_PORT points to an entity-v3.6
// inference process, with safe timeout/retry and seamless fallback to built-in JS AI.
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

function randomSessionId() {
  return randomBytes(24).toString("hex");
}

function captureSnapshot(game) {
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

export async function createServerV36Ai({ sourceRoot, modelBaseUrl, modelIdentity }) {
  if (!modelBaseUrl || modelIdentity?.protocol !== "entity-v3.6") {
    return null;
  }

  let mods;
  try {
    const load = rel => import(pathToFileURL(join(sourceRoot, rel)).href);
    const [runner, space, candidates, obs, mem, act, atk] = await Promise.all([
      load("training/decision-runner.mjs"),
      load("training/decision-space.mjs"),
      load("training/candidates.mjs"),
      load("training/entity/observation.mjs"),
      load("training/public-hand-memory.mjs"),
      load("training/v3-activation.mjs"),
      load("training/v3-attacks.mjs"),
    ]);
    mods = {
      resolveDecision: runner.resolveDecision,
      DECISION_MODE_V3: space.DECISION_MODE_V3,
      decisionPlayer: candidates.decisionPlayer,
      createEntityEncoder: obs.createEntityEncoder,
      PublicFaceMemory: mem.PublicFaceMemory,
      executeV3Activation: act.executeV3Activation,
      attackExecutionOptions: atk.attackExecutionOptions,
    };
  } catch (err) {
    console.warn("[mp-ai] V3.6 training modules unavailable, falling back to built-in AI:", err?.message || err);
    return null;
  }

  const hasTacticalV38 = Boolean(modelIdentity?.hasTacticalV38);
  const draftReady = modelIdentity?.draftReady !== false;

  async function requestNormalDraftPick({ teams, layoutId, pools, humanSeats }) {
    if (!draftReady) return null;
    const serializedPools = {};
    for (let seat = 0; seat < pools.length; seat++) {
      serializedPools[String(seat)] = pools[seat].map(h => (typeof h === "string" ? h : h.id));
    }
    try {
      const response = await fetch(`${modelBaseUrl}/draft/normal-pick`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: "normal",
          teams,
          layoutId,
          pools: serializedPools,
          humanSeats,
          knownSeats: {},
        }),
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) return null;
      const data = await response.json();
      return data?.choices ?? null;
    } catch {
      return null;
    }
  }

  function createMatchDriver({ game, isHuman, getSearchMode = () => "search", isCancelled = () => false, onHumanDecision }) {
    if (!game.publicFaceMemory) game.publicFaceMemory = new mods.PublicFaceMemory();
    const state = {
      id: randomSessionId(),
      sequence: 0,
      encoder: mods.createEntityEncoder({
        tacticalV34: true,
        cardCountV36: true,
        tacticalV38: hasTacticalV38,
      }),
      turnSnapshot: null,
      turnStartConfig: null,
      turnForcedPrefix: [],
      turnSearchable: false,
      turnDeckSize: game.deck.length,
    };

    function markTurnBoundary() {
      const startHeroIds = game.initialConfig?.heroIds ?? game.players.map(p => p.hero.id);
      const canSnap = !game.winner
        && !isHuman(game.current)
        && !game.turn.state
        && !game.players.some(p => p.pendingOverflow)
        && !game.processingRuleEvents
        && !(game.pendingRuleEvents?.length);
      if (canSnap) {
        state.turnSnapshot = captureSnapshot(game);
        state.turnStartConfig = {
          ...(game.initialConfig ?? {}),
          seed: game.initialConfig?.seed ?? 1,
          heroIds: [...startHeroIds],
          ruleVariant: "standard",
        };
        state.turnForcedPrefix = [];
        state.turnSearchable = true;
        state.turnDeckSize = game.deck.length;
      } else {
        state.turnSnapshot = null;
        state.turnStartConfig = null;
        state.turnForcedPrefix = [];
        state.turnSearchable = false;
      }
    }

    function invalidateTurnSearch() {
      state.turnSearchable = false;
    }

    async function choose(playerId, request = { type: "action" }) {
      return mods.resolveDecision(game, playerId, request, async input => {
        if (isCancelled()) throw new Error("Match cancelled");
        if (game.deck.length > state.turnDeckSize) {
          state.turnSearchable = false;
        } else {
          state.turnDeckSize = game.deck.length;
        }
        const reqType = input.request.type;
        const stage = input.request.stage ?? null;
        const recordForced = chosenIndex => {
          if (!state.turnSearchable) return;
          const entry = { playerId, type: reqType, index: chosenIndex };
          if (stage != null) entry.stage = stage;
          state.turnForcedPrefix.push(entry);
        };
        if (input.candidates.length === 1) {
          recordForced(0);
          return 0;
        }

        const observation = state.encoder(input);
        observation.v3 = input.v3;
        const searchMode = getSearchMode() || "search";
        const searchableType = reqType === "action"
          || reqType === "response"
          || reqType === "healing"
          || (input.request.optional === true && reqType !== "overflow");
        const searchContext = (
          state.turnSearchable
          && searchableType
          && state.turnSnapshot
          && searchMode !== "fast"
        ) ? {
          canSearch: true,
          snapshot: state.turnSnapshot,
          startConfig: state.turnStartConfig,
          prefix: state.turnForcedPrefix,
          seat: playerId,
          requestType: reqType,
          stage,
          optional: input.request.optional === true,
        } : null;

        let resynced = false;
        for (let attempt = 0; attempt < 3; attempt++) {
          if (isCancelled()) throw new Error("Match cancelled");
          const seq = state.sequence;
          let response;
          let parsed = null;
          try {
            response = await fetch(`${modelBaseUrl}/choose`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                session: state.id,
                sequence: seq,
                seat: playerId,
                observation,
                searchContext,
                searchMode,
              }),
              signal: AbortSignal.timeout(45000),
            });
            parsed = await response.json().catch(() => null);
          } catch {
            if (attempt < 2) {
              await new Promise(r => setTimeout(r, 400 * (attempt + 1)));
              continue;
            }
            throw new Error("V3.6 inference unreachable");
          }
          if (response.status === 400 && seq > 0 && /Stale decision \(expected 0/i.test(parsed?.error ?? "") && !resynced) {
            resynced = true;
            state.id = randomSessionId();
            state.sequence = 0;
            attempt--;
            continue;
          }
          if (response.ok && parsed && parsed.sequence === seq
            && Number.isInteger(parsed.choice) && parsed.choice >= 0 && parsed.choice < input.candidates.length) {
            state.sequence++;
            recordForced(parsed.choice);
            return parsed.choice;
          }
          if ([408, 429, 500, 502, 503, 504].includes(response.status) && attempt < 2) {
            await new Promise(r => setTimeout(r, 400 * (attempt + 1)));
            continue;
          }
          throw new Error(parsed?.error || `V3.6 inference error (${response.status})`);
        }
        throw new Error("V3.6 inference exhausted");
      }, { hierarchical: true, mode: mods.DECISION_MODE_V3 });
    }

    async function executeAction(actorId, action, baseOptions) {
      const fallbackDecide = async request => {
        const pid = mods.decisionPlayer(request);
        if (isHuman(pid)) {
          state.turnSearchable = false;
          return onHumanDecision(request, baseOptions);
        }
        const val = await choose(pid, request);
        if (request.type === "overflow" && !request.resolveInternally) {
          return game.resolveOverflowWithDecisions(pid, val, baseOptions);
        }
        return val;
      };
      fallbackDecide._v36Fallback = true;
      const v3Opts = { ...baseOptions, choose: fallbackDecide };

      if (action.type === "forfeit") return;
      if (action.type === "pass") {
        game.skipExtraActions(actorId);
        return;
      }
      if (action.type === "activate") {
        await mods.executeV3Activation(game, actorId, action, v3Opts);
        return;
      }
      const ordinary = action.type === "play"
        || (action.type === "skill" && game.skillActionSpec(actorId, action)?.type !== "special");
      if (ordinary && game.turn.state && !game.turn.state.activationDone) {
        await game.activateAsync(actorId, { ...v3Opts, intent: action, activationSkill: null });
      }
      const execution = mods.attackExecutionOptions(game, actorId, action, v3Opts);
      await game.executeAction(actorId, action, execution);
    }

    return {
      decisionPlayer: mods.decisionPlayer,
      markTurnBoundary,
      invalidateTurnSearch,
      choose,
      executeAction,
    };
  }

  return {
    available: true,
    draftReady,
    defaultSearchMode: modelIdentity?.searchMode || "search",
    requestNormalDraftPick,
    createMatchDriver,
  };
}

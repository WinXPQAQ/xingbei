// Pure activation eligibility & conservative inability-proving helpers shared by the web client and Node tests.
import { Timing } from "../src/timing.js";
import { Card } from "../src/card.js";
import { combinations } from "../src/card-sets.js";

export const ACTIVATION_INABILITY_TOOLTIP = "因为启动后无法行动，所以不能选择该选项";
export const ACTIVATION_DECLINE_BLOCKED_TOOLTIP = "当前无其他合法行动，必须选择可提供行动的启动技";

const UNKNOWN = Symbol("unknown activation continuation");
const PROBE_BUDGET = 48;
const PROBE_VALUE_LIMIT = 32;

// Known deterministic energy-only activation costs used only as static fallback
// when running against the standalone CLI engine (without forkActivationGame).
const STATIC_ENERGY_ONLY_ACTIVATIONS = {
  adjudicate: "crystal",
  holyContract: "crystal",
  holyScripture: "crystal",
  judgmentRitual: "gem",
  compassion: "crystal",
  darkRelease: "crystal",
  bloodSorrow: "crystal",
  hopeFugue: "crystal",
  soulLink: null,
};

let cachedActivationGuardModule = undefined;
async function loadActivationGuard(game) {
  if (typeof game?.turn?.activateUnchecked !== "function") return null;
  if (cachedActivationGuardModule !== undefined) return cachedActivationGuardModule;
  try {
    cachedActivationGuardModule = await import("../src/resolution/activation-guard.js");
  } catch {
    cachedActivationGuardModule = null;
  }
  return cachedActivationGuardModule;
}

function collectCandidateValues(game, request, activeSkillId = null) {
  if (request.choices) {
    let list = request.choices;
    if (activeSkillId && request.skillId === activeSkillId && list.length > 1) {
      const nonSkip = list.filter(c => !(c.value === "skip" && c.label === "不发动"));
      if (nonSkip.length) list = nonSkip;
    }
    return list.map(c => c.value);
  }
  if (request.type === "cardChoice") {
    if (request.validSets) return [...(request.optional ? [null] : []), ...request.validSets];
    const counts = request.counts ?? [request.count];
    const out = request.optional ? [null] : [];
    for (const count of counts) {
      let total = 1;
      for (let i = 1; i <= count; i++) total = (total * (request.valid.length - i + 1)) / i;
      if (total + out.length > PROBE_VALUE_LIMIT) throw UNKNOWN;
      out.push(...combinations(request.valid, count).filter(set => !request.canSelect || request.canSelect(set)));
    }
    return out;
  }
  if (request.type === "overflow") {
    const playerId = request.playerId ?? request.player.id;
    const player = game.player(playerId);
    const excess = Math.max(0, player.hand.length - player.handLimit);
    if (!excess) return [[]];
    let total = 1;
    for (let i = 1; i <= excess; i++) total = (total * (player.hand.length - i + 1)) / i;
    if (total > PROBE_VALUE_LIMIT) throw UNKNOWN;
    return combinations(player.hand.map((_, i) => i), excess).filter(set => !request.canSelect || request.canSelect(set));
  }
  if (request.type === "target") return request.targets.map(p => p.id);
  if (request.type === "weakness") return ["draw", "skip"];
  throw UNKNOWN;
}

function protectHiddenCards(fork, live, observerId) {
  const replacements = new Map();
  for (const player of live.players) {
    const privateCards = [
      ...(player.id === observerId ? [] : player.hand),
      ...player.covered.filter(c => c.coveredVisibility !== "public" && player.id !== observerId),
    ];
    for (const card of privateCards) {
      const hidden = fork.cards.get(card.id);
      if (!hidden) continue;
      const proxy = new Proxy(hidden, {
        get(target, key) {
          if (key === "location" || key === "coveredVisibility") return target[key];
          throw UNKNOWN;
        },
      });
      fork.cards.set(card.id, proxy);
      replacements.set(hidden, proxy);
    }
  }
  if (replacements.size) {
    const mask = card => replacements.get(card) ?? card;
    for (const owner of fork.players) {
      for (const zone of ["hand", "covered", "statuses"]) owner[zone] = owner[zone].map(mask);
    }
    for (const zone of ["deck", "discard", "field", "outside"]) fork[zone] = fork[zone].map(mask);
  }
}

function obscureFutureDeck(fork) {
  if ([...fork.cards.values()].some(c => Object.hasOwn(c, "onMoved") || Object.hasOwn(c, "destinationForMove"))) {
    throw UNKNOWN;
  }
  const hidden = new Set([
    "name", "type", "category", "elements", "element", "fates", "fate",
    "uniqueSkills", "skills", "getTraits", "hasUniqueSkill", "getPrintedTraits",
  ]);
  fork.deck = fork.deck.map((old, i) => {
    const card = new Card({ id: `activation-probe-unknown-${i}`, name: "unknown" });
    card.setLocation({ zone: "deck" });
    const proxy = new Proxy(card, {
      get(target, key) {
        if (hidden.has(key)) throw UNKNOWN;
        if (key === "toJSON") return () => ({ id: target.id, location: target.location });
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    fork.cards.set(card.id, proxy);
    fork.cards.set(old.id, proxy);
    return proxy;
  });
}

// Conservative read-only proof: returns true ONLY when EVERY legal branch of
// activating `skillId` is deterministically proven to leave `playerId` unable
// to take any legal action afterward (or hits a rule inability block).
// Random draws, hidden opponent/deck info, or budget limits conservatively return false.
export function proveActivationInability(game, playerId, skillId, forkActivationGame) {
  if (typeof forkActivationGame !== "function" || typeof game?.turn?.activateUnchecked !== "function") {
    return false;
  }
  let base;
  try {
    base = forkActivationGame(game);
  } catch {
    return false;
  }
  let budget = PROBE_BUDGET;

  const search = path => {
    if (--budget < 0 || path.length > 32) throw UNKNOWN;
    const fork = forkActivationGame(base);
    protectHiddenCards(fork, game, playerId);
    obscureFutureDeck(fork);
    const origDraw = fork.draw;
    fork.draw = function (id, count, ...rest) {
      if (id === playerId && count > 0 && (this.deck.length || this.discard.length)) throw UNKNOWN;
      return origDraw.call(this, id, count, ...rest);
    };
    const origCoverDeck = fork.coverDeck;
    if (typeof origCoverDeck === "function") {
      fork.coverDeck = function (id, count, ...rest) {
        if (id === playerId && count > 0 && (this.deck.length || this.discard.length)) throw UNKNOWN;
        return origCoverDeck.call(this, id, count, ...rest);
      };
    }
    fork.takeDeckCard = () => { throw UNKNOWN; };
    fork.random = () => { throw UNKNOWN; };

    let step;
    const iterator = fork.turn.activateUnchecked(playerId, { activationSkill: skillId }, false);
    try {
      step = iterator.next();
      let index = 0;
      let steps = 0;
      while (!step.done) {
        if (++steps > 1024) throw UNKNOWN;
        const request = step.value;
        if (request.type === "gameOver") break;
        if (request.type === "presentation") { step = iterator.next(); continue; }
        if (request.type === "promise") throw UNKNOWN;
        // Skill explicitly blocked itself inside offerSkill (e.g. inquisitor.adjudicate).
        if (request.type === "skillChoice" && request.skillId === skillId && request.blockedReason) {
          return true;
        }
        if (index < path.length) {
          step = iterator.next(path[index++]);
        } else {
          const candidates = collectCandidateValues(fork, request, skillId);
          if (!candidates.length) return true;
          for (const candidate of candidates) {
            if (!search([...path, candidate])) return false;
          }
          return true;
        }
      }
    } catch (error) {
      if (error === UNKNOWN) throw UNKNOWN;
      if (error?.name === "RuleError" || error?.constructor?.name === "RuleError") return true;
      throw UNKNOWN;
    } finally {
      iterator.return?.();
    }

    if ((fork.inabilityArchives?.length ?? 0) > (base.inabilityArchives?.length ?? 0)) return true;
    if (fork.winner || fork.turn.state?.skipped) return false;
    const canAct = fork.legalCards(playerId).length > 0 || fork.legalSkillActions(playerId).length > 0;
    return !canAct;
  };

  try {
    return search([]);
  } catch {
    return false;
  }
}

function collectRawActivationSkills(game, playerId) {
  const state = game?.turn?.state;
  if (!state || state.playerId !== playerId || state.activationDone || state.completed || state.skipped || state.actionType) {
    return [];
  }
  const player = game.player?.(playerId);
  if (!player) return [];
  const ownSkills = new Set(player.hero?.getSkills?.() ?? []);
  const entries = game.triggers?.get?.(Timing.ACTIVATION, state) ?? [];
  const seen = new Set();

  if (typeof game.activationChoices === "function") {
    const defById = new Map([...ownSkills].map(def => [def.id, def]));
    return game.activationChoices(playerId).filter(item => {
      if (!item?.id || seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    }).map(item => ({
      id: item.id,
      name: item.name,
      definition: defById.get(item.id) ?? null,
      engineBlockedReason: item.blockedReason ?? null,
    }));
  }

  const out = [];
  for (const entry of entries) {
    if (entry.player?.id !== playerId) continue;
    const def = entry.definition;
    if (!def || !ownSkills.has(def) || def.id === "provocation" || seen.has(def.id)) continue;
    const payload = { game, player: entry.player, timing: Timing.ACTIVATION, context: state };
    if (def.filter && !def.filter(payload)) continue;
    seen.add(def.id);
    const engineBlockedReason = def.activationBlockedReason?.(payload)
      ?? (!game.hasOrdinaryContinuation?.(playerId) && !def.activationEnablesAction?.(payload) ? "你将无法行动" : null);
    out.push({ id: def.id, name: def.name, definition: def, engineBlockedReason });
  }
  return out;
}

function staticInabilityCheck(game, playerId, entry) {
  if (entry.engineBlockedReason) return true;
  const def = entry.definition;
  const state = game.turn?.state;
  const player = game.player(playerId);
  const payload = { game, player, timing: Timing.ACTIVATION, context: state };
  if (def?.activationEnablesAction?.(payload)) return false;
  if (entry.id === "trueShadow") {
    return player.hand.length <= 2 || Boolean(game.knownRemovalBlocked?.(playerId, playerId, 2));
  }
  const costKind = STATIC_ENERGY_ONLY_ACTIVATIONS[entry.id];
  if (costKind && typeof game.canContinueAfterEnergy === "function") {
    return !game.canContinueAfterEnergy(playerId, costKind, 1);
  }
  if (costKind && typeof game.wouldLoseActionAfterEnergy === "function") {
    // wouldLoseActionAfterEnergy checks actionRequired(activationDone === true); simulate post-activation energy check directly.
    const view = Object.create(game);
    const copyPlayer = Object.create(player);
    copyPlayer.energy = { ...player.energy };
    const crystals = costKind === "gem" ? 0 : Math.min(1, copyPlayer.energy.crystal);
    copyPlayer.energy.crystal -= crystals;
    copyPlayer.energy.gem -= 1 - crystals;
    view.players = game.players.map(p => (p.id === playerId ? copyPlayer : p));
    view.turn = Object.create(game.turn);
    view.turn.game = view;
    if (state) view.turn.state = { ...state, activationDone: true, route: "normal" };
    return view.legalCards(playerId).length === 0 && view.legalSkillActions(playerId).length === 0;
  }
  return false;
}

// Compute the turn-start activation modal options for a human player.
// Returns shouldPrompt=true whenever the hero has at least one activation skill whose
// precondition filter passes — even if every option is currently greyed out because
// activating would leave the player unable to act.
export async function getTurnActivationPrompt(game, playerId, { forkActivationGame = null } = {}) {
  const raw = collectRawActivationSkills(game, playerId);
  if (!raw.length) {
    return { shouldPrompt: false, options: [], canDecline: true, declineBlockedReason: null };
  }

  let forkFn = typeof forkActivationGame === "function" ? forkActivationGame : null;
  if (!forkFn) {
    const guardMod = await loadActivationGuard(game);
    forkFn = guardMod?.forkActivationGame ?? null;
  }

  const options = raw.map(entry => {
    let disabled = Boolean(entry.engineBlockedReason);
    if (!disabled) {
      disabled = forkFn
        ? proveActivationInability(game, playerId, entry.id, forkFn)
        : staticInabilityCheck(game, playerId, entry);
    }
    return {
      id: entry.id,
      name: entry.name,
      disabled,
      blockedReason: disabled ? ACTIVATION_INABILITY_TOOLTIP : null,
      detailReason: entry.engineBlockedReason ?? null,
    };
  });

  const hasAlternative = Boolean(
    game.hasOrdinaryContinuation?.(playerId)
    || game.canDrawSpecial?.(playerId)
    || game.canRefine?.(playerId)
    || game.legalSkillActions?.(playerId)?.some(e => e.spec.type === "special")
    || game.canRefreshUnableHand?.(playerId),
  );
  const hasEnabledSkill = options.some(opt => !opt.disabled);
  const canDecline = hasAlternative || !hasEnabledSkill;

  return {
    shouldPrompt: true,
    options,
    canDecline,
    declineBlockedReason: canDecline ? null : ACTIVATION_DECLINE_BLOCKED_TOOLTIP,
  };
}

// Returns true iff `playerId` currently has at least one eligible (non-blocked) own-turn activation skill.
// Brave's `provocation` status effect is intentionally excluded.
export function hasEligibleActivation(game, playerId) {
  const raw = collectRawActivationSkills(game, playerId);
  return raw.some(entry => !entry.engineBlockedReason);
}

// True when the player can bypass clicking the "启动" button and directly play hand cards or
// ordinary attack/spell active skills (which will silently settle Timing.ACTIVATION on commit).
export function canDirectOrdinaryAction(game, playerId) {
  if (!game?.canActivate?.(playerId)) return false;
  if (!game?.hasOrdinaryContinuation?.(playerId)) return false;
  return !hasEligibleActivation(game, playerId);
}

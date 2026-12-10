// Pure activation eligibility helpers shared by the web client and Node tests.
import { Timing } from "../src/timing.js";

// Returns true iff `playerId` currently has at least one eligible own-turn activation skill.
// Brave's `provocation` status effect is intentionally excluded: being provoked does not grant
// an activation skill (and still allows activating when a hero actually has one).
export function hasEligibleActivation(game, playerId) {
  const state = game?.turn?.state;
  if (!state || state.playerId !== playerId || state.activationDone || state.completed || state.skipped || state.actionType) {
    return false;
  }
  const player = game.player?.(playerId);
  if (!player) return false;
  if (typeof game.activationChoices === "function") {
    return game.activationChoices(playerId).some(choice => !choice.blockedReason);
  }
  const entries = game.triggers?.get?.(Timing.ACTIVATION, state) ?? [];
  for (const entry of entries) {
    if (entry.player?.id !== playerId) continue;
    const def = entry.definition;
    if (!def || def.id === "provocation") continue;
    const payload = { game, player: entry.player, timing: Timing.ACTIVATION, context: state };
    if (def.filter && !def.filter(payload)) continue;
    if (def.activationBlockedReason?.(payload)) continue;
    return true;
  }
  return false;
}

// True when the player can bypass clicking the "启动" button and directly play hand cards or
// ordinary attack/spell active skills (which will silently settle Timing.ACTIVATION on commit).
export function canDirectOrdinaryAction(game, playerId) {
  if (!game?.canActivate?.(playerId)) return false;
  if (!game?.hasOrdinaryContinuation?.(playerId)) return false;
  return !hasEligibleActivation(game, playerId);
}

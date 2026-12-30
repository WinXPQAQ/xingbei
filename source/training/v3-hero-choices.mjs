// Conditional decisions are already sequenced by the engine. Combine only the
// parameters known at this one request, before paying, revealing or drawing.
// V3.3: pack only strong combinatorial constraints; free multi-card selections
// always use step-by-step autoregressive setSelection without a count cutoff.
import { combinations, targetCounts, orderedSelections } from '../src/card-sets.js';

// Reaction cardChoice skills with fixed 2-card cross-card combinatorial
// constraints (same-element pairs). All free multi-card choices and variable-
// length constrained sets (spellRebound, battleRuneStrike, resonance,
// magicRuneFusion) fall through to autoregressive selectCards so step width
// never explodes on large same-element hands.
export const COMBINATORIAL_CARD_CHOICES = new Set([
  'sinkingConcerto',
  'slothMagicResponse',
]);

function* groups(values, count, keyOf) {
  const classes = new Map();
  for (const value of values) {
    const key = keyOf(value);
    if (!classes.has(key)) classes.set(key, []);
    classes.get(key).push(value);
  }
  const copies = [...classes.values()];
  const chosen = new Set();
  function* select(index, remaining) {
    if (!remaining) { yield values.filter(v => chosen.has(v)); return; }
    if (index >= copies.length) return;
    const group = copies[index];
    yield* select(index + 1, remaining);
    const limit = Math.min(group.length, remaining);
    for (let i = 0; i < limit; i++) {
      chosen.add(group[i]);
      yield* select(index + 1, remaining - i - 1);
    }
    for (let i = 0; i < limit; i++) chosen.delete(group[i]);
  }
  yield* select(0, count);
}

// 'details' is the same resolved mode-specific rule data used by lazy costs()
// in decision-space. Target order is preserved unless the caller proves the
// skill's resolution is order-invariant in the current game.
export function v3SkillCompletions(skillId, details, equivalentCard, { unorderedTargets = false } = {}) {
  const selectTargets = unorderedTargets ? combinations : orderedSelections;
  const choices = [];
  for (const { mode, available, validCounts, predicate, spec } of details) {
    for (const count of validCounts) {
      const feasibleTargets = targetCounts(spec, count).filter(n => n >= 0 && n <= spec.targets.length);
      for (const cards of groups(available, count, equivalentCard)) {
        if (!predicate(cards)) continue;
        const cardIds = cards.map(c => c.id);
        for (const n of feasibleTargets) for (const targetIds of selectTargets(spec.targets, n)) {
          choices.push({ type: 'skill', skillId, ...(mode === undefined ? {} : { mode }), cardIds, targetIds });
        }
      }
    }
  }
  return choices.length ? choices : null;
}

export function v3ReactionCardSets(game, playerId, request, equivalentCard) {
  if (request.type !== 'cardChoice' || !COMBINATORIAL_CARD_CHOICES.has(request.skillId)) return null;
  const hand = request.cards ?? game.player(playerId).hand;
  const keyOf = i => equivalentCard(hand[i]);
  const choices = [];
  if (request.optional) choices.push(null);
  if (!request.validSets) {
    if (Number.isInteger(request.count)) {
      for (const indexes of groups(request.valid, request.count, keyOf)) choices.push(indexes);
    }
  } else {
    // Enumerate the actual valid sets first. A concrete entity restriction
    // imposed by the engine must not be lost when interchangeable copies merge.
    const seen = new Set();
    for (const indexes of request.validSets) {
      const key = JSON.stringify(indexes.map(keyOf).sort());
      if (seen.has(key)) continue;
      seen.add(key);
      choices.push(indexes);
    }
  }
  return choices.length ? choices : null;
}

export function v3SameFee(first, second, keyOf) {
  if (first == null || second == null) return first === second;
  if (first.length !== second.length) return false;
  const a = first.map(keyOf).sort(), b = second.map(keyOf).sort();
  return a.every((value, index) => value === b[index]);
}

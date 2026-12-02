// Conditional decisions are already sequenced by the engine. Combine only the
// parameters known at this one request, before paying, revealing or drawing.
import { targetCounts, orderedSelections } from '../src/card-sets.js';

// Above this size the existing hierarchical card/target path presents the same
// possibilities without a quadratic attention matrix. Never truncate the menu.
const MAX_JOINT_CHOICES = 96;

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

function bounded(iterator) {
  const choices = [];
  for (const command of iterator) {
    if (choices.length === MAX_JOINT_CHOICES) return null;
    choices.push(command);
  }
  return choices.length ? choices : null;
}

// 'details' is the same resolved mode-specific rule data used by lazy costs()
// in decision-space. Multiple target orders are significant in this engine.
export function v3SkillCompletions(skillId, details, equivalentCard) {
  return bounded((function* () {
    for (const { mode, available, validCounts, predicate, spec } of details) {
      for (const count of validCounts) {
        const feasibleTargets = targetCounts(spec, count).filter(n => n >= 0 && n <= spec.targets.length);
        for (const cards of groups(available, count, equivalentCard)) {
          if (!predicate(cards)) continue;
          const cardIds = cards.map(c => c.id);
          for (const n of feasibleTargets) for (const targetIds of orderedSelections(spec.targets, n)) {
            yield { type: 'skill', skillId, ...(mode === undefined ? {} : {mode}), cardIds, targetIds };
          }
        }
      }
    }
  })());
}

export function v3ReactionCardSets(game, playerId, request, equivalentCard) {
  if (request.type !== 'cardChoice' || !request.skillId) return null;
  const hand = request.cards ?? game.player(playerId).hand;
  const keyOf = i => equivalentCard(hand[i]);
  return bounded((function* () {
    if (request.optional) yield null;
    if (!request.validSets) {
      if (Number.isInteger(request.count))
        yield* groups(request.valid, request.count, keyOf);
      return;
    }
    // Enumerate the actual valid sets first. A concrete entity restriction
    // imposed by the engine must not be lost when interchangeable copies merge.
    const seen = new Set();
    for (const indexes of request.validSets) {
      const key = JSON.stringify(indexes.map(keyOf).sort());
      if (seen.has(key)) continue;
      seen.add(key);
      yield indexes;
    }
  })());
}

export function v3SameFee(first, second, keyOf) {
  if (first == null || second == null) return first === second;
  if (first.length !== second.length) return false;
  const a = first.map(keyOf).sort(), b = second.map(keyOf).sort();
  return a.every((value, index) => value === b[index]);
}

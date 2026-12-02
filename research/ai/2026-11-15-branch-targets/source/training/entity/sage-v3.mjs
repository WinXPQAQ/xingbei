// V3.3: Sage uses the standard lossless V3 decision space (no heuristic codex
// length cap, no rebound length pruning, and no target-side restrictions).
// These lossless helpers remain exported for direct inspection and tests.
import { cardSets, combinations, distinctElements, sameElements, orderedSelections, targetCounts } from '../../src/card-sets.js';

function codexOptions(game, playerId, hand, minimum, spec) {
  const sets = cardSets(hand, spec ?? {
    cardCounts: Array.from({ length: Math.max(0, Math.min(7, hand.length) - minimum + 1) }, (_, index) => index + minimum),
    cardsFilter: cards => distinctElements(game, playerId, cards),
  });
  return sets.map(cards => ({ x: cards.length, cards }));
}

export function arcaneOptions(game, playerId, hand, spec) {
  return codexOptions(game, playerId, hand, 2, spec);
}

export function holyOptions(game, playerId, hand, spec) {
  return codexOptions(game, playerId, hand, 3, spec);
}

export function reboundOptions(game, playerId, hand) {
  const counts = Array.from({ length: Math.max(0, hand.length - 1) }, (_, index) => index + 2);
  const sets = cardSets(hand, { cardCounts: counts, cardsFilter: cards => sameElements(game, playerId, cards) });
  return [{ skip: true }, ...sets.map(cards => ({ x: cards.length, cards }))];
}

const allPlayers = game => game.players.map(other => other.id);
export const SAGE_TARGETS = {
  arcaneCodex: allPlayers,
  holyCodex: allPlayers,
  spellRebound: allPlayers,
};

function distinctSets(sets, equivalentCard) {
  const seen = new Set();
  return sets.filter(cards => {
    const key = JSON.stringify(cards.map(equivalentCard).sort());
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function sageCodexActions(game, playerId, skillId, spec, equivalentCard, { unorderedTargets = false } = {}) {
  const player = game.player(playerId);
  const options = skillId === 'arcaneCodex' ? arcaneOptions : holyOptions;
  const costs = distinctSets(options(game, playerId, player.hand, spec).map(option => option.cards), equivalentCard);
  const targets = spec.targets ?? allPlayers(game);
  const selectTargets = unorderedTargets ? combinations : orderedSelections;
  return costs.flatMap(cards => {
    const count = cards.length;
    const cardIds = cards.map(card => card.id);
    const targetOrders = targetCounts(spec, count).flatMap(size => selectTargets(targets, size));
    return targetOrders.map(targetIds => ({ type: 'skill', skillId, cardIds, targetIds }));
  });
}

export function sageReboundFees(game, playerId, request, equivalentCard) {
  const hand = game.player(playerId).hand;
  const legal = distinctSets(request.validSets.map(indexes => indexes.map(index => hand[index])), equivalentCard)
    .map(cards => cards.map(card => hand.indexOf(card)));
  return request.optional ? [null, ...legal] : legal;
}

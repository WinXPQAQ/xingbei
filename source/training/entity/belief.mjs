// Hand belief support. Card classes use printed traits only.
// Labels are produced by the trusted simulator for training a belief model;
// they are never part of a policy observation.
import { Game } from '../../src/engine.js';
import { hiddenEffectFor } from '../../src/card-visibility.js';

export const classKey = card => `${card.type}:${card.name}:${card.elements.join('+')}`;

// Base deck classes plus one bucket for hero-created exclusive cards.
const BASE_GAME = new Game({ seed: 1 });
export const CARD_CLASSES = [...[...new Set([...BASE_GAME.cards.values()].map(classKey))].sort(), 'other'];
const classIndex = new Map(CARD_CLASSES.map((key, index) => [key, index]));
const OTHER = CARD_CLASSES.length - 1;

export const classOf = card => classIndex.get(classKey(card)) ?? OTHER;

const BASE_DECK_CLASS_COUNTS = (() => {
  const counts = new Array(CARD_CLASSES.length).fill(0);
  for (const card of BASE_GAME.cards.values()) {
    if (card.category === 'basic') counts[classOf(card)]++;
  }
  return Object.freeze(counts);
})();

// Relative seats 1..5 from the observer, matching observation player entities.
export function handLabels(game, observerId) {
  return [1, 2, 3, 4, 5].map(offset => {
    const counts = new Array(CARD_CLASSES.length).fill(0);
    for (const card of game.player((observerId + offset) % 6).hand) counts[classOf(card)]++;
    return counts;
  });
}

// Class composition of the pool the search resampler deals from (deck plus the
// other players' hands). Used as the prior a belief model must improve on.
export function poolCounts(game, observerId) {
  const counts = new Array(CARD_CLASSES.length).fill(0);
  for (const card of game.deck) counts[classOf(card)]++;
  for (const player of game.players) if (player.id !== observerId) for (const card of player.hand) counts[classOf(card)]++;
  return counts;
}

// Strictly public unseen-pool prior: base 150-card composition minus ONLY cards legally
// visible to observerId (immune to hidden discards and unrevealed opponent hand swaps).
export function publicUnseenPoolCounts(game, observerId) {
  const counts = [...BASE_DECK_CLASS_COUNTS];
  const seenBasicIds = new Set();
  const markVisible = card => {
    if (!card || card.category !== 'basic' || seenBasicIds.has(card.id)) return;
    seenBasicIds.add(card.id);
    const c = classOf(card);
    if (counts[c] > 0) counts[c]--;
  };
  const observer = game.player(observerId);
  for (const card of observer.hand) markVisible(card);
  for (const card of observer.covered) if (card.coveredVisibility !== 'concealed') markVisible(card);
  for (const card of game.cards.values()) if (card.publicIdentity) markVisible(card);
  for (const p of game.players) {
    for (const card of p.covered) if (card.coveredVisibility === 'public') markVisible(card);
    for (const card of p.statuses) if (!hiddenEffectFor(card, observerId)) markVisible(card);
  }
  for (const card of game.field) markVisible(card);
  for (const card of game.discard) if (card.discardVisibility === 'public') markVisible(card);
  for (let offset = 1; offset < 6; offset++) {
    const p = game.player((observerId + offset) % 6);
    for (const entry of game.publicFaceMemory?.entries?.(p.id) ?? []) {
      if (entry.category !== 'basic') continue;
      const c = classIndex.get(`${entry.type}:${entry.name}:${entry.elements.join('+')}`) ?? OTHER;
      counts[c] = Math.max(0, counts[c] - entry.count);
    }
  }
  return counts;
}

// Class composition of remaining deck only (for omniscient CTDE critic training).
export function deckCounts(game) {
  const counts = new Array(CARD_CLASSES.length).fill(0);
  for (const card of game.deck) counts[classOf(card)]++;
  return counts;
}

// Omniscient CTDE critic & auxiliary belief training bundle. Never enters policy observations.
// Uses strictly leak-free publicUnseenPoolCounts as the Belief prior so Belief NLL is 100% honest.
export function privilegedState(game, observerId) {
  return {
    hands: handLabels(game, observerId),
    pool: publicUnseenPoolCounts(game, observerId),
    deck: deckCounts(game),
  };
}

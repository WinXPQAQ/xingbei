// Local search only. Draw masked reserves jointly with unseen hands, hidden
// discards and the deck. No skill fires and no public event is generated.
// rune = deck or unrestricted hand, cocoon/blessing = deck, manaBottle =
// unrestricted donor hand, shadow = hand/field/discard. swordSoul is an
// active attack that missed. We condition on its type, not its private face.
// charge and cursePower come from hand, darkMoon from discarded cards,
// bullets from the deck or hand. Public blades retain their exact slots.
// The simulator stores no durable per-slot link to old public plays or gifts.
// Do not reconstruct that link from the recorded identity of a hidden card.
import {resampleHidden} from '../../driver.mjs';

const supported = new Set(['rune', 'cocoon', 'swordSoul', 'blessing', 'manaBottle', 'shadow', 'prophecy', 'omen', 'spiritPower', 'charge', 'cursePower', 'darkMoon', 'bullets']);

const ownDiscardWindows = new Set(['service','graceReveal','withering']);

export function sampleCovered(game, seat, seed, known = false, request = null) {
  // Only the acting decision can authorize retaining a private card.
  const pinnedIds = new Set((request?.revealedCards ?? []).map(c => c.id));
  if (ownDiscardWindows.has(request?.skillId)) {
    for (const c of game.discard)
      if (c.discardVisibility === 'hidden' && c.lastHolderId === seat) pinnedIds.add(c.id);
  }
  if (!Number.isSafeInteger(seed) || typeof known !== 'boolean') throw Error('invalid covered sample');
  const team = game.player(seat).team;
  const slots = [], byPile = {};
  for (const player of game.players) {
    for (const [index, card] of player.covered.entries()) {
      // A shuffled prophecy or omen is concealed even from its owner.
      if (player.id === seat && card.coveredVisibility !== 'concealed') continue;
      if (pinnedIds.has(card.id) || card.publicIdentity || card.coveredVisibility === 'public') continue;
      const {pile} = card.location;
      if (!supported.has(pile) || card.category !== 'basic')
        throw Error('unsupported hidden reserve '+String(pile)+' '+String(card.category));
      slots.push({player, index, pile, visibility:card.coveredVisibility, card});
      byPile[pile] = (byPile[pile] ?? 0) + 1;
    }
  }
  // Move only between deck and covered via the registered-card API. A
  // sampling move must leave the audit trail and both hand memories alone.
  const board = Object.assign(Object.create(game), {
    auditTrail:[], publicHandMemory:null, publicFaceMemory:null,
  });
  const move = (card, destination) => {
    board.moveCard(card.id, destination, {animate:false, covered:true});
    card.lastHolderId = null;
  };
  for (const {card} of slots) move(card, {zone:'deck'});

  // Use the same world seeds and strict-public dealer as Layer 0. The optional
  // known-hand diagnostic excludes only friendly hands from that dealer.
  const fixed = [];
  if (known) for (const p of game.players) {
    if (p.id === seat || p.team !== team) continue;
    const rank = new Map(p.hand.map((card, i) => [card, i]));
    const flags = p.hand.map(c => c.publicIdentity);
    fixed.push(() => {
      p.hand.sort((a,b) => rank.get(a) - rank.get(b));
      p.hand.forEach((card,i) => {card.publicIdentity = flags[i];});
    });
    for (const card of p.hand) card.publicIdentity = true;
  }
  let draw, attempts = 0;
  try {
    // Joint rejection: choosing an attack just from the post-deal deck would
    // favour hands that took too many attacks. Retry the entire permutation.
    // Separate retry streams for the sixteen consecutive paired world seeds.
    do {
      if (attempts === 512) throw Error('covered sample exhausted');
      resampleHidden(game, seat, seed + 2053 * attempts++, null, {strictPublic:true, pinnedIds});
      draw = slots.length ? game.deck.filter(c => !c.publicIdentity && !pinnedIds.has(c.id)).slice(0, slots.length) : [];
      if (draw.length !== slots.length) throw Error('missing covered sample');
    } while (slots.some(({pile},i) => pile === 'swordSoul' && draw[i].type !== 'attack'));
  } finally {
    for (const restore of fixed) restore();
  }

  // Restore the same slot order, including public cards interspersed in a pile.
  for (const [i, {player, index, pile, visibility}] of slots.entries()) {
    const card = draw[i];
    if (card.category !== 'basic') throw Error('unsupported draw for hidden reserve');
    move(card, {zone:'covered', playerId:player.id, pile});
    card.coveredVisibility = visibility;
    const zone = player.covered;
    for (let j = zone.length - 1; j > index; j--) [zone[j-1], zone[j]] = [zone[j], zone[j-1]];
  }
  game.assertCardLocations();
  return {count:slots.length, byPile, attempts};
}

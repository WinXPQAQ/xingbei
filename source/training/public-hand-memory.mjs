// Facts from public observations, separate from the simulator's private move log.
export class PublicHandMemory {
  constructor() {
    this.hands = new Map();
    this.events = [];
  }

  reveal(playerId, card, reason) {
    if (!this.hands.has(playerId)) this.hands.set(playerId, new Set());
    this.hands.get(playerId).add(card.id);
    this.events.push({ type: 'reveal', playerId, cardId: card.id, name: card.name, reason });
  }

  move(card, from, to, { faceShown, visibility }) {
    const publicSource = card.publicIdentity || from.zone === 'field' ||
      (from.zone === 'discard' && card.discardVisibility === 'public') ||
      (from.zone === 'covered' && card.coveredVisibility === 'public') ||
      (from.zone === 'status' && !card.attachment?.data?.hidden);
    if (from.zone === 'hand') {
      const known = this.hands.get(from.playerId);
      const visible = card.publicIdentity || faceShown || to.zone === 'field' ||
        (['discard', 'status'].includes(to.zone) && visibility === 'public');
      if (known?.size && !visible) {
        // Even if the engine knows which card left, an observer cannot exclude
        // any previously shown card. Keep the old reveal as historical evidence.
        known.clear();
        this.events.push({ type: 'unknownDeparture', playerId: from.playerId });
      } else if (known?.delete(card.id)) {
        this.events.push({ type: 'left', playerId: from.playerId, cardId: card.id });
      }
    }
    if (to.zone === 'hand' && (publicSource || faceShown)) this.reveal(to.playerId, card, 'publicMove');
  }

  knows(playerId, card) {
    return card.publicIdentity || this.hands.get(playerId)?.has(card.id);
  }
}

// Pure public printed-face multiset memory for V3.6 card counting.
// Tracks ONLY printed face keys (never engine card IDs) and ignores publicIdentity
// cards (already rendered directly as public entities). Guarantees that two identical-face
// copies are indistinguishable to any external observer.
export function printedFaceKey(card) {
  const printed = card.getPrintedTraits ? card.getPrintedTraits() : { elements: card.elements ?? [], fates: card.fates ?? [] };
  const el = printed.elements.join('+');
  const ft = printed.fates.join('+');
  const us = (card.uniqueSkills ?? []).join(',');
  return `${card.category ?? ''}|${card.type ?? ''}|${card.name ?? ''}|${el}|${ft}|${us}`;
}

export class PublicFaceMemory {
  constructor() {
    this.hands = new Map(); // playerId -> Map<faceKey, { count, category, type, name, element, elements }>
  }

  _seat(playerId) {
    let map = this.hands.get(playerId);
    if (!map) {
      map = new Map();
      this.hands.set(playerId, map);
    }
    return map;
  }

  _meta(card) {
    const printed = card.getPrintedTraits ? card.getPrintedTraits() : { elements: card.elements ?? [], fates: card.fates ?? [] };
    return {
      faceKey: printedFaceKey(card),
      category: card.category ?? null,
      type: card.type ?? null,
      name: card.name ?? null,
      element: card.element ?? printed.elements[0] ?? null,
      elements: [...printed.elements],
    };
  }

  revealBatch(playerId, cards) {
    const map = this._seat(playerId);
    const batch = new Map();
    for (const card of cards) {
      if (!card || card.publicIdentity) continue;
      if (card.location?.zone !== 'hand' || card.location?.playerId !== playerId) continue;
      const key = printedFaceKey(card);
      const entry = batch.get(key);
      if (entry) entry.count++;
      else batch.set(key, { count: 1, ...this._meta(card) });
    }
    for (const [key, entry] of batch.entries()) {
      const prev = map.get(key);
      if (!prev || entry.count > prev.count) {
        map.set(key, { ...entry });
      }
    }
  }

  move(card, from, to, { faceShown, visibility }) {
    if (!card || card.publicIdentity) return;
    const publicSource = from.zone === 'field' ||
      (from.zone === 'discard' && card.discardVisibility === 'public') ||
      (from.zone === 'covered' && card.coveredVisibility === 'public') ||
      (from.zone === 'status' && !card.attachment?.data?.hidden);
    if (from.zone === 'hand') {
      const map = this.hands.get(from.playerId);
      const visible = faceShown || to.zone === 'field' ||
        (['discard', 'status'].includes(to.zone) && visibility === 'public');
      if (map?.size) {
        if (!visible) {
          map.clear();
        } else {
          const key = printedFaceKey(card);
          const entry = map.get(key);
          if (entry) {
            if (entry.count <= 1) map.delete(key);
            else entry.count--;
          }
        }
      }
    }
    if (to.zone === 'hand' && (publicSource || faceShown)) {
      const map = this._seat(to.playerId);
      const key = printedFaceKey(card);
      const prev = map.get(key);
      if (prev) prev.count++;
      else map.set(key, { count: 1, ...this._meta(card) });
    }
  }

  entries(playerId) {
    const map = this.hands.get(playerId);
    return map ? [...map.values()] : [];
  }

  toJSON() {
    const hands = {};
    for (const [playerId, map] of this.hands.entries()) {
      if (!map || !map.size) continue;
      const list = [];
      for (const entry of map.values()) {
        if (!entry || !Number.isInteger(entry.count) || entry.count <= 0) continue;
        list.push({
          faceKey: String(entry.faceKey),
          count: entry.count,
          category: entry.category ?? null,
          type: entry.type ?? null,
          name: entry.name ?? null,
          element: entry.element ?? null,
          elements: Array.isArray(entry.elements) ? [...entry.elements] : [],
        });
      }
      if (list.length) hands[String(playerId)] = list;
    }
    return { version: 1, hands };
  }

  static fromJSON(payload) {
    const memory = new PublicFaceMemory();
    if (!payload || typeof payload !== 'object' || !payload.hands || typeof payload.hands !== 'object') {
      return memory;
    }
    for (const [seatKey, entries] of Object.entries(payload.hands)) {
      const playerId = Number(seatKey);
      if (!Number.isInteger(playerId) || playerId < 0 || playerId >= 6 || !Array.isArray(entries)) continue;
      const map = memory._seat(playerId);
      for (const item of entries) {
        if (!item || typeof item !== 'object' || typeof item.faceKey !== 'string' || !item.faceKey) continue;
        const count = Number(item.count);
        if (!Number.isInteger(count) || count <= 0) continue;
        map.set(item.faceKey, {
          faceKey: item.faceKey,
          count,
          category: typeof item.category === 'string' ? item.category : null,
          type: typeof item.type === 'string' ? item.type : null,
          name: typeof item.name === 'string' ? item.name : null,
          element: typeof item.element === 'string' ? item.element : null,
          elements: Array.isArray(item.elements) ? item.elements.filter(e => typeof e === 'string') : [],
        });
      }
      if (!map.size) memory.hands.delete(playerId);
    }
    return memory;
  }
}

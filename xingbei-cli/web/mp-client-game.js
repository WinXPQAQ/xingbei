// Client-side sanitized shadow Game hydration + Multiplayer REST/SSE client + profile storage.
import { Game } from "/src/engine.js";
import { Card, ExclusiveCard, createBasicCard } from "/src/card.js";
import { getAvailableHeroes, createHero } from "/src/hero.js";

const PROFILE_STORAGE_KEY = "xingbei.mp.profile.v1";
const ROOM_SESSION_PREFIX = "xingbei.mp.session.";

let cachedAvatarCatalog = null;

export function getHeroAvatarCatalog() {
  if (cachedAvatarCatalog) return cachedAvatarCatalog;
  const heroes = getAvailableHeroes();
  cachedAvatarCatalog = heroes.map(hero => {
    const inst = createHero(hero.id);
    const portrait = inst.portrait ?? hero.id;
    return {
      id: hero.id,
      name: hero.name,
      portrait,
      portraitSrc: portrait === "none" ? "/theme/cardback.png" : `/assets/character/${portrait}.jpg`,
    };
  });
  return cachedAvatarCatalog;
}

export function getAvatarMeta(heroId) {
  const catalog = getHeroAvatarCatalog();
  return catalog.find(item => item.id === heroId)
    ?? catalog.find(item => item.id === "windSwordmaster")
    ?? catalog[0];
}

export function portraitSrcFromSlug(portrait) {
  if (!portrait || portrait === "none") return "/theme/cardback.png";
  return `/assets/character/${portrait}.jpg`;
}

export function loadMpProfile() {
  const fallbackHero = getAvatarMeta("windSwordmaster");
  let saved = null;
  try {
    const raw = localStorage.getItem(PROFILE_STORAGE_KEY);
    if (raw) saved = JSON.parse(raw);
  } catch { /* ignore storage errors */ }
  const name = typeof saved?.name === "string" && saved.name.trim()
    ? saved.name.trim().slice(0, 16)
    : "";
  const avatarMeta = getAvatarMeta(saved?.avatarHeroId ?? fallbackHero?.id);
  return {
    name,
    avatarHeroId: avatarMeta?.id ?? "windSwordmaster",
  };
}

export function saveMpProfile({ name, avatarHeroId }) {
  const cleanedName = String(name ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 16);
  const avatarMeta = getAvatarMeta(avatarHeroId);
  const next = {
    name: cleanedName,
    avatarHeroId: avatarMeta?.id ?? "windSwordmaster",
  };
  try {
    localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(next));
  } catch { /* ignore */ }
  return next;
}

export function loadRoomSession(code) {
  if (!code) return null;
  try {
    const raw = sessionStorage.getItem(`${ROOM_SESSION_PREFIX}${String(code).toUpperCase()}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

export function saveRoomSession(code, data) {
  if (!code) return;
  try {
    sessionStorage.setItem(`${ROOM_SESSION_PREFIX}${String(code).toUpperCase()}`, JSON.stringify(data));
  } catch { /* ignore */ }
}

export function clearRoomSession(code) {
  if (!code) return;
  try {
    sessionStorage.removeItem(`${ROOM_SESSION_PREFIX}${String(code).toUpperCase()}`);
  } catch { /* ignore */ }
}

export function buildRoomInviteUrl(code) {
  const url = new URL(location.href);
  url.searchParams.set("room", String(code).toUpperCase());
  return url.toString();
}

export function updateUrlRoomParam(code) {
  try {
    const url = new URL(location.href);
    if (code) url.searchParams.set("room", String(code).toUpperCase());
    else url.searchParams.delete("room");
    history.replaceState(null, "", url.pathname + url.search + url.hash);
  } catch { /* ignore */ }
}

// Reconstruct a live local shadow Game from a strictly sanitized per-viewer server snapshot.
// Reuses every hero's real rules/skills/card subclasses so render.js, skill-cast.js,
// skill-window.js, covered-popover.js, and exclusive-card-catalog.js work 100% identically.
export function hydrateClientGame(snapshot) {
  if (!snapshot || !snapshot.initialConfig) return null;
  const g = new Game({
    names: [...snapshot.initialConfig.names],
    teams: [...snapshot.initialConfig.teams],
    heroIds: [...snapshot.initialConfig.heroIds],
    seed: 1,
    shuffleDeck: false,
    heroRules: snapshot.initialConfig.heroRules ?? true,
  });

  // 1. Apply hero replacements (e.g. Cardinal -> Lawgiver, SwordChild -> WindSwordmaster) and player stats.
  for (const pData of snapshot.players) {
    const player = g.player(pData.id);
    if (player.hero.id !== pData.hero.id) {
      g.replaceHero(pData.id, pData.hero.id, structuredClone(pData.hero.state ?? {}));
    }
    Object.assign(g.player(pData.id).hero.state, structuredClone(pData.hero.state ?? {}));
    g.player(pData.id).healing = pData.healing;
    g.player(pData.id).energy = { gem: pData.energy?.gem ?? 0, crystal: pData.energy?.crystal ?? 0 };
    g.player(pData.id).pendingOverflow = pData.pendingOverflow ? {} : null;
  }

  // 2. Preserve real initialized hero exclusive cards (retaining their skills/hooks).
  const exclusivePool = new Map();
  for (const card of g.cards.values()) {
    if (card.category === "exclusive") exclusivePool.set(card.id, card);
  }

  // 3. Reset all zones and repopulate strictly from the sanitized snapshot.
  g.cards.clear();
  g.deck = [];
  g.discard = [];
  g.field = [];
  g.outside = [];
  for (const p of g.players) {
    p.hand = [];
    p.covered = [];
    p.statuses = [];
  }

  const placedExclusive = new Set();

  function materialize(data, fallbackLocation) {
    const loc = data.location ? { ...data.location } : { ...fallbackLocation };
    if (exclusivePool.has(data.id)) {
      const ex = exclusivePool.get(data.id);
      placedExclusive.add(data.id);
      ex.setLocation(loc);
      ex.attachment = data.attachment ? structuredClone(data.attachment) : null;
      ex.coveredVisibility = data.coveredVisibility ?? null;
      ex.discardVisibility = data.discardVisibility ?? null;
      g.cards.set(ex.id, ex);
      return ex;
    }
    if (data.hidden || data.name === "hidden") {
      const hidden = new Card({ id: data.id, name: "hidden" });
      hidden.category = data.category ?? "basic";
      hidden.type = null;
      hidden.setLocation(loc);
      hidden.attachment = data.attachment ? structuredClone(data.attachment) : null;
      hidden.coveredVisibility = data.coveredVisibility ?? null;
      hidden.discardVisibility = data.discardVisibility ?? null;
      g.cards.set(hidden.id, hidden);
      return hidden;
    }
    let card;
    if (data.category === "basic" && data.element && data.fate) {
      card = createBasicCard({
        id: data.id,
        name: data.name,
        element: data.element,
        fate: data.fate,
        uniqueSkills: data.uniqueSkills ?? [],
      });
    } else {
      card = new ExclusiveCard({
        id: data.id,
        name: data.name,
        elements: data.elements ?? [],
        fates: data.fates ?? [],
        uniqueSkills: data.uniqueSkills ?? [],
      });
      card.category = data.category ?? "exclusive";
      card.type = data.type ?? null;
    }
    card.setLocation(loc);
    card.attachment = data.attachment ? structuredClone(data.attachment) : null;
    card.coveredVisibility = data.coveredVisibility ?? null;
    card.discardVisibility = data.discardVisibility ?? null;
    g.cards.set(card.id, card);
    return card;
  }

  for (const pData of snapshot.players) {
    const player = g.player(pData.id);
    for (const c of pData.hand ?? []) {
      player.hand.push(materialize(c, { zone: "hand", playerId: pData.id }));
    }
    for (const c of pData.covered ?? []) {
      player.covered.push(materialize(c, { zone: "covered", playerId: pData.id }));
    }
    for (const c of pData.statuses ?? []) {
      player.statuses.push(materialize(c, { zone: "status", playerId: pData.id }));
    }
  }
  for (const c of snapshot.field ?? []) {
    g.field.push(materialize(c, { zone: "field" }));
  }
  for (const c of snapshot.discard ?? []) {
    g.discard.push(materialize(c, { zone: "discard" }));
  }
  for (const c of snapshot.outside ?? []) {
    g.outside.push(materialize(c, { zone: "outside" }));
  }
  // Keep any unreferenced hero exclusive cards safely in outside so hero.state pointers resolve.
  for (const [id, ex] of exclusivePool.entries()) {
    if (!placedExclusive.has(id)) {
      ex.setLocation({ zone: "outside" });
      ex.attachment = null;
      g.cards.set(id, ex);
      g.outside.push(ex);
    }
  }
  // Populate opaque deck count placeholders so g.deck.length is accurate.
  const deckCount = Math.max(0, Number(snapshot.deckCount) || 0);
  for (let i = 0; i < deckCount; i++) {
    const ph = new Card({ id: `opaque-deck-${i}`, name: "hidden" });
    ph.category = "basic";
    ph.setLocation({ zone: "deck" });
    g.cards.set(ph.id, ph);
    g.deck.push(ph);
  }
  // Register any extra cards temporarily revealed only to this viewer for an active decision.
  for (const c of snapshot.revealedCards ?? []) {
    if (!g.cards.has(c.id)) {
      materialize(c, c.location ?? { zone: "deck" });
    }
  }

  // 4. Sync teams, turn flow, activeTrigger, and re-register triggers (including status-granted skills).
  g.teams = structuredClone(snapshot.teams);
  g.current = snapshot.current;
  g.winner = snapshot.winner ?? null;
  g.turn.state = structuredClone(snapshot.turn ?? null);
  g.turn.extraTurns = structuredClone(snapshot.extraTurns ?? []);
  g.turn.followupTurns = structuredClone(snapshot.followupTurns ?? []);
  g.turn.resumePlayerId = snapshot.resumePlayerId ?? null;
  g.activeTrigger = snapshot.activeTrigger ? structuredClone(snapshot.activeTrigger) : null;
  g.log = [];

  for (const player of g.players) {
    g.triggers.registerHero(player);
  }

  g._mpSeatPlayers = snapshot.seatPlayers ?? null;
  g._mpTurnCapabilities = snapshot.turnCapabilities ?? null;
  return g;
}

// Thin REST + SSE API client for /api/mp/*
async function mpFetch(path, { method = "GET", token = "", body = null, timeoutMs = 15000 } = {}) {
  const headers = {};
  if (body != null) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(path, {
    method,
    headers,
    ...(body != null ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = null; }
  }
  if (!response.ok) {
    throw new Error(data?.error || `联机请求失败 (HTTP ${response.status})`);
  }
  return data;
}

export const mpApi = {
  listRooms: () => mpFetch("/api/mp/rooms"),
  createRoom: ({ profile, campMode, poolSize, aiSearchMode }) =>
    mpFetch("/api/mp/rooms", { method: "POST", body: { profile, campMode, poolSize, aiSearchMode } }),
  joinRoom: (code, { profile, token = "" }) =>
    mpFetch(`/api/mp/rooms/${encodeURIComponent(code)}/join`, { method: "POST", token, body: { profile, token } }),
  getRoom: (code, token) =>
    mpFetch(`/api/mp/rooms/${encodeURIComponent(code)}`, { token }),
  updateProfile: (code, token, profile) =>
    mpFetch(`/api/mp/rooms/${encodeURIComponent(code)}/profile`, { method: "POST", token, body: profile }),
  updateSettings: (code, token, settings) =>
    mpFetch(`/api/mp/rooms/${encodeURIComponent(code)}/settings`, { method: "POST", token, body: settings }),
  setTeam: (code, token, team) =>
    mpFetch(`/api/mp/rooms/${encodeURIComponent(code)}/team`, { method: "POST", token, body: { team } }),
  setReady: (code, token, ready) =>
    mpFetch(`/api/mp/rooms/${encodeURIComponent(code)}/ready`, { method: "POST", token, body: { ready } }),
  kickMember: (code, token, memberId) =>
    mpFetch(`/api/mp/rooms/${encodeURIComponent(code)}/kick`, { method: "POST", token, body: { memberId } }),
  leaveRoom: (code, token) =>
    mpFetch(`/api/mp/rooms/${encodeURIComponent(code)}/leave`, { method: "POST", token }),
  setAiTakeover: (code, token, memberId, enabled) =>
    mpFetch(`/api/mp/rooms/${encodeURIComponent(code)}/ai-takeover`, { method: "POST", token, body: { memberId, enabled } }),
  startDraft: (code, token) =>
    mpFetch(`/api/mp/rooms/${encodeURIComponent(code)}/start`, { method: "POST", token }),
  pickDraftHero: (code, token, heroId) =>
    mpFetch(`/api/mp/rooms/${encodeURIComponent(code)}/draft/pick`, { method: "POST", token, body: { heroId } }),
  submitAction: (code, token, { decisionId, action }) =>
    mpFetch(`/api/mp/rooms/${encodeURIComponent(code)}/action`, { method: "POST", token, body: { decisionId, action } }),
  submitDecision: (code, token, payload) =>
    mpFetch(`/api/mp/rooms/${encodeURIComponent(code)}/decision`, { method: "POST", token, body: payload }),
  sortHand: (code, token) =>
    mpFetch(`/api/mp/rooms/${encodeURIComponent(code)}/sort-hand`, { method: "POST", token }),
  rematch: (code, token) =>
    mpFetch(`/api/mp/rooms/${encodeURIComponent(code)}/rematch`, { method: "POST", token }),
  connectEvents(code, token) {
    const url = `/api/mp/rooms/${encodeURIComponent(code)}/events?token=${encodeURIComponent(token)}`;
    return new EventSource(url);
  },
};

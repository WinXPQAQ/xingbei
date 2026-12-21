// Server-authoritative multiplayer room store, SSE broadcaster, draft coordinator, and match runner.
// Zero third-party dependencies (Node.js 20+ built-ins only).
// Works seamlessly both on direct host ports (:4173/:4174) and behind subpath proxies (/play/xingbei/).
import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  sanitizeGameState,
  sanitizePresentationEvent,
  serializeDecisionRequest,
} from "./sanitize.mjs";
import { createServerV36Ai } from "./v36-server-ai.mjs";
import { getTurnActivationPrompt, canDirectOrdinaryAction } from "../web/activation-helper.js";
import { extractIncomingAttackInfo } from "../web/hero-factions.js";
import {
  MIN_DRAFT_POOL_SIZE,
  MAX_DRAFT_POOL_SIZE,
  DEFAULT_DRAFT_POOL_SIZE,
  clampDraftPoolSize,
  dealDraftPools,
  pickAiHeroForSeat,
} from "../web/draft-logic.js";

const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const MAX_ROOM_PLAYERS = 6;
const MAX_TEAM_PLAYERS = 3;
const MAX_BODY_BYTES = 1 * 1024 * 1024;
const SSE_HEARTBEAT_MS = 15000;
const ROOM_SWEEP_MS = 60000;
const EMPTY_ROOM_TTL_MS = 2 * 60 * 1000;
const IDLE_ROOM_TTL_MS = 45 * 60 * 1000;
const VALID_CAMP_MODES = new Set(["manual", "random"]);
const VALID_SEARCH_MODES = new Set(["fast", "search", "deep"]);

class MatchCancelledError extends Error {
  constructor() { super("Match cancelled"); this.name = "MatchCancelledError"; }
}

const sha256 = value => createHash("sha256").update(String(value)).digest("hex");
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

function randomRoomCode(existing) {
  for (let attempt = 0; attempt < 64; attempt++) {
    const bytes = randomBytes(6);
    let code = "";
    for (let i = 0; i < 6; i++) code += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
    if (!existing.has(code)) return code;
  }
  return randomBytes(4).toString("hex").toUpperCase();
}

function shuffled(items, rng = Math.random) {
  const list = [...items];
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

export function assignRoomSeats({ members, campMode = "manual", seatLayouts, rng = Math.random }) {
  if (!Array.isArray(members) || members.length < 1 || members.length > MAX_ROOM_PLAYERS) {
    throw new Error("房间人数必须在 1 到 6 人之间");
  }
  const layout = seatLayouts[Math.floor(rng() * seatLayouts.length)] ?? seatLayouts[0];
  const teams = [...layout.teams];
  const layoutShort = layout.short || teams.map(t => (t === "red" ? "红" : "蓝")).join("");

  const toHumanEntry = member => ({
    isAi: false,
    memberId: member.id,
    name: member.name,
    avatarHeroId: member.avatarHeroId,
    avatarPortrait: member.avatarPortrait,
  });
  const toAiEntry = idx => ({
    isAi: true,
    memberId: null,
    name: `AI ${idx}`,
    avatarHeroId: null,
    avatarPortrait: null,
  });

  const seats = Array(6).fill(null);

  if (campMode === "manual") {
    const redHumans = members.filter(m => m.team === "red");
    const blueHumans = members.filter(m => m.team === "blue");
    if (redHumans.length > MAX_TEAM_PLAYERS || blueHumans.length > MAX_TEAM_PLAYERS) {
      throw new Error("红方与蓝方每方最多 3 名真人玩家");
    }
    let aiCounter = 1;
    const redPool = [
      ...redHumans.map(toHumanEntry),
      ...Array.from({ length: MAX_TEAM_PLAYERS - redHumans.length }, () => toAiEntry(aiCounter++)),
    ];
    const bluePool = [
      ...blueHumans.map(toHumanEntry),
      ...Array.from({ length: MAX_TEAM_PLAYERS - blueHumans.length }, () => toAiEntry(aiCounter++)),
    ];
    // Randomly permute seats strictly within each chosen camp!
    const shuffledRed = shuffled(redPool, rng);
    const shuffledBlue = shuffled(bluePool, rng);
    let r = 0, b = 0;
    for (let seat = 0; seat < 6; seat++) {
      const entry = teams[seat] === "red" ? shuffledRed[r++] : shuffledBlue[b++];
      seats[seat] = { ...entry, seat, team: teams[seat], poolHeroIds: [], pickedHeroId: null };
    }
  } else {
    let aiCounter = 1;
    const allPool = [
      ...members.map(toHumanEntry),
      ...Array.from({ length: MAX_ROOM_PLAYERS - members.length }, () => toAiEntry(aiCounter++)),
    ];
    // Fully randomize both camp and seat across all 6 seats.
    const shuffledAll = shuffled(allPool, rng);
    for (let seat = 0; seat < 6; seat++) {
      seats[seat] = { ...shuffledAll[seat], seat, team: teams[seat], poolHeroIds: [], pickedHeroId: null };
    }
  }

  return { layoutId: layout.id, layoutShort, teams, seats };
}

async function readJsonBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) fail(413, "请求体过大");
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString("utf8").trim();
  if (!text) return {};
  try { return JSON.parse(text); }
  catch { fail(400, "无效的 JSON 请求"); }
}

function sendJson(response, status, data) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(data));
}

function writeSse(response, eventName, payload) {
  try {
    if (response.writableEnded || response.destroyed) return false;
    response.write(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`);
    return true;
  } catch {
    return false;
  }
}

export async function createMultiplayerService({
  sourceRoot,
  modelBaseUrl = "",
  modelIdentity = null,
  aiPacingMs = 360,
  rng = Math.random,
} = {}) {
  const loadSrc = rel => import(pathToFileURL(join(sourceRoot, rel)).href);
  const [engineMod, heroMod, cardsMod, playableMod, aiMod, decisionsMod] = await Promise.all([
    loadSrc("src/engine.js"),
    loadSrc("src/hero.js"),
    loadSrc("src/cards.js"),
    loadSrc("src/playable-cards.js"),
    loadSrc("src/ai.js"),
    loadSrc("src/resolution/decisions.js"),
  ]);

  let forkActivationGame = null;
  try {
    const guardMod = await loadSrc("src/resolution/activation-guard.js");
    forkActivationGame = guardMod?.forkActivationGame ?? null;
  } catch {
    forkActivationGame = null;
  }

  const { Game, SEAT_LAYOUTS, Timing } = engineMod;
  const { getAvailableHeroes, createHero } = heroMod;
  const { CARD_NAMES, compareHandCards } = cardsMod;
  const { playableCards } = playableMod;
  const { chooseAiAction, chooseAiResponse, chooseAiRuleDecision } = aiMod;
  const { resolveAsync } = decisionsMod;

  const availableHeroes = getAvailableHeroes();
  const heroCatalog = new Map();
  for (const h of availableHeroes) {
    const instance = createHero(h.id);
    heroCatalog.set(h.id, {
      id: h.id,
      name: h.name,
      portrait: instance.portrait ?? h.id,
    });
  }
  const defaultAvatarHeroId = heroCatalog.has("windSwordmaster")
    ? "windSwordmaster"
    : availableHeroes[0]?.id ?? "berserker";

  const v36ServerAi = await createServerV36Ai({ sourceRoot, modelBaseUrl, modelIdentity });

  const rooms = new Map();

  function sanitizeProfile(input = {}, fallbackName = "星杯玩家") {
    const rawName = typeof input?.name === "string" ? input.name : "";
    const cleanedName = rawName.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 16);
    const name = cleanedName || fallbackName;
    const requestedAvatar = typeof input?.avatarHeroId === "string" ? input.avatarHeroId : "";
    const avatarHeroId = heroCatalog.has(requestedAvatar) ? requestedAvatar : defaultAvatarHeroId;
    const avatarPortrait = heroCatalog.get(avatarHeroId)?.portrait ?? avatarHeroId;
    return { name, avatarHeroId, avatarPortrait };
  }

  function pickDefaultTeam(room) {
    const redCount = room.members.filter(m => m.team === "red").length;
    const blueCount = room.members.filter(m => m.team === "blue").length;
    if (redCount <= blueCount && redCount < MAX_TEAM_PLAYERS) return "red";
    if (blueCount < MAX_TEAM_PLAYERS) return "blue";
    return "red";
  }

  function rebalanceTeamsForManual(room) {
    const red = room.members.filter(m => m.team === "red");
    const blue = room.members.filter(m => m.team === "blue");
    while (red.length > MAX_TEAM_PLAYERS) {
      const moved = red.pop();
      moved.team = "blue";
      blue.push(moved);
    }
    while (blue.length > MAX_TEAM_PLAYERS) {
      const moved = blue.pop();
      moved.team = "red";
      red.push(moved);
    }
  }

  function publicMember(member, room) {
    return {
      id: member.id,
      name: member.name,
      avatarHeroId: member.avatarHeroId,
      avatarPortrait: member.avatarPortrait,
      team: member.team,
      ready: member.id === room.hostMemberId ? true : Boolean(member.ready),
      isHost: member.id === room.hostMemberId,
      connected: Boolean(member.connected),
      seat: member.seat,
      aiTakeover: Boolean(member.aiTakeover),
    };
  }

  function buildSeatPlayers(room) {
    const sourceSeats = room.match?.seats ?? room.draft?.seats ?? null;
    if (!sourceSeats) return null;
    return sourceSeats.map(s => {
      const member = s.memberId ? room.members.find(m => m.id === s.memberId) : null;
      return {
        seat: s.seat,
        team: s.team,
        isAi: s.isAi,
        memberId: s.memberId,
        name: member?.name ?? s.name,
        avatarHeroId: member?.avatarHeroId ?? s.avatarHeroId,
        avatarPortrait: member?.avatarPortrait ?? s.avatarPortrait,
        connected: s.isAi ? true : Boolean(member?.connected),
        aiTakeover: s.isAi ? false : Boolean(member?.aiTakeover),
      };
    });
  }

  function serializeRoomForMember(room, viewerMember) {
    const base = {
      code: room.code,
      phase: room.phase,
      hostMemberId: room.hostMemberId,
      campMode: room.campMode,
      poolSize: room.poolSize,
      aiSearchMode: room.aiSearchMode,
      v36Available: Boolean(v36ServerAi?.available),
      members: room.members.map(m => publicMember(m, room)),
      me: viewerMember ? {
        id: viewerMember.id,
        seat: viewerMember.seat,
        isHost: viewerMember.id === room.hostMemberId,
      } : null,
      draft: null,
      match: null,
    };

    if (room.phase === "draft" && room.draft) {
      const mySeat = viewerMember?.seat;
      const mySeatInfo = mySeat != null ? room.draft.seats[mySeat] : null;
      base.draft = {
        layoutId: room.draft.layoutId,
        layoutShort: room.draft.layoutShort,
        teams: [...room.draft.teams],
        poolSize: room.draft.poolSize,
        mySeat: mySeat ?? null,
        myPoolHeroIds: mySeatInfo ? [...mySeatInfo.poolHeroIds] : [],
        myPickedHeroId: mySeatInfo?.pickedHeroId ?? null,
        seats: room.draft.seats.map(s => {
          const member = s.memberId ? room.members.find(m => m.id === s.memberId) : null;
          return {
            seat: s.seat,
            team: s.team,
            isAi: s.isAi,
            memberId: s.memberId,
            name: member?.name ?? s.name,
            avatarHeroId: member?.avatarHeroId ?? s.avatarHeroId,
            avatarPortrait: member?.avatarPortrait ?? s.avatarPortrait,
            connected: s.isAi ? true : Boolean(member?.connected),
            locked: s.isAi ? true : Boolean(s.pickedHeroId),
          };
        }),
      };
    }

    if ((room.phase === "playing" || room.phase === "finished") && room.match?.game) {
      base.match = buildMatchPayloadForViewer(room, room.match, viewerMember?.seat ?? 0);
    }
    return base;
  }

  function buildTurnCapabilities(match, seat) {
    const game = match.game;
    if (!game || game.winner || seat == null || seat !== game.current) return null;
    const player = game.player(seat);
    const stones = game.stoneCounts(player.team);
    return {
      canActivate: game.canActivate(seat),
      canDrawSpecial: game.canDrawSpecial(seat),
      canSynthesize: game.canDrawSpecial(seat) && stones.total >= 3,
      canRefine: game.canRefine(seat),
      canRefreshUnableHand: game.canRefreshUnableHand(seat),
      hasExtraActions: game.turn.hasExtraActions(),
      turnActivationDeclined: match.turnActivationDeclined,
      canDirectOrdinary: match.turnActivationDeclined || canDirectOrdinaryAction(game, seat),
    };
  }

  function buildMatchPayloadForViewer(room, match, viewerSeat) {
    const game = match.game;
    const pending = match.pendingDecision;
    const isMyDecision = Boolean(pending && pending.seat === viewerSeat);
    const extraRevealIds = isMyDecision ? pending.extraRevealIds : new Set();
    const seatPlayers = buildSeatPlayers(room);
    const state = sanitizeGameState(game, viewerSeat, {
      extraRevealIds,
      seatPlayers,
      turnCapabilities: buildTurnCapabilities(match, viewerSeat),
    });
    const waitingSeat = pending ? pending.seat : (!game.winner ? game.current : null);
    const waitingInfo = waitingSeat != null ? seatPlayers[waitingSeat] : null;
    const waitingHeroName = waitingSeat != null ? game.player(waitingSeat).hero.name : "";
    const waitingSeatLabel = waitingSeat != null ? game.player(waitingSeat).name : "";

    return {
      matchId: match.id,
      stateVersion: match.stateVersion,
      presentationSeq: match.presentationSeq,
      layoutId: match.layoutId,
      layoutShort: match.layoutShort,
      mySeat: viewerSeat,
      state,
      seatPlayers,
      waiting: waitingSeat != null ? {
        seat: waitingSeat,
        kind: pending ? pending.kind : (waitingInfo?.isAi || waitingInfo?.aiTakeover ? "ai" : "turn"),
        playerName: waitingInfo?.name ?? waitingSeatLabel,
        heroName: waitingHeroName,
        seatLabel: waitingSeatLabel,
        isAi: Boolean(waitingInfo?.isAi || waitingInfo?.aiTakeover),
      } : null,
      pendingDecision: isMyDecision ? {
        id: pending.id,
        seat: pending.seat,
        kind: pending.kind,
        ...pending.payload,
      } : null,
      logs: match.logs.slice(-150),
      admirationLink: (() => {
        const child = game.players.find(p => p.hero.id === "swordChild" && p.hero.state?.admiresWitch);
        const witch = child ? game.players.find(p => p.hero.id === "swordWitch") : null;
        return child && witch ? { witchSeat: witch.id, childSeat: child.id } : null;
      })(),
    };
  }

  function broadcastRoomState(room) {
    room.updatedAt = Date.now();
    for (const member of room.members) {
      const sockets = room.sseClients.get(member.id);
      if (!sockets?.size) continue;
      const payload = serializeRoomForMember(room, member);
      for (const res of [...sockets]) {
        if (!writeSse(res, "room_state", payload)) {
          sockets.delete(res);
        }
      }
    }
  }

  function broadcastMatchState(room, match) {
    if (!match || match.cancelled) return;
    room.updatedAt = Date.now();
    for (const member of room.members) {
      const sockets = room.sseClients.get(member.id);
      if (!sockets?.size) continue;
      const payload = buildMatchPayloadForViewer(room, match, member.seat ?? 0);
      for (const res of [...sockets]) {
        if (!writeSse(res, "match_state", payload)) {
          sockets.delete(res);
        }
      }
    }
  }

  function broadcastPresentationBatch(room, match, rawBatch, newLogs = []) {
    if (!match || match.cancelled || (!rawBatch.length && !newLogs.length)) return;
    room.updatedAt = Date.now();
    const seqStart = match.presentationSeq + 1;
    const tagged = rawBatch.map(ev => ({ ...ev, mpSeq: ++match.presentationSeq }));
    const seqEnd = match.presentationSeq;
    for (const member of room.members) {
      const sockets = room.sseClients.get(member.id);
      if (!sockets?.size) continue;
      const seat = member.seat ?? 0;
      const sanitized = tagged.map(ev => sanitizePresentationEvent(ev, seat, {
        turnEndingPlayerId: match.turnEndingPlayerId ?? null,
      }));
      const payload = {
        matchId: match.id,
        seqStart,
        seqEnd,
        events: sanitized,
        logs: newLogs,
      };
      for (const res of [...sockets]) {
        if (!writeSse(res, "presentation", payload)) {
          sockets.delete(res);
        }
      }
    }
  }

  function sendToastToMember(room, memberId, message) {
    const sockets = room.sseClients.get(memberId);
    if (!sockets?.size) return;
    for (const res of [...sockets]) {
      if (!writeSse(res, "toast", { message })) sockets.delete(res);
    }
  }

  function appendMatchLog(match, message, { turn = false, kind = "" } = {}) {
    const added = [];
    for (const line of String(message).split("\n")) {
      if (!line) continue;
      const entry = { seq: ++match.logSeq, line, turn, kind };
      match.logs.push(entry);
      added.push(entry);
    }
    if (match.logs.length > 350) match.logs = match.logs.slice(-300);
    return added;
  }

  function flushEngineLogs(room, match, broadcast = true) {
    if (!match?.game?.log?.length) return [];
    const text = match.game.log.splice(0).join("\n");
    const added = appendMatchLog(match, text);
    if (broadcast && added.length) {
      broadcastPresentationBatch(room, match, [], added);
    }
    return added;
  }

  function getRoomOrThrow(code) {
    const normalized = String(code || "").trim().toUpperCase();
    const room = rooms.get(normalized);
    if (!room) fail(404, "房间不存在或已解散");
    return room;
  }

  function authenticateMember(room, token) {
    if (!token || typeof token !== "string") fail(401, "缺少玩家凭据");
    const hash = sha256(token);
    const member = room.members.find(m => m.tokenHash === hash);
    if (!member) fail(401, "玩家凭据无效或已不在房间内");
    member.lastSeenAt = Date.now();
    return member;
  }

  function extractToken(request, urlObj) {
    const auth = request.headers.authorization;
    if (auth?.startsWith("Bearer ")) return auth.slice(7).trim();
    const q = urlObj?.searchParams?.get("token");
    if (q) return q.trim();
    return "";
  }

  function cancelMatch(room) {
    const match = room.match;
    if (!match) return;
    match.cancelled = true;
    if (match.pendingDecision) {
      const p = match.pendingDecision;
      match.pendingDecision = null;
      p.reject(new MatchCancelledError());
    }
    for (const abort of [...match.abortWaiters]) abort();
    match.abortWaiters.clear();
  }

  async function sleepCancellable(match, ms) {
    if (!ms || ms <= 0) return;
    if (match.cancelled) throw new MatchCancelledError();
    await new Promise((resolve, reject) => {
      const abort = () => {
        clearTimeout(timer);
        match.abortWaiters.delete(abort);
        reject(new MatchCancelledError());
      };
      const timer = setTimeout(() => {
        match.abortWaiters.delete(abort);
        resolve();
      }, ms);
      match.abortWaiters.add(abort);
    });
  }

  function isHumanSeat(room, match, seatId) {
    const seatInfo = match.seats[seatId];
    if (!seatInfo || seatInfo.isAi) return false;
    const member = room.members.find(m => m.id === seatInfo.memberId);
    if (!member || member.aiTakeover) return false;
    return true;
  }

  async function computeAiFallbackForPending(room, match, pending) {
    const game = match.game;
    const seat = pending.seat;
    const useV36 = Boolean(match.aiDriver);
    if (pending.kind === "turnActivation") {
      // Let main action / V36 AI handle activation naturally; decline modal and let AI turn run.
      return null;
    }
    if (pending.kind === "action") {
      return { type: "__ai_takeover__" };
    }
    if (pending.kind === "response") {
      const ctx = pending.rawContext;
      if (useV36) {
        try { return await match.aiDriver.choose(seat, { type: "response", ...ctx, playerId: seat }); }
        catch { /* fallback */ }
      }
      return chooseAiResponse(game, ctx);
    }
    if (pending.kind === "overflow") {
      const player = game.player(seat);
      const excess = Math.max(0, player.hand.length - player.handLimit);
      if (useV36) {
        try { return await match.aiDriver.choose(seat, { type: "overflow", player, playerId: seat }); }
        catch { /* fallback */ }
      }
      return Array.from({ length: excess }, (_, i) => i);
    }
    if (pending.rawRequest) {
      if (useV36) {
        try { return await match.aiDriver.choose(seat, pending.rawRequest); }
        catch { /* fallback */ }
      }
      return chooseAiRuleDecision(pending.rawRequest, game);
    }
    return null;
  }

  function triggerAiTakeoverIfPending(room, seat) {
    const match = room.match;
    if (!match || match.cancelled || !match.pendingDecision) return;
    if (match.pendingDecision.seat !== seat) return;
    const pending = match.pendingDecision;
    match.pendingDecision = null;
    void computeAiFallbackForPending(room, match, pending)
      .then(val => pending.resolve(val))
      .catch(err => pending.reject(err));
  }

  async function waitForSeatDecision(room, match, { seat, kind, payload, extraRevealIds = new Set(), validate, rawRequest = null, rawContext = null }) {
    if (match.cancelled) throw new MatchCancelledError();
    if (!isHumanSeat(room, match, seat)) {
      return computeAiFallbackForPending(room, match, { seat, kind, payload, rawRequest, rawContext });
    }
    const id = randomBytes(8).toString("hex");
    return new Promise((resolve, reject) => {
      match.pendingDecision = {
        id,
        seat,
        kind,
        payload,
        extraRevealIds,
        validate,
        rawRequest,
        rawContext,
        resolve,
        reject,
      };
      match.stateVersion++;
      broadcastMatchState(room, match);
    });
  }

  function startMatch(room, heroIds) {
    cancelMatch(room);
    const draft = room.draft;
    const match = {
      id: randomBytes(12).toString("hex"),
      cancelled: false,
      seed: draft.seed,
      layoutId: draft.layoutId,
      layoutShort: draft.layoutShort,
      teams: [...draft.teams],
      heroIds: [...heroIds],
      seats: draft.seats.map(s => ({ ...s })),
      game: null,
      logs: [],
      logSeq: 0,
      presentationSeq: 0,
      stateVersion: 1,
      pendingDecision: null,
      turnActivationDeclined: false,
      repromptTurnActivation: false,
      selectedActivationFallback: null,
      aiDriver: null,
      abortWaiters: new Set(),
    };

    const game = new Game({
      seed: match.seed,
      heroIds: match.heroIds,
      teams: match.teams,
      revealHiddenLogs: false,
    }).setup();
    match.game = game;
    room.match = match;
    room.phase = "playing";

    const seatLabelSummary = match.seats.map(s => {
      const p = game.player(s.seat);
      const who = s.isAi ? "AI" : s.name;
      return `${s.seat + 1}${p.name}·${p.hero.name}(${who})`;
    }).join(" / ");
    appendMatchLog(match, `多人联机开局：坐次 ${match.layoutShort} · ${seatLabelSummary}`, { turn: true });

    const onPresentation = async batch => {
      if (match.cancelled) throw new MatchCancelledError();
      const addedLogs = flushEngineLogs(room, match, false);
      broadcastPresentationBatch(room, match, batch, addedLogs);
    };
    game.enablePresentation(onPresentation);

    const overflowPolicy = player => (match.aiDriver || isHumanSeat(room, match, player.id) ? "defer" : "ai");

    async function resolveSeatOverflow(request = null) {
      if (match.cancelled) throw new MatchCancelledError();
      if (game.winner) return;
      const ids = request?.player
        ? [request.player.id]
        : game.players.filter(p => p.hand.length > p.handLimit).map(p => p.id);
      for (const id of ids) {
        if (match.cancelled) throw new MatchCancelledError();
        if (game.winner) return;
        const player = game.player(id);
        if (player.hand.length <= player.handLimit) continue;
        const excess = player.hand.length - player.handLimit;
        let indexes;
        if (isHumanSeat(room, match, id)) {
          await game.flushPresentation();
          indexes = await waitForSeatDecision(room, match, {
            seat: id,
            kind: "overflow",
            payload: {
              title: "爆牌",
              count: excess,
            },
            validate(input) {
              const cardIds = Array.isArray(input?.cardIds) ? input.cardIds : null;
              if (!cardIds || cardIds.length !== excess) fail(400, `请选择正好 ${excess} 张手牌弃置`);
              const unique = new Set(cardIds);
              if (unique.size !== excess) fail(400, "不能重复选择同一张牌");
              const hand = game.player(id).hand;
              const resolved = cardIds.map(cid => hand.findIndex(c => c.id === cid));
              if (resolved.some(i => i < 0)) fail(400, "所选手牌不存在");
              return resolved;
            },
          });
        } else if (match.aiDriver) {
          try {
            indexes = await match.aiDriver.choose(id, { type: "overflow", player, playerId: id });
          } catch {
            indexes = Array.from({ length: excess }, (_, i) => i);
          }
        } else {
          indexes = Array.from({ length: excess }, (_, i) => i);
        }
        if (match.cancelled) throw new MatchCancelledError();
        if (request?.resolveInternally) return indexes;
        await game.resolveOverflowWithDecisions(id, indexes, {
          ...player.pendingOverflow,
          overflow: overflowPolicy,
          resolveOverflow: resolveSeatOverflow,
          chooseResponse: chooseCombatResponse,
        });
        await game.flushPresentation();
        flushEngineLogs(room, match, true);
      }
    }

    async function chooseCombatResponse(context) {
      if (match.cancelled) throw new MatchCancelledError();
      const targetId = context.target.id;
      if (!isHumanSeat(room, match, targetId)) {
        if (match.aiDriver) {
          try { return await match.aiDriver.choose(targetId, { type: "response", ...context, playerId: targetId }); }
          catch { /* fallback */ }
        }
        return chooseAiResponse(game, context);
      }
      await game.flushPresentation();
      const attack = context.attack;
      const targets = attack
        ? context.counterTargets.map(p => p.id)
        : (context.nextTarget ? [context.nextTarget.id] : []);
      const title = context.title ?? `${context.actor.name}对你使用【${attack ? CARD_NAMES[attack.name] : "魔弹"}】`;
      const attackAlert = extractIncomingAttackInfo(game, context);
      return waitForSeatDecision(room, match, {
        seat: targetId,
        kind: "response",
        rawContext: context,
        payload: {
          responseKind: attack ? "attack" : "magic",
          title,
          validCardIds: context.valid.map(v => v.card.id),
          targets,
          ...(attackAlert ? { attackAlert } : {}),
        },
        validate(input) {
          if (input === null || input?.decline === true || input?.value === null) return null;
          const cardId = input?.cardId ?? input?.value?.cardId;
          const matched = context.valid.find(v => v.card.id === cardId);
          if (!matched) fail(400, "所选响应牌不合法");
          if (matched.card.name === "holyLight") {
            return { index: matched.index, targetId: null };
          }
          const target = input?.targetId ?? input?.value?.targetId;
          if (!targets.includes(target)) fail(400, "所选响应目标不合法");
          return { index: matched.index, targetId: target };
        },
      });
    }

    async function chooseSeatDecision(request) {
      if (match.cancelled) throw new MatchCancelledError();
      if (request.type === "response") return chooseCombatResponse(request);
      if (request.type === "overflow") return resolveSeatOverflow(request);

      const seatId = request.playerId ?? request.player?.id ?? request.actor?.id;
      if (request.blockedReason) {
        if (isHumanSeat(room, match, seatId)) {
          const memberId = match.seats[seatId]?.memberId;
          if (memberId) sendToastToMember(room, memberId, request.blockedReason);
          await game.flushPresentation();
          const { payload, extraRevealIds } = serializeDecisionRequest(request, game, seatId);
          await waitForSeatDecision(room, match, {
            seat: seatId,
            kind: payload.kind,
            payload,
            extraRevealIds,
            rawRequest: request,
            validate: () => false,
          });
        }
        return false;
      }

      if (!isHumanSeat(room, match, seatId)) {
        if (match.aiDriver) {
          try { return await match.aiDriver.choose(seatId, request); }
          catch { /* fallback */ }
        }
        return chooseAiRuleDecision(request, game);
      }

      // Support engine fallback activation selection when engine lacks native activationSkill parameter.
      if (match.selectedActivationFallback && game.turn.state?.phase === Timing.ACTIVATION && seatId === game.turn.state.playerId) {
        if (request.type === "skillChoice" && !request.blockedReason) {
          const ownIds = new Set(game.player(seatId).hero.getSkills().map(s => s.id));
          if (ownIds.has(request.skillId)) {
            if (match.selectedActivationFallback === "__decline__") return false;
            return request.skillId === match.selectedActivationFallback;
          }
        }
        if (match.selectedActivationFallback === "__decline__" && request.skillId === "stellarRevelation" && request.choices?.some(c => c.value === "skip")) {
          return "skip";
        }
      }

      await game.flushPresentation();
      const { payload, extraRevealIds } = serializeDecisionRequest(request, game, seatId);

      if (request.type === "playerChoice") {
        const validIds = (request.choices ?? []).map(c => c.value);
        return waitForSeatDecision(room, match, {
          seat: seatId,
          kind: "playerChoice",
          payload,
          extraRevealIds,
          rawRequest: request,
          validate(input) {
            const targetId = input?.value;
            if (!validIds.includes(targetId)) fail(400, "所选目标不合法");
            return targetId;
          },
        });
      }

      if (request.type === "cardChoice") {
        const hand = game.player(seatId).hand;
        return waitForSeatDecision(room, match, {
          seat: seatId,
          kind: "cardChoice",
          payload,
          extraRevealIds,
          rawRequest: request,
          validate(input) {
            if (input === null || input?.value === null) {
              if (!request.optional) fail(400, "此项必须选择手牌");
              return null;
            }
            const cardIds = Array.isArray(input?.cardIds) ? input.cardIds : (Array.isArray(input?.value) ? input.value : null);
            if (!cardIds) fail(400, "缺少手牌选择");
            const indexes = cardIds.map(cid => hand.findIndex(c => c.id === cid));
            if (indexes.some(i => i < 0) || new Set(indexes).size !== indexes.length) fail(400, "所选手牌不合法");
            if (Array.isArray(request.validSets)) {
              const ok = request.validSets.some(set => set.length === indexes.length && set.every(i => indexes.includes(i)));
              if (!ok) fail(400, "所选手牌组合不合法");
            } else {
              const validSet = new Set(request.valid ?? []);
              if (indexes.length !== (request.count ?? 1) || indexes.some(i => !validSet.has(i))) {
                fail(400, "所选手牌数量或范围不合法");
              }
            }
            return indexes;
          },
        });
      }

      if (request.type === "target") {
        const validIds = (request.targets ?? []).map(p => (typeof p === "number" ? p : p.id));
        return waitForSeatDecision(room, match, {
          seat: seatId,
          kind: "target",
          payload,
          extraRevealIds,
          rawRequest: request,
          validate(input) {
            const targetId = input?.value;
            if (!validIds.includes(targetId)) fail(400, "所选应战目标不合法");
            return targetId;
          },
        });
      }

      if (request.type === "weakness") {
        return waitForSeatDecision(room, match, {
          seat: seatId,
          kind: "weakness",
          payload,
          extraRevealIds,
          rawRequest: request,
          validate(input) {
            const val = input?.value;
            if (val !== "draw" && val !== "skip") fail(400, "无效的虚弱选择");
            return val;
          },
        });
      }

      if (!request.choices) return null;

      return waitForSeatDecision(room, match, {
        seat: seatId,
        kind: "choice",
        payload,
        extraRevealIds,
        rawRequest: request,
        validate(input) {
          const val = input?.value;
          const matchChoice = request.choices.find(c => JSON.stringify(c.value) === JSON.stringify(val));
          if (!matchChoice) fail(400, "所选选项不合法");
          return matchChoice.value;
        },
      });
    }

    game.onDecision = chooseSeatDecision;
    const baseOptions = {
      chooseResponse: chooseCombatResponse,
      overflow: overflowPolicy,
      resolveOverflow: resolveSeatOverflow,
    };

    if (v36ServerAi) {
      const originalInteractive = game.interactiveDecision.bind(game);
      match.aiDriver = v36ServerAi.createMatchDriver({
        game,
        isHuman: pid => isHumanSeat(room, match, pid),
        getSearchMode: () => room.aiSearchMode,
        isCancelled: () => match.cancelled,
        onHumanDecision: (request, opts) => {
          const { choose, ...humanOpts } = opts ?? {};
          return originalInteractive(request, humanOpts);
        },
      });
      game.interactiveDecision = async (request, options = {}) => {
        const pid = match.aiDriver.decisionPlayer(request);
        if (isHumanSeat(room, match, pid)) {
          match.aiDriver.invalidateTurnSearch();
          const { choose, ...humanOpts } = options ?? {};
          return originalInteractive(request, humanOpts);
        }
        if (!["response", "target", "overflow"].includes(request.type)
          && typeof options?.choose === "function"
          && !options.choose._v36Fallback) {
          const committed = await options.choose(request);
          if (committed !== undefined) return committed;
        }
        try {
          const result = await match.aiDriver.choose(pid, request);
          if (request.type === "overflow" && !request.resolveInternally) {
            return game.resolveOverflowWithDecisions(pid, result, options);
          }
          return result;
        } catch {
          return originalInteractive(request, options);
        }
      };
    }

    async function runWithImplicitActivation(seatId, actionFn) {
      if (game.turn.state && !game.turn.state.activationDone) {
        const useNativeDecline = typeof game.activationChoices === "function";
        if (!useNativeDecline) match.selectedActivationFallback = "__decline__";
        try {
          await game.activateAsync(seatId, {
            ...baseOptions,
            ...(useNativeDecline ? { activationSkill: null } : {}),
          });
        } finally {
          if (!useNativeDecline) match.selectedActivationFallback = null;
        }
        if (game.winner || game.turn.state?.skipped) return;
      }
      await actionFn();
    }

    async function executeAiTurnAction(actorId, retried = false) {
      if (match.cancelled) throw new MatchCancelledError();
      if (match.aiDriver && typeof game.restoreRandomInability === "function") {
        await resolveAsync(
          game.restoreRandomInability(actorId, baseOptions),
          request => game.interactiveDecision(request, baseOptions),
          game.onPresentation,
        );
        if (game.winner) return;
      }
      let action;
      let usedV36 = false;
      if (match.aiDriver) {
        try {
          action = await match.aiDriver.choose(actorId);
          usedV36 = true;
        } catch (error) {
          if (/^Empty (conditional decision|candidates)/.test(error?.message ?? "")) {
            game.winner = game.player(actorId).team === "red" ? "blue" : "red";
            game.recordPresentation?.("winner", { team: game.winner });
            return;
          }
          action = chooseAiAction(game, actorId);
        }
      } else {
        action = chooseAiAction(game, actorId);
      }
      if (match.cancelled) throw new MatchCancelledError();
      try {
        if (usedV36) {
          await match.aiDriver.executeAction(actorId, action, baseOptions);
        } else if (action.type === "activate" || action.type === "skill") {
          await game.executeAction(actorId, action, baseOptions);
        } else if (["refresh", "purchase", "synthesize", "refine"].includes(action.type)) {
          await game.executeAction(actorId, action, { overflow: overflowPolicy, resolveOverflow: resolveSeatOverflow });
        } else if (action.type === "pass") {
          game.skipExtraActions(actorId);
        } else {
          const card = playableCards(game.player(actorId))[action.index];
          if (card.type === "attack") {
            await game.attackWithDecisions(actorId, action.index, action.targetId, baseOptions);
          } else if (card.name === "magicBullet") {
            await game.playMagicWithDecisions(actorId, action.index, { targetId: action.targetId, ...baseOptions });
          } else {
            await game.playWithDecisions(actorId, action.index, action.targetId, baseOptions);
          }
        }
      } catch (error) {
        if (error?.actionInvalidated && !retried && !game.winner) {
          return executeAiTurnAction(actorId, true);
        }
        throw error;
      }
      await resolveSeatOverflow();
      await game.flushPresentation();
      flushEngineLogs(room, match, true);
    }

    async function executeHumanMainAction(seatId, action) {
      if (action.type === "play") {
        const hand = playableCards(game.player(seatId));
        const idx = hand.findIndex(c => c.id === action.cardId);
        if (idx < 0) fail(400, "手牌中找不到该牌");
        const card = hand[idx];
        const fn = card.type === "attack"
          ? () => game.attackWithDecisions(seatId, idx, action.targetId, baseOptions)
          : card.name === "magicBullet"
            ? () => game.playMagicWithDecisions(seatId, idx, { targetId: action.targetId, ...baseOptions })
            : () => game.playWithDecisions(seatId, idx, action.targetId, baseOptions);
        await runWithImplicitActivation(seatId, fn);
      } else if (action.type === "skill") {
        const entry = game.legalSkillActions(seatId).find(e => e.skillId === action.skillId);
        if (!entry) fail(400, "该主动技能当前不可发动");
        const execSkill = () => game.executeAction(
          seatId,
          { type: "skill", skillId: action.skillId, mode: action.mode, cardIds: action.cardIds, targetIds: action.targetIds },
          baseOptions,
        );
        if (entry.spec.type === "special") await execSkill();
        else await runWithImplicitActivation(seatId, execSkill);
      } else if (action.type === "purchase") {
        await game.executeAction(seatId, { type: "purchase" }, { overflow: overflowPolicy, resolveOverflow: resolveSeatOverflow });
      } else if (action.type === "synthesize") {
        await game.executeAction(seatId, { type: "synthesize", gemCount: action.gemCount }, { overflow: overflowPolicy, resolveOverflow: resolveSeatOverflow });
      } else if (action.type === "refine") {
        await game.executeAction(seatId, { type: "refine", stones: action.stones });
      } else if (action.type === "activate") {
        await game.executeAction(seatId, { type: "activate" }, baseOptions);
      } else if (action.type === "refresh") {
        await game.executeAction(seatId, { type: "refresh" }, { overflow: overflowPolicy, resolveOverflow: resolveSeatOverflow });
        if (!game.turn.state?.activationDone && game.canActivate(seatId)) {
          const nextPrompt = await getTurnActivationPrompt(game, seatId, { forkActivationGame });
          if (nextPrompt.options.some(opt => !opt.disabled)) {
            match.turnActivationDeclined = false;
            match.repromptTurnActivation = true;
          }
        }
      } else if (action.type === "pass") {
        game.skipExtraActions(seatId);
      } else {
        fail(400, "不支持的行动类型");
      }
      await resolveSeatOverflow();
      await game.flushPresentation();
      flushEngineLogs(room, match, true);
    }

    function validateMainAction(seatId, input) {
      const action = input?.action ?? input;
      if (!action || typeof action !== "object" || typeof action.type !== "string") {
        fail(400, "缺少有效的行动指令");
      }
      const directOrdinary = match.turnActivationDeclined || canDirectOrdinaryAction(game, seatId);
      const activationReady = Boolean(game.turn.state?.activationDone) || directOrdinary;

      if (action.type === "play") {
        if (!activationReady) fail(400, "请先完成启动阶段");
        const hand = playableCards(game.player(seatId));
        const idx = hand.findIndex(c => c.id === action.cardId);
        if (idx < 0) fail(400, "所选手牌当前不可用");
        const targets = game.legalTargets(seatId, hand[idx]);
        if (!targets.includes(action.targetId)) fail(400, "所选目标不合法");
        return { type: "play", cardId: action.cardId, targetId: action.targetId };
      }
      if (action.type === "skill") {
        const entry = game.legalSkillActions(seatId).find(e => e.skillId === action.skillId);
        if (!entry) fail(400, "该技能当前不可用");
        if (!game.turn.state?.activationDone && entry.spec.type !== "special" && !(directOrdinary && !entry.spec.requiresActivation)) {
          fail(400, "该技能需先完成启动");
        }
        return {
          type: "skill",
          skillId: action.skillId,
          mode: action.mode ?? null,
          cardIds: Array.isArray(action.cardIds) ? [...action.cardIds] : [],
          targetIds: Array.isArray(action.targetIds) ? [...action.targetIds] : [],
        };
      }
      if (action.type === "purchase") {
        if (!game.canDrawSpecial(seatId)) fail(400, "当前不可执行购买");
        return { type: "purchase" };
      }
      if (action.type === "synthesize") {
        const stones = game.stoneCounts(game.player(seatId).team);
        const gemCount = Number(action.gemCount);
        if (!game.canDrawSpecial(seatId) || stones.total < 3) fail(400, "当前不可执行合成");
        if (!Number.isInteger(gemCount) || gemCount < 0 || gemCount > stones.gem || 3 - gemCount > stones.crystal) {
          fail(400, "所选星石组合不合法");
        }
        return { type: "synthesize", gemCount };
      }
      if (action.type === "refine") {
        const player = game.player(seatId);
        const stones = game.stoneCounts(player.team);
        const gem = Number(action.stones?.gem ?? 0);
        const crystal = Number(action.stones?.crystal ?? 0);
        const cap = game.getEnergyLimit(seatId) - player.energy.gem - player.energy.crystal;
        if (!game.canRefine(seatId) || !Number.isInteger(gem) || !Number.isInteger(crystal)
          || gem < 0 || crystal < 0 || gem > stones.gem || crystal > stones.crystal
          || gem + crystal < 1 || gem + crystal > Math.min(2, cap)) {
          fail(400, "提炼星石选择不合法");
        }
        return { type: "refine", stones: { gem, crystal } };
      }
      if (action.type === "activate") {
        if (!game.canActivate(seatId)) fail(400, "当前不可启动");
        return { type: "activate" };
      }
      if (action.type === "refresh") {
        if (!game.canRefreshUnableHand(seatId)) fail(400, "当前不符合无法行动换牌条件");
        return { type: "refresh" };
      }
      if (action.type === "pass") {
        if (!game.turn.hasExtraActions()) fail(400, "当前不可结束回合");
        return { type: "pass" };
      }
      fail(400, "不支持的行动类型");
    }

    async function runLoop() {
      try {
        broadcastRoomState(room);
        while (!game.winner && !match.cancelled) {
          const player = game.player(game.current);
          const seatInfo = match.seats[player.id];
          const displayWho = seatInfo?.isAi ? "AI" : seatInfo?.name;
          const turnLogs = appendMatchLog(match, `━━━━━━━━ ${player.name}·${player.hero.name}（${displayWho}）回合开始 ━━━━━━━━`, { turn: true });
          broadcastPresentationBatch(room, match, [], turnLogs);
          match.stateVersion++;
          broadcastMatchState(room, match);

          match.aiDriver?.markTurnBoundary();
          const turn = await game.beginTurn(player.id, {
            chooseWeakness: async () => {
              if (!isHumanSeat(room, match, player.id)) {
                if (match.aiDriver) {
                  try { return await match.aiDriver.choose(player.id, { type: "weakness", playerId: player.id }); }
                  catch { /* fallback */ }
                }
                return chooseAiRuleDecision({ type: "weakness", playerId: player.id }, game);
              }
              match.aiDriver?.invalidateTurnSearch();
              return chooseSeatDecision({ type: "weakness", playerId: player.id });
            },
            resolveOverflow: request => (match.aiDriver
              ? game.interactiveDecision(request, baseOptions)
              : resolveSeatOverflow(request)),
            choose: match.aiDriver ? request => game.interactiveDecision(request, baseOptions) : undefined,
          }, { overflow: overflowPolicy });
          if (match.cancelled) throw new MatchCancelledError();
          await resolveSeatOverflow();
          await game.flushPresentation();
          flushEngineLogs(room, match, true);

          match.turnActivationDeclined = false;
          match.repromptTurnActivation = false;
          match.selectedActivationFallback = null;
          let turnActivationPrompted = false;

          do {
            if (!turn.skipped && !game.winner) {
              if (isHumanSeat(room, match, player.id)) {
                if ((!turnActivationPrompted || match.repromptTurnActivation) && !game.turn.state?.activationDone) {
                  turnActivationPrompted = true;
                  match.repromptTurnActivation = false;
                  const prompt = await getTurnActivationPrompt(game, player.id, { forkActivationGame });
                  if (match.cancelled) throw new MatchCancelledError();
                  if (prompt.shouldPrompt) {
                    await game.flushPresentation();
                    const picked = await waitForSeatDecision(room, match, {
                      seat: player.id,
                      kind: "turnActivation",
                      payload: { prompt },
                      validate(input) {
                        const val = input?.value ?? null;
                        if (val === null) {
                          if (!prompt.canDecline) fail(400, prompt.declineBlockedReason || "当前必须选择可用的启动技");
                          return null;
                        }
                        const opt = prompt.options.find(o => o.id === val);
                        if (!opt || opt.disabled) fail(400, opt?.blockedReason || "不能选择该启动技");
                        return opt.id;
                      },
                    });
                    if (match.cancelled) throw new MatchCancelledError();
                    if (picked === null) {
                      match.turnActivationDeclined = true;
                    } else {
                      const useNativeSelect = typeof game.activationChoices === "function";
                      if (!useNativeSelect) match.selectedActivationFallback = picked;
                      try {
                        await game.activateAsync(player.id, {
                          ...baseOptions,
                          ...(useNativeSelect ? { activationSkill: picked } : {}),
                        });
                        await resolveSeatOverflow();
                        await game.flushPresentation();
                        flushEngineLogs(room, match, true);
                      } finally {
                        if (!useNativeSelect) match.selectedActivationFallback = null;
                      }
                      if (game.winner || game.turn.state?.skipped) break;
                    }
                  }
                }
                if (!game.winner && !game.turn.state?.skipped && isHumanSeat(room, match, player.id)) {
                  const action = await waitForSeatDecision(room, match, {
                    seat: player.id,
                    kind: "action",
                    payload: {
                      turnCapabilities: buildTurnCapabilities(match, player.id),
                    },
                    validate: input => validateMainAction(player.id, input),
                  });
                  if (match.cancelled) throw new MatchCancelledError();
                  if (action?.type === "__ai_takeover__") {
                    await executeAiTurnAction(player.id);
                  } else {
                    try {
                      await executeHumanMainAction(player.id, action);
                    } catch (err) {
                      if (err instanceof MatchCancelledError) throw err;
                      const memberId = match.seats[player.id]?.memberId;
                      if (memberId) sendToastToMember(room, memberId, err?.message || "操作失败，请重试");
                      match.stateVersion++;
                      broadcastMatchState(room, match);
                      continue;
                    }
                  }
                } else if (!game.winner && !game.turn.state?.skipped) {
                  await sleepCancellable(match, aiPacingMs);
                  await executeAiTurnAction(player.id);
                }
              } else {
                await sleepCancellable(match, aiPacingMs);
                await executeAiTurnAction(player.id);
              }
            }
            if (!match.aiDriver && !isHumanSeat(room, match, player.id)
              && game.turn.hasExtraActions()
              && !game.legalCards(player.id).length
              && !game.legalSkillActions(player.id).length) {
              game.skipExtraActions(player.id);
            }
          } while (!match.cancelled && !game.winner && game.turn.needsAction());

          if (match.cancelled || game.winner) break;
          const endLogs = appendMatchLog(match, `━━━━━━━━ ${player.name}回合结束 ━━━━━━━━`, { turn: true });
          match.turnEndingPlayerId = player.id;
          broadcastPresentationBatch(room, match, [], endLogs);
          await game.endTurnWithDecisions(baseOptions);
          match.turnEndingPlayerId = null;
          if (match.cancelled) throw new MatchCancelledError();
          await game.flushPresentation();
          flushEngineLogs(room, match, true);
          match.stateVersion++;
          broadcastMatchState(room, match);
          if (!game.winner) await sleepCancellable(match, Math.min(200, aiPacingMs));
        }

        if (!match.cancelled && game.winner) {
          room.phase = "finished";
          const winLogs = appendMatchLog(match, `对局结束：${game.winner === "red" ? "红方" : "蓝方"}获胜！`, { turn: true });
          broadcastPresentationBatch(room, match, [], winLogs);
          match.stateVersion++;
          broadcastRoomState(room);
        }
      } catch (err) {
        if (err instanceof MatchCancelledError) return;
        console.error(`[mp-room ${room.code}] match loop error:`, err?.stack || err);
        const errLogs = appendMatchLog(match, `对局异常：${err?.message || "内部错误"}`, { turn: true });
        broadcastPresentationBatch(room, match, [], errLogs);
        room.phase = "finished";
        broadcastRoomState(room);
      }
    }

    void runLoop();
  }

  async function finalizeDraftIfReady(room) {
    const draft = room.draft;
    if (!draft || room.phase !== "draft" || draft.finalizing) return;
    const allHumansPicked = draft.seats.every(s => s.isAi || Boolean(s.pickedHeroId));
    if (!allHumansPicked) return;
    draft.finalizing = true;
    try {
      const pools = draft.seats.map(s => s.poolHeroIds.map(id => heroCatalog.get(id)));
      const humanSeats = draft.seats.filter(s => !s.isAi).map(s => s.seat);
      let aiChoices = null;
      if (humanSeats.length < 6 && v36ServerAi) {
        aiChoices = await v36ServerAi.requestNormalDraftPick({
          teams: draft.teams,
          layoutId: draft.layoutId,
          pools,
          humanSeats,
        });
      }
      if (room.phase !== "draft" || room.draft !== draft) return;
      const pickedIds = new Set();
      const heroIds = Array(6).fill(null);
      for (const s of draft.seats) {
        if (!s.isAi) {
          heroIds[s.seat] = s.pickedHeroId;
          pickedIds.add(s.pickedHeroId);
        }
      }
      for (const s of draft.seats) {
        if (!s.isAi) continue;
        const preferred = aiChoices?.[s.seat] ?? aiChoices?.[String(s.seat)] ?? null;
        const validPref = preferred && !pickedIds.has(preferred) && s.poolHeroIds.includes(preferred);
        const chosen = validPref
          ? preferred
          : pickAiHeroForSeat({ pool: pools[s.seat], pickedIds }, rng);
        s.pickedHeroId = chosen;
        heroIds[s.seat] = chosen;
        pickedIds.add(chosen);
      }
      startMatch(room, heroIds);
    } catch (err) {
      draft.finalizing = false;
      console.error(`[mp-room ${room.code}] draft finalization error:`, err);
      throw err;
    }
  }

  function removeMemberFromLobby(room, member) {
    const sockets = room.sseClients.get(member.id);
    if (sockets) {
      for (const res of [...sockets]) { try { res.end(); } catch {} }
      room.sseClients.delete(member.id);
    }
    room.members = room.members.filter(m => m.id !== member.id);
    if (!room.members.length) {
      cancelMatch(room);
      rooms.delete(room.code);
      return;
    }
    if (room.hostMemberId === member.id) {
      room.hostMemberId = room.members[0].id;
      room.members[0].ready = true;
    }
    broadcastRoomState(room);
  }

  const heartbeatTimer = setInterval(() => {
    for (const room of rooms.values()) {
      for (const sockets of room.sseClients.values()) {
        for (const res of [...sockets]) {
          try {
            if (res.writableEnded || res.destroyed) sockets.delete(res);
            else res.write(": ping\n\n");
          } catch {
            sockets.delete(res);
          }
        }
      }
    }
  }, SSE_HEARTBEAT_MS);
  heartbeatTimer.unref?.();

  const sweepTimer = setInterval(() => {
    const now = Date.now();
    for (const [code, room] of rooms.entries()) {
      const anyConnected = room.members.some(m => m.connected);
      const age = now - room.updatedAt;
      if ((!room.members.length && age > EMPTY_ROOM_TTL_MS) || (!anyConnected && age > IDLE_ROOM_TTL_MS)) {
        cancelMatch(room);
        for (const sockets of room.sseClients.values()) {
          for (const res of [...sockets]) { try { res.end(); } catch {} }
        }
        room.sseClients.clear();
        rooms.delete(code);
      }
    }
  }, ROOM_SWEEP_MS);
  sweepTimer.unref?.();

  function shutdown() {
    clearInterval(heartbeatTimer);
    clearInterval(sweepTimer);
    for (const room of rooms.values()) {
      cancelMatch(room);
      for (const sockets of room.sseClients.values()) {
        for (const res of [...sockets]) { try { res.end(); } catch {} }
      }
      room.sseClients.clear();
    }
    rooms.clear();
  }

  async function handleRequest(request, response, pathname) {
    if (!pathname.startsWith("/api/mp")) return false;
    const urlObj = new URL(request.url, "http://localhost");

    // GET /api/mp/rooms — list joinable / active rooms
    if (pathname === "/api/mp/rooms" && request.method === "GET") {
      const list = [...rooms.values()]
        .sort((a, b) => b.createdAt - a.createdAt)
        .map(room => {
          const host = room.members.find(m => m.id === room.hostMemberId) ?? room.members[0];
          return {
            code: room.code,
            phase: room.phase,
            campMode: room.campMode,
            poolSize: room.poolSize,
            playerCount: room.members.length,
            maxPlayers: MAX_ROOM_PLAYERS,
            hostName: host?.name ?? "房主",
            hostAvatarHeroId: host?.avatarHeroId ?? defaultAvatarHeroId,
            hostAvatarPortrait: host?.avatarPortrait ?? heroCatalog.get(defaultAvatarHeroId)?.portrait,
            createdAt: room.createdAt,
          };
        });
      sendJson(response, 200, {
        rooms: list,
        defaultPoolSize: DEFAULT_DRAFT_POOL_SIZE,
        minPoolSize: MIN_DRAFT_POOL_SIZE,
        maxPoolSize: MAX_DRAFT_POOL_SIZE,
        v36Available: Boolean(v36ServerAi?.available),
      });
      return true;
    }

    // POST /api/mp/rooms — create a new multiplayer room
    if (pathname === "/api/mp/rooms" && request.method === "POST") {
      const body = await readJsonBody(request);
      const profile = sanitizeProfile(body.profile ?? body, "房主");
      const campMode = VALID_CAMP_MODES.has(body.campMode) ? body.campMode : "manual";
      const poolSize = clampDraftPoolSize(body.poolSize ?? DEFAULT_DRAFT_POOL_SIZE);
      const aiSearchMode = VALID_SEARCH_MODES.has(body.aiSearchMode)
        ? body.aiSearchMode
        : (v36ServerAi?.defaultSearchMode ?? "search");
      const code = randomRoomCode(rooms);
      const token = randomBytes(24).toString("hex");
      const memberId = randomBytes(6).toString("hex");
      const member = {
        id: memberId,
        tokenHash: sha256(token),
        ...profile,
        team: "red",
        ready: true,
        connected: false,
        lastSeenAt: Date.now(),
        seat: null,
        aiTakeover: false,
      };
      const room = {
        code,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        phase: "lobby",
        hostMemberId: memberId,
        campMode,
        poolSize,
        aiSearchMode,
        members: [member],
        draft: null,
        match: null,
        sseClients: new Map(),
      };
      rooms.set(code, room);
      sendJson(response, 201, {
        code,
        token,
        memberId,
        room: serializeRoomForMember(room, member),
      });
      return true;
    }

    const matchRoute = /^\/api\/mp\/rooms\/([A-Za-z0-9]{4,12})(?:\/([a-z0-9/-]+))?$/.exec(pathname);
    if (!matchRoute) fail(404, "无效的联机接口路径");
    const [, rawCode, subPath = ""] = matchRoute;
    const room = getRoomOrThrow(rawCode);

    // POST /api/mp/rooms/:code/join — join room or reconnect with existing token
    if (subPath === "join" && request.method === "POST") {
      const body = await readJsonBody(request);
      const existingToken = body.token || extractToken(request, urlObj);
      if (existingToken) {
        const hash = sha256(existingToken);
        const existing = room.members.find(m => m.tokenHash === hash);
        if (existing) {
          if (body.profile && room.phase === "lobby") {
            Object.assign(existing, sanitizeProfile(body.profile, existing.name));
          }
          existing.lastSeenAt = Date.now();
          existing.aiTakeover = false;
          broadcastRoomState(room);
          sendJson(response, 200, {
            code: room.code,
            token: existingToken,
            memberId: existing.id,
            reconnected: true,
            room: serializeRoomForMember(room, existing),
          });
          return true;
        }
      }
      if (room.phase !== "lobby") fail(409, "房间已开始对局，无法中途加入");
      if (room.members.length >= MAX_ROOM_PLAYERS) fail(409, "房间人数已满（6/6）");
      const profile = sanitizeProfile(body.profile ?? body, `玩家${room.members.length + 1}`);
      const token = randomBytes(24).toString("hex");
      const memberId = randomBytes(6).toString("hex");
      const member = {
        id: memberId,
        tokenHash: sha256(token),
        ...profile,
        team: pickDefaultTeam(room),
        ready: false,
        connected: false,
        lastSeenAt: Date.now(),
        seat: null,
        aiTakeover: false,
      };
      room.members.push(member);
      broadcastRoomState(room);
      sendJson(response, 200, {
        code: room.code,
        token,
        memberId,
        reconnected: false,
        room: serializeRoomForMember(room, member),
      });
      return true;
    }

    // All subsequent room routes require a valid member token.
    const token = extractToken(request, urlObj);
    const member = authenticateMember(room, token);

    // GET /api/mp/rooms/:code — snapshot fetch
    if (subPath === "" && request.method === "GET") {
      sendJson(response, 200, { room: serializeRoomForMember(room, member) });
      return true;
    }

    // GET /api/mp/rooms/:code/events — SSE stream
    if (subPath === "events" && request.method === "GET") {
      response.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "Connection": "keep-alive",
        "X-Accel-Buffering": "no",
      });
      response.write(": connected\n\n");
      let sockets = room.sseClients.get(member.id);
      if (!sockets) {
        sockets = new Set();
        room.sseClients.set(member.id, sockets);
      }
      sockets.add(response);
      const wasDisconnected = !member.connected;
      member.connected = true;
      member.lastSeenAt = Date.now();
      if (member.aiTakeover) {
        member.aiTakeover = false;
      }
      writeSse(response, "room_state", serializeRoomForMember(room, member));
      if (wasDisconnected) broadcastRoomState(room);

      const onClose = () => {
        sockets.delete(response);
        if (sockets.size === 0) {
          member.connected = false;
          member.lastSeenAt = Date.now();
          if (rooms.has(room.code)) broadcastRoomState(room);
        }
      };
      request.on("close", onClose);
      request.on("aborted", onClose);
      return true;
    }

    // POST /api/mp/rooms/:code/profile — update avatar / name
    if (subPath === "profile" && request.method === "POST") {
      if (room.phase !== "lobby") fail(409, "对局开始后不可修改房间头像与名字");
      const body = await readJsonBody(request);
      Object.assign(member, sanitizeProfile(body, member.name));
      broadcastRoomState(room);
      sendJson(response, 200, { room: serializeRoomForMember(room, member) });
      return true;
    }

    // POST /api/mp/rooms/:code/settings — host updates campMode, poolSize, aiSearchMode
    if (subPath === "settings" && request.method === "POST") {
      if (room.hostMemberId !== member.id) fail(403, "只有房主可以修改房间设置");
      if (room.phase !== "lobby") fail(409, "当前阶段不可修改房间设置");
      const body = await readJsonBody(request);
      if (body.campMode != null) {
        if (!VALID_CAMP_MODES.has(body.campMode)) fail(400, "无效的阵营模式");
        room.campMode = body.campMode;
        if (room.campMode === "manual") rebalanceTeamsForManual(room);
      }
      if (body.poolSize != null) {
        room.poolSize = clampDraftPoolSize(body.poolSize);
      }
      if (body.aiSearchMode != null && VALID_SEARCH_MODES.has(body.aiSearchMode)) {
        room.aiSearchMode = body.aiSearchMode;
      }
      broadcastRoomState(room);
      sendJson(response, 200, { room: serializeRoomForMember(room, member) });
      return true;
    }

    // POST /api/mp/rooms/:code/team — manual camp switch
    if (subPath === "team" && request.method === "POST") {
      if (room.phase !== "lobby") fail(409, "对局开始后不可切换阵营");
      if (room.campMode !== "manual") fail(409, "当前为随机阵营模式，无需手动选阵营");
      const body = await readJsonBody(request);
      const team = body.team;
      if (team !== "red" && team !== "blue") fail(400, "阵营必须是红方或蓝方");
      if (member.team !== team) {
        const count = room.members.filter(m => m.team === team).length;
        if (count >= MAX_TEAM_PLAYERS) fail(409, `${team === "red" ? "红方" : "蓝方"}已满 3 人`);
        member.team = team;
        if (member.id !== room.hostMemberId) member.ready = false;
      }
      broadcastRoomState(room);
      sendJson(response, 200, { room: serializeRoomForMember(room, member) });
      return true;
    }

    // POST /api/mp/rooms/:code/ready — toggle ready
    if (subPath === "ready" && request.method === "POST") {
      if (room.phase !== "lobby") fail(409, "当前不在等待房间阶段");
      const body = await readJsonBody(request);
      if (member.id !== room.hostMemberId) {
        member.ready = body.ready != null ? Boolean(body.ready) : !member.ready;
      }
      broadcastRoomState(room);
      sendJson(response, 200, { room: serializeRoomForMember(room, member) });
      return true;
    }

    // POST /api/mp/rooms/:code/kick — host removes another member in lobby
    if (subPath === "kick" && request.method === "POST") {
      if (room.hostMemberId !== member.id) fail(403, "只有房主可以移出成员");
      if (room.phase !== "lobby") fail(409, "对局进行中不可移出成员");
      const body = await readJsonBody(request);
      const target = room.members.find(m => m.id === body.memberId && m.id !== member.id);
      if (!target) fail(404, "未找到该成员");
      sendToastToMember(room, target.id, "你已被房主移出房间");
      removeMemberFromLobby(room, target);
      sendJson(response, 200, { room: serializeRoomForMember(room, member) });
      return true;
    }

    // POST /api/mp/rooms/:code/leave — leave room
    if (subPath === "leave" && request.method === "POST") {
      if (room.phase === "lobby" || room.phase === "finished") {
        removeMemberFromLobby(room, member);
        sendJson(response, 200, { ok: true });
        return true;
      }
      // During draft or playing: turn seat over to AI so match never deadlocks.
      member.aiTakeover = true;
      member.connected = false;
      const sockets = room.sseClients.get(member.id);
      if (sockets) {
        for (const res of [...sockets]) { try { res.end(); } catch {} }
        room.sseClients.delete(member.id);
      }
      if (room.phase === "draft" && room.draft && member.seat != null) {
        const seatInfo = room.draft.seats[member.seat];
        if (seatInfo && !seatInfo.pickedHeroId) {
          seatInfo.isAi = true;
          await finalizeDraftIfReady(room);
        }
      } else if (room.phase === "playing" && member.seat != null) {
        triggerAiTakeoverIfPending(room, member.seat);
      }
      broadcastRoomState(room);
      sendJson(response, 200, { ok: true });
      return true;
    }

    // POST /api/mp/rooms/:code/ai-takeover — host toggles AI takeover for a member mid-match
    if (subPath === "ai-takeover" && request.method === "POST") {
      if (room.hostMemberId !== member.id) fail(403, "只有房主可以设置 AI 托管");
      if (room.phase !== "playing" && room.phase !== "draft") fail(409, "当前不在对局中");
      const body = await readJsonBody(request);
      const target = room.members.find(m => m.id === body.memberId);
      if (!target || target.seat == null) fail(404, "未找到目标玩家");
      target.aiTakeover = body.enabled != null ? Boolean(body.enabled) : !target.aiTakeover;
      if (target.aiTakeover) {
        if (room.phase === "draft" && room.draft) {
          const seatInfo = room.draft.seats[target.seat];
          if (seatInfo && !seatInfo.pickedHeroId) {
            seatInfo.isAi = true;
            await finalizeDraftIfReady(room);
          }
        } else {
          triggerAiTakeoverIfPending(room, target.seat);
        }
      }
      broadcastRoomState(room);
      sendJson(response, 200, { room: serializeRoomForMember(room, member) });
      return true;
    }

    // POST /api/mp/rooms/:code/start — host starts draft phase
    if (subPath === "start" && request.method === "POST") {
      if (room.hostMemberId !== member.id) fail(403, "只有房主可以开始对局");
      if (room.phase !== "lobby") fail(409, "房间已经开始");
      const unready = room.members.filter(m => m.id !== room.hostMemberId && !m.ready);
      if (unready.length) fail(409, `还有 ${unready.length} 名玩家未准备：${unready.map(m => m.name).join("、")}`);
      if (room.campMode === "manual") {
        const redCount = room.members.filter(m => m.team === "red").length;
        const blueCount = room.members.filter(m => m.team === "blue").length;
        if (redCount > MAX_TEAM_PLAYERS || blueCount > MAX_TEAM_PLAYERS) {
          fail(409, "每方阵营最多 3 名玩家");
        }
      }

      const assigned = assignRoomSeats({
        members: room.members,
        campMode: room.campMode,
        seatLayouts: SEAT_LAYOUTS,
        rng,
      });
      const { poolSize, pools } = dealDraftPools(availableHeroes, room.poolSize, rng);
      for (let seat = 0; seat < 6; seat++) {
        assigned.seats[seat].poolHeroIds = pools[seat].map(h => h.id);
      }
      for (const m of room.members) {
        const seatInfo = assigned.seats.find(s => s.memberId === m.id);
        m.seat = seatInfo ? seatInfo.seat : null;
        m.aiTakeover = false;
      }

      room.draft = {
        ...assigned,
        poolSize,
        seed: Date.now() ^ Math.floor(rng() * 0xffffffff),
        startedAt: Date.now(),
        finalizing: false,
      };
      room.phase = "draft";
      broadcastRoomState(room);
      sendJson(response, 200, { room: serializeRoomForMember(room, member) });
      return true;
    }

    // POST /api/mp/rooms/:code/draft/pick — lock hero during simultaneous draft
    if (subPath === "draft/pick" && request.method === "POST") {
      if (room.phase !== "draft" || !room.draft) fail(409, "当前不在选将阶段");
      if (member.seat == null) fail(403, "你不在当前对局席位中");
      const body = await readJsonBody(request);
      const heroId = body.heroId;
      const seatInfo = room.draft.seats[member.seat];
      if (!seatInfo || !seatInfo.poolHeroIds.includes(heroId)) {
        fail(400, "所选角色不在你的候选池内");
      }
      if (seatInfo.pickedHeroId && room.draft.finalizing) {
        fail(409, "所有玩家已完成锁将，正在进入对局");
      }
      seatInfo.pickedHeroId = heroId;
      broadcastRoomState(room);
      await finalizeDraftIfReady(room);
      sendJson(response, 200, { room: serializeRoomForMember(room, member) });
      return true;
    }

    // POST /api/mp/rooms/:code/action — submit main turn action
    if (subPath === "action" && request.method === "POST") {
      if (room.phase !== "playing" || !room.match) fail(409, "当前不在对局中");
      const pending = room.match.pendingDecision;
      if (!pending || pending.kind !== "action") fail(409, "当前不处于行动阶段");
      if (pending.seat !== member.seat) fail(403, "当前不是你的行动回合");
      const body = await readJsonBody(request);
      if (body.decisionId && body.decisionId !== pending.id) fail(409, "决策已过期，请刷新最新状态");
      const validated = pending.validate(body);
      room.match.pendingDecision = null;
      pending.resolve(validated);
      sendJson(response, 200, { ok: true });
      return true;
    }

    // POST /api/mp/rooms/:code/decision — submit combat response / overflow / activation / skill decision
    if (subPath === "decision" && request.method === "POST") {
      if (room.phase !== "playing" || !room.match) fail(409, "当前不在对局中");
      const pending = room.match.pendingDecision;
      if (!pending || pending.kind === "action") fail(409, "当前没有待提交的决策");
      if (pending.seat !== member.seat) fail(403, "该决策不属于你的席位");
      const body = await readJsonBody(request);
      if (body.decisionId && body.decisionId !== pending.id) fail(409, "决策已过期，请等待最新状态");
      const validated = pending.validate(body);
      room.match.pendingDecision = null;
      pending.resolve(validated);
      sendJson(response, 200, { ok: true });
      return true;
    }

    // POST /api/mp/rooms/:code/sort-hand — sort viewer's own hand on server
    if (subPath === "sort-hand" && request.method === "POST") {
      if (room.phase !== "playing" || !room.match?.game || member.seat == null) fail(409, "当前不在对局中");
      const player = room.match.game.player(member.seat);
      player.hand.sort(compareHandCards);
      room.match.stateVersion++;
      // Only send updated state to this member (sorting hand is private!).
      const sockets = room.sseClients.get(member.id);
      if (sockets?.size) {
        const payload = buildMatchPayloadForViewer(room, room.match, member.seat);
        for (const res of [...sockets]) {
          if (!writeSse(res, "match_state", payload)) sockets.delete(res);
        }
      }
      sendJson(response, 200, { ok: true });
      return true;
    }

    // POST /api/mp/rooms/:code/rematch — return finished room to lobby keeping players & settings
    if (subPath === "rematch" && request.method === "POST") {
      if (room.phase !== "finished") fail(409, "对局尚未结束");
      cancelMatch(room);
      room.match = null;
      room.draft = null;
      room.phase = "lobby";
      for (const m of room.members) {
        m.seat = null;
        m.aiTakeover = false;
        m.ready = m.id === room.hostMemberId;
      }
      broadcastRoomState(room);
      sendJson(response, 200, { room: serializeRoomForMember(room, member) });
      return true;
    }

    fail(404, "不支持的联机接口");
  }

  return {
    handleRequest,
    shutdown,
    rooms,
    heroCatalog,
    getRoomCount: () => rooms.size,
  };
}

import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { assignRoomSeats, createMultiplayerService } from "../multiplayer/room-store.mjs";
import { sanitizeGameState, sanitizePresentationEvent } from "../multiplayer/sanitize.mjs";
import { SEAT_LAYOUTS, Game } from "../src/engine.js";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));

function makeSeededRng(seed = 123456) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

async function startTestMpServer({ aiPacingMs = 0, rng = makeSeededRng(20261219) } = {}) {
  const service = await createMultiplayerService({
    sourceRoot: projectRoot,
    modelBaseUrl: "",
    modelIdentity: null,
    aiPacingMs,
    rng,
  });
  const server = createServer(async (req, res) => {
    try {
      const pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
      if (await service.handleRequest(req, res, pathname)) return;
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Not found" }));
    } catch (err) {
      const status = err.status || 500;
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: err.message || "Error" }));
    }
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    service,
    async close() {
      service.shutdown();
      await new Promise(resolve => server.close(resolve));
    },
  };
}

async function api(baseUrl, path, { method = "GET", token = "", body = null } = {}) {
  const headers = {};
  if (body != null) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    ...(body != null ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, ok: res.ok, data };
}

test("assignRoomSeats preserves manual camps and randomizes seat order within each camp", () => {
  const rng = makeSeededRng(42);
  const members = [
    { id: "r1", name: "红甲", avatarHeroId: "berserker", avatarPortrait: "berserker", team: "red" },
    { id: "r2", name: "红乙", avatarHeroId: "priest", avatarPortrait: "priest", team: "red" },
    { id: "b1", name: "蓝甲", avatarHeroId: "marksman", avatarPortrait: "marksman", team: "blue" },
    { id: "b2", name: "蓝乙", avatarHeroId: "sealer", avatarPortrait: "sealer", team: "blue" },
  ];

  const r1RelativeOrders = new Set();
  const b1RelativeOrders = new Set();
  const layoutsSeen = new Set();

  for (let i = 0; i < 60; i++) {
    const res = assignRoomSeats({ members, campMode: "manual", seatLayouts: SEAT_LAYOUTS, rng });
    layoutsSeen.add(res.layoutId);
    assert.equal(res.seats.length, 6);
    assert.equal(res.seats.filter(s => s.team === "red").length, 3);
    assert.equal(res.seats.filter(s => s.team === "blue").length, 3);

    const seatOf = id => res.seats.find(s => s.memberId === id);
    assert.equal(seatOf("r1").team, "red");
    assert.equal(seatOf("r2").team, "red");
    assert.equal(seatOf("b1").team, "blue");
    assert.equal(seatOf("b2").team, "blue");

    // Track whether r1 lands before/after r2 within red team (proving in-camp shuffling).
    const redSeats = res.seats.filter(s => s.team === "red").map(s => s.memberId);
    const blueSeats = res.seats.filter(s => s.team === "blue").map(s => s.memberId);
    r1RelativeOrders.add(redSeats.indexOf("r1"));
    b1RelativeOrders.add(blueSeats.indexOf("b1"));
  }

  assert.equal(r1RelativeOrders.size, 3, "red member should be shuffled across all 3 red slots");
  assert.equal(b1RelativeOrders.size, 3, "blue member should be shuffled across all 3 blue slots");
  assert.ok(layoutsSeen.size >= 4, "should sample across multiple standard 3v3 seat layouts");
});

test("assignRoomSeats randomizes both camps and seats in random campMode", () => {
  const rng = makeSeededRng(99);
  const members = [
    { id: "p1", name: "玩家一", avatarHeroId: "berserker", avatarPortrait: "berserker", team: "red" },
    { id: "p2", name: "玩家二", avatarHeroId: "priest", avatarPortrait: "priest", team: "red" },
  ];
  const p1Teams = new Set();
  const sameTeamOutcomes = new Set();
  for (let i = 0; i < 80; i++) {
    const res = assignRoomSeats({ members, campMode: "random", seatLayouts: SEAT_LAYOUTS, rng });
    const s1 = res.seats.find(s => s.memberId === "p1");
    const s2 = res.seats.find(s => s.memberId === "p2");
    p1Teams.add(s1.team);
    sameTeamOutcomes.add(s1.team === s2.team);
  }
  assert.deepEqual([...p1Teams].sort(), ["blue", "red"]);
  assert.deepEqual([...sameTeamOutcomes].sort(), [false, true]);
});

test("sanitizeGameState and sanitizePresentationEvent never leak opponent hands, hidden discards, or private hero faces", () => {
  const game = new Game({
    seed: 20261219,
    heroIds: ["heretic", "elderPriest", "berserker", "priest", "marksman", "sealer"],
  }).setup();
  game.player(0).hero.state.prophecyFace = "doom";
  game.player(0).hero.state.revealedFace = null;
  game.player(1).hero.state.dreamFace = "nightmare";
  game.player(1).hero.state.revealedFace = null;

  const p0HandIds = new Set(game.player(0).hand.map(c => c.id));
  const p1HandIds = new Set(game.player(1).hand.map(c => c.id));

  const view0 = sanitizeGameState(game, 0);
  const view1 = sanitizeGameState(game, 1);

  assert.equal(view0.initialConfig.seed, undefined, "seed must never be exposed to clients");
  assert.deepEqual(view0.players[0].hand.map(c => c.id), [...p0HandIds]);
  assert.ok(view0.players[1].hand.every(c => c.hidden === true && c.name === "hidden" && !p1HandIds.has(c.id)));
  assert.equal(view0.players[0].hero.state.prophecyFace, "doom", "owner sees own unrevealed prophecyFace");
  assert.equal(view0.players[1].hero.state.dreamFace, null, "non-owner must NOT see unrevealed dreamFace");

  assert.deepEqual(view1.players[1].hand.map(c => c.id), [...p1HandIds]);
  assert.ok(view1.players[0].hand.every(c => c.hidden === true && c.name === "hidden" && !p0HandIds.has(c.id)));
  assert.equal(view1.players[0].hero.state.prophecyFace, null, "non-owner must NOT see unrevealed prophecyFace");
  assert.equal(view1.players[1].hero.state.dreamFace, "nightmare", "owner sees own unrevealed dreamFace");

  // Presentation event sanitization: enemy draw & hidden discard must be masked.
  game.enablePresentation(() => {});
  game.recordPresentation("draw", {
    playerId: 1,
    cards: game.player(1).hand.map(c => c.toJSON()),
  });
  const rawDraw = game.presentationEvents.at(-1);
  const sanitizedFor0 = sanitizePresentationEvent(rawDraw, 0);
  assert.ok(sanitizedFor0.cards.every(c => c.hidden === true && c.name === "hidden" && !p1HandIds.has(c.id)));
  assert.ok(sanitizedFor0.view.players[1].hand.every(c => c.hidden === true && c.name === "hidden"));
  const sanitizedFor1 = sanitizePresentationEvent(rawDraw, 1);
  assert.deepEqual(sanitizedFor1.cards.map(c => c.id), [...p1HandIds]);

  // Turn-start and turn-end presentation events suppress stale Dream Sword VFX.
  const turnEvent = { sequence: 2, type: "turn", playerId: 0, view: rawDraw.view };
  assert.equal(sanitizePresentationEvent(turnEvent, 0).view._suppressDreamSword, true);
  const endEvent = { sequence: 3, type: "clear", view: rawDraw.view };
  assert.equal(sanitizePresentationEvent(endEvent, 0, { turnEndingPlayerId: 0 }).view._turnEndingPlayerId, 0);
});

test("multiplayer random campMode + interactive human turn action & combat response between two humans", async () => {
  const srv = await startTestMpServer({ aiPacingMs: 0, rng: makeSeededRng(777) });
  try {
    const c = await api(srv.baseUrl, "/api/mp/rooms", {
      method: "POST",
      body: { profile: { name: "一号", avatarHeroId: "berserker" }, campMode: "random", poolSize: 3 },
    });
    const { code, token: t1 } = c.data;
    assert.equal(c.data.room.campMode, "random");
    assert.equal(c.data.room.poolSize, 3);

    // Join 5 more humans for full 6-player PvP room!
    const tokens = [t1];
    for (let i = 2; i <= 6; i++) {
      const j = await api(srv.baseUrl, `/api/mp/rooms/${code}/join`, {
        method: "POST",
        body: { profile: { name: `玩家${i}`, avatarHeroId: "priest" } },
      });
      assert.equal(j.status, 200);
      tokens.push(j.data.token);
      await api(srv.baseUrl, `/api/mp/rooms/${code}/ready`, {
        method: "POST", token: j.data.token, body: { ready: true },
      });
    }

    // 7th player must be rejected (room full 6/6).
    const fullRes = await api(srv.baseUrl, `/api/mp/rooms/${code}/join`, {
      method: "POST",
      body: { profile: { name: "路人甲", avatarHeroId: "sealer" } },
    });
    assert.equal(fullRes.status, 409);

    // Start draft -> all 6 seats are human with 3 disjoint candidates each.
    const started = await api(srv.baseUrl, `/api/mp/rooms/${code}/start`, {
      method: "POST", token: t1,
    });
    assert.equal(started.status, 200);
    const seenHeroes = new Set();
    for (const tok of tokens) {
      const rv = (await api(srv.baseUrl, `/api/mp/rooms/${code}`, { token: tok })).data.room;
      assert.equal(rv.draft.myPoolHeroIds.length, 3);
      for (const hid of rv.draft.myPoolHeroIds) {
        assert.ok(!seenHeroes.has(hid), `duplicate hero ${hid} across draft pools`);
        seenHeroes.add(hid);
      }
      await api(srv.baseUrl, `/api/mp/rooms/${code}/draft/pick`, {
        method: "POST", token: tok, body: { heroId: rv.draft.myPoolHeroIds[0] },
      });
    }

    // Locate seat 0 owner token and play through turn 1 (decline activation if prompted, then execute purchase or attack).
    let seatTokens = new Map();
    for (const tok of tokens) {
      const rv = (await api(srv.baseUrl, `/api/mp/rooms/${code}`, { token: tok })).data.room;
      assert.equal(rv.phase, "playing");
      seatTokens.set(rv.me.seat, tok);
    }
    assert.equal(seatTokens.size, 6);

    // Drive up to 12 interactive decisions across the 6 humans cleanly!
    let decisionsHandled = 0;
    for (let step = 0; step < 30 && decisionsHandled < 6; step++) {
      let acted = false;
      for (const [seat, tok] of seatTokens.entries()) {
        const rv = (await api(srv.baseUrl, `/api/mp/rooms/${code}`, { token: tok })).data.room;
        if (rv.phase === "finished") { decisionsHandled = 6; acted = true; break; }
        const pending = rv.match?.pendingDecision;
        if (!pending) continue;
        if (pending.kind === "turnActivation") {
          const opt = pending.prompt.canDecline ? null : pending.prompt.options.find(o => !o.disabled)?.id;
          const res = await api(srv.baseUrl, `/api/mp/rooms/${code}/decision`, {
            method: "POST", token: tok, body: { decisionId: pending.id, value: opt },
          });
          assert.equal(res.status, 200);
          decisionsHandled++; acted = true; break;
        }
        if (pending.kind === "action") {
          const state = rv.match.state;
          const me = state.players[seat];
          const atkCard = me.hand.find(card => card.type === "attack");
          const enemy = state.players.find(p => p.team !== me.team);
          const action = atkCard && enemy
            ? { type: "play", cardId: atkCard.id, targetId: enemy.id }
            : state.turnCapabilities?.canDrawSpecial
              ? { type: "purchase" }
              : { type: "pass" };
          const res = await api(srv.baseUrl, `/api/mp/rooms/${code}/action`, {
            method: "POST", token: tok, body: { decisionId: pending.id, action },
          });
          assert.equal(res.status, 200);
          decisionsHandled++; acted = true; break;
        }
        if (pending.kind === "response") {
          const res = await api(srv.baseUrl, `/api/mp/rooms/${code}/decision`, {
            method: "POST", token: tok, body: { decisionId: pending.id, decline: true },
          });
          assert.equal(res.status, 200);
          decisionsHandled++; acted = true; break;
        }
        if (pending.kind === "overflow") {
          const hand = rv.match.state.players[seat].hand;
          const cardIds = hand.slice(0, pending.count).map(card => card.id);
          const res = await api(srv.baseUrl, `/api/mp/rooms/${code}/decision`, {
            method: "POST", token: tok, body: { decisionId: pending.id, cardIds },
          });
          assert.equal(res.status, 200);
          decisionsHandled++; acted = true; break;
        }
        if (pending.kind === "choice" && Array.isArray(pending.choices) && pending.choices.length) {
          const res = await api(srv.baseUrl, `/api/mp/rooms/${code}/decision`, {
            method: "POST", token: tok, body: { decisionId: pending.id, value: pending.choices[0].value },
          });
          assert.equal(res.status, 200);
          decisionsHandled++; acted = true; break;
        }
        if (pending.kind === "weakness") {
          const res = await api(srv.baseUrl, `/api/mp/rooms/${code}/decision`, {
            method: "POST", token: tok, body: { decisionId: pending.id, value: "skip" },
          });
          assert.equal(res.status, 200);
          decisionsHandled++; acted = true; break;
        }
      }
      if (!acted) await new Promise(r => setTimeout(r, 20));
    }
    assert.ok(decisionsHandled >= 4, `expected at least 4 human decisions processed, got ${decisionsHandled}`);
  } finally {
    await srv.close();
  }
});

test("full multiplayer HTTP + SSE lifecycle: create, profile, manual/random camp, 3-10 draft pools, play, AI takeover & rematch", async () => {
  const srv = await startTestMpServer({ aiPacingMs: 0 });
  try {
    // 1. Create room with custom name & hero avatar; default campMode must be manual.
    const created = await api(srv.baseUrl, "/api/mp/rooms", {
      method: "POST",
      body: { profile: { name: "房主星杯", avatarHeroId: "windSwordmaster" }, poolSize: 10 },
    });
    assert.equal(created.status, 201);
    const { code, token: hostToken, memberId: hostId, room: r0 } = created.data;
    assert.equal(r0.campMode, "manual");
    assert.equal(r0.poolSize, 10);
    assert.equal(r0.members[0].name, "房主星杯");
    assert.equal(r0.members[0].avatarHeroId, "windSwordmaster");

    // 2. Second player joins with custom name & hero avatar.
    const joined = await api(srv.baseUrl, `/api/mp/rooms/${code}/join`, {
      method: "POST",
      body: { profile: { name: "好友小蓝", avatarHeroId: "priest" } },
    });
    assert.equal(joined.status, 200);
    const { token: guestToken, memberId: guestId, room: r1 } = joined.data;
    assert.equal(r1.members.length, 2);
    assert.equal(r1.members[1].team, "blue");

    // 3. Guest updates profile & tries host-only settings (must fail 403).
    const profRes = await api(srv.baseUrl, `/api/mp/rooms/${code}/profile`, {
      method: "POST",
      token: guestToken,
      body: { name: "好友改名", avatarHeroId: "marksman" },
    });
    assert.equal(profRes.status, 200);
    assert.equal(profRes.data.room.members[1].name, "好友改名");
    assert.equal(profRes.data.room.members[1].avatarHeroId, "marksman");

    const forbidden = await api(srv.baseUrl, `/api/mp/rooms/${code}/settings`, {
      method: "POST",
      token: guestToken,
      body: { campMode: "random" },
    });
    assert.equal(forbidden.status, 403);

    // 4. Host tests clamping poolSize (2 -> 3, 12 -> 10, then 7) and manual team switch.
    const clampLow = await api(srv.baseUrl, `/api/mp/rooms/${code}/settings`, {
      method: "POST", token: hostToken, body: { poolSize: 2 },
    });
    assert.equal(clampLow.data.room.poolSize, 3);
    const clampHigh = await api(srv.baseUrl, `/api/mp/rooms/${code}/settings`, {
      method: "POST", token: hostToken, body: { poolSize: 12 },
    });
    assert.equal(clampHigh.data.room.poolSize, 10);

    // Guest switches to red team (joining host on red).
    const teamRes = await api(srv.baseUrl, `/api/mp/rooms/${code}/team`, {
      method: "POST", token: guestToken, body: { team: "red" },
    });
    assert.equal(teamRes.status, 200);
    assert.equal(teamRes.data.room.members[1].team, "red");

    // 5. Cannot start before guest is ready.
    const notReady = await api(srv.baseUrl, `/api/mp/rooms/${code}/start`, {
      method: "POST", token: hostToken,
    });
    assert.equal(notReady.status, 409);

    await api(srv.baseUrl, `/api/mp/rooms/${code}/ready`, {
      method: "POST", token: guestToken, body: { ready: true },
    });

    // 6. Start draft (manual mode, poolSize 10). Both humans must land on RED seats with 10 disjoint heroes!
    const started = await api(srv.baseUrl, `/api/mp/rooms/${code}/start`, {
      method: "POST", token: hostToken,
    });
    assert.equal(started.status, 200);
    const hostDraft = started.data.room.draft;
    assert.equal(started.data.room.phase, "draft");
    assert.equal(hostDraft.myPoolHeroIds.length, 10);
    assert.equal(hostDraft.teams[hostDraft.mySeat], "red");

    const guestView = (await api(srv.baseUrl, `/api/mp/rooms/${code}`, { token: guestToken })).data.room;
    const guestDraft = guestView.draft;
    assert.equal(guestDraft.myPoolHeroIds.length, 10);
    assert.equal(guestDraft.teams[guestDraft.mySeat], "red");
    assert.notEqual(guestDraft.mySeat, hostDraft.mySeat);
    // Disjoint candidate pools between seats.
    const overlap = hostDraft.myPoolHeroIds.filter(id => guestDraft.myPoolHeroIds.includes(id));
    assert.equal(overlap.length, 0);

    // 7. Connect live SSE stream for host before finishing draft to verify real-time events.
    const sseController = new AbortController();
    const sseRes = await fetch(`${srv.baseUrl}/api/mp/rooms/${code}/events?token=${hostToken}`, {
      signal: sseController.signal,
    });
    assert.equal(sseRes.status, 200);
    assert.match(sseRes.headers.get("content-type"), /text\/event-stream/);
    const sseReader = sseRes.body.getReader();
    const firstChunk = await sseReader.read();
    const firstText = new TextDecoder().decode(firstChunk.value);
    assert.match(firstText, /event: room_state/);

    // 8. Both humans pick a hero from their respective 10-hero pools.
    const pick1 = await api(srv.baseUrl, `/api/mp/rooms/${code}/draft/pick`, {
      method: "POST", token: hostToken, body: { heroId: hostDraft.myPoolHeroIds[0] },
    });
    assert.equal(pick1.status, 200);
    assert.equal(pick1.data.room.phase, "draft");

    const pick2 = await api(srv.baseUrl, `/api/mp/rooms/${code}/draft/pick`, {
      method: "POST", token: guestToken, body: { heroId: guestDraft.myPoolHeroIds[0] },
    });
    assert.equal(pick2.status, 200);
    assert.equal(pick2.data.room.phase, "playing");

    // 9. Verify hidden-hand isolation in live playing match!
    const hostMatch = (await api(srv.baseUrl, `/api/mp/rooms/${code}`, { token: hostToken })).data.room.match;
    const guestMatch = (await api(srv.baseUrl, `/api/mp/rooms/${code}`, { token: guestToken })).data.room.match;
    assert.ok(hostMatch?.state);
    assert.ok(guestMatch?.state);
    const guestRealHandIds = new Set(guestMatch.state.players[guestDraft.mySeat].hand.map(c => c.id));
    assert.ok(guestRealHandIds.size >= 1);
    const hostSeesGuestHand = hostMatch.state.players[guestDraft.mySeat].hand;
    assert.ok(hostSeesGuestHand.every(c => c.hidden === true && !guestRealHandIds.has(c.id)));

    // 10. Sort hand on server succeeds.
    const sortRes = await api(srv.baseUrl, `/api/mp/rooms/${code}/sort-hand`, {
      method: "POST", token: hostToken,
    });
    assert.equal(sortRes.status, 200);

    // 11. Reconnect with existing token returns same memberId & live match state.
    const reconn = await api(srv.baseUrl, `/api/mp/rooms/${code}/join`, {
      method: "POST",
      body: { token: guestToken },
    });
    assert.equal(reconn.status, 200);
    assert.equal(reconn.data.reconnected, true);
    assert.equal(reconn.data.memberId, guestId);

    // 12. Enable AI takeover for both humans so the match finishes cleanly and test rematch!
    await api(srv.baseUrl, `/api/mp/rooms/${code}/ai-takeover`, {
      method: "POST", token: hostToken, body: { memberId: guestId, enabled: true },
    });
    await api(srv.baseUrl, `/api/mp/rooms/${code}/ai-takeover`, {
      method: "POST", token: hostToken, body: { memberId: hostId, enabled: true },
    });

    // Wait briefly for AI-vs-AI match to reach finished state.
    let finalRoom = null;
    for (let i = 0; i < 80; i++) {
      finalRoom = (await api(srv.baseUrl, `/api/mp/rooms/${code}`, { token: hostToken })).data.room;
      if (finalRoom.phase === "finished") break;
      await new Promise(r => setTimeout(r, 50));
    }
    assert.equal(finalRoom.phase, "finished", "AI takeover match should finish cleanly");
    assert.ok(["red", "blue"].includes(finalRoom.match.state.winner));

    // 13. Rematch brings everyone back to lobby keeping names, avatars, campMode & poolSize!
    const rematch = await api(srv.baseUrl, `/api/mp/rooms/${code}/rematch`, {
      method: "POST", token: hostToken,
    });
    assert.equal(rematch.status, 200);
    assert.equal(rematch.data.room.phase, "lobby");
    assert.equal(rematch.data.room.campMode, "manual");
    assert.equal(rematch.data.room.poolSize, 10);
    assert.equal(rematch.data.room.members.length, 2);
    assert.equal(rematch.data.room.members[0].name, "房主星杯");
    assert.equal(rematch.data.room.members[1].name, "好友改名");

    sseController.abort();
  } finally {
    await srv.close();
  }
});

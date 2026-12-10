import test from "node:test";
import assert from "node:assert/strict";
import { Session, Cancelled } from "../web/session.js";
import { PlaybackGate } from "../web/play-mode.js";
import { runAiAction } from "../src/ai.js";
import { Game, Timing } from "../src/engine.js";

test("观战暂停独立于动画，恢复释放检查点，重开取消旧等待", async () => {
  const gate = new PlaybackGate(), session = new Session();
  gate.setPaused(true);
  let advanced = false;
  const waiting = gate.wait(session).then(() => { advanced = true; });
  await Promise.resolve(); assert.equal(advanced, false);
  gate.setPaused(false); await waiting; assert.equal(advanced, true);
  gate.setPaused(true);
  const cancelled = assert.rejects(gate.wait(session), Cancelled);
  session.cancel(); await cancelled; assert.equal(gate.waiters.size, 0);
  await new PlaybackGate().wait(new Session());
});

test("测试重复回合完整经过结束和再次开始，不复制牌或复用额外行动", () => {
  const game = new Game({ seed: 13 }).setup();
  game.startTurn(0);
  assert.throws(() => game.turn.repeatLast(0));
  game.turn.state.attackCount = 3; game.turn.state.usedSkills.swordShadow = true;
  game.turn.addAttackAction({ sourceSkillId: "swordShadow" });
  runAiAction(game, 0); game.endTurn();
  assert.equal(game.current, 1); assert.equal(game.timeline.at(-1).timing, Timing.TURN_END);
  assert.throws(() => game.turn.repeatLast(1));
  const cards = [...game.cards.keys()];
  game.turn.repeatLast(0); assert.equal(game.current, 0);
  assert.throws(() => game.turn.repeatLast(0));
  game.startTurn(0);
  assert.equal(game.turn.state.attackCount, 0); assert.deepEqual(game.turn.state.usedSkills, {});
  assert.deepEqual(game.turn.state.pendingActions, []);
  assert.deepEqual([...game.cards.keys()], cards); game.assertCardLocations();
  runAiAction(game, 0); game.endTurn(); assert.equal(game.current, 1);
});


test("六席阵容必须完整且不重复；开发者跳过与普通回合规则隔离", async () => {
  const { validateRoster } = await import("../web/roster-picker.js");
  const { skipDeveloperAction } = await import("../web/developer-mode.js");
  const { getAvailableHeroes, DEFAULT_HERO_IDS } = await import("../src/hero.js");
  const heroes = getAvailableHeroes();
  assert.deepEqual(validateRoster(DEFAULT_HERO_IDS, heroes), DEFAULT_HERO_IDS);
  for (const roster of [[], [...DEFAULT_HERO_IDS.slice(0,5),""], [...DEFAULT_HERO_IDS.slice(0,5),DEFAULT_HERO_IDS[0]], [...DEFAULT_HERO_IDS.slice(0,5),"unknown"]]) assert.throws(() => validateRoster(roster, heroes));
  const game = new Game({ seed: 13, heroRules:false }).setup();
  game.startTurn(0);
  for (const mode of ["normal", "test", "spectate"]) assert.throws(() => skipDeveloperAction(game, mode));
  assert.throws(() => game.endTurn());
  const hand = game.player(0).hand.map(card => card.id);
  game.turn.addAttackAction({sourceSkillId:"fixture"});
  skipDeveloperAction(game,"developer"); game.endTurn();
  assert.equal(game.current,1); assert.deepEqual(game.player(0).hand.map(card => card.id),hand);
  assert.equal(game.timeline.at(-1).timing,Timing.TURN_END); game.assertCardLocations();
});

test("普通与多控发将逻辑：X在3至10间公平发将、六席互不重复、兼容全部六种二连位次", async () => {
  const {
    SEAT_LAYOUTS, clampDraftPoolSize, dealDraftPools, buildDraftRoster, seatMetaForTeams, teamSeatsForLayout,
  } = await import("../web/draft-logic.js");
  const { getAvailableHeroes } = await import("../src/hero.js");
  const heroes = getAvailableHeroes();
  assert.equal(clampDraftPoolSize(1), 3);
  assert.equal(clampDraftPoolSize(15), 10);
  assert.equal(clampDraftPoolSize("7"), 7);
  assert.equal(clampDraftPoolSize("invalid"), 5);

  for (const x of [3, 5, 10]) {
    const { poolSize, pools } = dealDraftPools(heroes, x);
    assert.equal(poolSize, x);
    assert.equal(pools.length, 6);
    const allIds = pools.flat().map(h => h.id);
    assert.equal(allIds.length, 6 * x);
    assert.equal(new Set(allIds).size, 6 * x);
  }

  for (const layout of SEAT_LAYOUTS) {
    const metas = seatMetaForTeams(layout.teams);
    assert.equal(metas.length, 6);
    const redSeats = teamSeatsForLayout(layout.teams, "red");
    const blueSeats = teamSeatsForLayout(layout.teams, "blue");
    assert.equal(redSeats.length, 3);
    assert.equal(blueSeats.length, 3);

    // Normal mode (random single human seat)
    const { pools } = dealDraftPools(heroes, 6);
    const normalSeat = 2;
    const normalRoster = buildDraftRoster({
      mode: "normal",
      heroes,
      pools,
      teams: layout.teams,
      humanSeats: [normalSeat],
      humanSelections: { [normalSeat]: pools[normalSeat][0].id },
    });
    assert.equal(normalRoster.length, 6);
    assert.equal(new Set(normalRoster).size, 6);
    assert.equal(normalRoster[normalSeat], pools[normalSeat][0].id);
    for (let s = 0; s < 6; s++) assert.ok(pools[s].some(h => h.id === normalRoster[s]));

    // Multi-control mode (3 human seats on blue team)
    const multiSelections = Object.fromEntries(blueSeats.map(s => [s, pools[s][1].id]));
    const multiRoster = buildDraftRoster({
      mode: "multi",
      heroes,
      pools,
      teams: layout.teams,
      humanSeats: blueSeats,
      humanSelections: multiSelections,
    });
    assert.equal(multiRoster.length, 6);
    assert.equal(new Set(multiRoster).size, 6);
    for (const s of blueSeats) assert.equal(multiRoster[s], pools[s][1].id);
    for (const s of redSeats) assert.ok(pools[s].some(h => h.id === multiRoster[s]));
  }
});

test("启动按钮资格判定：无可用启动时可直出，资源满足时显示启动，挑衅与是否启动无关", async () => {
  const { hasEligibleActivation, canDirectOrdinaryAction } = await import("../web/activation-helper.js");

  // 1. 无启动技角色（狂战士、元素师）可跳过启动按钮直接出牌
  const g1 = new Game({ seed: 21, heroIds: ["berserker", "elementalist", "assassin", "beastWarrior", "priest", "brave"] }).setup();
  g1.startTurn(0);
  assert.equal(g1.canActivate(0), true);
  assert.equal(hasEligibleActivation(g1, 0), false);
  assert.equal(canDirectOrdinaryAction(g1, 0), true);

  // 2. 兽灵武士：0 宝石时无可用启动；攒到 1 宝石后可启动（御魂流居合准备）
  const g2 = new Game({ seed: 22, heroIds: ["beastWarrior", "berserker", "assassin", "elementalist", "priest", "brave"] }).setup();
  g2.startTurn(0);
  assert.equal(hasEligibleActivation(g2, 0), false);
  assert.equal(canDirectOrdinaryAction(g2, 0), true);
  g2.player(0).energy.gem = 1;
  assert.equal(hasEligibleActivation(g2, 0), true);
  assert.equal(canDirectOrdinaryAction(g2, 0), false);

  // 3. 暗杀者：0 宝石时不可潜行，1 宝石时可启动潜行
  const g3 = new Game({ seed: 23, heroIds: ["assassin", "berserker", "beastWarrior", "elementalist", "priest", "brave"] }).setup();
  g3.startTurn(0);
  assert.equal(hasEligibleActivation(g3, 0), false);
  assert.equal(canDirectOrdinaryAction(g3, 0), true);
  g3.player(0).energy.gem = 1;
  assert.equal(hasEligibleActivation(g3, 0), true);
  assert.equal(canDirectOrdinaryAction(g3, 0), false);

  // 4. 神官：有水晶但无治疗时不可发动神圣契约；有水晶且有治疗时可启动
  const g4 = new Game({ seed: 24, heroIds: ["priest", "berserker", "beastWarrior", "elementalist", "assassin", "brave"] }).setup();
  g4.startTurn(0);
  g4.player(0).energy.crystal = 1;
  g4.player(0).healing = 0;
  assert.equal(hasEligibleActivation(g4, 0), false);
  assert.equal(canDirectOrdinaryAction(g4, 0), true);
  g4.player(0).healing = 1;
  assert.equal(hasEligibleActivation(g4, 0), true);
  assert.equal(canDirectOrdinaryAction(g4, 0), false);

  // 5. 被勇者挑衅与是否有启动技无关：
  // 5a) 无启动技的狂战士被挑衅且持有攻击牌，选择继续攻击勇者后，仍无启动技（可直接出攻击牌）
  const g5 = new Game({ seed: 25, heroIds: ["berserker", "brave", "assassin", "beastWarrior", "priest", "elementalist"] }).setup();
  const atk = [...g5.cards.values()].find(c => c.type === "attack" && c.location.zone === "deck");
  g5.moveCard(atk.id, { zone: "hand", playerId: 0 }, { animate: false });
  g5.attachCard("provocation-1", 0, { effectId: "provocation", sourcePlayerId: 1, sourceSkillId: "provocation" });
  g5.startTurn(0, { choose: req => (req.skillId === "provocation" ? "attack" : req.defaultValue) });
  assert.equal(g5.turn.state.skipped, false);
  assert.equal(hasEligibleActivation(g5, 0), false);
  assert.equal(canDirectOrdinaryAction(g5, 0), true);

  // 5b) 有启动技的兽灵武士（1 宝石）被挑衅后，依然保留启动按钮，启动后可正常由挑衅跳过
  const g6 = new Game({ seed: 26, heroIds: ["beastWarrior", "brave", "assassin", "berserker", "priest", "elementalist"] }).setup();
  const atk2 = [...g6.cards.values()].find(c => c.type === "attack" && c.location.zone === "deck");
  g6.moveCard(atk2.id, { zone: "hand", playerId: 0 }, { animate: false });
  g6.player(0).energy.gem = 1;
  g6.attachCard("provocation-1", 0, { effectId: "provocation", sourcePlayerId: 1, sourceSkillId: "provocation" });
  g6.startTurn(0, { choose: req => (req.skillId === "provocation" ? "attack" : req.defaultValue) });
  assert.equal(g6.turn.state.skipped, false);
  assert.equal(hasEligibleActivation(g6, 0), true);
  assert.equal(canDirectOrdinaryAction(g6, 0), false);
  g6.activate(0, { choose: req => (req.skillId === "provocation" ? "skip" : req.defaultValue) });
  assert.equal(g6.turn.state.skipped, true);
});

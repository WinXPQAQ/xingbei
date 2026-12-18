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

test("回合开始启动弹框与无法行动禁用判定：无启动不弹，多启动全列，无法行动项置灰并附精确提示", async () => {
  const { getTurnActivationPrompt, ACTIVATION_INABILITY_TOOLTIP } = await import("../web/activation-helper.js");
  const { buildSkillCastConfirmation } = await import("../web/skill-cast.js");

  // 1. 无启动技角色（狂战士）不弹启动框
  const gNo = new Game({ seed: 31, heroIds: ["berserker", "marksman", "sealer", "priest", "guardianAngel", "plagueMage"] }).setup();
  gNo.startTurn(0);
  const pNo = await getTurnActivationPrompt(gNo, 0);
  assert.equal(pNo.shouldPrompt, false);
  assert.equal(pNo.options.length, 0);

  // 2. 审判官仅有2张圣光+1水晶+1裁决（唯一合法普通行动是耗1水晶的神圣鞭笞）：
  // 发动裁决者消耗掉唯一水晶后必然无法行动 -> 照常弹框，但裁决者置灰且附精确提示，不启动可选
  const gInq = new Game({ seed: 32, shuffleDeck: false, heroIds: ["inquisitor", "berserker", "marksman", "sealer", "guardianAngel", "plagueMage"] });
  const lights = gInq.deck.filter(c => c.name === "holyLight").slice(0, 2);
  for (const c of lights) gInq.moveCard(c.id, { zone: "hand", playerId: 0 }, { animate: false });
  for (let i = 1; i < 6; i++) gInq.draw(i, 4, { overflow: "first" });
  gInq.player(0).energy.gem = 0;
  gInq.player(0).energy.crystal = 1;
  gInq.player(0).hero.state.rulings = 1;
  gInq.startTurn(0);
  assert.ok(gInq.legalSkillActions(0).some(e => e.skillId === "divineSpur"), "precondition: divineSpur must be legal before activation");
  const pInq = await getTurnActivationPrompt(gInq, 0);
  assert.equal(pInq.shouldPrompt, true);
  assert.equal(pInq.options.length, 1);
  assert.equal(pInq.options[0].id, "adjudicate");
  assert.equal(pInq.options[0].disabled, true);
  assert.equal(pInq.options[0].blockedReason, ACTIVATION_INABILITY_TOOLTIP);
  assert.equal(pInq.canDecline, true);

  // 给审判官加1张可用攻击牌后，裁决者不再导致无法行动 -> 变为可选
  const atk = gInq.deck.find(c => c.type === "attack");
  gInq.moveCard(atk.id, { zone: "hand", playerId: 0 }, { animate: false });
  const pInqOk = await getTurnActivationPrompt(gInq, 0);
  assert.equal(pInqOk.shouldPrompt, true);
  assert.equal(pInqOk.options[0].disabled, false);
  assert.equal(pInqOk.options[0].blockedReason, null);

  // 2b. 女仆长持2张攻击牌+1宝石：影之穴可用，真·摹影因弃光2张手牌后无行动而置灰并带精确提示
  const gMaid = new Game({ seed: 35, shuffleDeck: false, heroIds: ["headMaid", "berserker", "marksman", "sealer", "guardianAngel", "plagueMage"] });
  const maidAtks = gMaid.deck.filter(c => c.type === "attack").slice(0, 2);
  for (const c of maidAtks) gMaid.moveCard(c.id, { zone: "hand", playerId: 0 }, { animate: false });
  for (let i = 1; i < 6; i++) gMaid.draw(i, 4, { overflow: "first" });
  gMaid.player(0).energy.gem = 1;
  gMaid.player(0).energy.crystal = 0;
  gMaid.player(0).hero.state.threads = 1;
  gMaid.startTurn(0);
  const pMaid = await getTurnActivationPrompt(gMaid, 0);
  assert.equal(pMaid.shouldPrompt, true);
  const shadowHole = pMaid.options.find(o => o.id === "shadowHole");
  const trueShadow = pMaid.options.find(o => o.id === "trueShadow");
  assert.ok(shadowHole && !shadowHole.disabled);
  assert.ok(trueShadow && trueShadow.disabled);
  assert.equal(trueShadow.blockedReason, ACTIVATION_INABILITY_TOOLTIP);

  // 2c. 仲裁者持2张圣光+1宝石+0水晶+0仲裁：唯一普通行动是天平(耗能量)，发动末日审判消耗掉唯一宝石后无法行动 -> 置灰
  const gAdj = new Game({ seed: 36, shuffleDeck: false, heroIds: ["adjudicator", "berserker", "marksman", "sealer", "guardianAngel", "plagueMage"] });
  const adjLights = gAdj.deck.filter(c => c.name === "holyLight").slice(0, 2);
  for (const c of adjLights) gAdj.moveCard(c.id, { zone: "hand", playerId: 0 }, { animate: false });
  for (let i = 1; i < 6; i++) gAdj.draw(i, 4, { overflow: "first" });
  gAdj.player(0).energy.gem = 1;
  gAdj.player(0).energy.crystal = 0;
  gAdj.player(0).hero.state.judgment = 0;
  gAdj.startTurn(0);
  const pAdj = await getTurnActivationPrompt(gAdj, 0);
  assert.equal(pAdj.shouldPrompt, true);
  const ritual = pAdj.options.find(o => o.id === "judgmentRitual");
  assert.ok(ritual && ritual.disabled);
  assert.equal(ritual.blockedReason, ACTIVATION_INABILITY_TOOLTIP);

  // 3. 魔弓同时满足充能与魔眼：弹框同时列出 A启动/B启动，且不启动可选
  const gArcher = new Game({ seed: 33, heroIds: ["magicArcher", "berserker", "marksman", "sealer", "guardianAngel", "plagueMage"] }).setup();
  gArcher.player(0).energy.gem = 1;
  gArcher.startTurn(0);
  const pArcher = await getTurnActivationPrompt(gArcher, 0);
  assert.equal(pArcher.shouldPrompt, true);
  assert.deepEqual(pArcher.options.map(o => o.id), ["charge", "magicEye"]);
  assert.ok(pArcher.options.every(o => !o.disabled));
  assert.equal(pArcher.canDecline, true);

  // 4. 死亡之触及其他主动技确认小字文案校验
  const gPlague = new Game({ seed: 34, shuffleDeck: false, heroIds: ["plagueMage", "berserker", "marksman", "sealer", "guardianAngel", "priest"] });
  const fireCards = gPlague.deck.filter(c => c.element === "fire").slice(0, 3);
  for (const c of fireCards) gPlague.moveCard(c.id, { zone: "hand", playerId: 0 }, { animate: false });
  gPlague.player(0).healing = 4;
  const spec = gPlague.skillActionSpec(0, { skillId: "deathTouch", mode: "fire:3:4" });
  const confirmText = buildSkillCastConfirmation({
    game: gPlague,
    playerId: 0,
    skillId: "deathTouch",
    entryName: "死亡之触",
    spec,
    mode: "fire:3:4",
    selectedCards: fireCards,
    selectedTargetIds: [1],
  });
  assert.equal(confirmText, "消耗 4 治疗，弃 3 张 火 系同系牌，对 蓝一·狂战士 造成 4 点法术伤害，是否确定？");

  const gSage = new Game({ seed: 37, shuffleDeck: false, heroIds: ["sage", "berserker", "marksman", "sealer", "guardianAngel", "priest"] });
  const diffCards = [
    gSage.deck.find(c => c.element === "fire"),
    gSage.deck.find(c => c.element === "water"),
    gSage.deck.find(c => c.element === "wind"),
  ];
  for (const c of diffCards) gSage.moveCard(c.id, { zone: "hand", playerId: 0 }, { animate: false });
  gSage.player(0).energy.gem = 1;
  const sageSpec = gSage.skillActionSpec(0, { skillId: "arcaneCodex" });
  const sageText = buildSkillCastConfirmation({
    game: gSage,
    playerId: 0,
    skillId: "arcaneCodex",
    entryName: "魔道法典",
    spec: sageSpec,
    mode: null,
    selectedCards: diffCards,
    selectedTargetIds: [1],
  });
  assert.equal(sageText, "消耗 1 宝石，弃 3 张不同系牌，对 蓝一·狂战士 造成 2 点法术伤害，是否确定？");
});

test("异教徒末日预言替代伤害摸牌时合并为单次呈现事件，不再先摸1张再摸剩余牌", async () => {
  const g = new Game({
    seed: 38,
    shuffleDeck: false,
    heroIds: ["azureFlameWitch", "heretic", "berserker", "marksman", "sealer", "priest"],
  });
  // 给苍炎魔女2张火牌并激活异教徒末日预言（放3张预言盖牌）
  const fires = g.deck.filter(c => c.element === "fire").slice(0, 2);
  for (const c of fires) g.moveCard(c.id, { zone: "hand", playerId: 0 }, { animate: false });
  const heretic = g.player(1);
  const prophecies = g.deck.filter(c => c.category === "basic").slice(0, 3);
  g.coverCards(1, prophecies, "prophecy", { sources: ["deck"] });
  g.moveCard(heretic.hero.state.prophecyCardId, { zone: "field" }, { animate: false });
  heretic.hero.state.prophecyFace = "doom";
  g.player(0).hero.state.rebirth = 1;

  const presented = [];
  g.enablePresentation(batch => { presented.push(...batch); });
  g.startTurn(0);
  presented.length = 0;
  await g.executeAction(0, { type: "skill", skillId: "skyfireRift", cardIds: fires.map(c => c.id), targetIds: [2] }, { overflow: "first" });

  // 目标(2号狂战士)受到3点伤害摸3张（1张末日预言替代 + 2张牌库），必须合并为单次 draw 呈现事件
  const targetDraws = presented.filter(e => e.type === "draw" && e.playerId === 2);
  assert.equal(targetDraws.length, 1, "目标伤害摸牌应合并为单次呈现事件，而非拆成1+2");
  assert.equal(targetDraws[0].cards.length, 3);
  assert.equal(targetDraws[0].replacementCount, 1);
  assert.equal(targetDraws[0].replacementSourceId, 1);
  assert.equal(targetDraws[0].replacementLabel, "末日预言");

  // 苍炎魔女自身随后也受到3点伤害摸3张（1张末日预言替代 + 2张牌库），同样合并为单次 draw 事件
  const selfDraws = presented.filter(e => e.type === "draw" && e.playerId === 0);
  assert.equal(selfDraws.length, 1, "苍炎自伤摸牌应合并为单次呈现事件");
  assert.equal(selfDraws[0].cards.length, 3);
  assert.equal(selfDraws[0].replacementCount, 1);
  assert.equal(selfDraws[0].replacementSourceId, 1);
});

test("专属牌目录与实时说明解析：全23张专属牌完备、含实时状态且保护末日预言/极乐梦境暗面", async () => {
  const { EXCLUSIVE_CARD_META, resolveExclusiveCardInfo } = await import("../web/exclusive-card-catalog.js");
  const ids = Object.keys(EXCLUSIVE_CARD_META);
  assert.equal(ids.length, 23);
  for (const id of ids) {
    const info = resolveExclusiveCardInfo(null, { exclusiveId: id });
    assert.ok(info.title.length > 0, `${id} 缺少标题`);
    assert.ok(info.imageSrc.startsWith("/assets/card/") && info.imageSrc.endsWith(".png"), `${id} 图片路径异常`);
    assert.ok(info.bodyHtml.length > 10, `${id} 缺少说明文案`);
    assert.ok(info.tags.includes("专属牌"));
  }

  // 验证裁决所实时治疗计数、末日预言暗面保护与翻面后公开图片
  const g = new Game({
    seed: 41,
    heroIds: ["inquisitor", "heretic", "godEater", "crimsonLord", "sealer", "holyAdjudicator"],
  }).setup();
  g.player(0).hero.state.courtHealing = 3;
  const courtInfo = resolveExclusiveCardInfo(g, { exclusiveId: "inquisitionCourt", ownerId: 0, viewerId: 0 });
  assert.ok(courtInfo.tags.includes("裁决所治疗 3/4"));

  const heretic = g.player(1);
  heretic.hero.state.prophecyFace = "thunderFire";
  heretic.hero.state.revealedFace = null;
  const hiddenProphecy = resolveExclusiveCardInfo(g, {
    exclusiveId: "doomProphecy",
    cardId: heretic.hero.state.prophecyCardId,
    ownerId: 1,
    viewerId: 0,
    revealAll: false,
  });
  assert.ok(hiddenProphecy.tags.includes("当前面：末日预言"), "未翻面时对手不应看到暗面类别");
  assert.ok(!hiddenProphecy.tags.some(t => t.includes("天雷劫火")), "未翻面时严禁泄露暗面给对手");

  const ownerProphecy = resolveExclusiveCardInfo(g, {
    exclusiveId: "doomProphecy",
    cardId: heretic.hero.state.prophecyCardId,
    ownerId: 1,
    viewerId: 1,
    revealAll: false,
  });
  assert.ok(ownerProphecy.tags.some(t => t.includes("天雷劫火")), "持有者本人应能看到背面类别");

  heretic.hero.state.revealedFace = "thunderFire";
  g.cards.get(heretic.hero.state.prophecyCardId).name = "thunderCatastrophe";
  const flippedProphecy = resolveExclusiveCardInfo(g, {
    exclusiveId: "doomProphecy",
    cardId: heretic.hero.state.prophecyCardId,
    ownerId: 1,
    viewerId: 0,
    revealAll: false,
  });
  assert.equal(flippedProphecy.imageSrc, "/assets/card/thunderCatastrophe.png");
  assert.ok(flippedProphecy.tags.some(t => t.includes("天雷劫火")), "翻面后所有玩家均可看到灾殃面");
});

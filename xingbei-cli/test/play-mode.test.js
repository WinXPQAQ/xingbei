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

test("全74英雄命格主题色映射完备，且攻击预警准确提取本次攻击已发动技能与限制标签", async () => {
  const { HERO_FACTION_BY_ID, HERO_FACTION_THEMES, getHeroFactionTheme, extractIncomingAttackInfo } = await import("../web/hero-factions.js");
  const { getAvailableHeroes } = await import("../src/hero.js");

  // 校验全部可用英雄 + lawgiver 都有合法命格阵营
  const heroIds = [...getAvailableHeroes().map(h => h.id), "lawgiver"];
  for (const id of heroIds) {
    assert.ok(HERO_FACTION_BY_ID[id], `缺少命格阵营映射: ${id}`);
    assert.ok(HERO_FACTION_THEMES[HERO_FACTION_BY_ID[id]], `无效阵营键: ${id}`);
  }
  assert.equal(getHeroFactionTheme("windSwordmaster").label, "技");
  assert.equal(getHeroFactionTheme("berserker").label, "血");
  assert.equal(getHeroFactionTheme("sinBishop").label, "圣");
  assert.equal(getHeroFactionTheme("mystic").label, "咏");
  assert.equal(getHeroFactionTheme("magicArcher").label, "幻");

  // 模拟风之剑圣使用风神斩并发动烈风技、疾风技攻击敌方
  const g = new Game({
    seed: 17,
    heroIds: ["windSwordmaster", "berserker", "marksman", "sealer", "guardianAngel", "priest"],
  }).setup();
  const actor = g.player(0);
  const target = g.player(1);
  const windAtk = [...g.cards.values()].find(c => c.type === "attack" && c.element === "wind");
  g.recordPublicAction({ type: "attack", actorId: actor.id, targetId: target.id, card: windAtk.name, elements: ["wind"], counter: false });
  g.logSkill(actor.id, "stormArt", "无视圣盾且不可应战");
  g.logSkill(actor.id, "galeArt", "获得额外攻击行动");

  const alert = extractIncomingAttackInfo(g, {
    actor,
    target,
    attack: windAtk,
    attackTraits: { elements: ["wind"], fates: ["J"] },
    damage: 3,
    canCounter: false,
    canHolyLight: true,
    canDarkStrike: true,
    shieldable: false,
    isCounter: false,
  });
  assert.equal(alert.factionKey, "ji");
  assert.equal(alert.factionLabel, "技");
  assert.equal(alert.threatLevel, "red");
  assert.equal(alert.damageEstimate.text, "3");
  assert.deepEqual(alert.skills.map(s => s.name), ["烈风技", "疾风技"]);
  assert.ok(alert.tags.includes("不可应战"));
  assert.ok(alert.tags.includes("无视圣盾"));
});

test("攻击条4色威胁分级（红/黄/紫/蓝）、伤害预估（x/x~y/x+）与命中可能技能校验", async () => {
  const { extractIncomingAttackInfo } = await import("../web/hero-factions.js");
  const { getSkillSummaryHtml } = await import("../web/skill-catalog.js");

  // 1. 勇者怒吼 + 有石头 + 手牌 -> 红条 + 4+ + 命中可能【禁断之力】
  const g1 = new Game({
    seed: 101,
    heroIds: ["brave", "priest", "talismanMaster", "mystic", "battleMage", "barrierMaster"],
  }).setup();
  const brave = g1.player(0);
  const priest = g1.player(1);
  brave.energy.crystal = 1;
  const fireAtk = [...g1.cards.values()].find(c => c.type === "attack" && c.element === "fire");
  g1.recordPublicAction({ type: "attack", actorId: brave.id, targetId: priest.id, card: fireAtk.name, elements: ["fire"], counter: false });
  g1.logSkill(brave.id, "roar", "移除1怒气，攻击+2");
  const braveAlert = extractIncomingAttackInfo(g1, {
    actor: brave,
    target: priest,
    attack: fireAtk,
    attackTraits: { elements: ["fire"], fates: ["X"] },
    damage: 4,
    canCounter: true,
    canHolyLight: true,
    canDarkStrike: true,
    shieldable: true,
    isCounter: false,
  });
  assert.equal(braveAlert.threatLevel, "red");
  assert.equal(braveAlert.damageEstimate.min, 4);
  assert.equal(braveAlert.damageEstimate.unbounded, true);
  assert.equal(braveAlert.damageEstimate.text, "4+");
  assert.deepEqual(braveAlert.skills.map(s => s.name), ["怒吼"]);
  assert.deepEqual(braveAlert.possibleHitSkills.map(s => s.name), ["禁断之力"]);
  assert.ok(getSkillSummaryHtml(braveAlert.possibleHitSkills[0].heroId, braveAlert.possibleHitSkills[0].catalogSkillId));

  // 2. 有妖力的灵符师主动攻击 -> 红条（命中可能造成法术伤害），预估 2，命中可能【百鬼夜行】
  const talisman = g1.player(2);
  const coverCard = g1.deck.find(c => c.category === "basic");
  g1.coverCards(talisman.id, [coverCard], "spiritPower", { sources: ["deck"] });
  g1.recordPublicAction({ type: "turn", playerId: talisman.id });
  const talismanAlert = extractIncomingAttackInfo(g1, {
    actor: talisman,
    target: priest,
    attack: fireAtk,
    attackTraits: { elements: ["fire"], fates: ["Y"] },
    damage: 2,
    canCounter: true,
    isCounter: false,
  });
  assert.equal(talismanAlert.threatLevel, "red");
  assert.equal(talismanAlert.damageEstimate.text, "2");
  assert.deepEqual(talismanAlert.possibleHitSkills.map(s => s.name), ["百鬼夜行"]);

  // 3. 神秘学者【妖精秘术】-> 黄条（非直接伤害技能，且不在已发动与命中可能中重复展示）
  const mystic = g1.player(3);
  g1.startTurn(mystic.id);
  g1.turn.state.actionSourceSkillId = "fairyMystery";
  const mysticAlert = extractIncomingAttackInfo(g1, {
    actor: mystic,
    target: priest,
    attack: fireAtk,
    attackTraits: { elements: ["fire"], fates: ["Y"] },
    damage: 2,
    canCounter: true,
    isCounter: false,
  });
  assert.equal(mysticAlert.threatLevel, "yellow");
  assert.equal(mysticAlert.damageEstimate.text, "2");
  assert.equal(mysticAlert.skills.length, 0);
  assert.deepEqual(mysticAlert.possibleHitSkills.map(s => s.name), ["妖精秘术"]);

  // 4. 战斗法师咏刀（附魔打击未用）-> 黄条 + 命中可能【附魔打击】
  const bMage = g1.player(4);
  g1.turn.state = null;
  g1.startTurn(bMage.id);
  const bMageAlert = extractIncomingAttackInfo(g1, {
    actor: bMage,
    target: priest,
    attack: fireAtk,
    attackTraits: { elements: ["fire"], fates: ["Y"] },
    damage: 2,
    canCounter: true,
    isCounter: false,
  });
  assert.equal(bMageAlert.threatLevel, "yellow");
  assert.equal(bMageAlert.damageEstimate.text, "2");
  assert.deepEqual(bMageAlert.possibleHitSkills.map(s => s.name), ["附魔打击"]);

  // 5. 无任何技能效果：不触发结界 -> 蓝条(2)；触发结界 -> 紫条(3 + 荒神之力)
  const waterAtk = [...g1.cards.values()].find(c => c.type === "attack" && c.element === "water");
  const barrierFire = [...g1.cards.values()].find(c => c.location.zone === "deck" && c.element === "fire");
  g1.coverCards(5, [barrierFire], "barrier", { sources: ["deck"], reveal: true });
  g1.turn.state = null;
  g1.startTurn(priest.id);
  const plainBlue = extractIncomingAttackInfo(g1, {
    actor: priest,
    target: brave,
    attack: waterAtk,
    attackTraits: { elements: ["water"], fates: ["S"] },
    damage: 2,
    canCounter: true,
    isCounter: false,
  });
  assert.equal(plainBlue.threatLevel, "blue");
  assert.equal(plainBlue.barrierTriggered, false);
  assert.equal(plainBlue.damageEstimate.text, "2");
  assert.equal(plainBlue.possibleHitSkills.length, 0);

  const barrierPurple = extractIncomingAttackInfo(g1, {
    actor: priest,
    target: brave,
    attack: fireAtk,
    attackTraits: { elements: ["fire"], fates: ["S"] },
    damage: 2,
    canCounter: true,
    isCounter: false,
  });
  assert.equal(barrierPurple.threatLevel, "purple");
  assert.equal(barrierPurple.barrierTriggered, true);
  assert.equal(barrierPurple.damageEstimate.text, "3");
  assert.ok(barrierPurple.tags.includes("结界"));
  assert.deepEqual(barrierPurple.possibleHitSkills.map(s => s.name), ["荒神之力"]);
  assert.ok(getSkillSummaryHtml("barrierMaster", "wildGodPower"));

  // 6. 狂战士有4手牌+1宝石 -> 红条 + 预估 4~6 + 狂化/撕裂
  const g2 = new Game({
    seed: 102,
    heroIds: ["berserker", "priest", "marksman", "sealer", "guardianAngel", "holyLancer"],
  }).setup();
  const zerk = g2.player(0);
  zerk.energy.gem = 1;
  while (zerk.hand.length < 4) g2.moveCard(g2.deck[0].id, { zone: "hand", playerId: 0 }, { animate: false });
  const zerkAlert = extractIncomingAttackInfo(g2, {
    actor: zerk,
    target: g2.player(1),
    attack: fireAtk,
    attackTraits: { elements: ["fire"], fates: ["X"] },
    damage: 3,
    canCounter: true,
    isCounter: false,
  });
  assert.equal(zerkAlert.threatLevel, "red");
  assert.equal(zerkAlert.damageEstimate.min, 4);
  assert.equal(zerkAlert.damageEstimate.max, 6);
  assert.equal(zerkAlert.damageEstimate.text, "4~6");
  assert.deepEqual(zerkAlert.possibleHitSkills.map(s => s.name), ["狂化", "撕裂"]);

  // 7. 无法应战的2伤攻击固定红条（如神箭手闪电箭）
  const marksman = g2.player(2);
  const thunderAtk = [...g2.cards.values()].find(c => c.type === "attack" && c.element === "thunder");
  const unblockableAlert = extractIncomingAttackInfo(g2, {
    actor: marksman,
    target: g2.player(1),
    attack: thunderAtk,
    attackTraits: { elements: ["thunder"], fates: ["J"] },
    damage: 2,
    canCounter: false,
    isCounter: false,
  });
  assert.equal(unblockableAlert.threatLevel, "red");
  assert.equal(unblockableAlert.damageEstimate.text, "2");
  assert.ok(unblockableAlert.tags.includes("不可应战"));
});

test("手牌与盖牌拖拽排序纯函数保序且不丢牌", async () => {
  const { reorderCardIds, applyCardOrder, syncArrayOrderInPlace } = await import("../web/hand-drag.js");
  assert.deepEqual(reorderCardIds(["a", "b", "c", "d"], "d", 1), ["a", "d", "b", "c"]);
  assert.deepEqual(reorderCardIds(["a", "b", "c", "d"], "a", 3), ["b", "c", "d", "a"]);

  const cards = [{ id: "c1" }, { id: "c2" }, { id: "c3" }, { id: "c4" }];
  assert.deepEqual(applyCardOrder(cards, ["c3", "c1"]).map(c => c.id), ["c3", "c1", "c2", "c4"]);

  const changed = syncArrayOrderInPlace(cards, ["c4", "c2", "c1", "c3"]);
  assert.equal(changed, true);
  assert.deepEqual(cards.map(c => c.id), ["c4", "c2", "c1", "c3"]);
});

test("智能决策分流与安全队列：大罪神谕、魔弓多重射击、暗月斩跳过数量、水影直选手牌、盖牌超上限一次选齐", async () => {
  const { classifySmartDecision, createDecisionQueue } = await import("../web/smart-decisions.js");
  const { serializeDecisionRequest } = await import("../multiplayer/sanitize.mjs");

  const g = new Game({
    seed: 99,
    heroIds: ["sinBishop", "magicArcher", "moonGoddess", "assassin", "mystic", "berserker"],
  }).setup();

  // 1. 大罪神谕选攻击牌 -> handThenTarget (零确认直点敌人)
  const oraclePlan = classifySmartDecision({
    type: "cardChoice",
    playerId: 0,
    skillId: "oracleAttack",
    count: 1,
    valid: [0],
    title: "神谕：选择要打出的攻击牌",
  }, g);
  assert.equal(oraclePlan?.kind, "handThenTarget");
  assert.equal(oraclePlan.followSkillId, "oracleTarget");

  // 2. 魔弓多重射击 -> coveredThenMainAction (选风盖牌直点敌人)
  const archer = g.player(1);
  const windCards = [...g.cards.values()].filter(c => c.location.zone === "deck" && c.element === "wind").slice(0, 2);
  g.coverCards(1, windCards, "charge", { sources: ["deck"] });
  archer.hero.state.lastTarget = 0;
  const multiPlan = classifySmartDecision({
    type: "effectChoice",
    playerId: 1,
    skillId: "multiShot",
    choices: [...windCards.map(c => ({ value: c.id, label: c.name })), { value: null, label: "不发动" }],
    title: "选择风系充能",
  }, g);
  assert.equal(multiPlan?.kind, "coveredThenMainAction");
  assert.equal(multiPlan.followMainSkillId, "multiShotAttack");
  assert.ok(!multiPlan.directTargetsFor([windCards[0].id]).includes(0), "不应包含上次目标");

  // 3. 月之女神暗月斩跳过问数量 -> countViaCoveredTray + 队列允许中间穿插 energyChoice
  const moonCards = [...g.cards.values()].filter(c => c.location.zone === "deck").slice(0, 2);
  g.coverCards(2, moonCards, "darkMoon", { sources: ["deck"] });
  const darkMoonPlan = classifySmartDecision({
    type: "numberChoice",
    playerId: 2,
    skillId: "darkMoonSlash",
    choices: [{ value: 0, label: "不发动" }, { value: 1, label: "1" }, { value: 2, label: "2" }],
    title: "暗月斩",
  }, g);
  assert.equal(darkMoonPlan?.kind, "countViaCoveredTray");
  assert.equal(darkMoonPlan.followSkillId, "darkMoonSelect");

  const queue = createDecisionQueue();
  queue.enqueue({ playerId: 2, skillId: "darkMoonSelect", type: "effectChoice", value: moonCards[0].id });
  queue.enqueue({ playerId: 2, skillId: "darkMoonSelect", type: "effectChoice", value: moonCards[1].id });
  // 中间穿插 energyChoice 不应清空队列
  assert.equal(queue.consume({ type: "energyChoice", playerId: 2, skillId: "darkMoonSlash", choices: [{ value: "crystal", label: "水晶" }] }, g).hit, false);
  assert.equal(queue.consume({ type: "effectChoice", playerId: 2, skillId: "darkMoonSelect", choices: moonCards.map(c => ({ value: c.id, label: c.name })) }, g).value, moonCards[0].id);
  assert.equal(queue.consume({ type: "effectChoice", playerId: 2, skillId: "darkMoonSelect", choices: [{ value: moonCards[1].id, label: moonCards[1].name }] }, g).value, moonCards[1].id);

  // 4. 盖牌超上限一次选齐 + 多人 cardSelection 透传校验
  const extraCharges = [...g.cards.values()].filter(c => c.location.zone === "deck").slice(0, 8);
  g.coverCards(1, extraCharges, "charge", { sources: ["deck"] }); // 共10张，上限8张 -> 需移除2张
  const trimPlan = classifySmartDecision({
    type: "effectChoice",
    playerId: 1,
    skillId: "chargeTrim",
    choices: archer.covered.map(c => ({ value: c.id, label: c.name })),
    title: "盖牌超过上限，选择移除",
  }, g);
  assert.equal(trimPlan?.kind, "coveredTray");
  assert.equal(trimPlan.min, 2);
  assert.equal(trimPlan.max, 2);
  assert.equal(trimPlan.queueRemaining, true);

  const mpReq = serializeDecisionRequest({
    type: "effectChoice",
    playerId: 1,
    skillId: "ambush",
    title: "偷袭",
    choices: windCards.map(c => ({ value: c.id, label: c.name })),
    meta: { kind: "covered", pile: "charge", min: 2, max: 2, selectedCount: 0 },
    cardSelection: { min: 2, max: 2, grouped: true, cardIds: windCards.map(c => c.id) },
  }, g, 1);
  assert.equal(mpReq.payload.cardSelection.grouped, true);
  assert.equal(mpReq.payload.cardSelection.max, 2);
});

test("萝莉番长【喧哗上等】翻牌呈现分类与联机脱敏透传（1连停/2连停/3连满伤/应战命中）", async () => {
  const { classifyDeckReveal } = await import("../web/deck-reveal.js");
  const { createScene } = await import("../web/scenes.js");
  const { sanitizePresentationEvent } = await import("../multiplayer/sanitize.mjs");

  const g = createScene("hero-delinquentGirl", 20261223);
  const batches = [];
  g.enablePresentation(batch => batches.push(batch));
  g.startTurn(0);
  // 0号萝莉番长攻击1号无应战对手，牌库顶预排：血攻 -> 非血法术 -> 非血攻（3连翻），且不发动灭茶苦茶
  const atkIdx = g.player(0).hand.findIndex(c => c.type === "attack" && !c.hasUniqueSkill("bloodyRoar"));
  await g.executeAction(0, { type: "play", index: atkIdx, targetId: 1 }, {
    chooseResponse: () => null,
    choose: req => (req.skillId === "recklessBrawl" ? null : req.defaultValue ?? null),
    overflow: "first",
  });
  const flatEvents = batches.flat();
  const revealEvents = flatEvents.filter(ev => ev.type === "move" && ev.from?.zone === "deck" && ev.to?.zone === "outside");
  const damageEvent = flatEvents.find(ev => ev.type === "damage" && ev.playerId === 1);
  assert.equal(revealEvents.length, 3, "应精确记录 3 张 deck->outside 翻牌事件");
  assert.ok(damageEvent && damageEvent.amount === 5, "3连翻应将2点基础攻击提升至5点伤害");
  assert.ok(revealEvents[2].sequence < damageEvent.sequence, "全部翻牌呈现事件必须严格排在伤害呈现事件之前");

  const meta1 = classifyDeckReveal(revealEvents[0], 0);
  const meta2 = classifyDeckReveal(revealEvents[1], 1);
  const meta3 = classifyDeckReveal(revealEvents[2], 2);
  assert.equal(meta1?.isBrawl, true);
  assert.equal(meta1?.continues, true);
  assert.equal(meta1?.tagKind, "chain");
  assert.equal(meta1?.tagText, "血命格 · 连翻");
  assert.equal(meta1?.badgeText, "伤害 +1");

  assert.equal(meta2?.continues, true);
  assert.equal(meta2?.tagKind, "chain");
  assert.equal(meta2?.tagText, "法术牌 · 连翻");
  assert.equal(meta2?.badgeText, "伤害 +2");

  assert.equal(meta3?.continues, false);
  assert.equal(meta3?.isMax, true);
  assert.equal(meta3?.tagKind, "max");
  assert.equal(meta3?.badgeText, "伤害 +3 MAX");

  // 联机视角（对手 1 号位）透传公开翻牌牌面，绝不脱敏成卡背
  const sanitizedForEnemy = sanitizePresentationEvent(revealEvents[0], 1);
  assert.equal(sanitizedForEnemy.card.hidden, undefined);
  assert.equal(sanitizedForEnemy.card.name, revealEvents[0].card.name);
  assert.equal(classifyDeckReveal(sanitizedForEnemy, 0)?.continues, true);

  // 非血非攻单张即停，且即使 current 不是萝莉番长（应战命中场景）也能识别为喧哗上等
  const counterEvent = {
    type: "move",
    from: { zone: "deck" },
    to: { zone: "outside" },
    visibility: "public",
    card: { id: "c-stop", name: "windStrike", category: "basic", type: "attack", fates: ["J"], elements: ["wind"] },
    view: { current: 1, players: [{ id: 0, hero: { id: "delinquentGirl" } }, { id: 1, hero: { id: "berserker" } }] },
  };
  const stopMeta = classifyDeckReveal(counterEvent, 0);
  assert.equal(stopMeta?.isBrawl, true);
  assert.equal(stopMeta?.continues, false);
  assert.equal(stopMeta?.tagKind, "stop");
  assert.equal(stopMeta?.tagText, "停止翻牌");
  assert.equal(stopMeta?.badgeText, "伤害 +1");

  // 隐藏移出事件和普通出牌事件不应触发翻牌舞台
  assert.equal(classifyDeckReveal({ ...counterEvent, visibility: "hidden" }, 0), null);
  assert.equal(classifyDeckReveal({ ...counterEvent, from: { zone: "hand", playerId: 0 }, to: { zone: "field" } }, 0), null);
});

test("前端启动弹窗兼容魔枪暗之解放防呆：单张中毒置灰并放行直出充盈，合法攻击与超限保持可选（双树校验）", async () => {
  const { getTurnActivationPrompt, canDirectOrdinaryAction } = await import("../web/activation-helper.js");
  const { Game: ResearchGame } = await import("../../research/ai/2026-11-15-branch-targets/source/src/engine.js");
  const { forkActivationGame } = await import("../../research/ai/2026-11-15-branch-targets/source/src/resolution/activation-guard.js");

  for (const [label, GameCtor, forkFn] of [
    ["cli", Game, null],
    ["research", ResearchGame, forkActivationGame],
  ]) {
    const makePos = cards => {
      const heroIds = ["spiritTide", "azureFlameWitch", "defiler", "gluttonousGirl", "magicLancer", "witchHunter"];
      const g = new GameCtor({ seed: 1962101033, heroIds, heroRules: true });
      for (const name of cards) {
        const card = g.deck.find(c => c.name === name || c.type === name);
        g.moveCard(card.id, { zone: "hand", playerId: 4 }, { animate: false });
      }
      g.current = 4;
      g.startTurn(4);
      return g;
    };

    // 1. 仅持单张中毒：暗之解放必须被禁用并携带明确说明，且允许直接出「充盈」不卡启动
    const gPoison = makePos(["poison"]);
    const pPoison = await getTurnActivationPrompt(gPoison, 4, { forkActivationGame: forkFn });
    assert.equal(pPoison.shouldPrompt, true, `${label}: poison shouldPrompt`);
    assert.equal(pPoison.canDecline, true, `${label}: poison canDecline`);
    const optPoison = pPoison.options.find(o => o.id === "darkRelease");
    assert.ok(optPoison, `${label}: darkRelease option present`);
    assert.equal(optPoison.disabled, true, `${label}: darkRelease disabled on poison-only`);
    assert.match(optPoison.detailReason ?? "", /充盈/, `${label}: detailReason mentions 充盈`);
    assert.equal(canDirectOrdinaryAction(gPoison, 4), true, `${label}: canDirectOrdinaryAction allows direct 充盈`);

    // 2. 持有合法攻击牌（雷击）：暗之解放可选
    const gStrike = makePos(["thunderStrike"]);
    const pStrike = await getTurnActivationPrompt(gStrike, 4, { forkActivationGame: forkFn });
    const optStrike = pStrike.options.find(o => o.id === "darkRelease");
    assert.equal(optStrike?.disabled, false, `${label}: darkRelease enabled with legal attack`);
    assert.equal(canDirectOrdinaryAction(gStrike, 4), false, `${label}: eligible activation prompts first`);

    // 3. 6 张合法攻击牌超限：保留手限弃牌结算，双树均不误禁用暗之解放
    const gSixAttack = makePos(Array(6).fill("attack"));
    const pSixAttack = await getTurnActivationPrompt(gSixAttack, 4, { forkActivationGame: forkFn });
    const optSixAttack = pSixAttack.options.find(o => o.id === "darkRelease");
    assert.equal(optSixAttack?.disabled, false, `${label}: darkRelease enabled on 6-attack overflow`);

    // 4. 6 张全中毒超限：研究树保守推演能精准证明弃1后仍恶意无法行动判负从而前端置灰保护
    if (label === "research") {
      const gSixPoison = makePos(Array(6).fill("poison"));
      const pSixPoison = await getTurnActivationPrompt(gSixPoison, 4, { forkActivationGame: forkFn });
      const optSixPoison = pSixPoison.options.find(o => o.id === "darkRelease");
      assert.equal(optSixPoison?.disabled, true, "research: darkRelease disabled on 6-poison malicious-inability overflow");
    }
  }
});

test("窄屏/横屏响应式缩放保证角色框与侧栏零重叠，且桌面端保持 1.05 原比例", async () => {
  const { computeStageMetrics } = await import("../web/render.js");

  // 1. 桌面端保持 1.05 比例不变
  assert.equal(computeStageMetrics(1440, 900).scale, 1.05);
  assert.equal(computeStageMetrics(1280, 720).scale, 1.05);

  // 2. 更窄手机竖屏（含 Z Fold7 外屏 344x882、320x568、360x780、390x844、430x932）平滑放大且 stageWidth>=860
  for (const [w, h] of [[300, 600], [320, 568], [344, 882], [360, 780], [390, 844], [430, 932]]) {
    const m = computeStageMetrics(w, h);
    assert.equal(m.tallPortrait, true, `${w}x${h} should be tallPortrait`);
    assert.ok(m.stageWidth >= 860, `${w}x${h} stageWidth=${m.stageWidth} < 860`);
    assert.ok(m.stageHeight >= 820, `${w}x${h} stageHeight=${m.stageHeight} < 820`);
  }
  assert.ok(computeStageMetrics(320, 568).scale >= 0.37, "320px 窄屏缩放较旧版 0.31 显著提升");
  assert.ok(computeStageMetrics(390, 844).scale >= 0.45, "390px 竖屏缩放较旧版 0.42 提升");

  // 3. 手机横屏与折叠内屏（667x375、740x360、844x390、882x344、832x580）保证高>=660、宽>=1080，杜绝 5号位压 0号位
  for (const [w, h] of [[667, 375], [740, 360], [832, 580], [844, 390], [882, 344], [900, 600]]) {
    const m = computeStageMetrics(w, h);
    assert.equal(m.tallPortrait, false, `${w}x${h} should not be tallPortrait`);
    assert.ok(m.stageWidth >= 1080, `${w}x${h} stageWidth=${m.stageWidth} < 1080`);
    assert.ok(m.stageHeight >= 660, `${w}x${h} stageHeight=${m.stageHeight} < 660`);
  }
});

test("跨角色技能手牌/弃牌决策完整解析施法者、明暗弃与后续后果提示（结界师琉璃境等）", async () => {
  const { Game } = await import("../src/engine.js");
  const { describeHandChoice, resolveSkillMeta } = await import("../web/skill-catalog.js");

  // 1. 结界师（1号）琉璃境迫使 0号（狂战士）明弃1牌：结界<2时必须高亮警示可被盖为结界；满2/2时如实提示不盖
  const gBm = new Game({
    seed: 5700,
    heroIds: ["berserker", "barrierMaster", "swordWitch", "beastWarrior", "headMaid", "magicLancer"],
  }).setup();
  const metaCross = resolveSkillMeta(gBm, 0, "glassDiscard");
  assert.equal(metaCross.ownerHeroId, "barrierMaster");
  assert.equal(metaCross.name, "琉璃境");
  assert.ok(metaCross.summary.includes("结界"), "跨席位技能解析应拿到结界师原技能说明");

  const d0 = describeHandChoice(gBm, { playerId: 0, skillId: "glassDiscard", title: "选择1张弃牌", count: 1 });
  assert.equal(d0.tone, "warn");
  assert.equal(d0.visibilityLabel, "明弃");
  assert.match(d0.detail, /0\/2 张结界.*盖置为结界/);

  // 放置 2 张结界后重新检测
  gBm.coverCards(1, gBm.player(1).hand.slice(0, 2), "barrier", { reveal: true });
  const dFull = describeHandChoice(gBm, { playerId: 0, skillId: "glassDiscard", title: "选择1张弃牌", count: 1 });
  assert.equal(dFull.tone, "info");
  assert.match(dFull.detail, /2\/2 张结界/);

  // 2. 剑之魔女虚幻之剑、兽灵武士兽魂警戒、魔枪充盈、女仆长影缝
  const dSw = describeHandChoice(gBm, { playerId: 0, skillId: "imaginarySwordCost", title: "选择1张弃牌", count: 1 });
  assert.equal(dSw.tone, "warn");
  assert.match(dSw.detail, /攻击牌.*法术牌.*伤害\+2/);

  const dBw = describeHandChoice(gBm, { playerId: 0, skillId: "beastVigilanceDiscard", title: "选择1张弃牌", count: 1 });
  assert.equal(dBw.tone, "warn");
  assert.match(dBw.detail, /法术牌.*兽魂/);

  const dMlEnemy = describeHandChoice(gBm, { playerId: 0, skillId: "abundance", title: "充盈：明弃1张牌", count: 1, context: { sourceId: 5 } });
  assert.equal(dMlEnemy.tone, "warn");
  assert.match(dMlEnemy.detail, /雷系牌.*法术牌.*伤害.*\+1/);

  const dMaid = describeHandChoice(gBm, { playerId: 0, skillId: "shadowStitchCost", title: "选择2张弃牌", count: 2 });
  assert.equal(dMaid.tone, "warn");
  assert.match(dMaid.detail, /女仆长.*影/);

  // 3. 神秘学者禁忌秘术、史官引稽编鉴、古神祭祀扭曲链接、异教徒异端审判、嫉妒/贪婪
  const g2 = new Game({
    seed: 5701,
    heroIds: ["mystic", "chronicler", "elderPriest", "heretic", "enviousGirl", "greedyGirl"],
  }).setup();
  assert.match(describeHandChoice(g2, { playerId: 1, skillId: "forbiddenMysteryCost", title: "选择1张弃牌", count: 1 }).detail, /言灵/);
  assert.match(describeHandChoice(g2, { playerId: 0, skillId: "compilationCost", count: 1 }).detail, /遗迹/);
  assert.match(describeHandChoice(g2, { playerId: 0, skillId: "twistedLinkDiscard", title: "选择1张弃牌", count: 1 }).detail, /梦兆/);
  assert.match(describeHandChoice(g2, { playerId: 0, skillId: "judgmentDiscard", title: "选择1张弃牌", count: 1 }).detail, /预言/);
  assert.match(describeHandChoice(g2, { playerId: 0, skillId: "jealousResponse", count: 1 }).detail, /\+1 水晶/);
  assert.match(describeHandChoice(g2, { playerId: 0, skillId: "blackHoleResponse", count: 1 }).detail, /额外法术行动/);
});

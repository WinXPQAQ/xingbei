import test from "node:test";
import assert from "node:assert/strict";
import { Game, Timing } from "../src/engine.js";
import { resolveSync } from "../src/resolution/decisions.js";
import { captureObservation } from "../src/ai/observation.js";
import { encodeEntities } from "../training/entity/observation.mjs";
const base = (r) => (r.type === "response" ? null : r.defaultValue);
const run = (g, decide = base) => resolveSync(g, decide);
const make = (
  id,
  others = ["berserker", "marksman", "priest", "guardianAngel", "sealer"],
) => new Game({ seed: 42, heroIds: [id, ...others] });
const take = (g, id, pred = () => true) => {
  const c = g.deck.find(pred);
  assert.ok(c);
  g.moveCard(c.id, { zone: "hand", playerId: id });
  return c;
};
const skill = (g, id, skillId, cards = [], targetIds = [], mode) =>
  g.skillActionSteps(
    id,
    {
      skillId,
      cardIds: cards.map((c) => c.id),
      targetIds,
      ...(mode ? { mode } : {}),
    },
    { overflow: "first" },
  );
const ask =
  (map = {}) =>
  (r) =>
    Object.hasOwn(map, r.skillId)
      ? typeof map[r.skillId] === "function"
        ? map[r.skillId](r)
        : map[r.skillId]
      : base(r);

test("特典继承差异：魔弓风而非雷禁应战，番长不等于必中；喧哗最多三张且血或法术可继续", () => {
  let g = make("magicArcherEX"),
    p = g.player(0);
  for (const element of ["wind", "thunder"]) {
    const context = {
      actorId: 0,
      targetId: 1,
      attackTraits: { elements: [element] },
      canCounter: true,
      card: take(g, 0, (c) => c.element === element && c.type === "attack"),
    };
    run(g.trigger(Timing.ATTACK_DECLARED, context));
    assert.equal(context.canCounter, element !== "wind");
  }
  g = make("delinquentGirl");
  p = g.player(0);
  const card = take(g, 0, (c) => c.hasUniqueSkill("bloodyRoar"));
  g.player(1).healing = 1;
  const context = {
    actorId: 0,
    targetId: 1,
    card,
    attackTraits: card.getTraits({ game: g, playerId: 0 }),
    isCounter: false,
    canCounter: true,
    canHolyLight: true,
    amount: 2,
  };
  run(
    g.trigger(Timing.ATTACK_DECLARED, context),
    ask({ delinquentRoar: true }),
  );
  assert.equal(context.forceHitRequested, undefined);
  assert.equal(context.canCounter, true);
  assert.equal(context.canDarkStrike, false);
  assert.equal(context.canHolyLight, false);
  const cards = [
    g.deck.find((c) => c.fate === "X" && c.type === "attack"),
    g.deck.find((c) => c.type === "spell" && c.fate !== "X"),
    g.deck.find((c) => c.type === "attack" && c.fate !== "X"),
  ];
  for (const c of cards.reverse()) {
    g.moveCard(c.id, { zone: "outside" }, { removal: true });
    g.moveCard(c.id, { zone: "deck" });
  }
  run(g.trigger(Timing.ATTACK_HIT, context));
  assert.equal(context.amount, 5);
  assert.ok(cards.every((c) => c.location.zone === "outside"));
  g.assertCardLocations();
});

test("提炼变体和六阶段转移：trick冒险家必须支付能量；暴食转移保留原伤害类别且不降士气", () => {
  const g = make("trickAdventurer", [
      "gluttonousGirl",
      "berserker",
      "priest",
      "guardianAngel",
      "sealer",
    ]),
    p = g.player(0);
  g.addStones("red", "gem", 2);
  g.addStones("red", "crystal", 2);
  assert.equal(g.skillActionSpec(0, { skillId: "adventurerParadise" }), null);
  p.energy.crystal = 1;
  run(
    skill(g, 0, "adventurerParadise", [], [], "2:0"),
    ask({
      trickParadiseCost: "0:1",
      trickParadiseTarget: (r) => r.choices[0].value,
    }),
  );
  assert.equal(p.energy.crystal, 0);
  assert.equal(g.stoneCounts("red").gem, 0);
  assert.equal(g.stoneCounts("red").crystal, 1);
  const q = g.player(1);
  q.handLimit = 1;
  take(g, 1, (c) => c.name === "magicBullet");
  take(g, 1);
  const before = g.teams.blue.morale;
  run(
    g.damageSteps(2, 3, {
      sourceId: 0,
      damageType: "attack",
      overflow: "first",
    }),
    ask({ appetiteBlackHole: (r) => [r.valid[0]] }),
  );
  assert.equal(g.player(2).hand.length, 0);
  assert.equal(g.teams.blue.morale, before);
  assert.equal(q.hand.length, 1);
  assert.ok(g.log.some((s) => s.includes("承受3点攻击伤害")));
  g.assertCardLocations();
});

test("基础效果生命周期：灵熙免疫、放置后法伤、实际触发后灵涌；未触发和专属效果不计", () => {
  const g = make("spiritTide");
  const shield = take(g, 0, (c) => c.name === "holyShield");
  assert.equal(g.canAttach(shield, 0, "holyShield"), false);
  g.attachCard(shield.id, 3, { effectId: "holyShield", sourcePlayerId: 0 });
  run(
    g.flushRuleEvents(),
    ask({ spiritExorcismOffer: true, spiritExorcism: 1 }),
  );
  assert.equal(g.player(1).hand.length, 1);
  run(
    g.trigger(Timing.ATTACK_HIT_CHECK, {
      actorId: 1,
      targetId: 3,
      hit: true,
      shieldable: false,
    }),
  );
  assert.equal(g.player(0).hero.state.surge, 0);
  run(
    g.trigger(Timing.ATTACK_HIT_CHECK, {
      actorId: 1,
      targetId: 3,
      hit: true,
      shieldable: true,
    }),
  );
  assert.equal(g.player(0).hero.state.surge, 1);
  const poison = take(g, 0, (c) => c.name === "poison");
  g.attachCard(poison.id, 2, { effectId: "poison", sourcePlayerId: 0 });
  run(g.turn.start(2, { overflow: "first" }));
  assert.equal(g.player(0).hero.state.surge, 2);
  g.assertCardLocations();
});

test("隐藏Tricky的规则和实体编码不含牌面；Surprise只接收基础牌，明牌音符保持顺序上限", () => {
  const g = make("mischiefGirl", [
    "godEater",
    "orchestraLeader",
    "priest",
    "guardianAngel",
    "sealer",
  ]);
  const card = g.deck[0];
  g.attachCard(card.id, 1, {
    effectId: "tricky",
    sourcePlayerId: 0,
    data: { hidden: true },
  });
  const capture = () => captureObservation(g, 2, { history: false });
  const request = { type: "action" };
  const encode = () =>
    encodeEntities({ game: g, playerId: 2, request, candidates: [] });
  const a = capture(),
    e = encode();
  const name = card.name;
  card.name = name === "fireStrike" ? "poison" : "fireStrike";
  assert.deepEqual(capture(), a);
  assert.deepEqual(encode(), e);
  card.name = name;
  assert.equal(a.cards.find((c) => c.id === card.id).name, "hiddenEffect");
  const blade = g.cards.get(g.player(1).hero.state.demonBladeId);
  g.moveCard(blade.id, { zone: "hand", playerId: 0 });
  const basic = take(g, 0, (c) => c.type === "spell");
  g.player(0).energy.crystal = 1;
  let checked = false;
  run(skill(g, 0, "surprise", [basic]), (r) => {
    if (r.skillId === "surpriseCard") {
      assert.ok(!r.valid.includes(g.player(0).hand.indexOf(blade)));
      checked = true;
      return null;
    }
    return base(r);
  });
  assert.ok(checked);
  const musician = g.player(2);
  for (let i = 0; i < 4; i++) run(musician.hero.addNote(g, musician, {}));
  assert.equal(musician.covered.length, 3);
  assert.ok(musician.covered.every((c) => c.coveredVisibility === "public"));
  g.assertCardLocations();
});

test("圣煌专属双面与天平实体：炮胜利立即停止；天罪允许一侧已满只放另一侧", () => {
  const g = make("primalArcher"),
    p = g.player(0);
  p.hero.state.form = "radiant";
  p.hero.state.faith = 10;
  g.teams.red.cups = 4;
  run(skill(g, 0, "radiantCannon"));
  assert.equal(g.winner, "red");
  assert.equal(p.hero.state.cannon, 2);
  assert.equal(p.healing, 0);
  assert.equal(g.cards.get(p.hero.state.cannonCardId).location.zone, "status");
  const h = make("holyAdjudicator"),
    q = h.player(0);
  for (let n = 0; n < 3; n++) {
    const c = take(h, 0, (c) => c.element === "water");
    h.coverCards(0, [c], "leftScale", { reveal: true });
  }
  q.hero.state.form = "heavenSin";
  take(h, 0, (c) => c.element === "fire");
  let count = 0;
  run(
    h.trigger(Timing.ATTACK_HIT, {
      actorId: 0,
      targetId: 1,
      isCounter: false,
      card: { type: "attack" },
    }),
    (r) => {
      if (r.skillId === "heavenSinCards") {
        count = r.count;
        return [r.valid[0]];
      }
      return base(r);
    },
  );
  assert.equal(count, 1);
  assert.equal(
    q.covered.filter((c) => c.location.pile === "rightScale").length,
    1,
  );
  h.assertCardLocations();
});

test("怠惰的双牌响应与剑之子变身：支付后才传递，誓言加伤只持续下一额外回合", () => {
  const g = make("slothGirl");
  take(g, 0, (c) => c.element === "water");
  take(g, 0, (c) => c.element === "water");
  assert.equal(g.canRefine(0), false);
  assert.equal(
    run(
      g
        .player(0)
        .hero.magicResponse(g, g.player(0), { targetId: 1, amount: 2 }, {}),
      ask({ slothMagicResponse: (r) => r.validSets[0], slothMagicTarget: 1 }),
    ),
    true,
  );
  assert.equal(g.player(0).hand.length, 0);
  const h = make("swordChild");
  const child = h.player(0);
  child.hero.state.oathHit = true;
  const spell = h.deck.find((c) => c.type === "spell");
  h.moveCard(spell.id, { zone: "outside" }, { removal: true });
  h.moveCard(spell.id, { zone: "deck" });
  run(h.trigger(Timing.TURN_END, { playerId: 1 }), ask({ swordOath: true }));
  assert.equal(child.hero.id, "windSwordmaster");
  assert.deepEqual(h.turn.extraTurns, [0]);
  assert.equal(child.hero.state.oathEmpowered, "waiting");
  run(h.trigger(Timing.TURN_START, { playerId: 0 }));
  let context = {
    actorId: 0,
    sourceId: 0,
    targetId: 1,
    amount: 2,
    damageType: "attack",
  };
  run(h.trigger(Timing.DAMAGE_BEFORE, context));
  assert.equal(context.amount, 3);
  run(h.trigger(Timing.TURN_END, { playerId: 0 }));
  assert.equal(child.hero.state.oathEmpowered, null);
  h.assertCardLocations();
  const turns = new Game({ heroRules: false });
  run(turns.turn.start(1));
  turns.turn.state.skipped = true;
  turns.turn.addExtraTurn(4);
  run(turns.turn.end());
  assert.equal(turns.current, 4);
  run(turns.turn.start(4));
  turns.turn.state.skipped = true;
  run(turns.turn.end());
  assert.equal(turns.current, 2);
});

test("1.7.4同步：五系束缚移除共处虚弱时正常触发灵熙之潮波涌之力", () => {
  const g = make("sealer", ["spiritTide", "berserker", "priest", "guardianAngel", "marksman"]);
  const weak = take(g, 0, c => c.name === "weakness");
  g.attachCard(weak.id, 2, { effectId: "weakness", sourcePlayerId: 0 });
  g.attachCard(g.player(0).hero.state.bindingCardId, 2, { effectId: "fivefoldBinding", sourcePlayerId: 0 });
  assert.equal(g.player(1).hero.state.surge, 0);
  run(g.turn.start(2, { overflow: "first" }), ask({ fivefoldBinding: "skip" }));
  assert.equal(g.player(2).getStatus("weakness").length, 0);
  assert.equal(g.player(1).hero.state.surge, 1, "1.7.4：五系束缚移除虚弱应计入基础效果结算触发波涌之力");
  g.assertCardLocations();
});

test("1.7.4新特典·大罪司教：神意指引/代行、信仰之枷、圣餐礼、忏悔式不连环、赦罪+福音防重复、属灵权柄与神谕", () => {
  const g = make("sinBishop", ["berserker", "marksman", "priest", "guardianAngel", "sealer"]);
  const bishop = g.player(0);
  const sCard = take(g, 0, c => c.fate === "S");
  const atkCard = take(g, 0, c => c.type === "attack");
  const poisonCard = take(g, 0, c => c.name === "poison");
  take(g, 1); take(g, 1);
  take(g, 4);
  bishop.energy.crystal = 2;
  bishop.healing = 1;

  // 1. 回合开始：神意指引在左手边最近角色(5号)放路标
  run(g.turn.start(0, { overflow: "first" }), ask({ eucharist: false }));
  assert.equal(bishop.hero.holder(g), 5);
  assert.equal(bishop.hero.followsPlayer(g), 5);

  // 2. 信仰之枷：弃圣命格牌，转移路标至4号；圣餐礼放置中毒；4号忏悔式摸2+水晶1+再转至3号(不连环)+司教暗弃1；法术行动结束触发赦罪+福音(1.7.4：即使福音给满手3号导致爆牌把同张牌弃回弃牌堆，赦罪也不能再获得该牌)
  let askedAbsolutionGain = false;
  let penanceOfferedTo = [];
  let inAbsolution = false;
  for (let i = 0; i < 6; i++) take(g, 3); // 3号满手6/6，测1.7.4福音爆牌回弃牌堆防重拾
  run(skill(g, 0, "faithShackle", [sCard]), r => {
    if (r.skillId === "eucharist") return r.context?.targetId === 4;
    if (r.skillId === "eucharistMode") return "place";
    if (r.skillId === "eucharistCost") return [bishop.hand.indexOf(poisonCard)];
    if (r.skillId === "penance") { penanceOfferedTo.push(r.playerId); return r.playerId === 4; }
    if (r.skillId === "penanceCost") return [0];
    if (r.skillId === "absolution") { inAbsolution = true; return true; }
    if (r.skillId === "absolutionTarget") return 1;
    if (r.skillId === "absolutionDiscard") return [0];
    if (r.skillId === "gospel") return inAbsolution;
    if (r.skillId === "absolutionGain") { askedAbsolutionGain = true; return true; }
    return base(r);
  });
  assert.equal(bishop.hero.holder(g), 3, "路标从5->4(信仰之枷)->3(忏悔式)");
  assert.deepEqual(penanceOfferedTo, [4], "1.7.4忏悔式转移后不再对下一位(3号)触发忏悔式");
  assert.equal(g.player(4).getStatus("poison").length, 1, "圣餐礼成功将中毒放置为4号基础效果");
  assert.equal(bishop.hero.state.devotion, 2, "圣餐礼+1虔诚、赦罪+1虔诚");
  assert.equal(askedAbsolutionGain, false, "1.7.4：福音抢走赦罪弃牌（含爆牌回弃牌堆）后不再询问赦罪获得该牌");
  assert.equal(g.teams.red.morale, 14, "3号满手接福音牌爆牌降红方士气1点，且不触发额外治疗");

  // 2b. 福音未降士气时令除司教外目标+1治疗
  bishop.healing = 1;
  g.moveCard(g.player(3).hand[0].id, { zone: "discard" }); // 3号降为5/6，接牌不爆牌
  const extraCard = take(g, 0);
  run(bishop.hero.discardWithGospel(g, bishop, 0, [extraCard], "testGospel", { overflow: "first" }, "public"), ask({
    gospel: true,
    gospelHealing: 3,
  }));
  assert.equal(g.player(3).healing, 1, "福音未降士气令除司教外目标+1治疗");

  // 3. 属灵权柄：耗1水晶、3虔诚先触发神谕(立即攻击)、转移路标至2号、获得额外法术且禁用信仰之枷
  bishop.hero.state.devotion = 3;
  bishop.energy.crystal = 1;
  take(g, 0, c => c.fate === "S");
  g.turn.state.completed = false;
  g.turn.state.actionType = null;
  run(skill(g, 0, "spiritualAuthority"), ask({ oracle: true, eucharist: false, penance: false, absolution: false }));
  assert.equal(bishop.hero.state.devotion, 0, "神谕消耗3虔诚");
  assert.equal(bishop.hero.holder(g), 2);
  assert.equal(bishop.hero.state.authorityUsed, true);
  assert.equal(g.skillActionSpec(0, { skillId: "faithShackle" }), null, "属灵权柄后本回合禁用信仰之枷");
  assert.equal(g.turn.state.attackCount, 1);
  assert.equal(g.turn.state.pendingActions.length, 1);
  assert.ok(g.turn.state.pendingActions.some(a => a.type === "spell" && a.sourceSkillId === "spiritualAuthority"));
  g.assertCardLocations();

  // 4. 圣餐礼收取基础效果+2虔诚 + 神的代行跟随回合
  const shield = take(g, 2, c => c.name === "holyShield");
  g.attachCard(shield.id, 1, { effectId: "holyShield", sourcePlayerId: 2 });
  bishop.energy.crystal = 1;
  bishop.hero.state.devotion = 0;
  run(bishop.hero.place(g, bishop, 1, false, { overflow: "first" }), ask({ eucharist: true, eucharistMode: "take" }));
  assert.equal(g.player(1).getStatus("holyShield").length, 0);
  assert.equal(bishop.hero.state.devotion, 3, "圣餐礼基础+1、收取基础效果再+2");
  g.turn.state = null;
  run(g.turn.start(1, { overflow: "first" }));
  g.turn.state.skipped = true;
  run(g.turn.end());
  assert.equal(g.current, 0, "神的代行：路标持有者1号回合结束后紧跟大罪司教回合");
  g.assertCardLocations();
});

test("1.7.4新特典·古神祭祀：入梦/戒律、天启匹配与失误翻面、末日梦兆、扭曲链接、支配双系结算与梦境破碎", () => {
  const g = make("elderPriest", ["berserker", "marksman", "priest", "guardianAngel", "sealer"]);
  const priest = g.player(0);
  priest.energy.crystal = 2;
  g.addStones("red", "crystal", 1);

  // 1. 入梦：耗1水晶、无视手牌上限摸6、选背面轰雷烈火、放6张梦兆、获额外行动，古神戒律使上限-1(6->5)
  run(g.turn.start(0, { overflow: "first" }));
  run(skill(g, 0, "enterDream"), ask({
    dreamFace: "thunderFire",
    dreamOmenCards: r => r.valid.slice(0, r.count),
    enterDreamAction: "spell",
  }));
  assert.equal(priest.hero.active(g), true);
  assert.equal(priest.hero.omens(priest).length, 6);
  assert.equal(priest.handLimit, 5, "古神戒律：极乐梦境在场时手牌上限-1");
  assert.equal(g.turn.hasExtraActions(), true);

  // 2. 末日梦兆：角色受伤后弃1张牌并获得1个梦兆
  take(g, 1);
  run(g.damageSteps(1, 1, { sourceId: 0, damageType: "spell", overflow: "first" }), ask({
    doomsdayOmen: true,
    doomsdayOmenDiscard: r => [r.valid[0]],
  }));
  assert.equal(priest.hero.omens(priest).length, 5, "末日梦兆交出1张梦兆");
  assert.ok(priest.hero.state.damagedEnemies.includes(1));

  // 3. 扭曲链接：回合结束我方各明弃1摸1，1张给1号对手，其余补回梦兆(上限6)
  take(g, 0); take(g, 3); take(g, 4);
  g.turn.state.completed = true;
  g.turn.state.pendingActions = [];
  run(g.turn.end(), ask({
    twistedLink: true,
    twistedLinkTarget: 1,
    twistedLinkDiscard: r => [r.valid[0]],
    twistedLinkCard: r => r.choices[0].value,
  }));
  assert.equal(priest.hero.omens(priest).length, 6, "扭曲链接将剩余弃牌洗入梦兆至上限6");

  // 4. 天启：匹配移除1星石+移除顶牌+1水晶；失误获得全部梦兆并翻面为轰雷烈火
  run(g.turn.start(0, { overflow: "first" }));
  const topElem = priest.hero.omens(priest).at(-1).getTraits({ game: g, playerId: 0 }).elements[0];
  const crystalsBefore = priest.energy.crystal;
  run(g.turn.activate(0), ask({ apocalypse: true, apocalypseElement: topElem, apocalypseStone: "crystal" }));
  assert.equal(priest.hero.omens(priest).length, 5);
  assert.equal(g.stoneCounts("red").crystal, 0);
  assert.equal(priest.energy.crystal, crystalsBefore + 1);
  g.turn.state.skipped = true;
  run(g.turn.end());

  // 再次回合启动猜错系别 -> 全部5张梦兆回手并翻面
  run(g.turn.start(0, { overflow: "first" }));
  const nextTopElem = priest.hero.omens(priest).at(-1).getTraits({ game: g, playerId: 0 }).elements[0];
  const wrongElem = nextTopElem === "fire" ? "water" : "fire";
  run(g.turn.activate(0, { overflow: "first" }), ask({ apocalypse: true, apocalypseElement: wrongElem }));
  assert.equal(priest.hero.omens(priest).length, 0);
  assert.equal(priest.hero.state.revealedFace, "thunderFire");
  assert.equal(g.cards.get(priest.hero.state.dreamCardId).name, "thunderCatastrophe");
  assert.equal(priest.handLimit, 6, "翻面后不再受极乐梦境上限-1影响");
  g.turn.state.skipped = true;
  run(g.turn.end());

  // 5. 下回合开始：触发轰雷烈火 + 支配(水晶依次发动雷与火) -> 结算后梦境破碎移除回outside
  priest.energy.crystal = 1;
  take(g, 0, c => c.element === "thunder");
  take(g, 0, c => c.element === "fire");
  const enemyHandBefore = g.player(1).hand.length;
  run(g.turn.start(0, { overflow: "first" }), ask({
    dominate: true,
    dreamOrder: "thunder",
    dreamCost: r => r.validSets.find(s => s.length === 1) ?? r.validSets[0],
    dreamTarget: 1,
    dreamDefense: () => [],
  }));
  assert.equal(priest.hero.state.revealedFace, null, "梦境破碎重置revealedFace");
  assert.equal(priest.hero.state.dreamFace, null, "梦境破碎重置dreamFace");
  assert.equal(g.cards.get(priest.hero.state.dreamCardId).location.zone, "outside", "极乐梦境移除回场外");
  assert.ok(g.player(1).hand.length >= enemyHandBefore + 2 || g.teams.blue.morale < 15, "双系轰雷烈火造成法术伤害");
  g.assertCardLocations();
});

test("1.7.4新特典AI与实体观测：大罪司教、古神祭祀与传教士、异教徒同场完整对局与牌守恒", async () => {
  const { chooseAiAction, runAiAction } = await import("../src/ai.js");
  const { actionCandidates } = await import("../training/candidates.mjs");
  const g = new Game({
    seed: 174,
    heroIds: ["sinBishop", "elderPriest", "missionary", "heretic", "spiritTide", "sealer"],
  }).setup();
  for (let turn = 0; turn < 24 && !g.winner; turn++) {
    const id = g.current;
    const obs = captureObservation(g, id, { actions: true });
    assert.equal(obs.players.length, 6);
    const enc = encodeEntities({ game: g, playerId: id, request: { type: "action" }, candidates: [] });
    assert.ok(enc && typeof enc === "object");
    g.startTurn(id, { ai: true });
    let guard = 0;
    while (!g.winner && g.turn.needsAction()) {
      assert.ok(++guard < 30, "AI action loop must make progress");
      const chosen = chooseAiAction(g, id);
      const command = chosen.type === "activate" ? { type: "activate" } : chosen;
      assert.ok(actionCandidates(g, id).some(c => JSON.stringify(c) === JSON.stringify(command)));
      runAiAction(g, id);
      g.assertCardLocations();
    }
    if (!g.winner) g.endTurn({ ai: true });
    g.assertCardLocations();
  }
  assert.equal(g.players[0].hero.id, "sinBishop");
  assert.equal(g.players[1].hero.id, "elderPriest");
  g.assertCardLocations();
});

function oracleGame(turn = 0) {
  const g = make("sinBishop", Array(5).fill("none"));
  run(g.turn.start(turn, { overflow: "first" }));
  const p = g.player(0);
  p.hero.state.devotion = 3;
  p.energy.crystal = 1;
  return g;
}

for (const spell of ["spiritualAuthority", "faithShackle"]) {
  test(spell + "：旧路标收到攻击赦罪的福音，转移后法术结束再次询问赦罪", () => {
    const g = oracleGame(), p = g.player(0), outer = g.turn.state;
    const cost = spell === "faithShackle" ? [take(g, 0, c => c.fate === "S")] : [];
    const atk = take(g, 0, c => c.type === "attack");
    const gift = take(g, 3);
    p.healing = 1;
    const seen = [];
    run(skill(g, 0, spell, cost), r => {
      const holder = p.hero.holder(g);
      if (["oracleAttack", "oracleTarget", "absolution"].includes(r.skillId))
        seen.push([r.skillId, holder, g.turn.state.actionType]);
      if (r.skillId === "gospel") return g.turn.state.actionType === "attack";
      return ask({
        oracle: true, oracleAttack: [p.hand.indexOf(atk)], oracleTarget: 1,
        absolution: holder === 5, absolutionTarget: 3, absolutionDiscard: [0],
        gospelHealing: 2, penance: false, eucharist: false,
      })(r);
    });
    assert.deepEqual(seen, [
      ["oracleAttack", 5, "spell"], ["oracleTarget", 5, "spell"],
      ["absolution", 5, "attack"], ["absolution", 4, "spell"],
    ]);
    assert.ok(g.player(5).hand.includes(gift));
    assert.equal(atk.location.zone, "discard");
    assert.equal(g.turn.state, outer);
    assert.ok(outer.completed);
    assert.equal(outer.attackCount, 1);
    assert.deepEqual(outer.pendingActions.map(a => a.sourceSkillId), cost.length ? [] : [spell]);
    g.assertCardLocations();
  });
}

test("神谕致胜不移动路标或追加法术", () => {
  const g = oracleGame();
  take(g, 0, c => c.type === "attack");
  for (let n = 0; n < g.player(1).handLimit; n++) take(g, 1);
  g.teams.blue.morale = 1;
  run(skill(g, 0, "spiritualAuthority"), ask({ oracle: true, oracleTarget: 1, absolution: false }));
  assert.equal(g.winner, "red");
  assert.equal(g.player(0).hero.holder(g), 5);
  assert.deepEqual(g.turn.state.pendingActions, []);
});

test("神谕无合法攻击不询问、不消耗", () => {
  for (const block of [null, "allowsCard", "allowsAction", "canAttackTarget"]) {
    const g = oracleGame(), p = g.player(0);
    if (block) {
      take(g, 0, c => c.type === "attack");
      const original = g[block].bind(g);
      g[block] = (...args) => block === "allowsAction" && args[1] !== "attack" && original(...args);
    }
    run(skill(g, 0, "spiritualAuthority"), r => {
      assert.notEqual(r.skillId, "oracle");
      return base(r);
    });
    assert.equal(p.hero.state.devotion, 3);
    assert.equal(p.hero.state.oracleUsed, false);
    assert.equal(p.hero.holder(g), 4);
  }
});

test("回合外神谕完整攻击周期与他人回合隔离", () => {
  const g = oracleGame(1), outer = g.turn.state;
  outer.attackCount = 2;
  outer.usedSkills.example = true;
  g.turn.addAttackAction({ sourceSkillId: "prior" });
  const before = structuredClone(outer);
  const events = [], trigger = g.trigger.bind(g);
  g.trigger = function* (timing, ...args) {
    if ([Timing.ATTACK_ACTION_START, Timing.ATTACK_ACTION_END].includes(timing)) {
      events.push(timing);
      assert.equal(this.turn.state.attackCount, 1);
      assert.equal(this.turn.state.usedSkills.example, undefined);
      if (timing === Timing.ATTACK_ACTION_START) {
        this.turn.state.usedSkills.local = true;
        this.turn.addAttackAction({ sourceSkillId: "nested" });
      }
    }
    yield* trigger(timing, ...args);
  };
  take(g, 0, c => c.type === "attack");
  run(g.player(0).hero.triggerOracle(g, g.player(0), { overflow: "first" }),
    ask({ oracle: true, oracleTarget: 1, absolution: false }));
  assert.deepEqual(events, [Timing.ATTACK_ACTION_START, Timing.ATTACK_ACTION_END]);
  assert.equal(g.turn.state, outer);
  assert.deepEqual(outer, before);
});

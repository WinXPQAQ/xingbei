import { createHeroScene, createMagicFusionScene, createBarrierGlassScene } from "./hero-scenes.js";
import { Game } from "../src/engine.js";

export const sceneNames = {
  "hero-delinquentGirl": "英雄：萝莉番长（喧哗上等翻牌）", "hero-butterflyDancer": "英雄：蝶舞者（0牌/0目标/盖牌）", "hero-adventurer": "英雄：冒险家（模式可行性）", "hero-witchHunter": "英雄：猎巫人（魔力瓶/单目标直点）", "hero-mystic": "英雄：神秘学者（言灵展示牌）", "hero-elementalist-full": "英雄：元素师（7主动技能栏）",
  "hero-assassin": "英雄：暗杀者", "hero-magicSwordsman": "英雄：魔剑士", "hero-adjudicator": "英雄：仲裁者", "hero-sage": "英雄：贤者", "hero-prayer": "英雄：祈祷师", "hero-heroicPuppet": "英雄：英灵人形",
  "magic-fusion-human": "融合魔弹：人类响应", "magic-fusion-ai": "融合魔弹：AI响应", "barrier-glass": "结界师：琉璃境明弃提示",
  "hero-saint": "英雄：圣女", "hero-holyLancer": "英雄：圣枪骑士", "hero-plagueMage": "英雄：瘟疫法师", "hero-elementalist": "英雄：元素师", "hero-valkyrie": "英雄：女武神", "hero-magicalGirl": "英雄：魔法少女",
  "hero-priest": "英雄：神官", "hero-guardianAngel": "英雄：守护天使", "hero-sealer": "英雄：封印师", "hero-marksman": "英雄：神箭手", "hero-windSwordmaster": "英雄：风之剑圣", "hero-berserker": "英雄：狂战士", opening: "六人开局", "hand-0": "零张手牌", "hand-1": "一张手牌", "hand-4": "四张手牌", "hand-6": "六张手牌",
  "opponent-draw": "对手摸牌", "poison-stack": "连续中毒", "shield-hit": "圣盾抵消", unable: "无法行动重摸", ending: "合成第五杯",
  target: "选牌与目标", unusable: "不可主动使用的牌", purchase: "购买", synthesize: "合成材料", refine: "提炼材料",
  "attack-empty": "无牌应战", "magic-empty": "无牌魔弹响应", attack: "应战链", "attack-switch": "应战切牌", magic: "魔弹响应", "magic-start": "魔弹发起", "magic-linked": "六人魔弹传递", weakness: "虚弱", statuses: "状态标记", overflow: "爆牌", end: "结束",
};

export function createScene(id, seed = 20260905) {
  if (id === "barrier-glass") return createBarrierGlassScene(seed);
  if (id.startsWith("magic-fusion-")) return createMagicFusionScene(id, seed);
  if (id.startsWith("hero-")) return createHeroScene(id, seed);
  const game = new Game({ seed, heroRules: false }).setup();
  const player = game.player(0);
  // Move actual card instances between zones; never invent or duplicate a card.
  const returnHand = member => { for (const card of [...member.hand]) game.moveCard(card.id, { zone: "deck" }); };
  returnHand(player);
  const take = (name, element, fate) => {
    const index = game.deck.findIndex(card => card.name === name && (!element || card.element === element) && (!fate || card.fate === fate));
    if (index < 0) throw new Error(`场景缺少牌：${name}`);
    game.moveCard(game.deck[index].id, { zone: "hand", playerId: player.id });
  };
  take("weakness", "water", "X"); take("earthStrike", "earth", "J"); take("weakness", "fire", "S"); take("windStrike", "wind", "X");
  const handSize = id.startsWith("hand-") ? Number(id.slice(5)) : id === "purchase" || id === "synthesize" ? 3 : id === "overflow" ? 8 : 4;
  if (handSize < player.hand.length) for (const card of player.hand.slice(handSize)) game.moveCard(card.id, { zone: "deck" });
  if (handSize > player.hand.length) game.draw(0, handSize - player.hand.length, { overflow: "defer" });
  if (["synthesize", "refine"].includes(id)) game.teams.red.achievements.push("gem", "gem", "crystal", "crystal");
  const statusCard = name => {
    const index = game.deck.findIndex(card => card.name === name);
    return game.deck[index];
  };
  if (id === "statuses") {
    const other = game.player(3);
    for (const name of ["holyShield", "weakness", "poison"]) game.attachCard(statusCard(name).id, other.id, { effectId: name, sourcePlayerId: 0 });
    player.energy = { gem: 1, crystal: 1 };
  }
  if (id === "weakness") game.attachCard(statusCard("weakness").id, player.id, { effectId: "weakness", sourcePlayerId: 1 });
  if (id === "unusable") {
    returnHand(player);
    take("holyLight"); take("holyLight"); take("earthStrike"); take("windStrike");
  }
  if (id === "magic") {
    returnHand(player);
    take("magicBullet"); take("holyLight"); take("earthStrike"); take("windStrike");
  }
  if (id === "attack-switch") {
    returnHand(player);
    take("earthStrike", "earth", "J"); take("earthStrike", "earth", "S"); take("windStrike"); take("holyLight");
  }
  if (["magic", "magic-empty", "attack", "attack-empty", "attack-switch"].includes(id)) {
    const opponent = game.player(["magic", "magic-empty"].includes(id) ? 5 : 1);
    returnHand(opponent);
    const name = ["magic", "magic-empty"].includes(id) ? "magicBullet" : "earthStrike";
    const index = game.deck.findIndex(card => card.name === name);
    game.moveCard(game.deck[index].id, { zone: "hand", playerId: opponent.id });
    game.current = opponent.id;
  }
  if (["attack-empty", "magic-empty"].includes(id)) { returnHand(player); take("poison"); take("weakness"); }
  if (["magic-start", "magic-linked"].includes(id)) {
    for (const member of game.players) returnHand(member);
    take("magicBullet"); take("holyLight");
    if (id === "magic-linked") {
      for (const member of game.players) {
        const index = member.id;
        if (index > 0) {
          const cardIndex = game.deck.findIndex(card => card.name === "magicBullet");
          game.moveCard(game.deck[cardIndex].id, { zone: "hand", playerId: member.id });
        }
      }
      game.current = 5;
    }
  }
  if (id === "poison-stack") {
    for (const card of game.deck.filter(card => card.name === "poison").slice(0, 2)) game.attachCard(card.id, 0, { effectId: "poison", sourcePlayerId: 1 });
  }
  if (id === "shield-hit") {
    returnHand(player); take("poison"); take("weakness"); take("poison"); take("weakness");
    game.attachCard(statusCard("holyShield").id, 0, { effectId: "holyShield", sourcePlayerId: 3 });
    const opponent = game.player(1); returnHand(opponent);
    const attack = game.deck.find(card => card.name === "earthStrike");
    game.moveCard(attack.id, { zone: "hand", playerId: 1 }); game.current = 1;
  }
  if (id === "unable") { returnHand(player); for (let i = 0; i < 4; i++) take("holyLight"); }
  if (id === "ending") {
    for (const card of player.hand.slice(3)) game.moveCard(card.id, { zone: "deck" });
    game.teams.red.achievements.push("gem", "gem", "crystal"); game.teams.red.cups = 4;
  }
  if (id === "opponent-draw") {
    const opponent = game.player(1); returnHand(opponent);
    for (const card of game.deck.filter(card => card.name === "holyLight").slice(0, 3)) game.moveCard(card.id, { zone: "hand", playerId: 1 });
    game.current = 1;
  }
  if (id === "end") { game.teams.red.cups = 5; game.winner = "red"; }
  game.assertCardLocations();
  game.log = [];
  return game;
}

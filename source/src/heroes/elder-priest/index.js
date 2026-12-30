import { Hero } from "../../hero-base.js";
import { ExclusiveCard } from "../../card.js";
import { Timing } from "../../timing.js";
import { ELEMENT_NAMES } from "../../cards.js";
import { choice, enemies, extraAction } from "../shared/actions.js";
import { coveredCards, discardHand, seatOrder } from "../shared/covered.js";
import { chooseVisibleCard, gainCard } from "../shared/compound.js";

export class ElderPriest extends Hero {
  constructor(enabled = true) {
    super({ id: "elderPriest", name: "古神祭祀" });
    this.state = {
      dreamCardId: null,
      dreamFace: null,
      revealedFace: null,
      enterDreamUsed: false,
      enteringDream: false,
      damagedEnemies: [],
    };
    if (!enabled) return;
    const hero = this;
    this.skills = [
      {
        id: "elderPrecept",
        name: "古神戒律",
        modifyHandLimit: limit =>
          hero.state.enteringDream
            ? 1000
            : hero.state.dreamFace && !hero.state.revealedFace
              ? Math.max(3, limit - 1)
              : limit,
      },
      {
        id: "elderPriestReset",
        name: "古神祭祀回合重置",
        ...this.bind("player", [Timing.TURN_BEFORE], "all"),
        resolve({ player, context }) {
          hero.state.enterDreamUsed = false;
          if (context.playerId === player.id) hero.state.damagedEnemies = [];
        },
      },
      {
        id: "dreamPhase",
        name: "梦境结算",
        ...this.onOwnTurn([Timing.TURN_START]),
        filter: () => !!hero.state.revealedFace,
        *resolve({ game, player, options }) {
          yield* hero.resolveCatastrophe(game, player, options);
        },
      },
      {
        id: "dreamRecord",
        name: "扭曲链接伤害记录",
        ...this.onDamage([Timing.DAMAGE_BEFORE], "actor"),
        priority: 100,
        filter: ({ game, player, context }) =>
          game.player(context.targetId).team !== player.team,
        resolve({ context }) {
          if (!hero.state.damagedEnemies.includes(context.targetId)) {
            hero.state.damagedEnemies.push(context.targetId);
          }
        },
      },
      {
        id: "twistedLink",
        name: "扭曲链接",
        ...this.onOwnTurn([Timing.TURN_END]),
        filter: () => hero.state.damagedEnemies.length > 0,
        *resolve({ game, player, options }) {
          if (!(yield* game.offerSkill(player.id, "twistedLink", "扭曲链接：我方各明弃1摸1，1张给目标对手，其余入梦兆"))) return;
          const target = yield* game.choosePlayer(player.id, hero.state.damagedEnemies, "扭曲链接：选择目标对手", { skillId: "twistedLinkTarget" });
          const ids = seatOrder(game, player.id, game.players.filter(p => p.team === player.team).map(p => p.id));
          const discarded = [];
          for (const id of ids) {
            discarded.push(...(yield* discardHand(game, id, 1, "twistedLinkDiscard", options, "public")));
          }
          for (const id of ids) {
            if (game.winner) return;
            yield* game.drawSteps(id, 1, options);
          }
          if (game.winner) return;
          const available = discarded.filter(c => c.location.zone === "discard");
          if (!available.length) return;
          const card = yield* chooseVisibleCard(game, player.id, available, "twistedLinkCard", "扭曲链接：选择1张弃牌加入对手手牌");
          yield* gainCard(game, target, card, "twistedLink", options);
          if (!game.winner && hero.active(game)) {
            hero.addOmens(game, player, available.filter(c => c !== card && c.location.zone === "discard"));
          }
        },
      },
      {
        id: "apocalypse",
        name: "天启",
        ...this.onOwnTurn([Timing.ACTIVATION]),
        activationEnablesAction: ({ game, player }) =>
          player.hand.length > 0 || game.hasOrdinaryContinuation(player.id),
        activationBlockedReason: ({ game, player }) =>
          !player.hand.length && !game.hasOrdinaryContinuation(player.id)
            ? "你将无法行动：空手且没有其他行动时不能发动天启"
            : null,
        filter: ({ game, player }) => hero.active(game) && hero.omens(player).length > 0,
        *resolve({ game, player, options }) {
          if (
            !(yield* game.offerSkill(
              player.id,
              "apocalypse",
              "天启：指定1种系别并展示梦兆堆顶牌",
              {
                blockedReason:
                  !player.hand.length && !game.hasOrdinaryContinuation(player.id)
                    ? "你将无法行动：空手且没有其他行动时不能发动天启"
                    : null,
              },
            ))
          )
            return;
          const element = yield* choice(
            player.id,
            "apocalypseElement",
            "天启：指定系别",
            Object.entries(ELEMENT_NAMES).map(([value, label]) => ({ value, label })),
          );
          const top = hero.omens(player).at(-1);
          game.logSkill(player.id, "apocalypse", `指定${ELEMENT_NAMES[element]}系，展示${game.describeCards([top], player.id)}`);
          game.recordPublicAction({
            type: "omenReveal",
            playerId: player.id,
            card: top.name,
            ...top.getTraits({ game, playerId: player.id }),
          });
          if (top.getTraits({ game, playerId: player.id }).elements.includes(element)) {
            const stones = game.stoneCounts(player.team);
            if (stones.total > 0) {
              const stoneChoices = [];
              if (stones.gem > 0) stoneChoices.push({ value: "gem", label: "移除1宝石" });
              if (stones.crystal > 0) stoneChoices.push({ value: "crystal", label: "移除1水晶" });
              const pick = stoneChoices.length === 1
                ? stoneChoices[0].value
                : yield* choice(player.id, "apocalypseStone", "天启：移除我方战绩区1星石", stoneChoices);
              game.discardCovered(player.id, top, { reveal: true, skillId: "apocalypse" });
              game.removeStones(player.team, { gem: Number(pick === "gem"), crystal: Number(pick === "crystal") });
              game.gainEnergy(player.id, "crystal");
              hero.flipIfEmpty(game, player);
            }
          } else {
            const allOmens = [...hero.omens(player)];
            for (const c of allOmens) game.moveCard(c.id, { zone: "hand", playerId: player.id });
            yield* game.drawSteps(player.id, 0, options);
            hero.flipIfEmpty(game, player);
          }
        },
      },
      {
        id: "doomsdayOmen",
        name: "末日梦兆",
        ...this.bind("target", [Timing.DAMAGE_AFTER], "all"),
        priority: -1,
        filter: ({ game, player, context }) =>
          hero.active(game) && hero.omens(player).length > 0 && context.actual > 0,
        *resolve({ game, player, context, options }) {
          const targetId = context.targetId;
          if (!(yield* game.offerSkill(player.id, "doomsdayOmen", "末日梦兆：令该角色弃1张牌并获得1个梦兆[强制]", { targetId }))) return;
          if (game.player(targetId).hand.length > 0) {
            yield* discardHand(game, targetId, 1, "doomsdayOmenDiscard", options, "hidden");
          }
          if (game.winner) return;
          const top = hero.omens(player).at(-1);
          if (top) {
            game.moveCard(top.id, { zone: "hand", playerId: targetId });
            yield* game.drawSteps(targetId, 0, options);
          }
          hero.flipIfEmpty(game, player);
        },
      },
      { id: "blissfulDream", name: "极乐梦境" },
      {
        id: "enterDream",
        name: "入梦",
        action: (game, player) =>
          !hero.state.enterDreamUsed && !hero.active(game) && !hero.state.revealedFace && game.canPayEnergy(player.id, "crystal")
            ? { type: "spell", energy: "crystal", targetCount: 0 }
            : null,
        *resolveAction({ game, player, options }) {
          hero.state.enterDreamUsed = true;
          yield* game.paySkillEnergy(player.id, "crystal");
          hero.state.enteringDream = true;
          try {
            yield* game.drawSteps(player.id, 6, options);
            if (game.winner) return;
            hero.state.dreamFace = yield* choice(player.id, "dreamFace", "选择极乐梦境背面", [
              { value: "thunderFire", label: "轰雷烈火" },
              { value: "earthWater", label: "地动怒涛" },
            ]);
            const dreamCard = game.cards.get(hero.state.dreamCardId);
            dreamCard.name = "blissfulDream";
            game.moveCard(hero.state.dreamCardId, { zone: "field" });
            const basicCount = Math.min(6, player.hand.filter(c => c.category === "basic").length);
            if (basicCount > 0) {
              const cs = yield* game.chooseHandCards(player.id, basicCount, c => c.category === "basic", {
                skillId: "dreamOmenCards",
                purpose: "reserve",
                title: `入梦：选择${basicCount}张基础牌洗混作为梦兆`,
              });
              hero.addOmens(game, player, cs);
            }
            hero.flipIfEmpty(game, player);
            yield* extraAction(game, player, "enterDreamAction");
          } finally {
            hero.state.enteringDream = false;
          }
          if (!game.winner) yield* game.drawSteps(player.id, 0, options);
        },
      },
      { id: "dominate", name: "支配" },
    ];
  }

  initialize(g, p) {
    if (!this.skills.length) return;
    this.state.dreamCardId = `blissfulDream:${p.id}`;
    g.registerCard(
      new ExclusiveCard({ id: this.state.dreamCardId, name: "blissfulDream", heroId: p.id }),
      { zone: "outside" },
    );
  }

  active(g) {
    return (
      !!this.state.dreamFace &&
      !this.state.revealedFace &&
      g.cards.get(this.state.dreamCardId)?.location.zone === "field"
    );
  }

  omens(p) {
    return coveredCards(p, "omen");
  }

  clear(g, p) {
    for (const c of [...this.omens(p)]) {
      g.discardCovered(p.id, c, { skillId: "blissfulDream" });
    }
    const card = g.cards.get(this.state.dreamCardId);
    if (card) {
      g.moveCard(card.id, { zone: "outside" });
      card.name = "blissfulDream";
    }
    this.state.dreamFace = null;
    this.state.revealedFace = null;
  }

  addOmens(g, p, cards) {
    const shuffled = [...new Set(cards)];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = Math.floor(g.random() * (i + 1));
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }
    const space = Math.max(0, 6 - this.omens(p).length);
    for (const c of shuffled.slice(0, space)) {
      g.coverCards(p.id, [c], "omen", { sources: ["hand", "discard", "deck"] });
      c.coveredVisibility = "concealed";
    }
  }

  flipIfEmpty(g, p) {
    if (!this.active(g) || this.omens(p).length > 0) return;
    const face = this.state.dreamFace;
    this.state.revealedFace = face;
    const card = g.cards.get(this.state.dreamCardId);
    card.name = face === "thunderFire" ? "thunderCatastrophe" : "earthCatastrophe";
    g.logSkill(p.id, "blissfulDream", `极乐梦境翻面为【${face === "thunderFire" ? "轰雷烈火" : "地动怒涛"}】`);
  }

  *resolveCatastrophe(g, p, options) {
    const face = this.state.revealedFace;
    if (!face) return;
    const elements = face === "thunderFire" ? ["thunder", "fire"] : ["earth", "water"];
    let both = false;
    if (g.canPayEnergy(p.id, "crystal") && (yield* g.offerSkill(p.id, "dominate", "支配：水晶，两项按自定顺序依次发动"))) {
      yield* g.paySkillEnergy(p.id, "crystal");
      both = true;
    }
    const first = yield* choice(
      p.id,
      "dreamOrder",
      both ? "选择先发动的系别" : "选择发动的系别",
      elements.map(value => ({ value, label: ELEMENT_NAMES[value] })),
    );
    try {
      for (const element of both ? [first, ...elements.filter(e => e !== first)] : [first]) {
        if (g.winner) return;
        const max = Math.min(3, p.hand.filter(c => c.getTraits({ game: g, playerId: p.id }).elements.includes(element)).length);
        const cs = yield* g.chooseCardSet(p.id, {
          counts: Array.from({ length: max + 1 }, (_, i) => i),
          cardsFilter: cards => cards.every(c => c.getTraits({ game: g, playerId: p.id }).elements.includes(element)),
          skillId: "dreamCost",
          title: `明弃0至${max}张${ELEMENT_NAMES[element]}系牌`,
        });
        if (cs.length) {
          g.discardCards(p.id, cs, { reason: "dreamCost" });
          yield* g.flushRuleEvents(options);
          yield* g.drawSteps(p.id, cs.length, options);
        }
        if (g.winner) return;
        const id = yield* g.choosePlayer(p.id, enemies(g, p), `${face === "thunderFire" ? "轰雷烈火" : "地动怒涛"}：法术伤害目标`, {
          skillId: "dreamTarget",
          context: { amount: cs.length + 1 },
        });
        const enemy = g.player(id);
        const count = enemy.hand.filter(c => c.getTraits({ game: g, playerId: id }).elements.includes(element)).length;
        const discard = yield* g.chooseCardSet(id, {
          counts: Array.from({ length: count + 1 }, (_, i) => i),
          cardsFilter: cards => cards.every(c => c.getTraits({ game: g, playerId: id }).elements.includes(element)),
          skillId: "dreamDefense",
          title: `可明弃${ELEMENT_NAMES[element]}系牌[展示]`,
        });
        if (discard.length) {
          g.discardCards(id, discard, { reason: "dreamDefense" });
          yield* g.flushRuleEvents(options);
        }
        if (!g.winner) {
          yield* g.damageSteps(id, cs.length + 1, {
            ...options,
            sourceId: p.id,
            damageType: "spell",
            skillId: "blissfulDream",
          });
        }
      }
    } finally {
      this.clear(g, p);
    }
  }
}

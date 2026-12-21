import { Hero } from "../../hero-base.js";
import { ExclusiveCard } from "../../card.js";
import { Timing } from "../../timing.js";
import { playableCards } from "../../playable-cards.js";
import { attackSteps } from "../../resolution/attack.js";
import { choice, targets, enemies } from "../shared/actions.js";
import { discardHand } from "../shared/covered.js";
import { gainCard } from "../shared/compound.js";

export class SinBishop extends Hero {
  constructor(enabled = true) {
    super({ id: "sinBishop", name: "大罪司教" });
    this.state = {
      devotion: 0,
      started: false,
      waypointCardId: null,
      confessedIds: [],
      authorityUsed: false,
      oracleUsed: false,
    };
    if (!enabled) return;
    const hero = this;
    this.skills = [
      {
        id: "sinBishopReset",
        name: "大罪司教回合重置",
        ...this.bind("player", [Timing.TURN_BEFORE], "all"),
        resolve() {
          hero.state.confessedIds = [];
          hero.state.authorityUsed = false;
          hero.state.oracleUsed = false;
        },
      },
      { id: "divineProxy", name: "神的代行" },
      {
        id: "divineGuidance",
        name: "神意指引",
        ...this.onOwnTurn([Timing.TURN_START]),
        filter: () => !hero.state.started,
        *resolve({ game, player, options }) {
          hero.state.started = true;
          yield* hero.place(game, player, hero.previous(game, player.id), false, options);
        },
      },
      {
        id: "faithShackle",
        name: "信仰之枷",
        action(game, player) {
          const holder = hero.holder(game);
          if (holder == null || hero.state.authorityUsed) return null;
          const nextHolder = hero.previous(game, holder);
          return {
            type: "spell",
            cardCount: 1,
            cardFilter: card => card.getTraits({ game, playerId: player.id, purpose: "cost" }).fates.includes("S"),
            targetCount: 0,
            relatedTargets: nextHolder != null ? [nextHolder] : [],
          };
        },
        *resolveAction({ game, player, cards, options }) {
          yield* hero.discardWithGospel(game, player, player.id, cards, "faithShackle", options, "public");
          yield* hero.transfer(game, player, options);
        },
      },
      {
        id: "absolution",
        name: "赦罪",
        timings: [Timing.ATTACK_HIT, Timing.SPELL_ACTION_END],
        bindings: [
          { role: "actor", timings: [Timing.ATTACK_HIT] },
          { role: "player", timings: [Timing.SPELL_ACTION_END] },
        ],
        filter: ({ game, player, timing, context }) =>
          (timing === Timing.SPELL_ACTION_END || hero.isActiveAttack(context)) &&
          game.players.some(p => p.id !== player.id && p.hand.length > 0),
        *resolve({ game, player, options }) {
          const validTargets = game.players.filter(p => p.id !== player.id && p.hand.length > 0).map(p => p.id);
          if (!validTargets.length) return;
          if (!(yield* game.offerSkill(player.id, "absolution", "赦罪：指定除你外目标角色弃1张牌[展示]，+1虔诚并可获得该牌+1治疗"))) return;
          const targetId = yield* game.choosePlayer(player.id, validTargets, "赦罪：选择弃牌目标", { skillId: "absolutionTarget" });
          const { cards, gospelClaimed } = yield* hero.discardWithGospel(game, player, targetId, null, "absolutionDiscard", options, "public");
          hero.gain(game, player, 1);
          const card = cards[0];
          if (card && !gospelClaimed && card.location.zone === "discard") {
            const take = yield* choice(
              player.id,
              "absolutionGain",
              "赦罪：是否将该弃牌加入手牌[强制]并+1治疗",
              [
                { value: true, label: "获得该牌并+1治疗" },
                { value: false, label: "不获得" },
              ],
              true,
              { cardId: card.id, targetId, revealedCards: [card] },
            );
            if (take) {
              yield* gainCard(game, player.id, card, "absolution", options);
              game.changeHealing(player.id, 1);
            }
          }
        },
      },
      { id: "oracle", name: "神谕" },
      { id: "gospel", name: "福音" },
      { id: "penance", name: "忏悔式" },
      {
        id: "spiritualAuthority",
        name: "属灵权柄",
        action(game, player) {
          const holder = hero.holder(game);
          if (holder == null || hero.state.authorityUsed || !game.canPayEnergy(player.id, "crystal")) return null;
          const nextHolder = hero.previous(game, holder);
          return {
            type: "spell",
            energy: "crystal",
            targetCount: 0,
            relatedTargets: nextHolder != null ? [nextHolder] : [],
          };
        },
        *resolveAction({ game, player, options }) {
          hero.state.authorityUsed = true;
          yield* game.paySkillEnergy(player.id, "crystal");
          yield* hero.transfer(game, player, options);
          game.turn.addAction({ type: "spell", sourceSkillId: "spiritualAuthority" });
        },
      },
      { id: "eucharist", name: "圣餐礼" },
    ];
  }

  initialize(g, p) {
    if (!this.skills.length) return;
    this.state.waypointCardId = `sinWaypoint:${p.id}`;
    if (!g.effects.has("sinWaypoint")) {
      g.registerEffect("sinWaypoint", { name: "路标", category: "exclusive" });
    }
    g.registerCard(
      new ExclusiveCard({ id: this.state.waypointCardId, name: "waypoint", heroId: p.id }),
      { zone: "outside" },
    );
  }

  holder(g) {
    const c = g.cards.get(this.state.waypointCardId);
    return c?.location.zone === "status" ? c.location.playerId : null;
  }

  followsPlayer(g) {
    return this.holder(g);
  }

  eligible(g) {
    return g.players.filter(p => !["missionary", "sinBishop"].includes(p.hero.id)).map(p => p.id);
  }

  previous(g, id) {
    const allowed = this.eligible(g);
    for (let n = 1; n < g.players.length; n++) {
      const next = (id - n + g.players.length) % g.players.length;
      if (allowed.includes(next)) return next;
    }
    return null;
  }

  gain(g, p, n) {
    const old = this.state.devotion;
    this.state.devotion = Math.min(4, old + n);
    g.logSkill(p.id, "absolution", `虔诚+${this.state.devotion - old}（${this.state.devotion}/4）`);
  }

  *discardWithGospel(g, bishop, discarderId, presetCards, skillId, options, visibility = "hidden") {
    let cards;
    if (presetCards) {
      cards = presetCards;
      if (cards.length) {
        g.discardCards(discarderId, cards, { reason: skillId, visibility });
        yield* g.flushRuleEvents(options);
      }
    } else {
      cards = yield* discardHand(g, discarderId, 1, skillId, options, visibility);
    }
    const card = cards[0];
    const holderId = this.holder(g);
    let gospelClaimed = false;
    if (
      card?.location.zone === "discard" &&
      bishop.healing > 0 &&
      holderId != null &&
      (yield* g.offerSkill(bishop.id, "gospel", "福音：移除1治疗，将该弃牌加入路标持有者手牌[强制]", {
        targetId: holderId,
        cardId: card.id,
        ...(visibility === "public" || discarderId === bishop.id ? { revealedCards: [card] } : {}),
      }))
    ) {
      g.changeHealing(bishop.id, -1);
      gospelClaimed = true;
      const team = g.player(holderId).team;
      const before = g.teams[team].morale;
      yield* gainCard(g, holderId, card, "gospel", options);
      if (!g.winner && g.teams[team].morale >= before) {
        const healId = yield* g.choosePlayer(
          bishop.id,
          targets(g).filter(t => t !== bishop.id),
          "福音：指定除你外目标角色+1治疗",
          { skillId: "gospelHealing" },
        );
        g.changeHealing(healId, 1);
      }
    }
    return { cards, gospelClaimed };
  }

  *triggerOracle(g, p, options) {
    if (g.winner || this.state.oracleUsed || this.state.devotion < 3) return;
    const isOwnTurn = g.turn.state?.playerId === p.id;
    const attackTargets = c => (isOwnTurn
      ? g.legalTargets(p.id, c)
      : c.legalTargets({ game: g, actor: p }).filter(id => g.canAttackTarget(p.id, id)));
    const attackable = playableCards(p).filter(c => c.type === "attack" && attackTargets(c).length > 0);
    if (!isOwnTurn && !attackable.length) return;
    if (!(yield* g.offerSkill(p.id, "oracle", "神谕：移除3虔诚，立即执行一次攻击行动"))) return;
    this.state.oracleUsed = true;
    this.state.devotion -= 3;
    g.logSkill(p.id, "oracle", "移除3虔诚，立即执行一次攻击行动");
    if (isOwnTurn) {
      g.turn.addAttackAction({ sourceSkillId: "oracle" });
      return;
    }
    const [atk] = yield* g.chooseHandCards(p.id, 1, c => attackable.includes(c), {
      skillId: "oracleAttack",
      title: "神谕：选择要打出的攻击牌",
    });
    if (!atk) return;
    const targetId = yield* g.choosePlayer(p.id, attackTargets(atk), "神谕：选择攻击目标", {
      skillId: "oracleTarget",
      context: { cardId: atk.id },
    });
    const resolutionCards = [];
    yield* attackSteps(g, p.id, playableCards(p).indexOf(atk), targetId, { ...options, resolutionCards, actionSourceSkillId: "oracle" });
    for (const id of resolutionCards) {
      if (g.cards.get(id).location.zone === "field") g.moveCard(id, { zone: "discard" }, { animate: false });
    }
    if (resolutionCards.length) g.recordPresentation("cleanup", { cardIds: resolutionCards, visibility: "public" });
    yield* g.trigger(Timing.CARDS_CLEANED_UP, { playerId: p.id, cardIds: resolutionCards }, options);
    if (p.pendingOverflow) yield { type: "overflow", player: p };
    yield* g.present();
  }

  *transfer(g, p, options, fromPenance = false) {
    if (g.winner) return;
    const currentHolder = this.holder(g);
    if (currentHolder == null) return;
    yield* this.triggerOracle(g, p, options);
    if (g.winner) return;
    const nextHolder = this.previous(g, this.holder(g) ?? currentHolder);
    yield* this.place(g, p, nextHolder, true, options, fromPenance);
  }

  *place(g, p, id, transferred, options, fromPenance = false) {
    if (id == null || g.winner) return;
    g.attachCard(this.state.waypointCardId, id, {
      effectId: "sinWaypoint",
      sourcePlayerId: p.id,
    });
    yield* this.eucharist(g, p, id, options);
    if (
      !g.winner &&
      transferred &&
      !fromPenance &&
      !this.state.confessedIds.includes(id) &&
      (yield* g.offerSkill(id, "penance", "忏悔式：摸2牌[强制]、我方水晶+1，转移路标，大罪司教弃1牌"))
    ) {
      this.state.confessedIds.push(id);
      yield* g.drawSteps(id, 2, options);
      if (g.winner) return;
      g.addStones(g.player(id).team, "crystal");
      yield* this.transfer(g, p, options, true);
      if (!g.winner && p.hand.length) {
        yield* this.discardWithGospel(g, p, p.id, null, "penanceCost", options, "hidden");
      }
    }
  }

  *eucharist(g, p, id, options) {
    if (g.winner || !g.canPayEnergy(p.id, "crystal")) return;
    const effects = g.player(id).getBasicEffects();
    if (!p.hand.length && !effects.length) return;
    if (!(yield* g.offerSkill(p.id, "eucharist", "圣餐礼：水晶，虔诚+1，弃牌放基础效果或收取基础效果+2虔诚", { targetId: id }))) return;
    yield* g.paySkillEnergy(p.id, "crystal");
    this.gain(g, p, 1);
    const choices = [];
    if (p.hand.length) choices.push({ value: "place", label: "明弃1牌，若为基础效果牌则放置于路标角色" });
    if (effects.length) choices.push({ value: "take", label: "收取路标角色1张基础效果并+2虔诚" });
    const mode = yield* choice(p.id, "eucharistMode", "圣餐礼", choices, choices[0]?.value, { targetId: id });
    if (mode === "take") {
      const cardId = yield* g.chooseBasicEffect(p.id, effects, "圣餐礼：收取基础效果", { skillId: "eucharistEffect" });
      g.removeEffect(cardId, { zone: "hand", playerId: p.id });
      this.gain(g, p, 2);
      yield* g.drawSteps(p.id, 0, options);
    } else {
      const { cards: [c], gospelClaimed } = yield* this.discardWithGospel(
        g,
        p,
        p.id,
        null,
        "eucharistCost",
        { ...options, context: { targetId: id } },
        "public",
      );
      if (
        !gospelClaimed &&
        c?.location.zone === "discard" &&
        ["poison", "weakness", "holyShield"].includes(c.name) &&
        g.canAttach(c, id, c.name)
      ) {
        g.attachCard(c.id, id, { effectId: c.name, sourcePlayerId: p.id, sourceSkillId: "eucharist" });
      }
    }
  }
}

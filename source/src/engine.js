import { actionRequired, canContinueWithHand, safeRemovalSets, knownRemovalBlocked, canContinueAfterEnergy, overflowChoices, legalOverflowDiscard } from './inability.js';
import { rememberSelection, resolveExposureTraits } from "./resolution/card-traits.js";
import { playableCards } from "./playable-cards.js";
import { cardSets, targetCounts, combinations } from "./card-sets.js";
import { PublicHistory } from "./ai/public-history.js";
import { logCard, skillLabel, effectLabel } from "./action-log.js";
import { chooseAiDiscard, chooseAiResponse, chooseAiRuleDecision } from "./ai.js";
import { initializeSealer } from "./heroes/sealer/index.js";
import { cardName, createDeck } from "./cards.js";

import { RuleError } from "./errors.js";
export { RuleError } from "./errors.js";
import { Card } from "./card.js";
import { Player } from "./player.js";
import { createDefaultHero, createHero, createHeroRoster } from "./hero.js";
import { BASIC_EFFECTS } from "./effects.js";
import { TurnFlow } from "./turn.js";
import { Timing } from "./timing.js";
import { TriggerRegistry } from "./triggers.js";
import { resolveSync, resolveAsync } from "./resolution/decisions.js";
export { Timing } from "./timing.js";

export const DEFAULT_NAMES = ["红一", "蓝一", "蓝二", "红二", "红三", "蓝三"];
export const DEFAULT_TEAMS = ["red", "blue", "blue", "red", "red", "blue"];
export const SEAT_LAYOUTS = Object.freeze([
  { id: "rbbrrb", label: "红蓝蓝红红蓝（标准CM）", isStandardCm: true, teams: ["red", "blue", "blue", "red", "red", "blue"] },
  { id: "rbrrbb", label: "红蓝红红蓝蓝", isStandardCm: false, teams: ["red", "blue", "red", "red", "blue", "blue"] },
  { id: "rbrbbr", label: "红蓝红蓝蓝红", isStandardCm: false, teams: ["red", "blue", "red", "blue", "blue", "red"] },
  { id: "rbbrbr", label: "红蓝蓝红蓝红", isStandardCm: false, teams: ["red", "blue", "blue", "red", "blue", "red"] },
  { id: "rrbbrb", label: "红红蓝蓝红蓝", isStandardCm: false, teams: ["red", "red", "blue", "blue", "red", "blue"] },
  { id: "rrbrbb", label: "红红蓝红蓝蓝", isStandardCm: false, teams: ["red", "red", "blue", "red", "blue", "blue"] },
]);

export function seatNamesForTeams(teams = DEFAULT_TEAMS) {
  const nums = ["一", "二", "三"];
  let r = 0, b = 0;
  return teams.map(team => (team === "red" ? `红${nums[r++]}` : `蓝${nums[b++]}`));
}

function seededRandom(seed) {
  let state = seed >>> 0;
  const random = () => ((state = (state * 1664525 + 1013904223) >>> 0) / 2 ** 32);
  random.clone = () => seededRandom(state);
  return random;
}

function shuffle(items, random) {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [items[i], items[j]] = [items[j], items[i]];
  }
  return items;
}

export const DamageType = Object.freeze({ ATTACK: "attack", SPELL: "spell" });
export const DiscardVisibility = Object.freeze({ PUBLIC: "public", HIDDEN: "hidden" });

export class Game {
  constructor({ names = null, teams = DEFAULT_TEAMS, seed = Date.now(), shuffleDeck = true, heroRules = true, heroIds = null, playerHeroId = null, playerSeat = 0, revealHiddenLogs = false, ruleVariant = 'standard' } = {}) {
    if (!['standard', 'morale-only-v1'].includes(ruleVariant)) throw new RuleError('Unknown rule variant');
    this.ruleVariant = ruleVariant;
    if (teams.length !== 6 || teams.filter(team => team === "red").length !== 3 || teams.filter(team => team === "blue").length !== 3) throw new RuleError("当前对局需要6名玩家，红蓝各3人");
    const resolvedNames = names ?? seatNamesForTeams(teams);
    if (resolvedNames.length !== 6) throw new RuleError("当前对局需要6名玩家，红蓝各3人");
    if (playerHeroId != null) {
      if (heroIds != null) throw new RuleError("不能同时指定玩家角色与完整角色阵容");
      try { heroIds = createHeroRoster(playerHeroId, playerSeat); }
      catch (error) { throw new RuleError(error.message); }
    }
    this.initialConfig = {seed,names:[...resolvedNames],teams:[...teams],heroIds,shuffleDeck,heroRules,ruleVariant};
    this.inabilityArchives = [];
    this.auditTrail = [];
    this.random = seededRandom(seed);
    this.publicHistory = new PublicHistory();
    this.players = resolvedNames.map((name, seat) => new Player({ id: seat, name, team: teams[seat], hero: heroIds ? createHero(heroIds[seat], heroRules) : createDefaultHero(seat, heroRules) }));
    for (const player of this.players) Object.defineProperty(player, "game", { value: this });
    this.teams = { red: { morale: 15, achievements: [], cups: 0 }, blue: { morale: 15, achievements: [], cups: 0 } };
    this.deck = []; this.discard = []; this.field = []; this.outside = [];
    this.cards = new Map();
    this.effects = new Map(Object.entries(BASIC_EFFECTS));
    this.skillDefinitions = new Map(); this.pendingRuleEvents = []; this.processingRuleEvents = false;
    this.formEpochs = new Map();
    this.pendingDamageSequences = [];
    this.triggers = new TriggerRegistry(this);
    this.presentationEnabled = false; this.presentationEvents = []; this.presentationSequence = 0;
    this.turn = new TurnFlow(this); this.timeline = [];
    for (const card of createDeck()) this.registerCard(card, { zone: "deck" });
    if (shuffleDeck) shuffle(this.deck, this.random);
    this.current = 0;
    this.winner = null;
    this.log = [];
    this.revealHiddenLogs = revealHiddenLogs;
    initializeSealer(this);
    for (const player of this.players) player.hero.initialize(this, player);
    for (const player of this.players) {
      this.triggers.registerHero(player);
      player.hero.onSkillsChanged = () => this.triggers.registerHero(player);
    }
  }

  replaceHero(playerId, heroId, sharedState = {}) {
    const player = this.player(playerId), previous = player.hero;
    previous.onSkillsChanged = null;
    player.hero = createHero(heroId);
    Object.assign(player.hero.state, sharedState);
    player.hero.initialize(this, player);
    this.triggers.registerHero(player);
    player.hero.onSkillsChanged = () => this.triggers.registerHero(player);
    this.log.push(`${previous.name}（${player.name}）替换为${this.actorLabel(player.id)}`);
    this.recordPublicAction({ type: "heroChanged", playerId, heroId });
    this.recordPresentation("heroChanged", { playerId, heroId });
    return player.hero;
  }

  takeDeckCard() {
    if (!this.deck.length && this.discard.length) {
      for (const card of [...this.discard]) this.moveCard(card.id, { zone: "deck" }, { animate: false });
      shuffle(this.deck, this.random);
      this.recordPresentation("shuffle");
      this.log.push("弃牌堆洗回牌库");
    }
    return this.deck.at(-1) ?? null;
  }

  *changeMoraleSteps(team, amount, options = {}) {
    const context = { team, amount, cause: options.cause ?? { type: "directMorale", skillId: options.skillId } };
    if (amount < 0) yield* this.trigger(Timing.MORALE_BEFORE, context, options);
    if (options.floor != null) context.amount = Math.max(context.amount, options.floor - this.teams[team].morale);
    const before = this.teams[team].morale;
    this.changeMorale(team, Math.min(amount < 0 ? 0 : Infinity, context.amount), { emit: false });
    context.amount = this.teams[team].morale - before;
    yield* this.present();
    if (context.amount) yield* this.trigger(Timing.MORALE_AFTER, context, options);
    return context.amount;
  }

  actorLabel(playerId) { const player = this.player(playerId); return `${player.hero.name}（${player.name}）`; }
  describeCards(cards, playerId, { hidden = false } = {}) {
    return hidden && !this.revealHiddenLogs ? "" : `（${cards.map(card => logCard(card, this, playerId)).join("、")}）`;
  }
  recordPublicAction(event) { this.publicHistory.action?.(event); }
  logSkill(playerId, skillId, detail) {
    this.recordPublicAction({type:'skillNote',playerId,skillId});
    const ownLabel = skillLabel(this.player(playerId), skillId);
    const label = ownLabel === skillId ? this.players.flatMap(p => p.getSkills()).find(({skill}) => skill.id === skillId)?.skill.name ?? ownLabel : ownLabel;
    this.log.push(`${this.actorLabel(playerId)}发动【${label}】${detail ? `：${detail}` : ""}`);
  }
  giveCards(playerId, targetId, cards, { visibility = "hidden" } = {}) {
    if (cards.some(card => card.location.zone !== "hand" || card.location.playerId !== playerId)) throw new RuleError("交出的牌必须来自本人手牌");
    this.recordPublicAction({type:'give',playerId,targetId,count:cards.length});
    const detail = this.describeCards(cards, playerId, { hidden: visibility !== "public" });
    for (const card of cards) this.moveCard(card.id, { zone: "hand", playerId: targetId }, { faceShown: visibility === "public" });
    this.log.push(`${this.actorLabel(playerId)}将${cards.length === 1 ? "一" : cards.length}张牌${detail}交给了${this.actorLabel(targetId)}`);
  }

  enablePresentation(onPresentation) { this.presentationEnabled = true; this.presentationEvents = []; this.onPresentation = onPresentation; }

  presentationSnapshot() {
    // Detached checkpoint snapshots prevent later rule steps leaking into a frame.
    const view = {
      players: this.players.map(player => ({ ...player.toJSON(), healingLimit: this.getHealingLimit(player.id), energyLimit: this.getEnergyLimit(player.id), hand: player.hand.map(card => ({ ...card.toJSON(), ...card.getTraits({ game: this, playerId: player.id, purpose: "hand" }) })) })),
      field: this.field.map(card => card.toJSON()), teams: this.teams, current: this.current, winner: this.winner,
      deckCount: this.deck.length, discardCount: this.discard.length,
    };
    return JSON.parse(JSON.stringify(view));
  }

  recordPresentation(type, data = {}) {
    if (!this.presentationEnabled) return;
    const event = JSON.parse(JSON.stringify({ sequence: ++this.presentationSequence, type, ...data }));
    this.presentationEvents.push({ ...event, view: this.presentationSnapshot() });
  }

  *present() {
    // A terminal rule request also stops headless resolution; animations are optional.
    if (this.winner) { yield { type: "gameOver", winner: this.winner, events: this.presentationEvents.splice(0) }; return; }
    if (this.presentationEvents.length) yield { type: "presentation", events: this.presentationEvents.splice(0) };
  }

  flushPresentation() {
    return resolveAsync(this.present(), () => null, this.onPresentation);
  }

  zone(location) {
    if (!location || !["deck", "discard", "hand", "covered", "field", "status", "outside"].includes(location.zone)) throw new RuleError("无效的牌区域");
    if (["hand", "status", "covered"].includes(location.zone)) {
      if (!Number.isInteger(location.playerId)) throw new RuleError("玩家区域需要明确玩家编号");
      const player = this.player(location.playerId);
      if (location.zone === "covered" && location.pile != null && typeof location.pile !== "string") throw new RuleError("无效盖牌种类");
      return location.zone === "hand" ? player.hand : location.zone === "covered" ? player.covered : player.statuses;
    }
    if (location.playerId != null) throw new RuleError("公共区域不能指定玩家");
    return { deck: this.deck, discard: this.discard, field: this.field, outside: this.outside }[location.zone];
  }

  registerCard(card, location) {
    if (!(card instanceof Card) || this.cards.has(card.id) || card.location) throw new RuleError("牌必须是尚未注册的唯一实体");
    if (card.category === "basic" && location?.zone !== "deck") throw new RuleError("基础牌注册时必须在抽牌堆");
    const destination = this.zone(location);
    if (location.zone === "status" && !this.canAttach(card, location.playerId, card.attachment?.effectId ?? card.name)) throw new RuleError("不能重复挂载该效果");
    this.cards.set(card.id, card);
    card.setLocation(location);
    if (location.zone === "status" && !card.attachment) card.attachment = { effectId: card.name, sourcePlayerId: null, sourceSkillId: null, data: {} };
    destination.push(card);
    if (location.zone === "status") this.triggers.registerCard(card);
    return card;
  }

  moveCard(cardId, destination, { animate = true, reason = null, targetId = null, visibility = DiscardVisibility.PUBLIC, covered = false, removal = false, faceShown = false } = {}) {
    if (!Object.values(DiscardVisibility).includes(visibility)) throw new RuleError("无效的弃牌可见性");
    const card = this.cards.get(cardId);
    if (!card) throw new RuleError(`不存在牌 ${cardId}`);
    destination = card.destinationForMove?.(destination, this) ?? destination;
    const next = this.zone(destination), previous = this.zone(card.location);
    if (destination.zone === "status") {
      if (!card.attachment || !this.canAttach(card, destination.playerId, card.attachment.effectId)) throw new RuleError("状态区需要合法且不重复的挂载效果");
    }
    const from = card.location;
    this.auditTrail.push({type:"move",cardId,from:{...from},to:{...destination},visibility,skillId:this.activeTrigger?.skillId,actorId:this.activeTrigger?.ownerId});
    if (destination.zone === "deck" || from.zone === "deck") card.lastHolderId = null;
    if (from.zone === "hand" || from.zone === "covered") card.lastHolderId = from.playerId;
    const publicTraits = !covered && from.zone === "hand" && (destination.zone === "field" || (destination.zone === "discard" && visibility === "public"))
      ? card.getTraits({ game: this, playerId: from.playerId, purpose: "public-observation" }) : null;
    const index = previous.indexOf(card);
    if (index < 0) throw new RuleError("牌位置与区域不一致");
    this.publicHandMemory?.move(card, from, destination, { faceShown, visibility });
    const preHandSize = from.zone === "hand" ? previous.length : null;
    this.publicFaceMemory?.move(card, from, destination, { faceShown, visibility, handSize: preHandSize });
    previous.splice(index, 1); next.push(card);
    this.publicHistory.move(from, destination, publicTraits);
    card.setLocation(destination);
    if (destination.zone !== "field") card.committedTraits = null;
    if (destination.zone !== "covered") card.coveredVisibility = null;
    card.discardVisibility = destination.zone === "discard" ? visibility : null;
    if (destination.zone !== "status") card.attachment = null;
    if (from.zone === "status" || destination.zone === "status") this.triggers.registerCard(card);
    for (const location of [from, destination]) if (location.zone === "hand") (this.changedHands ??= new Set()).add(location.playerId);
    card.pendingTraitSelection = null;
    card.onMoved?.(this, { from, to: card.location, removal });
    if (destination.zone === "discard" && ["hand","covered","field"].includes(from.zone) && Number.isInteger(card.lastHolderId)) {
      const context = { playerId: card.lastHolderId, cards: [card], visibility, origin: from.zone };
      (this.pendingDiscardEvents ??= []).push(context);
    }
    if (from.zone === 'hand' && (destination.zone !== 'hand' || destination.playerId !== from.playerId) && actionRequired(this,from.playerId) && this.activeTrigger) {
      const victim=this.player(from.playerId), selection=this.inabilitySelection;
      const ownChoice=selection && selection.triggerOwner===this.activeTrigger.ownerId && selection.triggerSkill===this.activeTrigger.skillId && selection.cardIds.includes(card.id) && selection.unsafe && selection.hadAlternative;
      const actorId=ownChoice ? from.playerId : this.activeTrigger.ownerId;
      if (!canContinueWithHand(this,from.playerId,victim.hand)) {
        const predictable=actorId===from.playerId || victim.hand.length===0;
        this.turn.state.inabilityCause={actorId,targetId:from.playerId,skillId:this.activeTrigger.skillId,predictable,
          basis:ownChoice?'discarderHadSafeAlternative':actorId===from.playerId?'ownKnownHand':'publicHandCount',
          cardId:card.id,remainingCount:victim.hand.length};
      }
    }
    if (animate) this.recordPresentation("move", { card: card.toJSON(), from, to: card.location, reason, targetId, visibility });
    return card;
  }

  // Move a complete batch first; resolve its reactions depth-first. Each nested
  // move drains its own batch, rather than consuming suspended sibling events.
  *flushCardMoves(options = {}) {
    const batch = (this.pendingCardMoves ??= []).splice(0);
    for (const event of batch) {
      if (this.winner) { yield* this.present(); return; }
      yield* event.card.resolveMove(this, event, options);
    }
  }

  registerEffect(id, definition) {
    if (this.effects.has(id)) throw new RuleError(`效果已注册 ${id}`);
    this.effects.set(id, { category: "basic", stackable: false, priority: 0, timings: [], ...definition });
  }

  canAttach(card, playerId, effectId) {
    const player = this.player(playerId), definition = this.effects.get(effectId);
    if (definition?.category === "basic" && player.hero.acceptsBasicEffect?.({game:this,player,card,effectId}) === false) return false;
    if (card.category === "basic" && (!definition || definition.category !== "basic")) return false;
    return card.category === "exclusive" || definition.stackable || !player.getStatus(effectId).some(existing => existing !== card);
  }

  attachCard(cardId, playerId, { effectId, sourcePlayerId = null, sourceSkillId = null, data = {} }) {
    const card = this.cards.get(cardId);
    if (!card || !this.canAttach(card, playerId, effectId)) throw new RuleError("目标已有该基础效果或效果未注册");
    const previous = card.attachment;
    card.attachment = { effectId, sourcePlayerId, sourceSkillId, data: { ...data } };
    try {
      const detail = this.describeCards([card], sourcePlayerId ?? playerId, { hidden: !!data.hidden });
      const moved = this.moveCard(card.id, { zone: "status", playerId }, { visibility: data.hidden ? "hidden" : "public" });
      this.recordPublicAction({type:'effect',sourceId:sourcePlayerId,targetId:playerId,effectId,result:'attached'});
      if (this.effects.get(effectId)?.category === 'basic') (this.pendingEffectEvents ??= []).push({ actorId: sourcePlayerId, targetId: playerId, playerId, card, effectId });
      this.log.push(`${sourcePlayerId == null ? "" : this.actorLabel(sourcePlayerId) + "将"}${effectLabel(this, effectId)}${detail}附加到${this.actorLabel(playerId)}，作为${card.category === "basic" ? "基础效果" : "专属牌"}`);
      return moved;
    }
    catch (error) { card.attachment = previous; throw error; }
  }

  removeEffect(cardId, destination = { zone: "discard" }) {
    const card = this.cards.get(cardId);
    if (card?.location.zone !== "status") throw new RuleError("这张牌没有挂载效果");
    const owner = card.location.playerId, effectId = card.attachment.effectId, name = effectLabel(this, effectId);
    const isHidden = !!card.attachment.data?.hidden;
    const detail = this.describeCards([card], owner, { hidden: isHidden });
    const moved = this.moveCard(cardId, destination, { visibility: isHidden ? DiscardVisibility.HIDDEN : DiscardVisibility.PUBLIC });
    this.recordPublicAction({type:'effect',playerId:owner,effectId,result:'removed'});
    this.log.push(`${this.actorLabel(owner)}的${name}${detail}被移除，${destination.zone === "hand" ? "收入" + this.actorLabel(destination.playerId) + "手牌" : destination.zone === "outside" ? "返回场外" : "进入弃牌堆"}`);
    return moved;
  }

  registerSkill(id, definition) {
    if (this.skillDefinitions.has(id)) throw new RuleError(`技能已注册 ${id}`);
    this.skillDefinitions.set(id, { priority: 0, ...definition, id });
    for (const player of this.players) {
      this.triggers.registerHero(player);
      for (const card of player.statuses) this.triggers.registerCard(card);
    }
  }

  modifyTraits(card, printed, context) {
    let traits = { elements: [...printed.elements], fates: [...printed.fates] };
    const modifiers = [];
    for (const player of this.players) {
      for (const { skill, sourceCard } of player.getSkills(context)) {
        const definition = typeof skill === "string" ? this.skillDefinitions.get(skill) : skill;
        if (definition?.modifyTraits) modifiers.push({ definition, player, sourceCard });
      }
    }
    if (modifiers.length > 1) modifiers.sort((a, b) => (a.definition.priority ?? 0) - (b.definition.priority ?? 0));
    for (const { definition, player, sourceCard } of modifiers) {
      if (definition.filter && !definition.filter({ game: this, player, card, sourceCard, context, ...context })) continue;
      traits = definition.modifyTraits({ game: this, player, card, sourceCard, context, ...context }, traits) ?? traits;
    }
    return { elements: [...new Set(traits.elements)], fates: [...new Set(traits.fates)] };
  }

  // Notify only after the entire skill (including nested draws/damage) finishes.
  *resolveSkillEffect(definition, payload, method = "resolve") {
    yield* this.flushCardMoves(payload.options);
    const before = this.players.map(p => ({ form: p.hero.state.form, epoch: this.formEpochs.get(p.id) ?? 0 }));
    const result = definition[method]?.(payload);
    if (result?.next) yield* result;
    else if (result?.then) yield { type: "promise", promise: result };
    yield* this.flushCardMoves(payload.options);
    for (const p of this.players) {
      if (!before[p.id].form && p.hero.state.form && (this.formEpochs.get(p.id) ?? 0) === before[p.id].epoch) {
        this.formEpochs.set(p.id, before[p.id].epoch + 1);
        yield* this.trigger(Timing.FORM_ENTERED, { actorId: p.id, form: p.hero.state.form, skillId: definition.id }, payload.options);
      }
    }
  }

  coverCards(playerId, cards, pile, { sources = ["hand", "field"], reveal = false, sourcePlayerId = playerId } = {}) {
    for (const card of cards) {
      if (!card || !sources.includes(card.location.zone) || (card.location.zone === "hand" && card.location.playerId !== sourcePlayerId)) throw new RuleError("盖牌来源无效");
    }
    const detail = this.describeCards(cards, playerId, { hidden: !reveal });
    if (reveal) this.queueExposure(playerId, cards.filter(c => c.location.zone === "hand"), { reason: "publicReserve" });
    for (const card of cards) {
      this.moveCard(card.id, { zone: "covered", playerId, pile }, { animate: false, covered: true, faceShown: reveal });
      if (card.location.zone !== "covered") continue;
      card.coveredVisibility = reveal ? "public" : "hidden";
      if (reveal) this.recordPublicAction({ type: "coveredReveal", playerId, card: card.name, ...card.getTraits({ game: this, playerId }) });
    }
    this.recordPublicAction({ type: "cover", playerId, count: cards.length });
    this.log.push(`${this.actorLabel(playerId)}放置${cards.length}张盖牌${detail}`);
  }
  coverDeck(playerId, count, pile) {
    const cards = [];
    for (let i = 0; i < count; i++) {
      if (!this.deck.length) {
        if (!this.discard.length) break;
        for (const c of [...this.discard]) this.moveCard(c.id, { zone: "deck" }, { animate: false });
        shuffle(this.deck, this.random);
      }
      const card = this.deck.at(-1);
      this.coverCards(playerId, [card], pile, { sources: ["deck"] }); cards.push(card);
    }
    return cards;
  }
  *chooseCoveredCard(playerId, pile, { skillId, title = "选择盖牌", optional = false, predicate = () => true, context = {} } = {}) {
    const cards = this.player(playerId).covered.filter(c => c.location.pile === pile && predicate(c));
    if (!cards.length) { if (optional) return null; throw new RuleError("没有可选盖牌"); }
    const choices = cards.map(c => ({ value: c.id, label: logCard(c, this, playerId) }));
    if (optional) choices.push({ value: null, label: "不发动" });
    const label = skillLabel(this.player(playerId), this.activeTrigger?.skillId ?? skillId);
    const heading = label === skillId ? this.player(playerId).hero.name : label;
    const id = yield { type: "effectChoice", playerId, skillId, title: title.includes(heading) ? title : `${heading}：${title}`, choices, optional,
      cardSelection: { min: 1, max: 1, cardIds: cards.map(card => card.id) },
      context: { ...this.activeTrigger?.context, ...context }, defaultValue: optional ? null : cards[0].id };
    if (optional && id === null) return null;
    const card = cards.find(c => c.id === id);
    if (!card) throw new RuleError("无效盖牌选择");
    return card;
  }
  discardCovered(playerId, card, { reveal = card.coveredVisibility === "public", skillId } = {}) {
    if (card.location.zone !== "covered" || card.location.playerId !== playerId) throw new RuleError("只能移除自己的盖牌");
    const detail = this.describeCards([card], playerId, { hidden: !reveal });
    // Covered cards never trigger seal, including when revealed as a cost.
    this.moveCard(card.id, { zone: "discard" }, { animate: false, covered: true, visibility: reveal ? "public" : "hidden" });
    if (reveal) this.recordPublicAction({ type: "coveredReveal", playerId, card: card.name, elements: [...card.getTraits({ game: this, playerId }).elements] });
    this.logSkill(playerId, skillId, `${reveal ? "展示并" : ""}移除1张盖牌${detail}`);
    this.recordPresentation("discard", { playerId, cards: [card.toJSON()], visibility: reveal ? "public" : "hidden", reason: skillId });
  }

  *trigger(timing, context, options = {}) {
    yield* this.flushCardMoves(options);
    if (this.winner) { yield* this.present(); return; }
    if (timing !== Timing.CARD_EXPOSED) yield* this.flushRuleEvents(options);
    yield* this.present();
    this.timeline.push({ timing, playerId: context.playerId ?? context.targetId, cardId: context.card?.id ?? null, point: context.point ?? null });
    if (timing === Timing.TURN_START) this.recordPublicAction({type:'turn',playerId:context.playerId});
    if (timing === Timing.TURN_START) this.publicHistory.append({ type: "turn" });
    if (timing === Timing.ATTACK_HIT) this.publicHistory.attack(context, this);
    const entries = this.triggers.get(timing, context);
    for (const entry of entries) {
      if (!entry.active) continue;
      if (entry.card && (entry.card.location.zone !== "status" || entry.card.location.playerId !== entry.player.id || this.effects.get(entry.card.attachment.effectId) !== entry.definition)) continue;
      if (entry.sourceCard && (entry.sourceCard.location.zone !== "status" || entry.sourceCard.location.playerId !== entry.player.id)) continue;
      if (timing === Timing.ACTIVATION && context.activationSelection !== undefined &&
          entry.player.id === context.playerId && entry.player.hero.getSkills().includes(entry.definition) &&
          entry.definition.id !== context.activationSelection) continue;
      const payload = { game: this, timing, context, options, ...entry };
      if (entry.definition.filter && !entry.definition.filter(payload)) continue;
      if (entry.card?.category === "basic" && this.players.some(owner => owner.hero.blocksBasicEffects?.({ game: this, player: owner, targetId: entry.player.id }))) continue;
      if (entry.card) {
        this.recordPresentation("effect", { playerId: entry.player.id, card: entry.card.toJSON(), effectId: entry.card.attachment.effectId });
        yield* this.present();
      }
      // Decision adapters whitelist the visible fields of this scoped event.
      // Nested triggers restore the suspended outer event, including on errors.
      const previousTrigger = this.activeTrigger;
      this.activeTrigger = { timing, context, ownerId: entry.player.id, skillId: entry.definition.id };
      // Losing a damage draw can strand an empty-handed activating player just
      // like losing their last card. Use public hand count, never hidden faces.
      const drawTarget = timing === Timing.DAMAGE_REDIRECT && context.actual > 0 &&
        this.turn.state?.phase === Timing.ACTIVATION && actionRequired(this, context.targetId) &&
        !this.player(context.targetId).hand.length ? context.targetId : null;
      try {
        const basicId = entry.card?.category === "basic" ? entry.card.attachment?.effectId : null;
        yield* this.resolveSkillEffect(entry.definition, payload);
        if (drawTarget !== null && (context.targetId !== drawTarget || context.actual <= 0) &&
            !this.player(drawTarget).hand.length && !canContinueWithHand(this, drawTarget, [])) {
          this.turn.state.inabilityCause = { actorId: entry.player.id, targetId: drawTarget,
            skillId: entry.definition.id, predictable: true, basis: 'publicEmptyHandDamageDrawRedirected',
            damageSkillId: context.skillId, redirectedTo: context.targetId, remainingCount: 0 };
        }
        if (basicId && entry.card.location.zone !== "status") { const event={playerId:entry.player.id,card:entry.card,effectId:basicId}; if(this.triggers.get(Timing.BASIC_EFFECT_RESOLVED,event).length) yield* this.trigger(Timing.BASIC_EFFECT_RESOLVED,event,options); }
      } finally { this.activeTrigger = previousTrigger; }
      yield* this.present();
      if (this.winner) break;
    }
  }

  assertCardLocations() {
    const seen = new Set();
    for (const location of [{ zone: "deck" }, { zone: "discard" }, { zone: "field" }, { zone: "outside" }, ...this.players.flatMap(player => [{ zone: "hand", playerId: player.id }, { zone: "status", playerId: player.id }, { zone: "covered", playerId: player.id }])]) {
      const expected = JSON.stringify(location);
      for (const card of this.zone(location)) {
        if (seen.has(card.id) || this.cards.get(card.id) !== card || JSON.stringify(card.location) !== (location.zone === "covered" ? JSON.stringify({ ...location, pile: card.location.pile }) : expected)) throw new RuleError("牌登记或位置不一致");
        if (location.zone !== "status" && card.attachment) throw new RuleError("非状态区牌不能承载挂载效果");
        seen.add(card.id);
      }
    }
    if (seen.size !== this.cards.size) throw new RuleError("登记牌不在任何区域");
    return true;
  }

  toJSON() {
    return { players: this.players, teams: this.teams, deck: this.deck, discard: this.discard, field: this.field, outside: this.outside,
      current: this.current, winner: this.winner, log: this.log, turn: this.turn.state, timeline: this.timeline };
  }

  setup(handSize = 4) {
    for (const player of this.players) this.draw(player.id, handSize, { overflow: "first" });
    return this;
  }

  player(id) {
    const player = this.players[Number(id)];
    if (!player) throw new RuleError(`不存在玩家 ${id}`);
    return player;
  }

  draw(id, count, { overflow = "first", moraleLoss = true, cause = { type: "directDraw" }, presentDraw = true } = {}) {
    const player = this.player(id);
    const cards = [];
    for (let i = 0; i < count; i++) {
      if (!this.deck.length) {
        if (!this.discard.length) break;
        for (const card of [...this.discard]) this.moveCard(card.id, { zone: "deck" }, { animate: false });
        this.recordPresentation("shuffle");
        shuffle(this.deck, this.random);
        this.log.push("弃牌堆洗回牌库");
      }
      cards.push(this.moveCard(this.deck.at(-1).id, { zone: "hand", playerId: id }, { animate: false }).toJSON());
    }
    if (count > 0) this.log.push(`${this.actorLabel(id)}摸${cards.length}张牌${this.describeCards(cards.map(card => this.cards.get(card.id)), id, { hidden: true })}${cause.type === "damage" ? "（伤害摸牌）" : "（非伤害摸牌）"}${cards.length < count ? `；牌库不足，原计划${count}张` : ""}`);
    if (presentDraw && cards.length) this.recordPresentation("draw", { playerId: id, cards });
    if (cards.length && this.turn.state?.playerId === id && this.turn.state.phase === Timing.ACTIVATION) { this.turn.state.randomActivationDraw = true; this.turn.state.inabilityCause = null; }
    const excess = Math.max(0, player.hand.length - player.handLimit);
    if (excess) {
      const policy = typeof overflow === "function" ? overflow(player, excess) : overflow;
      if (policy === "defer") {
        player.pendingOverflow = { moraleLoss, cause };
      } else {
        let indexes = policy;
        if (policy === "first") indexes = Array.from({ length: excess }, (_, index) => index);
        if (policy === "ai") indexes = chooseAiDiscard(this, id, excess);
        if (policy === "random") indexes = this.randomIndexes(player.hand.length, excess);
        if (typeof policy === "string") indexes = legalOverflowDiscard(this, id, indexes);
        this.resolveOverflow(id, indexes, { moraleLoss, cause });
      }
    }
    return cards.map(card => this.cards.get(card.id));
  }

  // draw() is the low-level move used by setup/fixtures. Gameplay uses this
  // decision-aware path so before-draw skills also run during nested damage.
  *drawSteps(playerId, count, options = {}) {
    yield* this.flushCardMoves(options);
    if (this.winner) { yield* this.present(); return; }
    const cause = options.cause ?? { type: "directDraw" };
    const context = { playerId, count, cause, specialAction: !!options.specialAction, damageContext: options.damageContext };
    const nestedOptions = { ...options };
    delete nestedOptions.moraleLoss; delete nestedOptions.attackContext; delete nestedOptions.useHealing;
    if (count > 0) yield* this.trigger(Timing.DRAW_BEFORE, context, nestedOptions);
    const supplied = context.replacementCards ?? [];
    for (const card of supplied) this.moveCard(card.id, { zone: "hand", playerId }, { animate: false });
    const rest = this.draw(playerId, Math.max(0, context.count - supplied.length), { ...options, cause, overflow: "defer", presentDraw: !supplied.length });
    const drawn = [...supplied, ...rest];
    if (supplied.length) {
      this.recordPresentation("draw", {
        playerId,
        cards: drawn.map(c => c.toJSON()),
        replacementCount: supplied.length,
        replacementSourceId: context.replacementSourceId ?? null,
        replacementLabel: context.replacementLabel ?? null,
      });
    }
    yield* this.present();
    const player = this.player(playerId);
    if (!player.pendingOverflow) return drawn;
    const excess = player.hand.length - player.handLimit;
    const policy = typeof options.overflow === "function" ? options.overflow(player, excess) : options.overflow ?? "first";
    if (this.turn.state?.phase === Timing.ACTIVATION) {
      const indexes=yield {type:'overflow',player,playerId,resolveInternally:true,
        title:`爆牌：弃${excess}张牌`,defaultValue:legalOverflowDiscard(this,playerId,Array.from({length:excess},(_,i)=>i))};
      // Legacy callers may already resolve an overflow in their callback.
      if (player.pendingOverflow) yield* this.overflowSteps(playerId,indexes,{...options,...player.pendingOverflow});
    } else if (policy === "defer") yield { type: "overflow", player };
    else {
      let indexes = policy === "ai" ? chooseAiDiscard(this, playerId, excess)
        : policy === "random" ? this.randomIndexes(player.hand.length, excess)
        : policy === "first" ? Array.from({ length: excess }, (_, index) => index) : policy;
      if (typeof policy === "string") indexes = legalOverflowDiscard(this, playerId, indexes);
      yield* this.overflowSteps(playerId, indexes, { ...options, ...player.pendingOverflow });
    }
    return drawn;
  }

  randomIndexes(length, count) {
    const available = Array.from({ length }, (_, index) => index);
    const selected = [];
    while (selected.length < count) selected.push(available.splice(Math.floor(this.random() * available.length), 1)[0]);
    return selected;
  }

  resolveOverflow(id, indexes, options = {}) {
    const events = [];
    const result = resolveSync(this.overflowSteps(id, indexes, { ...this.player(id).pendingOverflow, ...options }), request => this.automaticDecision(request, options), batch => { events.push(...batch); });
    this.presentationEvents.unshift(...events); return result;
  }
  resolveOverflowWithDecisions(id, indexes, options = {}) {
    return resolveAsync(this.overflowSteps(id, indexes, { ...this.player(id).pendingOverflow, ...options }), request => this.interactiveDecision(request, options), options.onPresentation ?? this.onPresentation);
  }
  *overflowSteps(id, indexes, { moraleLoss = true, cause = { type: "directDraw" }, ...options } = {}) {
    const player = this.player(id);
    const excess = Math.max(0, player.hand.length - player.handLimit);
    if (!excess) { delete player.pendingOverflow; return []; }
    if (!Array.isArray(indexes) || indexes.length !== excess || new Set(indexes).size !== excess || indexes.some(index => !Number.isInteger(index) || index < 0 || index >= player.hand.length)) throw new RuleError(`爆牌必须选择${excess}张不同的合法手牌`);
    if (!overflowChoices(this, id).canSelect(indexes)) throw new RuleError("你将无法行动，请保留可用手牌");
    const discardedDetails = this.describeCards(indexes.map(index => player.hand[index]), id, { hidden: true });
    const discarded = [...indexes].sort((a, b) => b - a).map(index => this.discardCard(player, index, { animate: false, visibility: "hidden" }));
    this.recordPresentation("discard", { playerId: id, cards: discarded.map(card => card.toJSON()), visibility: "hidden", reason: "overflow" });
    delete player.pendingOverflow;
    yield* this.flushCardMoves(options);
    const context = { playerId: id, team: player.team, amount: moraleLoss ? -excess : 0, cause, discarded };
    if (context.amount) {
      yield* this.trigger(Timing.MORALE_BEFORE, context, options);
      context.amount = Math.min(0, context.amount);
      if (Number.isFinite(cause.moraleLimit)) context.amount = Math.max(context.amount, -cause.moraleLimit);
      const before = this.teams[player.team].morale;
      this.changeMorale(player.team, context.amount, { emit: false });
      context.amount = this.teams[player.team].morale - before;
      if (context.amount) yield* this.trigger(Timing.MORALE_AFTER, context, options);
    }
    this.log.push(`${this.actorLabel(player.id)}爆牌，暗弃${discarded.length}张手牌${discardedDetails}；己方士气-${-context.amount}`);
    yield* this.present(); return discarded;
  }

  discardCard(player, index, options = {}) {
    if (!Number.isInteger(index) || index < 0 || index >= player.hand.length) throw new RuleError("无效的手牌编号");
    this.queueExposure(player.id, [player.hand[index]], { reason: "discard", visibility: options.visibility ?? "public", covered: options.covered ?? false });
    return this.moveCard(player.hand[index].id, { zone: "discard" }, options);
  }

  playCard(player, index, options = {}) {
    if (!Number.isInteger(index) || !playableCards(player)[index]) throw new RuleError("无效的手牌编号");
    const publicCard=playableCards(player)[index];
    this.recordPublicAction({type:'play',playerId:player.id,targetId:options.targetId,card:publicCard.name,elements:[...publicCard.getTraits({game:this,playerId:player.id}).elements],fates:[...publicCard.getTraits({game:this,playerId:player.id}).fates],uniqueSkills:[...publicCard.uniqueSkills]});
    this.log.push(`${this.actorLabel(player.id)}出牌${this.describeCards([playableCards(player)[index]], player.id)}`);
    this.queueExposure(player.id, [playableCards(player)[index]], { reason: "play", traits: options.traits ? [options.traits] : null });
    if (options.traits && publicCard.getTraits({ game: this, playerId: player.id }).elements.length > 1) publicCard.committedTraits = options.traits;
    const card = this.moveCard(playableCards(player)[index].id, { zone: "field" }, { reason: "play", targetId: options.targetId });
    options.resolutionCards?.push(card.id);
    return card;
  }

  changeMorale(team, amount, { emit = true } = {}) {
    if (this.winner) return;
    const before = this.teams[team].morale;
    const floor = Math.max(...this.players.map(player => player.hero.moraleFloor?.({ game: this, player, team }) ?? -Infinity));
    this.teams[team].morale = Math.min(15, amount < 0 ? Math.max(floor, before + amount) : before + amount);
    this.recordPublicAction({type:'morale',team,amount:this.teams[team].morale-before,count:this.teams[team].morale});
    this.log.push(`${team === "red" ? "红" : "蓝"}方士气${this.teams[team].morale - before >= 0 ? "+" : ""}${this.teams[team].morale - before}（${before}→${this.teams[team].morale}）`);
    this.recordPresentation("morale", { team, amount: this.teams[team].morale - before });
    this.checkWinner();
    const actual = this.teams[team].morale - before;
    if (emit && actual && !this.winner) (this.pendingMoraleEvents ??= []).push({ team, amount: actual });
  }

  gainCups(team, amount = 1) {
    if (this.winner || this.ruleVariant === 'morale-only-v1') return 0;
    this.teams[team].cups += amount;
    return amount;
  }

  checkWinner() {
    if (this.winner) return this.winner;
    const previous = this.winner;
    const cupVictory = this.ruleVariant === 'standard';
    if (this.teams.red.morale <= 0 || (cupVictory && this.teams.blue.cups >= 5)) this.winner = "blue";
    else if (this.teams.blue.morale <= 0 || (cupVictory && this.teams.red.cups >= 5)) this.winner = "red";
    if (this.winner && !previous) this.recordPresentation("winner", { team: this.winner });
    return this.winner;
  }

  knownRemovalBlocked(actorId, targetId, count) { return knownRemovalBlocked(this,actorId,targetId,count); }
  forfeitMaliciousInability(playerId, skillId, targetId = playerId, evidence = {}) {
    if (!actionRequired(this,targetId) || canContinueWithHand(this,targetId,this.player(targetId).hand)) return false;
    this.winner = this.player(playerId).team === 'red' ? 'blue' : 'red';
    this.logSkill(playerId, skillId, `造成${this.actorLabel(targetId)}必然无法行动，构成恶意无法行动，己方判负`);
    this.recordPublicAction({type:'forfeit',playerId,targetId,skillId,reason:'maliciousInability'});
    this.recordPresentation('winner', {team:this.winner});
    const archive=JSON.parse(JSON.stringify({version:1,initialConfig:this.initialConfig,reason:'maliciousInability',
      responsiblePlayerId:playerId,targetId,skillId,evidence,winner:this.winner,turn:this.turn.state,
      current:this.current,teams:this.teams,players:this.players.map(p=>p.toJSON()),cards:[...this.cards.values()],
      deck:this.deck.map(c=>c.id),discard:this.discard.map(c=>c.id),field:this.field.map(c=>c.id),log:this.log,auditTrail:this.auditTrail,publicHistory:this.publicHistory}));
    this.inabilityArchives.push(archive);
    this.onInabilityArchive?.(archive);
    return true;
  }
  *restoreRandomInability(playerId, options = {}) {
    if (!actionRequired(this,playerId) || canContinueWithHand(this,playerId,this.player(playerId).hand)) return;
    const cause=this.turn.state?.inabilityCause;
    if (cause?.predictable && this.forfeitMaliciousInability(cause.actorId,cause.skillId,playerId,cause)) return;
    if (this.player(playerId).hand.length && (this.turn.state?.randomActivationDraw || cause)) {
      yield* this.ensureActionableHand(playerId,options);
      return;
    }
    // Check only at the completed activation/action boundary. A random unusable
    // hand is refreshed above; an empty hand cannot be repaired by drawing zero.
    // Prefer a recorded external cause over blaming the active player.
    this.forfeitMaliciousInability(cause?.actorId ?? playerId, cause?.skillId ?? 'activation', playerId,
      cause ?? { basis:'activationEndedWithoutContinuation', responsibleBy:'activationInitiator',
        remainingCount:this.player(playerId).hand.length, randomActivationDraw:!!this.turn.state?.randomActivationDraw });
  }

  isUsableHandCard(playerId, card) { return this.legalTargets(playerId,card).length > 0; }
  usableHandCards(playerId) { return this.player(playerId).hand.filter(card=>this.isUsableHandCard(playerId,card)); }
  allowActivationRefresh(playerId, skillId) {
    if (!actionRequired(this,playerId)) return;
    // These hero flows explicitly permit the final hand to be unusable. An
    // intermediate discard/cover is not evidence of deliberate inability.
    this.turn.state.inabilityCause=null;
    this.turn.state.randomActivationDraw=true;
    this.auditTrail.push({type:'activationRefreshAllowed',playerId,skillId});
  }
  *ensureActionableHand(playerId, options = {}, {handOnly=false} = {}) {
    const actionable=()=>handOnly ? this.usableHandCards(playerId).length>0
      : canContinueWithHand(this,playerId,this.player(playerId).hand);
    while(actionRequired(this,playerId) && !actionable()) {
      if (!this.player(playerId).hand.length) {
        const cause=this.turn.state.inabilityCause;
        this.forfeitMaliciousInability(cause?.actorId ?? playerId,cause?.skillId ?? 'activation',playerId,
          cause ?? {basis:'emptyHandCannotRefresh',responsibleBy:'activationInitiator',remainingCount:0});
        return;
      }
      this.turn.state.inabilityCause=null;
      yield* this.exchangeUnableHandSteps(playerId,options);
      this.turn.state.inabilityCause=null;
    }
  }

  allowsAction(playerId, type, skillId = null) {
    const player = this.player(playerId);
    return player.hero.allowsAction({ game: this, player, type, skillId }) && player.statuses.every(card => this.effects.get(card.attachment.effectId)?.allowsAction?.({ game: this, player, type, skillId, card }) ?? true);
  }
  allowsCard(playerId, card, purpose = "action") {
    const player = this.player(playerId);
    return player.hero.allowsCard({ game: this, player, card, purpose });
  }
  canAttackTarget(actorId, targetId, isCounter = false) {
    const actor = this.player(actorId), player = this.player(targetId);
    return actor.team !== player.team && (actor.hero.allowsAttackTarget?.({game:this,actor,targetId,isCounter}) ?? true) && actor.statuses.every(card => this.effects.get(card.attachment.effectId)?.allowsAttackTarget?.({ game: this, actor, targetId, isCounter, card }) ?? true) && player.hero.canBeAttackTarget({ game: this, player, actor, isCounter });
  }
  legalTargets(actorId, card) {
    if (!this.allowsAction(actorId, card.type) || !this.allowsCard(actorId, card)) return [];
    if (this.turn.state && (this.turn.state.playerId !== actorId || !this.turn.canUse(card.type, card))) return [];
    return card.legalTargets({ game: this, actor: this.player(actorId) })
      .filter(id => card.type !== "attack" || this.canAttackTarget(actorId, id));
  }

  legalCards(actorId) {
    return playableCards(this.player(actorId))
      .map((card, index) => ({ card, index, targets: this.legalTargets(actorId, card) }))
      .filter(action => action.targets.length);
  }

  unusableCards(actorId) {
    return this.player(actorId).hand.filter(card => !this.legalTargets(actorId, card).length);
  }

  canRefreshUnableHand(actorId) {
    const state = this.turn.state;
    if (this.winner || this.players.some(player => player.pendingOverflow)) return false;
    if (state && (state.playerId !== actorId || state.skipped || state.completed || state.actionType || state.phase !== Timing.ACTION_PHASE_START)) return false;
    // Refinement does not prevent declaring inability. Exchange is a procedure,
    // not a special action: activation restrictions stay in force afterward.
    return this.player(actorId).hand.length > 0 && !this.legalCards(actorId).length && !this.legalSkillActions(actorId).length && !this.canDrawSpecial(actorId) && !(state && !state.activationDone && this.activationSuppliers(actorId).length);
  }

  canDrawSpecial(actorId) {
    const player = this.player(actorId);
    return this.allowsAction(actorId, "special") && (!this.turn.state || (this.turn.state.playerId === actorId && this.turn.canUse("special"))) && player.hand.length <= 3 && player.hand.length + 3 <= player.handLimit;
  }

  stoneCounts(team) {
    const stones = this.teams[team].achievements;
    return {
      gem: stones.filter(stone => stone === "gem").length,
      crystal: stones.filter(stone => stone === "crystal").length,
      total: stones.length,
    };
  }

  synthesisOptions(team) {
    const stones = this.stoneCounts(team);
    if (stones.total < 3) return { automatic: false, choices: [] };
    const choices = [0, 1, 2, 3].filter(gem => gem <= stones.gem && 3 - gem <= stones.crystal);
    if (!this.players.some(player => (player.team !== team && ["adventurer", "trickAdventurer"].includes(player.hero.id))
      || (player.team === team && ["trickAdventurer", "delinquentGirl"].includes(player.hero.id))))
      return { automatic: true, gemCount: choices[0], choices: [choices[0]] };
    if (choices.length === 1) return { automatic: true, gemCount: choices[0], choices };
    return { automatic: false, choices };
  }

  addStones(team, type, count = 1) {
    const stones = this.teams[team].achievements;
    const added = Math.max(0, Math.min(count, 5 - stones.length));
    for (let i = 0; i < added; i++) stones.push(type);
    if(added)this.recordPublicAction({type:'stones',team,gem:type==='gem'?added:0,crystal:type==='crystal'?added:0});
    if (added) this.recordPresentation("stones", { team, kind: type, amount: added });
    return added;
  }

  validateStoneRemoval(team, { gem = 0, crystal = 0 }) {
    const counts = this.stoneCounts(team);
    if (!Number.isInteger(gem) || !Number.isInteger(crystal) || gem < 0 || crystal < 0 || gem > counts.gem || crystal > counts.crystal) throw new RuleError("战绩区没有足够的星石");
  }

  removeStones(team, { gem = 0, crystal = 0 }) {
    this.validateStoneRemoval(team, { gem, crystal });
    for (const [type, count] of [["gem", gem], ["crystal", crystal]]) {
      for (let i = 0; i < count; i++) {
        const index = this.teams[team].achievements.indexOf(type);
        this.teams[team].achievements.splice(index, 1);
      }
    }
    this.recordPresentation("stones", { team, amount: -(gem + crystal), gem, crystal });
  }

  hasOrdinaryContinuation(playerId) {
    return this.legalCards(playerId).length > 0 || this.legalSkillActions(playerId).some(entry => ["attack", "spell"].includes(entry.spec.type) && !entry.spec.requiresActivation);
  }
  canActivate(playerId) {
    const state = this.turn.state;
    if (this.winner || !state || state.playerId !== playerId || state.activationDone || state.completed || state.skipped || state.actionType) return false;
    if (this.legalCards(playerId).length || this.legalSkillActions(playerId).some(entry => ["attack", "spell"].includes(entry.spec.type))) return true;
    // Activation may itself supply cards, energy or an action-enabling form.
    // Do not prune those routes merely because no action is available yet.
    return this.activationSuppliers(playerId).length > 0;
  }
  activationChoices(playerId) {
    const player = this.player(playerId), context = this.turn.state;
    if (!context || context.playerId !== playerId || context.activationDone) return [];
    const ownSkills = new Set(player.hero.getSkills());
    return this.triggers.get(Timing.ACTIVATION, context).filter(entry =>
      entry.player.id === playerId && ownSkills.has(entry.definition)).flatMap(entry => {
      const skill = entry.definition;
      const payload = {game:this, player, context, timing:Timing.ACTIVATION};
      if (skill.filter && !skill.filter(payload)) return [];
      const blockedReason = skill.activationBlockedReason?.(payload) ??
        (!this.hasOrdinaryContinuation(playerId) && !skill.activationEnablesAction?.(payload) ? '你将无法行动' : null);
      return [{id:skill.id, name:skill.name, blockedReason}];
    });
  }
  activationSuppliers(playerId) {
    const context=this.turn.state, player=this.player(playerId);
    return this.triggers.get(Timing.ACTIVATION, context).filter(entry => entry.player.id===playerId &&
      entry.definition.activationEnablesAction?.({game:this,player,context}) &&
      (!entry.definition.filter || entry.definition.filter({game:this,player,timing:Timing.ACTIVATION,context})))
      .map(entry=>entry.definition);
  }

  *activateSteps(playerId, options = {}) { yield* this.turn.activate(playerId, options); }
  activate(playerId, options = {}) { return resolveSync(this.activateSteps(playerId, options), request => this.automaticDecision(request, options)); }
  activateAsync(playerId, options = {}) { return resolveAsync(this.activateSteps(playerId, options), request => this.interactiveDecision(request, options), options.onPresentation ?? this.onPresentation); }
  wouldLoseActionAfterEnergy(playerId, kind, count = 1) {
    return actionRequired(this,playerId) && !canContinueAfterEnergy(this,playerId,kind,count);
  }
  purchase(actorId, options = {}) { return resolveSync(this.purchaseSteps(actorId, options), request => this.automaticDecision(request, options)); }
  synthesize(actorId, gemCount, options = {}) { return resolveSync(this.synthesizeSteps(actorId, gemCount, options), request => this.automaticDecision(request, options)); }
  refine(actorId, stones, options = {}) { return resolveSync(this.refineSteps(actorId, stones, options), request => this.automaticDecision(request, options)); }
  refreshUnableHand(actorId, options = {}) { return resolveSync(this.refreshUnableHandSteps(actorId, options), request => this.automaticDecision(request, options)); }
  skipExtraActions(playerId) {
    if (this.turn.state?.playerId !== playerId || !this.turn.state.completed) throw new RuleError("当前不能结束额外行动");
    this.turn.state.pendingActions = [];
    this.log.push(`${this.actorLabel(playerId)}放弃剩余额外行动`);
  }
  executeAction(actorId, action, options = {}) {
    if (action.type === "activate") return this.activateAsync(actorId, { ...options, plan: action.plan, intent:action.intent });
    if (action.type === "play") return this.playWithDecisions(actorId, action.index, action.targetId, options);
    let steps;
    if (action.type === "purchase") steps = this.purchaseSteps(actorId, options);
    else if (action.type === "synthesize") steps = this.synthesizeSteps(actorId, action.gemCount, options);
    else if (action.type === "refine") steps = this.refineSteps(actorId, action.stones, options);
    else if (action.type === "skill") steps = this.skillActionSteps(actorId, action, options);
    else if (action.type === "refresh") steps = this.refreshUnableHandSteps(actorId, options);
    else throw new RuleError("未知行动");
    return resolveAsync(steps, request => this.interactiveDecision(request, options), options.onPresentation ?? this.onPresentation);
  }

  *purchaseSteps(actorId, options = {}) {
    if (!this.canDrawSpecial(actorId)) throw new RuleError("购买需要可执行特殊行动、手牌不超过3张，且摸3张后不超过手牌上限");
    if (this.winner) throw new RuleError("游戏已经结束");
    yield* this.turn.beginAction(actorId, "special");
    yield* this.drawSteps(actorId, 3, { ...options, specialAction: true });
    const player = this.player(actorId);
    const reward = player.hero.purchaseStones?.() ?? { gem: 1, crystal: 1 };
    const gems = this.addStones(player.team, "gem", reward.gem);
    const crystals = this.addStones(player.team, "crystal", reward.crystal);
    this.log.push(`${this.actorLabel(player.id)}执行购买，摸3张牌；己方战绩区获得${gems}个宝石和${crystals}个水晶${gems + crystals < 2 ? "（战绩区上限5个）" : ""}`);
    yield* this.present();
    if (this.player(actorId).pendingOverflow) yield { type: "overflow", player: this.player(actorId) };
    yield* this.present();
    yield* this.turn.endAction(options);
  }

  *synthesizeSteps(actorId, gemCount, options = {}) {
    if (!this.canDrawSpecial(actorId)) throw new RuleError("合成需要可执行特殊行动、手牌不超过3张，且摸3张后不超过手牌上限");
    const player = this.player(actorId);
    const counts = this.stoneCounts(player.team);
    if (counts.total < 3) throw new RuleError("合成需要3个星石");
    if (!Number.isInteger(gemCount) || gemCount < 0 || gemCount > 3) throw new RuleError("合成的宝石数量必须为0至3");
    const crystalCount = 3 - gemCount;
    this.validateStoneRemoval(player.team, { gem: gemCount, crystal: crystalCount });
    if (this.winner) throw new RuleError("游戏已经结束");
    yield* this.turn.beginAction(actorId, "special");
    this.removeStones(player.team, { gem: gemCount, crystal: crystalCount });
    yield* this.drawSteps(actorId, 3, { ...options, specialAction: true });
    const cups = this.gainCups(player.team);
    this.recordPublicAction({type:'synthesize',playerId:actorId,team:player.team,gem:gemCount,crystal:crystalCount,count:this.teams[player.team].cups});
    if (cups) this.recordPresentation("cup", { team: player.team, playerId: actorId, amount: cups });
    this.checkWinner();
    const enemyTeam = player.team === "red" ? "blue" : "red";
    this.log.push(`${this.actorLabel(player.id)}消耗${gemCount}个宝石、${crystalCount}个水晶执行合成，摸3张牌；${cups ? `己方星杯+1${this.winner ? '，达成胜利' : ''}` : '训练规则：不增加星杯'}`);
    if (!this.winner) {
      const moraleChange = yield* this.changeMoraleSteps(enemyTeam, -1, { ...options, cause: { type: "synthesize", actorId } });
      this.log.push(`${this.actorLabel(player.id)}的合成${moraleChange < 0 ? `使对方士气${moraleChange}` : '士气下降被抵挡'}`);
    }
    this.checkWinner();
    yield* this.present();
    if (this.player(actorId).pendingOverflow) yield { type: "overflow", player: this.player(actorId) };
    yield* this.present();
    yield* this.turn.endAction(options);
  }

  canRefine(playerId) {
    if (this.turn.state && this.turn.state.playerId !== playerId) return false;
    const player = this.player(playerId);
    return !this.winner && player.hero.canRefine?.() !== false && this.allowsAction(playerId, "special") && this.turn.canUse("special") && player.energy.gem + player.energy.crystal < this.getEnergyLimit(playerId) && this.stoneCounts(player.team).total > 0;
  }

  *refineSteps(actorId, { gem = 0, crystal = 0 }, options = {}) {
    if (!this.canRefine(actorId)) throw new RuleError("当前不能提炼");
    const player = this.player(actorId);
    const total = gem + crystal;
    if (!Number.isInteger(gem) || !Number.isInteger(crystal) || total < 1 || total > 2) {
      throw new RuleError("提炼必须选择1至2个星石");
    }
    if (player.energy.gem + player.energy.crystal + total > this.getEnergyLimit(actorId)) throw new RuleError(`角色能量上限为${this.getEnergyLimit(actorId)}`);
    this.validateStoneRemoval(player.team, { gem, crystal });
    if (this.winner) throw new RuleError("游戏已经结束");
    yield* this.turn.beginAction(actorId, "special");
    this.removeStones(player.team, { gem, crystal });
    player.energy.gem += gem;
    player.energy.crystal += crystal;
    this.recordPresentation("energy", { playerId: actorId, gem, crystal });
    if (this.turn.state) this.turn.state.refinedStones = { gem, crystal };
    this.recordPublicAction({type:'refine',playerId:actorId,gem,crystal});
    this.log.push(`${this.actorLabel(player.id)}提炼${gem}个宝石、${crystal}个水晶；个人能量变为${player.energy.gem}宝石、${player.energy.crystal}水晶`);
    yield* this.present();
    if (this.player(actorId).pendingOverflow) yield { type: "overflow", player: this.player(actorId) };
    yield* this.present();
    yield* this.turn.endAction(options);
  }

  *refreshUnableHandSteps(actorId, options = {}) {
    if (!this.canRefreshUnableHand(actorId)) throw new RuleError("未满足无法行动条件");
    yield* this.exchangeUnableHandSteps(actorId,options);
  }
  *exchangeUnableHandSteps(actorId, options = {}) {
    const player = this.player(actorId);
    if (this.winner) throw new RuleError("游戏已经结束");
    const count = player.hand.length;
    if (!count) throw new RuleError("无法行动但无手牌可换，需核查当前规则状态");
    const revealed = player.hand.map(cardName).join("、");
    const cards = player.hand.map(card => card.toJSON());
    while (player.hand.length) this.discardCard(player, 0, { animate: false });
    this.recordPresentation("discard", { playerId: actorId, cards, reason: "refresh", visibility: DiscardVisibility.PUBLIC });
    yield* this.drawSteps(actorId, count, { ...options, moraleLoss: false });
    this.log.push(`${this.actorLabel(player.id)}无法行动，展示并弃置全部手牌：${revealed}；重摸${count}张`);
    if (player.hero.refreshCovered) yield* player.hero.refreshCovered(this, player, options);
    yield* this.flushRuleEvents(options);
    yield* this.present();
    if (this.player(actorId).pendingOverflow) yield { type: "overflow", player: this.player(actorId) };
    yield* this.present();
  }

  queueExposure(playerId, cards, { reason = "show", visibility = "public", covered = false, traits = null } = {}) {
    if (visibility !== "public" || covered || !cards.length) return;
    if (this.publicHandMemory) for (const card of cards) {
      if (card.location.zone === "hand" && card.location.playerId === playerId)
        this.publicHandMemory.reveal(playerId, card, reason);
    }
    if (this.publicFaceMemory) this.publicFaceMemory.revealBatch(playerId, cards);
    this.pendingRuleEvents.push({ playerId, cards: [...cards], traits: traits ?? cards.map(card => card.getTraits({ game: this, playerId, purpose: "exposure" })), selections: cards.map(c => c.pendingTraitSelection ?? null), origin: "hand", visibility, covered, reason });
  }
  *flushRuleEvents(options = {}) {
    yield* this.flushCardMoves(options);
    if (this.processingRuleEvents) return;
    this.processingRuleEvents = true;
    try {
      while (!this.winner && (this.pendingDiscardEvents?.length || this.pendingEffectEvents?.length || this.pendingRuleEvents.length || this.pendingMoraleEvents?.length || this.pendingHealingEvents?.length || this.pendingHealingChanges?.length || this.changedHands?.size)) {
        if (this.pendingDiscardEvents?.length) {
          const batch = this.pendingDiscardEvents.splice(0), groups = new Map();
          for (const event of batch) { const key = `${event.playerId}:${event.visibility}`; const previous = groups.get(key); if (previous) previous.cards.push(...event.cards); else groups.set(key,event); }
          for (const event of groups.values()) if (this.triggers.get(Timing.CARDS_DISCARDED,event).length) yield* this.trigger(Timing.CARDS_DISCARDED,event,options);
        }
        else if (this.pendingEffectEvents?.length) { const event=this.pendingEffectEvents.shift(); if (this.triggers.get(Timing.BASIC_EFFECT_ATTACHED,event).length) yield* this.trigger(Timing.BASIC_EFFECT_ATTACHED,event,options); }
        else if (this.pendingRuleEvents.length) {
          const event = this.pendingRuleEvents.shift();
          yield* resolveExposureTraits(this, event);
          yield* this.trigger(Timing.CARD_EXPOSED, event, options);
          for (const c of event.cards) c.pendingTraitSelection = null;
        }
        else if (this.pendingMoraleEvents?.length) yield* this.trigger(Timing.MORALE_AFTER, this.pendingMoraleEvents.shift(), options);
        else if (this.pendingHealingChanges?.length) yield* this.trigger(Timing.HEALING_CHANGED, this.pendingHealingChanges.shift(), options);
        else if (this.pendingHealingEvents?.length) yield* this.trigger(Timing.HEALING_OVERFLOW, this.pendingHealingEvents.shift(), options);
        else {
          const playerId = this.changedHands.values().next().value;
          this.changedHands.delete(playerId);
          if (this.triggers.get(Timing.HAND_CHANGED, { playerId }).length) yield* this.trigger(Timing.HAND_CHANGED, { playerId }, options);
        }
      }
    }
    finally { this.processingRuleEvents = false; }
  }
  *showCardsSteps(playerId, cards, options = {}) {
    if (cards.some(card => card.location.zone !== "hand" || card.location.playerId !== playerId)) throw new RuleError("只能展示本人手牌");
    this.log.push(`${this.actorLabel(playerId)}展示${cards.map(cardName).join("、")}`);
    this.queueExposure(playerId, cards, options); yield* this.flushRuleEvents(options);
  }

  *choosePlayer(playerId, targets, title, metadata = {}) {
    const id = yield { type: "playerChoice", playerId, title, ...metadata, choices: targets.map(id => ({ value: id, label: `${this.player(id).name} · ${this.player(id).hero.name}` })), defaultValue: targets.includes(playerId) ? playerId : targets[0] };
    if (!targets.includes(id)) throw new RuleError("无效的目标选择"); return id;
  }
  *chooseBasicEffect(playerId, cards, title, metadata = {}) {
    const effects = cards.filter(card => card.location.zone === "status" && card.category === "basic");
    if (!effects.length) throw new RuleError("没有基础效果可以选择");
    return yield* this.chooseStatusEffect(playerId, effects, title, metadata);
  }
  *chooseStatusEffect(playerId, effects, title, metadata = {}) {
    if (!effects.length || effects.some(card => card.location.zone !== "status"))
      throw new RuleError("没有可选择的在场效果");
    const choices = effects.map((card, index) => ({
      value: card.id,
      label: `${this.player(card.location.playerId).name}：${this.effects.get(card.attachment.effectId)?.name ?? card.attachment.effectId} · ${index + 1}${card.attachment.sourcePlayerId == null ? "" : "（来自" + this.player(card.attachment.sourcePlayerId).name + "）"}`,
    }));
    const id = yield {type:"effectChoice", playerId, title, ...metadata, choices, defaultValue:choices[0].value};
    if (!choices.some(choice => choice.value === id)) throw new RuleError("无效的在场效果");
    return id;
  }
  *removeBasicEffectSteps(cardId, actorId, options = {}) {
    const card = this.cards.get(cardId);
    if (card?.category !== "basic" || card.location.zone !== "status") throw new RuleError("只能移除基础效果");
    const targetId = card.location.playerId;
    this.removeEffect(cardId);
    yield* this.trigger(Timing.BASIC_EFFECT_REMOVED, { actorId, targetId, card }, options);
  }

  legalSkillActions(playerId) {
    if (this.turn.state && this.turn.state.playerId !== playerId) return [];
    const player = this.player(playerId);
    return player.getSkills().flatMap(({ skill }) => {
      const definition = typeof skill === "string" ? this.skillDefinitions.get(skill) : skill;
      if (!definition?.action) return [];
      const spec = definition.action(this, player);
      if (!spec || !this.allowsAction(playerId, spec.type, definition.id) || !this.turn.canUse(spec.type) || (spec.energy && !this.canPayEnergy(playerId, spec.energy))) return [];
      if (!cardSets(player.hand, spec).some(cards => targetCounts(spec, cards.length).some(count => (spec.targets?.length ?? 0) >= count))) return [];
      return [{ skillId: definition.id, name: definition.name, spec }];
    });
  }
  skillActionSpec(playerId, action) {
    const player = this.player(playerId);
    const definition = player.getSkills().map(({ skill }) => typeof skill === "string" ? this.skillDefinitions.get(skill) : skill).find(skill => skill?.id === action.skillId);
    return definition?.action?.(this, player, action) ?? null;
  }
  *skillActionSteps(playerId, action, options = {}) {
    if (this.winner) throw new RuleError("游戏已经结束");
    const player = this.player(playerId);
    const entry = this.legalSkillActions(playerId).find(entry => entry.skillId === action.skillId);
    if (!entry) throw new RuleError("当前不能发动此行动技能");
    const spec = this.skillActionSpec(playerId, action);
    if (!spec) throw new RuleError("技能选项无效");
    const cards = (action.cardIds ?? []).map(id => this.cards.get(id));
    const targetIds = action.targetIds ?? [];
    const validateSelection = current => {
      if (!current || !this.allowsAction(playerId, current.type, action.skillId) ||
        (current.energy && !this.canPayEnergy(playerId, current.energy))) throw new RuleError("此技能费用或选项已不可用，请重新选择行动");
      if (action.mode != null && !current.modes?.some(mode => mode.value === action.mode)) throw new RuleError("无效技能模式");
      if (!(current.cardCounts ?? [current.cardCount ?? 0]).includes(cards.length) || new Set(cards).size !== cards.length ||
        cards.some(card => !card || card.location.zone !== "hand" || card.location.playerId !== playerId || !(current.cardFilter?.(card) ?? true)) ||
        !(current.cardsFilter?.(cards) ?? true)) throw new RuleError("技能手牌费用无效");
      if (!targetCounts(current, cards.length).includes(targetIds.length) || new Set(targetIds).size !== targetIds.length ||
        targetIds.some(id => !current.targets.includes(id))) throw new RuleError("技能目标无效");
    };
    validateSelection(spec);
    const definition = player.getSkills().map(({ skill }) => typeof skill === "string" ? this.skillDefinitions.get(skill) : skill).find(skill => skill.id === action.skillId);
    const validateAction = () => validateSelection(this.skillActionSpec(playerId, action));
    yield* this.turn.beginAction(playerId, spec.type, null, { ...options, validateAction, actionEnergyCost: spec.energy ? 1 : 0, actionHealingCost: spec.healingCost ?? 0, actionCardIds: cards.map(card => card.id), actionSkillId: action.skillId, actionTargetIds: targetIds });
    validateAction();
    rememberSelection(this, playerId, cards, cs => cs.every(c => spec.cardFilter?.(c) ?? true) && (spec.cardsFilter?.(cs) ?? true));
    if (this.turn.state) this.turn.state.skillId = definition.id;
    for(const targetId of targetIds.length?targetIds:[playerId])this.recordPublicAction({type:'skillAction',playerId,skillId:definition.id,targetId});
    this.recordPresentation("skill", { playerId, skillId: definition.id, label: definition.name });
    this.logSkill(playerId, definition.id, `${targetIds.length ? "目标：" + targetIds.map(id => this.actorLabel(id)).join("、") : "作用于自身"}${action.mode ? `；${spec.modes?.find(mode => mode.value === action.mode)?.label ?? action.mode}` : ""}`);
    const resolutionCards = [];
    yield* this.resolveSkillEffect(definition, { game: this, player, cards, targetIds, action, options: { ...options, resolutionCards } }, "resolveAction");
    for (const id of resolutionCards) if (this.cards.get(id).location.zone === "field") this.moveCard(id, { zone: "discard" }, { animate: false });
    if (resolutionCards.length) this.recordPresentation("cleanup", { cardIds: resolutionCards, visibility: "public" });
    yield* this.trigger(Timing.CARDS_CLEANED_UP, { playerId, cardIds: resolutionCards }, options);
    if (player.pendingOverflow) yield { type: "overflow", player };
    yield* this.present();
    yield* this.turn.endAction(options);
  }

  *chooseHandCards(playerId, count, predicate = () => true, { title = "选择手牌", optional = false, purpose = "discard", recipientId = null, skillId = null, context = null, preserveAction = false, preserveUsable = false } = {}) {
    const player = this.player(playerId);
    const valid = player.hand.flatMap((card, index) => predicate(card) ? [index] : []);
    if (valid.length < count) { if (optional) return null; throw new RuleError("没有足够的合法手牌"); }
    const usable=preserveUsable ? this.usableHandCards(playerId) : [];
    const keepSets=usable.length ? combinations(valid,count).filter(set=>usable.some(card=>!set.includes(player.hand.indexOf(card)))) : null;
    if (keepSets && !keepSets.length) { if(optional)return null;throw new RuleError("必须保留至少一张可使用的手牌"); }
    const safeSets = keepSets ?? (preserveAction && purpose === 'discard' && actionRequired(this,playerId) ? safeRemovalSets(this,playerId,count,valid) : null);
    const validSets = safeSets?.length ? safeSets : null;
    const indexes = yield { type: "cardChoice", playerId, count, valid:validSets ? [...new Set(validSets.flat())] : valid, validSets, purpose, recipientId, skillId, context, cards: player.hand, title, optional, defaultValue: optional ? null : validSets?.[0] ?? valid.slice(0, count) };
    if (validSets && indexes != null && !validSets.some(set=>set.length===indexes.length && set.every(i=>indexes.includes(i)))) throw new RuleError('你将无法行动');
    if (optional && indexes == null) return null;
    if (!Array.isArray(indexes) || indexes.length !== count || new Set(indexes).size !== count || indexes.some(index => !valid.includes(index))) throw new RuleError("无效的手牌选择");
    const selected = indexes.map(index => player.hand[index]);
    this.auditTrail.push({type:'cardChoice',playerId,skillId,cardIds:selected.map(c=>c.id)});
    if (purpose === 'discard' && actionRequired(this,playerId)) {
      const safe=safeRemovalSets(this,playerId,count,valid);
      this.inabilitySelection={playerId,cardIds:selected.map(c=>c.id),hadAlternative:safe.length>0,
        unsafe:!safe.some(set=>set.length===indexes.length && set.every(i=>indexes.includes(i))),
        triggerOwner:this.activeTrigger?.ownerId,triggerSkill:this.activeTrigger?.skillId};
    }
    rememberSelection(this, playerId, selected, cs => cs.every(predicate));
    return selected;
  }
  *chooseCardSet(playerId, { counts, cardsFilter, skillId, title = "选择手牌", optional = false, context = null }) {
    const player = this.player(playerId);
    const sets = cardSets(player.hand, { cardCounts: counts, cardsFilter });
    if (!sets.length) {
      if (optional) return null;
      throw new RuleError("没有符合条件的手牌组合");
    }
    const validSets = sets.map(cards => cards.map(card => player.hand.indexOf(card)));
    const indexes = yield { type: "cardChoice", playerId, skillId, title, optional, context,
      count: null, counts, validSets, valid: [...new Set(validSets.flat())],
      defaultValue: optional ? null : validSets[0] };
    if (optional && indexes == null) return null;
    if (!Array.isArray(indexes) || new Set(indexes).size !== indexes.length ||
      !validSets.some(set => set.length === indexes.length && set.every(index => indexes.includes(index)))) throw new RuleError("无效的手牌组合");
    const selected = indexes.map(index => player.hand[index]);
    rememberSelection(this, playerId, selected, cardsFilter);
    return selected;
  }
  discardCards(playerId, cards, { visibility = "public", reason = "skillCost", covered = false } = {}) {
    const player = this.player(playerId);
    if (cards.some(card => card.location.zone !== "hand" || card.location.playerId !== playerId)) throw new RuleError("弃牌必须来自本人手牌");
    const detail = this.describeCards(cards, playerId, { hidden: visibility === "hidden" || covered });
    if(visibility==='public'&&!covered)for(const card of cards)this.recordPublicAction({type:'discard',playerId,card:card.name,elements:[...card.getTraits({game:this,playerId}).elements]});
    else this.recordPublicAction({type:'discard',playerId,count:cards.length});
    this.queueExposure(playerId, cards, { visibility, reason, covered });
    for (const card of cards) this.moveCard(card.id, { zone: "discard" }, { animate: false, visibility, covered });
    this.recordPresentation("discard", { playerId, cards: cards.map(card => card.toJSON()), visibility, reason });
    this.log.push(`${this.actorLabel(playerId)}${visibility === "hidden" ? "暗弃" : covered ? "盖牌明弃" : "明弃"}${cards.length}张手牌${detail}`);
    if (player.hand.length <= player.handLimit) delete player.pendingOverflow;
  }

  *offerSkill(playerId, skillId, title, context = {}) {
    const blockedReason = context.blockedReason ?? null;
    const required = !blockedReason && (context.required === true || (this.turn.state?.requiredActivationSkill === skillId && this.turn.state.playerId === playerId));
    const selectedActivation = this.activeTrigger?.timing === Timing.ACTIVATION && this.turn.state?.activationSelection === skillId;
    const value = selectedActivation && !blockedReason ? true : yield { type: "skillChoice", required, activationPlan: this.turn.state?.activationPlan ?? null, blockedReason, playerId, skillId, title:blockedReason ? `${title}：${blockedReason}` : title, context, ...(context.revealedCards ? { revealedCards: context.revealedCards } : {}), energy: { ...this.player(playerId).energy }, reservedEnergy: this.turn.state?.reservedEnergy ?? 0, reservedHealing: this.turn.state?.reservedHealing ?? 0, reservedCardIds: this.turn.state?.reservedCardIds ?? [], reservedSkillId: this.turn.state?.reservedSkillId ?? null,
      choices: [...(blockedReason ? [] : [{ value: true, label: "发动" }]), ...(required ? [] : [{ value: false, label: "不发动" }])], defaultValue: required };
    this.auditTrail.push({type:'skillChoice',playerId,skillId,value,blockedReason});
    if (blockedReason) return false;
    if (required && value !== true) throw new RuleError("已选择此启动路线，必须执行其供给行动条件的技能");
    // Declined offers may reveal hidden eligibility (e.g. a wind attack in hand).
    if(value===true)this.recordPublicAction({type:'skillResponse',playerId,skillId,accepted:true,targetId:context.targetId});
    if (value) { this.logSkill(playerId, skillId, context.targetId != null ? `目标：${this.actorLabel(context.targetId)}` : ""); this.recordPresentation("skill", { playerId, skillId, label: title }); }
    return value === true;
  }

  canPayEnergy(playerId, kind, count = 1) {
    const energy = this.player(playerId).energy;
    return (kind === "gem" ? energy.gem : energy.gem + energy.crystal) >= count;
  }
  payEnergy(playerId, kind, count = 1) {
    if (!Number.isInteger(count) || count < 0 || !this.canPayEnergy(playerId, kind, count)) throw new RuleError("个人能量不足");
    const energy = this.player(playerId).energy;
    const crystals = kind === "gem" ? 0 : Math.min(count, energy.crystal);
    energy.crystal -= crystals; energy.gem -= count - crystals;
    this.recordPublicAction({type:'energy',playerId,gem:-(count-crystals),crystal:-crystals});
    this.log.push(`${this.actorLabel(playerId)}消耗${count - crystals}宝石、${crystals}水晶；剩余${energy.gem}宝石、${energy.crystal}水晶`);
    this.recordPresentation("energy", { playerId, gem: -(count - crystals), crystal: -crystals });
  }
  *paySkillEnergy(playerId, kind, count = 1, { skillId, alwaysChoose = false, allowedPayments = null } = {}) {
    if (!this.canPayEnergy(playerId, kind, count)) throw new RuleError("个人能量不足");
    if (kind === "gem") { this.payEnergy(playerId, kind, count); return; }
    const energy = this.player(playerId).energy;
    const choices = Array.from({ length: count + 1 }, (_, gem) => ({ value: { gem, crystal: count - gem }, label: `${gem}宝石 ${count - gem}水晶` }))
      .filter(choice => choice.value.gem <= energy.gem && choice.value.crystal <= energy.crystal &&
        (!allowedPayments || allowedPayments.some(payment => payment.gem === choice.value.gem && payment.crystal === choice.value.crystal)));
    if (!choices.length) throw new RuleError("你将无法行动：没有可保留后续行动的支付方式");
    const selected = choices.length === 1 && !alwaysChoose ? choices[0].value : yield { type: "energyChoice", playerId, skillId, title: skillId === "charge" ? "充能：选择支付的能量" : "选择个人能量支付技能费用", choices, defaultValue: choices[0].value };
    if (!choices.some(choice => choice.value.gem === selected?.gem && choice.value.crystal === selected?.crystal)) throw new RuleError("无效的能量支付方式");
    energy.gem -= selected.gem; energy.crystal -= selected.crystal;
    this.recordPublicAction({type:'energy',playerId,gem:-selected.gem,crystal:-selected.crystal});
    this.log.push(`${this.actorLabel(playerId)}消耗${selected.gem}宝石、${selected.crystal}水晶；剩余${energy.gem}宝石、${energy.crystal}水晶`);
    this.recordPresentation("energy", { playerId, gem: -selected.gem, crystal: -selected.crystal });
  }
  gainEnergy(playerId, kind, amount = 1) {
    if (this.winner) return 0;
    if (!["gem", "crystal"].includes(kind) || !Number.isInteger(amount) || amount < 0) throw new RuleError("无效能量");
    const p = this.player(playerId), added = Math.max(0, Math.min(amount, this.getEnergyLimit(playerId)-p.energy.gem-p.energy.crystal));
    p.energy[kind] += added;
    if (added) { this.recordPublicAction({type:"energy",playerId,gem:kind==="gem"?added:0,crystal:kind==="crystal"?added:0}); this.recordPresentation("energy",{playerId,[kind]:added}); }
    this.log.push(`${this.actorLabel(playerId)}获得${added}${kind === "gem" ? "宝石" : "水晶"}（个人能量上限${this.getEnergyLimit(playerId)}）`);
    return added;
  }
  getEnergyLimit(playerId) {
    return this.player(playerId).getSkills().reduce((limit, { skill }) =>
      (typeof skill === "string" ? this.skillDefinitions.get(skill) : skill)?.modifyEnergyLimit?.(limit, { game: this, playerId }) ?? limit, 3);
  }
  getHealingLimit(playerId) {
    return this.player(playerId).getSkills().reduce((limit, { skill }) => (typeof skill === "string" ? this.skillDefinitions.get(skill) : skill)?.modifyHealingLimit?.(limit, { game: this, playerId }) ?? limit, 2);
  }
  changeHealing(playerId, amount, { limit = this.getHealingLimit(playerId) } = {}) {
    if (this.winner) return 0;
    const player = this.player(playerId);
    if (amount > 0 && this.players.some(owner => owner.hero.blocksHealing?.({ game: this, player: owner, targetId: playerId }))) {
      this.log.push(`${this.actorLabel(playerId)}本回合无法获得治疗`); return 0;
    }
    const actual = amount > 0 ? Math.max(0, Math.min(amount, limit - player.healing)) : -Math.min(-amount, player.healing);
    const before = player.healing;
    player.healing += actual;
    if(actual)this.recordPublicAction({type:'healingChange',playerId,amount:actual,count:player.healing});
    if (amount) this.log.push(`${this.actorLabel(playerId)}治疗${actual >= 0 ? "+" : ""}${actual}（${before}→${player.healing}${amount > actual && amount > 0 ? `；上限${limit}，未增加${amount - actual}` : ""}）`);
    if (actual) {
      this.recordPresentation("healing", { playerId, amount: actual });
      (this.pendingHealingChanges ??= []).push({ playerId, amount: actual, before, after: player.healing, heroId: player.hero.id });
    }
    if (amount > actual && amount > 0) (this.pendingHealingEvents ??= []).push({ playerId, team: player.team, amount: amount - actual });
    return actual;
  }

  *adjustHandSteps(playerId, desired, options = {}) {
    const player = this.player(playerId), count = Math.min(desired, player.handLimit);
    if (player.hand.length > count) {
      const cards = yield* this.chooseHandCards(playerId, player.hand.length - count, () => true, { skillId: options.skillId, title: `调整手牌至${count}张` });
      this.discardCards(playerId, cards, { visibility: "hidden", reason: "handAdjustment" });
    } else if (player.hand.length < count) {
      // Hand adjustment gains cards directly; it is not a draw skill/window.
      this.draw(playerId, count - player.hand.length, { overflow: "defer", moraleLoss: false, cause: { type: "handAdjustment", skillId: options.skillId } });
    }
    this.log.push(`${this.actorLabel(playerId)}将手牌调整为${player.hand.length}张`);
    yield* this.flushRuleEvents(options); yield* this.present();
  }

  // Only already declared, public damage belongs here. Future random draws and
  // unchosen effects must never be exposed as a predicted continuation.
  getPendingDamage() {
    return this.pendingDamageSequences.slice().reverse().flatMap((frame, depth) =>
      frame.remaining.map(hit => ({ ...hit, depth })));
  }

  *damageSequenceSteps(hits, options = {}) {
    const frame = { remaining: hits.map(({ targetId, amount }) => ({
      targetId, amount, sourceId: options.sourceId ?? null,
      damageType: options.damageType, skillId: options.skillId ?? null,
    })) };
    this.pendingDamageSequences.push(frame);
    try {
      while (frame.remaining.length && !this.winner) {
        const hit = frame.remaining.shift();
        yield* this.damageSteps(hit.targetId, hit.amount, options);
      }
    } finally {
      this.pendingDamageSequences.splice(this.pendingDamageSequences.indexOf(frame), 1);
    }
  }

  *damageSteps(targetId, amount, options = {}) {
    if (this.winner) { yield* this.present(); return 0; }
    const { sourceId = null, damageType = DamageType.ATTACK, overflow = "first", useHealing, attackContext } = options;
    const target = this.player(targetId);
    if (!Object.values(DamageType).includes(damageType)) throw new RuleError("无效的伤害类别");
    const nestedOptions = { ...options };
    delete nestedOptions.attackContext; delete nestedOptions.moraleLoss; delete nestedOptions.useHealing;
    delete nestedOptions.preserveActivationDraw;
    const context = (damageType === DamageType.ATTACK && !options.skillId ? attackContext : null) ?? { targetId, sourceId, amount, damageType, skillId: options.skillId ?? null };
    Object.assign(context, { actorId: sourceId, targetId, sourceId, amount, damageType, point: 3 });
    yield* this.trigger(Timing.DAMAGE_BEFORE, context, nestedOptions);
    context.point = 4; context.healingLimit = Math.min(Math.max(0, context.amount), target.healing);
    yield* this.trigger(Timing.HEALING_BEFORE, context, nestedOptions);
    if (options.preserveActivationDraw && actionRequired(this, targetId) &&
        context.sourceId === targetId && !target.hand.length && !canContinueWithHand(this, targetId, target.hand)) {
      context.healingLimit = Math.min(context.healingLimit, Math.max(0, context.amount - 1));
    }
    const requested = useHealing ?? (context.healingLimit ? yield { type: "healing", playerId: targetId, context: { amount: context.amount, damageType, sourceId: context.sourceId, skillId: context.skillId, moraleLoss: options.moraleLoss !== false }, title: "使用治疗抵挡伤害", choices: Array.from({ length: context.healingLimit + 1 }, (_, value) => ({ value, label: `使用${value}治疗` })), defaultValue: 0 } : 0);
    if (!Number.isInteger(requested) || requested < 0 || requested > context.healingLimit) throw new RuleError("无效的治疗使用数量");
    this.recordPublicAction({type:'healing',playerId:targetId,amount:requested,result:'prevent'});
    if (requested) this.log.push(`${this.actorLabel(targetId)}使用${requested}治疗抵挡${requested}点${context.damageType === "attack" ? "攻击" : "法术"}伤害`);
    this.changeHealing(targetId, -requested);
    context.actual = Math.max(0, context.amount - requested);
    if (requested > 0 && context.actual === 0 && context.sourceId === targetId && !target.hand.length &&
        this.turn.state?.phase === Timing.ACTIVATION && actionRequired(this, targetId)) {
      // Record the deliberate loss of the draw, but assess inability only after
      // the whole activation finishes. Later draws clear this cause as usual.
      this.turn.state.inabilityCause = { actorId: targetId, targetId, skillId: context.skillId ?? this.activeTrigger?.skillId,
        predictable: true, basis: 'emptyHandSelfDamageFullyHealed', damage: context.amount, healing: requested, remainingCount: 0 };
    }
    // Fully prevented at point 4: no actual-damage windows (5/6) exist.
    // Healing changes still resolve, independently of the cancelled damage.
    if (context.actual === 0) {
      yield* this.flushRuleEvents(nestedOptions);
      yield* this.present();
      return 0;
    }
    context.point = 5;
    yield* this.trigger(Timing.DAMAGE_ACTUAL_BEFORE, context, nestedOptions);
    context.actual = Math.max(0, context.actual);
    return yield* this.damageAtPointSixSteps(context, { ...nestedOptions, overflow, moraleLoss: options.moraleLoss });
  }

  // Transfers skip points 3–5 and healing; point-6 effects (e.g. Eternal Prisoner) still apply.
  *damageAtPointSixSteps(context, options = {}) {
    context.point = 6;
    if (this.triggers.get(Timing.DAMAGE_REDIRECT,context).length) yield* this.trigger(Timing.DAMAGE_REDIRECT,context,options);
    yield* this.trigger(Timing.DAMAGE_ACTUAL, context, options);
    const pending = [context, ...(context.transfers ?? [])];
    const first = this.turn.state?.playerId ?? this.current;
    pending.sort((a, b) => (a.targetId - first + this.players.length) % this.players.length - (b.targetId - first + this.players.length) % this.players.length);
    for (const part of pending) {
      if (part !== context) { yield* this.damageAtPointSixSteps(part, { ...options, moraleLoss: true }); continue; }
      const { targetId, sourceId } = part, target = this.player(targetId);
      this.recordPresentation("damage", { playerId: targetId, sourceId, amount: part.actual, damageType: part.damageType });
      yield* this.present();
      if (part.actual) yield* this.drawSteps(targetId, part.actual, {
        ...options, moraleLoss: part.moraleLoss !== false && options.moraleLoss !== false, damageContext: part,
        cause: { type: "damage", sourceId, damageType: part.damageType, skillId: part.skillId, moraleLimit: part.moraleLimit },
      });
      this.recordPublicAction({type:'damage',sourceId,targetId,amount:part.actual,result:part.damageType});
      this.log.push(`${this.actorLabel(target.id)}承受${part.actual}点${part.damageType === DamageType.SPELL ? "法术" : "攻击"}伤害`);
      yield* this.trigger(Timing.DAMAGE_AFTER, part, options);
    }
    return context.actual;
  }
  damage(targetId, amount, options = {}) { return resolveSync(this.damageSteps(targetId, amount, options), request => this.automaticDecision(request, options)); }

  canRespond(attack, response, context = {}) {
    if (context.targetId != null) {
      const player = this.player(context.targetId), converted = player.hero.responseAttack?.(this, player, response);
      if (converted && this.allowsCard(player.id, response, "response") && attack.canRespond(converted, { game: this, ...context })) return true;
    }
    return (context.targetId == null || this.allowsCard(context.targetId, response, "response")) && (attack.canRespond(response, { game: this, ...context }) || (context.targetId != null && attack.name !== "darkStrike" && !!this.player(context.targetId).hero.canRespond?.({ game: this, player: this.player(context.targetId), card: response, attackTraits: context.attackTraits ?? attack.getTraits({ game: this, playerId: context.actorId }) })));
  }

  *actionSteps(actorId, handIndex, targetId, options = {}) {
    if (this.winner) throw new RuleError("游戏已经结束");
    const actor = this.player(actorId), card = playableCards(actor)[handIndex];
    if (!card || !this.legalTargets(actorId, card).includes(targetId)) throw new RuleError("这张牌目前不能指定该目标");
    const requiredElement = this.turn.state?.completed ? this.turn.nextAction()?.element : null;
    yield* this.turn.beginAction(actorId, card.type, card, { ...options, actionCardIds: [card.id], actionTargetIds: [targetId], validateAction: () => {
      if (!playableCards(actor).includes(card) || !this.legalTargets(actorId, card).includes(targetId)) throw new RuleError("启动后原出牌不再合法，请重新选择行动");
    } });
    if (card.type !== 'attack' && card.name !== 'magicBullet') this.recordPublicAction({type:'spell',actorId,targetId,card:card.name,elements:[...card.getTraits({game:this,playerId:actorId}).elements]});
    const resolutionCards = [];
    const result = card.resolve({ game: this, actor, targetId, options: { ...options, resolutionCards, requiredElement } });
    if (result?.next) yield* result;
    else if (result?.then) yield { type: "promise", promise: result };
    for (const id of resolutionCards) {
      if (this.cards.get(id).location.zone === "field") this.moveCard(id, { zone: "discard" }, { animate: false });
    }
    if (resolutionCards.length) this.recordPresentation("cleanup", { cardIds: resolutionCards, visibility: DiscardVisibility.PUBLIC });
    yield* this.trigger(Timing.CARDS_CLEANED_UP, { playerId: actorId, cardIds: resolutionCards }, options);
    if (card.type !== "attack" && card.name !== "magicBullet") this.log.push(`${this.actorLabel(actor.id)}对${this.actorLabel(targetId)}使用${cardName(card)}`);
    if (actor.pendingOverflow) yield { type: "overflow", player: actor };
    yield* this.present();
    yield* this.turn.endAction(options);
  }
  play(actorId, handIndex, targetId, options = {}) {
    return resolveSync(this.actionSteps(actorId, handIndex, targetId, options), request => this.automaticDecision(request, options));
  }
  playWithDecisions(actorId, handIndex, targetId, options = {}) {
    return resolveAsync(this.actionSteps(actorId, handIndex, targetId, options), request => this.interactiveDecision(request, options), options.onPresentation ?? this.onPresentation);
  }

  automaticDecision(request, options = {}) {
    if (request.type !== "response") {
      const chosen = options.choose?.(request);
      if (chosen !== undefined) return chosen;
      if (request.type==='overflow' && request.resolveInternally) {
        const preferred=options.ai ? chooseAiDiscard(this,request.player.id,request.player.hand.length-request.player.handLimit) : request.defaultValue;
        return request.validSets?.find(set=>set.length===preferred.length && set.every(i=>preferred.includes(i))) ?? request.validSets?.[0] ?? preferred;
      }
      return options.skillChoices?.[request.skillId] ?? (options.ai ? chooseAiRuleDecision(request, this) : request.defaultValue) ?? null;
    }
    const { target, valid } = request;
    const configured = options.responses?.[target.id];
    let decision = typeof configured === "number" ? { index: configured } : configured;
    if (!decision && !request.isCounter && options.responseIndex != null) decision = { index: options.responseIndex, targetId: options.responseTargetId };
    const automatic = typeof options.autoRespond === "function" ? options.autoRespond(target.id) : options.autoRespond;
    if (!decision && automatic && valid.length) {
      decision = chooseAiResponse(this, request);
    }
    return decision ?? null;
  }

  attack(actorId, handIndex, targetId, options = {}) {
    if (playableCards(this.player(actorId))[handIndex]?.type !== "attack") throw new RuleError("请选择攻击牌");
    return resolveSync(this.actionSteps(actorId, handIndex, targetId, options), request => this.automaticDecision(request, options));
  }

  attackWithDecisions(actorId, handIndex, targetId, options = {}) {
    if (playableCards(this.player(actorId))[handIndex]?.type !== "attack") throw new RuleError("请选择攻击牌");
    return resolveAsync(this.actionSteps(actorId, handIndex, targetId, options), request => this.interactiveDecision(request, options), options.onPresentation ?? this.onPresentation);
  }

  interactiveDecision(request, options) {
    if (request.type === "response") {
      const chosen = options.chooseResponse?.(request);
      return chosen !== undefined ? chosen : this.automaticDecision(request, options);
    }
    if (request.type === "target") return options.chooseTarget?.(request);
    if (request.type === "overflow") {
      const chosen = options.resolveOverflow?.(request);
      return chosen !== undefined || !request.resolveInternally ? chosen : this.automaticDecision(request, options);
    }
    const chosen = options.choose?.(request);
    if (chosen !== undefined) return chosen;
    const fallback = this.onDecision?.(request);
    return fallback !== undefined ? fallback : this.automaticDecision(request, options);
  }

  nearestOpponent(fromId, excluded = new Set(), direction = 1) {
    const from = this.player(fromId);
    for (let n = 1; n < this.players.length; n++) {
      const candidate = this.players[(fromId + direction * n + this.players.length) % this.players.length];
      if (candidate.team !== from.team && !excluded.has(candidate.id)) return candidate;
    }
    return null;
  }

  playMagicWithDecisions(actorId, handIndex, options = {}) {
    if (playableCards(this.player(actorId))[handIndex]?.name !== "magicBullet") throw new RuleError("请选择魔弹");
    return resolveAsync(this.actionSteps(actorId, handIndex, (options.targetId ?? this.nearestOpponent(actorId)?.id), options), request => this.interactiveDecision(request, options), options.onPresentation ?? this.onPresentation);
  }

  magicTargets(playerId) {
    const p = this.player(playerId), forward = this.nearestOpponent(playerId);
    const reverse = (p.getSkills().some(({skill}) => skill.id === "magicMastery") || p.hero.canReverseMagic?.(this,p)) ? this.nearestOpponent(playerId, new Set(), -1) : null;
    return [...new Set([forward?.id, reverse?.id].filter(id => id != null))];
  }
  canRelayMagic(playerId, card) {
    return card.name === "magicBullet" || this.player(playerId).hero.canRelayMagic?.(this, this.player(playerId), card) === true || (this.player(playerId).getSkills().some(({skill}) => skill.id === "magicFusion") && card.getTraits({game:this,playerId}).elements.some(element => ["fire", "earth"].includes(element)));
  }
  magicTarget(sourceId, participants, direction = 1) {
    return this.nearestOpponent(sourceId, participants.size === this.players.length ? new Set() : participants, direction);
  }

  startTurn(playerId, options = {}) {
    return resolveSync(this.turn.start(playerId, options), request => request.type === "weakness" ? options.weakness ?? "skip" : this.automaticDecision(request, options));
  }

  async beginTurn(playerId, decisions = {}, options = {}) {
    return resolveAsync(this.turn.start(playerId, options), request => {
      if (request.type === "weakness") return decisions.chooseWeakness?.(request) ?? "skip";
      if (request.type === "overflow") return decisions.resolveOverflow?.(request);
      return decisions.choose?.(request) ?? this.onDecision?.(request) ?? this.automaticDecision(request, options);
    }, decisions.onPresentation ?? this.onPresentation);
  }
  beginAction(playerId, actionType) { return resolveSync(this.turn.beginAction(playerId, actionType), () => null); }
  endAction(options = {}) { return resolveSync(this.turn.endAction(options), request => this.automaticDecision(request, options)); }
  endTurn(options = {}) { return resolveSync(this.turn.end(options), request => this.automaticDecision(request, options)); }
  endTurnWithDecisions(options = {}) { return resolveAsync(this.turn.end(options), request => this.interactiveDecision(request, options), options.onPresentation ?? this.onPresentation); }
}

// Unified presentation metadata, official 1.7.4 skill descriptions, and decision classification for all 74 heroes.
import { CARD_NAMES, ELEMENT_NAMES } from "../src/cards.js";
import { UNIQUE_SKILL_NAMES } from "../src/unique-skills.js";
import { OFFICIAL_SKILL_HTML, OFFICIAL_HERO_SKILL_OVERRIDES, OFFICIAL_HERO_FOOTNOTES } from "./official-skill-texts.js";

export const TIMING_LABELS = {
  turnBefore: "回合前",
  turnStart: "回合开始",
  actionPhaseBefore: "行动前",
  actionPhaseStart: "行动开始",
  actionPhaseSkipped: "跳过行动",
  activation: "启动阶段",
  attackActionStart: "攻击行动前",
  attackDeclared: "攻击时①",
  attackResponseBefore: "响应前①",
  attackHit: "命中时②",
  attackMiss: "未命中②",
  attackResolved: "攻击结算后",
  attackActionEnd: "攻击行动后",
  spellActionStart: "法术行动前",
  spellActionEnd: "法术行动后",
  specialActionStart: "特殊行动前",
  specialActionEnd: "特殊行动后",
  actionPhaseEnd: "行动结束",
  turnEnd: "回合结束",
  damageBefore: "伤害前③",
  healingBefore: "治疗抵御④",
  damageActualBefore: "伤害确认⑤",
  damageRedirect: "伤害转移⑥",
  damageActual: "实际伤害⑥",
  damageAfter: "伤害后",
  drawBefore: "摸牌前",
  moraleBefore: "士气变动前",
  moraleAfter: "士气变动后",
  basicEffectAttached: "放置效果后",
  basicEffectRemoved: "移除效果后",
  basicEffectResolved: "效果结算后",
  shieldUsed: "圣盾抵消后",
  cardExposed: "明牌触发",
  cardsDiscarded: "弃牌后",
  cardsCleanedUp: "牌面结算后",
  handChanged: "手牌变化",
  healingChanged: "治疗变化",
  healingOverflow: "治疗溢出",
  formEntered: "进入形态后",
};

export const ACTION_TYPE_LABELS = {
  attack: "攻击",
  spell: "法术",
  special: "特殊",
};

export const PILE_LABELS = {
  cocoon: "茧",
  manaBottle: "魔力瓶",
  word: "言灵",
  barrier: "结界",
  darkMoon: "暗月",
  swordSoul: "剑魂",
  charge: "充能",
  rune: "卢恩",
  shadow: "影",
  ruins: "遗迹",
  prophecy: "预言",
  blessing: "祝福",
  bullets: "子弹",
  notes: "音符",
  scales: "天平",
  leftScale: "天平·左",
  rightScale: "天平·右",
  cursePower: "妖力",
  spiritPower: "妖力",
  orb: "宝珠牌",
  omen: "梦兆",
};

const INTERNAL_SKILL_IDS = new Set([
  "oathAwakening", "oathAttackBonus", "oathBonusEnd",
  "surpriseEnd", "scalesReset", "heavenSinHit", "heavenSinEnd",
  "notesReset", "swordActionCount", "childReset", "oathHit",
  "tideReset", "autoFillReward", "holyHurricaneMiss", "radiantReset",
  "envyReset", "rangerReset", "doubleShadowHit", "greedReset",
  "orbReturn", "lawReset", "cardinalReset", "ruinReset",
  "confessionReset", "pathTravel", "hereticReset", "calamityEnds",
  "judgmentRecord", "doomFlip", "nobleReset", "maidReset",
  "flashAttack", "windRecord", "windCollect", "mysticReset",
  "forsakenHealing", "maliceReset", "ragingDamage", "pollutionHealing",
  "ragingEnd", "swordWitchReset", "witherEnd", "battleMageReset",
  "battleActionCount", "starRingReset", "verdictReset", "hunterReset",
  "silverVenomGain", "chosenOverflow", "templarTurn", "elementShotReset",
  "elfRitualEnd", "sharedFateLimit", "bleedingReset", "bleedingStart",
  "moonReset", "paleMoonAttack", "chargeTurnReset", "magicAttackRecord", "multiShotAttack", "prayerRunes",
  "flameReset", "gardenEnd", "thoughtlessAttack", "iaidoExit",
  "iaidoTurnEnd", "dragonFistRoute", "dragonFistAttack", "boilingBloodGuard",
  "phantomAttack", "phantomTurnEnd", "concertoReset", "stealthReset",
  "stealthAttack", "shadowReset", "runeReconstructionEnd",
  "sinBishopReset", "elderPriestReset", "dreamRecord", "dreamFlip", "dreamPhase",
]);

const ALLOWED_SKILL_CLASSES = new Set(["tiaoJian", "hong", "lan", "greentext"]);

const INLINE_ICON_HTML = {
  gem: '<span class="skill-inline-icon icon-gem" title="宝石" aria-label="宝石"><img src="/assets/stones/gem.png" alt="宝石"></span>',
  crystal: '<span class="skill-inline-icon icon-crystal" title="水晶" aria-label="水晶"><img src="/assets/stones/crystal.png" alt="水晶"></span>',
  healing: '<span class="skill-inline-icon icon-healing" title="治疗" aria-label="治疗"><img src="/theme/hp-xingBei1.png" alt="治疗"></span>',
};

export function sanitizeOfficialSkillHtml(raw) {
  if (!raw) return "";
  const escaped = String(raw)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
  return escaped
    .replace(/&lt;br\s*\/?&gt;/gi, "<br>")
    .replace(/&lt;span\s+class=(?:"|')([a-zA-Z0-9_-]+)(?:"|')&gt;/g, (_, cls) =>
      ALLOWED_SKILL_CLASSES.has(cls) ? `<span class="${cls}">` : "<span>",
    )
    .replace(/&lt;\/span&gt;/g, "</span>")
    .replace(/&lt;table(?:\s+[^&]*)?&gt;/gi, '<table class="official-skill-table">')
    .replace(/&lt;\/table&gt;/gi, "</table>")
    .replace(/&lt;(thead|tbody|tr|th|td)(?:\s+[^&]*)?&gt;/gi, (_, tag) => `<${tag.toLowerCase()}>`)
    .replace(/&lt;\/(thead|tbody|tr|th|td)&gt;/gi, (_, tag) => `</${tag.toLowerCase()}>`)
    .replace(/\[宝石\]|【宝石】/g, INLINE_ICON_HTML.gem)
    .replace(/\[水晶\]/g, INLINE_ICON_HTML.crystal)
    .replace(/\[治疗\]/g, INLINE_ICON_HTML.healing)
    .replace(/([①②③④⑤⑥])/g, '<sup class="skill-timing-sup">$1</sup>');
}

export function stripSkillHtml(raw) {
  if (!raw) return "";
  return String(raw)
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/t[hd]>\s*<t[hd][^>]*>/gi, " / ")
    .replace(/<\/tr>/gi, "；")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// Sub-decision skillIds that belong to a parent hero skill.
const SUB_SKILL_ALIASES = {
  graceCost: "graceBestowal",
  graceHealing: "graceBestowal",
  graceStones: "graceBestowal",
  graceReveal: "graceBestowal",
  graceTarget: "graceBestowal",
  ambushTargets: "ambush",
  ambushSame: "ambush",
  spellStripTarget: "spellStrip",
  purificationCost: "purificationArt",
  reverseButterflyCost: "reverseButterfly",
  revelationCard: "stellarRevelation",
  revelationLaw: "stellarRevelation",
  revelationDraw: "stellarRevelation",
  revelationRunes: "stellarRevelation",
  removeLaw: "stellarRevelation",
  goldenSwap: "goldenLaw",
  goldenHand: "goldenLaw",
  goldenRune: "goldenLaw",
  starlightGem: "starlight",
  moonlightTarget: "moonlight",
  moonlightRecipients: "moonlight",
  moonlightSplit: "moonlight",
  creationDraw: "creationRhythm",
  creationCount: "creationRhythm",
  creationCards: "creationRhythm",
  forbiddenTargets: "forbiddenMystery",
  forbiddenMysteryCost: "forbiddenMystery",
  wordSpiritCost: "wordSpirit",
  guardianWord: "guardianSpirit",
  trueWordCard: "trueWord",
  medusaDamage: "medusaEye",
  darkMoonSelect: "darkMoonSlash",
  entropyCost: "entropyShift",
  bloodSorrowMode: "bloodSorrow",
  reversalCost: "authorityReversal",
  karmaCard: "whiteKarma",
  removeBarrier: "barrierRitual",
  riteRelease: "wildGodRite",
  glassKeep: "glassRealm",
  studyCard: "unityOfKnowledge",
  archiveExchangeRuins: "pastPresent",
  shadowStitchCard: "shadowStitch",
  serviceCard: "wayOfService",
  judgmentCard: "heresyJudgment",
  sacrificeElement: "sacrifice",
  banishmentDraw: "banishment",
  prophecyFace: "doomDraw",
  leftScaleCard: "tiltingScales",
  scaleSide: "heavenSin",
  rebelliousEffect: "rebelliousWall",
  trickyReveal: "trickyShot",
  massEffect: "mass",
  elementShotBlessing: "elementShot",
  elementArrow: "elementShot",
  concertoNote: "provenceConcerto",
  oathCard: "swordOath",
  resonanceBlades: "resonance",
  twistedForm: "twistedLove",
  twistedCards: "twistedLove",
  twistedMalice: "twistedLove",
  radiantCannonMorale: "radiantCannon",
  absolutionTarget: "absolution",
  absolutionDiscard: "absolution",
  absolutionGain: "absolution",
  oracleAttack: "oracle",
  oracleTarget: "oracle",
  gospelHealing: "gospel",
  penanceCost: "penance",
  eucharistMode: "eucharist",
  eucharistEffect: "eucharist",
  eucharistCost: "eucharist",
  twistedLinkTarget: "twistedLink",
  twistedLinkDiscard: "twistedLink",
  twistedLinkCard: "twistedLink",
  apocalypseElement: "apocalypse",
  apocalypseStone: "apocalypse",
  doomsdayOmenDiscard: "doomsdayOmen",
  dreamFace: "enterDream",
  dreamOmenCards: "enterDream",
  enterDreamAction: "enterDream",
  dreamOrder: "blissfulDream",
  dreamCost: "blissfulDream",
  dreamTarget: "blissfulDream",
  dreamDefense: "blissfulDream",
  bladeElement: "bladeElement",
  activationRoute: "activationRoute",
};

export function isInternalSkill(skill) {
  if (!skill || typeof skill === "string") return true;
  return INTERNAL_SKILL_IDS.has(skill.id);
}

export function findSkillDefinition(game, playerId, skillId) {
  if (playerId == null || !skillId) return null;
  const player = game.player(playerId);
  const direct = player.getSkills()
    .map(({ skill }) => (typeof skill === "string" ? game.skillDefinitions?.get(skill) : skill))
    .find(skill => skill?.id === skillId);
  if (direct) return direct;
  const alias = SUB_SKILL_ALIASES[skillId];
  if (alias && alias !== skillId) {
    return player.getSkills()
      .map(({ skill }) => (typeof skill === "string" ? game.skillDefinitions?.get(skill) : skill))
      .find(skill => skill?.id === alias) ?? null;
  }
  return null;
}

export function getRawOfficialSkillHtml(heroId, skillId) {
  if (!skillId) return "";
  const canonical = SUB_SKILL_ALIASES[skillId] ?? skillId;
  return OFFICIAL_HERO_SKILL_OVERRIDES[`${heroId}.${canonical}`] ?? OFFICIAL_SKILL_HTML[canonical] ?? "";
}

export function getSkillSummaryHtml(heroId, skillId) {
  return sanitizeOfficialSkillHtml(getRawOfficialSkillHtml(heroId, skillId));
}

export function getSkillSummary(heroId, skillId) {
  return stripSkillHtml(getRawOfficialSkillHtml(heroId, skillId));
}

export function getHeroFootnotesHtml(heroId) {
  const list = OFFICIAL_HERO_FOOTNOTES[heroId];
  return Array.isArray(list) ? list.map(sanitizeOfficialSkillHtml) : [];
}

export function getSkillKind(skill, spec = null) {
  if (spec?.type) return { key: spec.type, label: `${ACTION_TYPE_LABELS[spec.type] ?? "主动"}技能` };
  if (skill?.action) return { key: "active", label: "主动技能" };
  if (skill?.timings?.includes("activation")) return { key: "startup", label: "启动技能" };
  if (skill?.timings?.length) return { key: "trigger", label: "响应/触发" };
  return { key: "passive", label: "被动" };
}

export function resolveSkillMeta(game, playerId, skillId, timing = null) {
  const player = playerId != null ? game.player(playerId) : null;
  const def = findSkillDefinition(game, playerId, skillId);
  const canonical = SUB_SKILL_ALIASES[skillId] ?? skillId;
  const name = def?.name
    ?? (skillId === "activationRoute" ? "启动路线" : skillId === "bladeElement" ? "双属性系别" : null)
    ?? UNIQUE_SKILL_NAMES[canonical]
    ?? null;
  const resolvedTiming = timing ?? game.activeTrigger?.timing ?? (def?.timings?.length === 1 ? def.timings[0] : null);
  const timingLabel = resolvedTiming ? TIMING_LABELS[resolvedTiming] ?? "" : "";
  const summaryHtml = player ? getSkillSummaryHtml(player.hero.id, skillId) : "";
  const summary = player ? getSkillSummary(player.hero.id, skillId) : "";
  const kind = getSkillKind(def);
  return {
    id: skillId ?? null,
    canonical,
    name,
    actorLabel: player ? `${player.name} · ${player.hero.name}` : "",
    kind: kind.key,
    kindLabel: kind.label,
    timingLabel,
    summary,
    summaryHtml,
  };
}

export function parseStonePairChoices(choices) {
  if (!Array.isArray(choices) || !choices.length) return null;
  const parsed = choices.map(choice => {
    if (choice.value && typeof choice.value === "object" && Number.isInteger(choice.value.gem) && Number.isInteger(choice.value.crystal)) {
      return { choice, gem: choice.value.gem, crystal: choice.value.crystal };
    }
    if (typeof choice.value === "string" && /^\d+:\d+$/.test(choice.value) && /宝石|水晶/.test(choice.label ?? "")) {
      const [gem, crystal] = choice.value.split(":").map(Number);
      return { choice, gem, crystal };
    }
    return null;
  });
  return parsed.every(Boolean) ? parsed : null;
}

export function classifyDecisionRequest(request, game) {
  const playerId = request.playerId ?? request.player?.id ?? request.actor?.id ?? null;
  const skillId = request.skillId ?? game.activeTrigger?.skillId ?? (request.type === "energyChoice" ? game.turn.state?.skillId : null) ?? null;
  const skillMeta = resolveSkillMeta(game, playerId, skillId, request.timing ?? null);

  if (request.type === "skillChoice") {
    return { kind: "skillOffer", subKind: request.blockedReason ? "blocked" : "offer", skillMeta };
  }
  if (request.type === "healing") {
    return { kind: "healingPicker", subKind: "healing", skillMeta };
  }
  if (request.type === "energyChoice") {
    return { kind: "stonePicker", subKind: "energy", skillMeta, stoneChoices: parseStonePairChoices(request.choices) };
  }
  if (request.type === "effectChoice") {
    const hasCardChoices = request.choices?.some(c => c.value != null && game.cards.has(c.value));
    if (hasCardChoices) {
      const subKind = request.meta?.kind
        ?? (request.revealedCards ? "visible"
          : request.choices.some(c => c.value != null && game.cards.get(c.value)?.location?.zone === "status") ? "basicEffect"
            : "covered");
      return { kind: "cardPicker", subKind, skillMeta };
    }
  }
  if (request.type === "numberChoice") {
    const stoneChoices = parseStonePairChoices(request.choices);
    if (stoneChoices) return { kind: "stonePicker", subKind: "stones", skillMeta, stoneChoices };
  }
  return { kind: "optionList", subKind: request.type ?? "choice", skillMeta };
}

export function formatDecisionTitle(request, skillMeta, game = null) {
  const raw = (request.title ?? "").trim();
  let pile = request.meta?.pile ?? null;
  if (!pile && game && Array.isArray(request.choices)) {
    const firstCard = request.choices.find(c => c.value != null && game.cards?.has(c.value));
    if (firstCard) pile = game.cards.get(firstCard.value)?.location?.pile ?? null;
  }
  const pileLabel = pile ? PILE_LABELS[pile] ?? "盖牌" : null;
  if (raw === "选择盖牌") {
    const prefix = skillMeta.name ? `${skillMeta.name}：` : "";
    return `${prefix}选择${pileLabel ?? "盖牌"}`;
  }
  if (pileLabel && pileLabel !== "盖牌" && raw.includes("盖牌") && !raw.includes(pileLabel)) {
    const replaced = raw.replaceAll("盖牌", pileLabel);
    return skillMeta.name && !replaced.includes(skillMeta.name) ? `${skillMeta.name}：${replaced}` : replaced;
  }
  if (raw === "选择个人能量支付技能费用" && skillMeta.name) {
    return `${skillMeta.name}：选择个人能量支付费用`;
  }
  if (raw && skillMeta.name && !raw.includes(skillMeta.name) && !["选择游玩模式", "游戏结束", "你的回合已结束", "【虚弱】触发", "五系束缚"].includes(raw)) {
    return `${skillMeta.name}：${raw}`;
  }
  return raw || skillMeta.name || "技能选择";
}

export function formatDecisionContext(request, game, skillMeta) {
  const tags = [];
  const ctx = request.context ?? game.activeTrigger?.context ?? null;
  const playerId = request.playerId ?? request.player?.id ?? null;
  const player = playerId != null ? game.player(playerId) : null;

  if (request.type === "healing" && ctx) {
    const dmgKind = ctx.damageType === "spell" ? "法术伤害" : "攻击伤害";
    tags.push(`即将承受 ${ctx.amount} 点${dmgKind}`);
    if (player) {
      tags.push(`当前治疗 ${player.healing}`);
      const overflow = Math.max(0, player.hand.length + ctx.amount - player.handLimit);
      tags.push(`手牌 ${player.hand.length}/${player.handLimit}${overflow > 0 ? `（不抵挡预计爆牌 ${overflow}）` : ""}`);
    }
    if (ctx.moraleLoss === false) tags.push("本次不扣士气");
    return tags;
  }

  if (ctx) {
    if (ctx.actorId != null && ctx.targetId != null && ctx.actorId !== ctx.targetId) {
      tags.push(`${game.player(ctx.actorId).name} → ${game.player(ctx.targetId).name}`);
    } else if (ctx.targetId != null && playerId != null && ctx.targetId !== playerId) {
      tags.push(`目标：${game.player(ctx.targetId).name}`);
    }
    if (ctx.card?.name && CARD_NAMES[ctx.card.name]) {
      const elems = ctx.attackTraits?.elements?.map(e => ELEMENT_NAMES[e]).join("/") ?? "";
      tags.push(`牌面：${CARD_NAMES[ctx.card.name]}${elems ? `（${elems}）` : ""}`);
    }
    if (Number.isInteger(ctx.actual) && ctx.point >= 5) {
      tags.push(`实际${ctx.damageType === "spell" ? "法伤" : "伤害"} ${ctx.actual}`);
    } else if (Number.isInteger(ctx.amount) && ctx.amount > 0 && (ctx.damageType || ctx.point != null)) {
      tags.push(`当前${ctx.damageType === "spell" ? "法伤" : "伤害"} ${ctx.amount}`);
    }
  }

  if (request.type === "skillChoice" && request.energy) {
    const total = (request.energy.gem ?? 0) + (request.energy.crystal ?? 0);
    if (total > 0) tags.push(`个人能量：${request.energy.gem}宝 ${request.energy.crystal}晶`);
  }
  if (request.required) tags.push("必发启动路线");
  if (request.meta?.min != null && request.meta?.max != null && request.meta.max > 1) {
    const range = request.meta.min === request.meta.max ? `${request.meta.max}张` : `${request.meta.min}–${request.meta.max}张`;
    tags.push(`已选 ${request.meta.selectedCount ?? 0} 张（需 ${range}）`);
  }

  return tags;
}

export const SWORD_CHILD_ADMIRATION_SKILLS = new Set(["dreamSword", "swordSeverance"]);
export const SWORD_CHILD_LOCKED_ON_ADMIRATION = new Set(["swordOath"]);

const SWORD_CHILD_SKILL_ORDER = {
  admiration: 0,
  dreamSword: 1,
  swordSeverance: 2,
  windSword: 3,
  swordAfterimage: 4,
  swordOath: 99,
};

export function sortSwordChildSkills(items) {
  return [...items].sort((a, b) => {
    const ao = SWORD_CHILD_SKILL_ORDER[a.id] ?? 50;
    const bo = SWORD_CHILD_SKILL_ORDER[b.id] ?? 50;
    return ao - bo;
  });
}

export function getHeroSkillEntries(game, player, legalSkillIds = new Set()) {
  const entries = [];
  const isSwordChild = player?.hero?.id === "swordChild";
  const admiresWitch = isSwordChild && Boolean(player.hero.state?.admiresWitch);
  for (const { skill } of player.getSkills()) {
    const def = typeof skill === "string" ? game.skillDefinitions?.get(skill) : skill;
    if (!def || isInternalSkill(def)) continue;
    if (isSwordChild && !admiresWitch && SWORD_CHILD_ADMIRATION_SKILLS.has(def.id)) continue;
    let spec = null;
    if (def.action) {
      try { spec = def.action(game, player); } catch { spec = null; }
    }
    const kind = getSkillKind(def, spec);
    const timings = (def.timings ?? []).map(t => TIMING_LABELS[t]).filter(Boolean);
    const summaryHtml = getSkillSummaryHtml(player.hero.id, def.id);
    const summary = getSkillSummary(player.hero.id, def.id);
    const admirationGrant = admiresWitch && SWORD_CHILD_ADMIRATION_SKILLS.has(def.id);
    const admirationDimmed = admiresWitch && SWORD_CHILD_LOCKED_ON_ADMIRATION.has(def.id);
    entries.push({
      id: def.id,
      name: def.name ?? def.id,
      kind: kind.key,
      kindLabel: kind.label,
      timingText: timings.join(" / "),
      energy: spec?.energy ?? null,
      healingCost: spec?.healingCost ?? 0,
      summary: summary || "详见规则说明",
      summaryHtml: summaryHtml || "详见规则说明",
      legalNow: legalSkillIds.has(def.id),
      admirationGrant,
      admirationDimmed,
    });
  }
  return isSwordChild && admiresWitch ? sortSwordChildSkills(entries) : entries;
}

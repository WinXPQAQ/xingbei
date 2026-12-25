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
  wildGodRiteCost: "wildGodRite",
  glassKeep: "glassRealm",
  glassTarget: "glassRealm",
  glassDiscard: "glassRealm",
  banishingTarget: "banishingRealm",
  beastVigilanceDiscard: "beastVigilance",
  beastCounterCost: "beastCounter",
  beastCounterDiscard: "beastCounter",
  reverseIaidoDiscard: "reverseIaido",
  iaidoStanceDiscard: "iaidoStance",
  studyCard: "unityOfKnowledge",
  studyCost: "unityOfKnowledge",
  ancientLoreCost: "ancientLore",
  compilationCost: "historicalCompilation",
  archiveExchangeRuins: "pastPresent",
  shadowHoleTarget: "shadowHole",
  shadowHoleCost: "shadowHole",
  trueShadowCards: "trueShadow",
  shadowStitchCost: "shadowStitch",
  shadowStitchCard: "shadowStitch",
  shadowPrisonCost: "shadowPrison",
  prisonTarget: "shadowPrison",
  calmWindCost: "calmWind",
  serviceCard: "wayOfService",
  judgmentCard: "heresyJudgment",
  judgmentDiscard: "heresyJudgment",
  prophecyCards: "banishment",
  sacrificeElement: "sacrifice",
  banishmentDraw: "banishment",
  prophecyFace: "doomDraw",
  leftScaleCard: "tiltingScales",
  scaleSide: "heavenSin",
  heavenSinCards: "heavenSin",
  sinArrivesCard: "sinArrives",
  rebelliousEffect: "rebelliousWall",
  trickyReveal: "trickyShot",
  trickyCost: "trickyShot",
  trickyTarget: "surprise",
  trickTreatCost: "trickOrTreat",
  surpriseCard: "surprise",
  massEffect: "mass",
  elementShotBlessing: "elementShot",
  elementShotCost: "elementShot",
  elementArrow: "elementShot",
  concertoNote: "provenceConcerto",
  soloCard: "solo",
  oathCard: "swordOath",
  imaginarySwordCost: "imaginarySword",
  imaginaryGain: "imaginarySword",
  swordSeveranceCost: "swordSeverance",
  resonanceBlades: "resonance",
  twistedForm: "twistedLove",
  twistedCards: "twistedLove",
  twistedLoveCost: "twistedLove",
  twistedMalice: "twistedLove",
  ragingHeartTarget: "ragingHeart",
  holyHurricaneTarget: "holyHurricane",
  holyHurricaneDiscard: "holyHurricane",
  meteorHolyTarget: "meteorHoly",
  jealousResponse: "jealousHeart",
  blackHoleResponse: "greedBlackHole",
  holidayBurstResponse: "magicBurst",
  manaShieldCards: "manaShield",
  slothResponse: "leaveMeAlone",
  friendshipTargets: "friendshipBond",
  friendshipCost: "friendshipBond",
  magicSparkCost: "magicSpark",
  exorcismCost: "exorcism",
  reversalDiscard: "authorityReversal",
  chargeDiscard: "charge",
  chargeCover: "magicEye",
  magicEyeTarget: "magicEye",
  magicEyeDiscard: "magicEye",
  curseChant: "chant",
  fairyAttackCard: "fairyMystery",
  preachingRecipient: "preaching",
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

export function findSkillOwner(game, playerId, skillId, context = null) {
  if (!game || !skillId) return { owner: playerId != null ? game?.player?.(playerId) ?? null : null, def: null };
  // 1. Direct owner check on playerId
  if (playerId != null) {
    const def = findSkillDefinition(game, playerId, skillId);
    if (def) return { owner: game.player(playerId), def };
  }
  // 2. Explicit sourceId in request context or activeTrigger ownerId
  const candidates = [];
  if (context?.sourceId != null) candidates.push(context.sourceId);
  if (game.activeTrigger?.ownerId != null) candidates.push(game.activeTrigger.ownerId);
  if (game.current != null) candidates.push(game.current);
  for (const cid of candidates) {
    const def = findSkillDefinition(game, cid, skillId);
    if (def) return { owner: game.player(cid), def };
  }
  // 3. Scan all 6 seats for the hero who owns this skill/sub-skill (cross-player discard/choice requests)
  for (const p of game.players ?? []) {
    const def = findSkillDefinition(game, p.id, skillId);
    if (def) return { owner: p, def };
  }
  return { owner: playerId != null ? game.player(playerId) : null, def: null };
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

export function resolveSkillMeta(game, playerId, skillId, timing = null, context = null) {
  const { owner, def } = findSkillOwner(game, playerId, skillId, context);
  const canonical = SUB_SKILL_ALIASES[skillId] ?? skillId;
  const name = def?.name
    ?? (skillId === "activationRoute" ? "启动路线" : skillId === "bladeElement" ? "双属性系别" : null)
    ?? UNIQUE_SKILL_NAMES[canonical]
    ?? null;
  const resolvedTiming = timing ?? game.activeTrigger?.timing ?? (def?.timings?.length === 1 ? def.timings[0] : null);
  const timingLabel = resolvedTiming ? TIMING_LABELS[resolvedTiming] ?? "" : "";
  const summaryHtml = owner ? getSkillSummaryHtml(owner.hero.id, skillId) : "";
  const summary = owner ? getSkillSummary(owner.hero.id, skillId) : "";
  const kind = getSkillKind(def);
  return {
    id: skillId ?? null,
    canonical,
    name,
    ownerId: owner?.id ?? null,
    ownerHeroId: owner?.hero?.id ?? null,
    ownerHeroName: owner?.hero?.name ?? "",
    actorLabel: owner ? `${owner.name} · ${owner.hero.name}` : "",
    kind: kind.key,
    kindLabel: kind.label,
    timingLabel,
    summary,
    summaryHtml,
  };
}

// Live-state-aware hand-choice & cross-player skill context descriptors (covers all 74 heroes'
// discardHand / chooseHandCards prompts so players always see WHO triggered it, public vs hidden,
// and what follow-up effect depends on the card they choose — e.g. Barrier Master's Glass Realm!).
const HAND_CHOICE_GUIDES = {
  glassDiscard: (game, req, meta) => {
    const bm = game?.players?.find(p => p.hero?.id === "barrierMaster") ?? null;
    const count = bm ? (bm.covered ?? []).filter(c => c.location?.pile === "barrier").length : 0;
    const canKeep = count < 2;
    return {
      visibility: "public",
      visibilityLabel: "明弃",
      title: "琉璃境：明弃 1 张牌",
      detail: canKeep
        ? `⚠ 结界师当前有 ${count}/2 张结界，可将你明弃的这张牌直接盖置为结界（触发同系攻击伤害+1）！`
        : "结界师当前已有 2/2 张结界（已达上限），本次弃牌不会被盖为结界。",
      tone: canKeep ? "warn" : "info",
    };
  },
  wildGodRiteCost: () => ({
    visibility: "hidden",
    visibilityLabel: "暗弃",
    title: "荒神祭仪：暗弃 1 张牌",
    detail: "消耗 3 祭并暗弃 1 张牌，随后移除 1 张结界并横置进入【琉璃境】。",
    tone: "info",
  }),
  forbiddenRealm: () => ({
    visibility: "hidden",
    visibilityLabel: "暗弃",
    title: "禁魔境：暗弃 1 张牌",
    detail: "已为目标放置专属效果【绝界】（禁止基础效果），须暗弃 1 张牌作为代价。",
    tone: "info",
  }),
  imaginarySwordCost: () => ({
    visibility: "public",
    visibilityLabel: "明弃",
    title: "虚幻之剑：明弃 1 张牌",
    detail: "⚠ 明弃攻击牌：剑之魔女可拿走该牌并获额外攻击行动；明弃法术牌：本次攻击伤害+2！",
    tone: "warn",
  }),
  swordSeveranceCost: () => ({
    visibility: "hidden",
    visibilityLabel: "暗弃",
    title: "斩断：暗弃 2 张牌",
    detail: "消耗 1 宝石并暗弃 2 张牌，摸 1 张牌并获得额外攻击行动。",
    tone: "info",
  }),
  beastVigilanceDiscard: () => ({
    visibility: "public",
    visibilityLabel: "明弃",
    title: "兽魂警戒：明弃 1 张牌",
    detail: "⚠ 若明弃法术牌，兽灵武士将额外获得 +1 兽魂！",
    tone: "warn",
  }),
  beastCounterDiscard: () => ({
    visibility: "public",
    visibilityLabel: "明弃",
    title: "兽魂反击：明弃 1 张牌",
    detail: "⚠ 若明弃法术牌，兽灵武士将额外获得 +1 兽魂！",
    tone: "warn",
  }),
  beastCounterCost: (_, req) => ({
    visibility: "hidden",
    visibilityLabel: "暗弃",
    title: `兽魂反击：暗弃 ${req.count ?? 1} 张牌`,
    detail: "暗弃对应张数手牌后，令伤害来源明弃 1 张牌（若为法术则你 +1 兽魂）。",
    tone: "info",
  }),
  reverseIaidoDiscard: (_, req) => ({
    visibility: "hidden",
    visibilityLabel: "暗弃",
    title: `逆反居合斩：暗弃 ${req.count ?? 2} 张牌`,
    detail: "以暗弃手牌替代本次攻击伤害（本次攻击仍算命中）。",
    tone: "info",
  }),
  abundance: (game, req) => {
    const isSelf = req.context?.sourceId != null && req.playerId === req.context.sourceId;
    return {
      visibility: "public",
      visibilityLabel: "明弃",
      title: "充盈：明弃 1 张牌",
      detail: isSelf
        ? "作为魔枪本人明弃 1 张牌（自身弃牌不额外加伤），之后获得额外攻击行动。"
        : "⚠ 若明弃「雷系牌」或「法术牌」，魔枪本回合下次主动攻击伤害将额外 +1！",
      tone: isSelf ? "info" : "warn",
    };
  },
  shadowStitchCost: (_, req) => ({
    visibility: "hidden",
    visibilityLabel: "暗弃",
    title: `影缝：弃置 ${req.count ?? 1} 张牌`,
    detail: "⚠ 女仆长将观看你的弃牌并挑选 1 张盖置为「影」（若牌数不足弃满还将扣 1 士气）！",
    tone: "warn",
  }),
  calmWindCost: () => ({
    visibility: "hidden",
    visibilityLabel: "暗弃",
    title: "静风：弃置 2 张牌",
    detail: "⚠ 你弃置的这 2 张牌将被女仆长全部直接盖置为「影」！",
    tone: "warn",
  }),
  shadowHoleCost: () => ({
    visibility: "hidden",
    visibilityLabel: "暗弃",
    title: "影之穴：暗弃 1 张牌",
    detail: "已被放置专属效果【风穴】，须暗弃 1 张手牌。",
    tone: "info",
  }),
  shadowPrisonCost: () => ({
    visibility: "hidden",
    visibilityLabel: "暗弃",
    title: "禁术·影牢：暗弃 1 张牌",
    detail: "女仆长指定队友暗弃 1 张牌。",
    tone: "info",
  }),
  forbiddenMysteryCost: () => ({
    visibility: "hidden",
    visibilityLabel: "暗弃",
    title: "禁忌秘术：弃置 1 张牌",
    detail: "⚠ 你弃置的这张牌将被神秘学者直接盖置为「言灵」！",
    tone: "warn",
  }),
  compilationCost: () => ({
    visibility: "cover",
    visibilityLabel: "盖牌",
    title: "引稽编鉴：交出 1 张手牌入遗迹",
    detail: "⚠ 此牌将被史官直接盖置为「遗迹」，随后史官可与你交换至多 2 张牌！",
    tone: "warn",
  }),
  twistedLinkDiscard: () => ({
    visibility: "public",
    visibilityLabel: "明弃",
    title: "扭曲链接：明弃 1 张牌（随后摸 1 牌）",
    detail: "⚠ 古神祭祀将从我方明弃牌中选 1 张交给目标对手，其余全部盖置为「梦兆」！",
    tone: "warn",
  }),
  doomsdayOmenDiscard: () => ({
    visibility: "hidden",
    visibilityLabel: "暗弃",
    title: "末日梦兆：暗弃 1 张牌",
    detail: "暗弃 1 张手牌后，将强制把古神祭祀最顶上 1 张「梦兆」加入你的手牌。",
    tone: "info",
  }),
  judgmentDiscard: () => ({
    visibility: "public",
    visibilityLabel: "明弃",
    title: "异端审判：明弃 1 张牌（随后摸 1 牌）",
    detail: "⚠ 异教徒将从我方明弃牌中选 1 张交给目标对手，其余全部盖置为「预言」！",
    tone: "warn",
  }),
  friendshipCost: () => ({
    visibility: "public",
    visibilityLabel: "明弃",
    title: "友情：明弃 1 张牌（随后摸 1 牌）",
    detail: "弃法术→2对手各1法伤；弃咏命格→目标1法伤；弃水系→目标+1治疗！",
    tone: "info",
  }),
  graceBestowal: () => ({
    visibility: "hidden",
    visibilityLabel: "弃牌",
    title: "圣恩赐予：弃置 1 张牌",
    detail: "若弃置「圣命格」牌，可选择展示并对目标对手造成 1 点法术伤害！",
    tone: "info",
  }),
  jealousResponse: () => ({
    visibility: "public",
    visibilityLabel: "明弃",
    title: "醋意羞心：可明弃 1 张法术牌",
    detail: "⚠ 不发动（不弃法术牌）将承受 2 点法术伤害，且嫉妒之女方战绩 +1 水晶！",
    tone: "warn",
  }),
  blackHoleResponse: () => ({
    visibility: "public",
    visibilityLabel: "明弃",
    title: "贪欲黑洞：可明弃 1 张法术牌",
    detail: "⚠ 不发动（不弃法术牌）将承受 2 点法术伤害，且贪婪之女获得额外法术行动！",
    tone: "warn",
  }),
  holidayBurstResponse: () => ({
    visibility: "public",
    visibilityLabel: "明弃",
    title: "魔爆冲击：可明弃 1 张法术牌",
    detail: "⚠ 不发动（不弃法术牌）将承受 2 点法术伤害！",
    tone: "warn",
  }),
  slothResponse: () => ({
    visibility: "public",
    visibilityLabel: "明弃",
    title: "别来烦我：可明弃 1 张法术牌",
    detail: "不发动（不弃法术牌）则须再摸 1 张牌（注意手牌上限与爆牌风险）。",
    tone: "info",
  }),
  preachingRecipient: () => ({
    visibility: "public",
    visibilityLabel: "明弃",
    title: "传道：明弃 1 张牌交给传教士",
    detail: "⚠ 此牌将直接交给传教士（若传教士后续发动【事奉】还可转交路标持有者）！",
    tone: "warn",
  }),
  absolutionDiscard: (game) => {
    const bishop = game?.players?.find(p => p.hero?.id === "sinBishop") ?? null;
    const canGospel = Boolean(bishop && bishop.healing > 0);
    return {
      visibility: "hidden",
      visibilityLabel: "弃牌",
      title: "赦罪：弃置 1 张牌",
      detail: canGospel
        ? "⚠ 大罪司教当前有治疗，可移除 1 治疗发动【福音】将你的弃牌强制交给路标持有者！"
        : "受大罪司教【赦罪】影响须弃置 1 张手牌。",
      tone: canGospel ? "warn" : "info",
    };
  },
  holyHurricaneDiscard: (_, req) => ({
    visibility: "hidden",
    visibilityLabel: "暗弃",
    title: `圣屑飓暴：暗弃 ${req.count ?? 1} 张牌`,
    detail: "圣弓发动【圣屑飓暴】指定的队友弃牌。",
    tone: "info",
  }),
  magicEyeDiscard: () => ({
    visibility: "hidden",
    visibilityLabel: "暗弃",
    title: "魔眼：暗弃 1 张牌",
    detail: "魔弓【魔眼】令目标暗弃 1 张手牌。",
    tone: "info",
  }),
  newMovement: () => ({
    visibility: "hidden",
    visibilityLabel: "暗弃",
    title: "新乐章：暗弃 1 张牌",
    detail: "乐团长【新乐章】令目标暗弃 1 张手牌。",
    tone: "info",
  }),
  animalCompanion: () => ({
    visibility: "hidden",
    visibilityLabel: "暗弃",
    title: "动物伙伴：暗弃 1 张牌",
    detail: "摸 1 张牌后须暗弃 1 张手牌。",
    tone: "info",
  }),
  swordAfterimage: () => ({
    visibility: "hidden",
    visibilityLabel: "暗弃",
    title: "剑之残影：暗弃 1 张牌",
    detail: "剑之子【剑之残影】令目标暗弃 1 张牌，并获得额外攻击行动。",
    tone: "info",
  }),
  lifeBarrier: () => ({
    visibility: "hidden",
    visibilityLabel: "暗弃",
    title: "生命结界：暗弃 1 张牌",
    detail: "阴阳师重置并令目标暗弃 1 张手牌。",
    tone: "info",
  }),
  windTalisman: () => ({
    visibility: "hidden",
    visibilityLabel: "暗弃",
    title: "灵符-风行：暗弃 1 张牌",
    detail: "灵符师【灵符-风行】令目标暗弃 1 张手牌。",
    tone: "info",
  }),
  iceTalisman: (_, req) => ({
    visibility: "hidden",
    visibilityLabel: "暗弃",
    title: `咒符-冻天：暗弃 ${req.count ?? 1} 张牌`,
    detail: "咒符师【冻天】令目标暗弃对应张数手牌。",
    tone: "info",
  }),
  fireTalisman: () => ({
    visibility: "hidden",
    visibilityLabel: "暗弃",
    title: "咒符-焚天：暗弃 1 张牌",
    detail: "摸 1 张牌后须暗弃 1 张手牌。",
    tone: "info",
  }),
  guardianWord: () => ({
    visibility: "cover",
    visibilityLabel: "盖牌",
    title: "守护之言：选 1 张牌盖为言灵",
    detail: "将 1 张手牌盖置为神秘学者的「言灵」。",
    tone: "info",
  }),
  fairyAttackCard: () => ({
    visibility: "play",
    visibilityLabel: "出牌",
    title: "妖精秘术：选择要打出的攻击牌",
    detail: "选择 1 张合法攻击牌发动【妖精秘术】攻击（命中+2秘术）。",
    tone: "info",
  }),
  soloCard: () => ({
    visibility: "cover",
    visibilityLabel: "盖牌",
    title: "独奏：选 1 张牌盖为音符",
    detail: "将 1 张手牌盖置为乐团长的「音符」。",
    tone: "info",
  }),
};

export function describeHandChoice(game, request) {
  if (!request) return { title: "选择手牌", skillName: "", heroName: "", visibility: "", visibilityLabel: "", detail: "", tone: "info" };
  const skillId = request.skillId ?? game?.activeTrigger?.skillId ?? null;
  const meta = resolveSkillMeta(game, request.playerId, skillId, request.timing ?? null, request.context ?? null);
  const rawTitle = (request.title ?? "").trim();
  const guideFn = skillId ? HAND_CHOICE_GUIDES[skillId] : null;
  const guide = guideFn ? guideFn(game, request, meta) : null;

  if (guide) {
    return {
      title: guide.title || rawTitle || `${meta.name || "技能"}：选择手牌`,
      skillName: meta.name || "",
      heroName: meta.ownerHeroName || "",
      visibility: guide.visibility || "",
      visibilityLabel: guide.visibilityLabel || "",
      detail: guide.detail || "",
      tone: guide.tone || "info",
    };
  }

  // Fallback for any other hero skillId (e.g. generic discardHand "选择1张弃牌"):
  // always prefix with hero/skill name and attach concise official summary when title is bare!
  const isGenericTitle = !rawTitle || /^选择\d*张(弃牌|手牌)$/.test(rawTitle) || rawTitle === "弃一张牌";
  const prefix = meta.name ? `${meta.name}：` : "";
  const title = rawTitle
    ? (meta.name && !rawTitle.includes(meta.name) ? `${prefix}${rawTitle}` : rawTitle)
    : `${prefix}选择 ${request.count ?? 1} 张手牌`;

  let visibility = "";
  let visibilityLabel = "";
  if (rawTitle.includes("明弃") || rawTitle.includes("展示")) {
    visibility = "public";
    visibilityLabel = "明弃";
  } else if (rawTitle.includes("暗弃")) {
    visibility = "hidden";
    visibilityLabel = "暗弃";
  } else if (rawTitle.includes("盖") || request.purpose === "cover" || request.purpose === "reserve") {
    visibility = "cover";
    visibilityLabel = "盖牌";
  } else if (request.purpose === "give") {
    visibility = "give";
    visibilityLabel = "交牌";
  }

  let detail = "";
  if (isGenericTitle && meta.summary) {
    detail = meta.summary.length > 92 ? `${meta.summary.slice(0, 90)}…` : meta.summary;
  } else if (meta.ownerId != null && request.playerId != null && meta.ownerId !== request.playerId && meta.summary) {
    // Cross-player prompt (e.g. another hero forcing you to choose a card): always show concise context if not already in title!
    const shortSum = meta.summary.length > 92 ? `${meta.summary.slice(0, 90)}…` : meta.summary;
    if (!rawTitle.includes("否则")) detail = shortSum;
  }

  // Check if Missionary or Sin Bishop is discarding own card while signpost holder exists (事奉 / 福音 reminder!)
  if (!detail && meta.ownerHeroId === "missionary" && request.playerId === meta.ownerId) {
    const missionary = game?.player?.(meta.ownerId);
    if (missionary?.healing > 0) {
      detail = "弃牌后若场上存在路标，可移除 1 治疗发动【事奉】将该弃牌交给路标持有者。";
    }
  } else if (!detail && meta.ownerHeroId === "sinBishop" && request.playerId === meta.ownerId) {
    const bishop = game?.player?.(meta.ownerId);
    if (bishop?.healing > 0) {
      detail = "弃牌后若场上存在路标，可移除 1 治疗发动【福音】将该弃牌交给路标持有者。";
    }
  }

  return {
    title,
    skillName: meta.name || "",
    heroName: meta.ownerHeroName || "",
    visibility,
    visibilityLabel,
    detail,
    tone: visibility === "public" && detail ? "warn" : "info",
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
  const skillMeta = resolveSkillMeta(game, playerId, skillId, request.timing ?? null, request.context ?? null);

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

// Complete 74-hero fate/faction (命格阵营) palette, 4-tier tactical attack threat color,
// damage estimation (x / x~y / x+), and incoming-attack activated / possible-on-hit skill analyzer.
//
// Hero faction colors (命格阵营):
//   技 (J) -> 绿色 | 血 (X) -> 红色 | 圣 (S) -> 蓝色 | 咏 (Y) -> 黄色 | 幻 (H) -> 紫色
//
// Tactical attack alert bar color priority:
//   1. red    (红条): unblockable (无法应战) OR attack damage already raised / may rise OR hit may deal spell damage
//   2. yellow (黄条): not red, and attacker already activated a non-damage skill OR hit may trigger a non-damage skill
//   3. purple (紫条): not red/yellow (no attacker skill effects), and triggered Barrier (结界)
//   4. blue   (蓝条): plain attack with no skill effects and no Barrier trigger
//
// Privacy invariant: NEVER inspect opponent hidden hand contents, hidden covered cards, or unknown deck cards.
import { CARD_NAMES, ELEMENT_NAMES } from "../src/cards.js";
import { UNIQUE_SKILL_NAMES } from "../src/unique-skills.js";
import { isInternalSkill, resolveSkillMeta } from "./skill-catalog.js";

export const HERO_FACTION_THEMES = {
  ji: {
    key: "ji",
    fate: "J",
    label: "技",
    color: "#38d684",
    bright: "#a6ffd0",
    deep: "rgba(12, 46, 30, 0.94)",
    soft: "rgba(56, 214, 132, 0.22)",
    glow: "rgba(56, 214, 132, 0.58)",
  },
  xue: {
    key: "xue",
    fate: "X",
    label: "血",
    color: "#f05056",
    bright: "#ffc0c4",
    deep: "rgba(56, 14, 18, 0.94)",
    soft: "rgba(240, 80, 86, 0.22)",
    glow: "rgba(240, 80, 86, 0.58)",
  },
  sheng: {
    key: "sheng",
    fate: "S",
    label: "圣",
    color: "#4aaeff",
    bright: "#bce6ff",
    deep: "rgba(12, 36, 62, 0.94)",
    soft: "rgba(74, 174, 255, 0.22)",
    glow: "rgba(74, 174, 255, 0.58)",
  },
  yong: {
    key: "yong",
    fate: "Y",
    label: "咏",
    color: "#f5c445",
    bright: "#ffefb8",
    deep: "rgba(54, 40, 10, 0.94)",
    soft: "rgba(245, 196, 69, 0.22)",
    glow: "rgba(245, 196, 69, 0.58)",
  },
  huan: {
    key: "huan",
    fate: "H",
    label: "幻",
    color: "#b46cff",
    bright: "#e4c8ff",
    deep: "rgba(40, 16, 64, 0.94)",
    soft: "rgba(180, 108, 255, 0.22)",
    glow: "rgba(180, 108, 255, 0.58)",
  },
};

export const ALERT_THREAT_THEMES = {
  red: {
    key: "red",
    label: "高危",
    color: "#f0484e",
    bright: "#ffc4c6",
    deep: "rgba(56, 12, 16, 0.95)",
    soft: "rgba(240, 72, 78, 0.24)",
    glow: "rgba(240, 72, 78, 0.64)",
  },
  yellow: {
    key: "yellow",
    label: "技能",
    color: "#f4bf36",
    bright: "#ffefb4",
    deep: "rgba(52, 38, 8, 0.95)",
    soft: "rgba(244, 191, 54, 0.24)",
    glow: "rgba(244, 191, 54, 0.58)",
  },
  purple: {
    key: "purple",
    label: "结界",
    color: "#b46cff",
    bright: "#e8ceff",
    deep: "rgba(40, 16, 66, 0.95)",
    soft: "rgba(180, 108, 255, 0.24)",
    glow: "rgba(180, 108, 255, 0.62)",
  },
  blue: {
    key: "blue",
    label: "普通",
    color: "#4aaeff",
    bright: "#c4eaff",
    deep: "rgba(12, 34, 60, 0.95)",
    soft: "rgba(74, 174, 255, 0.22)",
    glow: "rgba(74, 174, 255, 0.56)",
  },
};

export const HERO_FACTION_BY_ID = {
  // 技 (14)
  windSwordmaster: "ji",
  marksman: "ji",
  swordChild: "ji",
  enviousGirl: "ji",
  ranger: "ji",
  magicArcherEX: "ji",
  headMaid: "ji",
  swordWitch: "ji",
  witchHunter: "ji",
  elfArcher: "ji",
  swordEmperor: "ji",
  beastWarrior: "ji",
  fighter: "ji",
  assassin: "ji",

  // 血 (11)
  berserker: "xue",
  delinquentGirl: "xue",
  godEater: "xue",
  defiler: "xue",
  bloodWitch: "xue",
  azureFlameWitch: "xue",
  bloodSwordSpirit: "xue",
  brave: "xue",
  redLotusKnight: "xue",
  adjudicator: "xue",
  lawgiver: "xue",

  // 圣 (16)
  guardianAngel: "sheng",
  priest: "sheng",
  sinBishop: "sheng",
  holyAdjudicator: "sheng",
  slothGirl: "sheng",
  primalArcher: "sheng",
  trickHolyArcher: "sheng",
  cardinal: "sheng",
  missionary: "sheng",
  inquisitor: "sheng",
  templar: "sheng",
  moonGoddess: "sheng",
  holyArcher: "sheng",
  saint: "sheng",
  holyLancer: "sheng",
  valkyrie: "sheng",

  // 咏 (16)
  gluttonousGirl: "yong",
  apprenticeProducer: "yong",
  curseTalisman: "yong",
  greedyGirl: "yong",
  holidayMage: "yong",
  nobleLady: "yong",
  mystic: "yong",
  butterflyDancer: "yong",
  battleMage: "yong",
  starfallWitch: "yong",
  talismanMaster: "yong",
  sage: "yong",
  prayer: "yong",
  heroicPuppet: "yong",
  elementalist: "yong",
  magicalGirl: "yong",

  // 幻 (17)
  sealer: "huan",
  elderPriest: "huan",
  mischiefGirl: "huan",
  orchestraLeader: "huan",
  spiritTide: "huan",
  trickAdventurer: "huan",
  chronicler: "huan",
  heretic: "huan",
  barrierMaster: "huan",
  yinYangMaster: "huan",
  soulWarlock: "huan",
  magicArcher: "huan",
  adventurer: "huan",
  magicLancer: "huan",
  bard: "huan",
  magicSwordsman: "huan",
  plagueMage: "huan",
};

const SOURCE_SKILL_LABELS = {
  multiShot: "多重射击",
  multiShotAttack: "多重射击",
  oracle: "神谕",
  flashKill: "瞬·影·杀",
  spellConversion: "转换",
  holyHurricane: "圣屑飓暴",
  primalHurricane: "圣屑飓暴",
  deception: "欺诈",
  trueWord: "真言术",
  fairyMystery: "妖精秘术",
  unityOfKnowledge: "知行合一",
  thoughtlessStrike: "一击无念",
  paleMoon: "苍白之月",
  hundredDragonFist: "百式幻龙拳",
  dragonFistAttack: "百式幻龙拳",
  phantomAttack: "充盈",
  abundance: "充盈",
  delinquentRoar: "血腥咆哮·爱死天流",
  runeExchange: "符文置换",
  windFury: "风怒追击",
  galeArt: "疾风技",
  swordShadow: "剑影",
  windArrow: "风之矢",
  snipe: "狙击",
  asuraCombo: "修罗连斩",
  castling: "王车易位",
  silverGrace: "银之恩典",
  radiance: "辉耀",
  chastisement: "惩戒",
  holyPrayer: "圣光祈愈",
  shikigamiDescent: "式神降临",
  ambush: "偷袭",
  swordSeverance: "剑影·断念",
  imaginarySword: "臆想剑",
  forbiddenPower: "禁断之力",
  temperance: "戒骄戒躁",
};

// Map internal/alias skill IDs to canonical catalog { skillId, heroId? } for sub-popover text lookup.
const SKILL_CATALOG_ALIAS = {
  multiShotAttack: { skillId: "multiShot" },
  dragonFistAttack: { skillId: "hundredDragonFist" },
  phantomAttack: { skillId: "abundance" },
  delinquentRoar: { skillId: "bloodyRoar" },
  ragingDamage: { skillId: "ragingHeart" },
  heavenSinHit: { skillId: "heavenSin" },
  iaidoDamage: { skillId: "iaidoStance" },
  windRecord: { skillId: "windThread", heroId: "headMaid" },
  oathAttackBonus: { skillId: "swordOath", heroId: "swordChild" },
  wildGodPower: { skillId: "wildGodPower", heroId: "barrierMaster" },
  windArrow: { skillId: "elementShot", heroId: "elfArcher" },
};

const IGNORED_ALERT_SKILL_IDS = new Set([
  "bladeElement",
  "activationRoute",
  "magicAttackRecord",
  "swordActionCount",
  "battleActionCount",
  "dreamRecord",
  "judgmentRecord",
]);

export function getHeroFactionKey(heroId) {
  return HERO_FACTION_BY_ID[heroId] ?? "sheng";
}

export function getHeroFactionTheme(heroId) {
  return HERO_FACTION_THEMES[getHeroFactionKey(heroId)] ?? HERO_FACTION_THEMES.sheng;
}

export function getAlertThreatTheme(threatLevel) {
  return ALERT_THREAT_THEMES[threatLevel] ?? ALERT_THREAT_THEMES.blue;
}

export function resolveCatalogTarget(heroId, skillId) {
  const alias = SKILL_CATALOG_ALIAS[skillId];
  return {
    heroId: alias?.heroId ?? heroId ?? "",
    skillId: alias?.skillId ?? skillId ?? "",
  };
}

function resolveSkillDisplayName(game, actorId, skillId) {
  if (!skillId) return null;
  if (IGNORED_ALERT_SKILL_IDS.has(skillId)) return null;
  if (SOURCE_SKILL_LABELS[skillId]) return SOURCE_SKILL_LABELS[skillId];
  const meta = resolveSkillMeta(game, actorId, skillId);
  if (meta?.name) return meta.name;
  if (UNIQUE_SKILL_NAMES[skillId]) return UNIQUE_SKILL_NAMES[skillId];
  return null;
}

function canPayEnergy(player, kind) {
  const gem = player?.energy?.gem ?? 0;
  const crystal = player?.energy?.crystal ?? 0;
  return kind === "gem" ? gem > 0 : (gem + crystal) > 0;
}

function coveredCount(player, pile) {
  return (player?.covered ?? []).filter(c => c.location?.pile === pile).length;
}

function findMatchingBarrierMasters(game, attackElements) {
  if (!attackElements?.length) return [];
  const elemSet = new Set(attackElements);
  const owners = [];
  for (const p of game.players ?? []) {
    if (p.hero?.id !== "barrierMaster" || !(p.hero.skills?.length)) continue;
    const barriers = (p.covered ?? []).filter(c => c.location?.pile === "barrier");
    const matched = barriers.some(card => {
      const traits = typeof card.getTraits === "function"
        ? card.getTraits({ game, playerId: p.id })
        : { elements: card.elements ?? [] };
      return (traits?.elements ?? []).some(e => elemSet.has(e));
    });
    if (matched) owners.push(p);
  }
  return owners;
}

function findWindThreadHeadMaid(game, actorId) {
  for (const p of game.players ?? []) {
    if (p.hero?.id !== "headMaid" || !(p.hero.skills?.length)) continue;
    const cardId = p.hero.state?.tunnelCardId;
    const card = cardId ? game.cards?.get?.(cardId) : null;
    if (card?.location?.zone === "status" && card.location.playerId === actorId) return p;
  }
  return null;
}

function recentAttackLogs(game, actor) {
  const logs = game.log ?? [];
  const prefix = `${actor.name}使用`;
  for (let i = logs.length - 1; i >= Math.max(0, logs.length - 24); i--) {
    if (logs[i].startsWith(prefix)) return logs.slice(i);
  }
  return logs.slice(-8);
}

// Extract structured incoming attack / magic alert data from live engine state + publicHistory.
// Works identically in single-player (browser) and server-authoritative multiplayer without leaking hidden cards.
export function extractIncomingAttackInfo(game, context) {
  if (!game || !context) return null;
  const actor = context.actor ?? (context.actorId != null ? game.player(context.actorId) : null);
  const target = context.target ?? (context.targetId != null ? game.player(context.targetId) : null);
  if (!actor || !target) return null;

  const isAttack = Boolean(context.attack);
  const isCounter = Boolean(context.isCounter);
  const actorHeroId = actor.hero?.id ?? "";
  const heroEnabled = (actor.hero?.skills?.length ?? 0) > 0;
  const faction = getHeroFactionTheme(actorHeroId);
  const actions = game.publicHistory?.actions ?? [];
  const activatedSkills = [];
  const activatedIds = new Set();
  const seenActivatedNames = new Set();
  const sourceOnlyIds = new Set();

  const pushActivated = (id, explicitName = null, { sourceOnly = false } = {}) => {
    if (!id && !explicitName) return;
    if (id) activatedIds.add(id);
    if (id && (IGNORED_ALERT_SKILL_IDS.has(id) || isInternalSkill({ id }))) {
      if (!SOURCE_SKILL_LABELS[id]) return;
    }
    const name = explicitName ?? resolveSkillDisplayName(game, actor.id, id);
    if (!name || seenActivatedNames.has(name)) return;
    seenActivatedNames.add(name);
    const catalog = resolveCatalogTarget(actorHeroId, id ?? name);
    activatedSkills.push({
      id: id ?? name,
      name,
      heroId: catalog.heroId,
      catalogSkillId: catalog.skillId,
    });
    if (sourceOnly && id) sourceOnlyIds.add(id);
  };

  const actionSourceSkillId = !isCounter && game.turn?.state?.playerId === actor.id
    ? (game.turn.state.actionSourceSkillId ?? null)
    : null;

  if (isAttack) {
    let attackIdx = -1;
    for (let i = actions.length - 1; i >= 0; i--) {
      const ev = actions[i];
      if (ev.type === "attack" && ev.actorId === actor.id && ev.targetId === target.id) {
        attackIdx = i;
        break;
      }
      if (ev.type === "turn") break;
    }

    if (attackIdx > 0) {
      for (let i = attackIdx - 1; i >= Math.max(0, attackIdx - 4); i--) {
        const prev = actions[i];
        if (prev.type === "turn" || prev.type === "attack" || prev.type === "attackResult") break;
        if (prev.type === "skillAction" && prev.playerId === actor.id) {
          pushActivated(prev.skillId);
        }
      }
    }

    if (attackIdx >= 0) {
      for (let i = attackIdx + 1; i < actions.length; i++) {
        const ev = actions[i];
        if (ev.type === "attackResult" || ev.type === "turn") break;
        if ((ev.type === "skillResponse" || ev.type === "skillNote") && ev.playerId === actor.id) {
          pushActivated(ev.skillId);
        }
      }
    }

    if (actionSourceSkillId) {
      pushActivated(actionSourceSkillId, null, { sourceOnly: !activatedIds.has(actionSourceSkillId) });
    }

    if (heroEnabled && actorHeroId === "headMaid" && actor.hero.state?.flashActive && !isCounter) {
      pushActivated("flashKill", "瞬·影·杀");
    }
    if (heroEnabled && (actorHeroId === "swordWitch" || (actorHeroId === "swordChild" && actor.hero.state?.admiresWitch))
      && Number(actor.hero.state?.attacksCompleted ?? 0) >= 1 && !isCounter) {
      const done = Number(actor.hero.state.attacksCompleted);
      if (done >= 4) pushActivated("dreamSword", "梦想剑（四阶）");
      else if (done >= 2) pushActivated("dreamSword", "梦想剑（二阶）");
      else pushActivated("dreamSword", "梦想剑（一阶）");
    }
  } else {
    let magicIdx = -1;
    for (let i = actions.length - 1; i >= 0; i--) {
      const ev = actions[i];
      if (ev.type === "magic" && ev.actorId === actor.id && ev.targetId === target.id) {
        magicIdx = i;
        break;
      }
      if (ev.type === "turn") break;
    }
    if (magicIdx > 0) {
      for (let i = magicIdx - 1; i >= Math.max(0, magicIdx - 3); i--) {
        const prev = actions[i];
        if (prev.type === "turn" || prev.type === "magicResult") break;
        if ((prev.type === "skillAction" || prev.type === "skillNote") && prev.playerId === actor.id) {
          pushActivated(prev.skillId);
        }
      }
    }
  }

  // Analyze possible on-hit / damage skills & damage estimate using strictly public information.
  const attackElementKeys = isAttack ? (context.attackTraits?.elements ?? []) : [];
  const attackFates = isAttack ? (context.attackTraits?.fates ?? []) : [];
  const baseDamage = Number.isFinite(context.damage)
    ? context.damage
    : (Number.isFinite(context.amount) ? context.amount : 2);
  const attackLogs = isAttack ? recentAttackLogs(game, actor) : [];

  let fixedDelta = 0;
  let maxDelta = 0;
  let unbounded = false;
  let damageReplaced = false;
  let hasNonBarrierDamageBoost = baseDamage > 2;
  let hasPossibleDamageBoost = false;
  let hasPossibleSpellDamage = false;
  let hasNonDamageHitSkill = false;

  const possibleHitSkills = [];
  const seenPossibleKeys = new Set();
  const pushPossible = (skillId, { name = null, heroId = actorHeroId, category = "utility" } = {}) => {
    const catalog = resolveCatalogTarget(heroId, skillId);
    const key = `${catalog.heroId}:${catalog.skillId}:${name ?? ""}`;
    if (seenPossibleKeys.has(key)) return;
    seenPossibleKeys.add(key);
    const resolvedName = name
      ?? resolveSkillDisplayName(game, actor.id, skillId)
      ?? resolveSkillMeta(game, actor.id, catalog.skillId)?.name
      ?? skillId;
    possibleHitSkills.push({
      id: skillId,
      name: resolvedName,
      heroId: catalog.heroId,
      catalogSkillId: catalog.skillId,
      category, // "damage" | "spellDamage" | "utility" | "barrier"
    });
  };

  // Global field effects (Barrier Master & Head Maid windThread)
  const barrierMasters = isAttack ? findMatchingBarrierMasters(game, attackElementKeys) : [];
  const barrierTriggered = barrierMasters.length > 0;
  if (barrierTriggered) {
    fixedDelta += barrierMasters.length;
    pushPossible("wildGodPower", { name: "荒神之力", heroId: "barrierMaster", category: "barrier" });
  }

  if (isAttack && !isCounter) {
    const windMaid = findWindThreadHeadMaid(game, actor.id);
    if (windMaid) {
      hasNonDamageHitSkill = true;
      pushPossible("windThread", { name: "影之风", heroId: "headMaid", category: "utility" });
    }
  }

  if (heroEnabled && isAttack) {
    const state = actor.hero.state ?? {};
    switch (actorHeroId) {
      case "berserker": {
        if (actor.hand.length > 3) {
          fixedDelta += 1;
          hasPossibleDamageBoost = true;
          pushPossible("rage", { name: "狂化", category: "damage" });
        }
        if (activatedIds.has("bloodBlade")) {
          const bonus = target.hand.length === 2 ? 2 : target.hand.length === 3 ? 1 : 0;
          if (bonus > 0) {
            fixedDelta += bonus;
            hasPossibleDamageBoost = true;
            pushPossible("bloodBlade", { name: "血影狂刀", category: "damage" });
          }
        }
        if (canPayEnergy(actor, "gem")) {
          maxDelta += 2;
          hasPossibleDamageBoost = true;
          pushPossible("rend", { name: "撕裂", category: "damage" });
        }
        break;
      }
      case "delinquentGirl": {
        if (activatedIds.has("bloodBlade")) {
          const bonus = target.hand.length === 2 ? 2 : target.hand.length === 3 ? 1 : 0;
          if (bonus > 0) {
            fixedDelta += bonus;
            hasPossibleDamageBoost = true;
            pushPossible("bloodBlade", { name: "血影狂刀", category: "damage" });
          }
        }
        const deckPool = (game.deck?.length ?? 0) + (game.discard?.length ?? 0);
        if (deckPool > 0) {
          fixedDelta += 1;
          maxDelta += Math.min(3, deckPool) - 1;
          hasPossibleDamageBoost = true;
          pushPossible("brawlSupreme", { name: "喧哗上等", category: "damage" });
        }
        if (canPayEnergy(actor, "crystal")) {
          maxDelta += (actor.energy?.gem ?? 0) > 0 ? 2 : 1;
          hasPossibleDamageBoost = true;
          pushPossible("recklessBrawl", { name: "灭茶苦茶", category: "damage" });
        }
        break;
      }
      case "brave": {
        if (!isCounter && canPayEnergy(actor, "crystal")) {
          if (actor.hand.length > 0) {
            unbounded = true;
            hasPossibleDamageBoost = true;
            pushPossible("forbiddenPower", { name: "禁断之力", category: "damage" });
          } else {
            hasNonDamageHitSkill = true;
            pushPossible("forbiddenPower", { name: "禁断之力", category: "utility" });
          }
        }
        break;
      }
      case "lawgiver": {
        if (!isCounter) {
          fixedDelta += 1;
          hasPossibleDamageBoost = true;
          pushPossible("holyBloodStrike", { name: "圣血之击", category: "damage" });
        }
        break;
      }
      case "defiler": {
        if (target.healing > 0) {
          fixedDelta += 1;
          hasPossibleDamageBoost = true;
          pushPossible("forsakenLineage", { name: "神弃之裔", category: "damage" });
        }
        if (state.form) {
          fixedDelta += 1;
          hasPossibleDamageBoost = true;
          pushPossible("ragingHeart", { name: "狂戾之心", category: "damage" });
          if ((state.malice ?? 0) > 0) {
            maxDelta += 1;
            hasPossibleDamageBoost = true;
            pushPossible("mindPollution", { name: "神智污染", category: "damage" });
          }
        }
        break;
      }
      case "windSwordmaster": {
        if (state.oathEmpowered === "active") {
          fixedDelta += 1;
          hasPossibleDamageBoost = true;
          pushPossible("oathAttackBonus", { name: "剑守誓言", heroId: "swordChild", category: "damage" });
        }
        break;
      }
      case "swordChild": {
        if (!isCounter && !state.admiresWitch && !state.oathHit) {
          hasNonDamageHitSkill = true;
          pushPossible("swordOath", { name: "剑守誓言", category: "utility" });
        }
        break;
      }
      case "swordWitch": {
        if (!isCounter && !state.imaginaryUsed && target.hand.length > 0) {
          // Only inspects defender's own hand (zero opponent info leaked).
          const defenderHasSpell = target.hand.some(c => c.type === "spell");
          if (defenderHasSpell) {
            maxDelta += 2;
            hasPossibleDamageBoost = true;
            pushPossible("imaginarySword", { name: "臆想剑", category: "damage" });
          } else {
            hasNonDamageHitSkill = true;
            pushPossible("imaginarySword", { name: "臆想剑", category: "utility" });
          }
        }
        break;
      }
      case "moonGoddess": {
        const darkMoons = coveredCount(actor, "darkMoon");
        if (!isCounter && state.form && darkMoons > 0 && canPayEnergy(actor, "crystal")) {
          maxDelta += Math.min(2, darkMoons);
          hasPossibleDamageBoost = true;
          pushPossible("darkMoonSlash", { name: "暗月斩", category: "damage" });
        }
        break;
      }
      case "magicArcher": {
        if (!isCounter && activatedIds.has("magicPierce") && coveredCount(actor, "charge") > 0) {
          // Charge cards are hidden; conservatively mark +1 possible without inspecting them.
          maxDelta += 1;
          hasPossibleDamageBoost = true;
          pushPossible("magicPierce", { name: "魔贯冲击", category: "damage" });
        }
        break;
      }
      case "redLotusKnight": {
        if (!isCounter && (state.bloodSeals ?? 0) > 0) {
          maxDelta += 2;
          hasPossibleDamageBoost = true;
          pushPossible("slaughterFeast", { name: "杀戮盛宴", category: "damage" });
        }
        break;
      }
      case "magicLancer": {
        const totalEnergy = (actor.energy?.gem ?? 0) + (actor.energy?.crystal ?? 0);
        if (!isCounter && state.form && !state.released && [1, 2].includes(target.hand.length) && totalEnergy > 0) {
          maxDelta += totalEnergy + 2;
          hasPossibleDamageBoost = true;
          pushPossible("pitchBlackLance", { name: "漆黑之枪", category: "damage" });
        }
        break;
      }
      case "holyLancer": {
        if (!isCounter && actor.healing > 0) {
          maxDelta += Math.min(4, actor.healing);
          hasPossibleDamageBoost = true;
          pushPossible("earthSpear", { name: "地枪", category: "damage" });
        }
        if (!activatedIds.has("heavenSpear")) {
          hasNonDamageHitSkill = true;
          pushPossible("holyStrike", { name: "圣击", category: "utility" });
        }
        break;
      }
      case "valkyrie": {
        if (canPayEnergy(actor, "crystal")) {
          maxDelta += 1;
          hasPossibleDamageBoost = true;
          pushPossible("heroicSummon", { name: "英灵召唤", category: "damage" });
        }
        break;
      }
      case "heroicPuppet": {
        if (!isCounter && (state.battleRunes ?? 0) > 0 && actor.hand.length >= 2) {
          // Hidden hand may hold 2+ same-element cards; cannot accurately bound upper damage.
          unbounded = true;
          hasPossibleDamageBoost = true;
          pushPossible("battleRuneStrike", { name: "战纹碎击", category: "damage" });
        }
        if (!game.turn?.state?.usedSkills?.[`doubleEcho:${actor.id}`] && canPayEnergy(actor, "crystal")) {
          hasPossibleSpellDamage = true;
          pushPossible("doubleEcho", { name: "双重回响", category: "spellDamage" });
        }
        break;
      }
      case "talismanMaster": {
        if (!isCounter && coveredCount(actor, "spiritPower") > 0) {
          hasPossibleSpellDamage = true;
          pushPossible("hundredGhosts", { name: "百鬼夜行", category: "spellDamage" });
        }
        break;
      }
      case "curseTalisman": {
        if (!isCounter && coveredCount(actor, "cursePower") > 0) {
          hasPossibleSpellDamage = true;
          pushPossible("ghostApparition", { name: "魑魅魍魎", category: "spellDamage" });
        }
        break;
      }
      case "swordEmperor": {
        if (!isCounter && (state.swordQi ?? 0) > 0) {
          hasPossibleSpellDamage = true;
          pushPossible("swordQiSlash", { name: "剑气斩", category: "spellDamage" });
        }
        if (!isCounter && activatedIds.has("angelSoul")) {
          hasNonDamageHitSkill = true;
          pushPossible("angelSoul", { name: "天使之魂", category: "utility" });
        }
        break;
      }
      case "ranger": {
        if (!isCounter && activatedIds.has("bulletShot")) {
          if (attackLogs.some(l => l.includes("发动earth子弹效果"))) {
            hasPossibleSpellDamage = true;
            pushPossible("bulletShot", { name: "地之弹", category: "spellDamage" });
          } else if (attackLogs.some(l => l.includes("发动water子弹效果"))) {
            hasNonDamageHitSkill = true;
            pushPossible("bulletShot", { name: "水之弹", category: "utility" });
          }
        }
        break;
      }
      case "elfArcher": {
        if (!isCounter && activatedIds.has("elementShot")) {
          if (attackLogs.some(l => l.includes("地之矢"))) {
            hasPossibleSpellDamage = true;
            pushPossible("earthArrow", { name: "地之矢", category: "spellDamage" });
          } else if (attackLogs.some(l => l.includes("水之矢"))) {
            hasNonDamageHitSkill = true;
            pushPossible("waterArrow", { name: "水之矢", category: "utility" });
          }
        }
        if (game.turn?.state?.playerId === actor.id) {
          hasNonDamageHitSkill = true;
          pushPossible("animalCompanion", { name: "动物伙伴", category: "utility" });
        }
        break;
      }
      case "beastWarrior": {
        const usedReverseIaido = activatedIds.has("reverseIaido")
          || (Boolean(state.form) && attackLogs.some(l => l.includes("逆反居合斩") || (l.includes("兽魂意念") && l.includes("移除"))));
        if (usedReverseIaido) {
          damageReplaced = true;
          hasNonDamageHitSkill = true;
          pushPossible("reverseIaido", { name: "逆反居合斩", category: "utility" });
        } else if (state.form && target.hero?.state?.form) {
          fixedDelta += 1;
          hasPossibleDamageBoost = true;
          pushPossible("iaidoDamage", { name: "御魂流居合形态", category: "damage" });
        }
        if (!isCounter && !state.form) {
          hasNonDamageHitSkill = true;
          pushPossible("beastIntent", { name: "兽魂意念", category: "utility" });
        }
        break;
      }
      case "sinBishop": {
        if (!isCounter && (game.players ?? []).some(p => p.id !== actor.id && p.hand.length > 0)) {
          hasNonDamageHitSkill = true;
          pushPossible("absolution", { name: "赦罪", category: "utility" });
        }
        break;
      }
      case "holyAdjudicator": {
        if (!isCounter && state.form && actor.hand.length > 0) {
          const leftFull = coveredCount(actor, "leftScale") >= 3;
          const rightFull = coveredCount(actor, "rightScale") >= 3;
          if (!leftFull || !rightFull) {
            hasNonDamageHitSkill = true;
            pushPossible("heavenSin", { name: "天罪", category: "utility" });
          }
        }
        break;
      }
      case "orchestraLeader": {
        if (!isCounter) {
          hasNonDamageHitSkill = true;
          pushPossible("barlettaMinor", { name: "巴列塔尼小调", category: "utility" });
        }
        break;
      }
      case "primalArcher":
      case "trickHolyArcher":
      case "holyArcher": {
        if (!isCounter && attackFates.includes("S")) {
          hasNonDamageHitSkill = true;
          pushPossible("heavenBow", { name: "天之弓", category: "utility" });
        }
        break;
      }
      case "enviousGirl": {
        if (!isCounter) {
          hasNonDamageHitSkill = true;
          pushPossible("vanityMastery", { name: "虚荣掌握", category: "utility" });
        }
        break;
      }
      case "godEater": {
        if (["demonBlade", "alienBlade"].includes(context.attack?.name)) {
          hasNonDamageHitSkill = true;
          pushPossible("engraving", { name: "侵刻", category: "utility" });
        }
        break;
      }
      case "headMaid": {
        if (!isCounter && !state.flashActive) {
          hasNonDamageHitSkill = true;
          pushPossible("shadowCopy", { name: "秘术·摹影", category: "utility" });
        }
        break;
      }
      case "mystic": {
        if (!isCounter && actionSourceSkillId === "fairyMystery") {
          hasNonDamageHitSkill = true;
          pushPossible("fairyMystery", { name: "妖精秘术", category: "utility" });
        }
        break;
      }
      case "battleMage": {
        if (!isCounter && !state.enchantedStrikeUsed) {
          hasNonDamageHitSkill = true;
          pushPossible("enchantedStrike", { name: "附魔打击", category: "utility" });
        }
        break;
      }
      case "witchHunter": {
        const bottles = coveredCount(actor, "manaBottle");
        if (!isCounter && bottles < 4 && (game.players ?? []).some(p => p.hand.length > 0)) {
          hasNonDamageHitSkill = true;
          pushPossible("spellStrip", { name: "法术剥离", category: "utility" });
        }
        if (bottles > 0) {
          hasNonDamageHitSkill = true;
          pushPossible("silverVenom", { name: "灌银毒刃", category: "utility" });
        }
        break;
      }
      case "templar": {
        if (!isCounter) {
          hasNonDamageHitSkill = true;
          pushPossible("chosenOne", { name: "神选者", category: "utility" });
        }
        break;
      }
      case "bloodSwordSpirit": {
        hasNonDamageHitSkill = true;
        pushPossible("bloodThorns", { name: "血色荆棘", category: "utility" });
        break;
      }
      case "magicSwordsman": {
        if (activatedIds.has("hadesTremor")) {
          hasNonDamageHitSkill = true;
          pushPossible("hadesTremor", { name: "黄泉震颤", category: "utility" });
        }
        break;
      }
      default:
        break;
    }
  } else if (heroEnabled && !isAttack) {
    // Incoming magic bullet spell-damage modifiers / follow-ups.
    const state = actor.hero.state ?? {};
    if (actorHeroId === "defiler") {
      if (target.healing > 0) {
        fixedDelta += 1;
        hasPossibleDamageBoost = true;
        pushPossible("forsakenLineage", { name: "神弃之裔", category: "damage" });
      }
      if (state.form) {
        fixedDelta += 1;
        hasPossibleDamageBoost = true;
        pushPossible("ragingHeart", { name: "狂戾之心", category: "damage" });
        if ((state.malice ?? 0) > 0) {
          maxDelta += 1;
          hasPossibleDamageBoost = true;
          pushPossible("mindPollution", { name: "神智污染", category: "damage" });
        }
      }
    } else if (actorHeroId === "heroicPuppet") {
      if (!game.turn?.state?.usedSkills?.[`doubleEcho:${actor.id}`] && canPayEnergy(actor, "crystal")) {
        hasPossibleSpellDamage = true;
        pushPossible("doubleEcho", { name: "双重回响", category: "spellDamage" });
      }
    } else if (actorHeroId === "moonGoddess") {
      if (!state.desecrationUsed && actor.healing > 0) {
        hasPossibleSpellDamage = true;
        pushPossible("moonDesecration", { name: "月渎", category: "spellDamage" });
      }
    } else if (actorHeroId === "greedyGirl") {
      hasNonDamageHitSkill = true;
      pushPossible("goldenAlchemy", { name: "殓金魔法", category: "utility" });
    } else if (actorHeroId === "apprenticeProducer" && (state.atoms ?? 0) < 3) {
      hasNonDamageHitSkill = true;
      pushPossible("atomAbsorption", { name: "元子吸收", category: "utility" });
    }
  }

  // Avoid showing the exact same skill in both "已发动" and "命中可能" when it was only inferred
  // from actionSourceSkillId (e.g. Mystic's 妖精秘术) rather than having a separate pre-hit trigger.
  const possibleIds = new Set(possibleHitSkills.map(s => s.catalogSkillId));
  const skills = activatedSkills.filter(s => !(sourceOnlyIds.has(s.id) && possibleIds.has(s.catalogSkillId)));

  const minDamage = Math.max(0, baseDamage + fixedDelta);
  const maxDamage = Math.max(minDamage, minDamage + maxDelta);
  const damageEstimateText = damageReplaced
    ? "弃牌替代"
    : unbounded
      ? `${minDamage}+`
      : maxDamage > minDamage
        ? `${minDamage}~${maxDamage}`
        : String(minDamage);

  const isUnblockable = isAttack && (
    context.canCounter === false
    || context.forcedHit === true
    || context.forceHitRequested === true
  );

  // Strict 4-tier priority:
  //   red    > yellow > purple (pure Barrier) > blue
  let threatLevel = "blue";
  if (isUnblockable || hasNonBarrierDamageBoost || hasPossibleDamageBoost || hasPossibleSpellDamage) {
    threatLevel = "red";
  } else if (skills.length > 0 || hasNonDamageHitSkill) {
    threatLevel = "yellow";
  } else if (barrierTriggered) {
    threatLevel = "purple";
  }

  const cardName = isAttack ? (CARD_NAMES[context.attack.name] ?? context.attack.name) : "魔弹";
  const elements = isAttack
    ? attackElementKeys.map(e => ELEMENT_NAMES[e] ?? e)
    : [];
  const tags = [];
  if (isAttack) {
    if (isCounter) tags.push("应战");
    if (context.canCounter === false) tags.push("不可应战");
    if (context.canHolyLight === false) tags.push("不可圣光");
    if (context.canDarkStrike === false) tags.push("不可暗灭");
    if (context.shieldable === false) tags.push("无视圣盾");
    if (barrierTriggered) tags.push("结界");
  } else {
    tags.push("法术伤害");
  }

  return {
    kind: isAttack ? "attack" : "magic",
    actorId: actor.id,
    actorName: actor.name,
    actorHeroId,
    actorHeroName: actor.hero?.name ?? "",
    targetId: target.id,
    factionKey: faction.key,
    factionLabel: faction.label,
    threatLevel,
    barrierTriggered,
    cardName,
    elements,
    damage: baseDamage,
    damageEstimate: {
      min: minDamage,
      max: unbounded ? null : maxDamage,
      unbounded,
      replaced: damageReplaced,
      text: damageEstimateText,
    },
    isCounter,
    skills,
    possibleHitSkills,
    tags,
  };
}

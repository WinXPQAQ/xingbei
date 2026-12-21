// Complete 74-hero fate/faction (命格阵营) theme palette & incoming-attack skill extractor.
// Faction colors per official 星杯传说 1.7.4 / user specification:
//   技 (J) -> 绿色 | 血 (X) -> 红色 | 圣 (S) -> 蓝色 | 咏 (Y) -> 黄色 | 幻 (H) -> 紫色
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
  phantomAttack: "暗之解放",
};

const IGNORED_ALERT_SKILL_IDS = new Set([
  "bladeElement",
  "activationRoute",
  "magicAttackRecord",
  "swordActionCount",
  "battleActionCount",
]);

export function getHeroFactionKey(heroId) {
  return HERO_FACTION_BY_ID[heroId] ?? "sheng";
}

export function getHeroFactionTheme(heroId) {
  return HERO_FACTION_THEMES[getHeroFactionKey(heroId)] ?? HERO_FACTION_THEMES.sheng;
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

// Extract structured incoming attack / magic alert data from live engine state + publicHistory.
// Works identically in single-player (browser) and server-authoritative multiplayer.
export function extractIncomingAttackInfo(game, context) {
  if (!game || !context) return null;
  const actor = context.actor ?? (context.actorId != null ? game.player(context.actorId) : null);
  const target = context.target ?? (context.targetId != null ? game.player(context.targetId) : null);
  if (!actor || !target) return null;

  const isAttack = Boolean(context.attack);
  const faction = getHeroFactionTheme(actor.hero?.id);
  const actions = game.publicHistory?.actions ?? [];
  const skills = [];
  const seenSkillNames = new Set();

  const pushSkill = (id, explicitName = null) => {
    if (!id && !explicitName) return;
    if (id && (IGNORED_ALERT_SKILL_IDS.has(id) || isInternalSkill({ id }))) {
      // Allow known meaningful attack-source aliases even if internal helper name overlaps.
      if (!SOURCE_SKILL_LABELS[id]) return;
    }
    const name = explicitName ?? resolveSkillDisplayName(game, actor.id, id);
    if (!name || seenSkillNames.has(name)) return;
    seenSkillNames.add(name);
    skills.push({ id: id ?? name, name });
  };

  if (isAttack) {
    // Locate the most recent matching attack action in publicHistory.
    let attackIdx = -1;
    for (let i = actions.length - 1; i >= 0; i--) {
      const ev = actions[i];
      if (ev.type === "attack" && ev.actorId === actor.id && ev.targetId === target.id) {
        attackIdx = i;
        break;
      }
      if (ev.type === "turn") break;
    }

    // Check immediately preceding skillAction by the attacker (e.g. deception, spellConversion, holyHurricane, multiShotAttack).
    if (attackIdx > 0) {
      for (let i = attackIdx - 1; i >= Math.max(0, attackIdx - 4); i--) {
        const prev = actions[i];
        if (prev.type === "turn" || prev.type === "attack" || prev.type === "attackResult") break;
        if (prev.type === "skillAction" && prev.playerId === actor.id) {
          pushSkill(prev.skillId);
        }
      }
    }

    // Collect every skill invoked during THIS attack (ATTACK_DECLARED / ATTACK_RESPONSE_BEFORE / ATTACK_DECISION).
    if (attackIdx >= 0) {
      for (let i = attackIdx + 1; i < actions.length; i++) {
        const ev = actions[i];
        if (ev.type === "attackResult" || ev.type === "turn") break;
        if ((ev.type === "skillResponse" || ev.type === "skillNote") && ev.playerId === actor.id) {
          pushSkill(ev.skillId);
        }
      }
    }

    // Also inspect turn actionSourceSkillId when this is an active (non-counter) attack.
    if (!context.isCounter && game.turn?.state?.actionSourceSkillId && game.turn.state.playerId === actor.id) {
      pushSkill(game.turn.state.actionSourceSkillId);
    }

    // Check passive attack-state flags that don't emit logSkill (e.g. Sword Witch Dream Sword, Head Maid flashActive, Fighter dragonFist, Magic Lancer phantom, Moon Goddess paleMoon).
    if (actor.hero?.id === "headMaid" && actor.hero.state?.flashActive && !context.isCounter) {
      pushSkill("flashKill", "瞬·影·杀");
    }
    if ((actor.hero?.id === "swordWitch" || (actor.hero?.id === "swordChild" && actor.hero.state?.admiresWitch))
      && Number(actor.hero.state?.attacksCompleted ?? 0) >= 1 && !context.isCounter) {
      const done = Number(actor.hero.state.attacksCompleted);
      if (done >= 4) pushSkill("dreamSword", "梦想剑（四阶）");
      else if (done >= 2) pushSkill("dreamSword", "梦想剑（二阶）");
      else pushSkill("dreamSword", "梦想剑（一阶）");
    }
  } else {
    // Magic bullet: check if launched via magicFusion or similar skillAction.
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
          pushSkill(prev.skillId);
        }
      }
    }
  }

  const cardName = isAttack ? (CARD_NAMES[context.attack.name] ?? context.attack.name) : "魔弹";
  const elements = isAttack
    ? (context.attackTraits?.elements ?? []).map(e => ELEMENT_NAMES[e] ?? e)
    : [];
  const damage = Number.isFinite(context.damage) ? context.damage : 2;
  const tags = [];
  if (isAttack) {
    if (context.isCounter) tags.push("应战攻击");
    if (damage !== 2) tags.push(`${damage}点伤害`);
    if (context.canCounter === false) tags.push("不可应战");
    if (context.canHolyLight === false) tags.push("不可圣光");
    if (context.canDarkStrike === false) tags.push("不可暗灭");
    if (context.shieldable === false) tags.push("无视圣盾");
  } else {
    tags.push(`${damage}点法术伤害`);
  }

  return {
    kind: isAttack ? "attack" : "magic",
    actorId: actor.id,
    actorName: actor.name,
    actorHeroId: actor.hero?.id ?? "",
    actorHeroName: actor.hero?.name ?? "",
    targetId: target.id,
    factionKey: faction.key,
    factionLabel: faction.label,
    cardName,
    elements,
    damage,
    isCounter: Boolean(context.isCounter),
    skills,
    tags,
  };
}

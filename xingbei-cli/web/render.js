import { hiddenEffectFor } from "../src/card-visibility.js";
import { playableCards } from "../src/playable-cards.js";
import { UNIQUE_SKILL_NAMES } from "../src/unique-skills.js";
// Presentation adapted from v1.6.7 UI, music and nova. See SOURCES.md.
import { CARD_NAMES, ELEMENT_NAMES, FATE_NAMES } from "../src/cards.js";
import { getAlertThreatTheme } from "./hero-factions.js";

const formNames = { heavenSin: "天罪", raging: "狂戾", shadowPrison: "影牢", glassRealm: "琉璃境", holyFlame: "圣炎", elfBlessing: "精灵祝福", shikigami: "式神", bleeding: "流血", darkMoon: "暗月", radiant: "圣煌", flame: "烈焰", iaido: "御魂流居合", dragonFist: "百式幻龙拳", phantom: "幻影", exhausted: "精疲力竭", boilingBlood: "热血沸腾", eternalPrisoner: "永恒囚徒", prayer: "祈祷", runeBurst: "蓄势迸发" };
// Non-tapped persistent/active hero buff states: shown as translucent badge inside top-right WITHOUT rotating the portrait frame.
const heroBuffStates = {
  butterflyDancer: [["witherProtection", "凋零"]],
  swordChild: [["admiresWitch", "倾慕"]],
  headMaid: [["flashActive", "闪击"]],
  mischiefGirl: [["surprise", "Surprise"]],
  holyAdjudicator: [["noSins", "赎罪"]],
  heretic: [["banishing", "放逐"]],
  elderPriest: [["enteringDream", "入梦"]],
};

const DREAM_INACTIVE_PHASES = new Set(["turnBefore", "actionPhaseEnd", "turnEnd"]);

export function getDreamSwordTier(view, player) {
  if (!view || !player || view.winner || view._suppressDreamSword) return 0;
  if (player.id !== view.current) return 0;
  if (view._turnEndingPlayerId === player.id) return 0;
  const heroId = player.hero?.id;
  const active = heroId === "swordWitch" || (heroId === "swordChild" && Boolean(player.hero.state?.admiresWitch));
  if (!active) return 0;

  let count = Number(player.hero.state?.attacksCompleted ?? 0);
  if ("turn" in view) {
    const turnState = view.turn?.state ?? null;
    if (!turnState || turnState.playerId !== player.id || turnState.skipped) return 0;
    if (DREAM_INACTIVE_PHASES.has(turnState.phase)) return 0;
    if (turnState.completed && !(turnState.pendingActions?.length > 0)) return 0;
    const attackCount = Number(turnState.attackCount ?? 0);
    if (attackCount <= 0) return 0;
    count = Math.min(count, attackCount);
  } else if (view._turnPhase && DREAM_INACTIVE_PHASES.has(view._turnPhase)) {
    return 0;
  }

  if (count >= 4) return 4;
  if (count >= 2) return 2;
  if (count >= 1) return 1;
  return 0;
}

const DREAM_TIER4_VFX_MARKUP = `<div class="dream-aura-vfx" aria-hidden="true"><span class="dream-edge-glow"></span><span class="dream-wind-mist"></span><span class="dream-slash s1"></span><span class="dream-slash s2"></span><span class="dream-slash s3"></span><span class="dream-slash s4"></span><span class="dream-slash s5"></span><span class="dream-slash s6"></span><span class="dream-mote m1"></span><span class="dream-mote m2"></span><span class="dream-mote m3"></span><span class="dream-mote m4"></span><span class="dream-mote m5"></span><span class="dream-mote m6"></span><span class="dream-mote m7"></span><span class="dream-mote m8"></span></div>`;
const DREAM_TIER4_RIM_MARKUP = `<span class="dream-aura-rim" aria-hidden="true"></span>`;
const heroMarkers = {
  lawgiver: [["relics", "圣遗物", 3, "relics"], ["silverBullets", "银制子弹", 3, "silverBullets"]],
  cardinal: [["relics", "圣遗物", 3, "relics"], ["silverBullets", "银制子弹", 3, "silverBullets"]],
  chronicler: [["archives", "史料", 3, "archives"]],
  missionary: [["devotion", "虔诚", 4, "devotion"]],
  sinBishop: [["devotion", "虔诚", 4, "devotion"]],
  headMaid: [["threads", "糸", 4, "threads"]],
  barrierMaster: [["ritual", "祭", 3, "ritual"]],
  mystic: [["sorcery", "秘术", 4, "sorcery"]],
  defiler: [["malice", "戾气", 2, "malice"]],
  butterflyDancer: [["chrysalises", "蛹", null, "chrysalis"]],
  inquisitor: [["courtHealing", "裁决所治疗", 4, "courtHealing"], ["rulings", "裁决", 3, "ruling"]],
  templar: [["holySeals", "圣印", 2, "holySeal"]],
  yinYangMaster: [["ghostFire", "鬼火", 3, "ghostFire"]],
  soulWarlock: [["yellowSoul", "黄色灵魂", 6, "yellowSoul"], ["blueSoul", "蓝色灵魂", 6, "blueSoul"]],
  moonGoddess: [["newMoon", "新月", 2, "newMoon"], ["petrification", "石化", 3, "petrification"]],
  apprenticeProducer: [["atoms", "元子", 3, "atoms"]],
  spiritTide: [["surge", "灵涌", 4, "surge"]],
  holyAdjudicator: [["sins", "罪", 3, "sins"]],
  primalArcher: [["faith", "信仰", 10, "faith"]],
  trickHolyArcher: [["faith", "信仰", 10, "faith"], ["cannon", "圣煌辉光炮", null, "cannon"]],
  holyArcher: [["faith", "信仰", 10, "faith"], ["cannon", "圣煌辉光炮", 1, "cannon"]],
  swordEmperor: [["swordQi", "剑气", 5, "swordQi"]],
  azureFlameWitch: [["rebirth", "重生", 4, "rebirth"]],
  bloodSwordSpirit: [["blood", "鲜血", 3, "blood"]],
  beastWarrior: [["souls", "兽魂", 2, "souls"], ["residual", "残心", 4, "residual"]],
  fighter: [["spirit", "斗气", 6, "spirit"]],
  brave: [["rage", "怒气", 4, "rage"], ["intellect", "知性", 4, "intellect"]],
  bard: [["inspiration", "灵感", 3, "inspiration"]],
  redLotusKnight: [["bloodSeals", "血印", 2, "bloodSeals"]],
  elementalist: [["elements", "元素", 3, "element"]],
  adjudicator: [["judgment", "审判", 4, "judgment"]],
  prayer: [["prayerRunes", "祈祷符文", 3, "prayerRunes"]],
  heroicPuppet: [["battleRunes", "战纹", 3, "battleRunes"], ["magicRunes", "魔纹", 3, "magicRunes"]],
};

export function cardContents(card, context = {}) {
  const traits = card.getTraits(context);
  const elems = traits.elements.map(element => ELEMENT_NAMES[element]).join("/");
  const fates = traits.fates.map(fate => FATE_NAMES[fate]).join("/");
  return `<img class="image" draggable="false" src="/assets/card/${card.name}.png" alt=""><span class="info"><span><span class="trait-el">${elems}</span><span class="trait-fate">${fates}</span></span></span><span class="name" aria-hidden="true"></span><span class="range">${(card.uniqueSkills ?? []).map(id => UNIQUE_SKILL_NAMES[id] ?? id).join("<br>")}</span>`;
}

export function cardLabel(card, context = {}) {
  return `${CARD_NAMES[card.name] ?? card.name} · ${card.getTraits(context).elements.map(element => ELEMENT_NAMES[element]).join("/") || "无"}系 · ${card.getTraits(context).fates.map(fate => FATE_NAMES[fate]).join("/") || "无"}命格${card.uniqueSkills?.length ? " · " + card.uniqueSkills.map(id => UNIQUE_SKILL_NAMES[id] ?? id).join(" / ") : ""}`;
}

export function renderTeams(game, nodes, humanId) {
  for (const team of ["red", "blue"]) {
    const data = game.teams[team];
    const stones = game.stoneCounts(team);
    nodes[team].classList.toggle("highlight", game.player(humanId).team === team);
    const markup = `<td>${data.morale}</td><td class="stones">${[...Array(stones.gem)].map(() => '<img src="/assets/stones/gem.png" alt="宝石">').join("")}${[...Array(stones.crystal)].map(() => '<img src="/assets/stones/crystal.png" alt="水晶">').join("")}</td><td>${data.cups}</td>`;
    if (nodes[team]._markup !== markup) { nodes[team].innerHTML = markup; nodes[team]._markup = markup; }
  }
}

const COVERED_PILE_LABELS = {
  ranger: "子弹", curseTalisman: "妖力", orchestraLeader: "音符", holyAdjudicator: "天平",
  lawgiver: "宝珠牌", cardinal: "宝珠牌", chronicler: "遗迹", heretic: "预言",
  elderPriest: "梦兆", headMaid: "影", barrierMaster: "结界", mystic: "言灵",
  butterflyDancer: "茧", starfallWitch: "卢恩", witchHunter: "魔力瓶", elfArcher: "祝福",
  moonGoddess: "暗月", swordEmperor: "剑魂", talismanMaster: "妖力", magicArcher: "充能",
};

const EFFECT_OVERLAY_META = {
  holyShield: {
    glyph: "盾",
    kind: "shield",
    svg: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.5L4.5 5.6v6.1c0 4.9 3.2 8.9 7.5 10.3 4.3-1.4 7.5-5.4 7.5-10.3V5.6L12 2.5z" fill="rgba(165,236,255,0.42)" stroke="#e6fbff" stroke-width="1.8"/></svg>`,
  },
  earthSeal: {
    glyph: "封",
    kind: "seal-earth",
    svg: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" fill="rgba(182,134,76,0.34)" stroke="#f0c888" stroke-width="1.6" stroke-dasharray="3 2"/><polygon points="12,5 18,16 6,16" fill="none" stroke="#ffe1a8" stroke-width="1.4"/></svg>`,
  },
  waterSeal: {
    glyph: "封",
    kind: "seal-water",
    svg: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" fill="rgba(72,168,244,0.34)" stroke="#8cd4ff" stroke-width="1.6" stroke-dasharray="3 2"/><polygon points="12,5 18,16 6,16" fill="none" stroke="#c8ecff" stroke-width="1.4"/></svg>`,
  },
  fireSeal: {
    glyph: "封",
    kind: "seal-fire",
    svg: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" fill="rgba(235,88,68,0.34)" stroke="#ffa08e" stroke-width="1.6" stroke-dasharray="3 2"/><polygon points="12,5 18,16 6,16" fill="none" stroke="#ffd2c4" stroke-width="1.4"/></svg>`,
  },
  windSeal: {
    glyph: "封",
    kind: "seal-wind",
    svg: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" fill="rgba(78,204,132,0.34)" stroke="#98f2be" stroke-width="1.6" stroke-dasharray="3 2"/><polygon points="12,5 18,16 6,16" fill="none" stroke="#d4ffe6" stroke-width="1.4"/></svg>`,
  },
  thunderSeal: {
    glyph: "封",
    kind: "seal-thunder",
    svg: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" fill="rgba(168,118,248,0.34)" stroke="#d2b0ff" stroke-width="1.6" stroke-dasharray="3 2"/><polygon points="12,5 18,16 6,16" fill="none" stroke="#ebdcff" stroke-width="1.4"/></svg>`,
  },
  powerBlessing: {
    glyph: "威",
    kind: "blessing-power",
    svg: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l2.6 5.6L21 9.5l-4.5 4.2 1.2 6.1L12 16.8 6.3 19.8l1.2-6.1L3 9.5l6.4-.9z" fill="rgba(255,196,76,0.38)" stroke="#ffe599" stroke-width="1.6"/></svg>`,
  },
  speedBlessing: {
    glyph: "迅",
    kind: "blessing-speed",
    svg: `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M13.5 3L5.5 13.5h5.8L10 21l8.5-10.5h-5.8z" fill="rgba(104,224,255,0.4)" stroke="#d4f7ff" stroke-width="1.6" stroke-linejoin="round"/></svg>`,
  },
  tricky: {
    glyph: "T",
    kind: "tricky",
    svg: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" fill="rgba(196,94,242,0.36)" stroke="#f2c4ff" stroke-width="1.6"/><text x="12" y="16" text-anchor="middle" fill="#fff" font-size="12" font-weight="700">?</text></svg>`,
  },
};

function cardPrimaryElement(card, game, playerId) {
  const traits = typeof card.getTraits === "function" ? card.getTraits({ game, playerId }) : null;
  return traits?.elements?.[0] ?? card.elements?.[0] ?? "";
}

export function activeBarrierElements(game) {
  const elements = new Set();
  if (!game?.players) return elements;
  for (const player of game.players) {
    if (player.hero?.id !== "barrierMaster") continue;
    for (const card of player.covered ?? []) {
      if (card.location?.pile !== "barrier" || card.coveredVisibility !== "public") continue;
      const traits = typeof card.getTraits === "function" ? card.getTraits({ game, playerId: player.id }) : null;
      for (const element of traits?.elements ?? card.elements ?? []) elements.add(element);
    }
  }
  return elements;
}

export function matchesBarrierAttack(card, game, playerId, barrierElems) {
  if (!barrierElems?.size || card?.type !== "attack") return false;
  const traits = typeof card.getTraits === "function"
    ? card.getTraits({ game, playerId, purpose: "attack" })
    : null;
  return (traits?.elements ?? card.elements ?? []).some(element => barrierElems.has(element));
}

function isBasicStatusCard(card, game) {
  const effectId = card.attachment?.effectId;
  if (["holyShield", "weakness", "poison"].includes(effectId)) return true;
  if (card.category === "basic") return true;
  return game.effects?.get?.(effectId)?.category === "basic";
}

function renderBasicEffectMark(card, { game, player, humanId, seatReveal }) {
  const effectId = card.attachment?.effectId;
  const hidden = !seatReveal && hiddenEffectFor(card, humanId);
  const effectLabel = effectId === "holyShield"
    ? (card.name === "holyShield" ? "圣盾" : "圣盾（天使之墙）")
    : (game.effects?.get?.(effectId)?.name ?? UNIQUE_SKILL_NAMES[effectId] ?? CARD_NAMES[effectId] ?? effectId);

  // Pure native basic effect (card art already matches the effect).
  if (!hidden && card.name === effectId && ["holyShield", "weakness"].includes(effectId)) {
    return `<span class="status-mark native-basic" data-effect-id="${effectId}" title="${effectLabel}"><img src="/assets/card/${card.name}.png" alt="${effectLabel}"></span>`;
  }

  // Dual-layer basic effect: Layer 1 = underlying basic card art (attribute), Layer 2 = translucent effect emblem + glyph.
  const baseImg = hidden ? "/theme/cardback.png" : `/assets/card/${card.name}.png`;
  const elem = hidden ? "" : cardPrimaryElement(card, game, player.id);
  const overlay = EFFECT_OVERLAY_META[effectId] ?? {
    glyph: effectLabel[0] ?? "效",
    kind: "generic",
    svg: `<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5" fill="rgba(255,212,120,0.28)" stroke="#ffe09e" stroke-width="1.5"/></svg>`,
  };
  const baseDesc = hidden ? "暗置基础牌" : (typeof card.getTraits === "function" ? cardLabel(card, { game, playerId: player.id }) : (CARD_NAMES[card.name] ?? card.name));
  const title = `${effectLabel} · 底牌：${baseDesc}`;
  return `<span class="status-mark dual-effect effect-${overlay.kind}${hidden ? " is-hidden-effect" : ""}" data-effect-id="${effectId}" data-element="${elem}" title="${title}"><img class="dual-base" src="${baseImg}" alt="${effectLabel}"><span class="dual-overlay" aria-hidden="true">${overlay.svg}</span><b class="dual-glyph">${overlay.glyph}</b></span>`;
}

function renderHandTray(player, { game, canSeeFace, barrierElems = null }) {
  const rawLimit = player.handLimit;
  const isInfinite = !Number.isFinite(rawLimit) || rawLimit >= 99;
  const slotCap = isInfinite ? 6 : Math.min(6, Math.max(1, rawLimit));
  const trayWidth = slotCap * 22 + (slotCap - 1) * 2 + 8;
  const innerW = trayWidth - 8;
  const count = player.hand.length;
  const step = count > slotCap && count > 1 ? Math.max(4, (innerW - 22) / (count - 1)) : 24;
  const limitLabel = isInfinite ? "∞" : String(rawLimit);
  const wells = Array.from({ length: slotCap }, (_, i) =>
    `<i class="hand-slot-well" style="left:${i * 24}px" aria-hidden="true"></i>`,
  ).join("");
  const cards = player.hand.map((card, i) => {
    const left = Math.round(i * step * 10) / 10;
    if (canSeeFace) {
      const resonant = matchesBarrierAttack(card, game, player.id, barrierElems);
      const desc = (typeof card.getTraits === "function" ? cardLabel(card, { game, playerId: player.id }) : (CARD_NAMES[card.name] ?? card.name))
        + (resonant ? " · 结界共鸣（作为攻击将触发结界）" : "");
      return `<span class="hand-slot-card is-face${resonant ? " barrier-resonant" : ""}" style="left:${left}px" title="${desc}"><img data-hand-card-id="${card.id}" src="/assets/card/${card.name}.png" alt="${desc}"></span>`;
    }
    return `<span class="hand-slot-card is-back" style="left:${left}px"><img src="/theme/cardback.png" alt="手牌"></span>`;
  }).join("");
  const capBadge = isInfinite
    ? `<span class="hand-tray-inf" aria-hidden="true">∞</span>`
    : (rawLimit > 6 ? `<span class="hand-tray-cap" aria-hidden="true">${rawLimit}</span>` : "");
  const highAttr = !isInfinite && rawLimit > 6 ? ` data-limit-high="${rawLimit}"` : "";
  return `<div class="hand-tray${isInfinite ? " is-infinite" : ""}${count > slotCap ? " is-overlapped" : ""}" data-team="${player.team}"${highAttr} style="width:${trayWidth}px" title="手牌 ${count}/${limitLabel}" aria-label="手牌 ${count}/${limitLabel}"><div class="hand-tray-slots">${wells}${cards}</div>${capBadge}</div>`;
}

function renderEnergyTray(player) {
  const gem = player.energy?.gem ?? 0;
  const crystal = player.energy?.crystal ?? 0;
  const total = gem + crystal;
  if (!total) return `<div class="energy-tray" hidden></div>`;
  let items = "";
  if (total <= 3) {
    // Fixed order: Gems FIRST, then Crystals.
    for (let i = 0; i < gem; i++) items += `<span class="energy-stone"><img src="/assets/stones/gem.png" alt="宝石" title="宝石"></span>`;
    for (let i = 0; i < crystal; i++) items += `<span class="energy-stone"><img src="/assets/stones/crystal.png" alt="水晶" title="水晶"></span>`;
  } else {
    if (gem > 0) items += `<span class="energy-stone has-count"><img src="/assets/stones/gem.png" alt="宝石" title="宝石 ${gem}"><b>${gem}</b></span>`;
    if (crystal > 0) items += `<span class="energy-stone has-count"><img src="/assets/stones/crystal.png" alt="水晶" title="水晶 ${crystal}"><b>${crystal}</b></span>`;
  }
  return `<div class="energy-tray" data-team="${player.team}" title="个人能量：${gem}宝石 ${crystal}水晶" aria-label="个人能量 ${gem}宝石 ${crystal}水晶">${items}</div>`;
}

function renderCoveredMiniSlot(card, left, { game, player, showFace, isBright, extraClass = "" }) {
  if (!showFace) {
    return `<span class="covered-slot ${isBright ? "is-bright" : "is-dim"}${extraClass}" style="left:${left}px"><img src="/theme/cardback.png" alt=""></span>`;
  }
  const traits = typeof card.getTraits === "function"
    ? card.getTraits({ game, playerId: player.id })
    : { elements: card.elements ?? [] };
  const elements = traits?.elements ?? [];
  const primaryElem = elements[0] ?? "";
  const needsElemBadge = primaryElem && (card.type === "spell" || elements.length > 1);
  const elemShort = elements.map(e => ELEMENT_NAMES[e] ?? "").join("");
  const badgeHtml = needsElemBadge
    ? `<i class="covered-slot-elem" data-element="${primaryElem}" aria-hidden="true">${elemShort}</i>`
    : "";
  return `<span class="covered-slot ${isBright ? "is-bright" : "is-dim"}${needsElemBadge ? " has-elem-badge" : ""}${extraClass}"${primaryElem ? ` data-element="${primaryElem}"` : ""} style="left:${left}px"><img src="/assets/card/${card.name}.png" alt="">${badgeHtml}</span>`;
}

function renderScaleMiniPan(side, cards, { game, player, showFaceFor }) {
  const isLeft = side === "leftScale";
  const count = cards.length;
  let slotsHtml = "";
  if (count > 0) {
    const step = count > 1 ? Math.floor(2 / (count - 1)) : 0;
    slotsHtml = cards.map((card, i) => {
      const showFace = showFaceFor(card);
      const isBright = card.coveredVisibility === "public" || showFace;
      return renderCoveredMiniSlot(card, i * step, { game, player, showFace, isBright, extraClass: " is-scale-slot" });
    }).join("");
  } else {
    slotsHtml = `<span class="scales-mini-empty" aria-hidden="true">·</span>`;
  }
  return `<span class="scales-mini-side ${isLeft ? "is-left" : "is-right"}${count ? " has-cards" : " is-empty"}"><span class="scales-mini-slots">${slotsHtml}</span><b class="scales-mini-count">${count}</b></span>`;
}

function renderCoveredTray(player, { game, humanId, revealAll, seatReveal }) {
  const covered = player.covered ?? [];
  if (!covered.length) return "";
  const isOwnerView = revealAll || seatReveal || player.id === humanId;
  const showFaceFor = card => revealAll || card.coveredVisibility === "public" || (isOwnerView && card.coveredVisibility !== "concealed");

  // Special dual-pan Balance UI for Holy Adjudicator (leftScale vs rightScale).
  const hasScales = player.hero?.id === "holyAdjudicator"
    || covered.some(c => c.location?.pile === "leftScale" || c.location?.pile === "rightScale");
  if (hasScales) {
    const leftCards = covered.filter(c => c.location?.pile === "leftScale");
    const rightCards = covered.filter(c => c.location?.pile === "rightScale");
    const diff = leftCards.length - rightCards.length;
    const tilt = diff > 0 ? "left" : diff < 0 ? "right" : "even";
    const imminent = Math.abs(diff) > 1;
    const judgment = leftCards.length === 3 && rightCards.length === 3;
    const leftHtml = renderScaleMiniPan("leftScale", leftCards, { game, player, showFaceFor });
    const rightHtml = renderScaleMiniPan("rightScale", rightCards, { game, player, showFaceFor });
    const beamSvg = `<svg class="scales-beam" viewBox="0 0 20 20" aria-hidden="true"><line x1="10" y1="3" x2="10" y2="16.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/><line x1="6.5" y1="16.5" x2="13.5" y2="16.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><g class="scales-beam-arm"><line x1="3" y1="7" x2="17" y2="7" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/><circle cx="3.5" cy="10" r="2" fill="none" stroke="currentColor" stroke-width="1.2"/><circle cx="16.5" cy="10" r="2" fill="none" stroke="currentColor" stroke-width="1.2"/></g></svg>`;
    const title = `神之天平（左 ${leftCards.length}/3 · 右 ${rightCards.length}/3），点击展开查看`;
    return `<button type="button" class="covered-tray scales-tray" data-team="${player.team}" data-player-id="${player.id}" data-tilt="${tilt}" data-imminent="${imminent}" data-judgment="${judgment}" aria-expanded="false" title="${title}" aria-label="${title}">${leftHtml}${beamSvg}${rightHtml}</button>`;
  }

  const label = COVERED_PILE_LABELS[player.hero.id] ?? "盖牌";
  const count = covered.length;
  const visibleSlots = Math.min(3, count);
  const innerW = visibleSlots * 20 + (visibleSlots - 1) * 2;
  const trayWidth = innerW + 8;
  const step = count > 3 ? Math.max(5, (innerW - 20) / (count - 1)) : 22;

  const miniSlots = covered.map((card, i) => {
    const showFace = showFaceFor(card);
    const isBright = card.coveredVisibility === "public" || (isOwnerView && card.coveredVisibility !== "concealed");
    const left = Math.round(i * step * 10) / 10;
    return renderCoveredMiniSlot(card, left, { game, player, showFace, isBright });
  }).join("");

  const countBadge = count > 3 ? `<b class="covered-tray-count">${count}</b>` : "";
  return `<button type="button" class="covered-tray" data-team="${player.team}" data-player-id="${player.id}" aria-expanded="false" style="width:${trayWidth}px" title="${label}（${count}张），点击展开查看" aria-label="${label} ${count}张"><span class="covered-tray-slots" style="width:${innerW}px">${miniSlots}</span>${countBadge}</button>`;
}

function escapeHtmlAttr(text) {
  return String(text ?? "").replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[ch]));
}

function renderMpSeatTag(seatPlayer, { showLock = false } = {}) {
  if (!seatPlayer) return "";
  const isAi = Boolean(seatPlayer.isAi || seatPlayer.aiTakeover);
  const name = escapeHtmlAttr(seatPlayer.aiTakeover ? `${seatPlayer.name}(托管)` : seatPlayer.name);
  const avatarSrc = seatPlayer.avatarPortrait && seatPlayer.avatarPortrait !== "none"
    ? `/assets/character/${seatPlayer.avatarPortrait}.jpg`
    : "/theme/cardback.png";
  const lead = isAi
    ? `<span class="mp-seat-ai-badge">AI</span>`
    : `<img class="mp-seat-avatar" src="${avatarSrc}" alt="">`;
  const trail = showLock
    ? `<span class="mp-seat-lock${seatPlayer.locked ? " is-locked" : ""}">${seatPlayer.locked ? "✓" : "…"}</span>`
    : (!isAi ? `<i class="mp-seat-dot ${seatPlayer.connected === false ? "offline" : "online"}" aria-hidden="true"></i>` : "");
  const title = isAi
    ? (seatPlayer.aiTakeover ? `${seatPlayer.name}（AI 托管中）` : `${seatPlayer.name}（AI 补位）`)
    : `${seatPlayer.name}${seatPlayer.connected === false ? "（离线重连中）" : "（在线）"}`;
  return `<div class="mp-seat-tag${isAi ? " is-ai" : ""}${!isAi && seatPlayer.connected === false ? " is-offline" : ""}" title="${escapeHtmlAttr(title)}">${lead}<span class="mp-seat-name">${name}</span>${trail}</div>`;
}

export function renderPlayers(game, container, humanId, targets = null, revealHands = false, selectedTargets = [], { openCoveredPlayerId = null, onToggleCovered = null, onInspectExclusive = null, seatPlayers = null, attackAlert = null } = {}) {
  const mpSeats = seatPlayers ?? game._mpSeatPlayers ?? null;
  container.dataset.number = game.players.length;
  container.closest("#arena").dataset.number = game.players.length;
  const revealAll = revealHands === true;
  const barrierElems = activeBarrierElements(game);
  for (const player of game.players) {
    const seatReveal = revealAll || (typeof revealHands === "function" && Boolean(revealHands(player)));
    const canSeeHandFace = revealAll || seatReveal || player.id === humanId;
    let node = container.querySelector(`[data-player="${player.id}"]`);
    if (!node) {
      node = document.createElement("article"); node.className = "player";
      node.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); node.click(); }
      });
      container.append(node);
    }
    node.classList.remove("draft-seat", "draft-focus", "draft-ally");
    node.classList.toggle("current", player.id === game.current);
    node.dataset.position = (player.id - humanId + game.players.length) % game.players.length;
    node.dataset.player = player.id;
    node.dataset.team = player.team;
    const selectedOrder = selectedTargets.indexOf(player.id);
    node.classList.toggle("target-selected", selectedOrder >= 0);
    node.tabIndex = targets?.includes(player.id) ? 0 : -1;
    node.classList.toggle("targetable", !!targets?.includes(player.id));
    node.classList.toggle("untargetable", !!targets && !targets.includes(player.id) && selectedOrder < 0);
    const isTapped = Boolean(player.hero.state?.form);
    node.classList.toggle("hero-transformed", isTapped);
    node.classList.toggle("is-tapped", isTapped);
    const dreamTier = getDreamSwordTier(game, player);
    if (dreamTier > 0) node.dataset.dreamTier = String(dreamTier);
    else delete node.dataset.dreamTier;
    const isIncomingAttacker = Boolean(attackAlert && attackAlert.actorId === player.id);
    const isIncomingDefender = Boolean(attackAlert && attackAlert.targetId === player.id);
    node.classList.toggle("is-incoming-attacker", isIncomingAttacker);
    node.classList.toggle("is-incoming-defender", isIncomingDefender);
    if (isIncomingAttacker || isIncomingDefender) {
      const theme = getAlertThreatTheme(attackAlert.threatLevel);
      node.style.setProperty("--alert-color", theme.color);
      node.style.setProperty("--alert-bright", theme.bright);
      node.style.setProperty("--alert-deep", theme.deep);
      node.style.setProperty("--alert-soft", theme.soft);
      node.style.setProperty("--alert-glow", theme.glow);
      node.dataset.alertThreat = theme.key;
    } else {
      node.style.removeProperty("--alert-color");
      node.style.removeProperty("--alert-bright");
      node.style.removeProperty("--alert-deep");
      node.style.removeProperty("--alert-soft");
      node.style.removeProperty("--alert-glow");
      delete node.dataset.alertThreat;
    }
    node.setAttribute("aria-label", `${player.name}，${player.hero.name}，${player.hand.length}张手牌`);

    // Inside top-right of portrait frame: tapped form badge + non-tapped hero buff badges (e.g. 蝶舞者【凋零】).
    const stateBadges = [];
    if (isTapped) {
      const form = formNames[player.hero.state.form] ?? player.hero.state.form;
      stateBadges.push(`<span class="portrait-state-badge is-form" title="${form}形态（横置）">${form}</span>`);
    }
    for (const [field, label] of heroBuffStates[player.hero.id] ?? []) {
      if (player.hero.state?.[field]) {
        stateBadges.push(`<span class="portrait-state-badge is-buff" data-buff-state="${field}" title="${label}状态">${label}</span>`);
      }
    }
    const stateBadgeMarkup = stateBadges.length ? `<div class="portrait-state-stack">${stateBadges.join("")}</div>` : "";

    // Left column: strictly Basic Effects ONLY (including dual-layer basic-card hero effects).
    const leftMarks = [];
    const poisons = player.getStatus("poison");
    if (poisons.length) {
      leftMarks.push(`<span class="status-mark poison-mark" data-effect-id="poison" title="中毒 ×${poisons.length}"><img src="/assets/card/poison.png" alt="中毒"><b>${poisons.length}</b></span>`);
    }
    for (const card of player.statuses) {
      const effectId = card.attachment?.effectId;
      if (effectId === "poison") continue;
      if (!isBasicStatusCard(card, game)) continue;
      leftMarks.push(renderBasicEffectMark(card, { game, player, humanId, seatReveal }));
    }

    // Right column (upper): Hero Exclusive Cards, Field Exclusive Cards & Hero Tokens/Markers (state/form badge moved inside top-right of portrait).
    const rightMarks = [];
    for (const card of player.statuses) {
      if (isBasicStatusCard(card, game)) continue;
      const effectId = card.attachment?.effectId;
      const afterglow = effectId === "primalCannon" && card.attachment.data?.face === "afterglow";
      const exclusiveKey = afterglow ? "primalAfterglow" : effectId;
      const label = afterglow ? "圣煌余辉"
        : effectId === "leftScale" ? "天平·左"
          : effectId === "rightScale" ? "天平·右"
            : game.effects?.get?.(effectId)?.name ?? UNIQUE_SKILL_NAMES[effectId] ?? CARD_NAMES[effectId] ?? effectId;
      const glyph = effectId === "leftScale" ? "左" : effectId === "rightScale" ? "右" : (label.startsWith("五") ? "" : label[0]);
      const image = !seatReveal && hiddenEffectFor(card, humanId) ? "/theme/cardback.png" : `/assets/card/${afterglow ? "primalAfterglow" : card.name}.png`;
      rightMarks.push(`<button type="button" class="status-mark exclusive-mark" data-effect-id="${effectId}" data-exclusive-id="${exclusiveKey}" data-card-id="${card.id}" data-owner-id="${player.id}" title="${label}（点击查看效果）" aria-label="查看专属牌：${label}"><img src="${image}" alt="${label}"><b>${glyph}</b></button>`);
    }
    if (player.hero.id === "heretic") {
      const card = game.field?.find(c => c.id === player.hero.state.prophecyCardId);
      if (card) rightMarks.push(`<button type="button" class="status-mark exclusive-mark" data-exclusive-id="doomProphecy" data-card-id="${card.id}" data-owner-id="${player.id}" title="末日预言／灾殃（点击查看效果）" aria-label="查看专属牌：末日预言"><img src="/assets/card/${card.name}.png" alt="末日预言／灾殃"></button>`);
    }
    if (player.hero.id === "elderPriest") {
      const card = game.field?.find(c => c.id === player.hero.state.dreamCardId);
      if (card) rightMarks.push(`<button type="button" class="status-mark exclusive-mark" data-exclusive-id="blissfulDream" data-card-id="${card.id}" data-owner-id="${player.id}" title="极乐梦境／梦境翻面（点击查看效果）" aria-label="查看专属牌：极乐梦境"><img src="/assets/card/${card.name}.png" alt="极乐梦境"></button>`);
    }
    const roseGardenCard = game.field?.find(card => card.name === "roseGarden");
    if (roseGardenCard) {
      rightMarks.push(`<button type="button" class="status-mark exclusive-mark" data-exclusive-id="roseGarden" data-card-id="${roseGardenCard.id}" data-owner-id="${player.id}" title="血蔷薇庭院（点击查看效果）" aria-label="查看专属牌：血蔷薇庭院"><img src="/assets/card/roseGarden.png" alt="血蔷薇庭院"></button>`);
    }
    for (const [field, label, maximum, image] of heroMarkers[player.hero.id] ?? []) {
      const amount = player.hero.state?.[field] ?? 0;
      if (amount > 0) {
        rightMarks.push(`<span class="element-mark" data-hero-marker="${field}" title="${label} ${amount}${maximum == null ? "" : "/" + maximum}" aria-label="${label} ${amount}${maximum == null ? "" : "/" + maximum}"><img src="/assets/markers/${image}.png" alt="${label}"><b>${amount}</b></span>`);
      }
    }

    // Lower-right outside frame: Larger square healing tiles (translucent when empty).
    const healLimit = Math.max(player.healing, game.getHealingLimit?.(player.id) ?? player.healingLimit ?? 2);
    const compactHp = healLimit > 4 || (isTapped && healLimit > 3);
    const hpMarkup = `<div class="hp${compactHp ? " hp-compact" : ""}" title="治疗 ${player.healing}/${healLimit}" aria-label="治疗 ${player.healing}/${healLimit}">${Array.from({ length: healLimit }, (_, index) => `<span class="hp-pip${index < player.healing ? "" : " lost"}"></span>`).join("")}</div>`;

    const coveredMarkup = renderCoveredTray(player, { game, humanId, revealAll, seatReveal });
    const energyMarkup = renderEnergyTray(player);
    const handTrayMarkup = renderHandTray(player, { game, canSeeFace: canSeeHandFace, barrierElems });
    const avatarSrc = player.hero.portrait === "none" ? "/theme/cardback.png" : `/assets/character/${player.hero.portrait}.jpg`;
    const dreamVfxMarkup = dreamTier === 4 ? DREAM_TIER4_VFX_MARKUP : "";
    const dreamRimMarkup = dreamTier === 4 ? DREAM_TIER4_RIM_MARKUP : "";
    const mpSeatMarkup = mpSeats ? renderMpSeatTag(mpSeats[player.id]) : "";
    const dmgBadge = attackAlert?.damageEstimate?.text ?? (attackAlert?.damage != null ? String(attackAlert.damage) : "");
    const leadSkills = (attackAlert?.skills ?? []).slice(0, 2);
    const attackerAlertMarkup = isIncomingAttacker
      ? `<div class="attacker-alert-pill" role="status"><span class="attacker-alert-lead">${attackAlert.kind === "magic" ? "⚡" : "⚔"} ${escapeHtmlAttr(dmgBadge)}</span>${leadSkills.length ? `<span class="attacker-alert-skills">${leadSkills.map(s => `<em>${escapeHtmlAttr(s.name)}</em>`).join("")}</span>` : ""}</div>`
      : "";

    const markup = `<div class="portrait-frame" data-team="${player.team}"><div class="avatar-clip"><img class="avatar" src="${avatarSrc}" alt="">${dreamVfxMarkup}</div>${dreamRimMarkup}<span class="player-name" title="${player.name}；${player.hero.implemented || player.hero.skills?.length ? "已实现角色技能" : "角色技能尚未实现"}">${player.hero.name}</span>${stateBadgeMarkup}${mpSeatMarkup}${attackerAlertMarkup}${coveredMarkup}${energyMarkup}<div class="left-marks">${leftMarks.join("")}</div><div class="right-marks">${rightMarks.join("")}</div>${hpMarkup}</div>${handTrayMarkup}`;
    if (node._markup !== markup) {
      node.innerHTML = markup;
      node._markup = markup;
    }
    for (const tray of node.querySelectorAll(".covered-tray")) {
      const open = openCoveredPlayerId === player.id;
      tray.classList.toggle("is-open", open);
      tray.setAttribute("aria-expanded", String(open));
      if (!tray._coveredBound) {
        tray._coveredBound = true;
        tray.addEventListener("pointerdown", event => event.stopPropagation());
        tray.addEventListener("click", event => {
          event.stopPropagation();
          tray._onToggle?.(player.id, tray);
        });
        tray.addEventListener("keydown", event => {
          if (event.key === "Enter" || event.key === " ") {
            event.stopPropagation();
            event.preventDefault();
            tray._onToggle?.(player.id, tray);
          }
        });
      }
      tray._onToggle = onToggleCovered;
    }
    for (const mark of node.querySelectorAll(".exclusive-mark")) {
      if (!mark._exclusiveBound) {
        mark._exclusiveBound = true;
        mark.addEventListener("pointerdown", event => event.stopPropagation());
        mark.addEventListener("click", event => {
          event.stopPropagation();
          mark._onInspect?.({
            exclusiveId: mark.dataset.exclusiveId,
            cardId: mark.dataset.cardId || null,
            ownerId: mark.dataset.ownerId != null ? Number(mark.dataset.ownerId) : player.id,
          });
        });
      }
      mark._onInspect = onInspectExclusive;
    }
    const frameNode = node.querySelector(".portrait-frame") || node;
    let badge = node.querySelector(".target-order");
    if (selectedOrder >= 0) {
      if (!badge) {
        badge = document.createElement("span");
        badge.className = "target-order";
        badge.setAttribute("aria-hidden", "true");
        frameNode.append(badge);
      } else if (badge.parentElement !== frameNode) {
        frameNode.append(badge);
      }
      badge.textContent = String(selectedOrder + 1);
    } else if (badge) {
      badge.remove();
    }
  }
}

export function renderDraftSeats(container, { teams, humanId = 0, focusSeat = null, allySeats = [], pickedHeroes = {}, seatMetas = [], seatPlayers = null }) {
  const count = teams.length;
  container.dataset.number = count;
  container.closest("#arena").dataset.number = count;
  const allySet = new Set(allySeats);
  for (let seat = 0; seat < count; seat++) {
    let node = container.querySelector(`[data-player="${seat}"]`);
    if (!node) {
      node = document.createElement("article");
      node.className = "player";
      node.addEventListener("keydown", event => {
        if (event.key === "Enter" || event.key === " ") { event.preventDefault(); node.click(); }
      });
      container.append(node);
    }
    const meta = seatMetas[seat] ?? { label: `${seat + 1}号`, roleTag: "" };
    const picked = pickedHeroes[seat] ?? null;
    const isMine = allySet.has(seat);
    node.classList.remove("current", "targetable", "untargetable", "target-selected", "hero-transformed", "is-tapped");
    delete node.dataset.dreamTier;
    node.classList.add("draft-seat");
    node.classList.toggle("draft-focus", seat === focusSeat);
    node.classList.toggle("draft-ally", isMine);
    node.dataset.position = (seat - humanId + count) % count;
    node.dataset.player = seat;
    node.dataset.team = teams[seat];
    node.tabIndex = isMine ? 0 : -1;
    node.setAttribute("aria-label", `${seat + 1}位 ${teams[seat] === "red" ? "红方" : "蓝方"}${seat === 0 ? " 先手" : ""}${picked ? `，${picked.name}` : ""}`);
    const badge = node.querySelector(".target-order");
    if (badge) badge.remove();
    const avatarMarkup = picked
      ? `<div class="avatar-clip"><img class="avatar" src="${picked.portraitSrc}" alt=""></div><span class="player-name">${picked.name}</span>`
      : `<div class="draft-blank" aria-hidden="true"></div>`;
    const mpSeatMarkup = seatPlayers ? renderMpSeatTag(seatPlayers[seat], { showLock: true }) : "";
    const firstMarkup = seat === 0 ? `<span class="draft-first-tag">FIRST</span>` : "";
    const markup = `<div class="portrait-frame" data-team="${teams[seat]}">${avatarMarkup}${mpSeatMarkup}</div>${firstMarkup}`;
    if (node._markup !== markup) {
      node.innerHTML = markup;
      node._markup = markup;
    }
  }
}

export function renderHand(game, container, humanId, { acceptingAction, selectedCard, locked, onSelect, handChoice = null, restrictToLegal = false, onInspectExclusive = null, hiddenCardIds = null } = {}) {
  const fullHand = !handChoice || handChoice.playable ? playableCards(game.player(humanId)) : game.player(humanId).hand;
  const visibleEntries = [];
  for (let index = 0; index < fullHand.length; index++) {
    const card = fullHand[index];
    if (hiddenCardIds?.has?.(card.id)) continue;
    visibleEntries.push({ index, card });
  }
  const barrierElems = activeBarrierElements(game);
  const existing = new Map([...container.children].map(node => [node.dataset.cardId, node]));
  const activeIds = new Set(visibleEntries.map(entry => entry.card.id));
  for (const node of [...container.children]) if (!activeIds.has(node.dataset.cardId)) node.remove();
  for (const [domPos, { index, card }] of visibleEntries.entries()) {
    const button = existing.get(card.id) || document.createElement("button");
    button.dataset.cardId = card.id; button.dataset.index = index;
    const usable = handChoice ? handChoice.valid.includes(index) : game.legalTargets(humanId, card).length > 0;
    const selected = handChoice ? handChoice.selected.has(index) : selectedCard === index;
    const barrierResonant = matchesBarrierAttack(card, game, humanId, barrierElems);
    const isExclusiveHandCard = card.category === "exclusive" || ["demonBlade", "alienBlade"].includes(card.name);
    const traits = card.getTraits ? card.getTraits({ game, playerId: humanId, purpose: "hand" }) : { elements: card.element ? [card.element] : [], fates: card.fate ? [card.fate] : [] };
    button.className = `card${selected ? " selected" : ""}${usable ? "" : " unusable"}${barrierResonant ? " barrier-resonant" : ""}${isExclusiveHandCard ? " is-exclusive-card" : ""}`;
    if (traits.elements[0]) button.dataset.element = traits.elements[0];
    else delete button.dataset.element;
    button.dataset.elemCount = String(traits.elements.length);
    if (barrierResonant) button.dataset.barrierResonant = "true";
    else delete button.dataset.barrierResonant;
    button.disabled = !acceptingAction || locked || ((handChoice || restrictToLegal) && !usable);
    const context = { game, playerId: humanId, purpose: "hand" };
    const exclusiveInfoBadge = isExclusiveHandCard
      ? `<span class="card-exclusive-info" role="button" tabindex="0" title="查看专属牌效果" aria-label="查看专属牌：${CARD_NAMES[card.name] ?? card.name}">?</span>`
      : "";
    const markup = cardContents(card, context) + exclusiveInfoBadge;
    if (button._markup !== markup) { button.innerHTML = markup; button._markup = markup; }
    const infoTrigger = button.querySelector(".card-exclusive-info");
    if (infoTrigger) {
      infoTrigger.onclick = event => {
        event.stopPropagation();
        event.preventDefault();
        onInspectExclusive?.({ exclusiveId: card.name, cardId: card.id, ownerId: humanId });
      };
      infoTrigger.onkeydown = event => {
        if (event.key === "Enter" || event.key === " ") {
          event.stopPropagation();
          event.preventDefault();
          onInspectExclusive?.({ exclusiveId: card.name, cardId: card.id, ownerId: humanId });
        }
      };
    }
    button.title = (card.location?.zone === "covered" ? "祝福（不计入手牌）：" : "") + cardLabel(card, context) + (barrierResonant ? " · 结界共鸣（作为攻击将触发结界）" : "");
    button.dataset.reserve = String(card.location?.zone === "covered");
    button.setAttribute("aria-label", cardLabel(card, context) + (barrierResonant ? "，结界共鸣" : ""));
    button.setAttribute("aria-pressed", String(selected));
    button.onclick = () => onSelect(Number(button.dataset.index));
    if (container.children[domPos] !== button) container.insertBefore(button, container.children[domPos] || null);
  }
  layoutHand(container);
}

// Extracted from UI.updatehl(): 112px spacing, fold down to 32px, then scroll.
// Keep element & fate badges ALWAYS visible inside the unobstructed left strip when folded (e.g. overflow/爆牌).
export function layoutHand(container) {
  const cards = [...container.children];
  const width = container.parentElement.clientWidth;
  const spacing = cards.length <= 1 ? 112 : Math.max(32, Math.min(112, (width - 128) / (cards.length - 1)));
  container.style.width = `${cards.length ? spacing * (cards.length - 1) + 118 : 0}px`;
  container.parentElement.classList.toggle("scrollh", cards.length > 1 && spacing === 32);
  const offset = Math.max(0, 100 - spacing);
  const folded = offset > 32;
  for (const [index, card] of cards.entries()) {
    card.style.setProperty("--card-x", `${index * spacing}px`);
    const isFolded = folded && index !== cards.length - 1;
    card.classList.toggle("is-folded", isFolded);
    const info = card.querySelector(".info"), text = info?.querySelector("span");
    if (text) text.style.display = "";
    if (info) {
      if (isFolded || index === cards.length - 1) {
        info.style.transform = "";
      } else {
        const shift = offset > 0 ? Math.min(offset, Math.max(0, 94 - info.offsetWidth)) : 0;
        info.style.transform = shift > 0 ? `translateX(-${shift}px)` : "";
      }
    }
  }
}

export function computeStageMetrics(width, height) {
  const w = Math.max(240, Number(width) || 1280);
  const h = Math.max(240, Number(height) || 720);
  const isPortrait = h > w;
  const narrow = w < 900 || h < 500;
  let documentZoom;
  let tallPortrait = false;
  if (w >= 1150 && h >= 680) {
    documentZoom = 1.05;
  } else if (isPortrait) {
    // Smooth continuous portrait zoom: keeps stageWidth >= 860 (zero top-row seat overlap even when tapped)
    // while giving narrow phones (320-430px) a larger, more readable scale than stepped 0.3/0.4 rounding.
    documentZoom = Math.min(1.05, w / 860, h / 860);
  } else {
    // Landscape / foldable / compact: enforce stageWidth >= 1080 and stageHeight >= 660
    // so side seats (5/1) never overlap bottom seat (0) or top-row satellites (4/3/2).
    documentZoom = Math.min(1.05, w / 1080, h / 660);
  }
  const scale = Math.max(0.25, Math.floor(documentZoom * 100) / 100);
  const stageWidth = Math.ceil(w / scale);
  const stageHeight = Math.ceil(h / scale);
  if (isPortrait && stageHeight >= 820) tallPortrait = true;
  const compactTopbar = w <= 640 || (narrow && stageWidth <= 1040);
  return { narrow, tallPortrait, compactTopbar, scale, stageWidth, stageHeight };
}

export function resizeStage() {
  const stage = document.querySelector("#window");
  const { narrow, tallPortrait, compactTopbar, scale, stageWidth, stageHeight } = computeStageMetrics(innerWidth, innerHeight);
  stage.style.width = `${stageWidth}px`;
  stage.style.height = `${stageHeight}px`;
  stage.style.transform = `scale(${scale})`;
  stage.dataset.narrow = String(narrow);
  stage.dataset.tallPortrait = String(tallPortrait);
  stage.dataset.compactTopbar = String(compactTopbar);
  document.documentElement.style.setProperty("--stage-scale", String(scale));
}

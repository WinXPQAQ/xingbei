import { saveInabilityArchive } from './inability-archive.js';
import { installGameRecorder } from '/web/game-recorder.js';
import { playableCards } from "../src/playable-cards.js";
import { resolveAsync } from "/src/resolution/decisions.js";
import {
  modelEnabled, isV36Model, installModel, modelChoice,
  markTurnBoundary, invalidateTurnSearch, executeModelAction,
  getModelMeta, nextSearchMode, setSearchMode,
} from "/web/model-ai.js";
import { PlaybackGate, createModeControls } from "/web/play-mode.js";
import { chooseRoster, SEAT_LABELS } from "/web/roster-picker.js";
import { choosePlayMode } from "/web/mode-menu.js";
import { openHeroCodex } from "/web/hero-codex.js";
import { chooseNormalDraft, chooseMultiDraft } from "/web/draft-picker.js";
import { chooseSimpleBpDraft, chooseCmBpDraft } from "/web/bp-picker.js";
import { openMultiplayerLobby, createMultiplayerRoomView } from "/web/mp-lobby.js";
import { createMultiplayerDraftView } from "/web/mp-draft.js";
import {
  hydrateClientGame,
  mpApi,
  clearRoomSession,
  updateUrlRoomParam,
  buildRoomInviteUrl,
} from "/web/mp-client-game.js";
import { skipDeveloperAction } from "/web/developer-mode.js";
import { openSkillCast } from "/web/skill-cast.js";
import { openDecisionWindow, openGenericChoice, openStonePicker, openTurnActivationWindow, restoreHandBarActions } from "/web/skill-window.js";
import { createSkillInspector } from "/web/skill-inspector.js";
import { createSkillPopover } from "/web/skill-popover.js";
import { createCoveredPopover } from "/web/covered-popover.js";
import { createUpperCardTray } from "/web/card-tray.js";
import { createCardDragController, reorderCardIds, syncArrayOrderInPlace } from "/web/hand-drag.js";
import {
  HERO_FACTION_THEMES,
  getHeroFactionTheme,
  getAlertThreatTheme,
  extractIncomingAttackInfo,
} from "/web/hero-factions.js";
import { createDecisionQueue, classifySmartDecision } from "/web/smart-decisions.js";
import { createExclusiveCardDialog, resolveExclusiveCardInfo } from "/web/exclusive-card-catalog.js";
import { canDirectOrdinaryAction, getTurnActivationPrompt } from "/web/activation-helper.js";
import { getSkillSummary, getSkillSummaryHtml, describeHandChoice } from "/web/skill-catalog.js";
import { getAvailableHeroes, HERO_DEFINITIONS } from "/src/hero.js";
import { CARD_NAMES, ELEMENT_NAMES, FATE_NAMES, compareHandCards } from "/src/cards.js";
import { Game, Timing } from "/src/engine.js";
import { chooseAiAction, chooseAiResponse, chooseAiRuleDecision } from "/src/ai.js";

import { renderTeams, renderPlayers as paintPlayers, renderDraftSeats, renderHand as paintHand, resizeStage, layoutHand } from "/web/render.js";
import { AnimationDirector, presentationView, preloadAnimationAssets, classifyDeckReveal } from "/web/animation.js";
import { Session, Cancelled } from "/web/session.js";

let humanId = 0;
const $ = selector => document.querySelector(selector);
const elements = {
  players: $("#players"), hand: $("#hand"), log: $("#log"), turn: $("#turn-name"), hint: $("#hint"),
  red: $("#red-team"), blue: $("#blue-team"), deck: $("#deck-count"), discard: $("#discard-count"),
  handCount: $("#hand-count"), buy: $("#buy"), synth: $("#synth"), refine: $("#refine"),
  modal: $("#modal"), modalTitle: $("#modal-title"), modalBody: $("#modal-body"), modalActions: $("#modal-actions"), toast: $("#toast"),
};

// Original nova places dialog content and its control bar separately in the arena.
$("#arena").append(elements.modal);
elements.modal.append(elements.modalActions);

// Group base controls and hero active skills cleanly inside #control so 7-skill heroes wrap tidily.
const controlBar = $("#control");
const baseControlGroup = document.createElement("div");
baseControlGroup.className = "control-group base-actions";
const skillControlGroup = document.createElement("div");
skillControlGroup.className = "control-group skill-actions";
skillControlGroup.hidden = true;
baseControlGroup.append(...controlBar.children);
controlBar.append(baseControlGroup, skillControlGroup);

// V3.6 AI Thinking Mode switcher (injected into top-right bar only when V3.6 model is active).
let aiModeBtn = null;
const STAGE_LABELS = {
  direction: "路线",
  skill: "技能",
  targets: "目标",
  targetCount: "目标数",
  costCards: "费用牌",
  card: "出牌",
  mode: "模式",
};
const REQ_LABELS = {
  action: "行动",
  response: "响应",
  healing: "治疗",
  skillChoice: "技能",
};

function setRestartLabel(full, short = full) {
  const btn = $("#restart");
  if (!btn) return;
  btn.innerHTML = `<span class="btn-label-full">${escapeHtmlSafe(full)}</span><span class="btn-label-short">${escapeHtmlSafe(short)}</span>`;
}

function updateAiModeUi(meta) {
  if (!aiModeBtn || !meta) return;
  const preset = meta.searchPresets?.[meta.searchMode];
  const modeLabel = preset?.label ?? meta.searchMode;
  aiModeBtn.innerHTML = `<span class="btn-label-full">AI：${escapeHtmlSafe(modeLabel)}</span><span class="btn-label-short">${escapeHtmlSafe(modeLabel)}</span>`;
  aiModeBtn.dataset.mode = meta.searchMode;
  aiModeBtn.title = `${meta.baseLabel || "V3.6"} · ${preset?.description || modeLabel}（点击切换 思考 / 深度 / 极速）`;
  const badge = $("#test-version-label") ?? $("#test-version");
  if (badge && meta.label) {
    badge.textContent = badge.textContent.replace(/\+ .*$/, `+ ${meta.label}`);
  }
}

const isDev = location.pathname.endsWith("/web/dev.html");
if (isV36Model && !isDev) {
  aiModeBtn = document.createElement("button");
  aiModeBtn.id = "ai-mode-btn";
  aiModeBtn.className = "ai-mode-btn";
  $(".system-right")?.prepend(aiModeBtn);
  updateAiModeUi(getModelMeta());
  // Sync with live server mode on load (preserves choice across page reloads).
  fetch("/api/model/health", { signal: AbortSignal.timeout(5000) })
    .then(r => r.ok ? r.json() : null)
    .then(data => { if (data?.protocol === "entity-v3.6") updateAiModeUi(data); })
    .catch(() => {});
  aiModeBtn.addEventListener("click", () => launch(async () => {
    const targetMode = nextSearchMode(aiModeBtn.dataset.mode);
    aiModeBtn.disabled = true;
    try {
      const updated = await setSearchMode(targetMode);
      updateAiModeUi(updated);
      const preset = updated.searchPresets?.[updated.searchMode];
      notify(`AI 切换为：${preset?.label ?? updated.searchMode}（${preset?.description ?? ""}）`);
    } finally {
      aiModeBtn.disabled = false;
    }
  }));
}

const modelHooks = isV36Model ? {
  onThinking({ active, playerId, searchable, searchMode, reconnecting, attempt, maxAttempts }) {
    if (aiModeBtn) aiModeBtn.classList.toggle("searching", Boolean(active && (searchable || reconnecting)));
    if (!game || isHuman(playerId)) return;
    if (active && reconnecting) {
      elements.hint.textContent = `${game.player(playerId).name} 网络重连中（${attempt}/${maxAttempts}）…`;
    } else if (active && searchable) {
      const meta = getModelMeta();
      const label = meta?.searchPresets?.[searchMode]?.label ?? "思考";
      elements.hint.textContent = `${game.player(playerId).name} 思考中 · ${label}…`;
    }
  },
  onReconnected({ playerId } = {}) {
    if (game && playerId != null && !isHuman(playerId)) {
      elements.hint.textContent = `${game.player(playerId).name} 继续行动…`;
    }
    notify("AI 连接已恢复，继续当前对局");
  },
  async onModelDisconnect({ playerId, error }) {
    if (!game) return false;
    coveredPopover.hide();
    skillPopover.hide(true);
    const playerName = game.player(playerId)?.name ?? "AI";
    elements.hint.textContent = `${playerName} 等待重新连接…`;
    const action = await choose(
      "AI 连接暂时中断",
      [
        { value: "retry", label: "重新连接继续" },
        { value: "restart", label: "重新开始对局" },
      ],
      { detail: `${error?.message || "服务暂不可达"}。对局进度已完整保留，点击「重新连接继续」即可接着当前回合。` },
    );
    if (action === "restart") {
      newGame();
      return false;
    }
    return action === "retry";
  },
  onSearchResult({ playerId, requestType, stage, result }) {
    if (!game) return;
    const player = game.player(playerId);
    const modeLabel = result.horizon ? `H${result.horizon}` : result.searchMode;
    const scope = STAGE_LABELS[stage] ?? REQ_LABELS[requestType] ?? requestType;
    const verdict = result.overridden ? "搜索改选" : result.confirmed ? "搜索确认" : "维持直觉";
    const sec = (result.latencyMs / 1000).toFixed(2);
    const qPart = result.overridden
      ? ` · ΔQ +${Number(result.qDiff ?? 0).toFixed(2)} (t=${Number(result.tStat ?? 0).toFixed(1)})`
      : result.means && result.choice in result.means
        ? ` · V=${Number(result.means[result.choice]).toFixed(2)}`
        : "";
    appendLog(`🧠 [${modeLabel}/${scope}] ${player.name} ${verdict} · ${sec}s · ${result.validRollouts}/${result.totalRollouts}模拟${qPart}`, false, "ai-search");
  },
} : {};

let playMode = "normal";
let humanTeam = "red";
let teamControlMode = "single";
let modeReady = false;
let playback = new PlaybackGate();
let onlineState = null;
let pendingInviteRoomCode = !isDev
  ? (new URLSearchParams(location.search).get("room") || "").trim().toUpperCase()
  : "";
const isOnlineMode = () => playMode === "online" && Boolean(onlineState);
const isTeamMultiControl = () => playMode === "multi" || ((playMode === "bp" || playMode === "cm-bp") && teamControlMode === "multi");
const isHuman = id => {
  if (playMode === "online") return id === humanId;
  if (playMode === "developer") return Number.isInteger(id) && id >= 0 && id < 6;
  if (isTeamMultiControl()) return Number.isInteger(id) && game?.player(id)?.team === humanTeam;
  return playMode !== "spectate" && id === humanId;
};
const modeControls = createModeControls($("#window"), command => launch(() => modeCommand(command)));
const skillInspector = createSkillInspector($("#window"));
const skillPopover = createSkillPopover($("#window"));
const coveredPopover = createCoveredPopover($("#window"));
const exclusiveDialog = createExclusiveCardDialog($("#window"));
const decisionQueue = createDecisionQueue();
const handOrderBySeat = new Map();
const coveredOrderBySeat = new Map();
let activeOverflowTray = null;
let activeCoveredTrayTargetChoice = null;
let activeCoveredTrayRepaint = null;
let activeAttackAlert = null;

// Compact incoming-attack alert banner (4-tier threat color + damage estimate + clickable skill chips with sub-popover).
const attackAlertBanner = document.createElement("aside");
attackAlertBanner.id = "attack-alert-banner";
attackAlertBanner.className = "attack-alert-banner";
attackAlertBanner.hidden = true;
attackAlertBanner.setAttribute("role", "status");
$("#arena").append(attackAlertBanner);

// Non-blocking hand-choice & cross-player skill consequence banner (mounted above hand actions).
const handDecisionBanner = document.createElement("aside");
handDecisionBanner.id = "hand-decision-banner";
handDecisionBanner.className = "hand-decision-banner";
handDecisionBanner.hidden = true;
handDecisionBanner.setAttribute("role", "status");
$("#arena").append(handDecisionBanner);

function setHandDecisionBanner(guide = null) {
  if (!guide || (!guide.detail && !guide.skillName && !guide.visibilityLabel)) {
    handDecisionBanner.hidden = true;
    handDecisionBanner.replaceChildren();
    delete handDecisionBanner.dataset.tone;
    return;
  }
  handDecisionBanner.dataset.tone = guide.tone === "warn" ? "warn" : "info";
  const badgeLabel = [guide.heroName, guide.skillName].filter(Boolean).join(" · ");
  const skillTag = badgeLabel ? `<span class="hdb-skill-tag">${escapeHtmlSafe(badgeLabel)}</span>` : "";
  const visTag = guide.visibilityLabel
    ? `<span class="hdb-vis-tag" data-vis="${escapeHtmlSafe(guide.visibility || "")}">${escapeHtmlSafe(guide.visibilityLabel)}</span>`
    : "";
  const titleHtml = guide.title ? `<strong class="hdb-title">${escapeHtmlSafe(guide.title)}</strong>` : "";
  const detailHtml = guide.detail ? `<div class="hdb-detail">${escapeHtmlSafe(guide.detail)}</div>` : "";
  handDecisionBanner.innerHTML = `<div class="hdb-head">${skillTag}${visTag}${titleHtml}</div>${detailHtml}`;
  handDecisionBanner.hidden = false;
}

const attackSkillPopover = document.createElement("aside");
attackSkillPopover.id = "attack-skill-popover";
attackSkillPopover.className = "attack-skill-popover";
attackSkillPopover.hidden = true;
attackSkillPopover.setAttribute("role", "dialog");
attackSkillPopover.setAttribute("aria-label", "技能效果详情");
$("#window").append(attackSkillPopover);

let attackSkillPopPinned = false;
let attackSkillPopKey = null;
let attackSkillPopChip = null;
let attackSkillPopHovering = false;
let attackSkillShowTimer = null;
let attackSkillHideTimer = null;

function isAttackSkillPopoverOpen() {
  return !attackSkillPopover.hidden;
}

function hideAttackSkillPopover(force = true) {
  clearTimeout(attackSkillShowTimer);
  clearTimeout(attackSkillHideTimer);
  attackSkillShowTimer = null;
  attackSkillHideTimer = null;
  if (!force && attackSkillPopPinned) return;
  attackSkillPopPinned = false;
  attackSkillPopKey = null;
  if (attackSkillPopChip) attackSkillPopChip.classList.remove("is-pop-open");
  attackSkillPopChip = null;
  attackSkillPopover.hidden = true;
  attackSkillPopover.replaceChildren();
}

function scheduleHideAttackSkillPopover(delayMs = 160) {
  clearTimeout(attackSkillShowTimer);
  attackSkillShowTimer = null;
  if (attackSkillPopPinned) return;
  clearTimeout(attackSkillHideTimer);
  attackSkillHideTimer = setTimeout(() => {
    if (!attackSkillPopHovering && !attackSkillPopPinned) hideAttackSkillPopover(true);
  }, delayMs);
}

function positionAttackSkillPopover(chipEl) {
  if (!chipEl || !chipEl.isConnected) return;
  const stageEl = $("#window");
  const stageRect = stageEl.getBoundingClientRect();
  const stageW = stageEl.offsetWidth || stageRect.width || 1280;
  const stageH = stageEl.offsetHeight || stageRect.height || 720;
  const scaleX = stageW ? stageRect.width / stageW : 1;
  const scaleY = stageH ? stageRect.height / stageH : 1;
  const rect = chipEl.getBoundingClientRect();
  const bannerRect = attackAlertBanner.getBoundingClientRect();
  const centerX = ((rect.left + rect.right) / 2 - stageRect.left) / (scaleX || 1);
  const anchorTop = Math.min(rect.top, bannerRect.top);
  const anchorBottom = Math.max(rect.bottom, bannerRect.bottom);
  const relTop = (anchorTop - stageRect.top) / (scaleY || 1);
  const relBottom = (anchorBottom - stageRect.top) / (scaleY || 1);

  attackSkillPopover.style.left = "0px";
  attackSkillPopover.style.top = "0px";
  attackSkillPopover.hidden = false;

  const popW = attackSkillPopover.offsetWidth || 260;
  const popH = attackSkillPopover.offsetHeight || 110;
  const margin = 12;
  const gap = 8;
  const left = Math.max(margin, Math.min(stageW - popW - margin, centerX - popW / 2));
  let top = relTop - popH - gap;
  let placement = "above";
  if (top < margin && relBottom + gap + popH <= stageH - margin) {
    top = relBottom + gap;
    placement = "below";
  } else {
    top = Math.max(margin, Math.min(stageH - popH - margin, top));
  }
  attackSkillPopover.dataset.placement = placement;
  attackSkillPopover.style.left = `${Math.round(left)}px`;
  attackSkillPopover.style.top = `${Math.round(top)}px`;
}

const ALERT_CHIP_KIND_LABELS = {
  activated: "已发动",
  damage: "命中增伤",
  spellDamage: "命中法伤",
  utility: "命中触发",
  barrier: "结界触发",
};

function showAttackSkillPopover(chipEl, { pin = false } = {}) {
  clearTimeout(attackSkillShowTimer);
  clearTimeout(attackSkillHideTimer);
  attackSkillShowTimer = null;
  attackSkillHideTimer = null;
  if (!chipEl || !chipEl.isConnected) return;
  const heroId = chipEl.dataset.heroId || "";
  const skillId = chipEl.dataset.catalogSkillId || chipEl.dataset.skillId || "";
  const skillName = chipEl.dataset.skillName || skillId;
  const chipKind = chipEl.dataset.chipKind || "activated";
  const category = chipEl.dataset.category || chipKind;
  const key = `${chipKind}:${heroId}:${skillId}:${skillName}`;

  if (pin && attackSkillPopPinned && attackSkillPopKey === key && !attackSkillPopover.hidden) {
    hideAttackSkillPopover(true);
    return;
  }

  if (attackSkillPopChip && attackSkillPopChip !== chipEl) {
    attackSkillPopChip.classList.remove("is-pop-open");
  }
  attackSkillPopChip = chipEl;
  attackSkillPopKey = key;
  if (pin) attackSkillPopPinned = true;
  chipEl.classList.add("is-pop-open");

  const heroName = HERO_DEFINITIONS[heroId]?.name ?? "";
  const summaryHtml = getSkillSummaryHtml(heroId, skillId)
    || escapeHtmlSafe(getSkillSummary(heroId, skillId) || "详见角色技能说明");
  const kindLabel = ALERT_CHIP_KIND_LABELS[category] ?? ALERT_CHIP_KIND_LABELS[chipKind] ?? "技能";
  const heroFaction = getHeroFactionTheme(heroId);
  attackSkillPopover.style.setProperty("--pop-accent", heroFaction.color);
  attackSkillPopover.style.setProperty("--pop-glow", heroFaction.glow);
  attackSkillPopover.dataset.category = category;
  attackSkillPopover.innerHTML = `
    <div class="asp-head">
      <strong class="asp-title">${escapeHtmlSafe(skillName)}</strong>
      <span class="asp-kind" data-category="${escapeHtmlSafe(category)}">${escapeHtmlSafe(kindLabel)}</span>
      ${heroName ? `<span class="asp-hero">${escapeHtmlSafe(heroName)}</span>` : ""}
      <button type="button" class="asp-close" aria-label="关闭技能说明">×</button>
    </div>
    <div class="asp-body">${summaryHtml}</div>
  `;
  attackSkillPopover.querySelector(".asp-close")?.addEventListener("click", ev => {
    ev.stopPropagation();
    hideAttackSkillPopover(true);
  });
  positionAttackSkillPopover(chipEl);
}

attackSkillPopover.addEventListener("pointerenter", () => {
  attackSkillPopHovering = true;
  clearTimeout(attackSkillHideTimer);
});
attackSkillPopover.addEventListener("pointerleave", () => {
  attackSkillPopHovering = false;
  scheduleHideAttackSkillPopover(150);
});
attackAlertBanner.addEventListener("click", ev => {
  const chip = ev.target.closest?.(".alert-skill-chip");
  if (!chip) return;
  ev.stopPropagation();
  showAttackSkillPopover(chip, { pin: true });
});
attackAlertBanner.addEventListener("pointerover", ev => {
  if (ev.pointerType && ev.pointerType !== "mouse") return;
  const chip = ev.target.closest?.(".alert-skill-chip");
  if (!chip) return;
  attackSkillPopHovering = true;
  clearTimeout(attackSkillHideTimer);
  if (attackSkillPopPinned) return;
  clearTimeout(attackSkillShowTimer);
  attackSkillShowTimer = setTimeout(() => {
    attackSkillShowTimer = null;
    if (chip.isConnected) showAttackSkillPopover(chip, { pin: false });
  }, 110);
});
attackAlertBanner.addEventListener("pointerout", ev => {
  if (ev.pointerType && ev.pointerType !== "mouse") return;
  const chip = ev.target.closest?.(".alert-skill-chip");
  if (!chip) return;
  const related = ev.relatedTarget;
  if (related && (chip.contains(related) || attackSkillPopover.contains(related))) return;
  attackSkillPopHovering = false;
  scheduleHideAttackSkillPopover(160);
});
document.addEventListener("pointerdown", ev => {
  if (!isAttackSkillPopoverOpen()) return;
  if (attackSkillPopover.contains(ev.target) || ev.target.closest?.(".alert-skill-chip")) return;
  hideAttackSkillPopover(true);
});

function escapeHtmlSafe(text) {
  return String(text ?? "").replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[ch]));
}

function setAttackAlert(alert) {
  activeAttackAlert = alert ?? null;
  hideAttackSkillPopover(true);
  if (!alert) {
    attackAlertBanner.hidden = true;
    attackAlertBanner.replaceChildren();
    delete attackAlertBanner.dataset.threat;
    delete attackAlertBanner.dataset.faction;
    director?.clearAttackAlertBeam?.();
    return;
  }
  const threatTheme = getAlertThreatTheme(alert.threatLevel);
  const factionTheme = HERO_FACTION_THEMES[alert.factionKey] ?? getHeroFactionTheme(alert.actorHeroId);
  attackAlertBanner.dataset.threat = threatTheme.key;
  attackAlertBanner.dataset.faction = factionTheme.key;
  attackAlertBanner.style.setProperty("--alert-color", threatTheme.color);
  attackAlertBanner.style.setProperty("--alert-bright", threatTheme.bright);
  attackAlertBanner.style.setProperty("--alert-deep", threatTheme.deep);
  attackAlertBanner.style.setProperty("--alert-soft", threatTheme.soft);
  attackAlertBanner.style.setProperty("--alert-glow", threatTheme.glow);
  attackAlertBanner.style.setProperty("--faction-color", factionTheme.color);
  attackAlertBanner.style.setProperty("--faction-bright", factionTheme.bright);
  attackAlertBanner.style.setProperty("--faction-glow", factionTheme.glow);

  const elemText = alert.elements?.length ? `[${alert.elements.join("/")}]` : "";
  const estimateText = alert.damageEstimate?.text ?? String(alert.damage ?? 2);
  const damageLabel = alert.damageEstimate?.replaced ? estimateText : `预估 ${estimateText}`;
  const tagsHtml = (alert.tags ?? []).map(t => `<span class="alert-meta-tag">${escapeHtmlSafe(t)}</span>`).join("");

  const renderChip = (skill, chipKind) => {
    const heroId = skill.heroId || alert.actorHeroId || "";
    const catalogSkillId = skill.catalogSkillId || skill.id || "";
    const category = chipKind === "activated" ? "activated" : (skill.category || "utility");
    return `<button type="button" class="alert-skill-chip is-${chipKind}" data-chip-kind="${chipKind}" data-category="${escapeHtmlSafe(category)}" data-hero-id="${escapeHtmlSafe(heroId)}" data-skill-id="${escapeHtmlSafe(skill.id)}" data-catalog-skill-id="${escapeHtmlSafe(catalogSkillId)}" data-skill-name="${escapeHtmlSafe(skill.name)}" title="查看【${escapeHtmlSafe(skill.name)}】效果">${escapeHtmlSafe(skill.name)}</button>`;
  };

  const activatedList = alert.skills ?? [];
  const possibleList = alert.possibleHitSkills ?? [];
  const skillGroups = [];
  if (activatedList.length) {
    skillGroups.push(`<div class="alert-skills-group"><span class="alert-skills-label">已发动</span>${activatedList.map(s => renderChip(s, "activated")).join("")}</div>`);
  }
  if (possibleList.length) {
    skillGroups.push(`<div class="alert-skills-group"><span class="alert-skills-label">命中可能</span>${possibleList.map(s => renderChip(s, "possible")).join("")}</div>`);
  }
  const skillsHtml = skillGroups.length
    ? `<div class="alert-skills-row">${skillGroups.join("")}</div>`
    : "";

  attackAlertBanner.innerHTML = `
    <div class="alert-head-row">
      <span class="alert-faction-badge">${escapeHtmlSafe(factionTheme.label)}</span>
      <strong class="alert-actor">${escapeHtmlSafe(alert.actorHeroName)}</strong><span class="alert-seat">（${escapeHtmlSafe(alert.actorName)}）</span>
      <span class="alert-card">【${escapeHtmlSafe(alert.cardName)}】${escapeHtmlSafe(elemText)}</span>
      <span class="alert-damage-pill" data-threat="${threatTheme.key}"${alert.damageEstimate?.unbounded ? ' data-unbounded="true"' : ""}>${escapeHtmlSafe(damageLabel)}</span>
      ${tagsHtml}
    </div>
    ${skillsHtml}
  `;
  attackAlertBanner.hidden = false;
  director?.showAttackAlertBeam?.(alert.actorId, alert.targetId, threatTheme);
}

const upperTray = createUpperCardTray($("#arena"), {
  getCoveredOrder: pid => coveredOrderBySeat.get(pid) ?? null,
  onCloseInspect: () => { if (game) renderPlayers(shownGame || game); },
});

function reorderOwnHandCard(cardId, targetVisibleIndex) {
  if (!game) return;
  const player = game.player(humanId);
  if (!player?.hand?.length) return;
  const hidden = activeOverflowTray?.stagedIds ?? null;
  const visible = player.hand.filter(c => !hidden?.has(c.id));
  const ids = visible.map(c => c.id);
  const prevSelectedCardId = selectedCard != null ? player.hand[selectedCard]?.id ?? null : null;

  let nextVisibleIds;
  if (ids.includes(cardId)) {
    nextVisibleIds = reorderCardIds(ids, cardId, targetVisibleIndex);
  } else {
    nextVisibleIds = [...ids];
    nextVisibleIds.splice(Math.max(0, Math.min(nextVisibleIds.length, targetVisibleIndex)), 0, cardId);
  }
  const hiddenIds = player.hand.filter(c => hidden?.has(c.id) && c.id !== cardId).map(c => c.id);
  const fullOrder = [...nextVisibleIds, ...hiddenIds];
  handOrderBySeat.set(humanId, fullOrder);
  syncArrayOrderInPlace(player.hand, fullOrder);
  if (prevSelectedCardId != null) {
    const newIdx = playableCards(player).findIndex(c => c.id === prevSelectedCardId);
    selectedCard = newIdx >= 0 ? newIdx : null;
  }
  shownGame = null;
  render();
}

function reorderOwnCoveredCard(cardId, targetIndex) {
  if (!game) return;
  const player = game.player(humanId);
  if (!player?.covered?.length) return;
  const currentIds = [...upperTray.cardsEl.querySelectorAll(".card")].map(n => n.dataset.cardId).filter(Boolean);
  if (!currentIds.includes(cardId)) return;
  const nextSubset = reorderCardIds(currentIds, cardId, targetIndex);
  const rest = player.covered.map(c => c.id).filter(id => !nextSubset.includes(id));
  coveredOrderBySeat.set(humanId, [...nextSubset, ...rest]);
  if (upperTray.mode === "inspect") {
    renderPlayers(shownGame || game);
  } else if (upperTray.mode === "external") {
    activeSkillCast?.repaint?.();
  } else if (upperTray.mode === "selectCovered") {
    activeCoveredTrayRepaint?.();
  }
}

const cardDrag = createCardDragController({
  handContainer: elements.hand,
  trayEl: upperTray.el,
  getTrayCardsContainer: () => upperTray.cardsEl,
  canDragHand: cardNode => Boolean(
    game && (modeReady || isDev) && !game.winner && !presenting && !playback.paused
    && playMode !== "spectate"
    && cardNode?.dataset?.reserve !== "true"
    && (Boolean(activeOverflowTray) || (!handChoice && !targetChoice && !activeSkillCast && !pendingChoice)),
  ),
  canDragTray: () => Boolean(
    game && upperTray.isOpen() && !presenting && !playback.paused
    && ["inspect", "selectCovered", "external", "overflow"].includes(upperTray.mode),
  ),
  isOverflowActive: () => Boolean(activeOverflowTray),
  onReorderHand: (cardId, targetIndex) => reorderOwnHandCard(cardId, targetIndex),
  onReorderTray: (cardId, targetIndex) => {
    if (activeOverflowTray) {
      activeOverflowTray.reorderStaged(cardId, targetIndex);
      return;
    }
    reorderOwnCoveredCard(cardId, targetIndex);
  },
  onMoveHandToOverflow: (cardId, targetIndex) => {
    if (!activeOverflowTray) return;
    activeOverflowTray.stage(cardId, targetIndex);
  },
  onMoveOverflowToHand: (cardId, targetIndex) => {
    if (!activeOverflowTray) return;
    if (activeOverflowTray.unstage(cardId)) {
      reorderOwnHandCard(cardId, targetIndex);
    }
  },
});

coveredPopover.setOnChange(() => { if (game) renderPlayers(shownGame || game); });
let draftPreview = null;
let game;
let recorder = null;
let director = null;
let shownGame = null;

// 5-tier animation speed control (tier 3 = 1.0× current speed as default middle tier).
const SPEED_STORAGE_KEY = "xingbei:speedTier";
const SPEED_PRESETS = [
  { tier: 1, rate: 0.5, label: "0.5×", name: "极慢" },
  { tier: 2, rate: 0.75, label: "0.75×", name: "偏慢" },
  { tier: 3, rate: 1, label: "1.0×", name: "标准" },
  { tier: 4, rate: 1.5, label: "1.5×", name: "偏快" },
  { tier: 5, rate: 2.25, label: "2.25×", name: "极速" },
];
function loadSpeedTier() {
  try {
    const raw = Number(localStorage.getItem(SPEED_STORAGE_KEY));
    if (Number.isInteger(raw) && raw >= 1 && raw <= SPEED_PRESETS.length) return raw;
  } catch { /* ignore storage errors */ }
  return 3;
}
let speedTier = loadSpeedTier();
const currentSpeedPreset = () => SPEED_PRESETS[speedTier - 1] ?? SPEED_PRESETS[2];
const speedControlEl = $("#speed-control");
const speedToggleBtn = $("#speed-toggle");
const speedPopoverEl = $("#speed-popover");
function setSpeedPopover(open) {
  if (!speedPopoverEl || !speedToggleBtn) return;
  speedPopoverEl.hidden = !open;
  speedToggleBtn.setAttribute("aria-expanded", String(open));
}
function isSpeedPopoverOpen() {
  return Boolean(speedPopoverEl && !speedPopoverEl.hidden);
}
function applySpeedTier(tier, { persist = true, announce = false } = {}) {
  const clamped = Math.max(1, Math.min(SPEED_PRESETS.length, Number(tier) || 3));
  speedTier = clamped;
  const preset = currentSpeedPreset();
  if (persist) {
    try { localStorage.setItem(SPEED_STORAGE_KEY, String(clamped)); } catch { /* ignore */ }
  }
  if (director) director.speed = preset.rate;
  if (speedToggleBtn) {
    speedToggleBtn.innerHTML = `<span class="btn-label-full">流速 ${escapeHtmlSafe(preset.label)}</span><span class="btn-label-short">${escapeHtmlSafe(preset.label)}</span>`;
    speedToggleBtn.dataset.tier = String(preset.tier);
    speedToggleBtn.title = `画面流速：${preset.name}（${preset.label}，共 5 档）`;
  }
  if (speedPopoverEl) {
    for (const btn of speedPopoverEl.querySelectorAll(".speed-option")) {
      const active = Number(btn.dataset.tier) === preset.tier;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-checked", String(active));
    }
  }
  if (announce) notify(`画面流速：${preset.name}（${preset.label}）`);
}
if (speedPopoverEl && speedToggleBtn) {
  for (const preset of SPEED_PRESETS) {
    const option = document.createElement("button");
    option.type = "button";
    option.className = "speed-option";
    option.setAttribute("role", "menuitemradio");
    option.dataset.tier = String(preset.tier);
    option.innerHTML = `<span class="speed-opt-tier">${preset.tier}档</span><strong class="speed-opt-name">${preset.name}</strong><span class="speed-opt-rate">${preset.label}</span>`;
    option.addEventListener("click", () => {
      applySpeedTier(preset.tier, { persist: true, announce: true });
      setSpeedPopover(false);
    });
    speedPopoverEl.append(option);
  }
  speedToggleBtn.addEventListener("click", event => {
    event.stopPropagation();
    skillPopover.hide(true);
    coveredPopover.hide();
    setSpeedPopover(!isSpeedPopoverOpen());
  });
  document.addEventListener("pointerdown", event => {
    if (isSpeedPopoverOpen() && !speedControlEl?.contains(event.target)) {
      setSpeedPopover(false);
    }
  });
  applySpeedTier(speedTier, { persist: false, announce: false });
}

// Unified non-blocking pause banner & toggle (works across single-player, multi-control, BP, test & spectate).
const togglePauseBtn = $("#toggle-pause");
const pauseBanner = document.createElement("div");
pauseBanner.id = "pause-banner";
pauseBanner.className = "pause-banner";
pauseBanner.hidden = true;
pauseBanner.setAttribute("role", "status");
pauseBanner.innerHTML = `<div class="pause-banner-pill"><span class="pause-banner-dot" aria-hidden="true"></span><strong>对局已暂停</strong><button type="button" id="resume-pause-btn" class="primary-action">继续对局</button></div>`;
$("#arena").append(pauseBanner);

function syncPauseUi() {
  const allowPause = Boolean(modeReady && !isDev && !isOnlineMode() && game && !game.winner);
  const isPaused = allowPause && playback.paused;
  if (togglePauseBtn) {
    togglePauseBtn.hidden = !allowPause;
    togglePauseBtn.textContent = isPaused ? "继续" : "暂停";
    togglePauseBtn.setAttribute("aria-pressed", String(isPaused));
    togglePauseBtn.title = isPaused ? "继续当前对局" : "暂停当前对局（暂停期间可查看记录、技能与专属牌）";
  }
  pauseBanner.hidden = !isPaused;
  $("#window").classList.toggle("is-paused", isPaused);
}
function setGamePaused(value) {
  const allowPause = Boolean(modeReady && !isDev && game && !game.winner);
  const next = allowPause ? Boolean(value) : false;
  if (playback.paused === next) { syncPauseUi(); return; }
  playback.setPaused(next);
  director?.pause(next);
  if (next) {
    setSpeedPopover(false);
    skillPopover.hide(true);
  }
  syncPauseUi();
  render();
}
togglePauseBtn?.addEventListener("click", () => setGamePaused(!playback.paused));
pauseBanner.querySelector("#resume-pause-btn")?.addEventListener("click", () => setGamePaused(false));

// Dedicated confirmation overlay (isolated from #modal so it never clobbers active combat/skill modals).
const confirmOverlay = document.createElement("div");
confirmOverlay.id = "confirm-overlay";
confirmOverlay.className = "overlay-card-modal hidden";
confirmOverlay.setAttribute("role", "dialog");
confirmOverlay.setAttribute("aria-modal", "true");
confirmOverlay.setAttribute("aria-labelledby", "confirm-overlay-title");
confirmOverlay.innerHTML = `
  <div class="overlay-card-panel confirm-card-panel">
    <h3 id="confirm-overlay-title"></h3>
    <p id="confirm-overlay-desc" class="confirm-overlay-desc"></p>
    <div class="confirm-overlay-actions">
      <button type="button" id="confirm-overlay-ok" class="primary-action"></button>
      <button type="button" id="confirm-overlay-cancel" class="ghost"></button>
    </div>
  </div>
`;
$("#window").append(confirmOverlay);
const confirmTitleEl = confirmOverlay.querySelector("#confirm-overlay-title");
const confirmDescEl = confirmOverlay.querySelector("#confirm-overlay-desc");
const confirmOkBtn = confirmOverlay.querySelector("#confirm-overlay-ok");
const confirmCancelBtn = confirmOverlay.querySelector("#confirm-overlay-cancel");
let confirmResolve = null;
let confirmPreviousFocus = null;
function isConfirmOpen() {
  return !confirmOverlay.classList.contains("hidden");
}
function closeConfirmDialog(result = false) {
  if (!isConfirmOpen()) return;
  confirmOverlay.classList.add("hidden");
  const resolve = confirmResolve;
  const prev = confirmPreviousFocus;
  confirmResolve = null;
  confirmPreviousFocus = null;
  prev?.focus?.();
  resolve?.(result);
}
function openConfirmDialog({ title, desc, okLabel = "确定", cancelLabel = "取消" }) {
  if (isConfirmOpen()) closeConfirmDialog(false);
  confirmPreviousFocus = document.activeElement;
  confirmTitleEl.textContent = title;
  confirmDescEl.textContent = desc;
  confirmOkBtn.textContent = okLabel;
  confirmCancelBtn.textContent = cancelLabel;
  confirmOverlay.classList.remove("hidden");
  confirmCancelBtn.focus();
  return new Promise(resolve => { confirmResolve = resolve; });
}
confirmOkBtn.addEventListener("click", () => closeConfirmDialog(true));
confirmCancelBtn.addEventListener("click", () => closeConfirmDialog(false));
confirmOverlay.addEventListener("click", event => {
  if (event.target === confirmOverlay) closeConfirmDialog(false);
});

function inspectExclusiveCard({ exclusiveId, cardId = null, ownerId = null } = {}) {
  const currentView = shownGame || game;
  if (!currentView || !exclusiveId) return;
  skillPopover.hide(true);
  coveredPopover.hide();
  setSpeedPopover(false);
  const revealAll = ["test", "spectate", "developer"].includes(playMode);
  const info = resolveExclusiveCardInfo(currentView, {
    exclusiveId,
    cardId,
    ownerId,
    viewerId: humanId,
    revealAll,
  });
  exclusiveDialog.show(info);
}

// Allow tapping the exclusive-card "?" info badge even when the parent hand card button is disabled (opponent turn / paused).
elements.hand.addEventListener("click", event => {
  if (event.target.closest?.(".card-exclusive-info")) return;
  for (const trigger of elements.hand.querySelectorAll(".card-exclusive-info")) {
    const rect = trigger.getBoundingClientRect();
    if (event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom) {
      const cardBtn = trigger.closest(".card");
      const currentView = shownGame || game;
      const card = currentView?.cards?.get?.(cardBtn?.dataset.cardId)
        ?? currentView?.player?.(humanId)?.hand?.[Number(cardBtn?.dataset.index)];
      if (card) {
        event.stopPropagation();
        inspectExclusiveCard({ exclusiveId: card.name, cardId: card.id, ownerId: humanId });
      }
      return;
    }
  }
});
let presenting = false;
let animationMode = new URLSearchParams(location.search).get("motion") === "off" ? "off" : "normal";
let acceptingAction = false;
let selectedCard = null;
let actionLog = [];
let session = new Session();
let busy = false;
let targetChoice = null;
let pendingChoice = null;
let modalCancel = null;
let handChoice = null;
let activeSkillCast = null;
let queuedCoveredSelection = null;
let turnActivationDeclined = false;
let repromptTurnActivation = false;
let selectedActivationFallback = null;
let paused = false;
let resumeTurn = null;
let seed;
let sceneId = null;
let events = [];
let keyboardMode = false;
document.addEventListener("keydown", () => { keyboardMode = true; });
document.addEventListener("pointerdown", () => { keyboardMode = false; });
const overflowPolicy = player => modelEnabled || isHuman(player.id) ? "defer" : "ai";

function launch(task) {
  void Promise.resolve().then(task).catch(error => {
    if (!(error instanceof Cancelled)) { console.error(error); notify(error.message); }
  });
}

function configureDecisions() {
  game.onDecision = chooseRuleDecision;
  if (playMode === "developer") {
    // Every yielded decision, including nested damage and responses, belongs to a human.
    game.interactiveDecision = request => chooseRuleDecision(request);
    game.automaticDecision = () => { throw new Error("开发者模式禁止AI代选"); };
  }
}

function cleanupOnlineState() {
  if (!onlineState) return;
  const st = onlineState;
  onlineState = null;
  try { st.eventSource?.close(); } catch { /* ignore */ }
  st.activeDecisionSession?.cancel();
  st.roomView?.hide();
  st.draftView?.hide();
  st.hudPopoverEl?.remove();
  st.hudPillEl?.remove();
  setRestartLabel("重新开始", "重开");
  if (aiModeBtn) aiModeBtn.hidden = false;
}

function formatOnlineWaitingHint(waiting) {
  if (!waiting) return "准备行动";
  if (waiting.isAi) return `${waiting.seatLabel}·${waiting.heroName}（AI）思考中…`;
  const who = `${waiting.playerName}（${waiting.heroName}）`;
  if (waiting.kind === "response") return `等待 ${who} 响应…`;
  if (waiting.kind === "overflow") return `等待 ${who} 弃牌…`;
  if (waiting.kind === "turnActivation") return `等待 ${who} 选择启动…`;
  if (waiting.kind === "weakness") return `等待 ${who} 结算虚弱…`;
  if (waiting.kind === "action" || waiting.kind === "turn") return `等待 ${who} 行动…`;
  return `等待 ${who} 选择…`;
}

async function submitOnlineMainAction(action) {
  if (!isOnlineMode()) return;
  const st = onlineState;
  const decisionId = st.activeDecisionId;
  if (!decisionId || st.activeDecisionKind !== "action") return;
  director?.captureHand();
  acceptingAction = false;
  selectedCard = null;
  busy = true;
  render();
  try {
    await mpApi.submitAction(st.code, st.token, { decisionId, action });
    if (onlineState === st && st.activeDecisionId === decisionId) {
      st.activeDecisionId = null;
      st.activeDecisionKind = null;
    }
  } catch (error) {
    notify(error?.message || "操作提交失败");
    if (onlineState === st && st.activeDecisionId === decisionId) {
      acceptingAction = true;
    }
  } finally {
    if (onlineState === st) {
      busy = false;
      render();
    }
  }
}

async function runOnlineRoom({ code, token, memberId, room: initialRoom, heroes, active, currentDirector }) {
  return active.wait(resolveRoomExit => {
    const st = {
      code,
      token,
      memberId,
      room: initialRoom,
      eventSource: null,
      roomView: null,
      draftView: null,
      matchId: null,
      mySeat: initialRoom?.me?.seat ?? 0,
      lastLogSeq: 0,
      lastEventSeq: 0,
      presentationQueue: [],
      drainingPresentation: false,
      latestMatchPayload: null,
      activeDecisionId: null,
      activeDecisionKind: null,
      activeDecisionSession: null,
      admirationPlayedForMatchId: null,
      finishedModalForMatchId: null,
      connected: false,
      hudPillEl: null,
      hudPopoverEl: null,
    };
    onlineState = st;
    setRestartLabel("退出房间", "退房");
    if (aiModeBtn) aiModeBtn.hidden = true;

    const exitRoom = () => {
      cleanupOnlineState();
      modeReady = false;
      draftPreview = null;
      resolveRoomExit();
    };

    // Compact top-right Room HUD Pill & Members/AI-Takeover Popover
    const hudPill = document.createElement("button");
    hudPill.type = "button";
    hudPill.id = "mp-hud-pill";
    hudPill.className = "mp-hud-pill";
    hudPill.hidden = true;
    hudPill.title = "查看联机房间成员与邀请链接";
    $(".system-right")?.prepend(hudPill);
    st.hudPillEl = hudPill;

    const hudPopover = document.createElement("div");
    hudPopover.id = "mp-hud-popover";
    hudPopover.className = "mp-hud-popover";
    hudPopover.hidden = true;
    $("#window").append(hudPopover);
    st.hudPopoverEl = hudPopover;

    function renderHud() {
      const inMatch = st.room?.phase === "playing" || st.room?.phase === "finished";
      hudPill.hidden = !inMatch;
      hudPill.innerHTML = `<i class="mp-hud-dot ${st.connected ? "online" : "offline"}"></i><span>房间 ${st.code}</span>`;
      if (hudPopover.hidden) return;
      const isHost = st.room?.hostMemberId === memberId;
      const members = st.room?.members ?? [];
      hudPopover.innerHTML = `
        <div class="mp-hud-pop-head">
          <strong>房间 ${st.code}</strong>
          <button type="button" class="ghost mp-mini-btn" id="mp-hud-copy">复制链接</button>
        </div>
        <div class="mp-hud-pop-list"></div>
      `;
      hudPopover.querySelector("#mp-hud-copy").addEventListener("click", async () => {
        const link = buildRoomInviteUrl(st.code);
        try { await navigator.clipboard.writeText(link); notify("已复制房间邀请链接"); }
        catch { notify(link); }
      });
      const listEl = hudPopover.querySelector(".mp-hud-pop-list");
      for (const m of members) {
        const row = document.createElement("div");
        row.className = "mp-hud-member";
        const seatText = m.seat != null ? `${m.seat + 1}位` : "";
        const statusText = m.aiTakeover ? "AI托管" : (m.connected ? "在线" : "离线");
        row.innerHTML = `<span>${seatText} ${m.name}</span><em class="${m.aiTakeover ? "takeover" : (m.connected ? "online" : "offline")}">${statusText}</em>`;
        if (isHost && m.id !== memberId && st.room?.phase === "playing") {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "ghost mp-mini-btn";
          btn.textContent = m.aiTakeover ? "取消托管" : "AI托管";
          btn.addEventListener("click", async () => {
            try { await mpApi.setAiTakeover(st.code, st.token, m.id, !m.aiTakeover); }
            catch (err) { notify(err?.message || "操作失败"); }
          });
          row.append(btn);
        }
        listEl.append(row);
      }
    }

    hudPill.addEventListener("click", event => {
      event.stopPropagation();
      hudPopover.hidden = !hudPopover.hidden;
      renderHud();
    });
    const onOutsideClick = event => {
      if (!hudPopover.hidden && !hudPopover.contains(event.target) && !hudPill.contains(event.target)) {
        hudPopover.hidden = true;
      }
    };
    document.addEventListener("pointerdown", onOutsideClick);

    st.roomView = createMultiplayerRoomView({
      room: initialRoom,
      token,
      memberId,
      elements,
      openModal,
      closeModal,
      notify,
      onLeave: exitRoom,
    });

    st.draftView = createMultiplayerDraftView({
      heroes,
      token,
      elements,
      openModal,
      closeModal,
      onBoardPreview: preview => { draftPreview = preview; render(); },
      skillPopover,
      notify,
      onLeave: async () => {
        try { await mpApi.leaveRoom(st.code, st.token); } catch { /* ignore */ }
        clearRoomSession(st.code);
        updateUrlRoomParam(null);
        exitRoom();
      },
    });

    function clearActiveDecision() {
      if (st.activeDecisionSession) {
        const prev = st.activeDecisionSession;
        st.activeDecisionSession = null;
        prev.cancel();
      }
      st.activeDecisionId = null;
      st.activeDecisionKind = null;
      acceptingAction = false;
      selectedCard = null;
      activeOverflowTray = null;
      activeCoveredTrayTargetChoice = null;
      activeCoveredTrayRepaint = null;
      setAttackAlert(null);
      setHandDecisionBanner(null);
      if (upperTray.mode && upperTray.mode !== "inspect") upperTray.dispose();
      busy = false;
    }

    function appendServerLogs(entries) {
      if (!Array.isArray(entries)) return;
      for (const item of entries) {
        if (item.seq <= st.lastLogSeq) continue;
        st.lastLogSeq = item.seq;
        appendLog(item.line, Boolean(item.turn), item.kind || "");
      }
    }

    function applyHydratedState(payload) {
      if (!payload?.state) return;
      const isNewMatch = st.matchId !== payload.matchId;
      if (isNewMatch) {
        clearActiveDecision();
        decisionQueue.clear();
        handOrderBySeat.clear();
        coveredOrderBySeat.clear();
        upperTray.dispose();
        st.matchId = payload.matchId;
        st.lastLogSeq = 0;
        st.lastEventSeq = 0;
        st.presentationQueue = [];
        st.admirationPlayedForMatchId = null;
        st.finishedModalForMatchId = null;
        actionLog = [];
        elements.log.replaceChildren();
      }
      st.mySeat = payload.mySeat ?? 0;
      humanId = st.mySeat;
      humanTeam = payload.state.players[humanId]?.team ?? "red";
      const hydrated = hydrateClientGame(payload.state);
      if (hydrated) {
        game = hydrated;
        syncArrayOrderInPlace(game.player(humanId).hand, handOrderBySeat.get(humanId));
      }
      appendServerLogs(payload.logs);
      modeReady = true;
      draftPreview = null;
      renderHud();
      render();

      if (payload.admirationLink && st.admirationPlayedForMatchId !== payload.matchId) {
        st.admirationPlayedForMatchId = payload.matchId;
        const { witchSeat, childSeat } = payload.admirationLink;
        void currentDirector.admirationLink(witchSeat, childSeat).catch(() => {});
      }
    }

    function syncOnlineDecision(payload) {
      if (onlineState !== st || active.cancelled || !payload) return;
      if (st.drainingPresentation || st.presentationQueue.length > 0) return;

      if (game?.winner) {
        clearActiveDecision();
        elements.hint.textContent = `${game.winner === "red" ? "红方" : "蓝方"}获胜`;
        render();
        if (st.finishedModalForMatchId !== st.matchId) {
          st.finishedModalForMatchId = st.matchId;
          const finishSession = new Session();
          st.activeDecisionSession = finishSession;
          launch(async () => {
            const choice = await openGenericChoice({
              title: "对局结束",
              choices: [
                { value: "rematch", label: "返回房间再来一局" },
                { value: "leave", label: "退出房间" },
              ],
              detail: `${game.winner === "red" ? "红方" : "蓝方"}获胜`,
              session: finishSession,
              elements,
              openModal,
              closeModal,
              keyboardMode,
              setPending,
            });
            if (onlineState !== st || finishSession.cancelled) return;
            if (choice === "rematch") {
              try { await mpApi.rematch(st.code, st.token); }
              catch (err) { notify(err?.message || "返回房间失败"); }
            } else {
              try { await mpApi.leaveRoom(st.code, st.token); } catch { /* ignore */ }
              clearRoomSession(st.code);
              updateUrlRoomParam(null);
              exitRoom();
            }
          });
        }
        return;
      }

      const pending = payload.pendingDecision ?? null;
      if (!pending) {
        clearActiveDecision();
        elements.hint.textContent = formatOnlineWaitingHint(payload.waiting);
        render();
        return;
      }

      if (st.activeDecisionId === pending.id) {
        if (pending.kind === "action") {
          acceptingAction = true;
          turnActivationDeclined = Boolean(payload.state?.turnCapabilities?.turnActivationDeclined);
          if (!targetChoice && !activeSkillCast && !pendingChoice) {
            elements.hint.textContent = actionPhaseHint();
          }
          render();
        }
        return;
      }

      clearActiveDecision();
      const decSession = new Session();
      st.activeDecisionId = pending.id;
      st.activeDecisionKind = pending.kind;
      st.activeDecisionSession = decSession;

      if (pending.kind === "action") {
        acceptingAction = true;
        turnActivationDeclined = Boolean(payload.state?.turnCapabilities?.turnActivationDeclined);
        const queuedMain = decisionQueue.consumeMainAction(game, humanId);
        if (queuedMain) {
          void submitOnlineMainAction(queuedMain);
          return;
        }
        elements.hint.textContent = actionPhaseHint();
        render();
        return;
      }

      const submitDecisionPayload = async body => {
        try {
          await mpApi.submitDecision(st.code, st.token, { decisionId: pending.id, ...body });
          if (onlineState === st && st.activeDecisionId === pending.id) {
            st.activeDecisionId = null;
            st.activeDecisionKind = null;
          }
        } catch (err) {
          if (onlineState !== st || decSession.cancelled) return;
          notify(err?.message || "提交决策失败");
          st.activeDecisionId = null;
          st.activeDecisionKind = null;
          try {
            const fresh = await mpApi.getRoom(st.code, st.token);
            if (fresh?.room && onlineState === st) handleRoomState(fresh.room);
          } catch { /* ignore */ }
        }
      };

      launch(async () => {
        try {
          // Consume any pre-selected follow-up answer from unified UI flows (e.g. Oracle target, Thunder Scatter charges).
          if (["cardChoice", "playerChoice", "choice"].includes(pending.kind)) {
            const queued = decisionQueue.consume(pending, game);
            if (queued.hit) {
              if (pending.kind === "cardChoice") {
                await submitDecisionPayload({ cardIds: queued.cardIds });
              } else {
                await submitDecisionPayload({ value: queued.value });
              }
              return;
            }
          }

          if (pending.kind === "turnActivation") {
            const picked = await openTurnActivationWindow({
              prompt: pending.prompt,
              game,
              playerId: humanId,
              session: decSession,
              elements,
              openModal,
              closeModal,
              keyboardMode,
              setPending,
            });
            decSession.assert();
            await submitDecisionPayload({ value: picked });
            return;
          }

          if (pending.kind === "response") {
            const hand = playableCards(game.player(humanId));
            const validSet = new Set(pending.validCardIds ?? []);
            const valid = [];
            for (let i = 0; i < hand.length; i++) {
              if (validSet.has(hand[i].id)) valid.push({ index: i, card: hand[i] });
            }
            upperTray.closeInspect(true);
            setAttackAlert(pending.attackAlert ?? null);
            let picked;
            try {
              picked = await chooseResponseTarget(pending.title, valid, pending.targets ?? [], pending.responseKind ?? "attack", decSession);
            } finally {
              if (onlineState === st) setAttackAlert(null);
            }
            decSession.assert();
            if (!picked) {
              await submitDecisionPayload({ decline: true, value: null });
            } else {
              const card = hand[picked.index];
              await submitDecisionPayload({ cardId: card?.id, targetId: picked.targetId });
            }
            return;
          }

          if (pending.kind === "overflow") {
            const hand = game.player(humanId).hand;
            const indexes = await chooseOverflowCards(pending.count, decSession);
            decSession.assert();
            const cardIds = (indexes ?? []).map(i => hand[i]?.id).filter(Boolean);
            await submitDecisionPayload({ cardIds });
            return;
          }

          if (pending.kind === "cardChoice") {
            const hand = game.player(humanId).hand;
            const idToIdx = new Map(hand.map((c, idx) => [c.id, idx]));
            const valid = (pending.validCardIds ?? []).map(id => idToIdx.get(id)).filter(i => i != null);
            const validSets = Array.isArray(pending.validCardIdSets)
              ? pending.validCardIdSets.map(set => set.map(id => idToIdx.get(id)).filter(i => i != null))
              : null;
            const smart = await runSmartDecision({ ...pending, valid, validSets }, decSession);
            if (smart.handled) {
              decSession.assert();
              if (smart.value == null) await submitDecisionPayload({ value: null });
              else await submitDecisionPayload({ cardIds: smart.value.map(i => hand[i]?.id).filter(Boolean) });
              return;
            }
            const coverSkillIds = new Set(["creationCards", "revelationCard"]);
            const confirmLabel = coverSkillIds.has(pending.skillId)
              ? "确认盖牌"
              : pending.purpose === "discard"
                ? (pending.count === 1 ? "确定" : "确认弃置")
                : "确认";
            const guide = describeHandChoice(game, { ...pending, playerId: humanId });
            const picked = await chooseHand(guide.title, hand, {
              count: pending.count,
              valid,
              validSets,
              cancel: Boolean(pending.optional),
              cancelLabel: "不发动",
              confirmLabel,
              showSelectedTraits: true,
              decisionBanner: guide,
              targetSession: decSession,
            });
            decSession.assert();
            if (picked == null) {
              await submitDecisionPayload({ value: null });
            } else {
              const cardIds = picked.map(i => hand[i]?.id).filter(Boolean);
              await submitDecisionPayload({ cardIds });
            }
            return;
          }

          if (pending.kind === "playerChoice") {
            const validIds = (pending.choices ?? []).map(c => c.value);
            const stepText = pending.stepTotal > 1
              ? `${pending.title}（第 ${(pending.stepIndex ?? 0) + 1}/${pending.stepTotal} 名）`
              : pending.title;
            pendingChoice = { title: pending.title, type: "target", valid: validIds, selected: pending.selectedPlayerIds ?? [] };
            try {
              const picked = await chooseTarget(validIds, stepText, { canCancel: false, selectedTargets: pending.selectedPlayerIds ?? [] }, decSession);
              decSession.assert();
              await submitDecisionPayload({ value: picked });
            } finally {
              if (onlineState === st) { pendingChoice = null; render(); }
            }
            return;
          }

          if (pending.kind === "target") {
            const picked = await chooseTarget(pending.targets ?? [], pending.title ?? "选择应战目标", { canCancel: false }, decSession);
            decSession.assert();
            await submitDecisionPayload({ value: picked });
            return;
          }

          // weakness / choice (skillChoice, effectChoice, healing, energyChoice, numberChoice, blockedReason)
          const smartChoice = await runSmartDecision(pending, decSession);
          if (smartChoice.handled) {
            decSession.assert();
            await submitDecisionPayload({ value: smartChoice.value });
            return;
          }
          const picked = await openDecisionWindow({
            request: pending,
            game,
            session: decSession,
            elements,
            openModal,
            closeModal,
            keyboardMode,
            setPending,
          });
          decSession.assert();
          await submitDecisionPayload({ value: picked });
        } catch (err) {
          if (!(err instanceof Cancelled)) throw err;
        }
      });
    }

    async function drainOnlinePresentation() {
      if (st.drainingPresentation || onlineState !== st) return;
      st.drainingPresentation = true;
      presenting = true;
      render();
      try {
        while (st.presentationQueue.length > 0 && onlineState === st && !active.cancelled) {
          const event = st.presentationQueue.shift();
          if (st.presentationQueue.length > 14) {
            // Fast-forward backlog if tab was backgrounded.
            currentDirector.clearDeckReveal();
            if (event.type === "turn" || event.type === "winner") currentDirector.clearDreamSword();
            if (event.view) {
              const snap = (event.type === "turn" || event.type === "winner")
                ? { ...event.view, _suppressDreamSword: true }
                : event.view;
              shownGame = presentationView(snap, game);
              render();
            }
            continue;
          }
          const playerName = event.playerId != null ? game.player(event.playerId).name : "";
          const revealMeta = classifyDeckReveal(event, currentDirector.deckReveal?.count ?? 0);
          if (revealMeta) {
            elements.hint.textContent = currentDirector.instant
              ? `${revealMeta.headerTitle}：翻开【${CARD_NAMES[event.card.name] ?? event.card.name}】`
              : "";
          } else if (event.type === "move" && event.reason === "play") {
            elements.hint.textContent = `${game.player(event.from.playerId).name}使用【${CARD_NAMES[event.card.name]}】`;
          } else if (event.type === "draw") {
            elements.hint.textContent = event.replacementCount && event.replacementLabel
              ? `${playerName}摸${event.cards.length}张牌（${event.replacementLabel}替代${event.replacementCount}张）`
              : `${playerName}摸${event.cards.length}张牌`;
          } else if (event.type === "relay") {
            elements.hint.textContent = `${game.player(event.sourceId).name}向${playerName}传递【魔弹】`;
          } else if (event.type === "damage") {
            elements.hint.textContent = `${playerName}承受${event.amount}点${event.damageType === "spell" ? "法术" : "攻击"}伤害`;
          } else if (event.type === "miss") {
            elements.hint.textContent = `${playerName}：未命中`;
          }
          await currentDirector.show(event, snapshot => {
            if (onlineState !== st) return;
            active.assert();
            shownGame = presentationView(snapshot, game);
            render();
          });
        }
        if (onlineState === st && !active.cancelled) {
          await currentDirector.settleDeckReveal({ holdMs: 420 });
        }
      } catch (err) {
        if (!(err instanceof Cancelled)) console.error("[mp] presentation error:", err);
      } finally {
        if (onlineState === st) {
          st.drainingPresentation = false;
          presenting = false;
          shownGame = null;
          if (st.latestMatchPayload) {
            applyHydratedState(st.latestMatchPayload);
            syncOnlineDecision(st.latestMatchPayload);
          } else {
            render();
          }
        }
      }
    }

    function handleMatchPayload(payload) {
      if (!payload || onlineState !== st) return;
      st.latestMatchPayload = payload;
      if (!st.drainingPresentation && st.presentationQueue.length === 0) {
        applyHydratedState(payload);
        syncOnlineDecision(payload);
      } else {
        appendServerLogs(payload.logs);
        renderHud();
      }
    }

    function handleRoomState(room) {
      if (!room || onlineState !== st) return;
      st.room = room;
      renderHud();
      if (room.phase === "lobby") {
        clearActiveDecision();
        st.matchId = null;
        st.latestMatchPayload = null;
        st.presentationQueue = [];
        st.draftView.hide();
        modeReady = false;
        draftPreview = null;
        render();
        st.roomView.show(room);
      } else if (room.phase === "draft") {
        clearActiveDecision();
        st.roomView.hide();
        modeReady = false;
        st.draftView.show(room);
      } else if (room.phase === "playing" || room.phase === "finished") {
        st.roomView.hide();
        st.draftView.hide();
        if (room.match) handleMatchPayload(room.match);
      }
    }

    // Show initial snapshot immediately, then attach live SSE stream.
    handleRoomState(initialRoom);

    const es = mpApi.connectEvents(code, token);
    st.eventSource = es;
    es.onopen = () => {
      if (onlineState !== st) return;
      st.connected = true;
      renderHud();
    };
    es.onerror = () => {
      if (onlineState !== st) return;
      st.connected = false;
      renderHud();
    };
    es.addEventListener("room_state", ev => {
      try { handleRoomState(JSON.parse(ev.data)); } catch { /* ignore */ }
    });
    es.addEventListener("match_state", ev => {
      try {
        const data = JSON.parse(ev.data);
        if (onlineState !== st) return;
        st.roomView.hide();
        st.draftView.hide();
        handleMatchPayload(data);
      } catch { /* ignore */ }
    });
    es.addEventListener("presentation", ev => {
      try {
        const data = JSON.parse(ev.data);
        if (onlineState !== st || !game || !modeReady) return;
        if (st.matchId && data.matchId !== st.matchId) return;
        appendServerLogs(data.logs);
        if (Array.isArray(data.events) && data.events.length) {
          for (const item of data.events) {
            if ((item.mpSeq ?? 0) <= st.lastEventSeq) continue;
            st.lastEventSeq = item.mpSeq ?? st.lastEventSeq;
            st.presentationQueue.push(item);
          }
          if (st.presentationQueue.length) void drainOnlinePresentation();
        }
      } catch { /* ignore */ }
    });
    es.addEventListener("toast", ev => {
      try {
        const data = JSON.parse(ev.data);
        if (data?.message) notify(data.message);
      } catch { /* ignore */ }
    });

    return () => {
      document.removeEventListener("pointerdown", onOutsideClick);
      if (onlineState === st) cleanupOnlineState();
    };
  });
}

function newGame(nextGame = null, nextSeed = Date.now(), id = null) {
  cleanupOnlineState();
  session.cancel();
  director?.dispose();
  session = new Session();
  playback = new PlaybackGate();
  playMode = "normal"; humanId = 0; humanTeam = "red"; teamControlMode = "single"; modeReady = !!nextGame; draftPreview = null; recorder = null;
  const recordFlag = $("#game-record-status");
  if (recordFlag) recordFlag.textContent = isDev ? "本模式不记录" : "正常对局自动记录";
  $("#window").dataset.playMode = playMode;
  $("#window").dataset.multiControl = "false";
  $("#window").dataset.stage = (modeReady || isDev) ? "game" : "lobby";
  shownGame = null; presenting = false;
  seed = nextSeed;
  sceneId = id;
  game = nextGame || new Game({ seed });
  game.onInabilityArchive = saveInabilityArchive;
  configureDecisions();
  if (playMode !== "developer") installModel(game, isHuman, session, playback.wait.bind(playback, session), modelHooks);
  acceptingAction = false;
  busy = false;
  selectedCard = null;
  targetChoice = null;
  pendingChoice = null;
  modalCancel = null;
  handChoice = null;
  activeSkillCast = null;
  queuedCoveredSelection = null;
  decisionQueue.clear();
  handOrderBySeat.clear();
  coveredOrderBySeat.clear();
  activeOverflowTray = null;
  activeCoveredTrayTargetChoice = null;
  activeCoveredTrayRepaint = null;
  cardDrag.cancel();
  upperTray.dispose();
  setAttackAlert(null);
  setHandDecisionBanner(null);
  turnActivationDeclined = false;
  repromptTurnActivation = false;
  selectedActivationFallback = null;
  finishAction = null;
  resumeTurn = null;
  actionLog = [];
  events = [];
  elements.log.replaceChildren();
  skillInspector.close();
  skillPopover.hide(true);
  coveredPopover.hide();
  exclusiveDialog.hide();
  closeConfirmDialog(false);
  setSpeedPopover(false);
  closeModal();
  clearTimeout(notify.timer);
  elements.toast.classList.remove("show");
  elements.hint.textContent = "准备行动";
  syncPauseUi();
  render();
  const active = session;
  director = new AnimationDirector($("#arena"), active, {
    mode: animationMode,
    speed: currentSpeedPreset().rate,
    getPerspectiveId: () => humanId,
    canSeeHand: id => {
      if (["test", "spectate", "developer"].includes(playMode)) return true;
      if (isTeamMultiControl()) return game?.player(id)?.team === humanTeam;
      return id === humanId;
    },
  });
  const currentDirector = director;
  presenting = true; render();
  const onPresentation = async batch => {
    active.assert(); await playback.wait(active); presenting = true; render();
    try {
      for (const event of batch) {
        await playback.wait(active);
        const playerName = event.playerId != null ? game.player(event.playerId).name : "";
        const revealMeta = classifyDeckReveal(event, currentDirector.deckReveal?.count ?? 0);
        if (revealMeta) {
          elements.hint.textContent = currentDirector.instant
            ? `${revealMeta.headerTitle}：翻开【${CARD_NAMES[event.card.name] ?? event.card.name}】`
            : "";
        }
        if (event.type === "move" && event.reason === "play") elements.hint.textContent = `${game.player(event.from.playerId).name}使用【${CARD_NAMES[event.card.name]}】`;
        if (event.type === "draw") {
          elements.hint.textContent = event.replacementCount && event.replacementLabel
            ? `${playerName}摸${event.cards.length}张牌（${event.replacementLabel}替代${event.replacementCount}张）`
            : `${playerName}摸${event.cards.length}张牌`;
        }
        if (event.type === "relay") elements.hint.textContent = `${game.player(event.sourceId).name}向${playerName}传递【魔弹】`;
        if (event.type === "damage") elements.hint.textContent = `${playerName}承受${event.amount}点${event.damageType === "spell" ? "法术" : "攻击"}伤害`;
        if (event.type === "miss") elements.hint.textContent = `${playerName}：未命中`;
        if (currentDirector.instant && ["damage", "miss", "winner"].includes(event.type)) {
          const name = event.playerId != null ? game.player(event.playerId).name : "";
          notify(event.type === "damage" ? `${name}承受${event.amount}点${event.damageType === "spell" ? "法术" : "攻击"}伤害` : event.type === "miss" ? `${name}：未命中` : `${event.team === "red" ? "红方" : "蓝方"}获胜`);
        }
        await currentDirector.show(event, snapshot => { active.assert(); shownGame = presentationView(snapshot, game); render(); });
        await playback.wait(active);
      }
      await currentDirector.settleDeckReveal({ holdMs: 420 });
    } catch (error) {
      if (session === active) shownGame = null;
      throw error;
    } finally { if (session === active) { presenting = false; render(); } }
  };
  game.enablePresentation(onPresentation);
  launch(async () => {
    active.assert();
    if (!nextGame) {
      let lobbyTab = "main";
      let setupChoice = null;
      while (!setupChoice) {
        let picked;
        if (pendingInviteRoomCode) {
          picked = { mode: "online", tab: "main", inviteCode: pendingInviteRoomCode };
          pendingInviteRoomCode = "";
        } else {
          picked = await choosePlayMode({ session: active, elements, openModal, closeModal, initialTab: lobbyTab });
          active.assert();
          lobbyTab = picked.tab;
        }
        const heroes = getAvailableHeroes();
        if (picked.mode === "codex") {
          await openHeroCodex({ session: active, heroes, elements, openModal, closeModal, skillPopover });
          active.assert();
          continue;
        }
        if (picked.mode === "online") {
          playMode = "online";
          $("#window").dataset.playMode = playMode;
          const joined = await openMultiplayerLobby({
            session: active,
            elements,
            openModal,
            closeModal,
            notify,
            initialRoomCode: picked.inviteCode ?? "",
          });
          active.assert();
          if (!joined) {
            playMode = "normal";
            $("#window").dataset.playMode = playMode;
            continue;
          }
          await runOnlineRoom({ ...joined, heroes, active, currentDirector });
          active.assert();
          playMode = "normal";
          $("#window").dataset.playMode = playMode;
          continue;
        }
        playMode = picked.mode;
        $("#window").dataset.playMode = playMode;
        if (playMode === "normal") {
          const draft = await chooseNormalDraft({
            session: active, heroes, poolSize: picked.poolSize, elements, openModal, closeModal, skillPopover,
            onBoardPreview: preview => { draftPreview = preview; render(); },
          });
          active.assert();
          if (!draft) continue;
          setupChoice = { heroIds: draft.heroIds, teams: draft.teams, layoutShort: draft.layoutShort, humanSeat: draft.humanSeat, humanTeam: draft.humanTeam };
        } else if (playMode === "multi") {
          const draft = await chooseMultiDraft({
            session: active, heroes, poolSize: picked.poolSize, elements, openModal, closeModal, skillPopover,
            onBoardPreview: preview => { draftPreview = preview; render(); },
          });
          active.assert();
          if (!draft) continue;
          setupChoice = { heroIds: draft.heroIds, teams: draft.teams, layoutShort: draft.layoutShort, humanSeat: draft.humanSeat, humanTeam: draft.humanTeam, controlMode: "multi" };
        } else if (playMode === "bp" || playMode === "cm-bp") {
          const chooser = playMode === "cm-bp" ? chooseCmBpDraft : chooseSimpleBpDraft;
          const draft = await chooser({
            session: active, heroes, elements, openModal, closeModal, skillPopover,
            onBoardPreview: preview => { draftPreview = preview; render(); },
          });
          active.assert();
          if (!draft) continue;
          setupChoice = {
            heroIds: draft.heroIds,
            teams: draft.teams,
            layoutShort: draft.layoutShort,
            humanSeat: draft.humanSeat,
            humanTeam: draft.humanTeam,
            controlMode: draft.controlMode ?? "multi",
            bpSummary: draft.bpSummary ?? null,
          };
        } else {
          const rosterChoice = await chooseRoster(active, heroes, elements, openModal, closeModal, { allowBack: true });
          active.assert();
          if (!rosterChoice) continue;
          const heroIds = Array.isArray(rosterChoice) ? rosterChoice : rosterChoice.heroIds;
          const teams = Array.isArray(rosterChoice) ? undefined : rosterChoice.teams;
          const seat = !Array.isArray(rosterChoice) && Number.isInteger(rosterChoice.humanSeat) && rosterChoice.humanSeat >= 0 && rosterChoice.humanSeat < 6
            ? (playMode === "spectate" ? 0 : rosterChoice.humanSeat)
            : 0;
          setupChoice = { heroIds, teams, humanSeat: seat, humanTeam: teams?.[seat] ?? "red" };
        }
      }
      humanId = setupChoice.humanSeat;
      humanTeam = setupChoice.humanTeam;
      teamControlMode = setupChoice.controlMode ?? (playMode === "multi" ? "multi" : "single");
      $("#window").dataset.multiControl = String(isTeamMultiControl());
      const revealHiddenLogs = ["test", "spectate", "developer"].includes(playMode);
      game = new Game({ seed, heroIds: setupChoice.heroIds, ...(setupChoice.teams ? { teams: setupChoice.teams } : {}), revealHiddenLogs }).setup();
      game.onInabilityArchive = saveInabilityArchive;
      configureDecisions();
      if (playMode !== "developer") installModel(game, isHuman, session, playback.wait.bind(playback, session), modelHooks);
      const controlledHumanSeats = isTeamMultiControl()
        ? game.players.filter(p => p.team === humanTeam).map(p => p.id)
        : [humanId];
      recorder = installGameRecorder(game, {
        mode: playMode,
        controlMode: isTeamMultiControl() ? "multi" : "single",
        humanSeat: humanId,
        humanTeam,
        humanSeats: controlledHumanSeats,
        layoutShort: setupChoice.layoutShort ?? null,
        bpSummary: setupChoice.bpSummary ?? null,
        session: active,
        developerScene: isDev,
      });
      game.enablePresentation(onPresentation);
      modeReady = true;
      if (playMode === "normal") {
        const me = game.player(humanId);
        appendLog(`普通模式开局：坐次 ${setupChoice.layoutShort ?? ""}，你的位置为 ${humanId + 1}号位 ${me.name}（${me.hero.name}）`, true);
        notify(`你的位置：${humanId + 1}号位 ${me.name} · ${me.hero.name}`);
      } else if (playMode === "multi") {
        const allies = game.players.filter(p => p.team === humanTeam).map(p => `${p.id + 1}${p.name}·${p.hero.name}`).join(" / ");
        appendLog(`多控模式开局：坐次 ${setupChoice.layoutShort ?? ""}，执掌${humanTeam === "red" ? "红方" : "蓝方"}（${allies}），己方手牌互通`, true);
        notify(`多控模式：执掌${humanTeam === "red" ? "红方" : "蓝方"}（3 控通牌）`);
      } else if (playMode === "bp" || playMode === "cm-bp") {
        const modeTitle = playMode === "cm-bp" ? "CM-BP 模式" : `BP 模式（${setupChoice.bpSummary?.includeSpecial ? "含特典" : "不含特典"}）`;
        const heroNames = new Map(getAvailableHeroes().map(h => [h.id, h.name]));
        const fmtBans = ids => (ids?.length ? ids.map(id => heroNames.get(id) ?? id).join("、") : "无");
        const allies = game.players.filter(p => p.team === humanTeam).map(p => `${p.id + 1}${p.name}·${p.hero.name}`).join(" / ");
        const ctrlText = isTeamMultiControl()
          ? `执掌${humanTeam === "red" ? "红方" : "蓝方"}（3 控通牌：${allies}）`
          : `单控 ${humanId + 1}号位 ${game.player(humanId).name}（${game.player(humanId).hero.name}）`;
        const wr = setupChoice.bpSummary?.actualMatchupRedWR ?? setupChoice.bpSummary?.terminalValueRed;
        const wrText = wr != null ? `，阵容评估红方胜率 ${(wr * 100).toFixed(1)}%` : "";
        appendLog(`${modeTitle}开局：红禁[${fmtBans(setupChoice.bpSummary?.redBans)}] / 蓝禁[${fmtBans(setupChoice.bpSummary?.blueBans)}]，${ctrlText}${wrText}`, true);
        notify(`${playMode === "cm-bp" ? "CM-BP" : "BP"} 开局：${isTeamMultiControl() ? `${humanTeam === "red" ? "红方" : "蓝方"} 3 控通牌` : `${humanId + 1}号位 ${game.player(humanId).hero.name}`}`);
      }
      render();
      for (const player of game.players) {
        game.recordPresentation("draw", { playerId: player.id, cards: player.hand.map(card => card.toJSON()) });
        const view = game.presentationEvents.at(-1).view;
        for (const later of view.players) if (later.id > player.id) later.hand = [];
        view.deckCount = game.cards.size - view.players.reduce((total, member) => total + member.hand.length, 0);
      }
      // Start from empty hands visually; actual setup is already complete.
      const snapshot = game.presentationEvents[0]?.view;
      if (snapshot) {
        const empty = structuredClone(snapshot);
        for (const player of empty.players) player.hand = [];
        empty.deckCount = game.cards.size;
        shownGame = presentationView(empty, game); render();
        await preloadAnimationAssets(); await document.fonts.ready; active.assert();
        await game.onPresentation(game.presentationEvents.splice(0));
      }
      const admiringChild = game.players.find(p => p.hero.id === "swordChild" && p.hero.state?.admiresWitch);
      const swordWitch = admiringChild ? game.players.find(p => p.hero.id === "swordWitch") : null;
      if (admiringChild && swordWitch) {
        shownGame = null;
        render();
        await currentDirector.admirationLink(swordWitch.id, admiringChild.id);
        active.assert();
      }
    }
    await preloadAnimationAssets(); await document.fonts.ready; active.assert();
    presenting = false; render();
    try {
      await runTurns(active);
    } catch (error) {
      if (!(error instanceof Cancelled) && session === active) {
        elements.hint.textContent = `对局异常中断：${error?.message || "请重新开始"}`;
      }
      throw error;
    }
  });
}

function canFreeSwitchSeat() {
  return isTeamMultiControl() && modeReady && !game?.winner && !playback.paused
    && !busy && !pendingChoice && !targetChoice && !activeSkillCast && !handChoice;
}

function switchPerspective(seatId, { record = true, forceClearSnapshot = false } = {}) {
  if (!Number.isInteger(seatId) || seatId < 0 || seatId >= 6) return false;
  if (seatId === humanId) {
    if (forceClearSnapshot && !presenting) shownGame = null;
    return false;
  }
  skillPopover.hide(true);
  coveredPopover.hide();
  upperTray.closeInspect(true);
  humanId = seatId;
  selectedCard = null;
  if (forceClearSnapshot || !presenting) shownGame = null;
  if (record && isTeamMultiControl() && game) {
    recorder?.viewed(humanId, game.player(humanId).hand.map(card => card.id));
  }
  const arena = $("#arena");
  arena.classList.add("instant-switch");
  render();
  void arena.offsetWidth;
  arena.classList.remove("instant-switch");
  if (acceptingAction && !presenting && !game?.winner) {
    if (humanId === game.current) {
      elements.hint.textContent = actionPhaseHint();
    } else {
      const viewed = game.player(humanId), acting = game.player(game.current);
      elements.hint.textContent = `查看 ${viewed.name}·${viewed.hero.name} 手牌（当前由 ${acting.name} 行动）`;
    }
  }
  return true;
}

function focusControlledSeat(playerId) {
  const canSwitch = playMode === "developer" || (isTeamMultiControl() && isHuman(playerId));
  if (!canSwitch) return;
  if (!Number.isInteger(playerId) || playerId < 0 || playerId >= 6) throw new Error("决策缺少有效座位");
  if (playerId !== humanId) {
    switchPerspective(playerId, { record: isTeamMultiControl(), forceClearSnapshot: true });
  } else {
    shownGame = null;
    selectedCard = null;
    render();
  }
}

async function prepareHumanSeatDecision(playerId, active) {
  if (game.presentationEvents.length) {
    await game.flushPresentation();
    active.assert();
  }
  focusControlledSeat(playerId);
}

function render() {
  const view = shownGame || game;
  if (game?.winner && playback.paused) {
    playback.setPaused(false);
    director?.pause(false);
  }
  syncPauseUi();
  $("#window").dataset.stage = (modeReady || isDev) ? "game" : draftPreview ? "draft" : "lobby";
  const overflowHandChoice = activeOverflowTray
    ? {
        valid: game.player(humanId).hand.map((_, idx) => idx),
        selected: new Set(),
        select(index) {
          const card = game.player(humanId).hand[index];
          if (card) activeOverflowTray?.stage(card.id);
        },
      }
    : null;
  const activeHandChoice = activeSkillCast?.handChoice ?? overflowHandChoice ?? handChoice;
  const activeTargetChoice = activeSkillCast?.targetChoice ?? activeCoveredTrayTargetChoice ?? targetChoice;
  const activeSelectedCard = activeSkillCast ? activeSkillCast.selectedCard : selectedCard;
  const teamMulti = isTeamMultiControl();
  const viewingActingSeat = !acceptingAction || humanId === game.current;
  const multiActing = teamMulti && (!!pendingChoice || !!targetChoice || !!activeSkillCast || !!handChoice);
  const multiCanSwitch = canFreeSwitchSeat();
  const multiSeats = teamMulti && modeReady
    ? view.players.filter(p => p.team === humanTeam).map(p => ({
      id: p.id,
      label: `${p.id + 1}${p.name}`,
      heroName: p.hero.name,
      handCount: p.hand.length,
      selected: p.id === humanId,
      turn: p.id === view.current,
    }))
    : null;
  modeControls.update(playMode, {
    ready: modeReady,
    editable: canEditTest(),
    hasCards: game.player(humanId).hand.length > 0,
    paused: playback.paused,
    controlled: `${humanId + 1}号位 ${game.player(humanId).name} · ${game.player(humanId).hero.name}`,
    morale: { red: game.teams.red.morale, blue: game.teams.blue.morale },
    multiControl: teamMulti,
    multiSeats,
    multiActing,
    multiCanSwitch,
  });
  skillInspector.update(game, humanId);
  renderTeams(view, { red: elements.red, blue: elements.blue }, humanId);
  elements.deck.textContent = view.deck.length;
  elements.discard.textContent = view.discard.length;
  elements.turn.textContent = view.player(view.current).name;
  elements.handCount.textContent = `${view.player(humanId).hand.length} / ${view.player(humanId).handLimit}`;
  renderPlayers(view);
  const caps = isOnlineMode() ? (game._mpTurnCapabilities ?? null) : null;
  const directOrdinary = caps ? Boolean(caps.canDirectOrdinary) : (turnActivationDeclined || canDirectOrdinaryAction(game, humanId));
  $("#window").classList.toggle("is-overflow-choice", Boolean(activeOverflowTray));
  $("#window").classList.toggle("has-upper-tray", upperTray.isOpen());
  paintHand(view, elements.hand, humanId, {
    acceptingAction: !presenting && !playback.paused && ((acceptingAction && viewingActingSeat && (!!game.turn.state?.activationDone || directOrdinary || !!activeTargetChoice?.skillCards)) || !!activeHandChoice), selectedCard: activeSelectedCard, locked: presenting || playback.paused || (busy && !activeTargetChoice && !activeHandChoice), handChoice: activeHandChoice, restrictToLegal: viewingActingSeat && (caps ? Boolean(caps.hasExtraActions) : game.turn.hasExtraActions()),
    hiddenCardIds: activeOverflowTray?.stagedIds ?? null,
    onSelect: index => activeHandChoice ? activeHandChoice.select(index) : launch(() => selectCard(index)),
    onInspectExclusive: inspectExclusiveCard,
  });
  const player = game.player(humanId), stones = game.stoneCounts(player.team);
  $("#sort-hand").disabled = playMode === "spectate" || presenting || playback.paused || busy || !!activeTargetChoice || !!pendingChoice || !!activeSkillCast;
  const locked = presenting || playback.paused || !acceptingAction || !viewingActingSeat || busy || !!activeTargetChoice || !!activeSkillCast;
  const hideActionsForPeek = acceptingAction && !viewingActingSeat;
  if (hideActionsForPeek) {
    const actor = game.player(game.current);
    returnActingSeat.textContent = `切回行动：${actor.name}·${actor.hero.name}`;
    returnActingSeat.hidden = false;
    returnActingSeat.disabled = presenting || playback.paused || busy;
  } else {
    returnActingSeat.hidden = true;
  }
  const hasExtra = caps ? Boolean(caps.hasExtraActions) : game.turn.hasExtraActions();
  const canAct = caps ? Boolean(caps.canActivate) : game.canActivate(humanId);
  const canRef = caps ? Boolean(caps.canRefreshUnableHand) : game.canRefreshUnableHand(humanId);
  const canBuy = caps ? Boolean(caps.canDrawSpecial) : game.canDrawSpecial(humanId);
  const canSyn = caps ? Boolean(caps.canSynthesize) : (game.canDrawSpecial(humanId) && stones.total >= 3);
  const canRefn = caps ? Boolean(caps.canRefine) : game.canRefine(humanId);
  endExtra.hidden = hideActionsForPeek || !hasExtra; endExtra.disabled = locked;
  activateTurn.hidden = hideActionsForPeek || !canAct || directOrdinary || !!targetChoice; activateTurn.disabled = locked;
  refreshHand.hidden = hideActionsForPeek || !canRef; refreshHand.disabled = locked;
  elements.buy.disabled = locked || !canBuy;
  elements.synth.disabled = locked || !canSyn;
  elements.refine.disabled = locked || !canRefn;
  elements.buy.hidden = hideActionsForPeek || !canBuy || !!targetChoice;
  elements.synth.hidden = hideActionsForPeek || !canSyn || !!targetChoice;
  renderSkillControls(locked, directOrdinary, hideActionsForPeek);
  elements.refine.hidden = hideActionsForPeek || !canRefn || !!targetChoice;
  $("#cancel-target").hidden = !targetChoice || !!activeSkillCast;
  $("#cancel-target").disabled = playback.paused;
  baseControlGroup.hidden = ![...baseControlGroup.children].some(node => !node.hidden);
  $("#control").hidden = (!modeReady && !isDev) || playMode === "spectate" || !!pendingChoice || !!activeSkillCast || Boolean(activeOverflowTray);
  $(".center-hint").hidden = (!modeReady && !isDev) || !!activeSkillCast || upperTray.isOpen() || (!!pendingChoice && !["hand", "target"].includes(pendingChoice.type));
}

function renderPlayers(view = shownGame || game) {
  if (draftPreview && !modeReady && !isDev) {
    coveredPopover.hide();
    renderDraftSeats(elements.players, draftPreview);
    const allySet = new Set(draftPreview.allySeats ?? []);
    for (const node of elements.players.children) {
      const seat = Number(node.dataset.player);
      node.onclick = draftPreview.onSeatClick && allySet.has(seat) ? () => draftPreview.onSeatClick(seat) : null;
    }
    return;
  }
  const activeTargetChoice = activeSkillCast?.targetChoice ?? activeCoveredTrayTargetChoice ?? targetChoice;
  const revealHands = !modeReady ? false
    : ["test", "spectate", "developer"].includes(playMode) ? true
      : isTeamMultiControl() ? (player => player.team === humanTeam)
        : false;
  const revealAll = revealHands === true;
  const seatRevealFor = player => revealAll || (typeof revealHands === "function" && Boolean(revealHands(player)));
  paintPlayers(view, elements.players, humanId, presenting ? null : activeTargetChoice?.targets, revealHands, presenting ? [] : (activeTargetChoice?.selectedTargets ?? []), {
    openCoveredPlayerId: upperTray.inspectPlayerId() ?? coveredPopover.activePlayerId(),
    attackAlert: presenting ? null : activeAttackAlert,
    onInspectExclusive: inspectExclusiveCard,
    onToggleCovered: (pid, anchorEl) => {
      skillPopover.hide(true);
      exclusiveDialog.hide();
      const currentView = shownGame || game;
      const targetPlayer = currentView.player(pid);
      if (pid === humanId) {
        coveredPopover.hide();
        upperTray.toggleInspect(currentView, pid, {
          humanId,
          revealAll,
          seatReveal: seatRevealFor(targetPlayer),
        });
        render();
      } else {
        upperTray.closeInspect();
        coveredPopover.toggle(currentView, pid, anchorEl, {
          humanId,
          revealAll,
          seatReveal: seatRevealFor(targetPlayer),
        });
      }
    },
  });
  coveredPopover.refresh(view, { humanId, revealAll, seatRevealFor });
  if (upperTray.isInspecting()) {
    const inspectPid = upperTray.inspectPlayerId();
    const inspectPlayer = inspectPid != null ? view.player(inspectPid) : null;
    if (inspectPlayer) {
      upperTray.refreshInspect(view, { humanId, revealAll, seatReveal: seatRevealFor(inspectPlayer) });
    }
  }
  director?.syncDreamSword(view);
  const freeSwitch = canFreeSwitchSeat();
  for (const node of elements.players.children) {
    node.onclick = null;
    const pid = Number(node.dataset.player);
    node.classList.toggle("seat-switchable", freeSwitch && !activeTargetChoice && isHuman(pid) && pid !== humanId);
    if (!node._inspectBound) {
      node._inspectBound = true;
      node.addEventListener("contextmenu", event => {
        event.preventDefault();
        if (modeReady || isDev) skillInspector.toggle(Number(node.dataset.player));
      });
      node.addEventListener("pointerenter", event => {
        if ((!modeReady && !isDev) || draftPreview || presenting || pendingChoice || targetChoice || activeSkillCast || coveredPopover.isOpen() || exclusiveDialog.isOpen() || event.target.closest?.(".covered-tray, .exclusive-mark")) return;
        const pid = Number(node.dataset.player);
        skillPopover.scheduleShow(() => {
          if ((!modeReady && !isDev) || draftPreview || presenting || pendingChoice || targetChoice || activeSkillCast || coveredPopover.isOpen() || exclusiveDialog.isOpen()) return;
          const legalIds = pid === humanId ? new Set(game.legalSkillActions(humanId).map(e => e.skillId)) : new Set();
          skillPopover.showPlayer(game, pid, node, { pinned: false, legalSkillIds: legalIds });
        }, 120);
      });
      node.addEventListener("pointerleave", () => {
        if (!draftPreview) skillPopover.scheduleHide(150);
      });
    }
  }
  if (activeTargetChoice && !presenting && !playback.paused) {
    const choice = activeTargetChoice;
    for (const node of elements.players.querySelectorAll(".targetable")) {
      node.onclick = event => {
        if (event.target.closest?.(".covered-tray, .exclusive-mark")) return;
        skillPopover.hide(true);
        coveredPopover.hide();
        choice.resolve(Number(node.dataset.player));
      };
    }
  } else if ((modeReady || isDev) && !pendingChoice && !activeSkillCast) {
    for (const node of elements.players.children) {
      node.onclick = event => {
        if (event.target.closest?.(".covered-tray, .exclusive-mark")) return;
        coveredPopover.hide();
        const pid = Number(node.dataset.player);
        if (canFreeSwitchSeat() && isHuman(pid) && pid !== humanId) {
          switchPerspective(pid, { record: true, forceClearSnapshot: false });
          return;
        }
        if (presenting && !playback.paused) return;
        const legalIds = pid === humanId ? new Set(game.legalSkillActions(humanId).map(e => e.skillId)) : new Set();
        skillPopover.showPlayer(game, pid, node, { pinned: true, legalSkillIds: legalIds });
      };
    }
  }
}

function appendLog(message, turn = false, kind = "") {
  for (const line of String(message).split("\n")) actionLog.push({ line, turn, kind });
  actionLog = actionLog.slice(-300);
  elements.log.innerHTML = "";
  for (const item of actionLog) {
    const row = document.createElement("div");
    row.className = `log-entry${item.turn ? " turn" : ""}${item.kind ? ` ${item.kind}` : ""}`;
    row.textContent = item.line;
    elements.log.append(row);
  }
  elements.log.scrollTop = elements.log.scrollHeight;
}

function flushLog() {
  shownGame = null;
  if (game.log.length) appendLog(game.log.splice(0).join("\n"));
  render();
}

function canEditTest() {
  return modeReady && ["test", "developer"].includes(playMode) && acceptingAction && !game.winner && !busy && !presenting && !pendingChoice && !targetChoice;
}
async function modeCommand(command) {
  if (command === "pause" && modeReady && !isDev && !game?.winner) {
    setGamePaused(!playback.paused);
    return;
  }
  if (command.startsWith("view-seat:") && isTeamMultiControl() && modeReady) {
    const seatId = Number(command.slice("view-seat:".length));
    if (canFreeSwitchSeat() && isHuman(seatId) && seatId !== humanId) {
      switchPerspective(seatId, { record: true, forceClearSnapshot: false });
    }
    return;
  }
  if (!canEditTest()) return;
  const active = session, previousHint = elements.hint.textContent;
  busy = true; render();
  try {
    if (command === "next-turn") {
      if (playMode !== "developer") return;
      skipDeveloperAction(game, playMode);
      acceptingAction = false; flushLog();
      return;
    }
    if (command === "draw") {
      await resolveAsync(game.drawSteps(humanId, 1, { overflow: overflowPolicy }),
        request => game.interactiveDecision(request, { resolveOverflow: resolveHumanOverflow }), game.onPresentation);
    } else if (command === "discard") {
      const player = game.player(humanId);
      if (!player.hand.length) return;
      const indexes = await chooseHand("弃一张牌", player.hand, { count: 1, valid: player.hand.map((_, index) => index), cancel: true, cancelLabel: "取消" });
      active.assert();
      if (!indexes) return;
      game.discardCards(humanId, [player.hand[indexes[0]]], { visibility: "hidden", reason: "testControl" });
    } else {
      const [team, sign] = command.split("-");
      if (!["red", "blue"].includes(team) || !["plus", "minus"].includes(sign)) return;
      game.changeMorale(team, sign === "plus" ? 1 : -1);
    }
    const options = { overflow: overflowPolicy, resolveOverflow: resolveHumanOverflow, chooseResponse: chooseCombatResponse };
    await resolveAsync(game.flushRuleEvents(options), request => game.interactiveDecision(request, options), game.onPresentation);
    await game.flushPresentation(); active.assert();
    await resolveHumanOverflow(); active.assert();
    game.assertCardLocations(); flushLog();
    if (game.winner) { acceptingAction = false; finishAction?.(); }
  } finally { if (session === active) { busy = false; if (!game.winner) elements.hint.textContent = previousHint; render(); if (command === "next-turn" && playMode === "developer" && !acceptingAction) finishAction?.(); } }
}

function notify(message) {
  elements.toast.textContent = message;
  elements.toast.classList.add("show");
  clearTimeout(notify.timer);
  notify.timer = setTimeout(() => elements.toast.classList.remove("show"), 2200);
}

async function delay(ms) {
  await session.delay(ms);
  await playback.wait(session);
}
function scaledDelay(ms) {
  return delay(isDev ? 0 : Math.max(30, Math.round(ms / currentSpeedPreset().rate)));
}

function setPending(nextPending, nextCancel = null) {
  pendingChoice = nextPending;
  modalCancel = nextCancel;
}

function choose(title, choices, { cancel = false, detail = "" } = {}) {
  return openGenericChoice({ title, choices, cancel, detail, session, elements, openModal, closeModal, keyboardMode, setPending });
}

async function chooseRuleDecision(request) {
  if (request.type === "response") return chooseCombatResponse(request);
  if (request.type === "overflow") return resolveHumanOverflow(request);
  return chooseSeatDecision(request);
}
async function runSmartDecision(request, targetSession = session) {
  const smart = classifySmartDecision(request, game);
  if (!smart) return { handled: false };
  const seatId = request.playerId ?? request.player?.id ?? humanId;

  if (smart.kind === "handThenTarget") {
    const hand = game.player(seatId).hand;
    const valid = request.valid ?? [];
    const guide = describeHandChoice(game, { ...request, playerId: seatId });
    const picked = await chooseHand(guide.title || request.title, hand, {
      count: 1,
      valid,
      cancel: Boolean(request.optional),
      cancelLabel: "不发动",
      showSelectedTraits: true,
      targetsForCard: smart.targetsForCard,
      directHintPrefix: smart.hintPrefix,
      decisionBanner: guide,
      targetSession,
    });
    if (!picked) return { handled: true, value: null };
    decisionQueue.enqueue({
      playerId: seatId,
      skillId: smart.followSkillId,
      type: "playerChoice",
      value: picked.targetId,
    });
    return { handled: true, value: picked.indexes };
  }

  if (smart.kind === "coveredThenMainAction" || smart.kind === "coveredThenTarget") {
    const picked = await upperTray.openCoveredSelect({
      game,
      playerId: seatId,
      title: smart.title,
      cards: smart.cards,
      showAllPileCards: smart.showAllPileCards,
      min: 1,
      max: 1,
      optional: smart.optional,
      declineLabel: smart.declineLabel,
      directTargetsFor: smart.directTargetsFor,
      onSelectionChange: st => {
        activeCoveredTrayTargetChoice = st?.targetChoice ?? null;
        activeCoveredTrayRepaint = st?.repaint ?? null;
        render();
      },
      session: targetSession,
      setPending,
    });
    activeCoveredTrayTargetChoice = null;
    activeCoveredTrayRepaint = null;
    render();
    if (!picked) return { handled: true, value: null };
    if (smart.kind === "coveredThenMainAction") {
      decisionQueue.setMainAction({
        playerId: seatId,
        skillId: smart.followMainSkillId,
        action: { type: "skill", skillId: smart.followMainSkillId, targetIds: [picked.targetIds[0]] },
      });
    } else {
      decisionQueue.enqueue({
        playerId: seatId,
        skillId: smart.followSkillId,
        type: "playerChoice",
        value: picked.targetIds[0],
      });
    }
    return { handled: true, value: picked.cardIds[0] };
  }

  if (smart.kind === "countViaCoveredTray") {
    const picked = await upperTray.openCoveredSelect({
      game,
      playerId: seatId,
      title: smart.title,
      cards: smart.cards,
      showAllPileCards: smart.cards,
      min: smart.min,
      max: smart.max,
      optional: smart.optional,
      declineLabel: smart.declineLabel ?? "不发动",
      confirmLabel: smart.confirmLabel ?? "确认",
      onSelectionChange: st => {
        activeCoveredTrayRepaint = st?.repaint ?? null;
        render();
      },
      session: targetSession,
      setPending,
    });
    activeCoveredTrayRepaint = null;
    render();
    if (!picked || !picked.cardIds.length) {
      return { handled: true, value: smart.declineValue ?? 0 };
    }
    for (const cid of picked.cardIds) {
      decisionQueue.enqueue({
        playerId: seatId,
        skillId: smart.followSkillId,
        type: "effectChoice",
        value: cid,
      });
    }
    return { handled: true, value: picked.cardIds.length };
  }

  if (smart.kind === "countViaHand") {
    const hand = game.player(seatId).hand;
    const guide = describeHandChoice(game, {
      ...request,
      playerId: seatId,
      skillId: smart.followSkillId || request.skillId,
      title: smart.title,
    });
    const picked = await chooseHand(guide.title || smart.title, hand, {
      minCount: smart.min,
      maxCount: smart.max,
      valid: smart.valid,
      cancel: smart.optional,
      cancelLabel: smart.declineLabel ?? "不发动",
      confirmLabel: smart.confirmLabel ?? "确认弃置",
      showSelectedTraits: true,
      decisionBanner: guide,
      targetSession,
    });
    if (!picked || !picked.length) {
      return { handled: true, value: smart.declineValue ?? 0 };
    }
    const cardIds = picked.map(i => hand[i]?.id).filter(Boolean);
    decisionQueue.enqueue({
      playerId: seatId,
      skillId: smart.followSkillId,
      type: "cardChoice",
      cardIds,
    });
    return { handled: true, value: cardIds.length };
  }

  if (smart.kind === "coveredTray") {
    const picked = await upperTray.openCoveredSelect({
      game,
      playerId: seatId,
      title: smart.title,
      cards: smart.cards,
      showAllPileCards: smart.showAllPileCards,
      min: smart.min,
      max: smart.max,
      optional: smart.optional,
      declineLabel: smart.declineLabel ?? "不发动",
      confirmLabel: smart.confirmLabel ?? "确认",
      legalNext: smart.legalNext,
      onSelectionChange: st => {
        activeCoveredTrayRepaint = st?.repaint ?? null;
        render();
      },
      session: targetSession,
      setPending,
    });
    activeCoveredTrayRepaint = null;
    render();
    if (!picked || !picked.cardIds.length) return { handled: true, value: null };
    if (smart.queueRemaining) {
      for (const cid of picked.cardIds.slice(1)) {
        decisionQueue.enqueue({
          playerId: seatId,
          skillId: request.skillId,
          type: "effectChoice",
          pile: smart.pile ?? null,
          value: cid,
        });
      }
      if (smart.finishWithNullWhenShort && picked.cardIds.length < smart.max) {
        decisionQueue.enqueue({
          playerId: seatId,
          skillId: request.skillId,
          type: "effectChoice",
          pile: smart.pile ?? null,
          value: null,
        });
      }
    }
    return { handled: true, value: picked.cardIds[0] };
  }

  return { handled: false };
}

async function chooseSeatDecision(request) {
  const active = session;
  await playback.wait(active);
  const seatId = request.playerId ?? request.player?.id ?? request.actor?.id;
  if (request.blockedReason) {
    notify(request.blockedReason);
    if (isHuman(request.playerId)) {
      await prepareHumanSeatDecision(request.playerId, active);
      await openDecisionWindow({ request, game, session, elements, openModal, closeModal, keyboardMode, setPending });
    }
    return false;
  }
  if (isHuman(seatId)) {
    const queued = decisionQueue.consume(request, game);
    if (queued.hit) return queued.value;
  }
  if (request.type === "playerChoice") {
    if (!isHuman(request.playerId)) return chooseAiRuleDecision(request, game);
    await prepareHumanSeatDecision(request.playerId, active);
    const previousHint = elements.hint.textContent;
    const stepText = request.stepTotal > 1 ? `${request.title}（第 ${request.stepIndex + 1}/${request.stepTotal} 名）` : request.title;
    pendingChoice = { title: request.title, type: "target", valid: request.choices.map(choice => choice.value), selected: request.selectedPlayerIds ?? [] };
    try {
      return await chooseTarget(pendingChoice.valid, stepText, { canCancel: false, selectedTargets: request.selectedPlayerIds ?? [] });
    } finally {
      if (session === active) { pendingChoice = null; elements.hint.textContent = previousHint; render(); }
    }
  }
  if (request.type === "cardChoice") {
    if (!isHuman(request.playerId)) return chooseAiRuleDecision(request, game);
    await prepareHumanSeatDecision(request.playerId, active);
    const smart = await runSmartDecision(request, active);
    if (smart.handled) return smart.value;
    const coverSkillIds = new Set(["creationCards", "revelationCard"]);
    const confirmLabel = coverSkillIds.has(request.skillId)
      ? "确认盖牌"
      : request.purpose === "discard"
        ? (request.count === 1 ? "确定" : "确认弃置")
        : "确认";
    const guide = describeHandChoice(game, request);
    return chooseHand(guide.title, game.player(request.playerId).hand, {
      count: request.count, valid: request.valid, validSets: request.validSets,
      cancel: request.optional, cancelLabel: "不发动", confirmLabel, showSelectedTraits: true,
      decisionBanner: guide,
    });
  }
  if (request.type === "weakness" && isHuman(request.player?.id ?? request.playerId)) {
    const targetSeat = request.player?.id ?? request.playerId;
    await prepareHumanSeatDecision(targetSeat, active);
    return openDecisionWindow({
      request: { ...request, playerId: targetSeat, title: "【虚弱】触发", choices: [{ value: "draw", label: "摸3张牌并继续" }, { value: "skip", label: "跳过本回合行动" }] },
      game, session, elements, openModal, closeModal, keyboardMode, setPending,
    });
  }
  if (request.type === "target" && isHuman(request.actor.id)) {
    await prepareHumanSeatDecision(request.actor.id, active);
    return chooseTarget(request.targets.map(player => player.id), "选择应战目标", {canCancel:false});
  }
  if (!request.choices) {
    if (playMode === "developer") throw new Error(`尚未接入手动决策：${request.type}`);
    return null;
  }
  if (!isHuman(request.playerId)) return chooseAiRuleDecision(request, game);
  if (selectedActivationFallback && game.turn.state?.phase === Timing.ACTIVATION && request.playerId === game.turn.state.playerId) {
    if (request.type === "skillChoice" && !request.blockedReason) {
      const ownIds = new Set(game.player(request.playerId).hero.getSkills().map(s => s.id));
      if (ownIds.has(request.skillId)) {
        if (selectedActivationFallback === "__decline__") return false;
        return request.skillId === selectedActivationFallback;
      }
    }
    if (selectedActivationFallback === "__decline__" && request.skillId === "stellarRevelation" && request.choices?.some(c => c.value === "skip")) {
      return "skip";
    }
  }
  await prepareHumanSeatDecision(seatId, active);
  const smart = await runSmartDecision(request, active);
  if (smart.handled) return smart.value;
  const decision = await openDecisionWindow({ request, game, session, elements, openModal, closeModal, keyboardMode, setPending });
  if (decision && typeof decision === "object" && Array.isArray(decision.groupedCardIds)) {
    const picked = decision.groupedCardIds;
    if (!picked.length) return null;
    for (const cid of picked.slice(1)) {
      decisionQueue.enqueue({
        playerId: request.playerId,
        skillId: request.skillId,
        type: "effectChoice",
        pile: request.meta?.pile ?? null,
        value: cid,
      });
    }
    if (picked.length < (request.cardSelection?.max ?? picked.length)) {
      decisionQueue.enqueue({
        playerId: request.playerId,
        skillId: request.skillId,
        type: "effectChoice",
        pile: request.meta?.pile ?? null,
        value: null,
      });
    }
    return picked[0];
  }
  return decision;
}

function openModal() {
  const dialog = elements.modal.querySelector(".dialog");
  dialog.hidden = false;
  if (elements.modalActions.parentElement !== dialog) dialog.append(elements.modalActions);
  elements.modal.classList.remove("hidden");
  $("#window").classList.add("choosing");
  render();
}
function closeModal() {
  const dialog = elements.modal.querySelector(".dialog");
  if (!elements.modal.classList.contains("hidden")) director?.closeDialog(dialog);
  elements.modal.classList.add("hidden");
  $("#window").classList.remove("choosing", "choosing-hand", "is-overflow-choice");
  dialog.classList.remove("skill-dialog", "lobby-dialog", "draft-dialog", "multi-draft", "board-draft-dialog", "multi-board-draft", "bp-config-dialog", "bp-board-dialog", "bp-pile-dialog");
  skillPopover.hide(true);
  delete dialog.dataset.windowKind;
  const meta = dialog.querySelector(".dialog-meta");
  if (meta) meta.hidden = true;
  const strip = dialog.querySelector(".dialog-context-strip");
  if (strip) strip.hidden = true;
  dialog.hidden = false;
  if (game) render();
}

function chooseHand(title, cards, { count = 1, minCount = null, maxCount = null, valid = cards.map((_, index) => index), cancel = false, cancelLabel = "不发动", validSets = null, confirmLabel = null, showSelectedTraits = false, highlightTraits = false, targetsForCard = null, directHintPrefix = "", decisionBanner = null, targetSession = session } = {}) {
  return targetSession.wait(resolve => {
    const previousHint = elements.hint.textContent;
    const previousFocus = document.activeElement;
    const selected = new Set();
    const effectiveMin = minCount ?? count;
    const effectiveMax = validSets
      ? Math.max(0, ...validSets.map(set => set.length))
      : (maxCount ?? count);
    const isDirectTargetMode = typeof targetsForCard === "function" && effectiveMax === 1;
    const isValidSelection = () => validSets
      ? validSets.some(set => set.length === selected.size && set.every(index => selected.has(index)))
      : (selected.size >= effectiveMin && selected.size <= effectiveMax);
    const formatCardBrief = card => {
      const name = CARD_NAMES[card.name] ?? card.name;
      const traits = card.getTraits
        ? card.getTraits({ game, playerId: humanId, purpose: "hand" })
        : { elements: card.element ? [card.element] : [], fates: card.fate ? [card.fate] : [] };
      const el = (traits.elements ?? []).map(e => ELEMENT_NAMES[e] ?? "").join("");
      const fa = (traits.fates ?? []).map(f => FATE_NAMES[f] ?? "").join("");
      const tag = [el, fa].filter(Boolean).join("·");
      return tag ? `${name}[${tag}]` : name;
    };
    const formatSelectedSuffix = () => {
      if (!showSelectedTraits || !selected.size) return "";
      const picked = [...selected].map(i => cards[i]).filter(Boolean);
      if (!picked.length) return "";
      const brief = picked.slice(0, 3).map(formatCardBrief).join("、");
      return `：${brief}${picked.length > 3 ? ` 等${picked.length}张` : ""}`;
    };
    const formatHint = () => {
      if (isDirectTargetMode) {
        if (selected.size === 1) {
          const pickedCard = cards[[...selected][0]];
          const cardText = pickedCard ? formatCardBrief(pickedCard) : "";
          return `${directHintPrefix ? `${directHintPrefix}：` : ""}已选 ${cardText}，请直接点击目标（点其他合法牌可切换）`;
        }
        return `${title}（选牌后直接点击目标）`;
      }
      const suffix = formatSelectedSuffix();
      if (validSets) {
        const sizes = [...new Set(validSets.map(set => set.length))].sort((a, b) => a - b);
        const range = sizes.length ? (sizes[0] === sizes.at(-1) ? `${sizes[0]}` : `${sizes[0]}–${sizes.at(-1)}`) : "0";
        return `${title}（已选 ${selected.size}/${range} 张${suffix}）`;
      }
      if (effectiveMax > 1) {
        const range = effectiveMin === effectiveMax ? `${effectiveMax}` : `${effectiveMin}–${effectiveMax}`;
        return `${title}（已选 ${selected.size}/${range} 张${suffix}）`;
      }
      return suffix ? `${title}（已选${suffix}）` : title;
    };
    pendingChoice = { title, type: "hand", count: effectiveMax, valid, selected: [] };
    restoreHandBarActions(elements);
    elements.hint.textContent = formatHint();
    elements.modalActions.replaceChildren();

    const confirm = document.createElement("button");
    confirm.className = "primary-action";
    confirm.textContent = confirmLabel ?? (effectiveMax === 1 ? "确定" : "确认弃置");
    confirm.disabled = !isValidSelection();
    confirm.addEventListener("click", () => {
      if (!isValidSelection()) return;
      director.captureHand();
      resolve([...selected]);
    });

    const cancelSelectionBtn = document.createElement("button");
    cancelSelectionBtn.className = "ghost";
    cancelSelectionBtn.textContent = "取消选牌";
    cancelSelectionBtn.hidden = true;

    const declineBtn = cancel ? document.createElement("button") : null;
    if (declineBtn) {
      declineBtn.className = "ghost";
      declineBtn.textContent = cancelLabel;
      declineBtn.addEventListener("click", () => resolve(null));
    }

    const available = () => {
      if (effectiveMax === 1) return valid;
      if (validSets) {
        return valid.filter(index => selected.has(index) ||
          validSets.some(set => set.includes(index) && [...selected].every(i => set.includes(i))));
      }
      if (selected.size >= effectiveMax) return [...selected];
      return valid;
    };

    const syncDirectMode = () => {
      if (!isDirectTargetMode) return;
      targetChoice = null;
      if (selected.size === 1) {
        const idx = [...selected][0];
        const card = cards[idx];
        const targets = targetsForCard(card) ?? [];
        if (targets.length) {
          targetChoice = {
            targets,
            resolve(targetId) {
              if (targetId === null) {
                selected.clear();
                selectedCard = null;
                pendingChoice.selected = [];
                syncDirectMode();
                elements.hint.textContent = formatHint();
                render();
                return;
              }
              if (targets.includes(targetId)) {
                director.captureHand();
                resolve({ indexes: [idx], targetId });
              }
            },
          };
        }
        cancelSelectionBtn.hidden = false;
        elements.modalActions.replaceChildren(cancelSelectionBtn, ...(declineBtn ? [declineBtn] : []));
      } else {
        cancelSelectionBtn.hidden = true;
        elements.modalActions.replaceChildren(...(declineBtn ? [declineBtn] : []));
      }
    };

    cancelSelectionBtn.addEventListener("click", () => {
      selected.clear();
      selectedCard = null;
      pendingChoice.selected = [];
      syncDirectMode();
      elements.hint.textContent = formatHint();
      render();
    });

    handChoice = {
      valid: available(),
      selected,
      cancel: isDirectTargetMode
        ? () => {
            if (selected.size) {
              selected.clear();
              selectedCard = null;
              pendingChoice.selected = [];
              syncDirectMode();
              elements.hint.textContent = formatHint();
              render();
            } else if (cancel) {
              resolve(null);
            }
          }
        : (cancel ? () => resolve(null) : null),
      select(index) {
        if (!available().includes(index)) return;
        if (effectiveMax === 1) {
          // Single-card rule (Item 6): clicking another legal card auto-deselects the previous one!
          if (selected.has(index)) {
            selected.clear();
            selectedCard = null;
          } else {
            selected.clear();
            selected.add(index);
            selectedCard = index;
          }
        } else if (selected.has(index)) {
          selected.delete(index);
        } else if (selected.size < effectiveMax) {
          selected.add(index);
        } else {
          return;
        }
        pendingChoice.selected = [...selected];
        handChoice.valid = available();
        pendingChoice.valid = handChoice.valid;
        if (isDirectTargetMode) {
          syncDirectMode();
        } else {
          confirm.disabled = !isValidSelection();
        }
        elements.hint.textContent = formatHint();
        render();
      },
    };

    if (isDirectTargetMode) {
      syncDirectMode();
    } else {
      elements.modalActions.append(confirm);
      if (declineBtn) elements.modalActions.append(declineBtn);
    }

    elements.modal.classList.remove("hidden");
    $("#window").classList.add("choosing", "choosing-hand");
    if (highlightTraits) $("#window").classList.add("is-overflow-choice");
    elements.modal.querySelector(".dialog").hidden = true;
    setHandDecisionBanner(decisionBanner);
    render();
    if (keyboardMode) elements.hand.querySelector("button:enabled")?.focus();
    return () => {
      targetChoice = null; handChoice = null; pendingChoice = null; selectedCard = null;
      setHandDecisionBanner(null);
      elements.hint.textContent = previousHint;
      closeModal(); render(); previousFocus?.focus();
    };
  });
}

async function chooseOverflowCards(count, targetSession = session) {
  return upperTray.openOverflowTray({
    game,
    playerId: humanId,
    count,
    session: targetSession,
    onStateChange: ctrl => {
      activeOverflowTray = ctrl;
      render();
    },
    onConfirm: () => director?.captureHand(),
    setPending,
  });
}

async function chooseCards(title, cards, count, { targetSession = session } = {}) {
  if (title === "爆牌") return chooseOverflowCards(count, targetSession);
  return chooseHand(`${title}：弃${count}张牌`, cards, { count, confirmLabel: count === 1 ? "确定" : "确认弃置", showSelectedTraits: true, highlightTraits: true, targetSession });
}

function chooseResponseTarget(title, valid, targets, kind = "attack", targetSession = session) {
  return targetSession.wait(resolve => {
    const previousHint = elements.hint.textContent;
    const previousFocus = document.activeElement;
    const selected = new Set();
    let picked = null;
    pendingChoice = { title, type: "hand", count: 1, valid: valid.map(item => item.index), selected: [] };
    restoreHandBarActions(elements);
    const cancel = document.createElement("button"); cancel.textContent = "取消"; cancel.hidden = true;
    const confirm = document.createElement("button"); confirm.textContent = "确认";
    confirm.addEventListener("click", () => {
      if (picked?.card.name === "holyLight") { director.captureHand(); resolve({ index: picked.index, targetId: null }); }
    });
    function clearSelection() {
      picked = null; selected.clear(); selectedCard = null; targetChoice = null;
      pendingChoice.selected = []; cancel.hidden = true;
      elements.modalActions.replaceChildren(decline);
      elements.hint.textContent = title; render();
    }
    handChoice = { playable: true, valid: pendingChoice.valid, selected, cancel: clearSelection, select(index) {
      const next = valid.find(item => item.index === index);
      if (!next) return;
      if (picked?.index === index) { clearSelection(); return; }
      picked = next; selected.clear(); selected.add(index); selectedCard = index;
      pendingChoice.selected = [index]; cancel.hidden = false;
      targetChoice = null;
      if (next.card.name === "holyLight") {
        elements.modalActions.replaceChildren(confirm);
        elements.hint.textContent = `${title}，确认使用圣光`;
        render(); return;
      }
      elements.modalActions.replaceChildren(cancel);
      elements.hint.textContent = `${title}；选择${kind === "magic" ? "魔弹传递" : "应战攻击"}目标`;
      targetChoice = { targets, resolve(targetId) {
        if (targetId === null) { clearSelection(); return; }
        if (targets.includes(targetId)) { director.captureHand(); resolve({ index: picked.index, targetId }); }
      } };
      render();
    } };
    cancel.addEventListener("click", clearSelection);
    const decline = document.createElement("button"); decline.textContent = "不响应";
    decline.addEventListener("click", () => resolve(null));
    elements.modalActions.replaceChildren(decline);
    elements.hint.textContent = title;
    elements.modal.classList.remove("hidden");
    $("#window").classList.add("choosing", "choosing-hand");
    elements.modal.querySelector(".dialog").hidden = true;
    render();
    if (keyboardMode) (elements.hand.querySelector("button:enabled") || decline).focus();
    return () => {
      targetChoice = null; handChoice = null; pendingChoice = null; selectedCard = null;
      elements.hint.textContent = previousHint;
      closeModal(); previousFocus?.focus();
    };
  });
}

async function resolveHumanOverflow(request) {
  if (game.winner || playMode === "spectate") return;
  const ids = request?.player
    ? [request.player.id]
    : (playMode === "developer" || isTeamMultiControl())
      ? game.players.filter(player => isHuman(player.id)).map(player => player.id)
      : [humanId];
  for (const id of ids) {
    if (!isHuman(id)) continue;
    const active = session, player = game.player(id);
    if (player.hand.length <= player.handLimit) continue;
    await prepareHumanSeatDecision(id, active);
    const indexes = await chooseCards("爆牌", player.hand, player.hand.length - player.handLimit);
    active.assert();
    await game.resolveOverflowWithDecisions(id, indexes, { ...player.pendingOverflow, overflow: overflowPolicy, resolveOverflow: resolveHumanOverflow, chooseResponse: chooseCombatResponse });
    await game.flushPresentation(); active.assert(); flushLog();
  }
}

function actionPhaseHint() {
  if (game.canActivate(humanId)) {
    if (turnActivationDeclined || canDirectOrdinaryAction(game, humanId)) {
      const hasSpecial = game.canDrawSpecial(humanId) || game.canRefine(humanId)
        || game.legalSkillActions(humanId).some(entry => entry.spec.type === "special");
      return hasSpecial ? "[攻击行动]或[法术行动]；也可直接选择特殊行动" : "[攻击行动]或者[法术行动]";
    }
    return "选择启动，再进行攻击／法术行动；也可直接选择特殊行动";
  }
  if (game.canRefreshUnableHand(humanId)) return "除提炼外无合法行动，可申请换全手；换后仍须行动";
  if (game.turn.hasExtraActions()) return "额外行动，或结束回合";
  return "[攻击行动]或者[法术行动]";
}

async function runWithImplicitActivation(action) {
  if (game.turn.state && !game.turn.state.activationDone) {
    const useNativeDecline = typeof game.activationChoices === "function";
    if (!useNativeDecline) selectedActivationFallback = "__decline__";
    try {
      await game.activateAsync(humanId, {
        chooseResponse: chooseCombatResponse,
        overflow: overflowPolicy,
        resolveOverflow: resolveHumanOverflow,
        ...(useNativeDecline ? { activationSkill: null } : {}),
      });
    } finally {
      if (!useNativeDecline) selectedActivationFallback = null;
    }
    if (game.winner || game.turn.state?.skipped) return;
  }
  await action();
}

async function maybePromptTurnActivation(playerId, active) {
  if (game.winner || !game.turn.state || game.turn.state.activationDone || game.turn.state.skipped) return;
  const prompt = await getTurnActivationPrompt(game, playerId);
  active.assert();
  if (!prompt.shouldPrompt) return;
  await prepareHumanSeatDecision(playerId, active);
  const picked = await openTurnActivationWindow({
    prompt,
    game,
    playerId,
    session: active,
    elements,
    openModal,
    closeModal,
    keyboardMode,
    setPending,
  });
  active.assert();
  if (picked === null) {
    turnActivationDeclined = true;
    render();
    return;
  }
  busy = true;
  render();
  const useNativeSelect = typeof game.activationChoices === "function";
  if (!useNativeSelect) selectedActivationFallback = picked;
  try {
    await game.activateAsync(playerId, {
      chooseResponse: chooseCombatResponse,
      overflow: overflowPolicy,
      resolveOverflow: resolveHumanOverflow,
      ...(useNativeSelect ? { activationSkill: picked } : {}),
    });
    active.assert();
    await resolveHumanOverflow();
    active.assert();
    flushLog();
  } finally {
    if (!useNativeSelect) selectedActivationFallback = null;
    if (session === active) {
      busy = false;
      render();
    }
  }
}

async function selectCard(index) {
  const directOrdinary = isOnlineMode()
    ? Boolean(game._mpTurnCapabilities?.canDirectOrdinary)
    : (turnActivationDeclined || canDirectOrdinaryAction(game, humanId));
  if (!acceptingAction || humanId !== game.current || (!game.turn.state?.activationDone && !directOrdinary && !targetChoice?.skillCards)) return;
  skillPopover.hide(true);
  if (targetChoice) {
    if (selectedCard === index) { targetChoice.resolve(null); return; }
    if (targetChoice.skillCards) {
      if (targetChoice.skillCards.length !== 1) return;
      const card = playableCards(game.player(humanId))[index];
      if (!(targetChoice.cardFilter?.(card) ?? true)) return;
      targetChoice.skillCards[0] = card.id; selectedCard = index; render(); return;
    }
    const card = playableCards(game.player(humanId))[index], targets = game.legalTargets(humanId, card);
    if (!targets.length) return;
    selectedCard = index; targetChoice.targets = targets;
    elements.hint.textContent = `为【${CARD_NAMES[card.name]}】选择目标`; render(); return;
  }
  if (busy) return;
  const card = playableCards(game.player(humanId))[index];
  const targets = game.legalTargets(humanId, card);
  if (!targets.length) return notify("这张牌当前不能主动使用");
  busy = true;
  selectedCard = index;
  render();
  try {
    const target = await chooseTarget(targets, `为【${CARD_NAMES[card.name]}】选择目标`, {}, isOnlineMode() ? onlineState.activeDecisionSession : session);
    if (target !== null) {
      const chosenIndex = selectedCard, chosenCard = playableCards(game.player(humanId))[chosenIndex];
      if (isOnlineMode()) {
        await submitOnlineMainAction({ type: "play", cardId: chosenCard.id, targetId: target });
      } else {
        const action = chosenCard.type === "attack"
          ? () => resolveAttackChain(humanId, chosenIndex, target)
          : chosenCard.name === "magicBullet" ? () => resolveMagicChain(humanId, chosenIndex, target)
            : () => game.playWithDecisions(humanId, chosenIndex, target, { chooseResponse: chooseCombatResponse, overflow: overflowPolicy, resolveOverflow: resolveHumanOverflow });
        await completeHumanAction(() => runWithImplicitActivation(action));
      }
    } else {
      selectedCard = null; busy = false;
      elements.hint.textContent = actionPhaseHint();
      render();
    }
  } catch (error) {
    if (error instanceof Cancelled) throw error;
    notify(error.message); selectedCard = null; busy = false; render();
  }
}

function chooseTarget(targets, hint, selection = {}, targetSession = session) {
  elements.hint.textContent = hint;
  return targetSession.wait(resolve => {
    const choice = { targets, ...selection, resolve(targetId) {
      if (targetId === null && choice.canCancel === false) return;
      if (targetId === null || choice.targets.includes(targetId)) { if (targetId !== null) director.captureHand(); resolve(targetId); }
    } };
    targetChoice = choice;
    render();
    return () => { targetChoice = null; render(); };
  });
}

let finishAction;
async function completeHumanAction(action) {
  director.captureHand();
  const active = session;
  acceptingAction = false;
  selectedCard = null;
  busy = true;
  render();
  try { await action(); }
  catch (error) { active.assert(); acceptingAction = true; busy = false; render(); throw error; }
  active.assert();
  await resolveHumanOverflow();
  active.assert();
  flushLog();
  busy = false;
  events.push({ type: "action", current: game.current });
  finishAction?.();
}

function renderSkillControls(locked, directOrdinary = turnActivationDeclined || canDirectOrdinaryAction(game, humanId), hideForPeek = false) {
  const entries = hideForPeek ? [] : game.legalSkillActions(humanId).filter(entry =>
    game.turn.state?.activationDone || entry.spec.type === "special" || (directOrdinary && !entry.spec.requiresActivation));
  const heroId = game.player(humanId).hero.id;
  for (const node of skillControlGroup.querySelectorAll(".hero-action")) {
    if (!entries.some(entry => entry.skillId === node.dataset.skill)) node.remove();
  }
  for (const entry of entries) {
    let button = skillControlGroup.querySelector(`.hero-action[data-skill="${entry.skillId}"]`);
    if (!button) {
      button = document.createElement("button");
      button.className = "hero-action";
      button.dataset.skill = entry.skillId;
      button.textContent = entry.name;
      button.addEventListener("click", () => launch(() => selectSkillAction(entry.skillId)));
      skillControlGroup.append(button);
    }
    button.dataset.actionType = entry.spec.type ?? "spell";
    if (entry.spec.energy) button.dataset.energy = entry.spec.energy;
    else delete button.dataset.energy;
    const summary = getSkillSummary(heroId, entry.skillId);
    button.title = summary ? `${entry.name}：${summary}` : entry.name;
    button.disabled = locked;
  }
  skillControlGroup.hidden = entries.length === 0 || !!targetChoice;
}
async function selectSkillAction(skillId) {
  if (!acceptingAction || busy || humanId !== game.current) return;
  const entry = game.legalSkillActions(humanId).find(entry => entry.skillId === skillId);
  const directOrdinary = isOnlineMode()
    ? Boolean(game._mpTurnCapabilities?.canDirectOrdinary)
    : (turnActivationDeclined || canDirectOrdinaryAction(game, humanId));
  if (!entry || (!game.turn.state?.activationDone && entry.spec.type !== "special" && !(directOrdinary && !entry.spec.requiresActivation))) return;
  skillPopover.hide(true);
  const active = isOnlineMode() ? onlineState.activeDecisionSession : session;
  const outer = session;
  busy = true; render();
  try {
    const selection = await openSkillCast({
      game, humanId, entry, session: active, arena: $("#arena"), upperTray, director,
      onChange: controller => {
        activeSkillCast = controller;
        if (controller) elements.hint.textContent = controller.hintText;
        render();
      },
    });
    active.assert();
    if (!selection) return;
    if (Array.isArray(selection.coveredCardIds) && selection.coveredCardIds.length) {
      for (const cid of selection.coveredCardIds) {
        decisionQueue.enqueue({
          playerId: humanId,
          skillId,
          type: "effectChoice",
          value: cid,
        });
      }
    }
    if (isOnlineMode()) {
      await submitOnlineMainAction({
        type: "skill",
        skillId,
        mode: selection.mode,
        cardIds: selection.cardIds,
        targetIds: selection.targetIds,
      });
    } else {
      const execSkill = () => game.executeAction(
        humanId,
        { type: "skill", skillId, mode: selection.mode, cardIds: selection.cardIds, targetIds: selection.targetIds },
        { chooseResponse: chooseCombatResponse, overflow: overflowPolicy, resolveOverflow: resolveHumanOverflow },
      );
      await completeHumanAction(entry.spec.type === "special" ? execSkill : () => runWithImplicitActivation(execSkill));
    }
  } finally {
    if (session === outer) {
      activeSkillCast = null; busy = false; selectedCard = null;
      if (acceptingAction && !game.winner) {
        elements.hint.textContent = actionPhaseHint();
      }
      render();
    }
  }
}

async function waitForHumanAction() {
  const active = session;
  await prepareHumanSeatDecision(game.current, active);
  const queuedMain = decisionQueue.consumeMainAction(game, humanId);
  if (queuedMain) {
    await completeHumanAction(() => runWithImplicitActivation(() => game.executeAction(
      humanId,
      queuedMain,
      { chooseResponse: chooseCombatResponse, overflow: overflowPolicy, resolveOverflow: resolveHumanOverflow },
    )));
    return;
  }
  acceptingAction = true;
  elements.hint.textContent = actionPhaseHint();
  render();
  const needExplicitActivate = game.canActivate(humanId) && !turnActivationDeclined && !canDirectOrdinaryAction(game, humanId);
  if (keyboardMode) (needExplicitActivate ? activateTurn : elements.hand.querySelector("button:enabled"))?.focus();
  return session.wait(resolve => { finishAction = resolve; return () => { finishAction = null; }; });
}

async function executeAi(actorId, scriptedAction = null, retried = false) {
  const active = session;
  await playback.wait(active);
  const baseOptions = { chooseResponse: chooseCombatResponse, overflow: overflowPolicy, resolveOverflow: resolveHumanOverflow };
  if (isV36Model && !scriptedAction && typeof game.restoreRandomInability === "function") {
    await resolveAsync(game.restoreRandomInability(actorId, baseOptions), request => game.interactiveDecision(request, baseOptions), game.onPresentation);
    active.assert();
    if (game.winner) return;
  }
  let action;
  if (scriptedAction) {
    action = scriptedAction;
  } else if (isV36Model) {
    try { action = await modelChoice(game, actorId); }
    catch (error) {
      if (!/^Empty (conditional decision|candidates)/.test(error?.message ?? "")) throw error;
      game.winner = game.player(actorId).team === "red" ? "blue" : "red";
      game.recordPresentation?.("winner", { team: game.winner });
      return;
    }
  } else {
    action = modelEnabled ? await modelChoice(game, actorId) : chooseAiAction(game, actorId);
  }
  active.assert();
  try {
    if (isV36Model && !scriptedAction) {
      await executeModelAction(game, actorId, action, baseOptions);
    } else if (action.type === "activate") await game.executeAction(actorId, action, baseOptions);
    else if (action.type === "refresh") await game.executeAction(actorId, action, { overflow: overflowPolicy, resolveOverflow: resolveHumanOverflow });
    else if (action.type === "purchase") await game.executeAction(actorId, action, { overflow: overflowPolicy, resolveOverflow: resolveHumanOverflow });
    else if (action.type === "synthesize") await game.executeAction(actorId, action, { overflow: overflowPolicy, resolveOverflow: resolveHumanOverflow });
    else if (action.type === "refine") await game.executeAction(actorId, action, { overflow: overflowPolicy, resolveOverflow: resolveHumanOverflow });
    else if (action.type === "skill") await game.executeAction(actorId, action, baseOptions);
    else if (action.type === "pass") {
      game.skipExtraActions(actorId);
    } else {
      const card = playableCards(game.player(actorId))[action.index];
      if (card.type === "attack") await resolveAttackChain(actorId, action.index, action.targetId);
      else if (card.name === "magicBullet") await resolveMagicChain(actorId, action.index, action.targetId);
      else {
        active.assert();
        await game.playWithDecisions(actorId, action.index, action.targetId, baseOptions);
      }
    }
  } catch (error) {
    if (error.actionInvalidated && !retried && !game.winner) return executeAi(actorId, null, true);
    throw error;
  }
  active.assert();
  await resolveHumanOverflow();
}

// Skills may start the same attack/magic resolution as physical card actions.
// Route both through one callback so AI decisions and human pending choices agree.
async function chooseCombatResponse(context) {
  return chooseSeatResponse(context);
}
async function chooseSeatResponse(context) {
  const active = session;
  await playback.wait(active);
  active.assert();
  if (!isHuman(context.target.id)) return chooseAiResponse(game, context);
  await prepareHumanSeatDecision(context.target.id, active);
  const attack = context.attack;
  const targets = attack ? context.counterTargets.map(player => player.id) : context.nextTarget ? [context.nextTarget.id] : [];
  const baseTitle = context.title ?? `${context.actor.name}对你使用【${attack ? CARD_NAMES[attack.name] : "魔弹"}】`;
  const title = isTeamMultiControl() ? `[${context.target.name}·${context.target.hero.name}] ${baseTitle}` : baseTitle;
  upperTray.closeInspect(true);
  setAttackAlert(extractIncomingAttackInfo(game, context));
  try {
    return await chooseResponseTarget(title, context.valid, targets, attack ? "attack" : "magic");
  } finally {
    if (session === active) setAttackAlert(null);
  }
}
async function resolveAttackChain(actorId, handIndex, targetId) {
  return game.attackWithDecisions(actorId, handIndex, targetId, {
    overflow: overflowPolicy,
    resolveOverflow: resolveHumanOverflow,
    chooseResponse: chooseCombatResponse,
  });
}

async function resolveMagicChain(actorId, handIndex, targetId) {
  return game.playMagicWithDecisions(actorId, handIndex, {
    targetId,
    overflow: overflowPolicy,
    resolveOverflow: resolveHumanOverflow,
    chooseResponse: chooseCombatResponse,
  });
}

async function turnGate(active) {
  await playback.wait(active);
  if (isDev && paused) await active.wait(resolve => { resumeTurn = resolve; return () => { resumeTurn = null; }; });
  active.assert();
}

const returnActingSeat = document.createElement("button"); returnActingSeat.id = "return-acting-seat"; returnActingSeat.className = "return-acting-seat"; returnActingSeat.hidden = true;
baseControlGroup.prepend(returnActingSeat);
returnActingSeat.addEventListener("click", () => {
  if (canFreeSwitchSeat() && acceptingAction && humanId !== game.current) {
    switchPerspective(game.current, { record: true, forceClearSnapshot: true });
  }
});
const refreshHand = document.createElement("button"); refreshHand.id = "refresh-unable"; refreshHand.textContent = "申请无法行动换牌";
baseControlGroup.append(refreshHand);
refreshHand.addEventListener("click", () => launch(async () => {
  const canRef = isOnlineMode() ? Boolean(game._mpTurnCapabilities?.canRefreshUnableHand) : game.canRefreshUnableHand(humanId);
  if (!acceptingAction || busy || humanId !== game.current || !canRef) return;
  if (isOnlineMode()) {
    await submitOnlineMainAction({ type: "refresh" });
    return;
  }
  const active = session;
  busy = true; render();
  try {
    await game.executeAction(humanId, { type: "refresh" }, { overflow: overflowPolicy, resolveOverflow: resolveHumanOverflow });
    active.assert();
    if (!game.turn.state?.activationDone && game.canActivate(humanId)) {
      const nextPrompt = await getTurnActivationPrompt(game, humanId);
      active.assert();
      if (nextPrompt.options.some(option => !option.disabled)) {
        turnActivationDeclined = false;
        repromptTurnActivation = true;
      }
    }
    flushLog(); acceptingAction = false; finishAction?.();
  } finally { if (session === active) { busy = false; render(); } }
}));
const activateTurn = document.createElement("button"); activateTurn.id = "activate-turn"; activateTurn.textContent = "启动";
baseControlGroup.prepend(activateTurn);
activateTurn.addEventListener("click", () => launch(async () => {
  const canAct = isOnlineMode() ? Boolean(game._mpTurnCapabilities?.canActivate) : game.canActivate(humanId);
  if (!acceptingAction || busy || humanId !== game.current || !canAct) return;
  if (isOnlineMode()) {
    await submitOnlineMainAction({ type: "activate" });
    return;
  }
  await completeHumanAction(() => game.executeAction(humanId, { type: "activate" }, {
    chooseResponse: chooseCombatResponse, overflow: overflowPolicy, resolveOverflow: resolveHumanOverflow,
  }));
}));
const endExtra = document.createElement("button"); endExtra.id = "end-extra"; endExtra.textContent = "结束回合";
baseControlGroup.append(endExtra);
endExtra.addEventListener("click", () => launch(async () => {
  const hasExtra = isOnlineMode() ? Boolean(game._mpTurnCapabilities?.hasExtraActions) : game.turn.hasExtraActions();
  if (!acceptingAction || busy || humanId !== game.current || !hasExtra) return;
  if (isOnlineMode()) {
    await submitOnlineMainAction({ type: "pass" });
    return;
  }
  game.skipExtraActions(humanId); acceptingAction = false; finishAction?.(); render();
}));

function scriptedSceneAction(playerId) {
  if (!isDev || events.length !== 1) return null;
  if (sceneId === "magic-fusion-human") return { type: "skill", skillId: "magicFusion", cardIds: [game.player(playerId).hand[0].id], targetIds: [humanId] };
  return ["attack", "attack-switch", "attack-empty", "shield-hit", "magic", "magic-empty", "magic-linked"].includes(sceneId) ? { type: "play", index: 0, targetId: humanId } : null;
}

async function runTurns(active) {
  while (!game.winner) {
    active.assert();
    await playback.wait(active);
    if (!isHuman(game.current)) await turnGate(active);
    const player = game.player(game.current);
    director?.setTurnEnding(null);
    if (playMode === "developer") switchPerspective(player.id, { record: false, forceClearSnapshot: true });
    events.push({ type: "turn-start", current: player.id });
    appendLog(`━━━━━━━━ ${player.name}回合开始 ━━━━━━━━`, true);
    elements.hint.textContent = isHuman(player.id) ? "准备行动" : "对手思考中";
    render();
    markTurnBoundary(game);
    const beginOpts = { overflow: overflowPolicy, resolveOverflow: resolveHumanOverflow, chooseResponse: chooseCombatResponse };
    const turn = await game.beginTurn(player.id, {
      chooseWeakness: async () => {
        if (!isHuman(player.id)) {
          return modelEnabled ? modelChoice(game, player.id, { type: "weakness", playerId: player.id }) : chooseAiRuleDecision({ type: "weakness", playerId: player.id }, game);
        }
        await prepareHumanSeatDecision(player.id, active);
        invalidateTurnSearch(game);
        return choose("【虚弱】触发", [{ value: "draw", label: "摸3张牌并继续" }, { value: "skip", label: "跳过本回合行动" }]);
      },
      resolveOverflow: request => isV36Model ? game.interactiveDecision(request, beginOpts) : resolveHumanOverflow(request),
      choose: isV36Model ? request => game.interactiveDecision(request, beginOpts) : undefined,
    }, { overflow: overflowPolicy });
    active.assert();
    await resolveHumanOverflow();
    flushLog();
    turnActivationDeclined = false;
    repromptTurnActivation = false;
    selectedActivationFallback = null;
    let turnActivationPrompted = false;
    do {
    if (!turn.skipped && !game.winner) {
      if (isHuman(player.id)) {
        if ((!turnActivationPrompted || repromptTurnActivation) && !game.turn.state?.activationDone) {
          turnActivationPrompted = true;
          repromptTurnActivation = false;
          await maybePromptTurnActivation(player.id, active);
          active.assert();
          if (game.winner || game.turn.state?.skipped) break;
        }
        await waitForHumanAction();
      } else { await scaledDelay(150); await executeAi(player.id, scriptedSceneAction(player.id)); active.assert(); flushLog(); }
    }
    if (!modelEnabled && !isHuman(player.id) && game.turn.hasExtraActions() && !game.legalCards(player.id).length && !game.legalSkillActions(player.id).length) game.skipExtraActions(player.id);
    } while (game.turn.needsAction());
    active.assert();
    if (game.winner) { shownGame = null; director?.clearDreamSword(); break; }
    events.push({ type: "turn-end", current: player.id });
    appendLog(`━━━━━━━━ ${player.name}回合结束 ━━━━━━━━`, true);
    decisionQueue.clear();
    shownGame = null;
    director?.setTurnEnding(player.id);
    render();
    await game.endTurnWithDecisions({ overflow: overflowPolicy, resolveOverflow: resolveHumanOverflow, chooseResponse: chooseCombatResponse });
    active.assert();
    director?.setTurnEnding(null);
    director?.clearDreamSword();
    shownGame = null;
    if (playMode === "test" && player.id === humanId && !game.winner) {
      render();
      const repeat = await choose("你的回合已结束", [{ value: true, label: "重复回合" }, { value: false, label: "不重复" }]);
      active.assert();
      if (repeat) game.turn.repeatLast(humanId);
    }
    if (!game.winner) elements.hint.textContent = `${game.player(game.current).name}准备行动`;
    render();
    if (game.winner) break;
    await scaledDelay(100);
  }
  acceptingAction = false;
  render();
  await recorder?.finish();
  await choose("游戏结束", [{ value: true, label: "再来一局" }], { detail: `${game.winner === "red" ? "红方" : "蓝方"}获胜` });
  active.assert();
  newGame();
}

function chooseStones(title, stones, min, max, targetSession = session) {
  return openStonePicker({ title, stones, min, max, session: targetSession, elements, openModal, closeModal, keyboardMode, setPending });
}

async function specialAction(type) {
  if (!acceptingAction || busy || targetChoice || humanId !== game.current) return;
  busy = true;
  render();
  const active = isOnlineMode() ? onlineState.activeDecisionSession : session;
  const outer = session;
  try {
    if (type === "buy") {
      if (isOnlineMode()) await submitOnlineMainAction({ type: "purchase" });
      else await completeHumanAction(() => game.executeAction(humanId, { type: "purchase" }, { overflow: overflowPolicy, resolveOverflow: resolveHumanOverflow }));
    }
    if (type === "synth") {
      const stones = game.stoneCounts(game.player(humanId).team);
      const picked = await chooseStones("合成：选择星石", stones, 3, 3, active);
      if (picked) {
        if (isOnlineMode()) await submitOnlineMainAction({ type: "synthesize", gemCount: picked.gem });
        else await completeHumanAction(() => game.executeAction(humanId, { type: "synthesize", gemCount: picked.gem }, { overflow: overflowPolicy, resolveOverflow: resolveHumanOverflow }));
      }
    }
    if (type === "refine") {
      const player = game.player(humanId), stones = game.stoneCounts(player.team);
      const capacity = game.getEnergyLimit(humanId) - player.energy.gem - player.energy.crystal;
      const picked = await chooseStones("提炼：选择星石", stones, 1, Math.min(2, stones.total, capacity), active);
      if (picked) {
        if (isOnlineMode()) await submitOnlineMainAction({ type: "refine", stones: picked });
        else await completeHumanAction(() => game.executeAction(humanId, { type: "refine", stones: picked }));
      }
    }
  } catch (error) {
    if (error instanceof Cancelled) throw error;
    notify(error.message);
  } finally {
    if (session === outer) { busy = false; render(); }
  }
}

for (const type of ["buy", "synth", "refine"]) elements[type].addEventListener("click", () => launch(() => specialAction(type)));
$("#cancel-target").addEventListener("click", () => (activeSkillCast?.cancel() ?? targetChoice?.resolve(null)));
document.addEventListener("keydown", event => {
  if (event.key === "Escape") {
    if (isConfirmOpen()) closeConfirmDialog(false);
    else if (isAttackSkillPopoverOpen()) hideAttackSkillPopover(true);
    else if (isSpeedPopoverOpen()) setSpeedPopover(false);
    else if (exclusiveDialog.isOpen()) exclusiveDialog.hide();
    else if (upperTray.isInspecting()) upperTray.closeInspect();
    else if (coveredPopover.isOpen()) coveredPopover.hide();
    else if (skillPopover.isOpen()) skillPopover.hide(true);
    else if (skillInspector.isOpen()) skillInspector.close();
    else if (activeSkillCast) activeSkillCast.cancel();
    else if (targetChoice) targetChoice.resolve(null);
    else if (handChoice?.cancel) handChoice.cancel();
    else modalCancel?.();
  }
});
$("#restart").addEventListener("click", () => launch(async () => {
  setSpeedPopover(false);
  if (isOnlineMode()) {
    const st = onlineState;
    const ok = await openConfirmDialog({
      title: "确定要退出当前联机房间吗？",
      desc: modeReady && !game?.winner
        ? "退出后将由 AI 接管你的席位以保持对局进行，你也可以通过房间链接随时重连回来。"
        : "退出后将返回模式选择界面。",
      okLabel: "确定退出",
      cancelLabel: "取消",
    });
    if (!ok) return;
    try { await mpApi.leaveRoom(st.code, st.token); } catch { /* ignore */ }
    clearRoomSession(st.code);
    updateUrlRoomParam(null);
    newGame();
    return;
  }
  if (!modeReady && !isDev) { newGame(); return; }
  const ok = await openConfirmDialog({
    title: "确定要重新开始吗？",
    desc: isDev ? "当前开发场景进度将会重置。" : "当前对局进度将会丢失，并返回模式选择界面。",
    okLabel: "确定重新开始",
    cancelLabel: "取消",
  });
  if (ok) newGame();
}));
$("#clear-log").addEventListener("click", () => { actionLog = []; elements.log.replaceChildren(); });
function setLog(open) {
  $("#log-panel").hidden = !open;
  $("#toggle-log").setAttribute("aria-expanded", String(open));
}
$("#toggle-log").addEventListener("click", () => setLog($("#log-panel").hidden));
$("#close-log").addEventListener("click", () => setLog(false));
$("#toggle-skills").addEventListener("click", () => skillInspector.toggle());
$("#deck-info").addEventListener("click", () => notify(`牌库 ${game.deck.length} 张，弃牌 ${game.discard.length} 张`));
$("#sort-hand").addEventListener("click", () => {
  if (playMode === "spectate" || presenting || busy || targetChoice || pendingChoice) return;
  shownGame = null;
  handOrderBySeat.delete(humanId);
  game.player(humanId).hand.sort(compareHandCards);
  if (isOnlineMode()) {
    void mpApi.sortHand(onlineState.code, onlineState.token).catch(() => {});
  } else {
    recorder?.sorted(humanId);
  }
  selectedCard = null;
  render();
});
function resize() { if (!playback.paused) director?.finish(); resizeStage(); if (game) layoutHand(elements.hand); upperTray.relayout(); director?.repositionAttackAlertBeam?.(); if (attackSkillPopChip && !attackSkillPopover.hidden) positionAttackSkillPopover(attackSkillPopChip); skillPopover.reposition(); coveredPopover.reposition(); }
window.addEventListener("resize", resize);
resize();

if (isDev) {
  const { createScene, sceneNames } = await import("/web/scenes.js");
  paused = true;
  const select = $("#dev-scene");
  for (const [value, label] of Object.entries(sceneNames)) select.add(new Option(label, value));
  const requested = new URLSearchParams(location.search).get("scene");
  select.value = Object.hasOwn(sceneNames, requested) ? requested : "opening";
  function resetScene() {
    const id = select.value;
    history.replaceState(null, "", `?scene=${id}`);
    newGame(createScene(id), 20260905, id);
    // Enter actual supported interactions, rather than drawing a mock modal.
    const active = session;
    if (id === "target") launch(async () => {
      while (!acceptingAction) await active.delay(16);
      active.assert();
      await completeHumanAction(() => game.executeAction(humanId, { type: "activate" }, { overflow: overflowPolicy }));
      while (!acceptingAction) await active.delay(16);
      active.assert(); await selectCard(0);
    });
  }
  select.addEventListener("change", resetScene);
  $("#dev-reset").addEventListener("click", resetScene);
  $("#dev-pause").addEventListener("click", event => {
    paused = !paused;
    event.target.textContent = paused ? "继续 AI" : "暂停 AI";
    if (!paused) resumeTurn?.();
  });
  $("#dev-step").addEventListener("click", () => { paused = true; $("#dev-pause").textContent = "继续 AI"; resumeTurn?.(); });
  function exportState() {
    game.assertCardLocations();
    const activeTargetChoice = activeSkillCast?.targetChoice ?? activeCoveredTrayTargetChoice ?? targetChoice;
    const activePending = activeSkillCast?.pendingChoice ?? pendingChoice;
    const activeSelectedCard = activeSkillCast ? activeSkillCast.selectedCard : selectedCard;
    return { seed, scene: sceneId, paused, current: game.current, phase: activeTargetChoice ? "target" : activePending ? "choice" : acceptingAction ? "action" : "turn", selectedCard: activeSelectedCard, legalTargets: activeTargetChoice?.targets || [], pendingChoice: activePending, perspective: humanId,
      game: { players: game.players.map(player => player.toJSON()), teams: game.teams, deck: game.deck.map(card => card.toJSON()), discard: game.discard.map(card => card.toJSON()), field: game.field.map(card => card.toJSON()), outside: game.outside.map(card => card.toJSON()), winner: game.winner, turn: game.turn.state, timeline: game.timeline }, events, log: actionLog };
  }
  // Developer-only interface shared with the browser verification tool.
  window.xingbeiDev = { reset: resetScene, exportState, step: () => resumeTurn?.(),
    animations: () => ({ playing: presenting, active: director.active.size, trace: director.trace }),
    finishAnimations: () => director.finish(), pauseAnimations: value => director.pause(value), stepAnimation: () => director.step(),
    setMotion: mode => { animationMode = mode === "off" ? "off" : "normal"; director.mode = animationMode; director.pause(false); director.finish(); },
  };
  const pauseEffects = document.createElement("button"); pauseEffects.textContent = "暂停效果";
  pauseEffects.addEventListener("click", () => { director.pause(!director.paused); pauseEffects.textContent = director.paused ? "播放效果" : "暂停效果"; }); $(".dev-tools").append(pauseEffects);
  const stepEffects = document.createElement("button"); stepEffects.textContent = "单步效果";
  stepEffects.addEventListener("click", () => { director.step(); pauseEffects.textContent = "播放效果"; }); $(".dev-tools").append(stepEffects);
  const finish = document.createElement("button"); finish.textContent = "结束当前动画";
  finish.addEventListener("click", () => director.finish()); $(".dev-tools").append(finish);
  const motion = document.createElement("button"); motion.textContent = animationMode === "off" ? "开启动画" : "关闭动画";
  motion.addEventListener("click", () => {
    animationMode = animationMode === "off" ? "normal" : "off"; director.mode = animationMode; director.pause(false); director.finish();
    motion.textContent = animationMode === "off" ? "开启动画" : "关闭动画";
  }); $(".dev-tools").append(motion);
  $("#dev-export").addEventListener("click", () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(exportState(), null, 2)], { type: "application/json" }));
    const link = document.createElement("a"); link.href = url; link.download = `xingbei-${sceneId}.json`; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  resetScene();
} else newGame();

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
import { skipDeveloperAction } from "/web/developer-mode.js";
import { openSkillCast } from "/web/skill-cast.js";
import { openDecisionWindow, openGenericChoice, openStonePicker, openTurnActivationWindow, restoreHandBarActions } from "/web/skill-window.js";
import { createSkillInspector } from "/web/skill-inspector.js";
import { createSkillPopover } from "/web/skill-popover.js";
import { createCoveredPopover } from "/web/covered-popover.js";
import { createExclusiveCardDialog, resolveExclusiveCardInfo } from "/web/exclusive-card-catalog.js";
import { canDirectOrdinaryAction, getTurnActivationPrompt } from "/web/activation-helper.js";
import { getSkillSummary } from "/web/skill-catalog.js";
import { getAvailableHeroes } from "/src/hero.js";
import { CARD_NAMES, ELEMENT_NAMES, FATE_NAMES, compareHandCards } from "/src/cards.js";
import { Game, Timing } from "/src/engine.js";
import { chooseAiAction, chooseAiResponse, chooseAiRuleDecision } from "/src/ai.js";

import { renderTeams, renderPlayers as paintPlayers, renderDraftSeats, renderHand as paintHand, resizeStage, layoutHand } from "/web/render.js";
import { AnimationDirector, presentationView, preloadAnimationAssets } from "/web/animation.js";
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

function updateAiModeUi(meta) {
  if (!aiModeBtn || !meta) return;
  const preset = meta.searchPresets?.[meta.searchMode];
  const modeLabel = preset?.label ?? meta.searchMode;
  aiModeBtn.textContent = `AI：${modeLabel}`;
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
const isTeamMultiControl = () => playMode === "multi" || ((playMode === "bp" || playMode === "cm-bp") && teamControlMode === "multi");
const isHuman = id => {
  if (playMode === "developer") return Number.isInteger(id) && id >= 0 && id < 6;
  if (isTeamMultiControl()) return Number.isInteger(id) && game?.player(id)?.team === humanTeam;
  return playMode !== "spectate" && id === humanId;
};
const modeControls = createModeControls($("#window"), command => launch(() => modeCommand(command)));
const skillInspector = createSkillInspector($("#window"));
const skillPopover = createSkillPopover($("#window"));
const coveredPopover = createCoveredPopover($("#window"));
const exclusiveDialog = createExclusiveCardDialog($("#window"));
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
    speedToggleBtn.textContent = `流速 ${preset.label}`;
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
  const allowPause = Boolean(modeReady && !isDev && game && !game.winner);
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

function newGame(nextGame = null, nextSeed = Date.now(), id = null) {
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
        const picked = await choosePlayMode({ session: active, elements, openModal, closeModal, initialTab: lobbyTab });
        active.assert();
        lobbyTab = picked.tab;
        const heroes = getAvailableHeroes();
        if (picked.mode === "codex") {
          await openHeroCodex({ session: active, heroes, elements, openModal, closeModal, skillPopover });
          active.assert();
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
  const activeHandChoice = activeSkillCast?.handChoice ?? handChoice;
  const activeTargetChoice = activeSkillCast?.targetChoice ?? targetChoice;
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
  const directOrdinary = turnActivationDeclined || canDirectOrdinaryAction(game, humanId);
  paintHand(view, elements.hand, humanId, {
    acceptingAction: !presenting && !playback.paused && ((acceptingAction && viewingActingSeat && (!!game.turn.state?.activationDone || directOrdinary || !!activeTargetChoice?.skillCards)) || !!activeHandChoice), selectedCard: activeSelectedCard, locked: presenting || playback.paused || (busy && !activeTargetChoice && !activeHandChoice), handChoice: activeHandChoice, restrictToLegal: viewingActingSeat && game.turn.hasExtraActions(),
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
  endExtra.hidden = hideActionsForPeek || !game.turn.hasExtraActions(); endExtra.disabled = locked;
  activateTurn.hidden = hideActionsForPeek || !game.canActivate(humanId) || directOrdinary || !!targetChoice; activateTurn.disabled = locked;
  refreshHand.hidden = hideActionsForPeek || !game.canRefreshUnableHand(humanId); refreshHand.disabled = locked;
  elements.buy.disabled = locked || !game.canDrawSpecial(humanId);
  elements.synth.disabled = locked || !game.canDrawSpecial(humanId) || stones.total < 3;
  elements.refine.disabled = locked || !game.canRefine(humanId);
  elements.buy.hidden = hideActionsForPeek || !game.canDrawSpecial(humanId) || !!targetChoice;
  elements.synth.hidden = hideActionsForPeek || !game.canDrawSpecial(humanId) || stones.total < 3 || !!targetChoice;
  renderSkillControls(locked, directOrdinary, hideActionsForPeek);
  elements.refine.hidden = hideActionsForPeek || !game.canRefine(humanId) || !!targetChoice;
  $("#cancel-target").hidden = !targetChoice || !!activeSkillCast;
  $("#cancel-target").disabled = playback.paused;
  baseControlGroup.hidden = ![...baseControlGroup.children].some(node => !node.hidden);
  $("#control").hidden = (!modeReady && !isDev) || playMode === "spectate" || !!pendingChoice || !!activeSkillCast;
  $(".center-hint").hidden = (!modeReady && !isDev) || !!activeSkillCast || (!!pendingChoice && !["hand", "target"].includes(pendingChoice.type));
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
  const activeTargetChoice = activeSkillCast?.targetChoice ?? targetChoice;
  const revealHands = !modeReady ? false
    : ["test", "spectate", "developer"].includes(playMode) ? true
      : isTeamMultiControl() ? (player => player.team === humanTeam)
        : false;
  const revealAll = revealHands === true;
  const seatRevealFor = player => revealAll || (typeof revealHands === "function" && Boolean(revealHands(player)));
  paintPlayers(view, elements.players, humanId, presenting ? null : activeTargetChoice?.targets, revealHands, presenting ? [] : (activeTargetChoice?.selectedTargets ?? []), {
    openCoveredPlayerId: coveredPopover.activePlayerId(),
    onInspectExclusive: inspectExclusiveCard,
    onToggleCovered: (pid, anchorEl) => {
      skillPopover.hide(true);
      exclusiveDialog.hide();
      const currentView = shownGame || game;
      const targetPlayer = currentView.player(pid);
      coveredPopover.toggle(currentView, pid, anchorEl, {
        humanId,
        revealAll,
        seatReveal: seatRevealFor(targetPlayer),
      });
    },
  });
  coveredPopover.refresh(view, { humanId, revealAll, seatRevealFor });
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
    const coverSkillIds = new Set(["creationCards", "revelationCard"]);
    const confirmLabel = coverSkillIds.has(request.skillId)
      ? "确认盖牌"
      : request.purpose === "discard"
        ? (request.count === 1 ? "确定" : "确认弃置")
        : "确认";
    return chooseHand(request.title, game.player(request.playerId).hand, {
      count: request.count, valid: request.valid, validSets: request.validSets,
      cancel: request.optional, cancelLabel: "不发动", confirmLabel, showSelectedTraits: true,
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
  if (queuedCoveredSelection) {
    const q = queuedCoveredSelection;
    const matchesQueue = request.type === "effectChoice"
      && request.playerId === q.playerId
      && request.skillId === q.skillId
      && (request.meta?.pile ?? null) === q.pile
      && (request.meta?.selectedCount ?? 0) > 0;
    if (matchesQueue) {
      if (q.ids.length > 0) {
        const nextId = q.ids.shift();
        if (request.choices.some(c => c.value === nextId)) {
          if (!q.ids.length && !q.finishWithNull) queuedCoveredSelection = null;
          return nextId;
        }
      } else if (q.finishWithNull) {
        queuedCoveredSelection = null;
        if (request.choices.some(c => c.value === null)) return null;
      }
    }
    queuedCoveredSelection = null;
  }
  await prepareHumanSeatDecision(seatId, active);
  const decision = await openDecisionWindow({ request, game, session, elements, openModal, closeModal, keyboardMode, setPending });
  if (decision && typeof decision === "object" && Array.isArray(decision.groupedCardIds)) {
    const picked = decision.groupedCardIds;
    if (!picked.length) return null;
    const rest = picked.slice(1);
    const finishWithNull = picked.length < (request.cardSelection?.max ?? picked.length);
    if (rest.length || finishWithNull) {
      queuedCoveredSelection = {
        playerId: request.playerId,
        skillId: request.skillId,
        pile: request.meta?.pile ?? null,
        ids: rest,
        finishWithNull,
      };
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

function chooseHand(title, cards, { count = 1, valid = cards.map((_, index) => index), cancel = false, cancelLabel = "不发动", validSets = null, confirmLabel = null, showSelectedTraits = false, highlightTraits = false } = {}) {
  return session.wait(resolve => {
    const previousHint = elements.hint.textContent;
    const previousFocus = document.activeElement;
    const selected = new Set();
    const isValidSelection = () => validSets
      ? validSets.some(set => set.length === selected.size && set.every(index => selected.has(index)))
      : selected.size === count;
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
      const suffix = formatSelectedSuffix();
      if (validSets) {
        const sizes = [...new Set(validSets.map(set => set.length))].sort((a, b) => a - b);
        const range = sizes.length ? (sizes[0] === sizes.at(-1) ? `${sizes[0]}` : `${sizes[0]}–${sizes.at(-1)}`) : "0";
        return `${title}（已选 ${selected.size}/${range} 张${suffix}）`;
      }
      if (count > 1) return `${title}（已选 ${selected.size}/${count} 张${suffix}）`;
      return suffix ? `${title}（已选${suffix}）` : title;
    };
    pendingChoice = { title, type: "hand", count, valid, selected: [] };
    restoreHandBarActions(elements);
    elements.hint.textContent = formatHint();
    elements.modalActions.replaceChildren();
    const confirm = document.createElement("button");
    confirm.className = "primary-action";
    confirm.textContent = confirmLabel ?? (count === 1 ? "确定" : "确认弃置");
    confirm.disabled = !isValidSelection();
    const available = () => validSets ? valid.filter(index => selected.has(index) ||
      validSets.some(set => set.includes(index) && [...selected].every(i => set.includes(i)))) : valid;
    handChoice = { valid: available(), selected, select(index) {
      if (!available().includes(index)) return;
      selected.has(index) ? selected.delete(index) : selected.add(index);
      pendingChoice.selected = [...selected];
      handChoice.valid = available(); pendingChoice.valid = handChoice.valid;
      confirm.disabled = !isValidSelection();
      elements.hint.textContent = formatHint();
      render();
    } };
    confirm.addEventListener("click", () => { if (!isValidSelection()) return; director.captureHand(); resolve([...selected]); });
    elements.modalActions.append(confirm);
    if (cancel) {
      const button = document.createElement("button"); button.className = "ghost"; button.textContent = cancelLabel;
      handChoice.cancel = () => resolve(null);
      button.addEventListener("click", () => resolve(null)); elements.modalActions.append(button);
    }
    elements.modal.classList.remove("hidden");
    $("#window").classList.add("choosing", "choosing-hand");
    if (highlightTraits) $("#window").classList.add("is-overflow-choice");
    elements.modal.querySelector(".dialog").hidden = true;
    render();
    if (keyboardMode) elements.hand.querySelector("button:enabled")?.focus();
    return () => {
      handChoice = null; pendingChoice = null; selectedCard = null;
      elements.hint.textContent = previousHint;
      closeModal(); render(); previousFocus?.focus();
    };
  });
}

async function chooseCards(title, cards, count) {
  return chooseHand(`${title}：弃${count}张牌`, cards, { count, confirmLabel: count === 1 ? "确定" : "确认弃置", showSelectedTraits: true, highlightTraits: true });
}

function chooseResponseTarget(title, valid, targets, kind = "attack") {
  return session.wait(resolve => {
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
    if (highlightTraits) $("#window").classList.add("is-overflow-choice");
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
  if (!acceptingAction || humanId !== game.current || (!game.turn.state?.activationDone && !turnActivationDeclined && !canDirectOrdinaryAction(game, humanId) && !targetChoice?.skillCards)) return;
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
    const target = await chooseTarget(targets, `为【${CARD_NAMES[card.name]}】选择目标`);
    if (target !== null) {
      const chosenIndex = selectedCard, chosenCard = playableCards(game.player(humanId))[chosenIndex];
      const action = chosenCard.type === "attack"
        ? () => resolveAttackChain(humanId, chosenIndex, target)
        : chosenCard.name === "magicBullet" ? () => resolveMagicChain(humanId, chosenIndex, target)
          : () => game.playWithDecisions(humanId, chosenIndex, target, { chooseResponse: chooseCombatResponse, overflow: overflowPolicy, resolveOverflow: resolveHumanOverflow });
      await completeHumanAction(() => runWithImplicitActivation(action));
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

function chooseTarget(targets, hint, selection = {}) {
  elements.hint.textContent = hint;
  return session.wait(resolve => {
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
  const directOrdinary = turnActivationDeclined || canDirectOrdinaryAction(game, humanId);
  if (!entry || (!game.turn.state?.activationDone && entry.spec.type !== "special" && !(directOrdinary && !entry.spec.requiresActivation))) return;
  skillPopover.hide(true);
  const active = session;
  busy = true; render();
  try {
    const selection = await openSkillCast({
      game, humanId, entry, session: active, arena: $("#arena"), director,
      onChange: controller => {
        activeSkillCast = controller;
        if (controller) elements.hint.textContent = controller.hintText;
        render();
      },
    });
    active.assert();
    if (!selection) return;
    const execSkill = () => game.executeAction(
      humanId,
      { type: "skill", skillId, mode: selection.mode, cardIds: selection.cardIds, targetIds: selection.targetIds },
      { chooseResponse: chooseCombatResponse, overflow: overflowPolicy, resolveOverflow: resolveHumanOverflow },
    );
    await completeHumanAction(entry.spec.type === "special" ? execSkill : () => runWithImplicitActivation(execSkill));
  } finally {
    if (session === active) {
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
  return chooseResponseTarget(title, context.valid, targets, attack ? "attack" : "magic");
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
  if (!acceptingAction || busy || humanId !== game.current || !game.canRefreshUnableHand(humanId)) return;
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
  if (!acceptingAction || busy || humanId !== game.current || !game.canActivate(humanId)) return;
  await completeHumanAction(() => game.executeAction(humanId, { type: "activate" }, {
    chooseResponse: chooseCombatResponse, overflow: overflowPolicy, resolveOverflow: resolveHumanOverflow,
  }));
}));
const endExtra = document.createElement("button"); endExtra.id = "end-extra"; endExtra.textContent = "结束回合";
baseControlGroup.append(endExtra);
endExtra.addEventListener("click", () => {
  if (acceptingAction && !busy && humanId === game.current && game.turn.hasExtraActions()) { game.skipExtraActions(humanId); acceptingAction = false; finishAction?.(); render(); }
});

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
    if (game.winner) { shownGame = null; break; }
    events.push({ type: "turn-end", current: player.id });
    appendLog(`━━━━━━━━ ${player.name}回合结束 ━━━━━━━━`, true);
    await game.endTurnWithDecisions({ overflow: overflowPolicy, resolveOverflow: resolveHumanOverflow, chooseResponse: chooseCombatResponse });
    active.assert();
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

function chooseStones(title, stones, min, max) {
  return openStonePicker({ title, stones, min, max, session, elements, openModal, closeModal, keyboardMode, setPending });
}

async function specialAction(type) {
  if (!acceptingAction || busy || targetChoice || humanId !== game.current) return;
  busy = true;
  render();
  const active = session;
  try {
    if (type === "buy") await completeHumanAction(() => game.executeAction(humanId, { type: "purchase" }, { overflow: overflowPolicy, resolveOverflow: resolveHumanOverflow }));
    if (type === "synth") {
      const stones = game.stoneCounts(game.player(humanId).team);
      const picked = await chooseStones("合成：选择星石", stones, 3, 3);
      if (picked) await completeHumanAction(() => game.executeAction(humanId, { type: "synthesize", gemCount: picked.gem }, { overflow: overflowPolicy, resolveOverflow: resolveHumanOverflow }));
    }
    if (type === "refine") {
      const player = game.player(humanId), stones = game.stoneCounts(player.team);
      const capacity = game.getEnergyLimit(humanId) - player.energy.gem - player.energy.crystal;
      const picked = await chooseStones("提炼：选择星石", stones, 1, Math.min(2, stones.total, capacity));
      if (picked) await completeHumanAction(() => game.executeAction(humanId, { type: "refine", stones: picked }));
    }
  } catch (error) {
    if (error instanceof Cancelled) throw error;
    notify(error.message);
  } finally {
    if (!active.cancelled) { busy = false; render(); }
  }
}

for (const type of ["buy", "synth", "refine"]) elements[type].addEventListener("click", () => launch(() => specialAction(type)));
$("#cancel-target").addEventListener("click", () => (activeSkillCast?.cancel() ?? targetChoice?.resolve(null)));
document.addEventListener("keydown", event => {
  if (event.key === "Escape") {
    if (isConfirmOpen()) closeConfirmDialog(false);
    else if (isSpeedPopoverOpen()) setSpeedPopover(false);
    else if (exclusiveDialog.isOpen()) exclusiveDialog.hide();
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
  game.player(humanId).hand.sort(compareHandCards);
  recorder?.sorted(humanId);
  selectedCard = null;
  render();
});
function resize() { if (!playback.paused) director?.finish(); resizeStage(); if (game) layoutHand(elements.hand); skillPopover.reposition(); coveredPopover.reposition(); }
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
    const activeTargetChoice = activeSkillCast?.targetChoice ?? targetChoice;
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

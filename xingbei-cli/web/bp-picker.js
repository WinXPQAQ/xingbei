import { getHeroStaticSkillMeta } from "/web/skill-popover.js";
import { seatMetaForTeams, teamSeatsForLayout } from "/web/draft-logic.js";
import {
  isDraftAiAvailable,
  bpStart,
  bpStep,
  bpAiMove,
  solveBlindSeating,
} from "/web/draft-ai.js";

const CM_TEAMS = ["red", "blue", "blue", "red", "red", "blue"];
const CM_SEAT_METAS = seatMetaForTeams(CM_TEAMS);
const PASS_ACTION = "__PASS__";
const SIMPLE_POOL_PRESETS = [12, 15, 18, 21, 24];
const BP_STORAGE_KEY = "xingbei.bpPrefs";

function loadBpPrefs() {
  try {
    const raw = JSON.parse(localStorage.getItem(BP_STORAGE_KEY) || "{}");
    return {
      team: ["random", "red", "blue"].includes(raw.team) ? raw.team : "random",
      controlMode: ["multi", "single"].includes(raw.controlMode) ? raw.controlMode : "multi",
      includeSpecial: typeof raw.includeSpecial === "boolean" ? raw.includeSpecial : false,
      poolSize: SIMPLE_POOL_PRESETS.includes(Number(raw.poolSize)) ? Number(raw.poolSize) : 18,
    };
  } catch {
    return { team: "random", controlMode: "multi", includeSpecial: false, poolSize: 18 };
  }
}

function saveBpPrefs(prefs) {
  try {
    localStorage.setItem(BP_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

function teamLabel(team) {
  return team === "red" ? "红方" : "蓝方";
}

function heroNameOf(heroMap, heroId) {
  return heroMap.get(heroId)?.name ?? heroId;
}

function buildConfigDialog({
  mode,
  elements,
  prefs,
  aiAvailable,
  errorText,
  starting,
  onChange,
  onBack,
  onStart,
}) {
  const isCm = mode === "cm02";
  elements.modalTitle.textContent = isCm ? "CM-BP 模式配置" : "BP 模式配置";
  elements.modalBody.replaceChildren();
  elements.modalActions.replaceChildren();

  const wrap = document.createElement("div");
  wrap.className = "bp-config-wrap";

  const intro = document.createElement("div");
  intro.className = "bp-rule-banner";
  intro.innerHTML = isCm
    ? `<strong>官方赛事 CM02 规则</strong><span>固定 122112（红蓝蓝红红蓝）· 严格 50 名标准将（不含特典，同系互斥）· 27 将分 3 堆红蓝各选 1 堆得 18 将 · 初始红禁 1 蓝禁 2 · 按 1→2→4→3→6→5 位直接落座选将 · 双方各有 1 次插 Ban</span>`
    : `<strong>赛事简化 BP + 盲排落座</strong><span>固定 122112（红蓝蓝红红蓝）· 10 步队长禁选（红禁1→蓝禁2→红选1→蓝选2→红选1→蓝禁1→红选1→蓝选1）· 选毕后双方暗排己方 3 席落座（AI 使用 Nash 均衡排座）</span>`;
  wrap.append(intro);

  if (!aiAvailable) {
    const warn = document.createElement("div");
    warn.className = "bp-alert bp-alert-warn";
    warn.textContent = "当前未检测到本地 AI 选将服务（/api/model/draft/*）。请使用带模型服务的体验端启动后再进入 BP 模式。";
    wrap.append(warn);
  }
  if (errorText) {
    const err = document.createElement("div");
    err.className = "bp-alert bp-alert-error";
    err.textContent = errorText;
    wrap.append(err);
  }

  const addOptionGroup = (labelText, descText, options, current, onPick) => {
    const row = document.createElement("div");
    row.className = "bp-config-row";
    const meta = document.createElement("div");
    meta.className = "bp-config-label";
    meta.innerHTML = `<strong>${labelText}</strong>${descText ? `<small>${descText}</small>` : ""}`;
    const group = document.createElement("div");
    group.className = "bp-seg-group";
    for (const opt of options) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `bp-seg-btn${opt.value === current ? " active" : ""}${opt.accent ? ` accent-${opt.accent}` : ""}`;
      btn.dataset.option = String(opt.value);
      btn.textContent = opt.label;
      btn.disabled = starting;
      btn.addEventListener("click", () => onPick(opt.value));
      group.append(btn);
    }
    row.append(meta, group);
    wrap.append(row);
  };

  addOptionGroup(
    "己方阵营",
    "红方占 1/4/5 号位先手，蓝方占 2/3/6 号位后手",
    [
      { value: "random", label: "随机阵营" },
      { value: "red", label: "红方（先手）", accent: "red" },
      { value: "blue", label: "蓝方（后手）", accent: "blue" },
    ],
    prefs.team,
    val => onChange({ ...prefs, team: val }),
  );

  addOptionGroup(
    "进入对局操控方式",
    "BP 阶段均由你担任己方队长；对局默认 3 控通牌，也可切换单控 1 席",
    [
      { value: "multi", label: "多控 · 3 控通牌（推荐）" },
      { value: "single", label: "单控 · 1 席 + 2 AI 队友" },
    ],
    prefs.controlMode,
    val => onChange({ ...prefs, controlMode: val }),
  );

  if (!isCm) {
    addOptionGroup(
      "角色池范围",
      "不含特典为 50 标准将，含特典为全 72 将（同系互斥自动生效）",
      [
        { value: false, label: "不含特典（50 标准）" },
        { value: true, label: "含特典（72 全将）" },
      ],
      prefs.includeSpecial,
      val => onChange({ ...prefs, includeSpecial: val }),
    );

    addOptionGroup(
      "本局候选池规模",
      "从角色池随机抽取 X 名无互斥英雄作为双方公开 BP 池",
      SIMPLE_POOL_PRESETS.map(n => ({ value: n, label: n === 18 ? "18 将（标准）" : `${n} 将` })),
      prefs.poolSize,
      val => onChange({ ...prefs, poolSize: val }),
    );
  }

  elements.modalBody.append(wrap);

  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "ghost";
  backBtn.textContent = "返回大厅";
  backBtn.disabled = starting;
  backBtn.addEventListener("click", onBack);

  const startBtn = document.createElement("button");
  startBtn.type = "button";
  startBtn.className = "primary-action";
  startBtn.textContent = starting ? "正在创建 BP 对局…" : (isCm ? "开始 CM-BP" : "开始 BP");
  startBtn.disabled = starting || !aiAvailable;
  startBtn.addEventListener("click", onStart);

  elements.modalActions.append(backBtn, startBtn);
}

function admirationPartner(heroId) {
  if (heroId === "swordChild") return "swordWitch";
  if (heroId === "swordWitch") return "swordChild";
  return null;
}

function pickedHeroIdSet(state) {
  const ids = new Set();
  if (!state) return ids;
  if (state.mode === "cm02") {
    for (const id of state.seats ?? []) if (id) ids.add(id);
  } else {
    for (const id of state.redPicks ?? []) if (id) ids.add(id);
    for (const id of state.bluePicks ?? []) if (id) ids.add(id);
  }
  return ids;
}

function createBpHeroTile(hero, {
  status = "available", // available | red-ban | blue-ban | red-pick | blue-pick
  badgeText = "",
  linkBadge = "",
  selected = false,
  interactive = false,
  onSelect,
  onHover,
  onLeave,
} = {}) {
  const meta = getHeroStaticSkillMeta(hero);
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `bp-hero-card status-${status}${selected ? " selected" : ""}${linkBadge && status === "available" ? " has-admiration-link" : ""}`;
  btn.dataset.heroId = hero.id;
  btn.dataset.status = status;
  btn.disabled = !interactive;
  btn.setAttribute("aria-pressed", String(selected));
  btn.innerHTML = `
    <span class="bp-avatar-wrap">
      <img class="bp-avatar" src="${meta.portraitSrc}" alt="">
      ${badgeText ? `<span class="bp-status-badge status-${status}">${badgeText}</span>` : ""}
      ${linkBadge ? `<span class="bp-link-badge${status !== "available" ? " is-picked" : ""}" title="与已选角色触发【倾慕】联动">${linkBadge}</span>` : ""}
      <span class="bp-select-mark" aria-hidden="true">✓</span>
      <span class="bp-nameplate"><span class="bp-hero-name">${meta.name}</span></span>
    </span>
  `;
  if (interactive) {
    btn.addEventListener("click", () => onSelect?.(hero, btn));
  }
  btn.addEventListener("pointerenter", () => onHover?.(hero, btn));
  btn.addEventListener("focus", () => onHover?.(hero, btn));
  btn.addEventListener("pointerleave", () => onLeave?.(hero, btn));
  return btn;
}

function formatHistoryEntry(entry, heroMap) {
  const side = entry.team === "red" ? "红" : "蓝";
  if (entry.type === "pile") return `${side}选第${Number(entry.action) + 1}堆`;
  if (entry.type === "insert_ban_pass") return `${side}跳过插Ban`;
  const hid = entry.heroId ?? entry.action;
  const hname = heroNameOf(heroMap, hid);
  if (entry.type === "insert_ban") return `${side}插禁·${hname}`;
  if (entry.type === "ban") return `${side}禁·${hname}`;
  if (entry.type === "pick") {
    const seatTag = entry.seat != null ? `(${entry.seat + 1}位)` : "";
    return `${side}选${seatTag}·${hname}`;
  }
  return `${side}·${hname}`;
}

function computeStatusMap(state) {
  const map = new Map();
  const insertBanned = new Set();
  for (const h of state.history ?? []) {
    if (h.type === "insert_ban") insertBanned.add(h.action ?? h.heroId);
  }
  for (const id of state.redBans ?? []) {
    map.set(id, { status: "red-ban", badge: insertBanned.has(id) ? "红插禁" : "红禁" });
  }
  for (const id of state.blueBans ?? []) {
    map.set(id, { status: "blue-ban", badge: insertBanned.has(id) ? "蓝插禁" : "蓝禁" });
  }
  if (state.mode === "cm02") {
    for (let seat = 0; seat < (state.seats?.length ?? 0); seat++) {
      const id = state.seats[seat];
      if (!id) continue;
      const isRed = CM_TEAMS[seat] === "red";
      map.set(id, {
        status: isRed ? "red-pick" : "blue-pick",
        badge: `${seat + 1}位·${CM_SEAT_METAS[seat].label}`,
      });
    }
  } else {
    for (const [idx, id] of (state.redPicks ?? []).entries()) {
      map.set(id, { status: "red-pick", badge: `红选${idx + 1}` });
    }
    for (const [idx, id] of (state.bluePicks ?? []).entries()) {
      map.set(id, { status: "blue-pick", badge: `蓝选${idx + 1}` });
    }
  }
  return map;
}

function runBpSession({
  mode, // "simple_bp" | "cm02"
  session,
  heroes,
  elements,
  openModal,
  closeModal,
  onBoardPreview,
  skillPopover,
  rng = Math.random,
}) {
  return session.wait(resolve => {
    const heroMap = new Map(heroes.map(h => [h.id, h]));
    const dialog = elements.modal.querySelector(".dialog");
    const isCm = mode === "cm02";
    const aiAvailable = isDraftAiAvailable();

    let prefs = loadBpPrefs();
    let stage = "config"; // config | pile | bp | seating | cm-summary
    let humanTeam = "red";
    let sessionId = null;
    let bpState = null;
    let selectedAction = null;
    let busyAi = false;
    let submitting = false;
    let errorText = "";
    let lastAiNote = "";
    let terminalValueRed = null;

    // Seating state (Simple BP blind seating) & single-control seat choice.
    let humanOrder = [];
    let swapFirstIdx = null;
    let chosenControlSeat = null;
    let disposed = false;

    const showHeroPopover = hero => {
      if (!hero) return;
      const admirationActive = hero.id === "swordChild" && pickedHeroIdSet(bpState).has("swordWitch");
      skillPopover?.showHero(hero, dialog, { pinned: false, allowFlipBelow: false, admirationActive });
    };

    function ownSeats() {
      return teamSeatsForLayout(CM_TEAMS, humanTeam);
    }

    function setDialogClasses() {
      dialog.classList.remove("lobby-dialog", "board-draft-dialog", "multi-board-draft", "bp-config-dialog", "bp-board-dialog", "bp-pile-dialog");
      if (stage === "config") {
        dialog.classList.add("lobby-dialog", "bp-config-dialog");
      } else if (stage === "pile") {
        dialog.classList.add("board-draft-dialog", "bp-board-dialog", "bp-pile-dialog");
      } else {
        dialog.classList.add("board-draft-dialog", "bp-board-dialog");
      }
    }

    function syncBoardPreview() {
      if (stage === "config") {
        onBoardPreview?.(null);
        return;
      }
      const mySeats = ownSeats();
      const pickedHeroes = {};
      if (stage === "seating") {
        mySeats.forEach((seat, idx) => {
          const hero = heroMap.get(humanOrder[idx]);
          if (hero) pickedHeroes[seat] = getHeroStaticSkillMeta(hero);
        });
        onBoardPreview?.({
          teams: [...CM_TEAMS],
          humanId: chosenControlSeat ?? mySeats[0],
          focusSeat: swapFirstIdx != null ? mySeats[swapFirstIdx] : mySeats[0],
          allySeats: mySeats,
          pickedHeroes,
          seatMetas: CM_SEAT_METAS,
          onSeatClick: seat => {
            const idx = mySeats.indexOf(seat);
            if (idx >= 0) handleSeatingSlotClick(idx);
          },
        });
        return;
      }

      if (bpState?.mode === "cm02") {
        for (let seat = 0; seat < 6; seat++) {
          const hid = bpState.seats?.[seat];
          const hero = hid ? heroMap.get(hid) : null;
          if (hero) pickedHeroes[seat] = getHeroStaticSkillMeta(hero);
        }
        onBoardPreview?.({
          teams: [...CM_TEAMS],
          humanId: chosenControlSeat ?? mySeats[0],
          focusSeat: bpState.targetSeat ?? (stage === "cm-summary" ? (chosenControlSeat ?? mySeats[0]) : mySeats[0]),
          allySeats: mySeats,
          pickedHeroes,
          seatMetas: CM_SEAT_METAS,
          onSeatClick: stage === "cm-summary" && prefs.controlMode === "single"
            ? seat => { if (mySeats.includes(seat)) { chosenControlSeat = seat; render(); } }
            : null,
        });
        return;
      }

      // Simple BP provisional preview: show picked heroes in order on team seats until blind seating.
      const redSeats = teamSeatsForLayout(CM_TEAMS, "red");
      const blueSeats = teamSeatsForLayout(CM_TEAMS, "blue");
      (bpState?.redPicks ?? []).forEach((hid, idx) => {
        const hero = heroMap.get(hid);
        if (hero && redSeats[idx] != null) pickedHeroes[redSeats[idx]] = getHeroStaticSkillMeta(hero);
      });
      (bpState?.bluePicks ?? []).forEach((hid, idx) => {
        const hero = heroMap.get(hid);
        if (hero && blueSeats[idx] != null) pickedHeroes[blueSeats[idx]] = getHeroStaticSkillMeta(hero);
      });
      onBoardPreview?.({
        teams: [...CM_TEAMS],
        humanId: mySeats[0],
        focusSeat: mySeats[0],
        allySeats: mySeats,
        pickedHeroes,
        seatMetas: CM_SEAT_METAS,
      });
    }

    function handleSeatingSlotClick(idx) {
      if (submitting) return;
      if (swapFirstIdx === null) {
        swapFirstIdx = idx;
      } else if (swapFirstIdx === idx) {
        swapFirstIdx = null;
      } else {
        const next = [...humanOrder];
        [next[swapFirstIdx], next[idx]] = [next[idx], next[swapFirstIdx]];
        humanOrder = next;
        swapFirstIdx = null;
      }
      render();
    }

    function advanceStageFromState(state, maybeTerminalVal = null) {
      bpState = state;
      selectedAction = null;
      if (maybeTerminalVal != null) terminalValueRed = maybeTerminalVal;
      if (state.isTerminal) {
        const mySeats = ownSeats();
        chosenControlSeat = mySeats[0];
        if (state.mode === "simple_bp") {
          humanOrder = [...(humanTeam === "red" ? state.redPicks : state.bluePicks)];
          swapFirstIdx = null;
          stage = "seating";
        } else {
          stage = "cm-summary";
        }
      } else if (state.mode === "cm02" && state.phase === "pile_select") {
        stage = "pile";
      } else {
        stage = "bp";
      }
      render();
      if (!state.isTerminal && state.currentTeam !== humanTeam) {
        void driveAiTurn();
      }
    }

    async function driveAiTurn() {
      if (disposed || busyAi || !bpState || bpState.isTerminal || bpState.currentTeam === humanTeam) return;
      busyAi = true;
      errorText = "";
      render();
      try {
        await session.delay(220);
        if (disposed) return;
        const res = await bpAiMove({ sessionId, simulations: 120 }, session);
        if (disposed) return;
        const d = res.decision;
        if (d) {
          const teamText = teamLabel(d.team);
          if (d.actionType === "pile") {
            lastAiNote = `AI（${teamText}）选择了第 ${Number(d.action) + 1} 堆（${d.latencyMs}ms）`;
          } else if (d.actionType === "insert_ban" && d.action === PASS_ACTION) {
            lastAiNote = `AI（${teamText}）跳过插 Ban`;
          } else if (d.actionType === "insert_ban") {
            lastAiNote = `AI（${teamText}）发动插 Ban 禁用【${heroNameOf(heroMap, d.action)}】`;
          } else if (d.actionType === "ban") {
            lastAiNote = `AI（${teamText}）禁用【${heroNameOf(heroMap, d.action)}】`;
          } else if (d.actionType === "pick") {
            const seatInfo = d.targetSeat != null ? ` → ${d.targetSeat + 1}位` : "";
            lastAiNote = `AI（${teamText}）选择【${heroNameOf(heroMap, d.action)}】${seatInfo}`;
          }
        }
        busyAi = false;
        advanceStageFromState(res.state, res.terminalValueRed ?? null);
      } catch (err) {
        if (disposed || err?.name === "Cancelled") return;
        busyAi = false;
        errorText = err?.message || "AI BP 决策请求失败，请重试";
        render();
      }
    }

    async function submitHumanAction(action) {
      if (disposed || submitting || busyAi || !bpState || bpState.isTerminal) return;
      submitting = true;
      errorText = "";
      render();
      try {
        const res = await bpStep({ sessionId, action }, session);
        if (disposed) return;
        submitting = false;
        advanceStageFromState(res.state, res.terminalValueRed ?? null);
      } catch (err) {
        if (disposed || err?.name === "Cancelled") return;
        submitting = false;
        errorText = err?.message || "BP 操作提交失败";
        render();
      }
    }

    async function startNewBp() {
      if (disposed || submitting || !aiAvailable) return;
      submitting = true;
      errorText = "";
      saveBpPrefs(prefs);
      humanTeam = prefs.team === "random" ? (rng() < 0.5 ? "red" : "blue") : prefs.team;
      render();
      try {
        const res = await bpStart({
          mode,
          humanTeam,
          ...(isCm ? {} : { poolSize: prefs.poolSize, includeSpecial: prefs.includeSpecial }),
        }, session);
        if (disposed) return;
        sessionId = res.sessionId;
        lastAiNote = "";
        terminalValueRed = null;
        submitting = false;
        advanceStageFromState(res.state);
      } catch (err) {
        if (disposed || err?.name === "Cancelled") return;
        submitting = false;
        errorText = err?.message || "无法启动 BP 会话";
        render();
      }
    }

    async function finishSimpleSeating() {
      if (disposed || submitting) return;
      submitting = true;
      errorText = "";
      render();
      try {
        const res = await solveBlindSeating({
          redHeroes: bpState.redPicks,
          blueHeroes: bpState.bluePicks,
          layoutIdx: 0,
          humanTeam,
          humanOrder,
        }, session);
        if (disposed) return;
        const mySeats = ownSeats();
        const seat = prefs.controlMode === "single" && mySeats.includes(chosenControlSeat)
          ? chosenControlSeat
          : mySeats[0];
        resolve({
          heroIds: res.finalHeroIds,
          teams: [...CM_TEAMS],
          layoutId: "rbbrrb",
          layoutShort: "红蓝蓝红红蓝",
          humanSeat: seat,
          humanTeam,
          controlMode: prefs.controlMode,
          bpSummary: {
            mode: "simple_bp",
            includeSpecial: Boolean(bpState.includeSpecial),
            redBans: [...bpState.redBans],
            blueBans: [...bpState.blueBans],
            nashValueRed: res.nashValueRed,
            actualMatchupRedWR: res.actualMatchupRedWR,
          },
        });
      } catch (err) {
        if (disposed || err?.name === "Cancelled") return;
        submitting = false;
        errorText = err?.message || "排座提交失败，请重试";
        render();
      }
    }

    function finishCmMatch() {
      const mySeats = ownSeats();
      const seat = prefs.controlMode === "single" && mySeats.includes(chosenControlSeat)
        ? chosenControlSeat
        : mySeats[0];
      resolve({
        heroIds: [...bpState.seats],
        teams: [...CM_TEAMS],
        layoutId: "rbbrrb",
        layoutShort: "红蓝蓝红红蓝",
        humanSeat: seat,
        humanTeam,
        controlMode: prefs.controlMode,
        bpSummary: {
          mode: "cm02",
          includeSpecial: false,
          redBans: [...bpState.redBans],
          blueBans: [...bpState.blueBans],
          terminalValueRed,
        },
      });
    }

    function renderPileStage() {
      const isHumanTurn = bpState.currentTeam === humanTeam && !busyAi && !submitting;
      const sideText = teamLabel(bpState.currentTeam);
      elements.modalTitle.textContent = `CM-BP 选堆阶段 · 你执掌${teamLabel(humanTeam)}`;
      elements.modalBody.replaceChildren();
      elements.modalActions.replaceChildren();

      const banner = document.createElement("div");
      banner.className = `bp-turn-banner team-${bpState.currentTeam}${isHumanTurn ? " is-human" : " is-ai"}`;
      banner.innerHTML = isHumanTurn
        ? `<span class="bp-team-pill team-${bpState.currentTeam}">${sideText}回合</span><strong>请选择 1 堆（9 名英雄）并入本局 18 将池</strong>`
        : `<span class="bp-team-pill team-${bpState.currentTeam}">${sideText}回合</span><strong>AI（${sideText}）正在评估 3 堆角色强度…</strong>`;
      elements.modalBody.append(banner);

      if (lastAiNote) {
        const note = document.createElement("div");
        note.className = "bp-ai-note";
        note.textContent = lastAiNote;
        elements.modalBody.append(note);
      }
      if (errorText) {
        const err = document.createElement("div");
        err.className = "bp-alert bp-alert-error";
        err.textContent = errorText;
        elements.modalBody.append(err);
      }

      const pilesWrap = document.createElement("div");
      pilesWrap.className = "bp-piles-grid";
      const chosen = bpState.chosenPiles ?? [];
      const legalPiles = new Set(bpState.legalActions ?? []);

      (bpState.piles ?? []).forEach((pile, idx) => {
        const chosenOrder = chosen.indexOf(idx);
        const pickedBy = chosenOrder === 0 ? "red" : chosenOrder === 1 ? "blue" : null;
        const canPick = isHumanTurn && legalPiles.has(idx);
        const isSelected = selectedAction === idx;

        const card = document.createElement("div");
        card.className = `bp-pile-card${pickedBy ? ` picked-${pickedBy}` : ""}${isSelected ? " selected" : ""}${canPick ? " interactive" : ""}`;
        card.dataset.pileIndex = String(idx);

        const head = document.createElement("div");
        head.className = "bp-pile-head";
        head.innerHTML = `
          <strong>第 ${idx + 1} 堆（${pile.length} 将）</strong>
          ${pickedBy
            ? `<span class="bp-team-pill team-${pickedBy}">${teamLabel(pickedBy)}已选</span>`
            : isSelected
              ? `<span class="bp-team-pill team-${humanTeam}">已选中</span>`
              : `<span class="bp-pile-hint">${canPick ? "点击选中" : "待选"}</span>`}
        `;

        const miniGrid = document.createElement("div");
        miniGrid.className = "bp-pile-heroes";
        for (const hid of pile) {
          const hero = heroMap.get(hid);
          if (!hero) continue;
          const meta = getHeroStaticSkillMeta(hero);
          const item = document.createElement("div");
          item.className = "bp-pile-hero";
          item.innerHTML = `<img src="${meta.portraitSrc}" alt=""><span>${meta.name}</span>`;
          item.addEventListener("pointerenter", () => skillPopover?.scheduleShow(() => showHeroPopover(hero), 50));
          item.addEventListener("pointerleave", () => skillPopover?.scheduleHide(150));
          miniGrid.append(item);
        }

        if (canPick) {
          card.addEventListener("click", () => {
            selectedAction = idx;
            render();
          });
        }
        card.append(head, miniGrid);
        pilesWrap.append(card);
      });
      elements.modalBody.append(pilesWrap);

      const backBtn = document.createElement("button");
      backBtn.type = "button";
      backBtn.className = "ghost";
      backBtn.textContent = "返回大厅";
      backBtn.addEventListener("click", () => resolve(null));
      elements.modalActions.append(backBtn);

      if (errorText && bpState.currentTeam !== humanTeam) {
        const retryBtn = document.createElement("button");
        retryBtn.type = "button";
        retryBtn.className = "primary-action";
        retryBtn.textContent = "重试 AI 选堆";
        retryBtn.addEventListener("click", () => void driveAiTurn());
        elements.modalActions.append(retryBtn);
      } else {
        const confirmBtn = document.createElement("button");
        confirmBtn.type = "button";
        confirmBtn.className = "primary-action";
        confirmBtn.textContent = selectedAction != null ? `确认选择第 ${Number(selectedAction) + 1} 堆` : "请选择 1 堆";
        confirmBtn.disabled = !isHumanTurn || selectedAction == null;
        confirmBtn.addEventListener("click", () => void submitHumanAction(selectedAction));
        elements.modalActions.append(confirmBtn);
      }
    }

    function renderBpStage() {
      const isHumanTurn = bpState.currentTeam === humanTeam && !busyAi && !submitting;
      const sideText = teamLabel(bpState.currentTeam);
      const act = bpState.actionType;
      const isInsertBan = act === "insert_ban";
      const targetSeat = bpState.targetSeat;
      const seatTitle = targetSeat != null ? `${targetSeat + 1}号位（${CM_SEAT_METAS[targetSeat].label}）` : "";

      const progressText = isCm
        ? `已选 ${(bpState.seats ?? []).filter(Boolean).length}/6`
        : `第 ${Math.min((bpState.step ?? 0) + 1, bpState.totalSteps ?? 10)}/${bpState.totalSteps ?? 10} 步`;
      elements.modalTitle.textContent = `${isCm ? "CM-BP" : "BP"} · 你执掌${teamLabel(humanTeam)} · ${progressText}`;
      elements.modalBody.replaceChildren();
      elements.modalActions.replaceChildren();

      let promptText = "";
      if (isHumanTurn) {
        if (act === "ban") promptText = "请从英雄池中禁用 1 名英雄";
        else if (isInsertBan) promptText = "⚡ 插 Ban 窗口：可立即禁用 1 名英雄打断对手，或点击「跳过插 Ban」";
        else if (act === "pick") promptText = isCm ? `请为 ${seatTitle} 选择 1 名出战英雄` : "请为己方选择 1 名出战英雄";
      } else {
        if (act === "ban") promptText = `AI（${sideText}）正在思考禁用…`;
        else if (isInsertBan) promptText = `AI（${sideText}）正在决定是否发动插 Ban…`;
        else if (act === "pick") promptText = isCm ? `AI（${sideText}）正在为 ${seatTitle} 选将…` : `AI（${sideText}）正在思考选将…`;
      }

      const banner = document.createElement("div");
      banner.className = `bp-turn-banner team-${bpState.currentTeam}${isInsertBan ? " is-insert-ban" : ""}${isHumanTurn ? " is-human" : " is-ai"}`;
      banner.innerHTML = `<span class="bp-team-pill team-${bpState.currentTeam}">${sideText}</span><strong>${promptText}</strong>`;
      elements.modalBody.append(banner);

      // Compact meta strip: red bans, blue bans, and CM insert-ban charges.
      const metaBar = document.createElement("div");
      metaBar.className = "bp-meta-strip";
      const fmtList = list => list?.length ? list.map(id => heroNameOf(heroMap, id)).join("、") : "暂无";
      metaBar.innerHTML = `
        <span class="bp-ban-line team-red"><b>红禁</b>${fmtList(bpState.redBans)}</span>
        <span class="bp-ban-line team-blue"><b>蓝禁</b>${fmtList(bpState.blueBans)}</span>
        ${isCm ? `<span class="bp-ib-charges">插Ban剩余：红 <b>${bpState.redInsertBanLeft}</b> · 蓝 <b>${bpState.blueInsertBanLeft}</b></span>` : ""}
      `;
      elements.modalBody.append(metaBar);

      if (lastAiNote) {
        const note = document.createElement("div");
        note.className = "bp-ai-note";
        note.textContent = lastAiNote;
        elements.modalBody.append(note);
      }
      if (errorText) {
        const err = document.createElement("div");
        err.className = "bp-alert bp-alert-error";
        err.textContent = errorText;
        elements.modalBody.append(err);
      }

      // Hero Pool Grid
      const statusMap = computeStatusMap(bpState);
      const pickedIds = pickedHeroIdSet(bpState);
      const legalSet = new Set(bpState.legalActions ?? []);
      const poolGrid = document.createElement("div");
      poolGrid.className = "bp-pool-grid";

      for (const hid of bpState.pool ?? []) {
        const hero = heroMap.get(hid);
        if (!hero) continue;
        const st = statusMap.get(hid);
        const status = st?.status ?? "available";
        const partner = admirationPartner(hid);
        const linkBadge = !status.endsWith("-ban") && partner && pickedIds.has(partner) ? "倾慕" : "";
        const interactive = isHumanTurn && legalSet.has(hid);
        const card = createBpHeroTile(hero, {
          status,
          badgeText: st?.badge ?? "",
          linkBadge,
          selected: selectedAction === hid,
          interactive,
          onSelect: chosen => {
            selectedAction = chosen.id;
            render();
            showHeroPopover(chosen);
          },
          onHover: hovered => skillPopover?.scheduleShow(() => showHeroPopover(hovered), 40),
          onLeave: () => skillPopover?.scheduleHide(150),
        });
        poolGrid.append(card);
      }
      elements.modalBody.append(poolGrid);

      // Compact scrollable history trail
      if (bpState.history?.length) {
        const trail = document.createElement("div");
        trail.className = "bp-history-trail";
        for (const h of bpState.history.slice(-8)) {
          const chip = document.createElement("span");
          chip.className = `bp-history-chip team-${h.team} kind-${h.type}`;
          chip.textContent = formatHistoryEntry(h, heroMap);
          trail.append(chip);
        }
        elements.modalBody.append(trail);
      }

      // Action buttons
      const backBtn = document.createElement("button");
      backBtn.type = "button";
      backBtn.className = "ghost";
      backBtn.textContent = "退出 BP";
      backBtn.addEventListener("click", () => resolve(null));
      elements.modalActions.append(backBtn);

      if (errorText && bpState.currentTeam !== humanTeam) {
        const retryBtn = document.createElement("button");
        retryBtn.type = "button";
        retryBtn.className = "primary-action";
        retryBtn.textContent = "重试 AI 决策";
        retryBtn.addEventListener("click", () => void driveAiTurn());
        elements.modalActions.append(retryBtn);
      } else {
        if (isInsertBan && isHumanTurn) {
          const passBtn = document.createElement("button");
          passBtn.type = "button";
          passBtn.className = "ghost bp-pass-btn";
          passBtn.textContent = "跳过插 Ban";
          passBtn.disabled = submitting;
          passBtn.addEventListener("click", () => void submitHumanAction(PASS_ACTION));
          elements.modalActions.append(passBtn);
        }
        const confirmBtn = document.createElement("button");
        confirmBtn.type = "button";
        confirmBtn.className = "primary-action";
        const selectedName = selectedAction ? heroNameOf(heroMap, selectedAction) : "";
        if (!isHumanTurn) {
          confirmBtn.textContent = "等待 AI 行动…";
        } else if (act === "ban") {
          confirmBtn.textContent = selectedName ? `确认禁用：${selectedName}` : "请选择要禁用的英雄";
        } else if (isInsertBan) {
          confirmBtn.textContent = selectedName ? `确认插 Ban：${selectedName}` : "选将插 Ban 或直接跳过";
        } else {
          confirmBtn.textContent = selectedName ? `确认选择：${selectedName}` : "请选择出战英雄";
        }
        confirmBtn.disabled = !isHumanTurn || !selectedAction || submitting;
        confirmBtn.addEventListener("click", () => void submitHumanAction(selectedAction));
        elements.modalActions.append(confirmBtn);
      }
    }

    function renderSeatingStage() {
      const mySeats = ownSeats();
      const enemyTeam = humanTeam === "red" ? "blue" : "red";
      const enemyPicks = enemyTeam === "red" ? bpState.redPicks : bpState.bluePicks;

      elements.modalTitle.textContent = `暗排落座 · ${teamLabel(humanTeam)}排阵`;
      elements.modalBody.replaceChildren();
      elements.modalActions.replaceChildren();

      const banner = document.createElement("div");
      banner.className = `bp-turn-banner team-${humanTeam} is-human`;
      banner.innerHTML = `<span class="bp-team-pill team-${humanTeam}">盲排阶段</span><strong>点击两个己方席位即可交换落座，对手 AI 将按 Nash 均衡暗排</strong>`;
      elements.modalBody.append(banner);

      if (errorText) {
        const err = document.createElement("div");
        err.className = "bp-alert bp-alert-error";
        err.textContent = errorText;
        elements.modalBody.append(err);
      }

      const slotsWrap = document.createElement("div");
      slotsWrap.className = "bp-seating-grid";
      mySeats.forEach((seat, idx) => {
        const hid = humanOrder[idx];
        const hero = heroMap.get(hid);
        const meta = hero ? getHeroStaticSkillMeta(hero) : null;
        const sm = CM_SEAT_METAS[seat];
        const slot = document.createElement("div");
        slot.className = `bp-seat-slot team-${humanTeam}${swapFirstIdx === idx ? " swapping" : ""}`;
        slot.dataset.slotIndex = String(idx);
        slot.innerHTML = `
          <div class="bp-seat-slot-head">
            <strong>${seat + 1}号位 · ${sm.label}</strong>
            <small>${sm.roleTag}</small>
          </div>
          ${meta ? `<div class="bp-seat-hero"><img src="${meta.portraitSrc}" alt=""><span>${meta.name}</span></div>` : ""}
          <div class="bp-seat-slot-hint">${swapFirstIdx === idx ? "点击另一席位交换" : "点击选中以调换"}</div>
        `;
        slot.addEventListener("click", () => handleSeatingSlotClick(idx));
        if (hero) {
          slot.addEventListener("pointerenter", () => skillPopover?.scheduleShow(() => showHeroPopover(hero), 60));
          slot.addEventListener("pointerleave", () => skillPopover?.scheduleHide(150));
        }
        slotsWrap.append(slot);
      });
      elements.modalBody.append(slotsWrap);

      if (prefs.controlMode === "single") {
        const ctrlRow = document.createElement("div");
        ctrlRow.className = "bp-single-seat-row";
        ctrlRow.innerHTML = `<strong>单控执掌席位：</strong>`;
        const group = document.createElement("div");
        group.className = "bp-seg-group";
        for (const seat of mySeats) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = `bp-seg-btn${chosenControlSeat === seat ? " active" : ""}`;
          btn.textContent = `${seat + 1}号位（${CM_SEAT_METAS[seat].label}）`;
          btn.addEventListener("click", () => { chosenControlSeat = seat; render(); });
          group.append(btn);
        }
        ctrlRow.append(group);
        elements.modalBody.append(ctrlRow);
      }

      const enemyRow = document.createElement("div");
      enemyRow.className = "bp-enemy-preview";
      enemyRow.innerHTML = `<span class="bp-team-pill team-${enemyTeam}">对手已选</span><span>${enemyPicks.map(id => heroNameOf(heroMap, id)).join(" · ")}（落座开局揭晓）</span>`;
      elements.modalBody.append(enemyRow);

      const backBtn = document.createElement("button");
      backBtn.type = "button";
      backBtn.className = "ghost";
      backBtn.textContent = "退出 BP";
      backBtn.disabled = submitting;
      backBtn.addEventListener("click", () => resolve(null));

      const confirmBtn = document.createElement("button");
      confirmBtn.type = "button";
      confirmBtn.className = "primary-action";
      confirmBtn.textContent = submitting ? "AI 排座中…" : "确认排座并开局";
      confirmBtn.disabled = submitting;
      confirmBtn.addEventListener("click", () => void finishSimpleSeating());

      elements.modalActions.append(backBtn, confirmBtn);
    }

    function renderCmSummaryStage() {
      const mySeats = ownSeats();
      elements.modalTitle.textContent = `CM-BP 完成 · 准备开局`;
      elements.modalBody.replaceChildren();
      elements.modalActions.replaceChildren();

      const banner = document.createElement("div");
      banner.className = `bp-turn-banner team-${humanTeam} is-human`;
      const wrNote = terminalValueRed != null
        ? ` · 模型评估红方胜率 ${(terminalValueRed * 100).toFixed(1)}%`
        : "";
      banner.innerHTML = `<span class="bp-team-pill team-${humanTeam}">落座完成</span><strong>双方 6 席英雄已锁定${wrNote}</strong>`;
      elements.modalBody.append(banner);

      const rosterGrid = document.createElement("div");
      rosterGrid.className = "bp-summary-roster";
      for (let seat = 0; seat < 6; seat++) {
        const hid = bpState.seats[seat];
        const hero = heroMap.get(hid);
        const meta = hero ? getHeroStaticSkillMeta(hero) : null;
        const sm = CM_SEAT_METAS[seat];
        const isMine = CM_TEAMS[seat] === humanTeam;
        const card = document.createElement("div");
        card.className = `bp-summary-seat team-${CM_TEAMS[seat]}${isMine ? " is-mine" : ""}${prefs.controlMode === "single" && chosenControlSeat === seat ? " chosen-ctrl" : ""}`;
        card.innerHTML = `
          <div class="bp-summary-seat-head">${seat + 1}位 · ${sm.label}</div>
          ${meta ? `<img src="${meta.portraitSrc}" alt=""><strong>${meta.name}</strong>` : ""}
        `;
        if (prefs.controlMode === "single" && isMine) {
          card.style.cursor = "pointer";
          card.addEventListener("click", () => { chosenControlSeat = seat; render(); });
        }
        rosterGrid.append(card);
      }
      elements.modalBody.append(rosterGrid);

      if (prefs.controlMode === "single") {
        const ctrlRow = document.createElement("div");
        ctrlRow.className = "bp-single-seat-row";
        ctrlRow.innerHTML = `<strong>单控执掌席位：</strong>`;
        const group = document.createElement("div");
        group.className = "bp-seg-group";
        for (const seat of mySeats) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = `bp-seg-btn${chosenControlSeat === seat ? " active" : ""}`;
          btn.textContent = `${seat + 1}号位（${heroNameOf(heroMap, bpState.seats[seat])}）`;
          btn.addEventListener("click", () => { chosenControlSeat = seat; render(); });
          group.append(btn);
        }
        ctrlRow.append(group);
        elements.modalBody.append(ctrlRow);
      }

      const backBtn = document.createElement("button");
      backBtn.type = "button";
      backBtn.className = "ghost";
      backBtn.textContent = "返回大厅";
      backBtn.addEventListener("click", () => resolve(null));

      const confirmBtn = document.createElement("button");
      confirmBtn.type = "button";
      confirmBtn.className = "primary-action";
      confirmBtn.textContent = prefs.controlMode === "multi" ? "开始对局（3 控通牌）" : "开始对局（单控）";
      confirmBtn.addEventListener("click", finishCmMatch);

      elements.modalActions.append(backBtn, confirmBtn);
    }

    function render() {
      if (disposed) return;
      setDialogClasses();
      skillPopover?.hide(true);
      if (stage === "config") {
        buildConfigDialog({
          mode,
          elements,
          prefs,
          aiAvailable,
          errorText,
          starting: submitting,
          onChange: next => { prefs = next; saveBpPrefs(prefs); render(); },
          onBack: () => resolve(null),
          onStart: () => void startNewBp(),
        });
      } else if (stage === "pile") {
        renderPileStage();
      } else if (stage === "bp") {
        renderBpStage();
      } else if (stage === "seating") {
        renderSeatingStage();
      } else if (stage === "cm-summary") {
        renderCmSummaryStage();
      }
      syncBoardPreview();
    }

    render();
    openModal();

    return () => {
      disposed = true;
      skillPopover?.hide(true);
      dialog.classList.remove("lobby-dialog", "board-draft-dialog", "multi-board-draft", "bp-config-dialog", "bp-board-dialog", "bp-pile-dialog");
      onBoardPreview?.(null);
      closeModal();
    };
  });
}

export function chooseSimpleBpDraft(options) {
  return runBpSession({ ...options, mode: "simple_bp" });
}

export function chooseCmBpDraft(options) {
  return runBpSession({ ...options, mode: "cm02" });
}

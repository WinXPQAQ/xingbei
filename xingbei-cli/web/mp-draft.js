// Multiplayer simultaneous X-choose-1 draft dialog rendered on the real 6-seat board.
import { getHeroStaticSkillMeta } from "/web/skill-popover.js";
import { seatMetaForTeams } from "/web/draft-logic.js";
import { mpApi, portraitSrcFromSlug } from "/web/mp-client-game.js";

function createDraftHeroCard(hero, { selected = false, disabled = false, onSelect, onHover, onLeave } = {}) {
  const meta = getHeroStaticSkillMeta(hero);
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `draft-card${selected ? " selected" : ""}`;
  btn.dataset.heroId = hero.id;
  btn.disabled = disabled;
  btn.setAttribute("aria-pressed", String(selected));
  btn.innerHTML = `
    <span class="draft-avatar-wrap">
      <img class="draft-avatar" src="${meta.portraitSrc}" alt="">
      <span class="draft-check" aria-hidden="true">✓</span>
      <span class="draft-nameplate"><span class="draft-name">${meta.name}</span></span>
    </span>
  `;
  btn.addEventListener("click", () => onSelect?.(hero, btn));
  btn.addEventListener("pointerenter", () => onHover?.(hero, btn));
  btn.addEventListener("focus", () => onHover?.(hero, btn));
  btn.addEventListener("pointerleave", () => onLeave?.(hero, btn));
  return btn;
}

export function createMultiplayerDraftView({
  heroes,
  token,
  elements,
  openModal,
  closeModal,
  onBoardPreview,
  skillPopover,
  notify,
  onLeave,
}) {
  const heroById = new Map(heroes.map(h => [h.id, h]));
  const dialog = elements.modal.querySelector(".dialog");
  let currentRoom = null;
  let open = false;
  let selectedId = null;
  let submitting = false;

  function syncBoard() {
    const draft = currentRoom?.draft;
    if (!draft) {
      onBoardPreview?.(null);
      return;
    }
    const mySeat = draft.mySeat ?? 0;
    const pickedId = draft.myPickedHeroId ?? selectedId;
    const pickedHero = pickedId ? heroById.get(pickedId) : null;
    const seatMetas = seatMetaForTeams(draft.teams);
    const seatPlayers = draft.seats.map(s => ({
      seat: s.seat,
      team: s.team,
      isAi: s.isAi,
      name: s.name,
      avatarHeroId: s.avatarHeroId,
      avatarPortrait: s.avatarPortrait,
      connected: s.connected,
      locked: s.locked,
    }));
    onBoardPreview?.({
      teams: draft.teams,
      humanId: mySeat,
      focusSeat: mySeat,
      allySeats: [mySeat],
      pickedHeroes: pickedHero ? { [mySeat]: getHeroStaticSkillMeta(pickedHero) } : {},
      seatMetas,
      seatPlayers,
    });
  }

  function render() {
    if (!open || !currentRoom?.draft) return;
    const room = currentRoom;
    const draft = room.draft;
    const mySeat = draft.mySeat ?? 0;
    const lockedId = draft.myPickedHeroId ?? null;
    if (lockedId) selectedId = lockedId;
    const myPool = draft.myPoolHeroIds.map(id => heroById.get(id)).filter(Boolean);
    const humanSeats = draft.seats.filter(s => !s.isAi);
    const lockedCount = humanSeats.filter(s => s.locked).length;
    const pendingNames = humanSeats.filter(s => !s.locked).map(s => s.name);

    dialog.classList.add("board-draft-dialog", "mp-draft-dialog");
    dialog.classList.remove("multi-board-draft", "lobby-dialog", "mp-dialog", "mp-room-dialog");

    const teamText = draft.teams[mySeat] === "red" ? "红方" : "蓝方";
    elements.modalTitle.textContent = lockedId
      ? `已锁将 · 等待开局 (${lockedCount}/${humanSeats.length})`
      : `选择角色 · ${mySeat + 1}位（${teamText}）`;
    elements.modalBody.replaceChildren();
    elements.modalActions.replaceChildren();

    // Live room progress strip
    const statusStrip = document.createElement("div");
    statusStrip.className = "mp-draft-status-strip";
    statusStrip.innerHTML = draft.seats.map(s => {
      const tag = s.isAi ? "AI" : (s.locked ? "✓" : "选将中");
      const avatar = s.isAi
        ? `<span class="mp-draft-ai-dot">AI</span>`
        : `<img class="mp-draft-mini-avatar" src="${portraitSrcFromSlug(s.avatarPortrait)}" alt="">`;
      return `<span class="mp-draft-seat-pill team-${s.team}${s.seat === mySeat ? " is-me" : ""}${s.locked ? " is-locked" : ""}">${avatar}<span>${s.seat + 1}位·${s.name}</span><em>${tag}</em></span>`;
    }).join("");
    elements.modalBody.append(statusStrip);

    if (lockedId) {
      const pickedHero = heroById.get(lockedId);
      const meta = pickedHero ? getHeroStaticSkillMeta(pickedHero) : null;
      const waitBox = document.createElement("div");
      waitBox.className = "mp-draft-wait-box";
      waitBox.innerHTML = `
        ${meta ? `<img class="mp-draft-locked-portrait" src="${meta.portraitSrc}" alt="">` : ""}
        <div class="mp-draft-wait-text">
          <strong>已锁定：${meta?.name ?? lockedId}</strong>
          <p>${pendingNames.length ? `正在等待 ${pendingNames.join("、")} 完成选将…` : "所有玩家已锁将，AI 正在完成补位选将…"}</p>
        </div>
      `;
      elements.modalBody.append(waitBox);
    } else {
      const grid = document.createElement("div");
      grid.className = "board-draft-grid";
      grid.dataset.poolSize = String(myPool.length);

      const showHeroPopover = hero => {
        skillPopover?.showHero(hero, dialog, { pinned: false, allowFlipBelow: false, admirationActive: false });
      };

      const cards = myPool.map(hero => createDraftHeroCard(hero, {
        selected: hero.id === selectedId,
        disabled: submitting,
        onSelect: chosen => {
          selectedId = chosen.id;
          for (const node of cards) {
            const active = node.dataset.heroId === selectedId;
            node.classList.toggle("selected", active);
            node.setAttribute("aria-pressed", String(active));
          }
          confirmBtn.disabled = false;
          syncBoard();
          showHeroPopover(chosen);
        },
        onHover: hovered => skillPopover?.scheduleShow(() => showHeroPopover(hovered), 40),
        onLeave: () => skillPopover?.scheduleHide(160),
      }));
      grid.append(...cards);
      elements.modalBody.append(grid);

      const confirmBtn = document.createElement("button");
      confirmBtn.type = "button";
      confirmBtn.className = "primary-action";
      confirmBtn.id = "mp-draft-confirm-btn";
      confirmBtn.textContent = submitting ? "锁定中…" : "确认出战";
      confirmBtn.disabled = !selectedId || submitting;
      confirmBtn.addEventListener("click", async () => {
        if (!selectedId || submitting) return;
        submitting = true;
        confirmBtn.disabled = true;
        confirmBtn.textContent = "锁定中…";
        try {
          const res = await mpApi.pickDraftHero(room.code, token, selectedId);
          if (res?.room) currentRoom = res.room;
        } catch (err) {
          notify(err?.message || "锁将失败");
        } finally {
          submitting = false;
          if (open && currentRoom?.phase === "draft") render();
        }
      });
      elements.modalActions.append(confirmBtn);
    }

    const leaveBtn = document.createElement("button");
    leaveBtn.type = "button";
    leaveBtn.className = "ghost";
    leaveBtn.textContent = "退出房间";
    leaveBtn.addEventListener("click", () => onLeave?.());
    elements.modalActions.prepend(leaveBtn);

    syncBoard();
  }

  return {
    show(nextRoom) {
      currentRoom = nextRoom;
      selectedId = nextRoom?.draft?.myPickedHeroId ?? null;
      submitting = false;
      if (!open) {
        open = true;
        openModal();
      }
      render();
    },
    update(nextRoom) {
      const prevPoolKey = currentRoom?.draft?.myPoolHeroIds?.join(",") ?? "";
      const nextPoolKey = nextRoom?.draft?.myPoolHeroIds?.join(",") ?? "";
      currentRoom = nextRoom;
      if (prevPoolKey !== nextPoolKey) {
        selectedId = nextRoom?.draft?.myPickedHeroId ?? null;
      }
      if (open) render();
    },
    hide() {
      if (!open) return;
      open = false;
      skillPopover?.hide(true);
      dialog.classList.remove("board-draft-dialog", "multi-board-draft", "mp-draft-dialog");
      onBoardPreview?.(null);
      closeModal();
    },
  };
}

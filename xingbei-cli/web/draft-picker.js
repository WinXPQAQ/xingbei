import { getHeroStaticSkillMeta } from "/web/skill-popover.js";
import { isDraftAiAvailable, requestNormalPick } from "/web/draft-ai.js";
import {
  pickRandomSeatLayout,
  seatMetaForTeams,
  teamSeatsForLayout,
  dealDraftPools,
  buildDraftRoster,
} from "/web/draft-logic.js";

function admirationPartner(heroId) {
  if (heroId === "swordChild") return "swordWitch";
  if (heroId === "swordWitch") return "swordChild";
  return null;
}

function createDraftHeroCard(hero, { selected = false, linkBadge = "", onSelect, onHover, onLeave } = {}) {
  const meta = getHeroStaticSkillMeta(hero);
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `draft-card${selected ? " selected" : ""}${linkBadge ? " has-admiration-link" : ""}`;
  btn.dataset.heroId = hero.id;
  btn.setAttribute("aria-pressed", String(selected));
  btn.innerHTML = `
    <span class="draft-avatar-wrap">
      <img class="draft-avatar" src="${meta.portraitSrc}" alt="">
      ${linkBadge ? `<span class="draft-link-badge" title="与已选队友触发【倾慕】联动">${linkBadge}</span>` : ""}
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

// Normal Mode: enter real 6-seat board and pop a compact card-picker dialog in the center.
export function chooseNormalDraft({
  session, heroes, poolSize, elements, openModal, closeModal, onBoardPreview, skillPopover, rng = Math.random,
}) {
  return session.wait(resolve => {
    const layout = pickRandomSeatLayout(rng);
    const teams = [...layout.teams];
    const layoutText = layout.short || teams.map(t => t === "red" ? "红" : "蓝").join("");
    const seatMetas = seatMetaForTeams(teams);
    const humanSeat = Math.floor(rng() * 6);
    const seatMeta = seatMetas[humanSeat];
    const { poolSize: actualSize, pools } = dealDraftPools(heroes, poolSize, rng);
    const myPool = pools[humanSeat];
    const dialog = elements.modal.querySelector(".dialog");
    dialog.classList.add("board-draft-dialog");
    dialog.classList.remove("multi-board-draft");

    elements.modalTitle.textContent = `选择角色，${humanSeat + 1}位`;
    elements.modalBody.replaceChildren();
    elements.modalActions.replaceChildren();

    const grid = document.createElement("div");
    grid.className = "board-draft-grid";
    grid.dataset.poolSize = String(actualSize);

    let selectedId = null;

    function syncBoard() {
      const picked = selectedId ? myPool.find(h => h.id === selectedId) : null;
      onBoardPreview?.({
        teams,
        humanId: humanSeat,
        focusSeat: humanSeat,
        allySeats: [humanSeat],
        pickedHeroes: picked ? { [humanSeat]: getHeroStaticSkillMeta(picked) } : {},
        seatMetas,
      });
    }

    const backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.className = "ghost";
    backBtn.textContent = "返回";
    backBtn.addEventListener("click", () => resolve(null));

    const confirmBtn = document.createElement("button");
    confirmBtn.type = "button";
    confirmBtn.className = "primary-action";
    confirmBtn.textContent = "确认出战";
    confirmBtn.disabled = true;

    const showHeroPopover = hero => {
      const pickedIds = new Set(Object.values(selections).filter(Boolean));
      const admirationActive = hero.id === "swordChild" && pickedIds.has("swordWitch");
      skillPopover?.showHero(hero, dialog, { pinned: false, allowFlipBelow: false, admirationActive });
    };

    const cards = myPool.map(hero => createDraftHeroCard(hero, {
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

    let submitting = false;
    confirmBtn.addEventListener("click", async () => {
      if (!selectedId || submitting) return;
      submitting = true;
      confirmBtn.disabled = true;
      backBtn.disabled = true;
      let aiChoices = null;
      let aiDraftUsed = false;
      if (isDraftAiAvailable()) {
        confirmBtn.textContent = "AI 选将中…";
        try {
          const res = await requestNormalPick({
            mode: "normal",
            teams,
            layoutId: layout.id,
            pools,
            humanSeats: [humanSeat],
          }, session);
          if (res?.choices) {
            aiChoices = res.choices;
            aiDraftUsed = Boolean(res.trained);
          }
        } catch (err) {
          if (err?.name === "Cancelled") return;
          console.warn("[draft-ai] normal-pick fallback to random:", err);
        }
      }
      const heroIds = buildDraftRoster({
        mode: "normal",
        heroes,
        pools,
        teams,
        humanSeats: [humanSeat],
        humanSelections: { [humanSeat]: selectedId },
        aiChoices,
        rng,
      });
      resolve({ heroIds, teams, layoutId: layout.id, layoutShort: layoutText, humanSeat, humanTeam: seatMeta.team, poolSize: actualSize, aiDraftUsed });
    });

    elements.modalBody.append(grid);
    elements.modalActions.append(backBtn, confirmBtn);
    syncBoard();
    openModal();

    return () => {
      skillPopover?.hide(true);
      dialog.classList.remove("board-draft-dialog", "multi-board-draft");
      onBoardPreview?.(null);
      closeModal();
    };
  });
}

// Multi-Control Mode: enter real 6-seat board and switch 3 ally seats inside the central card-picker dialog.
export function chooseMultiDraft({
  session, heroes, poolSize, elements, openModal, closeModal, onBoardPreview, skillPopover, rng = Math.random,
}) {
  return session.wait(resolve => {
    const layout = pickRandomSeatLayout(rng);
    const teams = [...layout.teams];
    const layoutText = layout.short || teams.map(t => t === "red" ? "红" : "蓝").join("");
    const seatMetas = seatMetaForTeams(teams);
    const humanTeam = rng() < 0.5 ? "red" : "blue";
    const humanSeats = teamSeatsForLayout(teams, humanTeam);
    const { poolSize: actualSize, pools } = dealDraftPools(heroes, poolSize, rng);
    const dialog = elements.modal.querySelector(".dialog");
    dialog.classList.add("board-draft-dialog", "multi-board-draft");

    elements.modalTitle.textContent = `选择角色，${humanSeats[0] + 1}位`;
    elements.modalBody.replaceChildren();
    elements.modalActions.replaceChildren();

    const tabsEl = document.createElement("div");
    tabsEl.className = "board-draft-tabs";
    tabsEl.setAttribute("role", "tablist");

    const grid = document.createElement("div");
    grid.className = "board-draft-grid";
    grid.dataset.poolSize = String(actualSize);

    let activeSeat = humanSeats[0];
    const selections = {};

    const backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.className = "ghost";
    backBtn.textContent = "返回";
    backBtn.addEventListener("click", () => resolve(null));

    const randomBtn = document.createElement("button");
    randomBtn.type = "button";
    randomBtn.className = "ghost";
    randomBtn.textContent = "随机选齐";

    const confirmBtn = document.createElement("button");
    confirmBtn.type = "button";
    confirmBtn.className = "primary-action";
    confirmBtn.textContent = "确认阵容 (0/3)";
    confirmBtn.disabled = true;

    const showHeroPopover = hero => {
      const pickedIds = new Set(Object.values(selections).filter(Boolean));
      const admirationActive = hero.id === "swordChild" && pickedIds.has("swordWitch");
      skillPopover?.showHero(hero, dialog, { pinned: false, allowFlipBelow: false, admirationActive });
    };

    function switchSeat(seat) {
      if (!humanSeats.includes(seat)) return;
      activeSeat = seat;
      skillPopover?.hide(true);
      renderPicker();
    }

    function syncBoard() {
      const pickedHeroes = {};
      for (const seat of humanSeats) {
        const hero = pools[seat].find(h => h.id === selections[seat]);
        if (hero) pickedHeroes[seat] = getHeroStaticSkillMeta(hero);
      }
      onBoardPreview?.({
        teams,
        humanId: humanSeats[0],
        focusSeat: activeSeat,
        allySeats: humanSeats,
        pickedHeroes,
        seatMetas,
        onSeatClick: seat => switchSeat(seat),
      });
    }

    function renderPicker() {
      elements.modalTitle.textContent = `选择角色，${activeSeat + 1}位`;
      const doneCount = humanSeats.filter(seat => Boolean(selections[seat])).length;
      confirmBtn.textContent = doneCount === 3 ? "确认阵容并开局" : `确认阵容 (${doneCount}/3)`;
      confirmBtn.disabled = doneCount !== 3;

      tabsEl.replaceChildren();
      for (const seat of humanSeats) {
        const pickedHero = pools[seat].find(h => h.id === selections[seat]) ?? null;
        const tab = document.createElement("button");
        tab.type = "button";
        tab.role = "tab";
        tab.className = `board-draft-tab${seat === activeSeat ? " active" : ""}${pickedHero ? " done" : ""}`;
        tab.dataset.seat = String(seat);
        tab.setAttribute("aria-selected", String(seat === activeSeat));
        tab.innerHTML = `<strong>${seat + 1}位</strong>${pickedHero ? `<small>✓ ${pickedHero.name}</small>` : ""}`;
        tab.addEventListener("click", () => switchSeat(seat));
        tabsEl.append(tab);
      }

      const pool = pools[activeSeat];
      const currentPickedId = selections[activeSeat] ?? null;
      const otherPickedIds = new Set(
        humanSeats.filter(seat => seat !== activeSeat).map(seat => selections[seat]).filter(Boolean),
      );
      grid.replaceChildren();
      const cards = pool.map(hero => {
        const partner = admirationPartner(hero.id);
        const linkBadge = partner && otherPickedIds.has(partner) ? "倾慕" : "";
        return createDraftHeroCard(hero, {
          selected: hero.id === currentPickedId,
          linkBadge,
          onSelect: chosen => {
            selections[activeSeat] = chosen.id;
            renderPicker();
            showHeroPopover(chosen);
          },
          onHover: hovered => skillPopover?.scheduleShow(() => showHeroPopover(hovered), 40),
          onLeave: () => skillPopover?.scheduleHide(160),
        });
      });
      grid.append(...cards);
      syncBoard();
    }

    randomBtn.addEventListener("click", () => {
      let lastHero = null;
      for (const seat of humanSeats) {
        const pool = pools[seat];
        const chosen = pool[Math.floor(rng() * pool.length)];
        selections[seat] = chosen.id;
        lastHero = chosen;
      }
      renderPicker();
      if (lastHero) showHeroPopover(lastHero);
    });

    let submitting = false;
    confirmBtn.addEventListener("click", async () => {
      if (submitting || humanSeats.some(seat => !selections[seat])) return;
      submitting = true;
      confirmBtn.disabled = true;
      backBtn.disabled = true;
      randomBtn.disabled = true;
      let aiChoices = null;
      let aiDraftUsed = false;
      if (isDraftAiAvailable()) {
        confirmBtn.textContent = "AI 协同选将中…";
        try {
          const res = await requestNormalPick({
            mode: "multi",
            teams,
            layoutId: layout.id,
            pools,
            humanSeats,
          }, session);
          if (res?.choices) {
            aiChoices = res.choices;
            aiDraftUsed = Boolean(res.trained);
          }
        } catch (err) {
          if (err?.name === "Cancelled") return;
          console.warn("[draft-ai] multi normal-pick fallback to random:", err);
        }
      }
      const heroIds = buildDraftRoster({
        mode: "multi",
        heroes,
        pools,
        teams,
        humanSeats,
        humanSelections: selections,
        aiChoices,
        rng,
      });
      resolve({ heroIds, teams, layoutId: layout.id, layoutShort: layoutText, humanSeat: humanSeats[0], humanTeam, humanSeats, poolSize: actualSize, aiDraftUsed });
    });

    elements.modalBody.append(tabsEl, grid);
    elements.modalActions.append(backBtn, randomBtn, confirmBtn);
    renderPicker();
    openModal();

    return () => {
      skillPopover?.hide(true);
      dialog.classList.remove("board-draft-dialog", "multi-board-draft");
      onBoardPreview?.(null);
      closeModal();
    };
  });
}

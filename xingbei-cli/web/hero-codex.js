// Hero Codex (图鉴): displays all heroes with portraits, official 1.7.4 skills on click, and current AI win rates.
import { getHeroStaticSkillMeta } from "/web/skill-popover.js";
import { STANDARD_HERO_IDS, getCurrentAiStatsContext, getHeroAiStat } from "/web/ai-hero-stats.js";

export function openHeroCodex({ session, heroes, elements, openModal, closeModal, skillPopover }) {
  return session.wait(resolve => {
    const dialog = elements.modal.querySelector(".dialog");
    dialog.classList.add("lobby-dialog", "codex-dialog");

    const aiCtx = getCurrentAiStatsContext();
    const aiHeroTotal = aiCtx.dataset?.meta?.heroCount ?? 70;
    const aiGames = aiCtx.dataset?.meta?.games ?? 105600;
    let scope = "all"; // all | standard | special
    let sortBy = "winrate"; // winrate | default
    let query = "";
    let selectedHeroId = null;

    const enriched = heroes.map((hero, index) => {
      const meta = getHeroStaticSkillMeta(hero);
      const stat = getHeroAiStat(hero.id);
      const isStandard = STANDARD_HERO_IDS.has(hero.id);
      return {
        hero,
        index,
        name: meta?.name ?? hero.name,
        portraitSrc: meta?.portraitSrc ?? `/assets/character/${hero.id}.jpg`,
        stat,
        isStandard,
      };
    });

    const stdCount = enriched.filter(e => e.isStandard).length;
    const spCount = enriched.length - stdCount;

    elements.modalTitle.textContent = "英雄图鉴";
    elements.modalBody.replaceChildren();
    elements.modalActions.replaceChildren();

    const header = document.createElement("div");
    header.className = "codex-toolbar";

    const aiPill = document.createElement("div");
    aiPill.className = "codex-ai-pill";
    aiPill.innerHTML = `<span class="codex-ai-dot" aria-hidden="true"></span><strong>${aiCtx.modelLabel}</strong><small>${aiHeroTotal} 将 · ${(aiGames / 10000).toFixed(2)} 万局边际胜率</small>`;

    const controls = document.createElement("div");
    controls.className = "codex-controls";

    const scopeGroup = document.createElement("div");
    scopeGroup.className = "codex-pill-group";
    const scopeBtns = [
      ["all", `全部 (${enriched.length})`],
      ["standard", `标准 (${stdCount})`],
      ["special", `特典 (${spCount})`],
    ].map(([id, label]) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `codex-chip${scope === id ? " active" : ""}`;
      b.dataset.scope = id;
      b.textContent = label;
      b.addEventListener("click", () => {
        scope = id;
        for (const btn of scopeBtns) btn.classList.toggle("active", btn.dataset.scope === scope);
        renderGrid();
      });
      return b;
    });
    scopeGroup.append(...scopeBtns);

    const sortGroup = document.createElement("div");
    sortGroup.className = "codex-pill-group";
    const sortBtns = [
      ["winrate", "按胜率"],
      ["default", "默认序"],
    ].map(([id, label]) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `codex-chip${sortBy === id ? " active" : ""}`;
      b.dataset.sort = id;
      b.textContent = label;
      b.addEventListener("click", () => {
        sortBy = id;
        for (const btn of sortBtns) btn.classList.toggle("active", btn.dataset.sort === sortBy);
        renderGrid();
      });
      return b;
    });
    sortGroup.append(...sortBtns);

    const search = document.createElement("input");
    search.type = "search";
    search.className = "codex-search";
    search.placeholder = "搜索英雄名…";
    search.setAttribute("aria-label", "搜索英雄名");
    search.addEventListener("input", () => {
      query = search.value.trim().toLowerCase();
      renderGrid();
    });

    controls.append(scopeGroup, sortGroup, search);
    header.append(aiPill, controls);

    const gridWrap = document.createElement("div");
    gridWrap.className = "codex-grid-wrap";
    const grid = document.createElement("div");
    grid.className = "codex-grid";
    gridWrap.append(grid);
    gridWrap.addEventListener("scroll", () => {
      if (skillPopover?.isOpen()) skillPopover.hide(true);
    }, { passive: true });

    elements.modalBody.append(header, gridWrap);

    const backBtn = document.createElement("button");
    backBtn.type = "button";
    backBtn.className = "primary-action";
    backBtn.textContent = "返回大厅";
    backBtn.addEventListener("click", () => resolve());
    elements.modalActions.append(backBtn);

    function filteredList() {
      const list = enriched.filter(item => {
        if (scope === "standard" && !item.isStandard) return false;
        if (scope === "special" && item.isStandard) return false;
        if (query && !item.name.toLowerCase().includes(query) && !item.hero.id.toLowerCase().includes(query)) return false;
        return true;
      });
      if (sortBy === "winrate") {
        list.sort((a, b) => {
          const ar = a.stat?.rank ?? 9999;
          const br = b.stat?.rank ?? 9999;
          if (ar !== br) return ar - br;
          return a.index - b.index;
        });
      } else {
        list.sort((a, b) => a.index - b.index);
      }
      return list;
    }

    function syncSelectedHighlight() {
      for (const btn of grid.querySelectorAll(".codex-card")) {
        btn.classList.toggle("selected", btn.dataset.heroId === selectedHeroId && skillPopover?.isOpen());
      }
    }

    function renderGrid() {
      skillPopover?.hide(true);
      grid.replaceChildren();
      const items = filteredList();
      if (!items.length) {
        const empty = document.createElement("div");
        empty.className = "codex-empty";
        empty.textContent = "未找到匹配的角色";
        grid.append(empty);
        return;
      }
      for (const item of items) {
        const card = document.createElement("button");
        card.type = "button";
        card.className = "codex-card";
        card.dataset.heroId = item.hero.id;
        card.setAttribute(
          "aria-label",
          `${item.name}，${item.stat ? `当前 AI 胜率 ${item.stat.meanWr.toFixed(1)}%，排名第 ${item.stat.rank}` : "暂无 AI 胜率统计"}`,
        );
        const wrTier = !item.stat ? "wr-none" : item.stat.meanWr >= 53 ? "wr-high" : item.stat.meanWr < 47 ? "wr-low" : "wr-mid";
        const wrText = item.stat ? `${item.stat.meanWr.toFixed(1)}%` : "暂无";
        const rankHtml = item.stat ? `<span class="codex-rank">#${item.stat.rank}</span>` : "";
        card.innerHTML = `
          <span class="codex-avatar-wrap">
            <img class="codex-avatar" src="${item.portraitSrc}" alt="" loading="lazy">
            ${rankHtml}
            <span class="codex-wr ${wrTier}">${wrText}</span>
            <span class="codex-nameplate"><span class="codex-name">${item.name}</span></span>
          </span>
        `;
        card.addEventListener("click", event => {
          event.stopPropagation();
          selectedHeroId = item.hero.id;
          skillPopover?.showHero(item.hero, card, {
            pinned: true,
            allowFlipBelow: true,
            maxHeight: 420,
            subtitle: `${item.isStandard ? "标准角色" : "特典角色"} · ${getHeroStaticSkillMeta(item.hero)?.skills.length ?? 0} 项技能`,
            aiStat: item.stat,
            aiModelLabel: aiCtx.baseLabel,
            aiHeroTotal,
            toggleOnSame: true,
          });
          syncSelectedHighlight();
        });
        grid.append(card);
      }
    }

    const onKeyDown = event => {
      if (event.key !== "Escape") return;
      if (skillPopover?.isOpen()) {
        event.stopImmediatePropagation();
        skillPopover.hide(true);
        syncSelectedHighlight();
        return;
      }
      event.stopImmediatePropagation();
      resolve();
    };
    const onDocPointerDown = () => queueMicrotask(syncSelectedHighlight);
    window.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onDocPointerDown);

    renderGrid();
    openModal();

    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onDocPointerDown);
      skillPopover?.hide(true);
      dialog.classList.remove("lobby-dialog", "codex-dialog");
      closeModal();
    };
  });
}

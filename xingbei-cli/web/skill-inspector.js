// Lightweight read-only skill reference drawer for all 6 seats on the board.
import { getHeroFootnotesHtml, getHeroSkillEntries } from "/web/skill-catalog.js";

export function createSkillInspector(container) {
  const panel = document.createElement("aside");
  panel.id = "skill-inspector";
  panel.className = "skill-inspector";
  panel.hidden = true;
  panel.setAttribute("aria-label", "角色技能速查");
  panel.innerHTML = `
    <div class="inspector-header">
      <span>角色技能速查</span>
      <button type="button" class="inspector-close" aria-label="关闭技能速查">关闭</button>
    </div>
    <div class="inspector-tabs" role="tablist"></div>
    <div class="inspector-body"></div>
  `;
  container.append(panel);

  const tabsEl = panel.querySelector(".inspector-tabs");
  const bodyEl = panel.querySelector(".inspector-body");
  let selectedSeat = 0;
  let lastGame = null;
  let lastHumanId = 0;

  function renderInspector() {
    if (panel.hidden || !lastGame) return;
    const legal = new Set((lastGame.legalSkillActions?.(lastHumanId) ?? []).map(entry => entry.skillId));
    tabsEl.replaceChildren();
    for (const player of lastGame.players) {
      const tab = document.createElement("button");
      tab.type = "button";
      tab.role = "tab";
      tab.className = `inspector-tab${player.id === selectedSeat ? " active" : ""}`;
      tab.dataset.team = player.team;
      tab.setAttribute("aria-selected", String(player.id === selectedSeat));
      tab.textContent = `${player.name}·${player.hero.name}`;
      tab.addEventListener("click", () => { selectedSeat = player.id; renderInspector(); });
      tabsEl.append(tab);
    }
    const target = lastGame.player(selectedSeat) ?? lastGame.player(lastHumanId);
    const entries = typeof target?.getSkills === "function"
      ? getHeroSkillEntries(lastGame, target, target.id === lastHumanId ? legal : new Set())
      : [];
    bodyEl.replaceChildren();
    const meta = document.createElement("div");
    meta.className = "inspector-hero-meta";
    meta.textContent = `${target.name}（${target.team === "red" ? "红方" : "蓝方"}）· ${target.hero.name} · 治疗 ${target.healing}/${lastGame.getHealingLimit(target.id)} · 能量 ${target.energy.gem}宝 ${target.energy.crystal}晶`;
    bodyEl.append(meta);

    if (!entries.length) {
      const empty = document.createElement("p");
      empty.className = "inspector-empty";
      empty.textContent = "该角色当前没有已启用的专属技能。";
      bodyEl.append(empty);
      return;
    }

    for (const entry of entries) {
      const item = document.createElement("article");
      const extraCls = [
        entry.legalNow ? "is-legal" : "",
        entry.admirationGrant ? "is-admiration-grant" : "",
        entry.admirationDimmed ? "is-admiration-dimmed" : "",
      ].filter(Boolean).join(" ");
      item.className = `inspector-skill${extraCls ? ` ${extraCls}` : ""}`;
      const badges = [
        entry.admirationGrant ? `<span class="skill-badge admiration">倾慕</span>` : "",
        `<span class="skill-badge kind-${entry.kind}">${entry.kindLabel}</span>`,
        entry.timingText ? `<span class="skill-badge timing">${entry.timingText}</span>` : "",
        entry.energy ? `<span class="skill-badge cost">${entry.energy === "gem" ? "1宝石" : "1水晶"}</span>` : "",
        entry.healingCost ? `<span class="skill-badge cost">${entry.healingCost}治疗</span>` : "",
        entry.legalNow ? `<span class="skill-badge ready">当前可用</span>` : "",
      ].filter(Boolean).join("");
      item.innerHTML = `<div class="inspector-skill-head"><strong>${entry.name}</strong><span class="inspector-badges">${badges}</span></div><p class="inspector-skill-desc">${entry.summaryHtml || entry.summary}</p>`;
      bodyEl.append(item);
    }

    const footnotes = getHeroFootnotesHtml(target.hero.id);
    if (footnotes.length) {
      const foot = document.createElement("div");
      foot.className = "skill-popover-footnotes";
      for (const noteHtml of footnotes) {
        const line = document.createElement("div");
        line.className = "skill-popover-footnote";
        line.innerHTML = noteHtml;
        foot.append(line);
      }
      bodyEl.append(foot);
    }
  }

  function setOpen(open, seat = null) {
    if (seat != null) selectedSeat = seat;
    panel.hidden = !open;
    const toggle = document.querySelector("#toggle-skills");
    if (toggle) toggle.setAttribute("aria-expanded", String(open));
    if (open) renderInspector();
  }

  panel.querySelector(".inspector-close").addEventListener("click", () => setOpen(false));

  return {
    update(game, humanId) {
      lastGame = game;
      lastHumanId = humanId;
      if (!panel.hidden) renderInspector();
    },
    toggle(seat = null) {
      setOpen(panel.hidden || (seat != null && seat !== selectedSeat), seat ?? lastHumanId);
    },
    close() { setOpen(false); },
    isOpen() { return !panel.hidden; },
  };
}

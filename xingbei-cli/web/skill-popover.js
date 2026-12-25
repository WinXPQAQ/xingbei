// Floating hero skill popover anchored above the target portrait or draft dialog.
import { createHero } from "/src/hero.js";
import {
  getHeroFootnotesHtml,
  getHeroSkillEntries,
  getSkillSummaryHtml,
  isInternalSkill,
  SWORD_CHILD_ADMIRATION_SKILLS,
  SWORD_CHILD_LOCKED_ON_ADMIRATION,
  sortSwordChildSkills,
} from "/web/skill-catalog.js";

const staticHeroCache = new Map();

export function getHeroStaticSkillMeta(hero, { admirationActive = false } = {}) {
  if (!hero) return null;
  const isSwordChild = hero.id === "swordChild";
  const admiresWitch = isSwordChild && Boolean(admirationActive);
  const cacheKey = admiresWitch ? `${hero.id}:admiration` : hero.id;
  if (staticHeroCache.has(cacheKey)) return staticHeroCache.get(cacheKey);
  const instance = createHero(hero.id);
  const portraitSrc = instance.portrait === "none" ? "/theme/cardback.png" : `/assets/character/${instance.portrait}.jpg`;
  const rawSkills = (instance.skills ?? [])
    .filter(skill => skill && typeof skill === "object" && skill.name && !skill.internal && !isInternalSkill(skill))
    .filter(skill => !(isSwordChild && !admiresWitch && SWORD_CHILD_ADMIRATION_SKILLS.has(skill.id)))
    .map(skill => ({
      id: skill.id,
      name: skill.name,
      summaryHtml: getSkillSummaryHtml(hero.id, skill.id) || "详见局内技能面板",
      legalNow: false,
      admirationGrant: admiresWitch && SWORD_CHILD_ADMIRATION_SKILLS.has(skill.id),
      admirationDimmed: admiresWitch && SWORD_CHILD_LOCKED_ON_ADMIRATION.has(skill.id),
    }));
  const skills = admiresWitch ? sortSwordChildSkills(rawSkills) : rawSkills;
  const info = { id: hero.id, name: hero.name ?? instance.name, portraitSrc, skills, footnotes: getHeroFootnotesHtml(hero.id) };
  staticHeroCache.set(cacheKey, info);
  return info;
}

export function createSkillPopover(stage) {
  const panel = document.createElement("aside");
  panel.id = "skill-popover";
  panel.className = "skill-popover";
  panel.hidden = true;
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "角色技能详情");
  stage.append(panel);

  let pinned = false;
  let activeKey = null;
  let activeAnchor = null;
  let activeMaxHeight = 256;
  let activeAllowFlipBelow = true;
  let showTimer = null;
  let hideTimer = null;
  let pointerInside = false;

  function clearTimers() {
    clearTimeout(showTimer);
    clearTimeout(hideTimer);
    showTimer = null;
    hideTimer = null;
  }

  function hide(force = false) {
    clearTimers();
    if (!force && pinned) return;
    pinned = false;
    activeKey = null;
    activeAnchor = null;
    panel.hidden = true;
    delete panel.dataset.placement;
    delete panel.dataset.pinned;
  }

  function scheduleHide(delayMs = 150) {
    clearTimeout(showTimer);
    showTimer = null;
    if (pinned) return;
    clearTimeout(hideTimer);
    hideTimer = setTimeout(() => {
      if (!pointerInside && !pinned) hide(true);
    }, delayMs);
  }

  function scheduleShow(fn, delayMs = 110) {
    clearTimeout(hideTimer);
    hideTimer = null;
    clearTimeout(showTimer);
    if (delayMs <= 0) { fn(); return; }
    showTimer = setTimeout(() => {
      showTimer = null;
      fn();
    }, delayMs);
  }

  function positionToAnchor(anchorEl, { allowFlipBelow = true, maxHeight = 256 } = {}) {
    if (!anchorEl || !anchorEl.isConnected) return;
    const stageRect = stage.getBoundingClientRect();
    const stageW = stage.offsetWidth || stageRect.width || 1280;
    const stageH = stage.offsetHeight || stageRect.height || 720;
    const scaleX = stageW ? stageRect.width / stageW : 1;
    const scaleY = stageH ? stageRect.height / stageH : 1;
    const rect = anchorEl.getBoundingClientRect();
    const relLeft = (rect.left - stageRect.left) / (scaleX || 1);
    const relRight = (rect.right - stageRect.left) / (scaleX || 1);
    const relTop = (rect.top - stageRect.top) / (scaleY || 1);
    const relBottom = (rect.bottom - stageRect.top) / (scaleY || 1);
    const centerX = (relLeft + relRight) / 2;

    const gap = 10;
    const margin = 12;
    const effectiveMax = stageH >= 1100 ? Math.max(maxHeight, Math.min(540, Math.floor(stageH * 0.42))) : maxHeight;
    const capH = Math.max(160, Math.min(effectiveMax, stageH - margin * 2));
    const maxAbove = Math.max(120, Math.min(capH, relTop - gap - margin));
    panel.style.maxHeight = allowFlipBelow ? `${Math.round(capH)}px` : `${Math.round(maxAbove)}px`;
    panel.style.left = "0px";
    panel.style.top = "0px";
    panel.hidden = false;

    const popW = panel.offsetWidth;
    const popH = panel.offsetHeight;
    let placement = "above";
    let top = relTop - popH - gap;

    if (allowFlipBelow && top < margin) {
      const belowTop = relBottom + gap;
      if (belowTop + popH <= stageH - margin || (stageH - relBottom) > relTop) {
        placement = "below";
        top = Math.min(stageH - popH - margin, belowTop);
      } else {
        top = margin;
      }
    } else {
      top = Math.max(margin, Math.min(stageH - popH - margin, top));
    }

    const left = Math.max(margin, Math.min(stageW - popW - margin, centerX - popW / 2));
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
    panel.dataset.placement = placement;
  }

  function renderAiStatsStrip(aiStat, aiModelLabel, aiHeroTotal) {
    const box = document.createElement("div");
    box.className = "skill-popover-ai";
    if (!aiStat) {
      box.innerHTML = `<div class="skill-popover-ai-summary"><span class="ai-stat-label">${aiModelLabel || "当前 AI"} 胜率</span><span class="ai-wr-pill wr-none">暂无统计</span><span class="ai-stat-note">未纳入当前模型 ${aiHeroTotal || 70} 将训练集</span></div>`;
      return box;
    }
    const tier = aiStat.meanWr >= 53 ? "wr-high" : aiStat.meanWr < 47 ? "wr-low" : "wr-mid";
    const seatMeta = [
      ["red1", "红1", "red"],
      ["blue1", "蓝1", "blue"],
      ["blue2", "蓝2", "blue"],
      ["red2", "红2", "red"],
      ["red3", "红3", "red"],
      ["blue3", "蓝3", "blue"],
    ];
    const seatValues = seatMeta.map(([k]) => aiStat.seats?.[k] ?? 0);
    const maxSeatWr = Math.max(...seatValues);
    const seatsHtml = seatMeta.map(([key, label, team]) => {
      const val = aiStat.seats?.[key];
      if (val == null) return "";
      const isBest = val === maxSeatWr;
      return `<span class="ai-seat-chip team-${team}${isBest ? " is-best" : ""}"><em>${label}</em>${val.toFixed(1)}%</span>`;
    }).join("");
    box.innerHTML = `
      <div class="skill-popover-ai-summary">
        <span class="ai-stat-label">${aiModelLabel || "当前 AI"} 胜率</span>
        <strong class="ai-wr-pill ${tier}">${aiStat.meanWr.toFixed(1)}%</strong>
        <span class="ai-rank-chip">#${aiStat.rank} / ${aiHeroTotal || 70}</span>
        <span class="ai-stat-note">最佳 ${aiStat.bestSeat} · 最弱 ${aiStat.worstSeat}</span>
      </div>
      <div class="skill-popover-ai-seats">${seatsHtml}</div>
    `;
    return box;
  }

  function renderContent({ name, portraitSrc, metaText, skills, footnotes = [], showClose, aiStat, aiModelLabel, aiHeroTotal }) {
    panel.replaceChildren();
    const head = document.createElement("div");
    head.className = "skill-popover-head";

    const identity = document.createElement("span");
    identity.className = "skill-popover-id";
    const img = document.createElement("img");
    img.className = "skill-popover-thumb";
    img.src = portraitSrc;
    img.alt = "";
    const titleWrap = document.createElement("span");
    const strong = document.createElement("strong");
    strong.textContent = name;
    titleWrap.append(strong);
    if (metaText) {
      const meta = document.createElement("div");
      meta.className = "skill-popover-meta";
      meta.textContent = metaText;
      titleWrap.append(meta);
    }
    identity.append(img, titleWrap);
    head.append(identity);

    if (showClose) {
      const closeBtn = document.createElement("button");
      closeBtn.type = "button";
      closeBtn.className = "skill-popover-close ghost";
      closeBtn.textContent = "×";
      closeBtn.setAttribute("aria-label", "关闭技能说明");
      closeBtn.addEventListener("click", event => {
        event.stopPropagation();
        hide(true);
      });
      head.append(closeBtn);
    }

    const list = document.createElement("div");
    list.className = "skill-popover-list";
    if (!skills.length) {
      const empty = document.createElement("div");
      empty.className = "skill-popover-meta";
      empty.textContent = "该角色当前没有已启用的专属技能。";
      list.append(empty);
    } else {
      for (const skill of skills) {
        const row = document.createElement("div");
        const extraCls = [
          skill.legalNow ? "is-legal" : "",
          skill.admirationGrant ? "is-admiration-grant" : "",
          skill.admirationDimmed ? "is-admiration-dimmed" : "",
        ].filter(Boolean).join(" ");
        row.className = `skill-popover-item${extraCls ? ` ${extraCls}` : ""}`;
        const label = document.createElement("b");
        label.textContent = skill.name;
        const desc = document.createElement("span");
        desc.innerHTML = skill.summaryHtml || skill.summary || "详见局内技能面板";
        if (skill.admirationGrant) {
          const labelWrap = document.createElement("span");
          labelWrap.className = "skill-popover-label";
          const tag = document.createElement("em");
          tag.className = "skill-origin-tag";
          tag.textContent = "倾慕";
          labelWrap.append(label, tag);
          row.append(labelWrap, desc);
        } else {
          row.append(label, desc);
        }
        list.append(row);
      }
    }

    panel.append(head);
    if (aiStat !== undefined) panel.append(renderAiStatsStrip(aiStat, aiModelLabel, aiHeroTotal));
    panel.append(list);
    if (footnotes.length) {
      const foot = document.createElement("div");
      foot.className = "skill-popover-footnotes";
      for (const noteHtml of footnotes) {
        const line = document.createElement("div");
        line.className = "skill-popover-footnote";
        line.innerHTML = noteHtml;
        foot.append(line);
      }
      panel.append(foot);
    }
  }

  function showHero(hero, anchorEl, {
    pinned: nextPinned = false,
    subtitle = "",
    allowFlipBelow = false,
    maxHeight = 256,
    aiStat = undefined,
    aiModelLabel = "",
    aiHeroTotal = 70,
    toggleOnSame = false,
    admirationActive = false,
  } = {}) {
    if (!hero || !anchorEl) return;
    if (!nextPinned && pinned) return;
    clearTimers();
    const meta = getHeroStaticSkillMeta(hero, { admirationActive });
    if (!meta) return;
    const key = `hero:${meta.id}:${admirationActive ? "admiration" : "base"}`;
    if (toggleOnSame && nextPinned && pinned && activeKey === key) {
      hide(true);
      return;
    }
    pinned = Boolean(nextPinned);
    activeKey = key;
    activeAnchor = anchorEl;
    activeMaxHeight = maxHeight;
    activeAllowFlipBelow = allowFlipBelow;
    panel.dataset.pinned = String(pinned);
    renderContent({
      name: meta.name,
      portraitSrc: meta.portraitSrc,
      metaText: subtitle || `${meta.skills.length} 项技能`,
      skills: meta.skills,
      footnotes: meta.footnotes,
      showClose: pinned,
      aiStat,
      aiModelLabel,
      aiHeroTotal,
    });
    positionToAnchor(anchorEl, { allowFlipBelow, maxHeight });
  }

  function showPlayer(game, playerId, anchorEl, { pinned: nextPinned = false, legalSkillIds = new Set(), allowFlipBelow = true } = {}) {
    if (!game || !anchorEl) return;
    if (!nextPinned && pinned) return;
    clearTimers();
    const player = game.player(playerId);
    if (!player) return;
    const key = `player:${player.id}`;
    if (nextPinned && pinned && activeKey === key) {
      hide(true);
      return;
    }
    const entries = getHeroSkillEntries(game, player, legalSkillIds);
    const portraitSrc = player.hero.portrait === "none" ? "/theme/cardback.png" : `/assets/character/${player.hero.portrait}.jpg`;
    const teamText = player.team === "red" ? "红方" : "蓝方";
    const energyText = (player.energy.gem || player.energy.crystal)
      ? ` · ${player.energy.gem}宝${player.energy.crystal}晶`
      : "";
    pinned = Boolean(nextPinned);
    activeKey = key;
    activeAnchor = anchorEl;
    activeMaxHeight = 256;
    activeAllowFlipBelow = allowFlipBelow;
    panel.dataset.pinned = String(pinned);
    renderContent({
      name: player.hero.name,
      portraitSrc,
      metaText: `${player.name}（${teamText}）· 治疗 ${player.healing}/${game.getHealingLimit?.(player.id) ?? player.healingLimit ?? 2}${energyText}`,
      skills: entries,
      footnotes: getHeroFootnotesHtml(player.hero.id),
      showClose: pinned,
    });
    positionToAnchor(anchorEl, { allowFlipBelow });
  }

  panel.addEventListener("pointerenter", () => {
    pointerInside = true;
    clearTimeout(hideTimer);
    hideTimer = null;
  });
  panel.addEventListener("pointerleave", () => {
    pointerInside = false;
    if (!pinned) scheduleHide(120);
  });

  document.addEventListener("pointerdown", event => {
    if (panel.hidden) return;
    if (panel.contains(event.target)) return;
    if (activeAnchor && activeAnchor.contains(event.target)) return;
    hide(true);
  });

  return {
    el: panel,
    showHero,
    showPlayer,
    hide,
    scheduleShow,
    scheduleHide,
    cancelSchedule: clearTimers,
    isOpen: () => !panel.hidden,
    isPinned: () => pinned,
    reposition: () => {
      if (!panel.hidden && activeAnchor) {
        positionToAnchor(activeAnchor, { allowFlipBelow: activeAllowFlipBelow, maxHeight: activeMaxHeight });
      }
    },
  };
}

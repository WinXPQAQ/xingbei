// Top-layer floating popover for inspecting covered cards & Holy Adjudicator's dual scales.
// Mounted directly on #window (above .players / .center-hint / .zhanJi / #hand / .skill-popover)
// so clicking any player's covered tray is never occluded by neighboring UI.
import { CARD_NAMES, ELEMENT_NAMES, FATE_NAMES } from "/src/cards.js";
import { cardLabel } from "/web/render.js";

const COVERED_PILE_LABELS = {
  ranger: "子弹", curseTalisman: "妖力", orchestraLeader: "音符", holyAdjudicator: "神之天平",
  lawgiver: "宝珠牌", cardinal: "宝珠牌", chronicler: "遗迹", heretic: "预言",
  elderPriest: "梦兆", headMaid: "影", barrierMaster: "结界", mystic: "言灵",
  butterflyDancer: "茧", starfallWitch: "卢恩", witchHunter: "魔力瓶", elfArcher: "祝福",
  moonGoddess: "暗月", swordEmperor: "剑魂", talismanMaster: "妖力", magicArcher: "充能",
};

function escapeHtml(text) {
  return String(text ?? "").replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[ch]));
}

function renderCardTile(card, { game, player, showFace, fallbackLabel }) {
  if (!showFace) {
    const safeLabel = escapeHtml(fallbackLabel);
    return `<span class="covered-card is-hidden" title="${safeLabel}"><img src="/theme/cardback.png" alt="${safeLabel}"></span>`;
  }
  const traits = typeof card.getTraits === "function"
    ? card.getTraits({ game, playerId: player.id })
    : { elements: card.elements ?? [], fates: card.fates ?? [] };
  const elements = traits.elements ?? [];
  const fates = traits.fates ?? [];
  const primaryElem = elements[0] ?? "";
  const elemText = elements.map(e => ELEMENT_NAMES[e] ?? "").join("/");
  const fateText = fates.map(f => FATE_NAMES[f] ?? "").join("/");
  const badgeText = `${elemText}${fateText}`;
  const cardName = CARD_NAMES[card.name] ?? card.name;
  const desc = typeof card.getTraits === "function" ? cardLabel(card, { game, playerId: player.id }) : cardName;
  const isSpell = card.type === "spell";
  return `<span class="covered-card is-face${isSpell ? " is-spell" : ""}" data-element="${escapeHtml(primaryElem)}" title="${escapeHtml(desc)}"><img src="/assets/card/${encodeURIComponent(card.name)}.png" alt="${escapeHtml(desc)}">${badgeText ? `<span class="covered-card-badge" data-element="${escapeHtml(primaryElem)}">${escapeHtml(badgeText)}</span>` : ""}${isSpell ? `<span class="covered-card-name">${escapeHtml(cardName)}</span>` : ""}</span>`;
}

function renderScalePan(side, cards, { game, player, showFaceFor }) {
  const isLeft = side === "leftScale";
  const title = isLeft ? "左盘 · 罪灭" : "右盘 · 善愈";
  const icon = isLeft ? "/assets/card/leftScale.png" : "/assets/card/rightScale.png";
  const elemSet = new Set();
  for (const card of cards) {
    if (!showFaceFor(card)) continue;
    const traits = typeof card.getTraits === "function"
      ? card.getTraits({ game, playerId: player.id })
      : { elements: card.elements ?? [] };
    for (const e of traits.elements ?? []) elemSet.add(e);
  }
  const elemList = [...elemSet];
  const elemChip = elemList.length
    ? `<span class="scales-pan-elem" data-element="${escapeHtml(elemList[0])}">${escapeHtml(elemList.map(e => ELEMENT_NAMES[e] ?? e).join("/"))}系</span>`
    : "";
  const body = cards.length
    ? `<div class="covered-cards-grid is-scale-grid">${cards.map(card => renderCardTile(card, {
      game, player, showFace: showFaceFor(card), fallbackLabel: isLeft ? "天平·左" : "天平·右",
    })).join("")}</div>`
    : `<div class="scales-pan-empty">空置</div>`;
  return `<section class="scales-pan ${isLeft ? "is-left" : "is-right"}" aria-label="${title}"><header class="scales-pan-head"><img class="scales-pan-icon" src="${icon}" alt=""><strong>${title}</strong>${elemChip}<span class="scales-pan-count">${cards.length}/3</span></header>${body}</section>`;
}

export function createCoveredPopover(stage) {
  const panel = document.createElement("aside");
  panel.id = "covered-popover";
  panel.className = "covered-popover";
  panel.hidden = true;
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "盖牌详情");
  stage.append(panel);

  let activePid = null;
  let activeAnchor = null;
  let onChange = null;

  function hide() {
    if (activePid === null && panel.hidden) return;
    activePid = null;
    activeAnchor = null;
    panel.hidden = true;
    panel.replaceChildren();
    delete panel.dataset.placement;
    delete panel.dataset.kind;
    onChange?.(null);
  }

  function positionToAnchor(anchorEl) {
    const anchor = anchorEl?.isConnected
      ? anchorEl
      : (activePid != null ? stage.querySelector(`.covered-tray[data-player-id="${activePid}"]`) : null);
    if (!anchor) return;
    activeAnchor = anchor;
    const stageRect = stage.getBoundingClientRect();
    const stageW = stage.offsetWidth || stageRect.width || 1280;
    const stageH = stage.offsetHeight || stageRect.height || 720;
    const scaleX = stageW ? stageRect.width / stageW : 1;
    const scaleY = stageH ? stageRect.height / stageH : 1;
    const rect = anchor.getBoundingClientRect();
    const relLeft = (rect.left - stageRect.left) / (scaleX || 1);
    const relRight = (rect.right - stageRect.left) / (scaleX || 1);
    const relTop = (rect.top - stageRect.top) / (scaleY || 1);
    const relBottom = (rect.bottom - stageRect.top) / (scaleY || 1);
    const centerX = (relLeft + relRight) / 2;

    const gap = 8;
    const margin = 12;
    panel.style.left = "0px";
    panel.style.top = "0px";
    panel.hidden = false;

    const popW = panel.offsetWidth;
    const popH = panel.offsetHeight;
    const preferAbove = anchor.closest(".player")?.dataset.position === "0";
    let placement = preferAbove ? "above" : "below";
    let top = preferAbove ? relTop - popH - gap : relBottom + gap;

    if (preferAbove && top < margin && relBottom + gap + popH <= stageH - margin) {
      placement = "below";
      top = relBottom + gap;
    } else if (!preferAbove && top + popH > stageH - margin && relTop - gap - popH >= margin) {
      placement = "above";
      top = relTop - popH - gap;
    }
    top = Math.max(margin, Math.min(stageH - popH - margin, top));
    const left = Math.max(margin, Math.min(stageW - popW - margin, centerX - popW / 2));
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
    panel.dataset.placement = placement;
  }

  function renderContent(game, player, { humanId, revealAll, seatReveal }) {
    const covered = player.covered ?? [];
    if (!covered.length) { hide(); return false; }
    const isOwnerView = revealAll || seatReveal || player.id === humanId;
    const showFaceFor = card => revealAll || card.coveredVisibility === "public" || (isOwnerView && card.coveredVisibility !== "concealed");
    const hasScales = player.hero?.id === "holyAdjudicator"
      || covered.some(c => c.location?.pile === "leftScale" || c.location?.pile === "rightScale");

    const closeBtnHtml = `<button type="button" class="covered-popover-close" aria-label="关闭盖牌详情">×</button>`;

    if (hasScales) {
      const leftCards = covered.filter(c => c.location?.pile === "leftScale");
      const rightCards = covered.filter(c => c.location?.pile === "rightScale");
      const otherCards = covered.filter(c => c.location?.pile !== "leftScale" && c.location?.pile !== "rightScale");
      const diff = leftCards.length - rightCards.length;
      const judgmentReady = leftCards.length === 3 && rightCards.length === 3;
      const tilting = Math.abs(diff) > 1;
      const statusText = judgmentReady
        ? "神之审判就绪 · 3:3"
        : tilting
          ? `${diff > 0 ? "向左倾倒" : "向右倾倒"} · ${leftCards.length}:${rightCards.length}`
          : `左 ${leftCards.length} : ${rightCards.length} 右`;
      const statusClass = judgmentReady ? "is-judgment" : tilting ? "is-tilting" : "is-even";
      const otherSection = otherCards.length
        ? `<div class="scales-other-row"><span class="scales-other-label">其他盖牌（${otherCards.length}）</span><div class="covered-cards-grid">${otherCards.map(c => renderCardTile(c, { game, player, showFace: showFaceFor(c), fallbackLabel: "盖牌" })).join("")}</div></div>`
        : "";
      panel.dataset.kind = "scales";
      panel.innerHTML = `<header class="covered-popover-head"><div class="covered-popover-title"><strong>${escapeHtml(player.name)} · 神之天平</strong><span class="scales-status-pill ${statusClass}">${escapeHtml(statusText)}</span></div>${closeBtnHtml}</header><div class="scales-popover-columns">${renderScalePan("leftScale", leftCards, { game, player, showFaceFor })}${renderScalePan("rightScale", rightCards, { game, player, showFaceFor })}</div>${otherSection}<p class="scales-popover-note">左盘≥2张放牌造成1攻击伤害 · 右盘≥2张清空+1治疗 · 两侧差&gt;1触发天平倾倒</p>`;
    } else {
      const label = COVERED_PILE_LABELS[player.hero?.id] ?? "盖牌";
      const cardsHtml = covered.map(card => renderCardTile(card, {
        game, player, showFace: showFaceFor(card), fallbackLabel: label,
      })).join("");
      panel.dataset.kind = "standard";
      panel.innerHTML = `<header class="covered-popover-head"><div class="covered-popover-title"><strong>${escapeHtml(player.name)} · ${escapeHtml(label)}</strong><span class="covered-popover-count">${covered.length} 张</span></div>${closeBtnHtml}</header><div class="covered-cards-grid">${cardsHtml}</div>`;
    }

    panel.querySelector(".covered-popover-close")?.addEventListener("click", event => {
      event.stopPropagation();
      hide();
    });
    return true;
  }

  function show(game, playerId, anchorEl, viewOpts) {
    const player = game?.player?.(playerId);
    if (!player || !(player.covered?.length)) { hide(); return; }
    activePid = playerId;
    activeAnchor = anchorEl ?? stage.querySelector(`.covered-tray[data-player-id="${playerId}"]`);
    if (renderContent(game, player, viewOpts)) {
      positionToAnchor(activeAnchor);
      onChange?.(activePid);
    }
  }

  function toggle(game, playerId, anchorEl, viewOpts) {
    if (activePid === playerId && !panel.hidden) {
      hide();
      return;
    }
    show(game, playerId, anchorEl, viewOpts);
  }

  function refresh(game, { humanId, revealAll, seatRevealFor }) {
    if (activePid === null || panel.hidden) return;
    const player = game?.player?.(activePid);
    if (!player || !(player.covered?.length)) { hide(); return; }
    const seatReveal = typeof seatRevealFor === "function" ? Boolean(seatRevealFor(player)) : Boolean(revealAll);
    if (renderContent(game, player, { humanId, revealAll, seatReveal })) {
      positionToAnchor(null);
    }
  }

  function reposition() {
    if (activePid !== null && !panel.hidden) positionToAnchor(null);
  }

  panel.addEventListener("pointerdown", event => event.stopPropagation());
  panel.addEventListener("click", event => event.stopPropagation());
  document.addEventListener("pointerdown", event => {
    if (panel.hidden) return;
    if (panel.contains(event.target)) return;
    if (event.target.closest?.(".covered-tray")) return;
    hide();
  });

  return {
    show,
    toggle,
    refresh,
    hide,
    reposition,
    isOpen: () => !panel.hidden && activePid !== null,
    activePlayerId: () => (panel.hidden ? null : activePid),
    setOnChange(fn) { onChange = fn; },
  };
}

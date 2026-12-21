// Parallel horizontal card tray mounted directly above #hand inside #arena.
// Serves three unified purposes with identical card feel to #hand:
//   1. "inspect"        -> viewing the local player's own covered cards (incl. Holy Adjudicator scales);
//   2. "selectCovered"  -> single/multi covered-card selection for all hero skills (replaces modal popups & 1-by-1 loops);
//   3. "overflow"       -> staging tray for overflow discard (爆牌) with click pop-up/pop-back & two-way drag.
import { CARD_NAMES, ELEMENT_NAMES, FATE_NAMES } from "../src/cards.js";
import { cardContents, cardLabel } from "./render.js";
import { applyCardOrder } from "./hand-drag.js";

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

export function layoutTrayCards(container) {
  const cards = [...container.querySelectorAll(":scope > .card")];
  const viewport = container.parentElement;
  if (!viewport) return;
  const width = viewport.clientWidth || 520;
  const spacing = cards.length <= 1 ? 112 : Math.max(32, Math.min(112, (width - 120) / (cards.length - 1)));
  container.style.width = `${cards.length ? spacing * (cards.length - 1) + 114 : 0}px`;
  viewport.classList.toggle("scrollh", cards.length > 1 && spacing === 32);
  const offset = Math.max(0, 100 - spacing);
  const folded = offset > 32;
  for (const [index, card] of cards.entries()) {
    card.style.setProperty("--card-x", `${index * spacing}px`);
    const isFolded = folded && index !== cards.length - 1;
    card.classList.toggle("is-folded", isFolded);
    const info = card.querySelector(".info");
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

export function createUpperCardTray(arena, { getCoveredOrder, onCloseInspect } = {}) {
  const el = document.createElement("section");
  el.id = "upper-card-tray";
  el.className = "upper-card-tray";
  el.hidden = true;
  el.setAttribute("role", "region");
  el.setAttribute("aria-label", "盖牌与暂存区");
  el.innerHTML = `
    <div class="tray-header">
      <div class="tray-title-group">
        <strong class="tray-title"></strong>
        <span class="tray-badge" hidden></span>
        <span class="tray-sub" hidden></span>
      </div>
      <div class="tray-actions"></div>
    </div>
    <div class="tray-confirm-banner" hidden role="status"></div>
    <div class="tray-viewport">
      <div class="tray-cards"></div>
      <div class="tray-empty-hint" hidden></div>
    </div>
  `;
  arena.append(el);

  const titleEl = el.querySelector(".tray-title");
  const badgeEl = el.querySelector(".tray-badge");
  const subEl = el.querySelector(".tray-sub");
  const actionsEl = el.querySelector(".tray-actions");
  const confirmBannerEl = el.querySelector(".tray-confirm-banner");
  const viewportEl = el.querySelector(".tray-viewport");
  const cardsEl = el.querySelector(".tray-cards");
  const emptyHintEl = el.querySelector(".tray-empty-hint");

  let mode = null; // null | "inspect" | "selectCovered" | "overflow"
  let inspectPlayerId = null;
  let leaveTimer = null;
  let currentSelectCleanup = null;
  let currentOverflowCleanup = null;

  function isMotionOff() {
    return arena.dataset.motion === "off" || matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  function showAnimated() {
    clearTimeout(leaveTimer);
    leaveTimer = null;
    const wasHidden = el.hidden;
    el.classList.remove("is-leaving");
    el.hidden = false;
    if (wasHidden && !isMotionOff()) {
      el.classList.remove("is-open");
      el.classList.add("is-entering");
      void el.offsetWidth;
      el.classList.add("is-open");
      el.classList.remove("is-entering");
    } else {
      el.classList.remove("is-entering");
      el.classList.add("is-open");
    }
  }

  function hideAnimated(immediate = false) {
    clearTimeout(leaveTimer);
    leaveTimer = null;
    if (el.hidden) return;
    if (immediate || isMotionOff()) {
      el.hidden = true;
      el.classList.remove("is-open", "is-entering", "is-leaving");
      cardsEl.replaceChildren();
      actionsEl.replaceChildren();
      confirmBannerEl.hidden = true;
      return;
    }
    el.classList.remove("is-open", "is-entering");
    el.classList.add("is-leaving");
    leaveTimer = setTimeout(() => {
      leaveTimer = null;
      if (!mode) {
        el.hidden = true;
        el.classList.remove("is-leaving");
        cardsEl.replaceChildren();
        actionsEl.replaceChildren();
        confirmBannerEl.hidden = true;
      }
    }, 170);
  }

  function closeInspect(immediate = false) {
    if (mode !== "inspect") return;
    mode = null;
    inspectPlayerId = null;
    delete el.dataset.mode;
    hideAnimated(immediate);
    onCloseInspect?.();
  }

  function makeCardButton(card, {
    game,
    playerId,
    showFace = true,
    selected = false,
    disabled = false,
    orderBadge = null,
    pileTag = "",
    onClick = null,
  }) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.dataset.cardId = card.id;
    const context = { game, playerId, purpose: "covered" };
    if (!showFace) {
      btn.className = `card tray-card is-hidden-card${selected ? " selected" : ""}${disabled ? " unusable" : ""}`;
      btn.innerHTML = `<img class="image" src="/theme/cardback.png" alt="暗置盖牌">${pileTag ? `<span class="tray-card-pile">${escapeHtml(pileTag)}</span>` : ""}`;
      btn.title = pileTag ? `${pileTag}（暗置）` : "暗置盖牌";
    } else {
      const traits = typeof card.getTraits === "function"
        ? card.getTraits(context)
        : { elements: card.elements ?? (card.element ? [card.element] : []), fates: card.fates ?? (card.fate ? [card.fate] : []) };
      btn.className = `card tray-card${selected ? " selected" : ""}${disabled ? " unusable" : ""}`;
      if (traits.elements?.[0]) btn.dataset.element = traits.elements[0];
      btn.dataset.elemCount = String(traits.elements?.length ?? 0);
      const badgeHtml = orderBadge != null ? `<span class="tray-order-badge">${orderBadge}</span>` : "";
      const pileHtml = pileTag ? `<span class="tray-card-pile">${escapeHtml(pileTag)}</span>` : "";
      btn.innerHTML = cardContents(card, context) + pileHtml + badgeHtml;
      const desc = typeof card.getTraits === "function" ? cardLabel(card, context) : (CARD_NAMES[card.name] ?? card.name);
      btn.title = pileTag ? `${pileTag} · ${desc}` : desc;
    }
    btn.disabled = disabled;
    btn.setAttribute("aria-pressed", String(selected));
    if (onClick) btn.addEventListener("click", onClick);
    return btn;
  }

  function renderInspect(game, playerId, { humanId, revealAll, seatReveal } = {}) {
    const player = game?.player?.(playerId);
    const covered = player?.covered ?? [];
    if (!player || !covered.length) {
      closeInspect(true);
      return false;
    }
    mode = "inspect";
    inspectPlayerId = playerId;
    el.dataset.mode = "inspect";
    confirmBannerEl.hidden = true;
    emptyHintEl.hidden = true;

    const isOwnerView = revealAll || seatReveal || player.id === humanId;
    const showFaceFor = card => revealAll || card.coveredVisibility === "public" || (isOwnerView && card.coveredVisibility !== "concealed");
    const hasScales = player.hero?.id === "holyAdjudicator"
      || covered.some(c => c.location?.pile === "leftScale" || c.location?.pile === "rightScale");
    const pileLabel = COVERED_PILE_LABELS[player.hero?.id] ?? "盖牌";

    titleEl.textContent = `${player.name} · ${pileLabel}`;
    badgeEl.hidden = false;
    if (hasScales) {
      const leftN = covered.filter(c => c.location?.pile === "leftScale").length;
      const rightN = covered.filter(c => c.location?.pile === "rightScale").length;
      badgeEl.textContent = `左 ${leftN}/3 · 右 ${rightN}/3`;
      subEl.hidden = false;
      subEl.textContent = "可拖动调整盖牌顺序";
    } else {
      badgeEl.textContent = `${covered.length} 张`;
      subEl.hidden = false;
      subEl.textContent = "可拖动调整顺序";
    }

    actionsEl.replaceChildren();
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "ghost tray-btn";
    closeBtn.textContent = "收起";
    closeBtn.addEventListener("click", event => {
      event.stopPropagation();
      closeInspect();
    });
    actionsEl.append(closeBtn);

    const savedOrder = getCoveredOrder?.(playerId) ?? null;
    const ordered = applyCardOrder(covered, savedOrder);
    cardsEl.replaceChildren();
    for (const card of ordered) {
      const pileTag = card.location?.pile === "leftScale"
        ? "左盘"
        : card.location?.pile === "rightScale"
          ? "右盘"
          : "";
      cardsEl.append(makeCardButton(card, {
        game,
        playerId,
        showFace: showFaceFor(card),
        pileTag,
      }));
    }
    showAnimated();
    layoutTrayCards(cardsEl);
    return true;
  }

  // Interactive covered-card selector (supports single-select replacement, multi-select,
  // dynamic legalNext constraints, optional decline, and direct target selection!).
  function openCoveredSelect({
    game,
    playerId,
    title,
    cards,
    min = 1,
    max = 1,
    optional = false,
    declineLabel = "不发动",
    confirmLabel = "确认",
    legalNext = null, // (selectedIds) => allowedNextCardIds
    showAllPileCards = null, // optional full pile array so non-selectable cards show dimmed like #hand
    directTargetsFor = null, // (selectedIds) => targetIds[] (when max===1 & selecting 1 card opens direct target click!)
    confirmTextFor = null, // (selectedIds, selectedTargetIds) => string
    onSelectionChange = null,
    session,
    setPending,
  }) {
    if (mode === "inspect") closeInspect(true);
    mode = "selectCovered";
    inspectPlayerId = null;
    el.dataset.mode = "selectCovered";
    emptyHintEl.hidden = true;

    const legalCardIds = new Set(cards.map(c => c.id));
    const displayCardsBase = Array.isArray(showAllPileCards) && showAllPileCards.length ? showAllPileCards : cards;
    let selectedIds = [];
    let selectedTargetIds = [];
    let done = false;

    const getLegalNext = ids => {
      if (typeof legalNext === "function") return legalNext(ids);
      return [...legalCardIds].filter(id => !ids.includes(id));
    };

    const validPrefix = ids => {
      const kept = [];
      for (const id of ids) {
        if (getLegalNext(kept).includes(id)) kept.push(id);
      }
      return kept;
    };

    return session.wait(resolve => {
      const previousFocus = document.activeElement;

      function finish(result) {
        if (done) return;
        done = true;
        currentSelectCleanup = null;
        mode = null;
        delete el.dataset.mode;
        hideAnimated();
        setPending?.(null, null);
        onSelectionChange?.(null);
        resolve(result);
        previousFocus?.focus?.();
      }

      const rangeText = min === max ? `${max}张` : `${min}–${max}张`;
      const isDirectTargetMode = typeof directTargetsFor === "function" && max === 1;

      function paint() {
        const savedOrder = getCoveredOrder?.(playerId) ?? null;
        const ordered = applyCardOrder(displayCardsBase, savedOrder);
        const nextLegal = new Set(
          max === 1
            ? getLegalNext([])
            : (selectedIds.length < max ? getLegalNext(selectedIds) : []),
        );
        const canConfirm = selectedIds.length >= min && selectedIds.length <= max;

        titleEl.textContent = title;
        badgeEl.hidden = false;
        badgeEl.textContent = max === 1
          ? (selectedIds.length ? "已选 1 张" : `选 1 张`)
          : `已选 ${selectedIds.length}/${rangeText}`;
        subEl.hidden = false;
        subEl.textContent = isDirectTargetMode
          ? (selectedIds.length ? "点击合法目标直接发动（点其他牌可切换）" : "先选择 1 张盖牌，再点击目标")
          : (max === 1 ? "点击盖牌选择（点另一张自动切换）" : "像选手牌一样点选所需盖牌");

        const bannerText = confirmTextFor ? confirmTextFor(selectedIds, selectedTargetIds) : "";
        if (bannerText) {
          confirmBannerEl.textContent = bannerText;
          confirmBannerEl.hidden = false;
        } else {
          confirmBannerEl.hidden = true;
        }

        actionsEl.replaceChildren();
        if (!isDirectTargetMode) {
          if (min < max && max > 1) {
            const canAddMore = selectedIds.length < max && nextLegal.size > 0;
            const allBtn = document.createElement("button");
            allBtn.type = "button";
            allBtn.className = "ghost tray-btn";
            allBtn.textContent = canAddMore ? "全选" : "清空";
            allBtn.disabled = !canAddMore && selectedIds.length === 0;
            allBtn.addEventListener("click", () => {
              if (canAddMore) {
                while (selectedIds.length < max) {
                  const cand = getLegalNext(selectedIds).filter(id => legalCardIds.has(id));
                  if (!cand.length) break;
                  selectedIds = [...selectedIds, cand[0]];
                }
              } else {
                selectedIds = [];
              }
              sync();
            });
            actionsEl.append(allBtn);
          }

          const confirmBtn = document.createElement("button");
          confirmBtn.type = "button";
          confirmBtn.className = "primary-action tray-btn";
          confirmBtn.textContent = selectedIds.length && max > 1 ? `${confirmLabel}（${selectedIds.length}张）` : confirmLabel;
          confirmBtn.disabled = !canConfirm;
          confirmBtn.addEventListener("click", () => {
            if (selectedIds.length >= min && selectedIds.length <= max) {
              finish({ cardIds: [...selectedIds], targetIds: [...selectedTargetIds] });
            }
          });
          actionsEl.append(confirmBtn);
        }

        if (optional) {
          const skipBtn = document.createElement("button");
          skipBtn.type = "button";
          skipBtn.className = "ghost tray-btn";
          skipBtn.textContent = declineLabel;
          skipBtn.addEventListener("click", () => finish(null));
          actionsEl.append(skipBtn);
        }

        cardsEl.replaceChildren();
        for (const card of ordered) {
          const idx = selectedIds.indexOf(card.id);
          const selected = idx >= 0;
          const clickable = selected || (legalCardIds.has(card.id) && nextLegal.has(card.id));
          const pileTag = card.location?.pile === "leftScale"
            ? "左盘"
            : card.location?.pile === "rightScale"
              ? "右盘"
              : "";
          cardsEl.append(makeCardButton(card, {
            game,
            playerId,
            showFace: card.coveredVisibility !== "concealed",
            selected,
            disabled: !clickable,
            orderBadge: max > 1 && selected ? idx + 1 : null,
            pileTag,
            onClick: () => toggleCard(card.id),
          }));
        }

        showAnimated();
        layoutTrayCards(cardsEl);
      }

      function toggleCard(cardId) {
        const already = selectedIds.includes(cardId);
        if (max === 1) {
          if (already) {
            selectedIds = [];
          } else if (legalCardIds.has(cardId) && getLegalNext([]).includes(cardId)) {
            selectedIds = [cardId];
          } else {
            return;
          }
        } else {
          if (already) {
            selectedIds = validPrefix(selectedIds.filter(id => id !== cardId));
          } else if (selectedIds.length < max && legalCardIds.has(cardId) && getLegalNext(selectedIds).includes(cardId)) {
            selectedIds = [...selectedIds, cardId];
          } else {
            return;
          }
        }
        sync();
      }

      function sync() {
        const targets = isDirectTargetMode && selectedIds.length === 1
          ? (directTargetsFor(selectedIds) ?? [])
          : [];
        const targetController = isDirectTargetMode && targets.length
          ? {
              targets,
              selectedTargets: [],
              resolve(targetId) {
                if (targetId === null) {
                  selectedIds = [];
                  sync();
                  return;
                }
                if (targets.includes(targetId)) {
                  finish({ cardIds: [...selectedIds], targetIds: [targetId] });
                }
              },
            }
          : null;

        setPending?.(
          {
            title,
            type: "coveredTray",
            windowKind: "coveredTray",
            selected: [...selectedIds],
            min,
            max,
            directTarget: Boolean(targetController),
          },
          optional ? () => finish(null) : (selectedIds.length ? () => { selectedIds = []; sync(); } : null),
        );
        onSelectionChange?.({
          selectedIds: [...selectedIds],
          targetChoice: targetController,
          repaint: paint,
        });
        paint();
      }

      currentSelectCleanup = () => {
        done = true;
        mode = null;
        delete el.dataset.mode;
        hideAnimated(true);
        setPending?.(null, null);
        onSelectionChange?.(null);
      };

      sync();
      return () => {
        if (currentSelectCleanup) {
          const fn = currentSelectCleanup;
          currentSelectCleanup = null;
          fn();
        }
      };
    });
  }

  // Dedicated overflow discard (爆牌) staging tray mounted in the exact same position as covered cards.
  // Cards clicked or dragged up from hand pop into this tray; clicking or dragging down returns them to hand.
  function openOverflowTray({
    game,
    playerId,
    count,
    session,
    onStateChange,
    onConfirm,
    setPending,
  }) {
    if (mode === "inspect") closeInspect(true);
    mode = "overflow";
    inspectPlayerId = null;
    el.dataset.mode = "overflow";
    confirmBannerEl.hidden = true;

    let stagedIds = [];
    let done = false;

    const getHand = () => game.player(playerId).hand;

    return session.wait(resolve => {
      const previousFocus = document.activeElement;

      function finish(indexes) {
        if (done) return;
        done = true;
        currentOverflowCleanup = null;
        mode = null;
        delete el.dataset.mode;
        hideAnimated();
        setPending?.(null, null);
        onStateChange?.(null);
        resolve(indexes);
        previousFocus?.focus?.();
      }

      function paint() {
        const hand = getHand();
        stagedIds = stagedIds.filter(id => hand.some(c => c.id === id));
        const stagedCards = stagedIds.map(id => hand.find(c => c.id === id)).filter(Boolean);
        const ready = stagedIds.length === count;

        titleEl.textContent = `爆牌弃牌区（需弃 ${count} 张）`;
        badgeEl.hidden = false;
        badgeEl.textContent = `${stagedIds.length} / ${count}`;
        badgeEl.classList.toggle("is-ready", ready);
        subEl.hidden = false;
        subEl.textContent = count === 1
          ? "点击或拖入 1 张手牌（再点/拖他牌自动替换）"
          : "点击或拖入手牌至此，凑齐后手动确认";

        actionsEl.replaceChildren();
        if (stagedIds.length > 0) {
          const clearBtn = document.createElement("button");
          clearBtn.type = "button";
          clearBtn.className = "ghost tray-btn";
          clearBtn.textContent = "全部放回";
          clearBtn.addEventListener("click", () => {
            stagedIds = [];
            sync();
          });
          actionsEl.append(clearBtn);
        }
        const confirmBtn = document.createElement("button");
        confirmBtn.type = "button";
        confirmBtn.className = "primary-action tray-btn";
        confirmBtn.textContent = ready ? `确认弃牌（${count}张）` : `确认弃牌`;
        confirmBtn.disabled = !ready;
        confirmBtn.addEventListener("click", () => {
          if (stagedIds.length !== count) return;
          const currentHand = getHand();
          const indexes = stagedIds.map(id => currentHand.findIndex(c => c.id === id)).filter(i => i >= 0);
          if (indexes.length !== count) return;
          onConfirm?.();
          finish(indexes);
        });
        actionsEl.append(confirmBtn);

        cardsEl.replaceChildren();
        if (!stagedCards.length) {
          emptyHintEl.hidden = false;
          emptyHintEl.textContent = `点击下方手牌，或直接将手牌向上拖入此框（需弃 ${count} 张）`;
        } else {
          emptyHintEl.hidden = true;
          for (const card of stagedCards) {
            cardsEl.append(makeCardButton(card, {
              game,
              playerId,
              showFace: true,
              selected: false,
              onClick: () => unstage(card.id),
            }));
          }
        }

        showAnimated();
        layoutTrayCards(cardsEl);
      }

      function stage(cardId, insertAt = null) {
        const hand = getHand();
        if (!hand.some(c => c.id === cardId)) return false;
        if (stagedIds.includes(cardId)) return false;
        if (count === 1) {
          // Single-card rule: automatically swap out previous staged card!
          stagedIds = [cardId];
        } else {
          if (stagedIds.length >= count) return false;
          if (insertAt != null && Number.isInteger(insertAt)) {
            const next = [...stagedIds];
            next.splice(Math.max(0, Math.min(next.length, insertAt)), 0, cardId);
            stagedIds = next;
          } else {
            stagedIds = [...stagedIds, cardId];
          }
        }
        sync();
        return true;
      }

      function unstage(cardId) {
        if (!stagedIds.includes(cardId)) return false;
        stagedIds = stagedIds.filter(id => id !== cardId);
        sync();
        return true;
      }

      function reorderStaged(cardId, targetIndex) {
        const from = stagedIds.indexOf(cardId);
        if (from < 0) return;
        const next = [...stagedIds];
        next.splice(from, 1);
        next.splice(Math.max(0, Math.min(next.length, targetIndex)), 0, cardId);
        stagedIds = next;
        paint();
      }

      const controller = {
        get stagedIds() { return new Set(stagedIds); },
        get count() { return count; },
        stage,
        unstage,
        reorderStaged,
        repaint: paint,
      };

      function sync() {
        const hand = getHand();
        setPending?.(
          {
            title: `爆牌：弃${count}张牌`,
            type: "overflowTray",
            count,
            selected: stagedIds.map(id => hand.findIndex(c => c.id === id)).filter(i => i >= 0),
            stagedCardIds: [...stagedIds],
          },
          null,
        );
        onStateChange?.(controller);
        paint();
      }

      currentOverflowCleanup = () => {
        done = true;
        mode = null;
        delete el.dataset.mode;
        hideAnimated(true);
        setPending?.(null, null);
        onStateChange?.(null);
      };

      sync();
      return () => {
        if (currentOverflowCleanup) {
          const fn = currentOverflowCleanup;
          currentOverflowCleanup = null;
          fn();
        }
      };
    });
  }

  // Embedded mode used by skill-cast.js (e.g. Magic Archer Thunder Scatter) where the skill panel
  // itself manages covered cards inside the exact same parallel upper tray!
  function mountExternal({ title, badge = "", sub = "", confirmText = "", cards = [], selectedIds = [], legalIds = null, game, playerId, onToggleCard, actions = [] }) {
    if (mode === "inspect") closeInspect(true);
    mode = "external";
    inspectPlayerId = null;
    el.dataset.mode = "external";
    emptyHintEl.hidden = true;

    titleEl.textContent = title;
    badgeEl.hidden = !badge;
    badgeEl.textContent = badge;
    badgeEl.classList.remove("is-ready");
    subEl.hidden = !sub;
    subEl.textContent = sub;

    if (confirmText) {
      confirmBannerEl.textContent = confirmText;
      confirmBannerEl.hidden = false;
    } else {
      confirmBannerEl.hidden = true;
    }

    actionsEl.replaceChildren(...actions);

    const savedOrder = getCoveredOrder?.(playerId) ?? null;
    const ordered = applyCardOrder(cards, savedOrder);
    const legalSet = legalIds ? new Set(legalIds) : null;
    const selList = Array.isArray(selectedIds) ? selectedIds : [...selectedIds];

    cardsEl.replaceChildren();
    for (const card of ordered) {
      const idx = selList.indexOf(card.id);
      const selected = idx >= 0;
      const disabled = legalSet ? (!selected && !legalSet.has(card.id)) : false;
      cardsEl.append(makeCardButton(card, {
        game,
        playerId,
        showFace: card.coveredVisibility !== "concealed",
        selected,
        disabled,
        orderBadge: selList.length > 1 && selected ? idx + 1 : null,
        onClick: () => onToggleCard?.(card.id),
      }));
    }

    showAnimated();
    layoutTrayCards(cardsEl);
  }

  function unmountExternal() {
    if (mode !== "external") return;
    mode = null;
    delete el.dataset.mode;
    hideAnimated();
  }

  // Close inspect mode when clicking outside the tray and outside own covered-tray icon.
  document.addEventListener("pointerdown", event => {
    if (mode !== "inspect" || el.hidden) return;
    if (el.contains(event.target)) return;
    if (event.target.closest?.(".covered-tray")) return;
    closeInspect();
  });

  return {
    el,
    get cardsEl() { return cardsEl; },
    get mode() { return mode; },
    isOpen: () => !el.hidden && mode !== null,
    isInspecting: pid => mode === "inspect" && !el.hidden && (pid == null || inspectPlayerId === pid),
    inspectPlayerId: () => (mode === "inspect" && !el.hidden ? inspectPlayerId : null),
    toggleInspect(game, playerId, opts) {
      if (mode === "inspect" && inspectPlayerId === playerId && !el.hidden) {
        closeInspect();
        return;
      }
      if (mode && mode !== "inspect") return;
      renderInspect(game, playerId, opts);
    },
    refreshInspect(game, opts) {
      if (mode !== "inspect" || inspectPlayerId == null) return;
      renderInspect(game, inspectPlayerId, opts);
    },
    closeInspect,
    openCoveredSelect,
    openOverflowTray,
    mountExternal,
    unmountExternal,
    relayout() {
      if (!el.hidden) layoutTrayCards(cardsEl);
    },
    dispose() {
      currentSelectCleanup?.();
      currentOverflowCleanup?.();
      mode = null;
      inspectPlayerId = null;
      delete el.dataset.mode;
      hideAnimated(true);
    },
  };
}

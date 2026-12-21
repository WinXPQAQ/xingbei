// Pure card-ordering helpers + unified Pointer Events drag controller for:
// 1. Free drag-reordering of hand cards at any time (desktop mouse & mobile touch);
// 2. Drag-reordering of covered cards inside the upper horizontal tray;
// 3. Two-way drag between hand and the upper overflow discard tray during overflow (爆牌).

export function reorderCardIds(ids, cardId, targetIndex) {
  const list = [...ids];
  const from = list.indexOf(cardId);
  if (from < 0) return list;
  const clamped = Math.max(0, Math.min(list.length - 1, targetIndex));
  if (from === clamped) return list;
  list.splice(from, 1);
  list.splice(clamped, 0, cardId);
  return list;
}

export function applyCardOrder(cards, savedOrder) {
  if (!Array.isArray(savedOrder) || !savedOrder.length || !Array.isArray(cards) || cards.length <= 1) {
    return Array.isArray(cards) ? [...cards] : [];
  }
  const rank = new Map();
  savedOrder.forEach((id, idx) => rank.set(id, idx));
  return [...cards].sort((a, b) => {
    const ra = rank.has(a.id) ? rank.get(a.id) : Number.MAX_SAFE_INTEGER;
    const rb = rank.has(b.id) ? rank.get(b.id) : Number.MAX_SAFE_INTEGER;
    return ra - rb;
  });
}

export function syncArrayOrderInPlace(cards, savedOrder) {
  if (!Array.isArray(cards) || cards.length <= 1 || !Array.isArray(savedOrder) || !savedOrder.length) return false;
  const ordered = applyCardOrder(cards, savedOrder);
  let changed = false;
  for (let i = 0; i < cards.length; i++) {
    if (cards[i] !== ordered[i]) { changed = true; break; }
  }
  if (!changed) return false;
  cards.splice(0, cards.length, ...ordered);
  return true;
}

const DRAG_THRESHOLD_PX = 10;

export function createCardDragController({
  handContainer,
  trayEl,
  getTrayCardsContainer,
  canDragHand,
  canDragTray,
  isOverflowActive,
  onReorderHand,
  onReorderTray,
  onMoveHandToOverflow,
  onMoveOverflowToHand,
}) {
  let state = null;
  let suppressClickCardId = null;
  let suppressClickUntil = 0;

  function findDropIndex(container, clientX, excludeCardId = null) {
    const nodes = [...container.querySelectorAll(".card")].filter(n => n.dataset.cardId !== excludeCardId);
    if (!nodes.length) return 0;
    for (let i = 0; i < nodes.length; i++) {
      const rect = nodes[i].getBoundingClientRect();
      if (clientX < rect.left + rect.width / 2) return i;
    }
    return nodes.length;
  }

  function isPointInRect(rect, x, y, padX = 18, padY = 24) {
    if (!rect || rect.width <= 0 || rect.height <= 0) return false;
    return x >= rect.left - padX && x <= rect.right + padX && y >= rect.top - padY && y <= rect.bottom + padY;
  }

  function clearDropHints() {
    trayEl?.classList.remove("is-drop-hover");
    handContainer?.closest(".hand-zone")?.classList.remove("is-drop-hover");
  }

  function destroyGhost() {
    if (state?.ghost) {
      state.ghost.remove();
      state.ghost = null;
    }
    if (state?.originNode) {
      state.originNode.classList.remove("is-drag-origin");
    }
    document.body.classList.remove("is-card-dragging");
    clearDropHints();
  }

  function createGhost(cardNode, clientX, clientY) {
    const rect = cardNode.getBoundingClientRect();
    const ghost = document.createElement("div");
    ghost.className = "card drag-card-ghost";
    ghost.innerHTML = cardNode.innerHTML;
    if (cardNode.dataset.element) ghost.dataset.element = cardNode.dataset.element;
    ghost.style.width = `${rect.width}px`;
    ghost.style.height = `${rect.height}px`;
    ghost.style.left = `${clientX - rect.width / 2}px`;
    ghost.style.top = `${clientY - rect.height / 2}px`;
    document.body.append(ghost);
    return { ghost, halfW: rect.width / 2, halfH: rect.height / 2 };
  }

  function handlePointerMove(event) {
    if (!state || event.pointerId !== state.pointerId) return;
    const dx = event.clientX - state.startX;
    const dy = event.clientY - state.startY;
    if (!state.active) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
      state.active = true;
      const { ghost, halfW, halfH } = createGhost(state.originNode, event.clientX, event.clientY);
      state.ghost = ghost;
      state.halfW = halfW;
      state.halfH = halfH;
      state.originNode.classList.add("is-drag-origin");
      document.body.classList.add("is-card-dragging");
    }
    if (event.cancelable) event.preventDefault();
    state.ghost.style.left = `${event.clientX - state.halfW}px`;
    state.ghost.style.top = `${event.clientY - state.halfH}px`;

    const overflowOn = Boolean(isOverflowActive?.());
    clearDropHints();
    if (overflowOn && trayEl && !trayEl.hidden) {
      const trayRect = trayEl.getBoundingClientRect();
      const handZone = handContainer.closest(".hand-zone");
      const handRect = handZone?.getBoundingClientRect();
      if (state.zone === "hand" && (isPointInRect(trayRect, event.clientX, event.clientY) || event.clientY < trayRect.bottom + 10)) {
        trayEl.classList.add("is-drop-hover");
      } else if (state.zone === "tray" && (isPointInRect(handRect, event.clientX, event.clientY) || event.clientY > trayRect.bottom + 14)) {
        handZone?.classList.add("is-drop-hover");
      }
    }
  }

  function finishDrag(event, cancelled = false) {
    if (!state || event.pointerId !== state.pointerId) return;
    const current = state;
    state = null;
    window.removeEventListener("pointermove", handlePointerMove);
    window.removeEventListener("pointerup", handlePointerUp);
    window.removeEventListener("pointercancel", handlePointerCancel);

    const wasActive = current.active;
    if (current.ghost) current.ghost.remove();
    current.originNode?.classList.remove("is-drag-origin");
    document.body.classList.remove("is-card-dragging");
    clearDropHints();

    if (!wasActive || cancelled) return;

    suppressClickCardId = current.cardId;
    suppressClickUntil = performance.now() + 280;

    const overflowOn = Boolean(isOverflowActive?.());
    const trayCards = getTrayCardsContainer?.();
    const trayRect = trayEl && !trayEl.hidden ? trayEl.getBoundingClientRect() : null;
    const handZone = handContainer.closest(".hand-zone");
    const handRect = handZone?.getBoundingClientRect();

    if (overflowOn && trayRect && trayCards) {
      const overTray = isPointInRect(trayRect, event.clientX, event.clientY) || event.clientY < trayRect.bottom + 10;
      const overHand = isPointInRect(handRect, event.clientX, event.clientY) || event.clientY > trayRect.bottom + 14;
      if (current.zone === "hand" && overTray) {
        const idx = findDropIndex(trayCards, event.clientX, current.cardId);
        onMoveHandToOverflow?.(current.cardId, idx);
        return;
      }
      if (current.zone === "tray" && overHand) {
        const idx = findDropIndex(handContainer, event.clientX, current.cardId);
        onMoveOverflowToHand?.(current.cardId, idx);
        return;
      }
      if (current.zone === "tray") {
        const idx = findDropIndex(trayCards, event.clientX, current.cardId);
        onReorderTray?.(current.cardId, idx);
        return;
      }
      if (current.zone === "hand") {
        const idx = findDropIndex(handContainer, event.clientX, current.cardId);
        onReorderHand?.(current.cardId, idx);
        return;
      }
    }

    if (current.zone === "hand") {
      const idx = findDropIndex(handContainer, event.clientX, current.cardId);
      onReorderHand?.(current.cardId, idx);
    } else if (current.zone === "tray" && trayCards) {
      const idx = findDropIndex(trayCards, event.clientX, current.cardId);
      onReorderTray?.(current.cardId, idx);
    }
  }

  function handlePointerUp(event) { finishDrag(event, false); }
  function handlePointerCancel(event) { finishDrag(event, true); }

  function onZonePointerDown(zone, event) {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    if (event.target.closest?.(".card-exclusive-info, button.tray-btn")) return;
    const cardNode = event.target.closest?.(".card");
    if (!cardNode || !cardNode.dataset.cardId) return;
    if (zone === "hand" && !canDragHand?.(cardNode)) return;
    if (zone === "tray" && !canDragTray?.(cardNode)) return;

    state = {
      zone,
      pointerId: event.pointerId,
      cardId: cardNode.dataset.cardId,
      originNode: cardNode,
      startX: event.clientX,
      startY: event.clientY,
      active: false,
      ghost: null,
      halfW: 52,
      halfH: 52,
    };
    window.addEventListener("pointermove", handlePointerMove, { passive: false });
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerCancel);
  }

  // Capture-phase click blocker so finishing a drag never fires the card's click selection handler.
  function suppressDragClick(event) {
    if (performance.now() > suppressClickUntil) return;
    const cardNode = event.target.closest?.(".card");
    if (cardNode && cardNode.dataset.cardId === suppressClickCardId) {
      event.stopPropagation();
      event.preventDefault();
      suppressClickCardId = null;
    }
  }

  handContainer.addEventListener("pointerdown", event => onZonePointerDown("hand", event));
  handContainer.addEventListener("click", suppressDragClick, true);
  handContainer.addEventListener("dragstart", event => event.preventDefault());
  trayEl.addEventListener("pointerdown", event => onZonePointerDown("tray", event));
  trayEl.addEventListener("click", suppressDragClick, true);
  trayEl.addEventListener("dragstart", event => event.preventDefault());

  return {
    isDragging: () => Boolean(state?.active),
    cancel() {
      if (!state) return;
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerCancel);
      destroyGhost();
      state = null;
    },
  };
}

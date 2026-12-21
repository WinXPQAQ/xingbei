// Strict per-viewer state, presentation, and decision sanitization for server-authoritative multiplayer.
// Guarantees no opponent hand card, hidden covered card, hidden discard, hidden status base card,
// private hero face (heretic prophecyFace / elderPriest dreamFace), or deck order ever leaves the server.

export function isStatusEffectHidden(card, viewerSeat) {
  return card?.location?.zone === "status"
    && card?.attachment?.data?.hidden === true
    && !(card.attachment.data.knownTo ?? []).includes(viewerSeat);
}

export function isCoveredCardVisible(card, ownerId, viewerSeat) {
  if (!card) return false;
  if (card.coveredVisibility === "public") return true;
  if (ownerId === viewerSeat && card.coveredVisibility !== "concealed") return true;
  return false;
}

export function sanitizeHeroState(hero, ownerId, viewerSeat) {
  const state = structuredClone(hero?.state ?? {});
  if (ownerId !== viewerSeat) {
    if (hero?.id === "heretic" && !state.revealedFace) {
      state.prophecyFace = null;
    }
    if (hero?.id === "elderPriest" && !state.revealedFace) {
      state.dreamFace = null;
    }
  }
  return state;
}

function makeOpaqueCard(card, opaqueId, { keepAttachment = false } = {}) {
  let attachment = null;
  if (keepAttachment && card?.attachment) {
    attachment = structuredClone(card.attachment);
    if (attachment.data && typeof attachment.data === "object") {
      // Never leak who knows the hidden card beyond the viewer's own boolean visibility.
      const { knownTo, ...rest } = attachment.data;
      attachment.data = rest;
    }
  }
  return {
    id: opaqueId,
    name: "hidden",
    hidden: true,
    category: card?.category ?? "basic",
    type: null,
    element: null,
    fate: null,
    elements: [],
    fates: [],
    uniqueSkills: [],
    location: card?.location ? { ...card.location } : null,
    coveredVisibility: card?.coveredVisibility ?? null,
    discardVisibility: card?.discardVisibility ?? null,
    attachment,
  };
}

export function serializeVisibleCard(card, game = null, playerId = null, purpose = "hand") {
  const base = typeof card.toJSON === "function" ? card.toJSON() : structuredClone(card);
  if (game && typeof card.getTraits === "function") {
    const traits = card.getTraits({ game, playerId, purpose });
    return {
      ...base,
      computedTraits: { elements: [...traits.elements], fates: [...traits.fates] },
    };
  }
  return base;
}

export function sanitizeGameState(game, viewerSeat, { extraRevealIds = new Set(), seatPlayers = null, turnCapabilities = null } = {}) {
  const revealSet = extraRevealIds instanceof Set ? extraRevealIds : new Set(extraRevealIds ?? []);
  const players = game.players.map(player => {
    const isSelf = player.id === viewerSeat;
    const hand = player.hand.map((card, idx) => {
      if (isSelf || revealSet.has(card.id)) {
        return serializeVisibleCard(card, game, player.id, "hand");
      }
      return makeOpaqueCard(card, `opaque-hand-${player.id}-${idx}`);
    });
    const covered = player.covered.map((card, idx) => {
      if (isCoveredCardVisible(card, player.id, viewerSeat) || revealSet.has(card.id)) {
        return serializeVisibleCard(card, game, player.id, "covered");
      }
      return makeOpaqueCard(card, `opaque-cov-${player.id}-${idx}`);
    });
    const statuses = player.statuses.map(card => {
      const hidden = isStatusEffectHidden(card, viewerSeat) && !revealSet.has(card.id);
      if (hidden) {
        return makeOpaqueCard(card, card.id, { keepAttachment: true });
      }
      return serializeVisibleCard(card, game, player.id, "status");
    });
    return {
      id: player.id,
      name: player.name,
      team: player.team,
      healing: player.healing,
      healingLimit: game.getHealingLimit(player.id),
      energy: { gem: player.energy.gem, crystal: player.energy.crystal },
      energyLimit: game.getEnergyLimit(player.id),
      handLimit: player.handLimit,
      pendingOverflow: Boolean(player.pendingOverflow),
      hero: {
        id: player.hero.id,
        name: player.hero.name,
        portrait: player.hero.portrait,
        state: sanitizeHeroState(player.hero, player.id, viewerSeat),
      },
      hand,
      covered,
      statuses,
    };
  });

  const field = game.field.map(card => serializeVisibleCard(card, game, null, "field"));
  const discard = game.discard.map((card, idx) => {
    if (card.discardVisibility !== "hidden" || revealSet.has(card.id)) {
      return serializeVisibleCard(card, game, null, "discard");
    }
    return makeOpaqueCard(card, `opaque-discard-${idx}`);
  });
  const outside = game.outside
    .filter(card => card.category === "exclusive" || revealSet.has(card.id))
    .map(card => serializeVisibleCard(card, game, null, "outside"));

  const revealedCards = [];
  for (const id of revealSet) {
    const card = game.cards.get(id);
    if (!card) continue;
    const zone = card.location?.zone;
    if (zone === "deck" || (zone === "outside" && card.category !== "exclusive")) {
      revealedCards.push(serializeVisibleCard(card, game, viewerSeat, "choice"));
    } else if (zone === "covered" && !isCoveredCardVisible(card, card.location.playerId, viewerSeat)) {
      // Already exposed in player.covered via revealSet, also include for lookup convenience.
      revealedCards.push(serializeVisibleCard(card, game, viewerSeat, "choice"));
    }
  }

  return {
    initialConfig: {
      names: [...(game.initialConfig?.names ?? game.players.map(p => p.name))],
      teams: [...(game.initialConfig?.teams ?? game.players.map(p => p.team))],
      heroIds: [...(game.initialConfig?.heroIds ?? game.players.map(p => p.hero.id))],
      heroRules: game.initialConfig?.heroRules ?? true,
    },
    viewerSeat,
    players,
    field,
    discard,
    outside,
    deckCount: game.deck.length,
    discardCount: game.discard.length,
    current: game.current,
    winner: game.winner,
    teams: structuredClone(game.teams),
    turn: structuredClone(game.turn.state ?? null),
    extraTurns: structuredClone(game.turn.extraTurns ?? []),
    followupTurns: structuredClone(game.turn.followupTurns ?? []),
    resumePlayerId: game.turn.resumePlayerId ?? null,
    activeTrigger: game.activeTrigger
      ? { timing: game.activeTrigger.timing ?? null, skillId: game.activeTrigger.skillId ?? null }
      : null,
    revealedCards,
    ...(seatPlayers ? { seatPlayers } : {}),
    ...(turnCapabilities ? { turnCapabilities } : {}),
  };
}

function sanitizePresentationView(view, viewerSeat) {
  if (!view || typeof view !== "object") return view;
  const players = (view.players ?? []).map(player => {
    const isSelf = player.id === viewerSeat;
    const hand = (player.hand ?? []).map((card, idx) => (
      isSelf ? card : makeOpaqueCard(card, `opaque-vh-${player.id}-${idx}`)
    ));
    const covered = (player.covered ?? []).map((card, idx) => (
      isCoveredCardVisible(card, player.id, viewerSeat)
        ? card
        : makeOpaqueCard(card, `opaque-vc-${player.id}-${idx}`)
    ));
    const statuses = (player.statuses ?? []).map(card => (
      isStatusEffectHidden(card, viewerSeat)
        ? makeOpaqueCard(card, card.id, { keepAttachment: true })
        : card
    ));
    const hero = player.hero
      ? { ...player.hero, state: sanitizeHeroState(player.hero, player.id, viewerSeat) }
      : player.hero;
    return { ...player, hero, hand, covered, statuses };
  });
  return { ...view, players };
}

export function sanitizePresentationEvent(rawEvent, viewerSeat, { turnEndingPlayerId = null } = {}) {
  const event = structuredClone(rawEvent);
  if (event.view) {
    event.view = sanitizePresentationView(event.view, viewerSeat);
    if (event.type === "turn" || event.type === "winner") {
      event.view._suppressDreamSword = true;
    } else if (turnEndingPlayerId != null) {
      event.view._turnEndingPlayerId = turnEndingPlayerId;
    }
  }
  if (event.type === "draw" && Array.isArray(event.cards)) {
    if (event.playerId !== viewerSeat) {
      event.cards = event.cards.map((card, idx) => makeOpaqueCard(card, `opaque-draw-${event.sequence ?? 0}-${idx}`));
    }
  } else if (event.type === "discard" && Array.isArray(event.cards)) {
    if (event.visibility === "hidden" && event.playerId !== viewerSeat) {
      event.cards = event.cards.map((card, idx) => makeOpaqueCard(card, `opaque-disc-${event.sequence ?? 0}-${idx}`));
    }
  } else if (event.type === "move" && event.card) {
    const to = event.to ?? {};
    const from = event.from ?? {};
    const isHiddenMove = event.visibility === "hidden"
      || (to.zone === "hand" && to.playerId !== viewerSeat)
      || (to.zone === "covered" && event.card.coveredVisibility !== "public" && !(to.playerId === viewerSeat && event.card.coveredVisibility !== "concealed"))
      || (to.zone === "status" && isStatusEffectHidden(event.card, viewerSeat));
    if (isHiddenMove) {
      const keepId = (from.zone === "hand" && from.playerId === viewerSeat) || to.zone === "status";
      event.card = makeOpaqueCard(
        event.card,
        keepId ? event.card.id : `opaque-move-${event.sequence ?? 0}`,
        { keepAttachment: to.zone === "status" },
      );
    }
  } else if (event.type === "effect" && event.card && isStatusEffectHidden(event.card, viewerSeat)) {
    event.card = makeOpaqueCard(event.card, event.card.id, { keepAttachment: true });
  }
  return event;
}

export function serializeDecisionRequest(request, game, viewerSeat) {
  const extraRevealIds = new Set();
  const seat = request.playerId ?? request.player?.id ?? request.actor?.id ?? viewerSeat;

  // Compact safe context summary used by skill-catalog.js formatDecisionContext().
  const rawCtx = request.context ?? game?.activeTrigger?.context ?? null;
  let safeContext = null;
  if (rawCtx && typeof rawCtx === "object") {
    safeContext = {};
    if (Number.isInteger(rawCtx.actorId)) safeContext.actorId = rawCtx.actorId;
    if (Number.isInteger(rawCtx.targetId)) safeContext.targetId = rawCtx.targetId;
    if (Number.isInteger(rawCtx.amount)) safeContext.amount = rawCtx.amount;
    if (Number.isInteger(rawCtx.actual)) safeContext.actual = rawCtx.actual;
    if (typeof rawCtx.damageType === "string") safeContext.damageType = rawCtx.damageType;
    if (typeof rawCtx.mode === "string") safeContext.mode = rawCtx.mode;
    if (typeof rawCtx.moraleLoss === "boolean") safeContext.moraleLoss = rawCtx.moraleLoss;
    if (Number.isInteger(rawCtx.point)) safeContext.point = rawCtx.point;
    if (Array.isArray(rawCtx.selectedCardIds)) {
      safeContext.selectedCardIds = [...rawCtx.selectedCardIds];
      for (const id of rawCtx.selectedCardIds) {
        if (game?.cards?.has(id)) extraRevealIds.add(id);
      }
    }
    if (rawCtx.card?.name) safeContext.card = { name: rawCtx.card.name };
    if (rawCtx.attackTraits?.elements) {
      safeContext.attackTraits = { elements: [...rawCtx.attackTraits.elements] };
    }
  }

  if (request.type === "playerChoice") {
    return {
      extraRevealIds,
      payload: {
        kind: "playerChoice",
        type: "playerChoice",
        playerId: seat,
        skillId: request.skillId ?? null,
        title: request.title ?? "选择目标",
        stepIndex: request.stepIndex ?? 0,
        stepTotal: request.stepTotal ?? 1,
        selectedPlayerIds: [...(request.selectedPlayerIds ?? [])],
        choices: (request.choices ?? []).map(c => ({ value: c.value, label: c.label })),
        context: safeContext,
      },
    };
  }

  if (request.type === "cardChoice") {
    const player = game.player(seat);
    const toCardId = index => player.hand[index]?.id ?? null;
    const validCardIds = (request.valid ?? []).map(toCardId).filter(Boolean);
    const validCardIdSets = Array.isArray(request.validSets)
      ? request.validSets.map(set => set.map(toCardId).filter(Boolean))
      : null;
    return {
      extraRevealIds,
      payload: {
        kind: "cardChoice",
        type: "cardChoice",
        playerId: seat,
        skillId: request.skillId ?? null,
        purpose: request.purpose ?? null,
        title: request.title ?? "选择手牌",
        count: request.count ?? 1,
        optional: Boolean(request.optional),
        validCardIds,
        validCardIdSets,
        context: safeContext,
      },
    };
  }

  if (request.type === "target") {
    return {
      extraRevealIds,
      payload: {
        kind: "target",
        type: "target",
        playerId: seat,
        title: request.title ?? "选择应战目标",
        targets: (request.targets ?? []).map(p => (typeof p === "number" ? p : p.id)),
        context: safeContext,
      },
    };
  }

  if (request.type === "weakness") {
    return {
      extraRevealIds,
      payload: {
        kind: "weakness",
        type: "weakness",
        playerId: seat,
        title: "【虚弱】触发",
        choices: [
          { value: "draw", label: "摸3张牌并继续" },
          { value: "skip", label: "跳过本回合行动" },
        ],
        context: safeContext,
      },
    };
  }

  // Generic choices request (skillChoice, effectChoice, healing, energyChoice, numberChoice, etc.)
  const choices = Array.isArray(request.choices)
    ? request.choices.map(c => {
      if (typeof c.value === "string" && game?.cards?.has(c.value)) {
        extraRevealIds.add(c.value);
      }
      return { value: c.value, label: c.label };
    })
    : null;

  const rawCardSel = request.cardSelection;
  const safeCardSelection = rawCardSel
    ? {
        min: rawCardSel.min ?? 1,
        max: rawCardSel.max ?? 1,
        grouped: Boolean(rawCardSel.grouped),
        cardIds: Array.isArray(rawCardSel.cardIds) ? [...rawCardSel.cardIds] : [],
      }
    : null;

  return {
    extraRevealIds,
    payload: {
      kind: "choice",
      type: request.type,
      playerId: seat,
      skillId: request.skillId ?? game?.activeTrigger?.skillId ?? null,
      timing: request.timing ?? game?.activeTrigger?.timing ?? null,
      title: request.title ?? "",
      blockedReason: request.blockedReason ?? null,
      required: Boolean(request.required),
      revealedCards: Boolean(request.revealedCards),
      energy: request.energy ? { gem: request.energy.gem, crystal: request.energy.crystal } : null,
      meta: request.meta ? structuredClone(request.meta) : null,
      ...(safeCardSelection ? { cardSelection: safeCardSelection } : {}),
      choices,
      context: safeContext,
    },
  };
}

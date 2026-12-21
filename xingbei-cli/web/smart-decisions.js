// Smart UI decision choreography & safe follow-up answer queue.
// Eliminates redundant "pick count -> pick cards one by one" and "pick 1 card -> confirm -> pick target"
// flows across all 74 heroes purely in the frontend layer (zero rule-engine / AI changes, works in SP & MP).
import { formatDecisionTitle, resolveSkillMeta } from "./skill-catalog.js";

export const TRIM_COVERED_LIMITS = {
  cocoonOverflow: { pile: "cocoon", limit: 8 },
  ruinOverflow: { pile: "ruins", limit: 8 },
  shadowOverflow: { pile: "shadow", limit: 3 },
  chargeTrim: { pile: "charge", limit: 8 },
  wordOverflow: { pile: "word", limit: 3 },
  runeOverflow: { pile: "rune", limit: 6 },
};

// Reconstruct multi-select covered constraints on multiplayer clients where functions cannot be JSON-serialized.
export function buildCoveredLegalNext(game, playerId, request) {
  if (typeof request.cardSelection?.legalNext === "function") {
    return request.cardSelection.legalNext;
  }
  const choiceIds = (request.choices ?? []).filter(c => c.value != null).map(c => String(c.value));
  const skillId = request.skillId;
  if (skillId === "mirrorMoon") {
    // Butterfly Dancer Mirror Moon: 2 cocoons sharing at least one element.
    return chosenIds => {
      const remaining = choiceIds.filter(id => !chosenIds.includes(id));
      if (!chosenIds.length) {
        return remaining.filter(id => {
          const c = game.cards.get(id);
          const els = c?.getTraits?.({ game, playerId })?.elements ?? [];
          return remaining.some(otherId => otherId !== id && (game.cards.get(otherId)?.getTraits?.({ game, playerId })?.elements ?? []).some(e => els.includes(e)));
        });
      }
      const first = game.cards.get(chosenIds[0]);
      const firstEls = first?.getTraits?.({ game, playerId })?.elements ?? [];
      return remaining.filter(id => (game.cards.get(id)?.getTraits?.({ game, playerId })?.elements ?? []).some(e => firstEls.includes(e)));
    };
  }
  return chosenIds => choiceIds.filter(id => !chosenIds.includes(id));
}

export function createDecisionQueue() {
  let steps = [];
  let pendingMainAction = null;

  return {
    clear() {
      steps = [];
      pendingMainAction = null;
    },
    enqueue(step) {
      steps.push(step);
    },
    enqueueMany(list) {
      for (const step of list) steps.push(step);
    },
    setMainAction(entry) {
      pendingMainAction = entry;
    },
    consumeMainAction(game, playerId) {
      if (!pendingMainAction) return null;
      const entry = pendingMainAction;
      if (entry.playerId !== playerId) return null;
      const legal = game.legalSkillActions?.(playerId)?.find(item => item.skillId === entry.skillId);
      if (!legal) {
        pendingMainAction = null;
        return null;
      }
      const targets = legal.spec?.targets ?? [];
      const wanted = entry.action?.targetIds ?? [];
      if (wanted.length && !wanted.every(id => targets.includes(id))) {
        pendingMainAction = null;
        return null;
      }
      pendingMainAction = null;
      return entry.action;
    },
    // Attempt to satisfy an incoming request from the queue.
    // Unrelated intervening prompts (e.g. energyChoice between darkMoonSlash count & darkMoonSelect)
    // pass through without discarding queued steps; mismatched/stale steps are dropped cleanly.
    consume(request, game) {
      if (!steps.length || !request) return { hit: false };
      const seat = request.playerId ?? request.player?.id ?? request.actor?.id;
      const idx = steps.findIndex(step =>
        step.playerId === seat
        && step.skillId === request.skillId
        && (!step.type || step.type === request.type)
        && (step.pile == null || (request.meta?.pile ?? null) === step.pile),
      );
      if (idx < 0) return { hit: false };
      const [step] = steps.splice(idx, 1);

      if (request.type === "playerChoice") {
        const validIds = (request.choices ?? []).map(c => c.value);
        if (validIds.includes(step.value)) return { hit: true, value: step.value };
        this.clear();
        return { hit: false };
      }

      if (request.type === "cardChoice") {
        const hand = game.player(seat).hand;
        const cardIds = Array.isArray(step.cardIds) ? step.cardIds : [];
        const indexes = cardIds.map(id => hand.findIndex(c => c.id === id));
        if (indexes.some(i => i < 0) || new Set(indexes).size !== indexes.length) {
          this.clear();
          return { hit: false };
        }
        const validSet = new Set(request.valid ?? []);
        const validCardIdSet = new Set(request.validCardIds ?? []);
        const ok = request.validCardIds
          ? cardIds.every(id => validCardIdSet.has(id)) && cardIds.length === (request.count ?? cardIds.length)
          : indexes.every(i => validSet.has(i)) && indexes.length === (request.count ?? indexes.length);
        if (ok) return { hit: true, value: indexes, cardIds };
        this.clear();
        return { hit: false };
      }

      if (request.type === "effectChoice") {
        if (step.value === null) {
          if (request.choices?.some(c => c.value === null)) return { hit: true, value: null };
          this.clear();
          return { hit: false };
        }
        if (request.choices?.some(c => c.value === step.value)) {
          return { hit: true, value: step.value };
        }
        this.clear();
        return { hit: false };
      }

      return { hit: false };
    },
  };
}

function getAttackTargetsForCard(game, playerId, card) {
  if (!card || typeof card.legalTargets !== "function") return [];
  const player = game.player(playerId);
  return card.legalTargets({ game, actor: player }).filter(id =>
    card.type !== "attack" || game.canAttackTarget(playerId, id),
  );
}

// Inspect an incoming human decision request and determine if one of our streamlined
// UX flows applies (direct card->target, count-via-tray, count-via-hand, or covered tray).
export function classifySmartDecision(request, game) {
  if (!request || !game || request.blockedReason) return null;
  const playerId = request.playerId ?? request.player?.id ?? null;
  if (playerId == null) return null;
  const player = game.player(playerId);
  if (!player) return null;

  // --- Pattern A: Single Hand Card -> Direct Target (zero confirm button) ---
  if (request.type === "cardChoice" && (request.count ?? 1) === 1) {
    if (request.skillId === "oracleAttack" || request.skillId === "fairyAttackCard") {
      const followSkillId = request.skillId === "oracleAttack" ? "oracleTarget" : "fairyAttackTarget";
      return {
        kind: "handThenTarget",
        followSkillId,
        targetsForCard: card => getAttackTargetsForCard(game, playerId, card),
        hintPrefix: request.skillId === "oracleAttack" ? "神谕" : "妖精秘术",
      };
    }
    if (request.skillId === "substituteDoll") {
      const allies = game.players.filter(p => p.team === player.team && p.id !== player.id).map(p => p.id);
      if (allies.length) {
        return {
          kind: "handThenTarget",
          followSkillId: "substituteDoll",
          targetsForCard: () => allies,
          hintPrefix: "替身玩偶",
        };
      }
    }
  }

  // --- Pattern C: Count -> Covered Cards Collapse (pick covered cards directly in upper tray!) ---
  if (request.type === "numberChoice" && Array.isArray(request.choices)) {
    if (request.skillId === "darkMoonSlash") {
      const moons = player.covered.filter(c => c.location?.pile === "darkMoon");
      const maxN = Math.max(0, ...request.choices.map(c => Number(c.value) || 0));
      const optional = request.choices.some(c => c.value === 0);
      if (moons.length && maxN >= 1) {
        return {
          kind: "countViaCoveredTray",
          pile: "darkMoon",
          cards: moons,
          min: 1,
          max: Math.min(maxN, moons.length),
          optional,
          declineValue: 0,
          declineLabel: "不发动",
          confirmLabel: "确认增伤",
          title: "暗月斩：直接选择移除的暗月（1水晶，每张+1伤）",
          followSkillId: "darkMoonSelect",
        };
      }
    }
    if (request.skillId === "concertoCount") {
      const notes = player.covered.filter(c => c.location?.pile === "notes");
      const maxN = Math.max(0, ...request.choices.map(c => Number(c.value) || 0));
      if (notes.length && maxN >= 1) {
        return {
          kind: "countViaCoveredTray",
          pile: "notes",
          cards: notes,
          min: 1,
          max: Math.min(maxN, notes.length),
          optional: false,
          confirmLabel: "确认移除",
          title: "普罗旺斯协奏曲：直接选择要移除的音符",
          followSkillId: "concertoNote",
        };
      }
    }

    // --- Pattern D: Count -> Hand Cards Collapse (pick hand cards directly!) ---
    if (request.skillId === "waterShadow") {
      const maxN = Math.max(0, ...request.choices.map(c => Number(c.value) || 0));
      const optional = request.choices.some(c => c.value === 0);
      const valid = player.hand.flatMap((c, idx) =>
        c.getTraits({ game, playerId }).elements.includes("water") ? [idx] : [],
      );
      if (valid.length && maxN >= 1) {
        return {
          kind: "countViaHand",
          title: "水影：直接选择明弃的水系牌",
          valid,
          min: 1,
          max: Math.min(maxN, valid.length),
          optional,
          declineValue: 0,
          declineLabel: "不弃水系牌",
          confirmLabel: "确认明弃",
          followSkillId: "waterShadow",
        };
      }
    }
    if (request.skillId === "darkBarrier" && request.choices.every(c => typeof c.value === "number")) {
      const mode = request.context?.mode;
      const maxN = Math.max(0, ...request.choices.map(c => Number(c.value) || 0));
      const predicate = mode === "spell"
        ? c => c.type === "spell"
        : mode === "thunder"
          ? c => c.getTraits({ game, playerId }).elements.includes("thunder")
          : null;
      if (predicate && maxN >= 1) {
        const valid = player.hand.flatMap((c, idx) => predicate(c) ? [idx] : []);
        if (valid.length) {
          return {
            kind: "countViaHand",
            title: `暗之障壁：直接选择明弃的${mode === "spell" ? "法术" : "雷系"}牌`,
            valid,
            min: 1,
            max: Math.min(maxN, valid.length),
            optional: false,
            confirmLabel: "确认明弃",
            followSkillId: "darkBarrier",
          };
        }
      }
    }
  }

  // --- Patterns B, E, F: All Own Covered-Card Choices in Parallel Upper Tray ---
  if (request.type === "effectChoice" && Array.isArray(request.choices)) {
    const cardChoices = request.choices.filter(c => c.value != null && game.cards?.has(c.value));
    if (!cardChoices.length) return null;
    const cards = cardChoices.map(c => game.cards.get(c.value)).filter(Boolean);
    const allOwnCovered = cards.every(c => c.location?.zone === "covered" && c.location?.playerId === playerId);
    if (!allOwnCovered) return null;

    const pile = request.meta?.pile ?? cards[0]?.location?.pile ?? null;
    const allPileCards = pile
      ? player.covered.filter(c => c.location?.pile === pile)
      : player.covered;
    const skillMeta = resolveSkillMeta(game, playerId, request.skillId, request.timing ?? null);
    const title = formatDecisionTitle(request, skillMeta, game);
    const nullChoice = request.choices.find(c => c.value === null);

    // Pattern B1: Magic Archer Multi-Shot (wind charge + enemy target in ONE step!)
    if (request.skillId === "multiShot") {
      const lastTarget = player.hero.state?.lastTarget;
      const enemies = game.players
        .filter(p => p.team !== player.team && p.id !== lastTarget && game.canAttackTarget(playerId, p.id))
        .map(p => p.id);
      if (enemies.length) {
        return {
          kind: "coveredThenMainAction",
          title: "多重射击：选择 1 张风充能，再直接点击敌人攻击",
          cards,
          showAllPileCards: allPileCards,
          optional: Boolean(nullChoice),
          declineLabel: nullChoice?.label ?? "不发动",
          directTargetsFor: () => enemies,
          followMainSkillId: "multiShotAttack",
        };
      }
    }

    // Pattern B2: Mystic True Word (word covered card -> direct legal target!)
    if (request.skillId === "trueWordCard") {
      return {
        kind: "coveredThenTarget",
        title: "真言术：选择 1 张言灵，再直接点击目标",
        cards,
        showAllPileCards: allPileCards,
        optional: Boolean(nullChoice),
        declineLabel: nullChoice?.label ?? "不发动",
        directTargetsFor: ids => {
          const card = game.cards.get(ids[0]);
          return getAttackTargetsForCard(game, playerId, card);
        },
        followSkillId: "trueWordTarget",
      };
    }

    // Pattern B3: Moon Goddess Moon Cycle (darkMoon -> direct heal target!)
    if (request.skillId === "moonCycle") {
      const allTargetIds = game.players.map(p => p.id);
      return {
        kind: "coveredThenTarget",
        title: "月之轮回：选择 1 张暗月，再直接点击治疗目标",
        cards,
        showAllPileCards: allPileCards,
        optional: Boolean(nullChoice),
        declineLabel: nullChoice?.label ?? "不发动",
        directTargetsFor: () => allTargetIds,
        followSkillId: "moonCycle",
      };
    }

    // Pattern E: Over-limit covered trim (select ALL excess cards at once!)
    const trimMeta = TRIM_COVERED_LIMITS[request.skillId];
    if (trimMeta) {
      const excess = Math.max(1, allPileCards.length - trimMeta.limit);
      return {
        kind: "coveredTray",
        title: `${title}（需移除 ${excess} 张）`,
        pile,
        cards,
        showAllPileCards: allPileCards,
        min: excess,
        max: excess,
        optional: false,
        confirmLabel: "确认移除",
        legalNext: null,
        queueRemaining: excess > 1,
        finishWithNullWhenShort: false,
      };
    }

    // Pattern F: Grouped multi-select covered (selectCovered) OR single covered choice
    const cardSel = request.cardSelection ?? request.meta ?? null;
    const isMulti = Boolean(
      (request.cardSelection?.grouped || (request.meta?.max ?? 1) > 1)
      && (cardSel?.max ?? 1) > 1
      && (request.meta?.selectedCount ?? 0) === 0,
    );
    const min = isMulti ? Math.max(1, Number(cardSel.min ?? 1)) : 1;
    const max = isMulti ? Math.min(Number(cardSel.max ?? cards.length), cards.length) : 1;

    return {
      kind: "coveredTray",
      title,
      pile,
      cards,
      showAllPileCards: allPileCards,
      min,
      max,
      optional: Boolean(nullChoice),
      declineLabel: nullChoice?.label ?? "不发动",
      confirmLabel: "确认",
      legalNext: isMulti ? buildCoveredLegalNext(game, playerId, request) : null,
      queueRemaining: isMulti,
      finishWithNullWhenShort: isMulti && min < max,
    };
  }

  return null;
}

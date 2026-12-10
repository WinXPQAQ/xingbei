// Unified staging window for all 141 active skills across 72 heroes.
// Hybrid commit rhythm:
// - Fixed 1-target skills without modes commit directly when clicking a legal target (once cards are valid).
// - 0-target, multi-target, variable-target, and multi-mode skills confirm explicitly via "确认发动".
import { cardSets, targetCounts } from "/src/card-sets.js";
import { ACTION_TYPE_LABELS, getSkillSummaryHtml } from "/web/skill-catalog.js";

function formatCountRange(counts) {
  const unique = [...new Set(counts)].sort((a, b) => a - b);
  if (!unique.length) return "0";
  const min = unique[0], max = unique.at(-1);
  return min === max ? String(min) : `${min}–${max}`;
}

export function openSkillCast({ game, humanId, entry, session, arena, director, onChange }) {
  const player = game.player(humanId);
  const skillId = entry.skillId;
  const rawModes = entry.spec.modes ?? null;

  function evaluateMode(modeValue) {
    const spec = game.skillActionSpec(humanId, modeValue == null ? { skillId } : { skillId, mode: modeValue });
    if (!spec) return { feasible: false, reason: "当前不可用", spec: null, validSets: [] };
    if (spec.energy && !game.canPayEnergy(humanId, spec.energy)) {
      return { feasible: false, reason: "能量不足", spec, validSets: [] };
    }
    const targetPool = spec.targets ?? [];
    const sets = cardSets(player.hand, spec)
      .map(cards => cards.map(card => player.hand.indexOf(card)))
      .filter(set => targetCounts(spec, set.length).some(count => targetPool.length >= count));
    if (!sets.length) {
      const hasAnyCards = cardSets(player.hand, spec).length > 0;
      return { feasible: false, reason: hasAnyCards ? "无合法目标" : "手牌不足", spec, validSets: [] };
    }
    return { feasible: true, reason: "", spec, validSets: sets };
  }

  const modeChecks = rawModes
    ? rawModes.map(item => ({ ...item, ...evaluateMode(item.value) }))
    : null;
  let currentMode = modeChecks
    ? (modeChecks.find(item => item.feasible)?.value ?? modeChecks[0]?.value)
    : undefined;
  let selectedCardIds = [];
  let selectedTargetIds = [];

  const panel = document.createElement("section");
  panel.className = "skill-cast-bar";
  panel.setAttribute("role", "region");
  panel.setAttribute("aria-label", `${entry.name} 技能释放配置`);

  const previousFocus = document.activeElement;
  let done = false;

  return session.wait(resolve => {
    function finish(result) {
      if (done) return;
      done = true;
      if (result) director?.captureHand();
      resolve(result);
    }

    function compute() {
      const check = currentMode !== undefined
        ? (modeChecks?.find(item => item.value === currentMode) ?? evaluateMode(currentMode))
        : evaluateMode(undefined);
      const spec = check.spec ?? entry.spec;
      const hand = player.hand;
      const validSets = check.validSets ?? [];
      const needsCards = (spec.cardCount ?? 0) > 0 || !!spec.cardCounts?.length;
      const cardCountsAllowed = [...new Set(validSets.map(set => set.length))].sort((a, b) => a - b);
      const maxCards = cardCountsAllowed.length ? cardCountsAllowed.at(-1) : 0;

      // Drop selected cards that are no longer part of any feasible set after a mode switch.
      selectedCardIds = selectedCardIds.filter(id => hand.some(card => card.id === id));
      let selectedIndexes = selectedCardIds.map(id => hand.findIndex(card => card.id === id));
      if (needsCards && selectedIndexes.length && !validSets.some(set => selectedIndexes.every(i => set.includes(i)))) {
        selectedCardIds = [];
        selectedIndexes = [];
      }

      const cardsValid = !needsCards || validSets.some(
        set => set.length === selectedIndexes.length && set.every(index => selectedIndexes.includes(index)),
      );

      const allCardIndexes = [...new Set(validSets.flat())];
      const availableCardIndexes = !needsCards
        ? []
        : maxCards === 1
          ? allCardIndexes
          : allCardIndexes.filter(index =>
              selectedIndexes.includes(index) ||
              validSets.some(set => set.includes(index) && selectedIndexes.every(i => set.includes(i))),
            );

      const targetPool = spec.targets ?? [];
      const rawAllowedTargets = cardsValid
        ? targetCounts(spec, selectedCardIds.length)
        : [...new Set(validSets.flatMap(set => targetCounts(spec, set.length)))];
      const allowedTargetCounts = [...new Set(rawAllowedTargets.filter(count => count <= targetPool.length))].sort((a, b) => a - b);
      const maxTargets = allowedTargetCounts.length ? allowedTargetCounts.at(-1) : 0;

      selectedTargetIds = selectedTargetIds.filter(id => targetPool.includes(id)).slice(0, maxTargets);

      const targetsValid = allowedTargetCounts.includes(selectedTargetIds.length);
      const hasModes = !!modeChecks?.length;
      const staticTargetCounts = spec.targetCountsByCardCount ? null : (spec.targetCounts ?? [spec.targetCount ?? 1]);
      const fixedSingleTarget = !hasModes && staticTargetCounts?.length === 1 && staticTargetCounts[0] === 1;
      const directTargetCommit = fixedSingleTarget && cardsValid;
      const canConfirm = check.feasible && cardsValid && targetsValid;

      // Board targets are clickable once cards are valid (or immediately if no cards are required),
      // and for multi-mode / multi-target skills we allow selecting targets freely as long as maxTargets > 0.
      const targetsInteractive = maxTargets > 0 && (cardsValid || !needsCards);
      const clickableTargets = !targetsInteractive
        ? []
        : selectedTargetIds.length >= maxTargets && maxTargets > 1
          ? [...selectedTargetIds]
          : targetPool;

      return {
        spec,
        check,
        needsCards,
        cardCountsAllowed,
        maxCards,
        validSets,
        selectedIndexes,
        availableCardIndexes,
        cardsValid,
        targetPool,
        allowedTargetCounts,
        maxTargets,
        targetsValid,
        hasModes,
        fixedSingleTarget,
        directTargetCommit,
        canConfirm,
        clickableTargets,
      };
    }

    let snapshot = compute();

    function syncAndPaint() {
      snapshot = compute();
      paintPanel();
      onChange(controller);
    }

    function toggleCard(index) {
      if (!snapshot.needsCards) return;
      const card = player.hand[index];
      if (!card) return;
      const already = selectedCardIds.includes(card.id);
      if (already) {
        selectedCardIds = selectedCardIds.filter(id => id !== card.id);
      } else {
        if (!snapshot.availableCardIndexes.includes(index)) return;
        if (snapshot.maxCards === 1) selectedCardIds = [card.id];
        else selectedCardIds = [...selectedCardIds, card.id];
      }
      syncAndPaint();
    }

    function toggleTarget(targetId) {
      if (targetId === null) { finish(null); return; }
      if (!snapshot.clickableTargets.includes(targetId)) return;
      if (snapshot.directTargetCommit) {
        finish({ mode: currentMode, cardIds: [...selectedCardIds], targetIds: [targetId] });
        return;
      }
      if (selectedTargetIds.includes(targetId)) {
        selectedTargetIds = selectedTargetIds.filter(id => id !== targetId);
      } else if (snapshot.maxTargets === 1) {
        selectedTargetIds = [targetId];
      } else if (selectedTargetIds.length < snapshot.maxTargets) {
        selectedTargetIds = [...selectedTargetIds, targetId];
      }
      syncAndPaint();
    }

    function paintPanel() {
      const { spec, needsCards, cardCountsAllowed, cardsValid, allowedTargetCounts, maxTargets, targetsValid, fixedSingleTarget, directTargetCommit, canConfirm } = snapshot;
      const typeLabel = ACTION_TYPE_LABELS[spec.type] ?? "技能";
      const summaryHtml = getSkillSummaryHtml(player.hero.id, skillId);
      const costs = [];
      if (spec.energy === "gem") costs.push('<span class="cast-badge cost-gem"><img src="/assets/stones/gem.png" alt="">1宝石</span>');
      if (spec.energy === "crystal") costs.push('<span class="cast-badge cost-crystal"><img src="/assets/stones/crystal.png" alt="">1水晶</span>');
      if (spec.healingCost) costs.push(`<span class="cast-badge cost-heal">${spec.healingCost}治疗</span>`);

      const steps = [];
      if (modeChecks?.length) {
        steps.push(`<span class="cast-step done">效果已选</span>`);
      }
      if (needsCards) {
        const range = formatCountRange(cardCountsAllowed);
        steps.push(`<span class="cast-step${cardsValid ? " done" : " active"}">手牌 ${selectedCardIds.length}/${range} 张</span>`);
      }
      if (maxTargets > 0) {
        const range = formatCountRange(allowedTargetCounts);
        const label = directTargetCommit
          ? "点击合法角色直接释放"
          : fixedSingleTarget
            ? "选牌后点击合法角色释放"
            : `目标 ${selectedTargetIds.length}/${range} 名`;
        steps.push(`<span class="cast-step${targetsValid ? " done" : (cardsValid ? " active" : "")}">${label}</span>`);
      }
      if (!needsCards && maxTargets === 0 && !modeChecks?.length) {
        steps.push('<span class="cast-step done">无需选牌与目标，确认后发动</span>');
      }

      panel.replaceChildren();

      const head = document.createElement("div");
      head.className = "cast-header";
      head.innerHTML = `<span class="cast-type type-${spec.type}">${typeLabel}</span><strong class="cast-title">${entry.name}</strong><span class="cast-costs">${costs.join("")}</span>`;
      panel.append(head);

      if (summaryHtml) {
        const desc = document.createElement("p");
        desc.className = "cast-summary";
        desc.innerHTML = summaryHtml;
        panel.append(desc);
      }

      if (modeChecks?.length) {
        const modeRow = document.createElement("div");
        modeRow.className = "cast-modes";
        modeRow.setAttribute("role", "radiogroup");
        modeRow.setAttribute("aria-label", `${entry.name}效果选项`);
        for (const item of modeChecks) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = `cast-mode-btn${item.value === currentMode ? " selected" : ""}`;
          btn.disabled = !item.feasible;
          btn.setAttribute("aria-pressed", String(item.value === currentMode));
          btn.textContent = item.feasible ? item.label : `${item.label}（${item.reason}）`;
          btn.addEventListener("click", () => {
            if (!item.feasible || item.value === currentMode) return;
            currentMode = item.value;
            syncAndPaint();
          });
          modeRow.append(btn);
        }
        panel.append(modeRow);
      }

      const footer = document.createElement("div");
      footer.className = "cast-footer";
      const status = document.createElement("div");
      status.className = "cast-steps";
      status.innerHTML = steps.join('<span class="cast-sep">·</span>');
      footer.append(status);

      const buttons = document.createElement("div");
      buttons.className = "cast-actions";
      if (!fixedSingleTarget) {
        const confirmBtn = document.createElement("button");
        confirmBtn.type = "button";
        confirmBtn.className = "primary-action";
        confirmBtn.textContent = "确认发动";
        confirmBtn.disabled = !canConfirm;
        confirmBtn.addEventListener("click", () => {
          if (snapshot.canConfirm) {
            finish({ mode: currentMode, cardIds: [...selectedCardIds], targetIds: [...selectedTargetIds] });
          }
        });
        buttons.append(confirmBtn);
      }
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "ghost";
      cancelBtn.textContent = "取消";
      cancelBtn.addEventListener("click", () => finish(null));
      buttons.append(cancelBtn);

      footer.append(buttons);
      panel.append(footer);
    }

    const controller = {
      get skillId() { return skillId; },
      get name() { return entry.name; },
      get handChoice() {
        if (!snapshot.needsCards) return null;
        return {
          valid: snapshot.availableCardIndexes,
          selected: new Set(snapshot.selectedIndexes),
          select: toggleCard,
          cancel: () => finish(null),
        };
      },
      get targetChoice() {
        if (!snapshot.clickableTargets.length) return null;
        return {
          targets: snapshot.clickableTargets,
          selectedTargets: [...selectedTargetIds],
          resolve: toggleTarget,
        };
      },
      get selectedCard() {
        return snapshot.selectedIndexes.length === 1 ? snapshot.selectedIndexes[0] : null;
      },
      get pendingChoice() {
        return {
          type: "skillCast",
          skillId,
          title: entry.name,
          mode: currentMode ?? null,
          selectedCards: [...snapshot.selectedIndexes],
          selectedTargets: [...selectedTargetIds],
          directTargetCommit: snapshot.directTargetCommit,
          canConfirm: snapshot.canConfirm,
        };
      },
      get hintText() {
        if (snapshot.needsCards && !snapshot.cardsValid) {
          return `${entry.name}：选择 ${formatCountRange(snapshot.cardCountsAllowed)} 张手牌`;
        }
        if (snapshot.directTargetCommit) return `${entry.name}：点击合法角色直接释放`;
        if (snapshot.maxTargets > 0 && !snapshot.targetsValid) {
          return `${entry.name}：选择 ${formatCountRange(snapshot.allowedTargetCounts)} 名目标`;
        }
        return `${entry.name}：确认发动或取消`;
      },
      cancel() { finish(null); },
    };

    arena.append(panel);
    syncAndPaint();

    return () => {
      panel.remove();
      onChange(null);
      previousFocus?.focus?.();
    };
  });
}

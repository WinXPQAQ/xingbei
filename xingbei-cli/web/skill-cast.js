// Unified staging window for all active skills across 72+ heroes.
// - Structured pickers for compound multi-parameter skills (e.g. Plague Mage Death Touch,
//   Bard Dissonance, Holy Archer Holy Burst, Adventurer Deception/Paradise, numeric-tier modes).
// - Live inline confirmation banner ("消耗… 弃… 对… 造成…，是否确定？") with "确定" / "取消"
//   for all explicit-confirm skills (modes, variable cards/targets, multi-target, 0-target).
// - Fast direct target commit preserved for simple fixed 1-target skills with fixed card count.
import { CARD_NAMES, ELEMENT_NAMES } from "../src/cards.js";
import { cardSets, targetCounts } from "../src/card-sets.js";
import { ACTION_TYPE_LABELS, getSkillSummaryHtml } from "./skill-catalog.js";

function formatCountRange(counts) {
  const unique = [...new Set(counts)].sort((a, b) => a - b);
  if (!unique.length) return "0";
  const min = unique[0], max = unique.at(-1);
  return min === max ? String(min) : `${min}–${max}`;
}

function formatPlayerLabel(game, id) {
  const p = game.player(id);
  return `${p.name}·${p.hero.name}`;
}

function formatTargetsList(game, targetIds) {
  return targetIds.map(id => formatPlayerLabel(game, id)).join("、");
}

function formatStonePair(gem, crystal) {
  const parts = [];
  if (gem > 0) parts.push(`${gem}宝石`);
  if (crystal > 0) parts.push(`${crystal}水晶`);
  return parts.join("、") || "0星石";
}

function formatStoneIconsHtml(gem, crystal) {
  return (
    Array.from({ length: gem }, () => '<img class="stone-icon" src="/assets/stones/gem.png" alt="宝石">').join("") +
    Array.from({ length: crystal }, () => '<img class="stone-icon" src="/assets/stones/crystal.png" alt="水晶">').join("")
  );
}

function formatCardsPhrase(game, playerId, cards) {
  if (!cards.length) return "";
  const elemSets = cards.map(c => c.getTraits({ game, playerId, purpose: "cost" }).elements);
  const shared = elemSets.reduce((acc, list) => acc.filter(e => list.includes(e)), elemSets[0] ?? []);
  if (cards.length >= 2 && shared.length === 1) {
    return `弃 ${cards.length} 张${ELEMENT_NAMES[shared[0]]}系同系牌`;
  }
  if (cards.length === 1) {
    const c = cards[0];
    const elems = elemSets[0].map(e => ELEMENT_NAMES[e]).join("/");
    return `弃 1 张${elems ? `${elems}系` : ""}牌（${CARD_NAMES[c.name] ?? c.name}）`;
  }
  return `弃 ${cards.length} 张手牌`;
}

// Pure confirmation summary builder shared by skill-cast UI and unit tests.
export function buildSkillCastConfirmation({
  game,
  playerId,
  skillId,
  entryName,
  spec,
  mode,
  selectedCards = [],
  selectedTargetIds = [],
}) {
  const targetText = formatTargetsList(game, selectedTargetIds);
  const cardCount = selectedCards.length;

  if (skillId === "deathTouch" && typeof mode === "string") {
    const [element, countStr, healingStr] = mode.split(":");
    const count = Number(countStr);
    const healing = Number(healingStr);
    const damage = healing + count - 3;
    const elemName = ELEMENT_NAMES[element] ?? element;
    return `消耗 ${healing} 治疗，弃 ${count} 张 ${elemName} 系同系牌，对 ${targetText} 造成 ${damage} 点法术伤害，是否确定？`;
  }

  if (skillId === "deception" && typeof mode === "string") {
    const elemName = ELEMENT_NAMES[mode] ?? mode;
    return `弃 ${cardCount} 张同系牌，发动 ${elemName} 系攻击（获得 1 水晶），目标：${targetText}，是否确定？`;
  }

  if (skillId === "adventurerParadise" && typeof mode === "string") {
    const [gem, crystal] = mode.split(":").map(Number);
    return `从战绩区取出 ${formatStonePair(gem, crystal)} 交给 ${targetText}，是否确定？`;
  }

  if (skillId === "dissonance" && typeof mode === "string") {
    const [kind, countStr] = mode.split(":");
    const n = Number(countStr);
    const verb = kind === "draw" ? "摸" : "弃";
    return `移除 ${n} 灵感并重置，与 ${targetText} 各${verb} ${n - 1} 张牌，是否确定？`;
  }

  if (skillId === "holyBurst" && typeof mode === "string") {
    if (mode === "support") {
      return `摸 1 牌、移除 1 治疗、信仰 +1，令 ${targetText} +1 治疗，是否确定？`;
    }
    const n = Number(mode.split(":")[1] ?? 1);
    return `移除 ${n} 治疗并弃 ${n} 张牌，对 ${targetText} 造成攻击伤害，是否确定？`;
  }

  if (skillId === "thunderScatter" && mode != null) {
    const n = Number(mode);
    return `移除 ${n} 张雷充能，对 ${targetText} 造成 ${n} 点法术伤害（其余对手各 1 点），是否确定？`;
  }

  if (skillId === "divineSpur" && mode != null) {
    const n = Number(mode);
    return `消耗 1 水晶与 ${n} 裁决，令 ${targetText} 各摸 1 张牌（随后自弃 ${n} 张牌），是否确定？`;
  }

  if (skillId === "holyOracle" && mode != null) {
    const n = Number(mode);
    return `移除 ${n} 圣印，令 ${targetText} +${n} 治疗（自弃 1 牌并 +1 攻击行动），是否确定？`;
  }

  if (skillId === "bloodLament" && mode != null) {
    const n = Number(mode);
    return `弃 1 张血之悲鸣牌，对 ${targetText} 与自己各造成 ${n} 点法术伤害，是否确定？`;
  }

  if (skillId === "lunarEclipse" && typeof mode === "string") {
    if (mode === "turn") {
      return `消耗 1 宝石并移除 3 石化，获得额外攻击行动与额外回合，是否确定？`;
    }
    const n = Number(mode.split(":")[1] ?? 0);
    return `消耗 1 宝石、移除 ${n} 新月（石化 +1、弃 1 牌），对 ${targetText} 造成 ${n + 1} 点法术伤害，是否确定？`;
  }

  if (skillId === "arcaneCodex") {
    return `消耗 1 宝石，弃 ${cardCount} 张不同系牌，对 ${targetText} 造成 ${cardCount - 1} 点法术伤害，是否确定？`;
  }

  if (skillId === "holyCodex") {
    return `消耗 1 宝石，弃 ${cardCount} 张同系牌，令 ${targetText} 各 +2 治疗并自受 ${cardCount - 1} 点法术伤害，是否确定？`;
  }

  if (skillId === "starRing") {
    const allNames = [formatPlayerLabel(game, playerId), ...selectedTargetIds.map(id => formatPlayerLabel(game, id))].join("、");
    return `弃 ${cardCount} 张地系牌，令 ${allNames} 各 +1 治疗并摸 1 牌（+1 法术行动），是否确定？`;
  }

  if (skillId === "angelBlessing") {
    const giveCount = selectedTargetIds.length === 1 ? 2 : 1;
    return `弃 1 张水系牌，令 ${targetText} 各交给自己 ${giveCount} 张牌，是否确定？`;
  }

  if (skillId === "sacredDomain") {
    if (mode === "damage") {
      return `消耗 1 水晶、1 治疗，暗弃 2 张手牌，对 ${targetText} 造成 2 点法术伤害，是否确定？`;
    }
    return `消耗 1 水晶，暗弃 2 张手牌，自己 +2 治疗、${targetText} +1 治疗，是否确定？`;
  }

  // Generic structured confirmation for all remaining explicit-confirm skills.
  const parts = [];
  if (spec.energy === "gem") parts.push("消耗 1 宝石");
  else if (spec.energy === "crystal") parts.push("消耗 1 水晶");
  if (spec.healingCost) parts.push(`消耗 ${spec.healingCost} 治疗`);
  if (selectedCards.length) parts.push(formatCardsPhrase(game, playerId, selectedCards));
  const modeLabel = spec.modes?.find(m => m.value === mode)?.label;
  if (modeLabel) parts.push(modeLabel);
  if (selectedTargetIds.length) parts.push(`目标：${targetText}`);
  const summary = parts.length ? parts.join("，") : `发动【${entryName}】`;
  return `${summary}，是否确定？`;
}

// Structured mode-picker descriptor for skills with verbose or multi-axis modes.
function parseStructuredModeMeta(skillId, modeChecks) {
  if (!modeChecks?.length) return null;

  if (skillId === "dissonance") {
    const counts = [...new Set(modeChecks.map(m => Number(m.value.split(":")[1])))].sort((a, b) => a - b);
    const kinds = [
      { value: "draw", label: "双方摸牌" },
      { value: "discard", label: "双方弃牌" },
    ];
    return { kind: "dissonance", counts, kinds };
  }

  if (skillId === "holyBurst") {
    const support = modeChecks.find(m => m.value === "support") ?? null;
    const attackLevels = modeChecks
      .filter(m => m.value.startsWith("attack:"))
      .map(m => ({ ...m, n: Number(m.value.split(":")[1]) }))
      .sort((a, b) => a.n - b.n);
    return { kind: "holyBurst", support, attackLevels };
  }

  if (skillId === "adventurerParadise") {
    return {
      kind: "stones",
      items: modeChecks.map(m => {
        const [gem, crystal] = m.value.split(":").map(Number);
        return { ...m, gem, crystal };
      }),
    };
  }

  if (skillId === "deception") {
    return {
      kind: "deception",
      items: modeChecks.map(m => ({
        ...m,
        shortLabel: `${ELEMENT_NAMES[m.value] ?? m.value}系${m.value === "dark" ? "(3牌)" : ""}`,
      })),
    };
  }

  if (skillId === "thunderScatter") {
    return { kind: "numeric", label: "移除雷充能：", unit: "张", items: modeChecks.map(m => ({ ...m, shortLabel: `${m.value}张` })) };
  }
  if (skillId === "divineSpur") {
    return { kind: "numeric", label: "消耗裁决：", unit: "", items: modeChecks.map(m => ({ ...m, shortLabel: `${m.value}裁决` })) };
  }
  if (skillId === "holyOracle") {
    return { kind: "numeric", label: "移除圣印：", unit: "", items: modeChecks.map(m => ({ ...m, shortLabel: `${m.value}圣印` })) };
  }
  if (skillId === "bloodLament") {
    return { kind: "numeric", label: "双方各受法伤：", unit: "", items: modeChecks.map(m => ({ ...m, shortLabel: `${m.value}点` })) };
  }
  if (skillId === "lunarEclipse") {
    const turnItem = modeChecks.find(m => m.value === "turn") ?? null;
    const damageItems = modeChecks
      .filter(m => m.value.startsWith("damage:"))
      .map(m => {
        const n = Number(m.value.split(":")[1]);
        return { ...m, n, shortLabel: `${n}新月(${n + 1}伤)` };
      })
      .sort((a, b) => a.n - b.n);
    return { kind: "lunarEclipse", turnItem, damageItems };
  }

  return null;
}

// Dedicated intuitive staging flow for Plague Mage's Death Touch (死亡之触):
// Pick >=2 same-element hand cards -> pick healing count -> pick target -> inline confirm summary ("确定" / "取消").
function openDeathTouchCast({ game, humanId, entry, session, arena, director, onChange }) {
  const player = game.player(humanId);
  const skillId = entry.skillId;
  const rawModes = entry.spec.modes ?? [];
  const parsedModes = rawModes.map(m => {
    const [element, countStr, healingStr] = m.value.split(":");
    return { value: m.value, element, count: Number(countStr), healing: Number(healingStr) };
  });
  const modeLookup = new Map(parsedModes.map(m => [m.value, m]));
  const feasibleElements = [...new Set(parsedModes.map(m => m.element))];
  const healingRange = [...new Set(parsedModes.map(m => m.healing))].sort((a, b) => a - b);
  const targetPool = entry.spec.targets ?? [];

  let selectedCardIds = [];
  let chosenElement = null;
  let selectedHealing = healingRange.length === 1 ? healingRange[0] : null;
  let selectedTargetIds = [];

  const panel = document.createElement("section");
  panel.className = "skill-cast-bar";
  panel.dataset.skillId = skillId;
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

    function cardFeasibleElements(card) {
      const elems = card.getTraits({ game, playerId: humanId, purpose: "cost" }).elements;
      return elems.filter(e => feasibleElements.includes(e));
    }

    function compute() {
      const hand = player.hand;
      selectedCardIds = selectedCardIds.filter(id => hand.some(c => c.id === id));
      const selectedCards = selectedCardIds.map(id => hand.find(c => c.id === id)).filter(Boolean);
      const selectedIndexes = selectedCards.map(c => hand.indexOf(c));

      let sharedElements = [...feasibleElements];
      for (const card of selectedCards) {
        const cardElems = cardFeasibleElements(card);
        sharedElements = sharedElements.filter(e => cardElems.includes(e));
      }
      // If somehow invalidated, reset card selection cleanly.
      if (selectedCards.length && !sharedElements.length) {
        selectedCardIds = [];
        sharedElements = [...feasibleElements];
      }

      const activeElement = selectedCards.length >= 2
        ? (sharedElements.includes(chosenElement) ? chosenElement : (sharedElements[0] ?? null))
        : null;
      chosenElement = activeElement;

      const availableCardIndexes = hand.flatMap((card, index) => {
        if (selectedIndexes.includes(index)) return [index];
        const elems = cardFeasibleElements(card);
        if (!elems.length) return [];
        if (!selectedCards.length) return [index];
        return elems.some(e => sharedElements.includes(e)) ? [index] : [];
      });

      const cardsValid = selectedCards.length >= 2
        && activeElement != null
        && healingRange.some(h => modeLookup.has(`${activeElement}:${selectedCards.length}:${h}`));

      const healingValid = selectedHealing != null && healingRange.includes(selectedHealing);
      selectedTargetIds = selectedTargetIds.filter(id => targetPool.includes(id)).slice(0, 1);
      const targetsValid = selectedTargetIds.length === 1;

      const resolvedMode = (cardsValid && healingValid)
        ? `${activeElement}:${selectedCards.length}:${selectedHealing}`
        : null;
      const canConfirm = Boolean(resolvedMode && modeLookup.has(resolvedMode) && targetsValid);

      return {
        selectedCards,
        selectedIndexes,
        sharedElements,
        activeElement,
        availableCardIndexes,
        cardsValid,
        healingValid,
        targetsValid,
        resolvedMode,
        canConfirm,
      };
    }

    let snapshot = compute();

    function syncAndPaint() {
      snapshot = compute();
      paintPanel();
      onChange(controller);
    }

    function toggleCard(index) {
      const card = player.hand[index];
      if (!card) return;
      if (selectedCardIds.includes(card.id)) {
        selectedCardIds = selectedCardIds.filter(id => id !== card.id);
      } else if (snapshot.availableCardIndexes.includes(index)) {
        selectedCardIds = [...selectedCardIds, card.id];
      } else {
        return;
      }
      syncAndPaint();
    }

    function toggleTarget(targetId) {
      if (targetId === null) { finish(null); return; }
      if (!targetPool.includes(targetId)) return;
      selectedTargetIds = selectedTargetIds[0] === targetId ? [] : [targetId];
      syncAndPaint();
    }

    function paintPanel() {
      const {
        selectedCards,
        sharedElements,
        activeElement,
        cardsValid,
        healingValid,
        targetsValid,
        resolvedMode,
        canConfirm,
      } = snapshot;
      const summaryHtml = getSkillSummaryHtml(player.hero.id, skillId);
      const previewDmg = (cardsValid && healingValid) ? (selectedHealing + selectedCards.length - 3) : null;

      panel.replaceChildren();

      const head = document.createElement("div");
      head.className = "cast-header";
      const costBadges = [
        selectedHealing != null ? `<span class="cast-badge cost-heal">${selectedHealing}治疗</span>` : `<span class="cast-badge cost-heal">2–${healingRange.at(-1)}治疗</span>`,
        previewDmg != null ? `<span class="cast-badge cost-dmg">预计 ${previewDmg} 法伤</span>` : "",
      ].filter(Boolean).join("");
      head.innerHTML = `<span class="cast-type type-spell">法术</span><strong class="cast-title">${entry.name}</strong><span class="cast-costs">${costBadges}</span>`;
      panel.append(head);

      if (summaryHtml) {
        const desc = document.createElement("p");
        desc.className = "cast-summary";
        desc.innerHTML = summaryHtml;
        panel.append(desc);
      }

      // Row 1: Healing number picker (clean numeric buttons instead of 20+ flat Cartesian modes).
      const healRow = document.createElement("div");
      healRow.className = "cast-picker-row";
      healRow.setAttribute("role", "radiogroup");
      healRow.setAttribute("aria-label", "选择使用治疗数量");
      const healLabel = document.createElement("span");
      healLabel.className = "cast-picker-label";
      healLabel.textContent = "使用治疗：";
      healRow.append(healLabel);
      for (const h of healingRange) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `cast-mode-btn cast-num-btn${selectedHealing === h ? " selected" : ""}`;
        btn.dataset.healing = String(h);
        btn.setAttribute("aria-pressed", String(selectedHealing === h));
        btn.textContent = String(h);
        btn.addEventListener("click", () => {
          selectedHealing = selectedHealing === h && healingRange.length > 1 ? null : h;
          syncAndPaint();
        });
        healRow.append(btn);
      }
      panel.append(healRow);

      // Optional element disambiguator only when >=2 selected cards share multiple elements (dual-element blades).
      if (cardsValid && sharedElements.length > 1) {
        const elemRow = document.createElement("div");
        elemRow.className = "cast-picker-row";
        const elemLabel = document.createElement("span");
        elemLabel.className = "cast-picker-label";
        elemLabel.textContent = "计入系别：";
        elemRow.append(elemLabel);
        for (const el of sharedElements) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = `cast-mode-btn cast-num-btn${activeElement === el ? " selected" : ""}`;
          btn.setAttribute("aria-pressed", String(activeElement === el));
          btn.textContent = `${ELEMENT_NAMES[el]}系`;
          btn.addEventListener("click", () => {
            chosenElement = el;
            syncAndPaint();
          });
          elemRow.append(btn);
        }
        panel.append(elemRow);
      }

      // Inline confirmation banner once cards + healing + target are all chosen!
      if (canConfirm) {
        const confirmBox = document.createElement("div");
        confirmBox.className = "cast-confirm-box";
        confirmBox.setAttribute("role", "status");
        confirmBox.textContent = buildSkillCastConfirmation({
          game,
          playerId: humanId,
          skillId,
          entryName: entry.name,
          spec: entry.spec,
          mode: resolvedMode,
          selectedCards,
          selectedTargetIds,
        });
        panel.append(confirmBox);
      }

      const footer = document.createElement("div");
      footer.className = "cast-footer";
      const elemNote = activeElement ? `(${ELEMENT_NAMES[activeElement]}系)` : "";
      const targetNote = targetsValid ? formatPlayerLabel(game, selectedTargetIds[0]) : "点击角色";
      const steps = [
        `<span class="cast-step${cardsValid ? " done" : " active"}">① 同系手牌 ${selectedCards.length}/2+ 张${elemNote}</span>`,
        `<span class="cast-step${healingValid ? " done" : (cardsValid ? " active" : "")}">② 治疗 ${healingValid ? `${selectedHealing}点` : "请选择"}</span>`,
        `<span class="cast-step${targetsValid ? " done" : (cardsValid && healingValid ? " active" : "")}">③ 目标：${targetNote}</span>`,
      ];
      const status = document.createElement("div");
      status.className = "cast-steps";
      status.innerHTML = steps.join('<span class="cast-sep">·</span>');
      footer.append(status);

      const buttons = document.createElement("div");
      buttons.className = "cast-actions";
      const confirmBtn = document.createElement("button");
      confirmBtn.type = "button";
      confirmBtn.className = "primary-action";
      confirmBtn.textContent = "确定";
      confirmBtn.disabled = !canConfirm;
      confirmBtn.addEventListener("click", () => {
        if (snapshot.canConfirm) {
          finish({ mode: snapshot.resolvedMode, cardIds: [...selectedCardIds], targetIds: [...selectedTargetIds] });
        }
      });
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "ghost";
      cancelBtn.textContent = "取消";
      cancelBtn.addEventListener("click", () => finish(null));
      buttons.append(confirmBtn, cancelBtn);

      footer.append(buttons);
      panel.append(footer);
    }

    const controller = {
      get skillId() { return skillId; },
      get name() { return entry.name; },
      get handChoice() {
        return {
          valid: snapshot.availableCardIndexes,
          selected: new Set(snapshot.selectedIndexes),
          select: toggleCard,
          cancel: () => finish(null),
        };
      },
      get targetChoice() {
        return {
          targets: targetPool,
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
          mode: snapshot.resolvedMode,
          selectedHealing,
          selectedCards: [...snapshot.selectedIndexes],
          selectedTargets: [...selectedTargetIds],
          directTargetCommit: false,
          canConfirm: snapshot.canConfirm,
        };
      },
      get hintText() {
        if (!snapshot.cardsValid) return `${entry.name}：请先选择 2 张及以上同系手牌`;
        if (!snapshot.healingValid) return `${entry.name}：请选择消耗的治疗数量`;
        if (!snapshot.targetsValid) return `${entry.name}：请点击选择 1 名目标角色`;
        return `${entry.name}：请核对确认信息后点击确定`;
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

// Dedicated unified flow for Magic Archer's Thunder Scatter (雷光散射):
// Directly pick 1..N thunder charge covered cards in the parallel upper tray + pick 1 enemy target
// -> inline confirmation summary ("确定" / "取消"). No redundant "how many cards?" step!
function openThunderScatterCast({ game, humanId, entry, session, upperTray, director, onChange }) {
  const player = game.player(humanId);
  const skillId = entry.skillId;
  const allCharges = player.covered.filter(c => c.location?.pile === "charge");
  const thunderCharges = allCharges.filter(c =>
    c.getTraits({ game, playerId: humanId }).elements.includes("thunder"),
  );
  const thunderIds = new Set(thunderCharges.map(c => c.id));
  const targetPool = entry.spec.targets ?? [];

  let selectedCoveredIds = [];
  let selectedTargetIds = [];
  const previousFocus = document.activeElement;
  let done = false;

  return session.wait(resolve => {
    function finish(result) {
      if (done) return;
      done = true;
      upperTray?.unmountExternal?.();
      if (result) director?.captureHand();
      onChange(null);
      resolve(result);
      previousFocus?.focus?.();
    }

    function compute() {
      const currentCharges = player.covered.filter(c => c.location?.pile === "charge");
      const currentThunderIds = new Set(
        currentCharges
          .filter(c => c.getTraits({ game, playerId: humanId }).elements.includes("thunder"))
          .map(c => c.id),
      );
      selectedCoveredIds = selectedCoveredIds.filter(id => currentThunderIds.has(id));
      selectedTargetIds = selectedTargetIds.filter(id => targetPool.includes(id)).slice(0, 1);
      const count = selectedCoveredIds.length;
      const cardsValid = count >= 1;
      const targetsValid = selectedTargetIds.length === 1;
      const canConfirm = cardsValid && targetsValid;
      return {
        allCharges: currentCharges,
        thunderIds: currentThunderIds,
        count,
        cardsValid,
        targetsValid,
        canConfirm,
      };
    }

    let snapshot = compute();

    function paintTray() {
      const { allCharges: charges, thunderIds: legalIds, count, cardsValid, targetsValid, canConfirm } = snapshot;
      const confirmBtn = document.createElement("button");
      confirmBtn.type = "button";
      confirmBtn.className = "primary-action tray-btn";
      confirmBtn.textContent = canConfirm ? `确定（${count}张）` : "确定";
      confirmBtn.disabled = !canConfirm;
      confirmBtn.addEventListener("click", () => {
        if (!snapshot.canConfirm) return;
        finish({
          mode: String(selectedCoveredIds.length),
          cardIds: [],
          targetIds: [...selectedTargetIds],
          coveredCardIds: [...selectedCoveredIds],
        });
      });

      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "ghost tray-btn";
      cancelBtn.textContent = "取消";
      cancelBtn.addEventListener("click", () => finish(null));

      const confirmText = canConfirm
        ? buildSkillCastConfirmation({
            game,
            playerId: humanId,
            skillId,
            entryName: entry.name,
            spec: entry.spec,
            mode: String(count),
            selectedCards: [],
            selectedTargetIds,
          })
        : "";

      const subText = !cardsValid
        ? "点选 1 张及以上雷系充能，再点击 1 名敌方主目标"
        : !targetsValid
          ? `已选 ${count} 张雷充能，请点击 1 名敌方主目标`
          : "核对确认信息后点击确定释放";

      upperTray?.mountExternal?.({
        title: entry.name,
        badge: `雷充能 ${count}/${legalIds.size} 张`,
        sub: subText,
        confirmText,
        cards: charges,
        selectedIds: selectedCoveredIds,
        legalIds,
        game,
        playerId: humanId,
        onToggleCard: cardId => {
          if (!snapshot.thunderIds.has(cardId)) return;
          if (selectedCoveredIds.includes(cardId)) {
            selectedCoveredIds = selectedCoveredIds.filter(id => id !== cardId);
          } else {
            selectedCoveredIds = [...selectedCoveredIds, cardId];
          }
          sync();
        },
        actions: [confirmBtn, cancelBtn],
      });
    }

    function toggleTarget(targetId) {
      if (targetId === null) { finish(null); return; }
      if (!targetPool.includes(targetId)) return;
      selectedTargetIds = selectedTargetIds[0] === targetId ? [] : [targetId];
      sync();
    }

    const controller = {
      get skillId() { return skillId; },
      get name() { return entry.name; },
      get handChoice() { return null; },
      get targetChoice() {
        return {
          targets: targetPool,
          selectedTargets: [...selectedTargetIds],
          resolve: toggleTarget,
        };
      },
      get selectedCard() { return null; },
      get pendingChoice() {
        return {
          type: "skillCast",
          skillId,
          title: entry.name,
          mode: snapshot.cardsValid ? String(snapshot.count) : null,
          selectedCoveredIds: [...selectedCoveredIds],
          selectedTargets: [...selectedTargetIds],
          directTargetCommit: false,
          canConfirm: snapshot.canConfirm,
        };
      },
      get hintText() {
        if (!snapshot.cardsValid) return `${entry.name}：请先在上方盖牌区选择雷系充能`;
        if (!snapshot.targetsValid) return `${entry.name}：请点击选择 1 名敌方主目标`;
        return `${entry.name}：请核对确认信息后点击确定`;
      },
      repaint() { paintTray(); },
      cancel() { finish(null); },
    };

    function sync() {
      snapshot = compute();
      paintTray();
      onChange(controller);
    }

    sync();
    return () => {
      upperTray?.unmountExternal?.();
      onChange(null);
      previousFocus?.focus?.();
    };
  });
}

export function openSkillCast({ game, humanId, entry, session, arena, upperTray = null, director, onChange }) {
  if (entry.skillId === "deathTouch") {
    return openDeathTouchCast({ game, humanId, entry, session, arena, director, onChange });
  }
  if (entry.skillId === "thunderScatter" && upperTray) {
    return openThunderScatterCast({ game, humanId, entry, session, upperTray, director, onChange });
  }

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
  const structuredMeta = parseStructuredModeMeta(skillId, modeChecks);
  let currentMode = modeChecks
    ? (modeChecks.find(item => item.feasible)?.value ?? modeChecks[0]?.value)
    : undefined;
  let selectedCardIds = [];
  let selectedTargetIds = [];

  const panel = document.createElement("section");
  panel.className = "skill-cast-bar";
  panel.dataset.skillId = skillId;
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
      const variableCardCount = cardCountsAllowed.length > 1;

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
      // Variable card count skills (e.g., Arcane Codex 2..5 cards) should NOT auto-fire on target click!
      const fixedSingleTarget = !hasModes && !variableCardCount && staticTargetCounts?.length === 1 && staticTargetCounts[0] === 1;
      const directTargetCommit = fixedSingleTarget && cardsValid;
      const canConfirm = check.feasible && cardsValid && targetsValid;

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
        variableCardCount,
        validSets,
        selectedIndexes,
        selectedCards: selectedIndexes.map(i => hand[i]).filter(Boolean),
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

    function renderModeControls() {
      if (!modeChecks?.length) return;

      if (structuredMeta?.kind === "dissonance") {
        const [curKind, curCountStr] = String(currentMode ?? "draw:2").split(":");
        const curCount = Number(curCountStr);

        const rowCount = document.createElement("div");
        rowCount.className = "cast-picker-row";
        rowCount.innerHTML = '<span class="cast-picker-label">移除灵感：</span>';
        for (const n of structuredMeta.counts) {
          const item = modeChecks.find(m => m.value === `${curKind}:${n}`) ?? modeChecks.find(m => m.value.endsWith(`:${n}`));
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = `cast-mode-btn cast-num-btn${curCount === n ? " selected" : ""}`;
          btn.disabled = !item?.feasible;
          btn.setAttribute("aria-pressed", String(curCount === n));
          btn.textContent = `${n}灵感`;
          btn.addEventListener("click", () => {
            if (!item?.feasible) return;
            currentMode = item.value;
            syncAndPaint();
          });
          rowCount.append(btn);
        }
        panel.append(rowCount);

        const rowKind = document.createElement("div");
        rowKind.className = "cast-picker-row";
        rowKind.innerHTML = '<span class="cast-picker-label">效果：</span>';
        for (const k of structuredMeta.kinds) {
          const item = modeChecks.find(m => m.value === `${k.value}:${curCount}`) ?? modeChecks.find(m => m.value.startsWith(`${k.value}:`));
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = `cast-mode-btn${curKind === k.value ? " selected" : ""}`;
          btn.disabled = !item?.feasible;
          btn.setAttribute("aria-pressed", String(curKind === k.value));
          btn.textContent = k.label;
          btn.addEventListener("click", () => {
            if (!item?.feasible) return;
            currentMode = item.value;
            syncAndPaint();
          });
          rowKind.append(btn);
        }
        panel.append(rowKind);
        return;
      }

      if (structuredMeta?.kind === "holyBurst") {
        const isAttack = String(currentMode ?? "").startsWith("attack:");
        const curN = isAttack ? Number(String(currentMode).split(":")[1]) : null;
        const firstAttack = structuredMeta.attackLevels.find(item => item.feasible) ?? structuredMeta.attackLevels[0] ?? null;

        const rowMain = document.createElement("div");
        rowMain.className = "cast-picker-row";
        rowMain.innerHTML = '<span class="cast-picker-label">模式：</span>';
        if (structuredMeta.support) {
          const s = structuredMeta.support;
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = `cast-mode-btn${!isAttack ? " selected" : ""}`;
          btn.disabled = !s.feasible;
          btn.setAttribute("aria-pressed", String(!isAttack));
          btn.textContent = s.feasible ? "辅助（摸1/移1疗/信仰+1/队友+1疗）" : `辅助（${s.reason}）`;
          btn.addEventListener("click", () => {
            if (!s.feasible || !isAttack) return;
            currentMode = "support";
            syncAndPaint();
          });
          rowMain.append(btn);
        }
        if (firstAttack) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = `cast-mode-btn${isAttack ? " selected" : ""}`;
          btn.disabled = !firstAttack.feasible;
          btn.setAttribute("aria-pressed", String(isAttack));
          btn.textContent = firstAttack.feasible ? "攻击（移X治疗并弃X牌）" : `攻击（${firstAttack.reason}）`;
          btn.addEventListener("click", () => {
            if (!firstAttack.feasible || isAttack) return;
            currentMode = firstAttack.value;
            syncAndPaint();
          });
          rowMain.append(btn);
        }
        panel.append(rowMain);

        if (isAttack && structuredMeta.attackLevels.length) {
          const rowN = document.createElement("div");
          rowN.className = "cast-picker-row";
          rowN.innerHTML = '<span class="cast-picker-label">消耗数量：</span>';
          for (const lvl of structuredMeta.attackLevels) {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = `cast-mode-btn cast-num-btn${curN === lvl.n ? " selected" : ""}`;
            btn.disabled = !lvl.feasible;
            btn.setAttribute("aria-pressed", String(curN === lvl.n));
            btn.textContent = `${lvl.n}`;
            btn.title = lvl.label;
            btn.addEventListener("click", () => {
              if (!lvl.feasible || currentMode === lvl.value) return;
              currentMode = lvl.value;
              syncAndPaint();
            });
            rowN.append(btn);
          }
          panel.append(rowN);
        }
        return;
      }

      if (structuredMeta?.kind === "stones") {
        const row = document.createElement("div");
        row.className = "cast-picker-row";
        row.innerHTML = '<span class="cast-picker-label">交出星石：</span>';
        for (const item of structuredMeta.items) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = `cast-mode-btn cast-stone-btn${item.value === currentMode ? " selected" : ""}`;
          btn.disabled = !item.feasible;
          btn.setAttribute("aria-pressed", String(item.value === currentMode));
          btn.innerHTML = `${formatStoneIconsHtml(item.gem, item.crystal)}<span>${formatStonePair(item.gem, item.crystal)}${item.feasible ? "" : `（${item.reason}）`}</span>`;
          btn.addEventListener("click", () => {
            if (!item.feasible || item.value === currentMode) return;
            currentMode = item.value;
            syncAndPaint();
          });
          row.append(btn);
        }
        panel.append(row);
        return;
      }

      if (structuredMeta?.kind === "deception") {
        const row = document.createElement("div");
        row.className = "cast-picker-row";
        row.innerHTML = '<span class="cast-picker-label">宣言攻击系别：</span>';
        for (const item of structuredMeta.items) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = `cast-mode-btn cast-num-btn${item.value === currentMode ? " selected" : ""}`;
          btn.disabled = !item.feasible;
          btn.setAttribute("aria-pressed", String(item.value === currentMode));
          btn.textContent = item.feasible ? item.shortLabel : `${item.shortLabel}·${item.reason}`;
          btn.title = item.label;
          btn.addEventListener("click", () => {
            if (!item.feasible || item.value === currentMode) return;
            currentMode = item.value;
            syncAndPaint();
          });
          row.append(btn);
        }
        panel.append(row);
        return;
      }

      if (structuredMeta?.kind === "numeric") {
        const row = document.createElement("div");
        row.className = "cast-picker-row";
        row.innerHTML = `<span class="cast-picker-label">${structuredMeta.label}</span>`;
        for (const item of structuredMeta.items) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = `cast-mode-btn cast-num-btn${item.value === currentMode ? " selected" : ""}`;
          btn.disabled = !item.feasible;
          btn.setAttribute("aria-pressed", String(item.value === currentMode));
          btn.textContent = item.feasible ? item.shortLabel : `${item.shortLabel}（${item.reason}）`;
          btn.title = item.label;
          btn.addEventListener("click", () => {
            if (!item.feasible || item.value === currentMode) return;
            currentMode = item.value;
            syncAndPaint();
          });
          row.append(btn);
        }
        panel.append(row);
        return;
      }

      if (structuredMeta?.kind === "lunarEclipse") {
        const row = document.createElement("div");
        row.className = "cast-picker-row";
        row.innerHTML = '<span class="cast-picker-label">选择月蚀：</span>';
        if (structuredMeta.turnItem) {
          const t = structuredMeta.turnItem;
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = `cast-mode-btn${t.value === currentMode ? " selected" : ""}`;
          btn.disabled = !t.feasible;
          btn.setAttribute("aria-pressed", String(t.value === currentMode));
          btn.textContent = "移除3石化·额外回合";
          btn.title = t.label;
          btn.addEventListener("click", () => {
            if (!t.feasible || currentMode === t.value) return;
            currentMode = t.value;
            syncAndPaint();
          });
          row.append(btn);
        }
        for (const item of structuredMeta.damageItems) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = `cast-mode-btn cast-num-btn${item.value === currentMode ? " selected" : ""}`;
          btn.disabled = !item.feasible;
          btn.setAttribute("aria-pressed", String(item.value === currentMode));
          btn.textContent = item.feasible ? item.shortLabel : `${item.shortLabel}（${item.reason}）`;
          btn.title = item.label;
          btn.addEventListener("click", () => {
            if (!item.feasible || currentMode === item.value) return;
            currentMode = item.value;
            syncAndPaint();
          });
          row.append(btn);
        }
        panel.append(row);
        return;
      }

      // Default mode row for binary / simple modes (e.g. sacredDomain, judgmentBalance, reverseButterfly, lifeBarrier, holyForm).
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

    function paintPanel() {
      const {
        spec,
        needsCards,
        cardCountsAllowed,
        selectedCards,
        cardsValid,
        allowedTargetCounts,
        maxTargets,
        targetsValid,
        fixedSingleTarget,
        directTargetCommit,
        canConfirm,
      } = snapshot;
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
        steps.push('<span class="cast-step done">无需选牌与目标</span>');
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

      renderModeControls();

      // Inline confirmation summary for all explicit-confirm skills once ready.
      if (!fixedSingleTarget && canConfirm) {
        const confirmBox = document.createElement("div");
        confirmBox.className = "cast-confirm-box";
        confirmBox.setAttribute("role", "status");
        confirmBox.textContent = buildSkillCastConfirmation({
          game,
          playerId: humanId,
          skillId,
          entryName: entry.name,
          spec,
          mode: currentMode,
          selectedCards,
          selectedTargetIds,
        });
        panel.append(confirmBox);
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
        confirmBtn.textContent = "确定";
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
        return `${entry.name}：请核对确认信息后点击确定`;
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

// Unified modal decision window for triggered skills, card/covered/effect pickers,
// stone/energy pickers, healing defense, and general rule choices.
import { CARD_NAMES, ELEMENT_NAMES, FATE_NAMES } from "/src/cards.js";
import { UNIQUE_SKILL_NAMES } from "/src/unique-skills.js";
import { cardContents, cardLabel } from "/web/render.js";
import {
  PILE_LABELS,
  classifyDecisionRequest,
  formatDecisionTitle,
  formatDecisionContext,
  getSkillSummaryHtml,
} from "/web/skill-catalog.js";

function renderStoneIcons(gem, crystal) {
  const gems = Array.from({ length: gem }, () => '<img class="stone-icon" src="/assets/stones/gem.png" alt="宝石">').join("");
  const crystals = Array.from({ length: crystal }, () => '<img class="stone-icon" src="/assets/stones/crystal.png" alt="水晶">').join("");
  return gems + crystals;
}

function isDeclineChoice(choice) {
  if (!choice) return false;
  if (choice.value === null || choice.value === false || choice.value === "skip") return true;
  return /^(不发动|不转换|不转移|不重复|不抵挡|完成选牌|放弃|跳过|返回)$/.test(choice.label ?? "");
}

function mountHeader(dialog, elements, { actorLabel = "", timingLabel = "", kindBadge = "", title = "", contextTags = [], summary = "", summaryHtml = "" }) {
  let meta = dialog.querySelector(".dialog-meta");
  if (!meta) {
    meta = document.createElement("div");
    meta.className = "dialog-meta";
    dialog.prepend(meta);
  }
  meta.replaceChildren();
  const badges = [
    actorLabel ? `<span class="dialog-actor">${actorLabel}</span>` : "",
    timingLabel ? `<span class="dialog-badge timing">${timingLabel}</span>` : "",
    kindBadge ? `<span class="dialog-badge kind">${kindBadge}</span>` : "",
  ].filter(Boolean);
  meta.innerHTML = badges.join("");
  meta.hidden = badges.length === 0;

  elements.modalTitle.textContent = title;

  let strip = dialog.querySelector(".dialog-context-strip");
  if (!strip) {
    strip = document.createElement("div");
    strip.className = "dialog-context-strip";
    elements.modalTitle.after(strip);
  }
  strip.replaceChildren();
  if (contextTags.length) {
    const tagRow = document.createElement("div");
    tagRow.className = "dialog-tags";
    for (const text of contextTags) {
      const span = document.createElement("span");
      span.className = "dialog-tag";
      span.textContent = text;
      tagRow.append(span);
    }
    strip.append(tagRow);
  }
  if ((summaryHtml || summary) && !title.includes(summary || "") && summary !== title) {
    const p = document.createElement("p");
    p.className = "dialog-summary";
    if (summaryHtml) p.innerHTML = summaryHtml;
    else p.textContent = summary;
    strip.append(p);
  }
  strip.hidden = strip.childElementCount === 0;
}

function prepareDialog(elements, kind) {
  const dialog = elements.modal.querySelector(".dialog");
  dialog.hidden = false;
  dialog.classList.add("skill-dialog");
  dialog.dataset.windowKind = kind;
  elements.modalBody.replaceChildren();
  elements.modalActions.replaceChildren();
  // Keep footer pinned inside the flex dialog so actions never collide with body content.
  if (elements.modalActions.parentElement !== dialog) dialog.append(elements.modalActions);
  return dialog;
}

export function restoreHandBarActions(elements) {
  const dialog = elements.modal.querySelector(".dialog");
  dialog.classList.remove("skill-dialog");
  delete dialog.dataset.windowKind;
  const meta = dialog.querySelector(".dialog-meta");
  if (meta) meta.hidden = true;
  const strip = dialog.querySelector(".dialog-context-strip");
  if (strip) strip.hidden = true;
  if (elements.modalActions.parentElement !== elements.modal) elements.modal.append(elements.modalActions);
}

export function openGenericChoice({ title, choices, cancel = false, detail = "", session, elements, openModal, closeModal, keyboardMode, setPending }) {
  return session.wait(resolve => {
    const previousFocus = document.activeElement;
    const dialog = prepareDialog(elements, "optionList");
    mountHeader(dialog, elements, { title, summary: detail });

    let done = false;
    const finish = value => { if (done) return; done = true; closeModal(); resolve(value); };

    const grid = document.createElement("div");
    grid.className = `option-grid${choices.length <= 2 ? " compact" : ""}`;
    for (const choice of choices) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `option-btn${isDeclineChoice(choice) ? " ghost" : ""}`;
      button.textContent = choice.label;
      button.addEventListener("click", () => finish(choice.value));
      grid.append(button);
    }
    elements.modalBody.append(grid);

    if (cancel) {
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "ghost";
      cancelBtn.textContent = "取消";
      cancelBtn.addEventListener("click", () => finish(null));
      elements.modalActions.append(cancelBtn);
    }

    setPending(
      { title, type: "choice", choices: choices.map(item => item.label) },
      cancel ? () => finish(null) : null,
    );
    openModal();
    if (keyboardMode) (elements.modalBody.querySelector("button") || elements.modalActions.querySelector("button"))?.focus();
    return () => { setPending(null, null); closeModal(); previousFocus?.focus?.(); };
  });
}

// Turn-start activation prompt: asks "是否发动启动？" with A启动 / B启动 / 不启动.
// Options that would deterministically leave the player unable to act stay visible as
// greyed-out locked buttons with an instant hover/tap tooltip explaining why.
export function openTurnActivationWindow({ prompt, game, playerId, session, elements, openModal, closeModal, keyboardMode, setPending }) {
  const player = game.player(playerId);
  const heroId = player.hero.id;
  return session.wait(resolve => {
    const previousFocus = document.activeElement;
    const dialog = prepareDialog(elements, "activationPrompt");
    mountHeader(dialog, elements, {
      actorLabel: `${player.name} · ${player.hero.name}`,
      timingLabel: "启动阶段",
      title: "是否发动启动？",
      summary: "选择一项启动技发动，或选择「不启动」直接继续本回合。",
    });

    let done = false;
    const finish = value => { if (done) return; done = true; closeModal(); resolve(value); };

    const list = document.createElement("div");
    list.className = "activation-option-list";

    const tipTimers = new Set();
    const clearTips = () => {
      for (const node of list.querySelectorAll(".activation-option-wrap.tip-visible")) {
        node.classList.remove("tip-visible");
      }
      for (const node of elements.modalActions.querySelectorAll(".activation-option-wrap.tip-visible")) {
        node.classList.remove("tip-visible");
      }
    };

    const createOptionNode = ({ id, name, disabled, blockedReason, isDecline = false }) => {
      const wrap = document.createElement("div");
      wrap.className = `activation-option-wrap${disabled ? " is-blocked" : ""}${isDecline ? " is-decline" : ""}`;
      if (disabled && blockedReason) wrap.title = blockedReason;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `option-btn activation-option-btn${isDecline ? " ghost" : ""}${disabled ? " is-blocked" : ""}`;
      if (id != null) btn.dataset.skillId = id;
      btn.setAttribute("aria-disabled", String(Boolean(disabled)));
      if (disabled && blockedReason) {
        btn.title = blockedReason;
        btn.setAttribute("aria-describedby", `act-tip-${id ?? "decline"}`);
      }

      if (isDecline) {
        btn.textContent = name;
      } else {
        const titleEl = document.createElement("span");
        titleEl.className = "activation-option-name";
        titleEl.textContent = name;
        btn.append(titleEl);
        const summaryHtml = getSkillSummaryHtml(heroId, id);
        if (summaryHtml) {
          const descEl = document.createElement("span");
          descEl.className = "activation-option-desc";
          descEl.innerHTML = summaryHtml;
          btn.append(descEl);
        }
      }

      if (disabled && blockedReason) {
        const tip = document.createElement("span");
        tip.id = `act-tip-${id ?? "decline"}`;
        tip.className = "activation-tooltip";
        tip.setAttribute("role", "tooltip");
        tip.textContent = blockedReason;
        wrap.append(btn, tip);
        const flashTip = event => {
          event.preventDefault();
          event.stopPropagation();
          clearTips();
          wrap.classList.add("tip-visible");
          const timer = setTimeout(() => {
            wrap.classList.remove("tip-visible");
            tipTimers.delete(timer);
          }, 2600);
          tipTimers.add(timer);
        };
        btn.addEventListener("click", flashTip);
      } else {
        btn.addEventListener("click", () => finish(isDecline ? null : id));
        wrap.append(btn);
      }
      return wrap;
    };

    for (const opt of prompt.options) {
      list.append(createOptionNode(opt));
    }
    elements.modalBody.append(list);

    elements.modalActions.append(createOptionNode({
      id: null,
      name: "不启动",
      disabled: !prompt.canDecline,
      blockedReason: prompt.declineBlockedReason,
      isDecline: true,
    }));

    const escapeHandler = prompt.canDecline ? () => finish(null) : null;
    setPending(
      {
        title: "是否发动启动？",
        type: "activationPrompt",
        windowKind: "activationPrompt",
        options: prompt.options.map(o => ({ id: o.id, name: o.name, disabled: o.disabled, blockedReason: o.blockedReason })),
        canDecline: prompt.canDecline,
      },
      escapeHandler,
    );
    openModal();
    if (keyboardMode) {
      const firstEnabled = dialog.querySelector('button[aria-disabled="false"]');
      firstEnabled?.focus();
    }
    return () => {
      for (const timer of tipTimers) clearTimeout(timer);
      tipTimers.clear();
      setPending(null, null);
      closeModal();
      previousFocus?.focus?.();
    };
  });
}

export function openStonePicker({ title, stones, min, max, session, elements, openModal, closeModal, keyboardMode, setPending }) {
  return session.wait(resolve => {
    const previousFocus = document.activeElement;
    const selected = new Set();
    const kinds = [...Array(stones.gem).fill("gem"), ...Array(stones.crystal).fill("crystal")];
    const dialog = prepareDialog(elements, "stonePicker");
    const needLabel = min === max ? `选择 ${min} 个星石` : `选择 ${min} 至 ${max} 个星石`;
    mountHeader(dialog, elements, {
      title,
      contextTags: [needLabel, `战绩区：${stones.gem}宝石 ${stones.crystal}水晶`],
    });

    let done = false;
    const finish = value => { if (done) return; done = true; closeModal(); resolve(value); };

    const list = document.createElement("div");
    list.className = "choice-list stone-tray";
    list.setAttribute("aria-label", `选择${min === max ? min : `${min}至${max}`}个星石`);

    const confirm = document.createElement("button");
    confirm.type = "button";
    confirm.className = "primary-action";
    confirm.textContent = "确认";
    confirm.disabled = true;

    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "ghost";
    cancel.textContent = "取消";

    const pending = { type: "stones", title, min, max, selected: [] };

    for (const [index, kind] of kinds.entries()) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "stone-choice";
      button.innerHTML = `<img class="stone-icon" src="/assets/stones/${kind}.png" alt=""><span>${kind === "gem" ? "宝石" : "水晶"}</span>`;
      button.setAttribute("aria-pressed", "false");
      button.addEventListener("click", () => {
        if (selected.has(index)) selected.delete(index);
        else if (selected.size < max) selected.add(index);
        button.classList.toggle("selected", selected.has(index));
        button.setAttribute("aria-pressed", String(selected.has(index)));
        pending.selected = [...selected];
        confirm.disabled = selected.size < min || selected.size > max;
      });
      list.append(button);
    }

    confirm.addEventListener("click", () => {
      if (selected.size < min || selected.size > max) return;
      finish({
        gem: [...selected].filter(index => kinds[index] === "gem").length,
        crystal: [...selected].filter(index => kinds[index] === "crystal").length,
      });
    });
    cancel.addEventListener("click", () => finish(null));

    elements.modalBody.append(list);
    elements.modalActions.append(confirm, cancel);

    setPending(pending, () => finish(null));
    openModal();
    if (keyboardMode) elements.modalBody.querySelector("button")?.focus();
    return () => { setPending(null, null); closeModal(); previousFocus?.focus?.(); };
  });
}

export function openDecisionWindow({ request, game, session, elements, openModal, closeModal, keyboardMode, setPending }) {
  const info = classifyDecisionRequest(request, game);
  const { kind, subKind, skillMeta } = info;
  const title = formatDecisionTitle(request, skillMeta, game);
  const contextTags = formatDecisionContext(request, game, skillMeta);
  const playerId = request.playerId ?? request.player?.id ?? null;

  return session.wait(resolve => {
    const previousFocus = document.activeElement;
    const dialog = prepareDialog(elements, kind);

    let done = false;
    const finish = value => { if (done) return; done = true; closeModal(); resolve(value); };

    const inferredPile = request.meta?.pile
      ?? request.choices?.map(c => c.value != null ? game.cards?.get(c.value)?.location?.pile : null).find(Boolean)
      ?? null;
    const kindBadge =
      kind === "cardPicker"
        ? (subKind === "basicEffect" ? "基础效果" : subKind === "visible" ? "展示牌" : `盖牌·${PILE_LABELS[inferredPile] ?? "盖牌"}`)
        : kind === "stonePicker"
          ? (subKind === "energy" ? "能量付费" : "战绩星石")
          : kind === "healingPicker"
            ? "伤害抵御"
            : "";

    // Always display full official 1.7.4 skill summary in decision modals unless the title already
    // spells out the exact summary verbatim, so terse titles (e.g. "琉璃境：重置、战绩宝石+1，目标明弃1牌"
    // or "将弃牌作为结界") never hide secondary consequences!
    const rawTitleHasFullSummary = Boolean(skillMeta.summary) && Boolean(request.title?.includes(skillMeta.summary));
    mountHeader(dialog, elements, {
      actorLabel: skillMeta.actorLabel,
      timingLabel: skillMeta.timingLabel,
      kindBadge,
      title,
      contextTags,
      summary: rawTitleHasFullSummary ? "" : skillMeta.summary,
      summaryHtml: rawTitleHasFullSummary ? "" : skillMeta.summaryHtml,
    });

    let escapeHandler = null;

    if (kind === "skillOffer") {
      if (request.blockedReason) {
        const notice = document.createElement("p");
        notice.className = "dialog-warning";
        notice.textContent = request.blockedReason;
        elements.modalBody.append(notice);
        const back = document.createElement("button");
        back.type = "button";
        back.textContent = "返回";
        back.addEventListener("click", () => finish(false));
        elements.modalActions.append(back);
        escapeHandler = () => finish(false);
      } else {
        for (const choice of request.choices) {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = choice.value === true ? "primary-action" : "ghost";
          btn.textContent = choice.label;
          btn.addEventListener("click", () => finish(choice.value));
          elements.modalActions.append(btn);
        }
        const decline = request.choices.find(c => c.value === false);
        if (decline && !request.required) escapeHandler = () => finish(false);
      }
    } else if (kind === "cardPicker") {
      const cardChoices = request.choices.filter(c => c.value != null && game.cards.has(c.value));
      const nullChoice = request.choices.find(c => c.value === null);
      const cardSel = request.cardSelection;
      const isGroupedMulti = Boolean(
        cardSel?.grouped &&
        typeof cardSel.legalNext === "function" &&
        cardSel.max > 1 &&
        (request.meta?.selectedCount ?? 0) === 0,
      );

      // Show already-selected covered cards only if falling back to sequential multi-step loops.
      const priorIds = isGroupedMulti ? [] : (request.context?.selectedCardIds ?? []);
      if (priorIds.length) {
        const priorBar = document.createElement("div");
        priorBar.className = "picked-chips";
        const label = document.createElement("span");
        label.className = "picked-chips-label";
        label.textContent = "已选：";
        priorBar.append(label);
        for (const id of priorIds) {
          const card = game.cards.get(id);
          if (!card) continue;
          const chip = document.createElement("span");
          chip.className = "picked-chip";
          const traits = card.getTraits({ game, playerId });
          chip.textContent = `${CARD_NAMES[card.name] ?? card.name}[${traits.elements.map(e => ELEMENT_NAMES[e]).join("/")}${traits.fates.map(f => FATE_NAMES[f]).join("/")}]`;
          priorBar.append(chip);
        }
        elements.modalBody.append(priorBar);
      }

      const grid = document.createElement("div");
      grid.className = "card-picker-grid";

      const confirmBtn = document.createElement("button");
      confirmBtn.type = "button";
      confirmBtn.className = "primary-action";
      confirmBtn.textContent = "确认";
      confirmBtn.disabled = true;

      if (isGroupedMulti) {
        const minNeed = cardSel.min ?? 1;
        const maxNeed = Math.min(cardSel.max, cardChoices.length);
        const rangeText = minNeed === maxNeed ? `${maxNeed}张` : `${minNeed}–${maxNeed}张`;
        const progressTag = [...dialog.querySelectorAll(".dialog-tag")].find(tag => tag.textContent.startsWith("已选 "));
        const validPrefix = ids => {
          const kept = [];
          for (const id of ids) {
            if (cardSel.legalNext(kept).includes(id)) kept.push(id);
          }
          return kept;
        };

        let selectedIds = [];
        const selectAllBtn = minNeed < maxNeed ? document.createElement("button") : null;
        if (selectAllBtn) {
          selectAllBtn.type = "button";
          selectAllBtn.className = "ghost";
          selectAllBtn.textContent = "全选";
        }

        const syncMulti = () => {
          const nextLegal = new Set(selectedIds.length < maxNeed ? cardSel.legalNext(selectedIds) : []);
          for (const item of grid.children) {
            const cardId = item.dataset.cardId;
            const orderIdx = selectedIds.indexOf(cardId);
            const active = orderIdx >= 0;
            item.classList.toggle("selected", active);
            item.setAttribute("aria-pressed", String(active));
            item.disabled = !active && !nextLegal.has(cardId);
            const badge = item.querySelector(".picker-order-badge");
            if (badge) {
              badge.textContent = active ? String(orderIdx + 1) : "";
              badge.hidden = !active;
            }
          }
          if (progressTag) progressTag.textContent = `已选 ${selectedIds.length} 张（需 ${rangeText}）`;
          const validCount = selectedIds.length >= minNeed && selectedIds.length <= maxNeed;
          confirmBtn.disabled = !validCount;
          confirmBtn.textContent = selectedIds.length ? `确认（已选 ${selectedIds.length} 张）` : "确认";
          if (selectAllBtn) {
            const canAddMore = selectedIds.length < maxNeed && nextLegal.size > 0;
            selectAllBtn.textContent = canAddMore ? "全选" : "清空";
            selectAllBtn.disabled = !canAddMore && selectedIds.length === 0;
          }
        };

        for (const choice of cardChoices) {
          const card = game.cards.get(choice.value);
          const context = { game, playerId: playerId ?? card.location?.playerId ?? 0 };
          const tile = document.createElement("button");
          tile.type = "button";
          tile.className = "picker-card-tile";
          tile.dataset.cardId = card.id;
          tile.setAttribute("aria-pressed", "false");
          tile.setAttribute("aria-label", choice.label);
          const traits = card.getTraits(context);
          const caption = CARD_NAMES[card.name] ?? card.name;
          const subCaption = `${traits.elements.map(e => ELEMENT_NAMES[e]).join("/") || "无"}系 · ${traits.fates.map(f => FATE_NAMES[f]).join("/") || "无"}`;
          tile.innerHTML = `<span class="picker-order-badge" hidden aria-hidden="true"></span><span class="card picker-card-face">${cardContents(card, context)}</span><span class="picker-card-caption"><strong>${caption}</strong><small>${subCaption}</small></span>`;
          tile.addEventListener("click", () => {
            const id = String(choice.value);
            if (selectedIds.includes(id)) {
              selectedIds = validPrefix(selectedIds.filter(item => item !== id));
            } else if (selectedIds.length < maxNeed && cardSel.legalNext(selectedIds).includes(id)) {
              selectedIds = [...selectedIds, id];
            }
            syncMulti();
          });
          grid.append(tile);
        }

        if (selectAllBtn) {
          selectAllBtn.addEventListener("click", () => {
            const nextLegal = selectedIds.length < maxNeed ? cardSel.legalNext(selectedIds) : [];
            if (nextLegal.length > 0) {
              while (selectedIds.length < maxNeed) {
                const candidates = cardSel.legalNext(selectedIds).filter(id => cardChoices.some(c => String(c.value) === String(id)));
                if (!candidates.length) break;
                selectedIds = [...selectedIds, candidates[0]];
              }
            } else {
              selectedIds = [];
            }
            syncMulti();
          });
        }

        confirmBtn.addEventListener("click", () => {
          if (selectedIds.length >= minNeed && selectedIds.length <= maxNeed) {
            finish({ groupedCardIds: [...selectedIds] });
          }
        });

        elements.modalBody.append(grid);
        elements.modalActions.append(confirmBtn);
        if (selectAllBtn) elements.modalActions.append(selectAllBtn);
        syncMulti();
      } else {
        let pickedValue = null;
        for (const choice of cardChoices) {
          const card = game.cards.get(choice.value);
          const context = { game, playerId: playerId ?? card.location?.playerId ?? 0 };
          const tile = document.createElement("button");
          tile.type = "button";
          tile.className = "picker-card-tile";
          tile.dataset.cardId = card.id;
          tile.setAttribute("aria-pressed", "false");
          tile.setAttribute("aria-label", choice.label);

          let caption = cardLabel(card, context);
          let subCaption = "";
          if (subKind === "basicEffect" && card.attachment) {
            const holder = card.location?.playerId != null ? game.player(card.location.playerId).name : "";
            const effName = game.effects?.get?.(card.attachment.effectId)?.name ?? UNIQUE_SKILL_NAMES[card.attachment.effectId] ?? CARD_NAMES[card.name] ?? card.attachment.effectId;
            const src = card.attachment.sourcePlayerId != null ? `来自${game.player(card.attachment.sourcePlayerId).name}` : "";
            caption = `${holder} · ${effName}`;
            subCaption = src;
          } else {
            const traits = card.getTraits(context);
            caption = CARD_NAMES[card.name] ?? card.name;
            subCaption = `${traits.elements.map(e => ELEMENT_NAMES[e]).join("/") || "无"}系 · ${traits.fates.map(f => FATE_NAMES[f]).join("/") || "无"}`;
          }

          tile.innerHTML = `<span class="card picker-card-face">${cardContents(card, context)}</span><span class="picker-card-caption"><strong>${caption}</strong>${subCaption ? `<small>${subCaption}</small>` : ""}</span>`;
          tile.addEventListener("click", () => {
            if (pickedValue === choice.value) {
              pickedValue = null;
            } else {
              pickedValue = choice.value;
            }
            for (const item of grid.children) {
              const active = item.dataset.cardId === String(pickedValue);
              item.classList.toggle("selected", active);
              item.setAttribute("aria-pressed", String(active));
            }
            confirmBtn.disabled = pickedValue == null;
          });
          grid.append(tile);
        }

        confirmBtn.addEventListener("click", () => {
          if (pickedValue != null) finish(pickedValue);
        });
        elements.modalBody.append(grid);
        elements.modalActions.append(confirmBtn);
      }

      if (nullChoice) {
        const skipBtn = document.createElement("button");
        skipBtn.type = "button";
        skipBtn.className = "ghost";
        skipBtn.textContent = nullChoice.label;
        skipBtn.addEventListener("click", () => finish(null));
        elements.modalActions.append(skipBtn);
        escapeHandler = () => finish(null);
      }
    } else if (kind === "stonePicker" && info.stoneChoices) {
      const grid = document.createElement("div");
      grid.className = "stone-combo-grid";
      for (const { choice, gem, crystal } of info.stoneChoices) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "stone-combo-btn";
        btn.innerHTML = `<span class="stone-combo-icons">${renderStoneIcons(gem, crystal)}</span><span class="stone-combo-label">${choice.label}</span>`;
        btn.addEventListener("click", () => finish(choice.value));
        grid.append(btn);
      }
      elements.modalBody.append(grid);
    } else if (kind === "healingPicker") {
      const grid = document.createElement("div");
      grid.className = "healing-grid";
      for (const choice of request.choices) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `healing-btn${choice.value === 0 ? " ghost" : ""}`;
        btn.textContent = choice.value === 0 ? "不使用治疗" : choice.label;
        btn.setAttribute("aria-label", choice.label);
        btn.addEventListener("click", () => finish(choice.value));
        grid.append(btn);
      }
      elements.modalBody.append(grid);
    } else {
      const declineChoices = request.choices.filter(isDeclineChoice);
      const primaryChoices = request.choices.filter(c => !isDeclineChoice(c));
      const putDeclineInFooter = primaryChoices.length > 0 && declineChoices.length === 1;
      const bodyChoices = putDeclineInFooter ? primaryChoices : request.choices;

      const grid = document.createElement("div");
      grid.className = `option-grid${bodyChoices.length <= 2 ? " compact" : ""}`;
      for (const choice of bodyChoices) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = `option-btn${isDeclineChoice(choice) ? " ghost" : ""}`;
        btn.textContent = choice.label;
        btn.addEventListener("click", () => finish(choice.value));
        grid.append(btn);
      }
      elements.modalBody.append(grid);

      if (putDeclineInFooter) {
        const decline = declineChoices[0];
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "ghost";
        btn.textContent = decline.label;
        btn.addEventListener("click", () => finish(decline.value));
        elements.modalActions.append(btn);
        escapeHandler = () => finish(decline.value);
      }
    }

    setPending(
      {
        title: request.title ?? title,
        displayTitle: title,
        type: "choice",
        windowKind: kind,
        skillId: request.skillId ?? skillMeta.id ?? null,
        choices: request.choices.map(item => item.label),
      },
      escapeHandler,
    );
    openModal();
    if (keyboardMode) {
      (elements.modalBody.querySelector("button:enabled") || elements.modalActions.querySelector("button:enabled"))?.focus();
    }
    return () => { setPending(null, null); closeModal(); previousFocus?.focus?.(); };
  });
}

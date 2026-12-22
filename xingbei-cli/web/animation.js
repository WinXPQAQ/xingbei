// Original $draw/$throwordered2/linexy/$damage adapted without the old engine.
import { cardContents, getDreamSwordTier } from "/web/render.js";
import { CARD_NAMES } from "/src/cards.js";
import { classifyDeckReveal } from "./deck-reveal.js";

export { classifyDeckReveal };

const DREAM_SHIELD_BREAK_SVG = `<svg viewBox="0 0 72 72" aria-hidden="true">
  <defs>
    <linearGradient id="dsShieldFill" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#c6ffe0" stop-opacity="0.78"/>
      <stop offset="52%" stop-color="#48dc92" stop-opacity="0.68"/>
      <stop offset="100%" stop-color="#147c4e" stop-opacity="0.62"/>
    </linearGradient>
    <linearGradient id="dsSlash" x1="0" y1="1" x2="1" y2="0">
      <stop offset="0%" stop-color="#46e092" stop-opacity="0.1"/>
      <stop offset="48%" stop-color="#f2fff8" stop-opacity="1"/>
      <stop offset="100%" stop-color="#46e092" stop-opacity="0.1"/>
    </linearGradient>
    <clipPath id="dsHalfA"><polygon points="0,0 72,0 0,72"/></clipPath>
    <clipPath id="dsHalfB"><polygon points="72,0 72,72 0,72"/></clipPath>
  </defs>
  <g clip-path="url(#dsHalfA)" transform="translate(-3 -2.4) rotate(-4 36 36)">
    <path d="M36 8 L15 17 V34 C15 48 23.8 59 36 63.5 C48.2 59 57 48 57 34 V17 Z" fill="url(#dsShieldFill)" stroke="#0d5e3a" stroke-width="4" stroke-linejoin="round"/>
    <path d="M36 8 L15 17 V34 C15 48 23.8 59 36 63.5 C48.2 59 57 48 57 34 V17 Z" fill="none" stroke="#d8ffec" stroke-width="2" stroke-linejoin="round"/>
  </g>
  <g clip-path="url(#dsHalfB)" transform="translate(3.2 2.6) rotate(4 36 36)">
    <path d="M36 8 L15 17 V34 C15 48 23.8 59 36 63.5 C48.2 59 57 48 57 34 V17 Z" fill="url(#dsShieldFill)" stroke="#0d5e3a" stroke-width="4" stroke-linejoin="round"/>
    <path d="M36 8 L15 17 V34 C15 48 23.8 59 36 63.5 C48.2 59 57 48 57 34 V17 Z" fill="none" stroke="#d8ffec" stroke-width="2" stroke-linejoin="round"/>
  </g>
  <path d="M8 62 L64 10" stroke="#0d5e3a" stroke-opacity="0.65" stroke-width="7" stroke-linecap="round"/>
  <path d="M8 62 L64 10" stroke="url(#dsSlash)" stroke-width="4.8" stroke-linecap="round"/>
  <path d="M13 57 L59 15" stroke="#ffffff" stroke-width="2" stroke-linecap="round"/>
</svg>`;

const DREAM_SWORD_SVG = `<svg viewBox="0 0 56 80" aria-hidden="true">
  <defs>
    <linearGradient id="dsBlade" x1="0.5" y1="0" x2="0.5" y2="1">
      <stop offset="0%" stop-color="#ffffff" stop-opacity="0.98"/>
      <stop offset="35%" stop-color="#a2ffd0" stop-opacity="0.95"/>
      <stop offset="100%" stop-color="#2ac67c" stop-opacity="0.86"/>
    </linearGradient>
    <linearGradient id="dsGuard" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#2cc07a"/>
      <stop offset="50%" stop-color="#eafff4"/>
      <stop offset="100%" stop-color="#2cc07a"/>
    </linearGradient>
  </defs>
  <polygon points="28,3 35,20 32.5,54 28,58 23.5,54 21,20" fill="url(#dsBlade)" stroke="#0d5e3a" stroke-width="2.6" stroke-linejoin="round"/>
  <polygon points="28,3 35,20 32.5,54 28,58 23.5,54 21,20" fill="url(#dsBlade)" stroke="#e8fff3" stroke-width="1.2" stroke-linejoin="round"/>
  <line x1="28" y1="9" x2="28" y2="54" stroke="#ffffff" stroke-opacity="0.94" stroke-width="1.8" stroke-linecap="round"/>
  <path d="M12 54.5 Q28 49 44 54.5 L40 60 Q28 56.5 16 60 Z" fill="url(#dsGuard)" stroke="#0e643d" stroke-width="1.6" stroke-linejoin="round"/>
  <rect x="25.5" y="57" width="5" height="13" rx="1.8" fill="#32c47e" stroke="#0e643d" stroke-width="1.4"/>
  <polygon points="28,69.5 32.2,73.5 28,77.5 23.8,73.5" fill="#d8ffec" stroke="#0e643d" stroke-width="1.4"/>
</svg>`;

const DREAM_CROSS_SLASH_SVG = `<svg viewBox="0 0 120 120" aria-hidden="true">
  <defs>
    <linearGradient id="dsCross1" x1="0" y1="1" x2="1" y2="0">
      <stop offset="0%" stop-color="#38de8e" stop-opacity="0.08"/>
      <stop offset="50%" stop-color="#f2fff8" stop-opacity="1"/>
      <stop offset="100%" stop-color="#38de8e" stop-opacity="0.08"/>
    </linearGradient>
    <linearGradient id="dsCross2" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#38de8e" stop-opacity="0.08"/>
      <stop offset="50%" stop-color="#f2fff8" stop-opacity="1"/>
      <stop offset="100%" stop-color="#38de8e" stop-opacity="0.08"/>
    </linearGradient>
  </defs>
  <path d="M12 106 Q58 56 108 14" fill="none" stroke="#0d6640" stroke-opacity="0.62" stroke-width="10" stroke-linecap="round"/>
  <path d="M12 14 Q58 64 108 106" fill="none" stroke="#0d6640" stroke-opacity="0.62" stroke-width="10" stroke-linecap="round"/>
  <path d="M12 106 Q58 56 108 14" fill="none" stroke="url(#dsCross1)" stroke-width="6.5" stroke-linecap="round"/>
  <path d="M12 14 Q58 64 108 106" fill="none" stroke="url(#dsCross2)" stroke-width="6.5" stroke-linecap="round"/>
  <path d="M20 98 Q58 58 100 22" fill="none" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round"/>
  <path d="M20 22 Q58 62 100 98" fill="none" stroke="#ffffff" stroke-width="2.4" stroke-linecap="round"/>
  <polygon points="60,38 64.5,55.5 82,60 64.5,64.5 60,82 55.5,64.5 38,60 55.5,55.5" fill="#f4fffa" stroke="#36dc8c" stroke-width="1.2"/>
</svg>`;

let assetPromise;
export function preloadAnimationAssets() {
  assetPromise ??= Promise.all([...Object.keys(CARD_NAMES).map(name => `/assets/card/${name}.png`), "/theme/cardback.png", "/assets/stones/gem.png", "/assets/stones/crystal.png"].map(src => {
    const image = new Image(); image.src = src;
    return image.decode();
  }));
  return assetPromise;
}

export function presentationView(snapshot, game) {
  const card = data => ({ ...data, getTraits: () => ({ elements: data.elements, fates: data.fates }) });
  const players = snapshot.players.map(data => ({ ...data, hand: data.hand.map(card), covered: (data.covered ?? []).map(card),
    getStatus: id => data.statuses.filter(item => item.attachment?.effectId === id) }));
  return { ...snapshot, players, effects: game.effects, deck: { length: snapshot.deckCount }, discard: { length: snapshot.discardCount },
    _mpSeatPlayers: game._mpSeatPlayers ?? null, _mpTurnCapabilities: game._mpTurnCapabilities ?? null,
    _suppressDreamSword: Boolean(snapshot._suppressDreamSword),
    _turnEndingPlayerId: snapshot._turnEndingPlayerId ?? null,
    _turnPhase: snapshot._turnPhase ?? null,
    player: id => players[id], getHealingLimit: id => players[id].healingLimit,
    legalTargets: (id, data) => { const real = game.cards.get(data.id); return real ? game.legalTargets(id, real) : []; },
    canDrawSpecial: id => players[id].hand.length <= 3,
    stoneCounts: team => ({ gem: snapshot.teams[team].achievements.filter(kind => kind === "gem").length,
      crystal: snapshot.teams[team].achievements.filter(kind => kind === "crystal").length, total: snapshot.teams[team].achievements.length }) };
}

export class AnimationDirector {
  constructor(arena, session, { mode = "normal", speed = 1, getPerspectiveId = () => 0, canSeeHand = null } = {}) {
    this.arena = arena; this.session = session; this.mode = mode;
    this._speed = Number.isFinite(speed) && speed > 0 ? speed : 1;
    this.getPerspectiveId = getPerspectiveId;
    this.canSeeHand = canSeeHand ?? (id => id === this.getPerspectiveId());
    this.origins = new Map(); this.paused = false; this.resume = null;
    this.active = new Set(); this.table = []; this.trace = []; this.playing = false;
    this.dreamSwordTiers = new Map();
    this.dreamBurstNodes = new Map();
    this.turnEndingPlayerId = null;
    this.attackAlertBeam = null;
    this.attackAlertSpec = null;
    this.deckReveal = null;
    this.reduced = matchMedia("(prefers-reduced-motion: reduce)");
    this.layer = document.createElement("div"); this.layer.className = "animation-layer";
    this.layer.setAttribute("aria-hidden", "true"); arena.append(this.layer);
    this.onVisibility = () => { if (document.hidden && !this.paused) this.finish(); };
    this.onResize = () => { this.finish(); this.repositionAttackAlertBeam(); };
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("resize", this.onResize);
  }
  get mode() { return this._mode; }
  set mode(value) { this._mode = value; this.arena.dataset.motion = value; }
  get speed() { return this._speed; }
  set speed(value) {
    const next = Number.isFinite(value) && value > 0 ? Math.max(0.25, Math.min(4, value)) : 1;
    const ratio = next / this._speed;
    this._speed = next;
    for (const animation of this.active) {
      try { animation.playbackRate = (animation.playbackRate || 1) * ratio; } catch {}
    }
  }
  get instant() { return this.mode === "off" || this.reduced.matches || document.hidden; }
  dispose() {
    this.clearAttackAlertBeam();
    this.clearDeckReveal();
    this.clearDreamSword();
    this.finish(); this.layer.remove();
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("resize", this.onResize);
  }
  finish() { for (const animation of this.active) animation.finish(); }
  pause(value) {
    this.paused = value;
    for (const animation of this.active) value ? animation.pause() : animation.play();
    if (!value) this.resume?.();
  }
  step() {
    this.paused = true;
    if (this.active.size) this.finish(); else this.resume?.();
  }
  captureHand() {
    this.origins.clear();
    for (const node of this.arena.querySelectorAll("#hand .card")) this.origins.set(node.dataset.cardId, this.point(node));
  }
  point(node) {
    const arena = this.arena.getBoundingClientRect(), rect = node?.getBoundingClientRect() || arena;
    const sx = arena.width / this.arena.offsetWidth, sy = arena.height / this.arena.offsetHeight;
    return { x: (rect.x + rect.width / 2 - arena.x) / sx, y: (rect.y + rect.height / 2 - arena.y) / sy };
  }
  player(id) { return this.arena.querySelector(`[data-player="${id}"]`); }
  center() { return { x: this.arena.offsetWidth / 2, y: this.arena.offsetHeight / 2 }; }
  place(node, point) { node.style.left = `${point.x}px`; node.style.top = `${point.y}px`; }
  clone(card, face = true) {
    const node = document.createElement("div"); node.className = `card animation-card${face ? "" : " card-back"}`;
    node.dataset.cardId = card.id;
    if (face) node.innerHTML = cardContents({ ...card, getTraits: () => ({ elements: card.elements, fates: card.fates }) });
    this.layer.append(node); return node;
  }
  animate(node, frames, duration, { remove = false, easing = "ease-in-out" } = {}) {
    if (this.instant) { if (remove) node.remove(); return Promise.resolve(); }
    const scaledDuration = Math.max(40, Math.round(duration / this._speed));
    return this.session.wait(resolve => {
      const animation = node.animate(frames, { duration: scaledDuration, easing, fill: "forwards" });
      if (this.paused) animation.pause();
      this.active.add(animation);
      let timer = null;
      const armTimer = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (this.paused) { armTimer(); return; }
          resolve();
        }, Math.max(scaledDuration + 1500, 3000));
      };
      armTimer();
      animation.finished.then(() => resolve(), () => resolve());
      return () => { clearTimeout(timer); this.active.delete(animation); animation.cancel(); if (remove) node.remove(); };
    });
  }
  waitMs(node, duration) {
    if (this.instant || duration <= 0 || !node) return Promise.resolve();
    return this.animate(node, [{ opacity: 1 }, { opacity: 1 }], duration, { easing: "linear" });
  }
  clearDeckReveal() {
    const state = this.deckReveal;
    this.deckReveal = null;
    if (!state?.stage) return;
    try {
      for (const anim of state.stage.getAnimations?.({ subtree: true }) ?? []) anim.cancel();
    } catch {}
    state.stage.remove();
  }
  ensureDeckRevealStage(meta) {
    if (this.deckReveal?.stage?.isConnected) return this.deckReveal;
    const stage = document.createElement("div");
    stage.className = `deck-reveal-stage${meta.isBrawl ? " is-brawl" : ""}`;
    stage.dataset.revealKind = meta.isBrawl ? "brawlSupreme" : "deckReveal";
    stage.innerHTML = `<div class="deck-reveal-header"><span class="deck-reveal-title">${meta.headerTitle}</span><span class="deck-reveal-badge" data-count="0">翻牌中</span></div><div class="deck-reveal-slots"></div>`;
    const center = this.center();
    const offsetY = center.y < 360 ? 12 : -10;
    this.place(stage, { x: center.x, y: center.y + offsetY });
    this.layer.append(stage);
    const state = {
      stage,
      slots: stage.querySelector(".deck-reveal-slots"),
      badge: stage.querySelector(".deck-reveal-badge"),
      count: 0,
      isBrawl: meta.isBrawl,
      settling: false,
    };
    this.deckReveal = state;
    return state;
  }
  async settleDeckReveal({ holdMs = 420 } = {}) {
    const state = this.deckReveal;
    if (!state || state.settling) return;
    state.settling = true;
    try {
      if (this.instant) {
        this.clearDeckReveal();
        return;
      }
      if (holdMs > 0) await this.waitMs(state.stage, holdMs);
      if (this.deckReveal !== state || !state.stage.isConnected) return;
      state.stage.classList.add("is-leaving");
      await this.animate(state.stage, [
        { transform: "translate(-50%, -50%) scale(1)", opacity: 1 },
        { transform: "translate(-50%, -62%) scale(0.94)", opacity: 0 },
      ], 260, { remove: true, easing: "ease-in" });
    } finally {
      if (this.deckReveal === state) this.clearDeckReveal();
      else state.stage?.remove();
    }
  }
  async playDeckReveal(event, renderView) {
    const meta = classifyDeckReveal(event, this.deckReveal?.count ?? 0);
    if (!meta) return false;
    renderView(event.view);
    if (this.instant) {
      this.clearDeckReveal();
      return true;
    }
    const isFresh = !this.deckReveal?.stage?.isConnected;
    const state = this.ensureDeckRevealStage(meta);
    state.count = meta.index;
    state.stage.dataset.count = String(meta.index);

    const slot = document.createElement("div");
    slot.className = "deck-reveal-slot";
    slot.dataset.cardId = event.card.id;
    slot.dataset.revealIndex = String(meta.index);
    const frontHtml = cardContents({
      ...event.card,
      getTraits: () => ({ elements: event.card.elements, fates: event.card.fates }),
    });
    slot.innerHTML = `<div class="deck-reveal-flipper"><div class="card card-back deck-reveal-face deck-reveal-back"></div><div class="card deck-reveal-face deck-reveal-front">${frontHtml}</div></div><div class="deck-reveal-tag"></div>`;
    state.slots.append(slot);
    const flipper = slot.querySelector(".deck-reveal-flipper");
    const tag = slot.querySelector(".deck-reveal-tag");

    if (isFresh) {
      await this.animate(state.stage, [
        { transform: "translate(-50%, -44%) scale(0.93)", opacity: 0 },
        { transform: "translate(-50%, -50%) scale(1)", opacity: 1 },
      ], 170, { easing: "cubic-bezier(0.2, 0.85, 0.28, 1)" });
    } else {
      await this.animate(slot, [
        { transform: "translateY(-14px) scale(0.84)", opacity: 0 },
        { transform: "translateY(0) scale(1)", opacity: 1 },
      ], 150, { easing: "cubic-bezier(0.2, 0.85, 0.28, 1)" });
    }

    // Set final flipped class before WAAPI runs so cancelling the finished animation never snaps back to card back.
    flipper.classList.add("is-flipped");
    await this.animate(flipper, [
      { transform: "rotateY(0deg) scale(0.94) translateY(0px)" },
      { transform: "rotateY(90deg) scale(1.08) translateY(-10px)", offset: 0.48 },
      { transform: "rotateY(180deg) scale(1.04) translateY(-3px)", offset: 0.84 },
      { transform: "rotateY(180deg) scale(1) translateY(0px)" },
    ], 380, { easing: "cubic-bezier(0.22, 0.85, 0.3, 1)" });

    if (this.deckReveal !== state || !state.stage.isConnected) return true;
    slot.dataset.revealKind = meta.tagKind;
    tag.textContent = meta.tagText;
    tag.classList.add("is-visible");
    state.badge.textContent = meta.badgeText;
    state.badge.dataset.count = String(meta.index);
    if (meta.isMax) state.stage.classList.add("is-max");

    await Promise.all([
      this.animate(tag, [
        { transform: "translateY(5px) scale(0.88)", opacity: 0 },
        { transform: "translateY(0) scale(1)", opacity: 1 },
      ], 170, { easing: "ease-out" }),
      this.animate(state.badge, [
        { transform: "scale(1.28)" },
        { transform: "scale(1)" },
      ], 210, { easing: "cubic-bezier(0.2, 0.9, 0.3, 1)" }),
    ]);

    if (meta.continues) {
      await this.waitMs(state.stage, 260);
    } else {
      const holdMs = meta.isMax ? 760 : meta.index === 2 ? 660 : 560;
      await this.settleDeckReveal({ holdMs });
    }
    return true;
  }
  async travel(node, from, to, duration = 500, remove = false) {
    this.place(node, to);
    await this.animate(node, [
      { transform: `translate(-50%, -50%) translate(${from.x - to.x}px, ${from.y - to.y}px)`, opacity: .65 },
      { transform: "translate(-50%, -50%)", opacity: 1 },
    ], duration, { remove });
  }
  async popup(point, text, kind = "") {
    const node = document.createElement("div"); node.className = `animation-popup ${kind}`;
    node.textContent = text; this.layer.append(node); this.place(node, point);
    await this.animate(node, [
      { transform: "translate(-50%, -20%) scale(.75)", opacity: 0 },
      { transform: "translate(-50%, -60%) scale(1)", opacity: 1, offset: .25 },
      { transform: "translate(-50%, -100%) scale(1)", opacity: 0 },
    ], 700, { remove: true });
  }
  async line(source, target) {
    if (this.instant) return;
    const from = this.point(this.player(source)), to = this.point(this.player(target));
    const node = document.createElement("div"); node.className = "animation-line";
    const dx = to.x - from.x, dy = to.y - from.y;
    node.style.width = `${Math.hypot(dx, dy)}px`;
    this.place(node, from); node.style.rotate = `${Math.atan2(dy, dx)}rad`; this.layer.append(node);
    await this.animate(node, [{ transform: "scaleX(0)", opacity: 0 },
      { transform: "scaleX(1)", opacity: 1, offset: .45 }, { transform: "scaleX(1)", opacity: 0 }], 1000, { remove: true });
  }
  async admirationLink(witchId, childId) {
    if (this.instant || this.session.cancelled) return;
    const witchNode = this.player(witchId);
    const childNode = this.player(childId);
    if (!witchNode || !childNode) return;
    const from = this.point(witchNode.querySelector(".portrait-frame") || witchNode);
    const to = this.point(childNode.querySelector(".portrait-frame") || childNode);
    const dx = to.x - from.x, dy = to.y - from.y;
    const length = Math.hypot(dx, dy);
    if (!length) return;

    const beam = document.createElement("div");
    beam.className = "admiration-beam";
    beam.style.width = `${length}px`;
    this.place(beam, from);
    beam.style.rotate = `${Math.atan2(dy, dx)}rad`;

    const spark = document.createElement("div");
    spark.className = "admiration-spark";
    this.place(spark, from);

    const ripple = document.createElement("div");
    ripple.className = "admiration-ripple";
    this.place(ripple, to);

    this.layer.append(beam, spark, ripple);
    const badge = childNode.querySelector('.portrait-state-badge[data-buff-state="admiresWitch"]');
    try {
      const beamAnim = this.animate(beam, [
        { transform: "translateY(-50%) scaleX(0)", opacity: 0 },
        { transform: "translateY(-50%) scaleX(1)", opacity: 0.95, offset: 0.45 },
        { transform: "translateY(-50%) scaleX(1)", opacity: 0.72, offset: 0.72 },
        { transform: "translateY(-50%) scaleX(1)", opacity: 0 },
      ], 840, { remove: true, easing: "cubic-bezier(0.22, 0.72, 0.28, 1)" });

      const sparkAnim = this.animate(spark, [
        { transform: "translate(-50%, -50%) scale(0.55)", opacity: 0 },
        { transform: "translate(-50%, -50%) scale(1.15)", opacity: 1, offset: 0.18 },
        { transform: `translate(-50%, -50%) translate(${dx}px, ${dy}px) scale(1.05)`, opacity: 1, offset: 0.56 },
        { transform: `translate(-50%, -50%) translate(${dx}px, ${dy}px) scale(1.55)`, opacity: 0 },
      ], 660, { remove: true, easing: "cubic-bezier(0.25, 0.8, 0.25, 1)" });

      const rippleAnim = this.animate(ripple, [
        { transform: "translate(-50%, -50%) scale(0.42)", opacity: 0 },
        { transform: "translate(-50%, -50%) scale(0.52)", opacity: 0, offset: 0.46 },
        { transform: "translate(-50%, -50%) scale(0.92)", opacity: 0.88, offset: 0.64 },
        { transform: "translate(-50%, -50%) scale(1.38)", opacity: 0 },
      ], 860, { remove: true, easing: "ease-out" });

      const badgeAnim = badge
        ? this.animate(badge, [
            { filter: "brightness(1)", transform: "scale(1)" },
            { filter: "brightness(1)", transform: "scale(1)", offset: 0.46 },
            { filter: "brightness(1.75) drop-shadow(0 0 8px rgba(132, 248, 186, 0.95))", transform: "scale(1.14)", offset: 0.66 },
            { filter: "brightness(1)", transform: "scale(1)" },
          ], 860, { easing: "ease-out" })
        : Promise.resolve();

      await Promise.all([beamAnim, sparkAnim, rippleAnim, badgeAnim]);
    } finally {
      beam.remove();
      spark.remove();
      ripple.remove();
    }
  }
  clearAttackAlertBeam() {
    if (this.attackAlertBeam) {
      this.attackAlertBeam.remove();
      this.attackAlertBeam = null;
    }
    this.attackAlertSpec = null;
  }
  showAttackAlertBeam(attackerId, defenderId, alertTheme) {
    this.clearAttackAlertBeam();
    if (attackerId == null || defenderId == null || attackerId === defenderId) return;
    this.attackAlertSpec = { attackerId, defenderId, alertTheme };
    const srcNode = this.player(attackerId);
    const dstNode = this.player(defenderId);
    if (!srcNode || !dstNode) return;
    const from = this.point(srcNode.querySelector(".portrait-frame") || srcNode);
    const to = this.point(dstNode.querySelector(".portrait-frame") || dstNode);
    const dx = to.x - from.x, dy = to.y - from.y;
    const length = Math.hypot(dx, dy);
    if (length < 24) return;
    // Trim both endpoints slightly so the beam connects frame edges cleanly without covering face center.
    const padStart = Math.min(46, length * 0.16);
    const padEnd = Math.min(54, length * 0.18);
    const ux = dx / length, uy = dy / length;
    const sx = from.x + ux * padStart, sy = from.y + uy * padStart;
    const usableLen = Math.max(24, length - padStart - padEnd);

    const beam = document.createElement("div");
    beam.className = "attack-alert-beam";
    beam.style.width = `${usableLen}px`;
    beam.style.left = `${sx}px`;
    beam.style.top = `${sy}px`;
    beam.style.rotate = `${Math.atan2(dy, dx)}rad`;
    if (alertTheme) {
      beam.style.setProperty("--alert-color", alertTheme.color);
      beam.style.setProperty("--alert-bright", alertTheme.bright);
      beam.style.setProperty("--alert-soft", alertTheme.soft);
      beam.style.setProperty("--alert-glow", alertTheme.glow);
      beam.dataset.threat = alertTheme.key;
    }
    beam.innerHTML = `<span class="alert-beam-rail"></span><span class="alert-beam-pulse p1"></span><span class="alert-beam-pulse p2"></span><span class="alert-beam-head"></span>`;
    this.layer.append(beam);
    this.attackAlertBeam = beam;
  }
  repositionAttackAlertBeam() {
    if (!this.attackAlertSpec) return;
    const { attackerId, defenderId, alertTheme } = this.attackAlertSpec;
    this.showAttackAlertBeam(attackerId, defenderId, alertTheme);
  }
  setTurnEnding(playerId = null) {
    this.turnEndingPlayerId = playerId;
    if (playerId != null) this.clearDreamSword(playerId);
  }
  clearDreamSword(playerId = null) {
    const cancelNode = node => {
      try {
        for (const anim of node.getAnimations?.() ?? []) anim.cancel();
      } catch {}
      node.remove();
    };
    if (playerId == null) {
      for (const set of this.dreamBurstNodes.values()) {
        for (const node of [...set]) cancelNode(node);
        set.clear();
      }
      this.dreamBurstNodes.clear();
      this.dreamSwordTiers.clear();
      return;
    }
    const set = this.dreamBurstNodes.get(playerId);
    if (set) {
      for (const node of [...set]) cancelNode(node);
      set.clear();
      this.dreamBurstNodes.delete(playerId);
    }
    this.dreamSwordTiers.set(playerId, 0);
  }
  async dreamSwordBurst(playerId, tier) {
    if (this.instant || this.session.cancelled || this.turnEndingPlayerId === playerId) return;
    const playerNode = this.player(playerId);
    if (!playerNode) return;
    // Cancel any previous lingering burst for this player before starting the new tier burst.
    const existing = this.dreamBurstNodes.get(playerId);
    if (existing) {
      for (const old of [...existing]) {
        try { for (const anim of old.getAnimations?.() ?? []) anim.cancel(); } catch {}
        old.remove();
      }
      existing.clear();
    }
    const frameNode = playerNode.querySelector(".portrait-frame") || playerNode;
    const arenaRect = this.arena.getBoundingClientRect();
    const frameRect = frameNode.getBoundingClientRect();
    const sx = arenaRect.width / (this.arena.offsetWidth || 1);
    const sy = arenaRect.height / (this.arena.offsetHeight || 1);
    const center = {
      x: (frameRect.x + frameRect.width / 2 - arenaRect.x) / sx,
      y: (frameRect.y + frameRect.height / 2 - arenaRect.y) / sy,
    };
    const topY = (frameRect.y - arenaRect.y) / sy;

    const node = document.createElement("div");
    node.className = `dream-burst tier-${tier}`;
    let bucket = this.dreamBurstNodes.get(playerId);
    if (!bucket) { bucket = new Set(); this.dreamBurstNodes.set(playerId, bucket); }
    bucket.add(node);
    const cleanup = () => { bucket.delete(node); node.remove(); };
    if (tier === 1) {
      node.innerHTML = DREAM_SHIELD_BREAK_SVG;
      this.place(node, { x: center.x, y: center.y - 10 });
      this.layer.append(node);
      try {
        await this.animate(node, [
          { transform: "translate(-50%, -50%) scale(0.66)", opacity: 0 },
          { transform: "translate(-50%, -54%) scale(1.06)", opacity: 0.88, offset: 0.24 },
          { transform: "translate(-50%, -58%) scale(1.1)", opacity: 0.78, offset: 0.58 },
          { transform: "translate(-50%, -68%) scale(1.18)", opacity: 0 },
        ], 760, { remove: true, easing: "cubic-bezier(0.2, 0.8, 0.25, 1)" });
      } finally { cleanup(); }
    } else if (tier === 2) {
      node.innerHTML = DREAM_SWORD_SVG;
      this.place(node, { x: center.x, y: Math.max(46, topY + 6) });
      this.layer.append(node);
      try {
        await this.animate(node, [
          { transform: "translate(-50%, -18%) scale(0.72)", opacity: 0 },
          { transform: "translate(-50%, -50%) scale(1.06)", opacity: 0.94, offset: 0.28 },
          { transform: "translate(-50%, -56%) scale(1.02)", opacity: 0.88, offset: 0.64 },
          { transform: "translate(-50%, -72%) scale(0.98)", opacity: 0 },
        ], 860, { remove: true, easing: "cubic-bezier(0.22, 0.78, 0.24, 1)" });
      } finally { cleanup(); }
    } else if (tier === 4) {
      node.innerHTML = DREAM_CROSS_SLASH_SVG;
      this.place(node, center);
      this.layer.append(node);
      try {
        await this.animate(node, [
          { transform: "translate(-50%, -50%) scale(0.55) rotate(-8deg)", opacity: 0 },
          { transform: "translate(-50%, -50%) scale(1.08) rotate(0deg)", opacity: 0.96, offset: 0.26 },
          { transform: "translate(-50%, -50%) scale(1.15) rotate(2deg)", opacity: 0.82, offset: 0.56 },
          { transform: "translate(-50%, -50%) scale(1.26) rotate(4deg)", opacity: 0 },
        ], 740, { remove: true, easing: "cubic-bezier(0.18, 0.82, 0.26, 1)" });
      } finally { cleanup(); }
    } else {
      cleanup();
    }
  }
  syncDreamSword(view) {
    if (!view?.players) return;
    for (const player of view.players) {
      const nextTier = this.turnEndingPlayerId === player.id ? 0 : getDreamSwordTier(view, player);
      const prevTier = this.dreamSwordTiers.get(player.id) ?? 0;
      if (nextTier === 0) {
        if (prevTier > 0 || this.dreamBurstNodes.get(player.id)?.size) {
          this.clearDreamSword(player.id);
        } else {
          this.dreamSwordTiers.set(player.id, 0);
        }
        continue;
      }
      this.dreamSwordTiers.set(player.id, nextTier);
      if (nextTier > prevTier) {
        void this.dreamSwordBurst(player.id, nextTier).catch(() => {});
      }
    }
  }
  closeDialog(dialog) {
    if (this.session.cancelled || this.instant || dialog.hidden) return;
    const copy = dialog.cloneNode(true), point = this.point(dialog);
    copy.className = "animation-dialog-exit"; copy.inert = true;
    copy.removeAttribute("id"); for (const node of copy.querySelectorAll("[id]")) node.removeAttribute("id");
    const rect = dialog.getBoundingClientRect(), scale = this.arena.getBoundingClientRect().width / this.arena.offsetWidth;
    copy.style.width = `${rect.width / scale}px`; copy.style.height = `${rect.height / scale}px`;
    this.layer.append(copy); this.place(copy, point);
    void this.animate(copy, [{ opacity: 1, transform: "translate(-50%, -50%)" }, { opacity: 0, transform: "translate(-50%, -45%)" }], 140, { remove: true }).catch(() => {});
  }
  async clear() {
    this.clearDeckReveal();
    const nodes = this.table.splice(0);
    await Promise.all(nodes.map(node => this.animate(node, [{ opacity: 1 }, { opacity: 0, transform: "translate(-50%, -45%)" }], 250, { remove: true })));
  }
  async show(event, render) {
    this.session.assert(); this.playing = true;
    if (this.paused && !this.instant) await this.session.wait(resolve => { this.resume = resolve; return () => { this.resume = null; }; });
    const entry = { ...event }; delete entry.view;
    this.trace.push({ ...entry, status: "started", at: performance.now() });
    this.trace = this.trace.slice(-300);
    if (event.type === "turn") {
      this.turnEndingPlayerId = null;
      this.clearDeckReveal();
      this.clearDreamSword();
    } else if (event.type === "winner") {
      this.clearDeckReveal();
      this.clearDreamSword();
    }
    const isRevealContinuation = Boolean(classifyDeckReveal(event, this.deckReveal?.count ?? 0)) || event.type === "shuffle";
    if (this.deckReveal && !isRevealContinuation) {
      await this.settleDeckReveal({ holdMs: 420 });
    }
    const renderView = snapshot => {
      if (!snapshot) { render(snapshot); return; }
      if (event.type === "turn" || event.type === "winner") {
        render({ ...snapshot, _suppressDreamSword: true });
      } else if (this.turnEndingPlayerId != null) {
        render({ ...snapshot, _turnEndingPlayerId: this.turnEndingPlayerId });
      } else {
        render(snapshot);
      }
    };
    try {
      const point = this.point(this.player(event.playerId));
      const perspectiveId = this.getPerspectiveId();
      if (event.type === "move") {
        const from = event.from.zone === "hand" && event.from.playerId === perspectiveId
          ? this.origins.get(event.card.id) || this.point(this.arena.querySelector(`[data-card-id="${event.card.id}"]`) || this.player(perspectiveId))
          : event.from.playerId != null ? this.point(this.player(event.from.playerId)) : this.center();
        this.origins.delete(event.card.id);
        const face = event.visibility !== "hidden" && (event.to.zone !== "hand" || this.canSeeHand(event.to.playerId));
        const previous = this.table.find(node => node.dataset.cardId === event.card.id);
        if (previous && event.to.zone === "status") {
          this.table = this.table.filter(node => node !== previous); previous.remove();
        }
        if (event.to.zone === "status") {
          const transit = structuredClone(event.view);
          transit.players[event.to.playerId].statuses = transit.players[event.to.playerId].statuses.filter(card => card.id !== event.card.id);
          renderView(transit);
          const node = this.clone(event.card, face);
          this.place(node, from);
          try {
            await this.travel(node, from, this.center(), 500);
            await this.travel(node, this.center(), this.point(this.player(event.to.playerId)), 400, true);
          } finally { node.remove(); }
          renderView(event.view);
        } else if (event.to.zone === "outside" && event.from?.zone === "deck" && event.visibility !== "hidden") {
          await this.playDeckReveal(event, renderView);
        } else if (event.to.zone === "discard" || event.to.zone === "field") {
          renderView(event.view);
          if (this.table.length >= 4) await this.clear();
          const node = this.clone(event.card, face);
          this.place(node, from);
          this.table.push(node);
          const center = this.center();
          const movement = Promise.all(this.table.map((card, index) => this.travel(card, card === node ? from : this.point(card),
            { x: center.x + (index - (this.table.length - 1) / 2) * 114, y: center.y }, 500)));
          await Promise.all([movement, event.targetId != null && event.card.type === "attack" ? this.line(event.from.playerId, event.targetId) : Promise.resolve()]);
        }
      } else if (event.type === "cleanup") {
        renderView(event.view);
        await this.clear();
      } else if (event.type === "draw") {
        renderView(event.view);
        const replaceCount = Math.max(0, Number(event.replacementCount) || 0);
        const replaceSrc = replaceCount > 0 && event.replacementSourceId != null
          ? this.point(this.player(event.replacementSourceId))
          : null;
        const deckCount = Math.max(0, event.cards.length - replaceCount);
        const origins = event.cards.map((_, index) => {
          if (replaceSrc && index < replaceCount) {
            return { x: replaceSrc.x + (index - (replaceCount - 1) / 2) * 18, y: replaceSrc.y };
          }
          const deckIdx = index - replaceCount;
          return { ...this.center(), x: this.center().x + (deckIdx - (deckCount - 1) / 2) * 24 };
        });
        const nodes = event.cards.map((card, index) => {
          const node = this.clone(card, this.canSeeHand(event.playerId));
          this.place(node, origins[index]);
          return node;
        });
        const arrivals = event.playerId === perspectiveId ? event.cards.map(card => this.arena.querySelector(`#hand [data-card-id="${card.id}"]`)) : [];
        for (const node of arrivals) if (node) node.style.visibility = "hidden";
        try {
          const flights = nodes.map((node, index) => this.travel(node,
            origins[index],
            arrivals[index] ? this.point(arrivals[index]) : { x: point.x + (index - (nodes.length - 1) / 2) * 20, y: point.y }, 800, true));
          if (replaceSrc && event.replacementLabel) {
            flights.push(this.popup(replaceSrc, event.replacementLabel, "effect"));
          }
          await Promise.all(flights);
        } finally {
          for (const node of nodes) node.remove();
          for (const node of arrivals) if (node) node.style.visibility = "";
        }
      } else if (event.type === "discard") {
        const cards = event.cards.map(card => ({ card, from: event.playerId === perspectiveId
          ? this.origins.get(card.id) || this.point(this.arena.querySelector(`[data-card-id="${card.id}"]`) || this.player(perspectiveId)) : point }));
        this.origins.clear();
        renderView(event.view);
        await Promise.all(cards.map(({ card, from }, index) => {
          const node = this.clone(card, event.visibility !== "hidden"); this.table.push(node);
          return this.travel(node, from, { x: this.center().x + (index - (cards.length - 1) / 2) * Math.min(114, 400 / cards.length), y: this.center().y }, 500);
        }));
      } else {
        renderView(event.view);
        if (event.type === "relay") await this.line(event.sourceId, event.playerId);
        if (event.type === "damage") {
          const avatar = this.player(event.playerId)?.querySelector(".avatar");
          if (event.amount && avatar && !this.instant) {
            const source = this.point(this.player(event.sourceId));
            const length = Math.hypot(point.x - source.x, point.y - source.y) || 1;
            const dx = (point.x - source.x) * 15 / length, dy = (point.y - source.y) * 15 / length;
            await Promise.all([this.animate(avatar, [{ transform: "translate(0,0)" }, { transform: `translate(${dx}px,${dy}px)`, offset: .3 }, { transform: "translate(0,0)" }], 400), this.popup(point, String(event.amount), "damage")]);
          } else if (event.amount) await this.popup(point, String(event.amount), "damage");
        }
        if (event.type === "effect") await this.popup(point, CARD_NAMES[event.effectId] || event.effectId, "effect");
        if (event.type === "miss") await this.popup(point, event.cause === "holyLight" ? "圣光 · 未命中" : "圣盾 · 未命中", "protection");
        if (event.type === "turn") {
          const avatar = this.player(event.playerId)?.querySelector(".avatar");
          if (avatar) await this.animate(avatar, [{ transform: "scale(1)" }, { transform: "scale(1.05)", offset: .4 }, { transform: "scale(1)" }], 400);
        }
        if (event.type === "morale" || event.type === "stones" || event.type === "cup") {
          const team = document.querySelector(`#${event.team}-team`);
          const label = event.type === "morale" ? "士气" : event.type === "cup" ? "星杯" : "星石";
          const feedback = this.popup(this.point(team), `${label} ${event.amount > 0 ? "+" : ""}${event.amount}`, event.type === "cup" ? "protection" : "resource");
          const tokens = [];
          if (event.type === "stones" && event.amount > 0) {
            for (let i = 0; i < event.amount; i++) {
              const token = document.createElement("img"); token.className = "animation-token"; token.src = `/assets/stones/${event.kind}.png`;
              this.layer.append(token); tokens.push(this.travel(token, this.center(), this.point(team), 450, true));
            }
          }
          await Promise.all([feedback, ...tokens]);
        }
        if (event.type === "energy") {
          const tokens = [];
          const team = document.querySelector(`#${event.view.players[event.playerId].team}-team`);
          for (const kind of ["gem", "crystal"]) for (let i = 0; i < event[kind]; i++) {
            const token = document.createElement("img"); token.className = "animation-token"; token.src = `/assets/stones/${kind}.png`;
            this.layer.append(token); tokens.push(this.travel(token, this.point(team), point, 450, true));
          }
          await Promise.all([this.popup(point, `${event.gem + event.crystal < 0 ? "消耗" : "提炼"} ${Math.abs(event.gem + event.crystal)}`, "resource"), ...tokens]);
        }
        if (event.type === "winner") await this.popup(this.center(), `${event.team === "red" ? "红方" : "蓝方"}获胜`, "protection");
        if (["skill", "extraAction"].includes(event.type)) await this.popup(point, event.label, "protection");
        if (event.type === "healing") await this.popup(point, `治疗 ${event.amount}`, "protection");
        if (event.type === "shuffle") await this.popup(this.center(), "洗牌", "resource");
        if (event.type === "clear") await this.clear();
      }
      this.session.assert();
      this.trace.push({ sequence: event.sequence, type: event.type, status: "finished", at: performance.now() });
    } finally { this.playing = false; }
  }
}

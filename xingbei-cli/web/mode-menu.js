import {
  MIN_DRAFT_POOL_SIZE,
  MAX_DRAFT_POOL_SIZE,
  DEFAULT_DRAFT_POOL_SIZE,
  clampDraftPoolSize,
} from "/web/draft-logic.js";

const STORAGE_KEY = "xingbei.draftPoolSize";

export function loadDraftPoolSize() {
  try {
    return clampDraftPoolSize(localStorage.getItem(STORAGE_KEY));
  } catch {
    return DEFAULT_DRAFT_POOL_SIZE;
  }
}

export function saveDraftPoolSize(value) {
  const clamped = clampDraftPoolSize(value);
  try {
    localStorage.setItem(STORAGE_KEY, String(clamped));
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
  return clamped;
}

const ICONS = {
  grail: `<svg viewBox="0 0 40 40" width="34" height="34" fill="none" aria-hidden="true"><path d="M20 4l2.1 5.2L27.5 11l-5.4 1.8L20 18l-2.1-5.2L12.5 11l5.4-1.8L20 4z" fill="url(#grailGold)"/><path d="M11 15h18c-.4 6.5-3.9 11-9 11s-8.6-4.5-9-11z" stroke="url(#grailGold)" stroke-width="1.8" fill="rgba(232,193,112,0.12)"/><path d="M20 26v6m-5.5 2h11" stroke="url(#grailGold)" stroke-width="1.8" stroke-linecap="round"/><defs><linearGradient id="grailGold" x1="8" y1="4" x2="32" y2="35" gradientUnits="userSpaceOnUse"><stop stop-color="#fff0be"/><stop offset="0.5" stop-color="#e5b961"/><stop offset="1" stop-color="#a8762c"/></linearGradient></defs></svg>`,
  gear: `<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><circle cx="10" cy="10" r="2.8"/><path d="M10 2.5v2m0 11v2m7.5-7.5h-2m-11 0h-2m12.8-5.3-1.4 1.4m-7.8 7.8-1.4 1.4m10.6 0-1.4-1.4m-7.8-7.8L4.7 4.7" stroke-linecap="round"/></svg>`,
  normal: `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M12 3l2.6 5.4 6 .8-4.3 4.2 1 6-5.3-2.8-5.3 2.8 1-6L3.4 9.2l6-.8L12 3z" stroke-linejoin="round"/></svg>`,
  online: `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="8.5" cy="8.5" r="2.8"/><circle cx="16.5" cy="9.5" r="2.3"/><path d="M3.5 18.5c.6-3 2.8-4.5 5-4.5s4.4 1.5 5 4.5M14.2 14.3c1-.4 2-.5 2.8-.3 1.8.4 3 1.7 3.5 4.2" stroke-linecap="round"/><path d="M17.5 3.5a4.5 4.5 0 0 1 3 3M18.8 5.2a2.2 2.2 0 0 1 1.4 1.4" stroke-linecap="round"/></svg>`,
  multi: `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="12" cy="7" r="2.6"/><circle cx="5.5" cy="15.5" r="2.3"/><circle cx="18.5" cy="15.5" r="2.3"/><path d="M10.4 9.2 7.2 13.6m6.4-4.4 3.2 4.4M8 16h8" stroke-linecap="round"/></svg>`,
  bp: `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M12 3l7 3v5.5c0 4.6-3 7.9-7 9.5-4-1.6-7-4.9-7-9.5V6l7-3z" stroke-linejoin="round"/><path d="M9 12h6m-3-3v6" stroke-linecap="round"/></svg>`,
  cmbp: `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M7 4h10v5a5 5 0 0 1-10 0V4z"/><path d="M7 6H4.5a2 2 0 0 0 0 4H7m10-4h2.5a2 2 0 0 1 0 4H17M12 14v5m-4 1h8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  spectate: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M2.5 12S6 6.5 12 6.5 21.5 12 21.5 12 18 17.5 12 17.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/></svg>`,
  test: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M9 3h6m-5 0v5.5L5.2 17a2 2 0 0 0 1.7 3h10.2a2 2 0 0 0 1.7-3L14 8.5V3" stroke-linecap="round" stroke-linejoin="round"/><path d="M7.5 14.5h9" stroke-linecap="round"/></svg>`,
  developer: `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M8.5 8 4.5 12l4 4m7-8 4 4-4 4m-2.2-9.5-2.6 11" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  codex: `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M4.5 5.5A2.5 2.5 0 0 1 7 3h12.5v16H7a2.5 2.5 0 0 0-2.5 2.5v-16z" stroke-linejoin="round"/><path d="M4.5 19.5A2.5 2.5 0 0 1 7 17h12.5M9 7.5h6.5M9 11h5" stroke-linecap="round"/></svg>`,
};

const MAIN_MODES = [
  {
    id: "online",
    title: "多人联机",
    tag: "好友同玩 · 自选头像名字 · 手动/随机阵营 · 3–10 选 1",
    accent: "online",
    icon: ICONS.online,
    ready: true,
    wide: true,
  },
  {
    id: "normal",
    title: "普通模式",
    tag: "随机坐次 · 公平 X 选 1",
    accent: "gold",
    icon: ICONS.normal,
    ready: true,
  },
  {
    id: "multi",
    title: "多控模式",
    tag: "3 控通牌 · 1v1 阵营对抗",
    accent: "duel",
    icon: ICONS.multi,
    ready: true,
  },
  {
    id: "bp",
    title: "BP 模式",
    tag: "固定 122112 · 简化禁选 + 暗排落座",
    accent: "bp",
    icon: ICONS.bp,
    ready: true,
  },
  {
    id: "cm-bp",
    title: "CM-BP 模式",
    tag: "固定 122112 · 50 标准将 · 选堆+插Ban",
    accent: "cmbp",
    icon: ICONS.cmbp,
    ready: true,
  },
];

// Equal-row comparison table specs across all 3 test modes (highlighting differences per row).
const TEST_MODES = [
  {
    id: "spectate",
    title: "观战模式",
    tag: "全 AI 对弈",
    accent: "info",
    icon: ICONS.spectate,
    specs: [
      { key: "操控", val: "全 6 席 AI 自主对战", diff: true },
      { key: "视野", val: "全场 6 席明牌", diff: false },
      { key: "选角", val: "自由指定坐次与阵容", diff: false },
      { key: "工具", val: "暂停/继续观察推演", diff: true },
    ],
  },
  {
    id: "test",
    title: "沙盒模式",
    tag: "单控调试",
    accent: "sandbox",
    icon: ICONS.test,
    specs: [
      { key: "操控", val: "单控 1 席 + 5 名 AI", diff: true },
      { key: "视野", val: "全场 6 席明牌", diff: false },
      { key: "选角", val: "自由指定坐次与阵容", diff: false },
      { key: "工具", val: "调士气/摸弃牌/重演回合", diff: true },
    ],
  },
  {
    id: "developer",
    title: "开发者模式",
    tag: "全席接管",
    accent: "dev",
    icon: ICONS.developer,
    specs: [
      { key: "操控", val: "全 6 席人工接管", diff: true },
      { key: "视野", val: "全场 6 席明牌", diff: false },
      { key: "选角", val: "自由指定坐次与阵容", diff: false },
      { key: "工具", val: "全决策手动/跳过回合", diff: true },
    ],
  },
];

const OTHER_MODES = [
  {
    id: "codex",
    title: "图鉴",
    tag: "全角色技能 · 当前 AI 胜率",
    accent: "gold",
    icon: ICONS.codex,
    ready: true,
  },
];

// Three-tab main lobby: 主模式 / 测试模式 / 其他 (plus inline settings panel for draft pool size X = 3..10).
export function choosePlayMode({ session, elements, openModal, closeModal, initialTab = "main" }) {
  return session.wait(resolve => {
    let activeTab = ["main", "test", "other"].includes(initialTab) ? initialTab : "main";
    let settingsOpen = false;
    let poolSize = loadDraftPoolSize();
    let previewMode = null;

    const dialog = elements.modal.querySelector(".dialog");
    dialog.classList.add("lobby-dialog");

    function renderLobby() {
      elements.modalBody.replaceChildren();
      elements.modalActions.replaceChildren();

      if (previewMode) {
        elements.modalTitle.textContent = previewMode.title;
        const sub = document.createElement("div");
        sub.className = "lobby-brand-sub";
        sub.textContent = "模式预告 · 即将推出";
        const card = document.createElement("div");
        card.className = "bp-preview-box";
        const p = document.createElement("p");
        p.textContent = previewMode.detail;
        card.append(p);
        elements.modalBody.append(sub, card);

        const back = document.createElement("button");
        back.type = "button";
        back.className = "primary-action";
        back.textContent = "返回模式大厅";
        back.addEventListener("click", () => { previewMode = null; renderLobby(); });
        elements.modalActions.append(back);
        return;
      }

      elements.modalTitle.textContent = "星杯传说";

      const brand = document.createElement("div");
      brand.className = "lobby-brand";
      brand.innerHTML = `<span class="lobby-crest">${ICONS.grail}</span><span class="lobby-brand-sub">GRAIL OF STARS · 3v3 策略卡牌对战</span>`;

      const header = document.createElement("div");
      header.className = "lobby-header";

      const tabs = document.createElement("div");
      tabs.className = "lobby-tabs";
      tabs.setAttribute("role", "tablist");
      for (const [id, label] of [["main", "主模式"], ["test", "测试模式"], ["other", "其他"]]) {
        const tab = document.createElement("button");
        tab.type = "button";
        tab.role = "tab";
        tab.className = `lobby-tab${activeTab === id ? " active" : ""}`;
        tab.dataset.tab = id;
        tab.setAttribute("aria-selected", String(activeTab === id));
        tab.textContent = label;
        tab.addEventListener("click", () => { activeTab = id; renderLobby(); });
        tabs.append(tab);
      }

      const settingsToggle = document.createElement("button");
      settingsToggle.type = "button";
      settingsToggle.className = `lobby-settings-btn${settingsOpen ? " active" : ""}`;
      settingsToggle.setAttribute("aria-expanded", String(settingsOpen));
      settingsToggle.innerHTML = `${ICONS.gear}<span>设置</span>`;
      settingsToggle.addEventListener("click", () => { settingsOpen = !settingsOpen; renderLobby(); });

      header.append(tabs, settingsToggle);
      elements.modalBody.append(brand, header);

      if (settingsOpen) {
        const panel = document.createElement("div");
        panel.className = "lobby-settings";

        const row = document.createElement("div");
        row.className = "setting-row";
        const label = document.createElement("label");
        label.htmlFor = "draft-pool-range";
        label.innerHTML = `<strong>每席候选角色数 X</strong><small>普通模式与多控模式全员按 X 公平发将（范围 ${MIN_DRAFT_POOL_SIZE}–${MAX_DRAFT_POOL_SIZE}，6 席互不重复）</small>`;

        const controls = document.createElement("div");
        controls.className = "setting-stepper";

        const minus = document.createElement("button");
        minus.type = "button";
        minus.textContent = "−";
        minus.disabled = poolSize <= MIN_DRAFT_POOL_SIZE;

        const range = document.createElement("input");
        range.id = "draft-pool-range";
        range.type = "range";
        range.min = String(MIN_DRAFT_POOL_SIZE);
        range.max = String(MAX_DRAFT_POOL_SIZE);
        range.step = "1";
        range.value = String(poolSize);

        const valueBadge = document.createElement("span");
        valueBadge.className = "setting-value";
        valueBadge.textContent = `${poolSize} 名`;

        const plus = document.createElement("button");
        plus.type = "button";
        plus.textContent = "+";
        plus.disabled = poolSize >= MAX_DRAFT_POOL_SIZE;

        const presets = document.createElement("div");
        presets.className = "setting-presets";
        const presetBtns = [3, 5, 7, 10].map(val => {
          const b = document.createElement("button");
          b.type = "button";
          b.className = `preset-chip${poolSize === val ? " active" : ""}`;
          b.textContent = String(val);
          b.addEventListener("click", () => updateSize(val));
          return b;
        });
        presets.append(...presetBtns);

        const updateSize = next => {
          poolSize = saveDraftPoolSize(next);
          range.value = String(poolSize);
          valueBadge.textContent = `${poolSize} 名`;
          minus.disabled = poolSize <= MIN_DRAFT_POOL_SIZE;
          plus.disabled = poolSize >= MAX_DRAFT_POOL_SIZE;
          for (const b of presetBtns) b.classList.toggle("active", Number(b.textContent) === poolSize);
        };
        minus.addEventListener("click", () => updateSize(poolSize - 1));
        plus.addEventListener("click", () => updateSize(poolSize + 1));
        range.addEventListener("input", () => updateSize(range.value));

        controls.append(minus, range, plus, valueBadge);
        row.append(label, controls);
        panel.append(row, presets);
        elements.modalBody.append(panel);
      }

      const grid = document.createElement("div");
      grid.className = `mode-grid ${activeTab === "main" ? "main-grid" : activeTab === "test" ? "test-grid" : "other-grid"}`;
      const list = activeTab === "main" ? MAIN_MODES : activeTab === "test" ? TEST_MODES : OTHER_MODES;
      for (const item of list) {
        const card = document.createElement("button");
        card.type = "button";
        card.className = `mode-card accent-${item.accent}${item.ready === false ? " placeholder" : ""}${item.specs ? " has-specs" : " compact-mode"}${item.wide ? " wide-mode" : ""}`;
        card.dataset.mode = item.id;
        const specsMarkup = item.specs
          ? `<ul class="mode-spec-list">${item.specs.map(s => `<li class="mode-spec-row${s.diff ? " spec-diff" : ""}"><span class="spec-dot" aria-hidden="true">·</span><span class="spec-key">${s.key}</span><span class="spec-val">${s.val}</span></li>`).join("")}</ul>`
          : "";
        card.innerHTML = `
          <span class="mode-card-top">
            <span class="mode-icon">${item.icon}</span>
            <span class="mode-card-titles">
              <strong>${item.title}</strong>
              <span class="mode-tag">${item.tag}</span>
            </span>
            ${item.badge ? `<em class="mode-badge">${item.badge}</em>` : `<span class="mode-arrow" aria-hidden="true">›</span>`}
          </span>
          ${specsMarkup}
        `;
        card.addEventListener("click", () => {
          if (item.ready === false) {
            previewMode = item;
            renderLobby();
            return;
          }
          resolve({ mode: item.id, tab: activeTab, poolSize });
        });
        grid.append(card);
      }
      elements.modalBody.append(grid);
    }

    renderLobby();
    openModal();

    return () => {
      dialog.classList.remove("lobby-dialog");
      closeModal();
    };
  });
}

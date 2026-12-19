// Multiplayer lobby, hero-portrait avatar picker, custom nickname editor, and waiting room UI.
import {
  MIN_DRAFT_POOL_SIZE,
  MAX_DRAFT_POOL_SIZE,
  clampDraftPoolSize,
} from "/web/draft-logic.js";
import { loadDraftPoolSize, saveDraftPoolSize } from "/web/mode-menu.js";
import {
  getHeroAvatarCatalog,
  getAvatarMeta,
  portraitSrcFromSlug,
  loadMpProfile,
  saveMpProfile,
  loadRoomSession,
  saveRoomSession,
  clearRoomSession,
  buildRoomInviteUrl,
  updateUrlRoomParam,
  mpApi,
} from "/web/mp-client-game.js";

function escapeHtml(text) {
  return String(text ?? "").replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[ch]));
}

async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch { /* fallback below */ }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.append(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

// Searchable 72-hero portrait avatar picker overlay (mounted inside #window so it never clobbers #modal).
export function openHeroAvatarPicker({ currentHeroId, stage = document.querySelector("#window") }) {
  const catalog = getHeroAvatarCatalog();
  return new Promise(resolve => {
    const overlay = document.createElement("div");
    overlay.className = "overlay-card-modal mp-avatar-overlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", "选择英雄头像");
    overlay.innerHTML = `
      <div class="overlay-card-panel mp-avatar-panel">
        <div class="mp-avatar-head">
          <h3>选择头像（全英雄立绘）</h3>
          <button type="button" class="mp-avatar-close" aria-label="关闭">×</button>
        </div>
        <div class="mp-avatar-search-bar">
          <input type="search" class="mp-input mp-avatar-search" placeholder="搜索英雄名称…" autocomplete="off">
          <span class="mp-avatar-count"></span>
        </div>
        <div class="mp-avatar-grid"></div>
      </div>
    `;
    stage.append(overlay);

    const searchInput = overlay.querySelector(".mp-avatar-search");
    const countEl = overlay.querySelector(".mp-avatar-count");
    const grid = overlay.querySelector(".mp-avatar-grid");
    const closeBtn = overlay.querySelector(".mp-avatar-close");

    let settled = false;
    const finish = value => {
      if (settled) return;
      settled = true;
      document.removeEventListener("keydown", onKey, true);
      overlay.remove();
      resolve(value);
    };
    const onKey = event => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        finish(null);
      }
    };
    document.addEventListener("keydown", onKey, true);
    closeBtn.addEventListener("click", () => finish(null));
    overlay.addEventListener("click", event => {
      if (event.target === overlay) finish(null);
    });

    function renderGrid(query = "") {
      const q = query.trim().toLowerCase();
      const filtered = q
        ? catalog.filter(h => h.name.toLowerCase().includes(q) || h.id.toLowerCase().includes(q))
        : catalog;
      countEl.textContent = `${filtered.length} / ${catalog.length}`;
      grid.replaceChildren();
      for (const item of filtered) {
        const btn = document.createElement("button");
        btn.type = "button";
        const active = item.id === currentHeroId;
        btn.className = `mp-avatar-option${active ? " selected" : ""}`;
        btn.dataset.heroId = item.id;
        btn.setAttribute("aria-pressed", String(active));
        btn.innerHTML = `
          <span class="mp-avatar-thumb"><img src="${item.portraitSrc}" alt="" loading="lazy"></span>
          <span class="mp-avatar-label">${escapeHtml(item.name)}</span>
        `;
        btn.addEventListener("click", () => finish(item.id));
        grid.append(btn);
      }
    }

    searchInput.addEventListener("input", () => renderGrid(searchInput.value));
    renderGrid("");
    searchInput.focus();
  });
}

// Inline profile edit dialog when already inside a room lobby.
export function openRoomProfileEditor({ profile, stage = document.querySelector("#window") }) {
  return new Promise(resolve => {
    let draftName = profile.name || "";
    let draftAvatarId = profile.avatarHeroId;
    const overlay = document.createElement("div");
    overlay.className = "overlay-card-modal mp-profile-overlay";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-label", "修改玩家头像与名字");
    overlay.innerHTML = `
      <div class="overlay-card-panel mp-profile-edit-panel">
        <h3>修改头像与名字</h3>
        <div class="mp-profile-row">
          <button type="button" class="mp-avatar-btn" title="点击更换英雄头像">
            <img class="mp-profile-avatar-img" alt="">
            <span class="mp-avatar-edit-pill">换头像</span>
          </button>
          <div class="mp-profile-fields">
            <label class="mp-field-label" for="mp-edit-name">玩家昵称（最多 16 字）</label>
            <input id="mp-edit-name" type="text" class="mp-input" maxlength="16" placeholder="输入自定义名字">
            <span class="mp-profile-hero-hint"></span>
          </div>
        </div>
        <div class="confirm-overlay-actions">
          <button type="button" class="primary-action mp-profile-save">保存修改</button>
          <button type="button" class="ghost mp-profile-cancel">取消</button>
        </div>
      </div>
    `;
    stage.append(overlay);

    const img = overlay.querySelector(".mp-profile-avatar-img");
    const hint = overlay.querySelector(".mp-profile-hero-hint");
    const avatarBtn = overlay.querySelector(".mp-avatar-btn");
    const nameInput = overlay.querySelector("#mp-edit-name");
    const saveBtn = overlay.querySelector(".mp-profile-save");
    const cancelBtn = overlay.querySelector(".mp-profile-cancel");
    nameInput.value = draftName;

    const syncAvatar = () => {
      const meta = getAvatarMeta(draftAvatarId);
      img.src = meta.portraitSrc;
      hint.textContent = `当前头像：${meta.name}`;
    };
    syncAvatar();

    let settled = false;
    const finish = val => {
      if (settled) return;
      settled = true;
      document.removeEventListener("keydown", onKey, true);
      overlay.remove();
      resolve(val);
    };
    const onKey = event => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        finish(null);
      }
    };
    document.addEventListener("keydown", onKey, true);

    avatarBtn.addEventListener("click", async () => {
      const picked = await openHeroAvatarPicker({ currentHeroId: draftAvatarId, stage });
      if (picked) {
        draftAvatarId = picked;
        syncAvatar();
      }
    });
    cancelBtn.addEventListener("click", () => finish(null));
    overlay.addEventListener("click", e => { if (e.target === overlay) finish(null); });
    const commit = () => {
      const cleaned = nameInput.value.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 16);
      if (!cleaned) {
        nameInput.focus();
        nameInput.classList.add("is-invalid");
        return;
      }
      finish(saveMpProfile({ name: cleaned, avatarHeroId: draftAvatarId }));
    };
    saveBtn.addEventListener("click", commit);
    nameInput.addEventListener("keydown", e => { if (e.key === "Enter") commit(); });
    nameInput.addEventListener("input", () => nameInput.classList.remove("is-invalid"));
    nameInput.focus();
  });
}

// Step 1: Multiplayer Lobby (profile setup + create room + join by code + public room list).
export function openMultiplayerLobby({
  session,
  elements,
  openModal,
  closeModal,
  notify,
  initialRoomCode = "",
}) {
  return session.wait(resolve => {
    const stage = document.querySelector("#window");
    const dialog = elements.modal.querySelector(".dialog");
    dialog.classList.add("lobby-dialog", "mp-dialog");

    let profile = loadMpProfile();
    if (!profile.name) {
      profile = { ...profile, name: `旅人${String(Math.floor(100 + Math.random() * 900))}` };
    }
    let joinCode = String(initialRoomCode || "").trim().toUpperCase();
    let roomsList = [];
    let loadingRooms = true;
    let busyAction = false;
    let errorBanner = "";

    async function refreshRooms() {
      loadingRooms = true;
      render();
      try {
        const data = await mpApi.listRooms();
        if (session.cancelled) return;
        roomsList = data.rooms ?? [];
      } catch (err) {
        if (session.cancelled) return;
        errorBanner = err?.message || "无法获取房间列表";
      } finally {
        if (!session.cancelled) {
          loadingRooms = false;
          render();
        }
      }
    }

    function commitProfileFromInput() {
      const input = elements.modalBody.querySelector("#mp-lobby-name");
      const raw = input ? input.value : profile.name;
      const cleaned = raw.replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 16);
      profile = saveMpProfile({ name: cleaned || "星杯玩家", avatarHeroId: profile.avatarHeroId });
      return profile;
    }

    async function handleCreateRoom() {
      if (busyAction) return;
      const saved = commitProfileFromInput();
      busyAction = true;
      errorBanner = "";
      render();
      try {
        const poolSize = loadDraftPoolSize();
        const res = await mpApi.createRoom({
          profile: saved,
          campMode: "manual",
          poolSize,
        });
        if (session.cancelled) return;
        saveRoomSession(res.code, { token: res.token, memberId: res.memberId });
        updateUrlRoomParam(res.code);
        resolve({ code: res.code, token: res.token, memberId: res.memberId, room: res.room });
      } catch (err) {
        if (!session.cancelled) {
          errorBanner = err?.message || "创建房间失败";
          busyAction = false;
          render();
        }
      }
    }

    async function handleJoinRoom(targetCode) {
      const normalized = String(targetCode || joinCode || "").trim().toUpperCase();
      if (!normalized) {
        errorBanner = "请输入房间号";
        render();
        return;
      }
      if (busyAction) return;
      const saved = commitProfileFromInput();
      busyAction = true;
      errorBanner = "";
      render();
      try {
        const existing = loadRoomSession(normalized);
        const res = await mpApi.joinRoom(normalized, {
          profile: saved,
          token: existing?.token ?? "",
        });
        if (session.cancelled) return;
        saveRoomSession(res.code, { token: res.token, memberId: res.memberId });
        updateUrlRoomParam(res.code);
        resolve({ code: res.code, token: res.token, memberId: res.memberId, room: res.room });
      } catch (err) {
        if (!session.cancelled) {
          errorBanner = err?.message || "加入房间失败";
          busyAction = false;
          render();
        }
      }
    }

    function render() {
      const avatarMeta = getAvatarMeta(profile.avatarHeroId);
      elements.modalTitle.textContent = "多人联机大厅";
      elements.modalBody.replaceChildren();
      elements.modalActions.replaceChildren();

      const wrap = document.createElement("div");
      wrap.className = "mp-lobby-wrap";

      if (initialRoomCode) {
        const invite = document.createElement("div");
        invite.className = "mp-invite-banner";
        invite.innerHTML = `<span>已通过邀请链接定位房间 <strong>${escapeHtml(joinCode)}</strong>，确认头像与名字后即可加入</span>`;
        wrap.append(invite);
      }

      if (errorBanner) {
        const errEl = document.createElement("div");
        errEl.className = "mp-error-banner";
        errEl.textContent = errorBanner;
        wrap.append(errEl);
      }

      // Player Profile Card (Hero Avatar + Custom Name)
      const profileCard = document.createElement("section");
      profileCard.className = "mp-card mp-profile-card";
      profileCard.innerHTML = `
        <div class="mp-card-head">
          <strong>我的联机形象</strong>
          <small>头像从全英雄中选择 · 名字自由定制</small>
        </div>
        <div class="mp-profile-row">
          <button type="button" class="mp-avatar-btn" id="mp-pick-avatar-btn" title="点击选择英雄头像">
            <img class="mp-profile-avatar-img" src="${avatarMeta.portraitSrc}" alt="">
            <span class="mp-avatar-edit-pill">换头像</span>
          </button>
          <div class="mp-profile-fields">
            <label class="mp-field-label" for="mp-lobby-name">自定义名字</label>
            <input id="mp-lobby-name" type="text" class="mp-input" maxlength="16" value="${escapeHtml(profile.name)}" placeholder="输入你的名字（1–16字）">
            <span class="mp-profile-hero-hint">头像英雄：${escapeHtml(avatarMeta.name)}</span>
          </div>
        </div>
      `;
      profileCard.querySelector("#mp-pick-avatar-btn").addEventListener("click", async () => {
        const input = profileCard.querySelector("#mp-lobby-name");
        if (input) profile = { ...profile, name: input.value.slice(0, 16) };
        const picked = await openHeroAvatarPicker({ currentHeroId: profile.avatarHeroId, stage });
        if (picked && !session.cancelled) {
          profile = saveMpProfile({ name: profile.name || "星杯玩家", avatarHeroId: picked });
          render();
        }
      });
      const nameInput = profileCard.querySelector("#mp-lobby-name");
      nameInput.addEventListener("input", () => {
        profile = { ...profile, name: nameInput.value.slice(0, 16) };
      });
      nameInput.addEventListener("blur", () => {
        if (profile.name.trim()) profile = saveMpProfile(profile);
      });
      wrap.append(profileCard);

      // Create / Join Row
      const actionRow = document.createElement("section");
      actionRow.className = "mp-card mp-entry-card";
      actionRow.innerHTML = `
        <div class="mp-entry-actions">
          <button type="button" class="primary-action mp-create-btn" id="mp-create-room-btn"${busyAction ? " disabled" : ""}>创建新房间</button>
          <div class="mp-join-bar">
            <input id="mp-join-code-input" type="text" class="mp-input mp-code-input" maxlength="10" value="${escapeHtml(joinCode)}" placeholder="输入房间号">
            <button type="button" class="mp-join-btn" id="mp-join-code-btn"${busyAction ? " disabled" : ""}>加入房间</button>
          </div>
        </div>
      `;
      actionRow.querySelector("#mp-create-room-btn").addEventListener("click", handleCreateRoom);
      const codeInput = actionRow.querySelector("#mp-join-code-input");
      codeInput.addEventListener("input", () => {
        joinCode = codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10);
        codeInput.value = joinCode;
      });
      codeInput.addEventListener("keydown", e => { if (e.key === "Enter") handleJoinRoom(joinCode); });
      actionRow.querySelector("#mp-join-code-btn").addEventListener("click", () => handleJoinRoom(joinCode));
      wrap.append(actionRow);

      // Public Rooms List
      const listCard = document.createElement("section");
      listCard.className = "mp-card mp-rooms-card";
      const listHead = document.createElement("div");
      listHead.className = "mp-card-head";
      listHead.innerHTML = `<strong>当前在线房间</strong>`;
      const refreshBtn = document.createElement("button");
      refreshBtn.type = "button";
      refreshBtn.className = "ghost mp-mini-btn";
      refreshBtn.textContent = loadingRooms ? "刷新中…" : "刷新列表";
      refreshBtn.disabled = loadingRooms;
      refreshBtn.addEventListener("click", refreshRooms);
      listHead.append(refreshBtn);
      listCard.append(listHead);

      const listBody = document.createElement("div");
      listBody.className = "mp-rooms-list";
      if (loadingRooms && !roomsList.length) {
        listBody.innerHTML = `<div class="mp-empty-hint">正在加载房间列表…</div>`;
      } else if (!roomsList.length) {
        listBody.innerHTML = `<div class="mp-empty-hint">暂无在线房间，点击「创建新房间」邀请好友同玩吧！</div>`;
      } else {
        for (const item of roomsList) {
          const row = document.createElement("div");
          row.className = "mp-room-item";
          const campLabel = item.campMode === "manual" ? "手动选阵营" : "随机阵营";
          const phaseLabel = item.phase === "lobby" ? "等待中" : item.phase === "draft" ? "选将中" : item.phase === "playing" ? "对局中" : "已结束";
          const savedSess = loadRoomSession(item.code);
          const canJoin = (item.phase === "lobby" && item.playerCount < item.maxPlayers) || Boolean(savedSess?.token);
          row.innerHTML = `
            <img class="mp-room-host-avatar" src="${portraitSrcFromSlug(item.hostAvatarPortrait)}" alt="">
            <div class="mp-room-meta">
              <div class="mp-room-title">
                <strong class="mp-room-code-text">${escapeHtml(item.code)}</strong>
                <span class="mp-room-host-name">${escapeHtml(item.hostName)} 的房间</span>
              </div>
              <div class="mp-room-tags">
                <span class="mp-tag">${campLabel}</span>
                <span class="mp-tag">${item.poolSize} 选 1</span>
                <span class="mp-tag">${item.playerCount}/${item.maxPlayers} 人</span>
                <span class="mp-tag phase-${item.phase}">${phaseLabel}</span>
              </div>
            </div>
          `;
          const joinBtn = document.createElement("button");
          joinBtn.type = "button";
          joinBtn.className = savedSess?.token ? "primary-action mp-mini-btn" : "mp-mini-btn";
          joinBtn.textContent = savedSess?.token ? "重连" : (canJoin ? "加入" : phaseLabel);
          joinBtn.disabled = !canJoin || busyAction;
          joinBtn.addEventListener("click", () => handleJoinRoom(item.code));
          row.append(joinBtn);
          listBody.append(row);
        }
      }
      listCard.append(listBody);
      wrap.append(listCard);

      elements.modalBody.append(wrap);

      const backBtn = document.createElement("button");
      backBtn.type = "button";
      backBtn.className = "ghost";
      backBtn.textContent = "返回模式大厅";
      backBtn.addEventListener("click", () => {
        updateUrlRoomParam(null);
        resolve(null);
      });
      elements.modalActions.append(backBtn);
    }

    render();
    openModal();

    // If URL carried ?room=CODE and we already have a saved session token, reconnect seamlessly!
    if (joinCode && loadRoomSession(joinCode)?.token) {
      void handleJoinRoom(joinCode);
    } else {
      void refreshRooms();
    }

    return () => {
      dialog.classList.remove("lobby-dialog", "mp-dialog");
      closeModal();
    };
  });
}

// Step 2: Multiplayer Waiting Room (manual camp selection / random camp, pool size 3..10, ready, start).
export function createMultiplayerRoomView({
  room: initialRoom,
  token,
  memberId,
  elements,
  openModal,
  closeModal,
  notify,
  onLeave,
}) {
  const stage = document.querySelector("#window");
  const dialog = elements.modal.querySelector(".dialog");
  let currentRoom = initialRoom;
  let busy = false;
  let open = false;

  function render() {
    if (!open || !currentRoom) return;
    const room = currentRoom;
    const me = room.members.find(m => m.id === memberId) ?? null;
    const isHost = room.hostMemberId === memberId;
    const redMembers = room.members.filter(m => m.team === "red");
    const blueMembers = room.members.filter(m => m.team === "blue");
    const unreadyOthers = room.members.filter(m => !m.isHost && !m.ready);
    const aiFillCount = Math.max(0, 6 - room.members.length);

    dialog.classList.add("lobby-dialog", "mp-dialog", "mp-room-dialog");
    elements.modalTitle.textContent = `联机房间 · ${room.code}`;
    elements.modalBody.replaceChildren();
    elements.modalActions.replaceChildren();

    const wrap = document.createElement("div");
    wrap.className = "mp-room-wrap";

    // Top Invite & Profile Strip
    const topBar = document.createElement("div");
    topBar.className = "mp-room-topbar";
    topBar.innerHTML = `
      <div class="mp-room-code-box">
        <span class="mp-code-label">房间号</span>
        <strong class="mp-code-value">${escapeHtml(room.code)}</strong>
        <button type="button" class="ghost mp-mini-btn" id="mp-copy-code">复制房间号</button>
        <button type="button" class="ghost mp-mini-btn" id="mp-copy-link">复制邀请链接</button>
      </div>
      <div class="mp-room-me-box">
        <button type="button" class="ghost mp-mini-btn" id="mp-edit-profile-btn">改名 / 换头像</button>
      </div>
    `;
    topBar.querySelector("#mp-copy-code").addEventListener("click", async () => {
      const ok = await copyText(room.code);
      notify(ok ? `已复制房间号：${room.code}` : `房间号：${room.code}`);
    });
    topBar.querySelector("#mp-copy-link").addEventListener("click", async () => {
      const link = buildRoomInviteUrl(room.code);
      const ok = await copyText(link);
      notify(ok ? "已复制好友邀请链接，发送即可直达房间" : link);
    });
    topBar.querySelector("#mp-edit-profile-btn").addEventListener("click", async () => {
      if (!me) return;
      const updated = await openRoomProfileEditor({
        profile: { name: me.name, avatarHeroId: me.avatarHeroId },
        stage,
      });
      if (!updated) return;
      try {
        await mpApi.updateProfile(room.code, token, updated);
        notify("头像与名字已更新");
      } catch (err) {
        notify(err?.message || "更新失败");
      }
    });
    wrap.append(topBar);

    // Room Settings Panel (Camp Mode + Draft Pool Size 3..10 + AI Mode)
    const settingsCard = document.createElement("section");
    settingsCard.className = "mp-card mp-settings-card";

    // Camp Mode row
    const campRow = document.createElement("div");
    campRow.className = "mp-setting-line";
    const campLabel = document.createElement("div");
    campLabel.className = "mp-setting-label";
    campLabel.innerHTML = `<strong>阵营分配</strong><small>${room.campMode === "manual" ? "房间内自选红蓝阵营，开局后在各自阵营内随机座次" : "开局后全员随机分配红蓝阵营与座次"}</small>`;

    const campControls = document.createElement("div");
    campControls.className = "mp-segmented";
    for (const [modeId, label] of [["manual", "手动选择阵营"], ["random", "随机阵营"]]) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `mp-seg-btn${room.campMode === modeId ? " active" : ""}`;
      btn.dataset.campMode = modeId;
      btn.textContent = label;
      btn.disabled = !isHost || busy;
      btn.addEventListener("click", async () => {
        if (!isHost || room.campMode === modeId || busy) return;
        busy = true;
        render();
        try {
          await mpApi.updateSettings(room.code, token, { campMode: modeId });
        } catch (err) {
          notify(err?.message || "切换阵营模式失败");
        } finally {
          busy = false;
          render();
        }
      });
      campControls.append(btn);
    }
    campRow.append(campLabel, campControls);
    settingsCard.append(campRow);

    // Pool Size row (3..10)
    const poolRow = document.createElement("div");
    poolRow.className = "mp-setting-line mp-pool-line";
    const poolLabel = document.createElement("div");
    poolLabel.className = "mp-setting-label";
    poolLabel.innerHTML = `<strong>待选角色数</strong><small>每席独立发将 ${MIN_DRAFT_POOL_SIZE}–${MAX_DRAFT_POOL_SIZE} 选 1（6 席互不重复）</small>`;

    const poolControls = document.createElement("div");
    poolControls.className = "mp-pool-controls";

    const updatePool = async nextSize => {
      const clamped = clampDraftPoolSize(nextSize);
      if (!isHost || clamped === room.poolSize || busy) return;
      saveDraftPoolSize(clamped);
      busy = true;
      render();
      try {
        await mpApi.updateSettings(room.code, token, { poolSize: clamped });
      } catch (err) {
        notify(err?.message || "设置待选角色数失败");
      } finally {
        busy = false;
        render();
      }
    };

    const stepper = document.createElement("div");
    stepper.className = "setting-stepper";
    const minus = document.createElement("button");
    minus.type = "button";
    minus.textContent = "−";
    minus.disabled = !isHost || busy || room.poolSize <= MIN_DRAFT_POOL_SIZE;
    minus.addEventListener("click", () => updatePool(room.poolSize - 1));

    const range = document.createElement("input");
    range.type = "range";
    range.min = String(MIN_DRAFT_POOL_SIZE);
    range.max = String(MAX_DRAFT_POOL_SIZE);
    range.step = "1";
    range.value = String(room.poolSize);
    range.disabled = !isHost || busy;
    range.setAttribute("aria-label", "待选角色数");
    range.addEventListener("change", () => updatePool(range.value));

    const plus = document.createElement("button");
    plus.type = "button";
    plus.textContent = "+";
    plus.disabled = !isHost || busy || room.poolSize >= MAX_DRAFT_POOL_SIZE;
    plus.addEventListener("click", () => updatePool(room.poolSize + 1));

    const valBadge = document.createElement("span");
    valBadge.className = "setting-value";
    valBadge.textContent = `${room.poolSize} 名`;
    stepper.append(minus, range, plus, valBadge);

    const presets = document.createElement("div");
    presets.className = "setting-presets";
    for (const val of [3, 5, 7, 10]) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = `preset-chip${room.poolSize === val ? " active" : ""}`;
      chip.textContent = String(val);
      chip.disabled = !isHost || busy;
      chip.addEventListener("click", () => updatePool(val));
      presets.append(chip);
    }

    poolControls.append(stepper, presets);
    poolRow.append(poolLabel, poolControls);
    settingsCard.append(poolRow);

    if (room.v36Available && aiFillCount > 0) {
      const aiRow = document.createElement("div");
      aiRow.className = "mp-setting-line";
      const aiLabel = document.createElement("div");
      aiLabel.className = "mp-setting-label";
      aiLabel.innerHTML = `<strong>AI 补位强度</strong><small>当前空余 ${aiFillCount} 席将由 V3.9 AI 补位</small>`;
      const aiSeg = document.createElement("div");
      aiSeg.className = "mp-segmented";
      for (const [mId, label] of [["fast", "极速"], ["search", "思考(H6)"], ["deep", "深度(H12)"]]) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = `mp-seg-btn${room.aiSearchMode === mId ? " active" : ""}`;
        b.textContent = label;
        b.disabled = !isHost || busy;
        b.addEventListener("click", async () => {
          if (!isHost || room.aiSearchMode === mId || busy) return;
          busy = true; render();
          try { await mpApi.updateSettings(room.code, token, { aiSearchMode: mId }); }
          catch (err) { notify(err?.message || "切换 AI 强度失败"); }
          finally { busy = false; render(); }
        });
        aiSeg.append(b);
      }
      aiRow.append(aiLabel, aiSeg);
      settingsCard.append(aiRow);
    }

    wrap.append(settingsCard);

    // Member slot helper
    const renderMemberSlot = member => {
      const slot = document.createElement("div");
      slot.className = `mp-slot occupied${member.id === memberId ? " is-me" : ""}${member.connected ? "" : " is-offline"}`;
      const badges = [];
      if (member.isHost) badges.push(`<span class="mp-badge host">房主</span>`);
      else badges.push(`<span class="mp-badge ${member.ready ? "ready" : "waiting"}">${member.ready ? "已准备" : "未准备"}</span>`);
      if (member.id === memberId) badges.push(`<span class="mp-badge me">我</span>`);
      if (!member.connected) badges.push(`<span class="mp-badge offline">重连中</span>`);
      slot.innerHTML = `
        <img class="mp-slot-avatar" src="${portraitSrcFromSlug(member.avatarPortrait)}" alt="">
        <div class="mp-slot-info">
          <strong class="mp-slot-name">${escapeHtml(member.name)}</strong>
          <div class="mp-slot-badges">${badges.join("")}</div>
        </div>
      `;
      if (isHost && member.id !== memberId) {
        const kick = document.createElement("button");
        kick.type = "button";
        kick.className = "mp-kick-btn";
        kick.title = `移出 ${member.name}`;
        kick.textContent = "×";
        kick.addEventListener("click", async () => {
          try { await mpApi.kickMember(room.code, token, member.id); }
          catch (err) { notify(err?.message || "操作失败"); }
        });
        slot.append(kick);
      }
      return slot;
    };

    const renderAiSlot = () => {
      const slot = document.createElement("div");
      slot.className = "mp-slot empty";
      slot.innerHTML = `<span class="mp-ai-dot">AI</span><span class="mp-slot-empty-text">空位 · 开局 AI 补位</span>`;
      return slot;
    };

    if (room.campMode === "manual") {
      const campsGrid = document.createElement("div");
      campsGrid.className = "mp-camps-grid";
      for (const [teamKey, teamTitle, list] of [
        ["red", "红方阵营", redMembers],
        ["blue", "蓝方阵营", blueMembers],
      ]) {
        const col = document.createElement("section");
        col.className = `mp-camp-col team-${teamKey}`;
        const head = document.createElement("div");
        head.className = "mp-camp-head";
        head.innerHTML = `<strong>${teamTitle} <span>(${list.length}/3)</span></strong>`;
        if (me && me.team !== teamKey && list.length < 3) {
          const switchBtn = document.createElement("button");
          switchBtn.type = "button";
          switchBtn.className = `mp-join-team-btn team-${teamKey}`;
          switchBtn.textContent = `加入${teamKey === "red" ? "红方" : "蓝方"}`;
          switchBtn.disabled = busy;
          switchBtn.addEventListener("click", async () => {
            if (busy) return;
            busy = true; render();
            try { await mpApi.setTeam(room.code, token, teamKey); }
            catch (err) { notify(err?.message || "切换阵营失败"); }
            finally { busy = false; render(); }
          });
          head.append(switchBtn);
        }
        col.append(head);
        const slots = document.createElement("div");
        slots.className = "mp-slot-list";
        for (const m of list) slots.append(renderMemberSlot(m));
        for (let i = list.length; i < 3; i++) slots.append(renderAiSlot());
        col.append(slots);
        campsGrid.append(col);
      }
      wrap.append(campsGrid);
    } else {
      const randomPanel = document.createElement("section");
      randomPanel.className = "mp-card mp-random-pool";
      randomPanel.innerHTML = `<div class="mp-card-head"><strong>房间成员 (${room.members.length}/6)</strong><small>开局后全员随机分配红/蓝阵营与座次</small></div>`;
      const grid = document.createElement("div");
      grid.className = "mp-random-grid";
      for (const m of room.members) grid.append(renderMemberSlot(m));
      for (let i = room.members.length; i < 6; i++) grid.append(renderAiSlot());
      randomPanel.append(grid);
      wrap.append(randomPanel);
    }

    elements.modalBody.append(wrap);

    // Footer buttons
    const leaveBtn = document.createElement("button");
    leaveBtn.type = "button";
    leaveBtn.className = "ghost";
    leaveBtn.textContent = "退出房间";
    leaveBtn.addEventListener("click", async () => {
      try { await mpApi.leaveRoom(room.code, token); } catch { /* ignore */ }
      clearRoomSession(room.code);
      updateUrlRoomParam(null);
      onLeave?.();
    });
    elements.modalActions.append(leaveBtn);

    if (isHost) {
      const startBtn = document.createElement("button");
      startBtn.type = "button";
      startBtn.className = "primary-action";
      startBtn.id = "mp-start-draft-btn";
      if (unreadyOthers.length > 0) {
        startBtn.textContent = `等待 ${unreadyOthers.length} 人准备…`;
        startBtn.disabled = true;
      } else {
        startBtn.textContent = aiFillCount > 0 ? `开始选将（${aiFillCount}席AI补位）` : "开始选将（6人满员）";
        startBtn.disabled = busy;
      }
      startBtn.addEventListener("click", async () => {
        if (busy || unreadyOthers.length > 0) return;
        busy = true; render();
        try {
          await mpApi.startDraft(room.code, token);
        } catch (err) {
          notify(err?.message || "开始选将失败");
          busy = false;
          render();
        }
      });
      elements.modalActions.append(startBtn);
    } else if (me) {
      const readyBtn = document.createElement("button");
      readyBtn.type = "button";
      readyBtn.className = me.ready ? "ghost" : "primary-action";
      readyBtn.id = "mp-ready-btn";
      readyBtn.textContent = me.ready ? "取消准备" : "准备就绪";
      readyBtn.disabled = busy;
      readyBtn.addEventListener("click", async () => {
        if (busy) return;
        busy = true; render();
        try {
          await mpApi.setReady(room.code, token, !me.ready);
        } catch (err) {
          notify(err?.message || "操作失败");
        } finally {
          busy = false;
          render();
        }
      });
      elements.modalActions.append(readyBtn);
    }
  }

  return {
    show(nextRoom = currentRoom) {
      currentRoom = nextRoom;
      if (!open) {
        open = true;
        openModal();
      }
      render();
    },
    update(nextRoom) {
      currentRoom = nextRoom;
      if (open) render();
    },
    hide() {
      if (!open) return;
      open = false;
      dialog.classList.remove("lobby-dialog", "mp-dialog", "mp-room-dialog");
      closeModal();
    },
  };
}

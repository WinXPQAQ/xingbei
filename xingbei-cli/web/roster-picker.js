import { SEAT_LAYOUTS, seatNamesForTeams } from "../src/engine.js";

export const SEAT_LABELS = ["红一", "蓝一", "蓝二", "红二", "红三", "蓝三"];
export { SEAT_LAYOUTS };

export function validateRoster(ids, heroes) {
  const available = new Set(heroes.map(hero => hero.id));
  if (ids.length !== 6 || ids.some(id => !available.has(id)) || new Set(ids).size !== 6) {
    throw new Error("请为六个位置分别选择不同的已实现角色");
  }
  return [...ids];
}

// Shared by test/sandbox/spectate/developer modes. No roster is committed before the explicit start click.
export function chooseRoster(session, heroes, elements, open, close, { allowBack = false } = {}) {
  return session.wait(resolve => {
    elements.modalTitle.textContent = "指定座次与六人阵容（按逆时针顺序）";
    elements.modalBody.replaceChildren();
    elements.modalActions.replaceChildren();

    let activeLayout = SEAT_LAYOUTS[0];
    const layoutBar = document.createElement("div");
    layoutBar.className = "layout-picker";
    const layoutLabel = document.createElement("span");
    layoutLabel.className = "layout-picker-label";
    layoutLabel.textContent = "座次安排（6种二连位次）";
    const layoutSelect = document.createElement("select");
    layoutSelect.className = "layout-select";
    layoutSelect.setAttribute("aria-label", "座次安排");
    for (const layout of SEAT_LAYOUTS) layoutSelect.add(new Option(layout.label, layout.id));
    const randomLayoutBtn = document.createElement("button");
    randomLayoutBtn.type = "button";
    randomLayoutBtn.className = "layout-random-btn";
    randomLayoutBtn.textContent = "随机位次";
    layoutBar.append(layoutLabel, layoutSelect, randomLayoutBtn);

    const grid = document.createElement("div");
    grid.className = "roster-picker";
    const seatLabels = [];
    const selects = SEAT_LABELS.map((name, seat) => {
      const row = document.createElement("label");
      const label = document.createElement("span");
      label.className = "seat-label";
      const select = document.createElement("select");
      select.dataset.seat = seat;
      select.add(new Option("请选择角色", ""));
      for (const hero of heroes) select.add(new Option(hero.name, hero.id));
      select.onchange = update;
      row.append(label, select); grid.append(row);
      seatLabels.push(label);
      return select;
    });

    function renderSeatHeaders() {
      const names = seatNamesForTeams(activeLayout.teams);
      activeLayout.teams.forEach((team, seat) => {
        const text = `${seat + 1}号位 · ${names[seat]}`;
        seatLabels[seat].innerHTML = `<span class="seat-badge ${team}">${team === "red" ? "红" : "蓝"}</span> ${text}`;
        selects[seat].setAttribute("aria-label", text);
      });
    }
    renderSeatHeaders();

    layoutSelect.onchange = () => {
      activeLayout = SEAT_LAYOUTS.find(item => item.id === layoutSelect.value) ?? SEAT_LAYOUTS[0];
      renderSeatHeaders();
    };
    randomLayoutBtn.onclick = () => {
      const choices = SEAT_LAYOUTS.filter(item => item.id !== activeLayout.id);
      activeLayout = choices[Math.floor(Math.random() * choices.length)] ?? SEAT_LAYOUTS[0];
      layoutSelect.value = activeLayout.id;
      renderSeatHeaders();
    };

    const start = document.createElement("button");
    start.textContent = "开始对局"; start.disabled = true;
    function update() {
      const ids = selects.map(select => select.value);
      for (const select of selects) for (const option of select.options) {
        option.disabled = !!option.value && option.value !== select.value && ids.includes(option.value);
      }
      try { validateRoster(ids, heroes); start.disabled = false; }
      catch { start.disabled = true; }
    }
    start.onclick = () => {
      update();
      if (!start.disabled) {
        resolve({
          heroIds: validateRoster(selects.map(select => select.value), heroes),
          teams: [...activeLayout.teams],
          layoutId: activeLayout.id,
        });
      }
    };
    elements.modalBody.append(layoutBar, grid);
    if (allowBack) {
      const back = document.createElement("button");
      back.type = "button";
      back.className = "ghost";
      back.textContent = "返回";
      back.onclick = () => resolve(null);
      elements.modalActions.append(back);
    }
    elements.modalActions.append(start); open();
    return close;
  });
}

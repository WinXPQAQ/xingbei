// Playwright verification for unified skill release windows across 3 viewports.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const base = process.env.BASE_URL || "http://127.0.0.1:4173";
const output = resolve(process.argv[2] || "xingbei-cli/artifacts/frontend/skill-windows");
await mkdir(output, { recursive: true });

const browser = await chromium.launch({ args: ["--no-sandbox"], ...(process.env.BROWSER_EXECUTABLE ? { executablePath: process.env.BROWSER_EXECUTABLE } : {}) });
const checks = [];
const issues = [];
const check = (label, value) => { assert.ok(value, label); checks.push(label); };

function boxesOverlap(a, b, tolerance = 1) {
  if (!a || !b || a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return false;
  return !(a.x + a.width <= b.x + tolerance || b.x + b.width <= a.x + tolerance || a.y + a.height <= b.y + tolerance || b.y + b.height <= a.y + tolerance);
}

try {
  const viewports = [
    { width: 1440, height: 900 },
    { width: 1280, height: 720 },
    { width: 390, height: 844 },
  ];

  for (const viewport of viewports) {
    const tag = `${viewport.width}x${viewport.height}`;
    const page = await browser.newPage({ viewport, hasTouch: viewport.width < 500 });
    page.setDefaultTimeout(10000);
    page.on("pageerror", error => issues.push(`${tag} pageerror: ${error.message}`));
    page.on("response", response => {
      if (response.status() >= 400) issues.push(`${tag} http ${response.status()}: ${response.url()}`);
    });
    page.on("console", message => {
      if (message.type() === "error") issues.push(`${tag} console: ${message.text()}`);
    });

    const state = () => page.evaluate(() => window.xingbeiDev.exportState());
    const click = name => page.getByRole("button", { name, exact: true }).click();
    const waitAction = () => page.waitForFunction(() => window.xingbeiDev?.exportState().phase === "action");
    async function gotoScene(id) {
      await page.goto(`${base}/web/dev.html?scene=${id}&motion=off`);
      await waitAction();
      await page.locator(".dev-tools").evaluate(el => { el.style.visibility = "hidden"; });
    }
    async function activateIfNeeded() {
      const btn = page.locator("#activate-turn");
      if (await btn.isVisible()) {
        await btn.click();
        for (let step = 0; step < 5; step++) {
          await page.waitForTimeout(40);
          const s = await state();
          if (s.game.turn?.activationDone && s.phase === "action") break;
          const decline = page.getByRole("button", { name: "不发动", exact: true });
          if (await decline.isVisible()) await decline.click();
        }
        await page.waitForFunction(() => window.xingbeiDev?.exportState().game.turn?.activationDone === true && window.xingbeiDev?.exportState().phase === "action");
      }
    }

    // 1. ButterflyDancer: 0-card/0-target confirmation, [0,1]-card initial enable, mode switch + covered card-tile picker.
    await gotoScene("hero-butterflyDancer");
    await activateIfNeeded();
    await click("蛹化");
    check(`${tag} 0牌0目标技能打开配置窗且未立即扣费`, await page.locator(".skill-cast-bar").isVisible() && (await state()).game.players[0].energy.gem === 1);
    check(`${tag} 0牌0目标确认发动初始可用`, await page.getByRole("button", { name: "确认发动", exact: true }).isEnabled());
    await page.keyboard.press("Escape");
    check(`${tag} Esc取消主动技能配置窗不扣费`, await page.locator(".skill-cast-bar").count() === 0 && (await state()).game.players[0].energy.gem === 1);

    await click("舞动");
    check(`${tag} [0,1]选牌技能0牌初始可确认`, await page.getByRole("button", { name: "确认发动", exact: true }).isEnabled());
    await page.locator('#hand .card[data-index="0"]').click();
    check(`${tag} [0,1]选牌技能可切换为1牌`, (await state()).pendingChoice.selectedCards.length === 1 && await page.getByRole("button", { name: "确认发动", exact: true }).isEnabled());
    await page.locator('#hand .card[data-index="0"]').click();
    check(`${tag} [0,1]选牌技能撤回后仍可0牌确认`, (await state()).pendingChoice.selectedCards.length === 0 && await page.getByRole("button", { name: "确认发动", exact: true }).isEnabled());
    await click("确认发动");
    await page.waitForFunction(() => window.xingbeiDev.exportState().current === 1);
    check(`${tag} 舞动0牌摸1并加茧结算正确`, (await state()).game.players[0].hand.length === 3 && (await state()).game.players[0].covered.length === 3);

    await gotoScene("hero-butterflyDancer");
    await activateIfNeeded();
    await click("倒逆之蝶");
    await click("移除1蛹");
    check(`${tag} 倒逆之蝶切至移除1蛹无需目标直接可确认`, await page.getByRole("button", { name: "确认发动", exact: true }).isEnabled());
    await click("确认发动");
    // Choose energy payment (gem vs crystal) via unified stonePicker!
    await page.waitForFunction(() => window.xingbeiDev.exportState().pendingChoice?.windowKind === "stonePicker");
    check(`${tag} 能量付费走统一stonePicker且带星石图`, await page.locator(".stone-combo-btn img.stone-icon").count() >= 2);
    await page.locator(".stone-combo-btn").first().click();
    // Discard 2 cards
    await page.waitForFunction(() => window.xingbeiDev.exportState().pendingChoice?.type === "hand");
    await page.locator('#hand .card[data-index="0"]').click();
    await page.locator('#hand .card[data-index="1"]').click();
    await click("确认弃置");
    // selectCovered: 2 cocoons rendered as visual card tiles!
    await page.waitForFunction(() => window.xingbeiDev.exportState().pendingChoice?.windowKind === "cardPicker");
    const bodyBox = await page.locator("#modal-body").boundingBox();
    const actionsBox = await page.locator(".dialog > #modal-actions").boundingBox();
    check(`${tag} 盖牌弹窗脚部与内容区零重叠`, !boxesOverlap(bodyBox, actionsBox));
    check(`${tag} 盖牌选择显示真实牌面卡片与标题含茧`, await page.locator(".picker-card-tile").count() === 2 && (await page.locator("#modal-title").textContent()).includes("茧"));
    check(`${tag} 盖牌图片完整加载`, await page.locator(".picker-card-tile .image").first().evaluate(img => img.complete && img.naturalWidth > 0));
    if (viewport.width === 1440 || viewport.width === 390) {
      await page.screenshot({ path: resolve(output, `card-picker-${tag}.png`) });
    }
    await page.locator(".picker-card-tile").first().click();
    await click("确认");
    await page.waitForFunction(() => document.querySelectorAll(".picked-chip").length === 1);
    check(`${tag} 多张盖牌第2步显示已选筹码`, await page.locator(".picked-chip").count() === 1);
    await page.locator(".picker-card-tile").first().click();
    await click("确认");
    // Removing a spell cocoon triggers withering (凋零) skillOffer!
    await page.waitForFunction(() => window.xingbeiDev.exportState().pendingChoice?.skillId === "withering");
    check(`${tag} 移法术茧触发凋零统一询问窗`, await page.locator('.skill-dialog[data-window-kind="skillOffer"]').isVisible());
    await click("不发动");
    await page.waitForFunction(() => window.xingbeiDev.exportState().current === 1);
    check(`${tag} 倒逆之蝶移蛹结算完成`, (await state()).game.players[0].hero.state.chrysalises === 0);

    // 2. Adventurer: mode feasibility disabling + live mode/card/target staging.
    await gotoScene("hero-adventurer");
    await activateIfNeeded();
    await click("欺诈");
    check(`${tag} 冒险家欺诈暗系模式因缺3同系牌被提前禁用`, await page.locator('.cast-mode-btn:disabled').filter({ hasText: "暗系" }).count() === 1);
    await page.locator(".cast-mode-btn:enabled").filter({ hasText: "火系" }).click();
    await page.locator('#hand .card[data-index="0"]').click();
    await page.locator('#hand .card[data-index="1"]').click();
    await page.locator('.player.targetable[data-player="1"]').click();
    check(`${tag} 欺诈选中目标显示①角标并启用确认发动`, await page.locator('.player[data-player="1"] .target-order').textContent() === "1" && await page.getByRole("button", { name: "确认发动", exact: true }).isEnabled());
    if (viewport.width === 1440 || viewport.width === 390) {
      await page.screenshot({ path: resolve(output, `skill-cast-modes-${tag}.png`) });
    }
    await click("取消");
    check(`${tag} 取消欺诈保留全部手牌`, (await state()).game.players[0].hand.length === 3 && (await state()).phase === "action");

    // 3. Saint: variable multi-target direct board toggle (no "目标人数" modal!).
    await gotoScene("hero-saint");
    await activateIfNeeded();
    await click("圣疗");
    check(`${tag} 圣疗无目标人数二次弹窗`, await page.locator("#modal").isHidden() && await page.locator(".skill-cast-bar").isVisible());
    await page.locator('.player.targetable[data-player="0"]').click();
    await page.locator('.player.targetable[data-player="3"]').click();
    await page.locator('.player.targetable[data-player="4"]').click();
    check(`${tag} 圣疗直接点选3名目标显示1/2/3序号`, (await page.locator('.player[data-player="0"] .target-order').textContent()) === "1" && (await page.locator('.player[data-player="3"] .target-order').textContent()) === "2" && (await page.locator('.player[data-player="4"] .target-order').textContent()) === "3");
    if (viewport.width === 1440 || viewport.width === 390) {
      await page.screenshot({ path: resolve(output, `multi-target-${tag}.png`) });
    }
    await page.locator('.player.targetable[data-player="3"]').click();
    check(`${tag} 再点已选目标可撤选并重排序号`, await page.locator('.player[data-player="3"] .target-order').count() === 0 && (await page.locator('.player[data-player="4"] .target-order').textContent()) === "2");
    await click("取消");

    // 4. Elementalist full 7 active skills: wrapping without overflow + skill inspector + hybrid 1-target commit + "不发动" wording.
    await gotoScene("hero-elementalist-full");
    await activateIfNeeded();
    check(`${tag} 元素师7主动技能同时显示`, await page.locator(".hero-action").count() === 7);
    const shellBox = await page.locator("#window").boundingBox();
    const controlBox = await page.locator("#control").boundingBox();
    const handBox = await page.locator("#handcards1").boundingBox();
    const allButtonsInBounds = await page.locator("#control button:visible").evaluateAll((nodes, bounds) =>
      nodes.every(node => {
        const r = node.getBoundingClientRect();
        return r.left >= bounds.x - 1 && r.right <= bounds.x + bounds.width + 1 && r.top >= bounds.y - 1 && r.bottom <= bounds.y + bounds.height + 1;
      }), shellBox);
    check(`${tag} 7技能栏全部在视口内无溢出`, allButtonsInBounds);
    check(`${tag} 7技能栏不遮挡手牌区`, !boxesOverlap(controlBox, handBox, 4));
    if (viewport.width === 1440 || viewport.width === 390) {
      await page.screenshot({ path: resolve(output, `seven-skills-${tag}.png`) });
    }
    await page.locator("#toggle-skills").click();
    check(`${tag} 技能速查抽屉打开并展示元素师技能`, await page.locator("#skill-inspector").isVisible() && await page.locator(".inspector-skill").count() >= 7);
    if (viewport.width === 1440 || viewport.width === 390) {
      await page.screenshot({ path: resolve(output, `skill-inspector-${tag}.png`) });
    }
    await page.keyboard.press("Escape");
    check(`${tag} Esc关闭技能速查抽屉`, await page.locator("#skill-inspector").isHidden());

    // Hybrid 1-target commit: elementIgnition (0-card, fixed 1-target) -> click target directly!
    await click("元素点燃");
    check(`${tag} 固定单目标元素点燃无多余确认发动按钮`, await page.getByRole("button", { name: "确认发动", exact: true }).count() === 0);
    await page.locator('.player.targetable[data-player="1"]').click();
    await waitAction();
    // Extra spell action: fireball (1-card, fixed 1-target) -> click card -> click target directly!
    await click("火球");
    check(`${tag} 固定单目标火球无多余确认发动按钮`, await page.getByRole("button", { name: "确认发动", exact: true }).count() === 0);
    await page.locator("#hand .card:not(.unusable):enabled").first().click();
    await page.locator('.player.targetable[data-player="1"]').click();
    // Optional extra fire discard uses unified "不发动" wording (NOT combat "不响应"!).
    await page.waitForFunction(() => window.xingbeiDev.exportState().pendingChoice?.type === "hand");
    check(`${tag} 非战斗可选弃牌显示不发动而非不响应`, await page.getByRole("button", { name: "不发动", exact: true }).count() === 1 && await page.getByRole("button", { name: "不响应", exact: true }).count() === 0);
    await click("不发动");
    // Triggers elementAbsorption skillOffer (elements now 0 < 3)!
    await page.waitForFunction(() => window.xingbeiDev.exportState().pendingChoice?.skillId === "elementAbsorption");
    check(`${tag} 触发技能询问展示时机与技能简介`, await page.locator(".dialog-badge.timing").isVisible() && (await page.locator(".dialog-summary").textContent()).includes("元素"));
    if (viewport.width === 1440 || viewport.width === 390) {
      await page.screenshot({ path: resolve(output, `skill-offer-${tag}.png`) });
    }
    await click("不发动");
    await page.waitForFunction(() => window.xingbeiDev.exportState().current === 1);

    // 5. Mystic: chooseVisibleCard visual card-tile picker + non-discard cardChoice wording.
    await gotoScene("hero-mystic");
    await activateIfNeeded();
    await click("真言术");
    await click("确认发动");
    await page.waitForFunction(() => window.xingbeiDev.exportState().pendingChoice?.windowKind === "cardPicker");
    check(`${tag} 真言术展示牌使用可视化牌面网格`, await page.locator(".picker-card-tile").count() === 2);
    await page.locator(".picker-card-tile").first().click();
    await click("确认");
    await page.waitForFunction(() => window.xingbeiDev.exportState().phase === "target");
    check(`${tag} 选言灵后直接进入场内点目标`, await page.locator(".player.targetable").count() >= 1);

    // 6. Combat response red-line check: attack-switch holyLight confirm-only & empty response unchanged.
    await page.goto(`${base}/web/dev.html?scene=attack-switch&motion=off`, { waitUntil: "networkidle" });
    await page.waitForFunction(() => window.xingbeiDev && !window.xingbeiDev.animations().playing);
    await page.locator(".dev-tools").evaluate(el => { el.style.visibility = "hidden"; });
    await page.waitForTimeout(60);
    await page.locator("#dev-step").evaluate(el => el.click());
    await page.waitForFunction(() => window.xingbeiDev.exportState().pendingChoice?.type === "hand");
    check(`${tag} 战斗响应未选牌仅显示不响应`, (await page.locator("#modal-actions button:visible").allTextContents()).join() === "不响应");
    await page.locator('#hand .card[data-index="3"]').click();
    check(`${tag} 战斗响应圣光仅显示确认且提示一致`, (await page.locator("#modal-actions button:visible").allTextContents()).join() === "确认" && (await page.locator("#hint").textContent()) === `${(await state()).pendingChoice.title}，确认使用圣光`);
    await page.keyboard.press("Escape");
    check(`${tag} 战斗响应Esc撤回圣光恢复不响应`, (await state()).selectedCard === null && (await page.locator("#modal-actions button:visible").allTextContents()).join() === "不响应");

    await page.close();
  }

  check("无控制台、页面或素材错误", issues.length === 0);
} finally {
  await writeFile(resolve(output, "results.json"), JSON.stringify({ checks, issues }, null, 2));
  await browser.close();
}
console.log(`verify-skill-windows: ${checks.length} checks passed`);

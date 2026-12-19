import { GOD_EATER_HERO_IDS, WAVE_TWO_HERO_IDS, WAVE_THREE_HERO_IDS, WAVE_FOUR_HERO_IDS, WAVE_FIVE_HERO_IDS, WAVE_SIX_HERO_IDS, WAVE_SEVEN_HERO_IDS, WAVE_NINE_HERO_IDS, WAVE_EIGHT_HERO_IDS } from "./src/hero.js";
import { AI_POLICY_VERSION } from "./src/ai.js";
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, resolve, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { createGameRecordStore } from "./tools/game-record-store.mjs";
import { createMultiplayerService } from "./multiplayer/room-store.mjs";

const projectRoot = fileURLToPath(new URL(".", import.meta.url));
const assetRoot = join(projectRoot, "assets");
const port = Number(process.env.PORT || 4173);
const host = process.env.HOST || "0.0.0.0";
const modelPort = process.env.MODEL_PORT;
const modelBaseUrl = (process.env.MODEL_URL || (modelPort ? `http://127.0.0.1:${modelPort}` : "")).replace(/\/+$/, "");
const testMode = process.env.TEST_MODE === "1";
const recordDirectory = process.env.GAME_RECORD_DIR || "";
const ruleRevision = process.env.RULE_REVISION || "xingbei-1.7.4-v3.9";
const escapeInlineJson = value => JSON.stringify(value).replace(/</g, "\\u003c");
// Fetch identity from the actual inference process, never a hand-written UI label.
const modelIdentity = modelBaseUrl ? await (async () => {
  const response = await fetch(`${modelBaseUrl}/health`, { signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error("模型身份读取失败");
  return response.json();
})() : null;
const isV36Identity = modelIdentity?.protocol === "entity-v3.6";
if (modelIdentity && !isV36Identity && !['v1.5', 'experimental/hero-foundation-1'].includes(modelIdentity.baseline)) throw new Error('不支持的模型基础策略');
const defaultV36SourceRoot = resolve(projectRoot, "../research/ai/2026-11-15-branch-targets/source");
const sourceRoot = process.env.V36_SOURCE_ROOT
  ? resolve(process.env.V36_SOURCE_ROOT)
  : (isV36Identity && await stat(defaultV36SourceRoot).then(s => s.isDirectory()).catch(() => false)
    ? defaultV36SourceRoot
    : projectRoot);
const heroRoster = { "god-eater": GOD_EATER_HERO_IDS, "wave-nine": WAVE_NINE_HERO_IDS, "wave-eight": WAVE_EIGHT_HERO_IDS, "wave-seven": WAVE_SEVEN_HERO_IDS, "wave-six": WAVE_SIX_HERO_IDS, "wave-five": WAVE_FIVE_HERO_IDS, "wave-four": WAVE_FOUR_HERO_IDS, "wave-two": WAVE_TWO_HERO_IDS, "wave-three": WAVE_THREE_HERO_IDS }[process.env.HERO_PREVIEW];
const rosterScript = testMode && heroRoster ? `<script>window.XINGBEI_HERO_ROSTER=${escapeInlineJson(heroRoster)};</script>` : "";
const modelScript = modelIdentity ? (
  isV36Identity
    ? `<script>window.XINGBEI_MODEL=true;window.XINGBEI_MODEL_PROTOCOL="entity-v3.6";window.XINGBEI_MODEL_META=${escapeInlineJson({ label: modelIdentity.label, baseLabel: modelIdentity.baseLabel, searchMode: modelIdentity.searchMode, searchPresets: modelIdentity.searchPresets, hasBeliefHead: modelIdentity.hasBeliefHead, hasTacticalV38: Boolean(modelIdentity.hasTacticalV38), draftReady: Boolean(modelIdentity.draftReady), hasBpPolicy: Boolean(modelIdentity.hasBpPolicy), checkpointSha256: modelIdentity.checkpointSha256 ?? null, revision: modelIdentity.revision ?? null, device: modelIdentity.device ?? null })};</script>`
    : `<script>window.XINGBEI_MODEL=true;window.XINGBEI_MODEL_BASELINE=${escapeInlineJson(modelIdentity.baseline)};</script>`
) : '';
const recordScript = recordDirectory
  ? `<script>window.XINGBEI_RECORDING=true;window.XINGBEI_RULE_REVISION=${escapeInlineJson(ruleRevision)};</script>`
  : '';
const aiLabel = modelIdentity ? modelIdentity.label : AI_POLICY_VERSION.replace(/^v/, "AI ");
const LEGACY_TRAINING_ALLOWLIST = new Set(["/training/candidates.mjs", "/training/observation.mjs", "/training/preview.mjs", "/training/teacher.mjs"]);
const V36_TRAINING_ALLOWLIST = new Set([
  "/training/candidates.mjs",
  "/training/decision-runner.mjs",
  "/training/decision-space.mjs",
  "/training/public-hand-memory.mjs",
  "/training/v3-activation.mjs",
  "/training/v3-attacks.mjs",
  "/training/v3-hero-choices.mjs",
  "/training/entity/observation.mjs",
  "/training/entity/hero-state.mjs",
]);
const { version } = JSON.parse(await readFile(join(projectRoot, "package.json"), "utf8"));
const handleRecords = createGameRecordStore(recordDirectory, {
  applicationVersion: version,
  ruleRevision,
  model: modelIdentity,
});
const multiplayer = await createMultiplayerService({
  sourceRoot,
  modelBaseUrl,
  modelIdentity,
});
const legacyAssets = JSON.parse(await readFile(join(projectRoot, "legacy-assets.json"), "utf8"));
const types = { ".webm": "video/webm", ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".png": "image/png", ".jpg": "image/jpeg", ".svg": "image/svg+xml", ".woff2": "font/woff2" };

function within(root, suffix) {
  const file = resolve(root, `.${suffix}`);
  return relative(root, file).startsWith("..") ? null : file;
}

function resolveRequest(pathname) {
  if (pathname === "/") return join(projectRoot, "web/index.html");
  if (pathname === "/theme/cardback.png") return join(assetRoot, "theme/style/cardback/image/xingBei1.png");
  if (pathname === "/theme/grid.png") return join(assetRoot, "theme/music/grid.png");
  if (pathname === "/theme/wood3.png") return join(assetRoot, "theme/music/wood3.png");
  if (pathname === "/theme/hp-xingBei1.png") return join(assetRoot, "theme/style/hp/image/xingBei1.png");
  if (pathname === "/theme/hp-xingBei4.png") return join(assetRoot, "theme/style/hp/image/xingBei4.png");
  if ((isV36Identity ? V36_TRAINING_ALLOWLIST : LEGACY_TRAINING_ALLOWLIST).has(pathname)) return within(sourceRoot, pathname);
  if (pathname.startsWith("/src/")) return within(sourceRoot, pathname);
  if (pathname.startsWith("/web/")) return within(projectRoot, pathname);
  if (pathname.startsWith("/font/")) return within(join(assetRoot, "font"), pathname.slice(5));
  if (pathname.startsWith("/review/")) return within(join(projectRoot, "artifacts/frontend"), `/${legacyAssets[pathname.slice(8)] || pathname.slice(8)}`);
  if (pathname.startsWith("/assets/")) return within(join(assetRoot, "image"), `/${legacyAssets[pathname.slice(8)] || pathname.slice(8)}`);
  return null;
}

let shuttingDown = false;
const server = createServer(async (request, response) => {
  if (shuttingDown) response.setHeader("Connection", "close");
  try {
    const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    if (await handleRecords(request, response, pathname)) return;
    if (await multiplayer.handleRequest(request, response, pathname)) return;
    if (modelBaseUrl && pathname.startsWith('/api/model/')) {
      const route = pathname.slice('/api/model'.length);
      const allowedModelRoutes = new Set([
        '/health', '/choose', '/config',
        '/draft/info', '/draft/normal-deal', '/draft/normal-pick', '/draft/bp-start', '/draft/bp-step', '/draft/bp-ai', '/draft/seating-solve',
      ]);
      if (!allowedModelRoutes.has(route)) throw Object.assign(new Error('Not found'), {status:404});
      let body = '', size = 0;
      for await (const chunk of request) { size += chunk.length; if (size > 16 * 1024 * 1024) throw Object.assign(new Error('Request too large'), { status: 413 }); body += chunk; }
      let upstream;
      try {
        upstream = await fetch(`${modelBaseUrl}${route}`, {method:request.method, headers:{'Content-Type':'application/json'}, ...(request.method === 'POST' ? {body} : {}), signal:AbortSignal.timeout(65000)});
      } catch (err) {
        const isTimeout = err?.name === "TimeoutError" || err?.name === "AbortError";
        throw Object.assign(new Error(isTimeout ? "模型推理响应超时，正在重试" : "模型推理服务暂不可达"), { status: isTimeout ? 504 : 502, cause: err });
      }
      response.writeHead(upstream.status, {'Content-Type':'application/json', 'Cache-Control':'no-store'});
      response.end(await upstream.text()); return;
    }
    const filename = resolveRequest(pathname);
    if (!filename) throw Object.assign(new Error("Not found"), { status: 404 });
    const info = await stat(filename);
    if (!info.isFile()) throw Object.assign(new Error("Not found"), { status: 404 });
    const extension = extname(filename);
    const cacheable = [".png", ".jpg", ".jpeg", ".svg", ".webp", ".gif", ".woff2"].includes(extension);
    const headers = { "Content-Type": types[extension] || "application/octet-stream", "Cache-Control": cacheable ? "public, max-age=86400" : "no-store" };
    if (cacheable) {
      headers.ETag = `"${info.size.toString(16)}-${info.mtimeMs.toString(16)}"`;
      headers["Last-Modified"] = info.mtime.toUTCString();
      if (request.headers["if-none-match"]?.split(",").some(tag => tag.trim().replace(/^W\//, "") === headers.ETag || tag.trim() === "*")) {
        response.writeHead(304, headers);
        response.end();
        return;
      }
    }
    response.writeHead(200, headers);
    const content = await readFile(filename);
    const isHtmlEntry = filename === join(projectRoot, "web/index.html") || filename === join(projectRoot, "web/dev.html");
    if (isHtmlEntry && (testMode || modelScript || recordScript)) {
      let html = content.toString("utf8");
      if (modelScript || rosterScript || recordScript) {
        html = html.replace("<head>", `<head>${modelScript}${rosterScript}${recordScript}`);
      }
      if (testMode || recordDirectory) {
        // Version comes from package.json, not browser state or the scene renderer.
        const esc = text => String(text).replace(/[&<>"']/g, ch => `&#${ch.charCodeAt(0)};`);
        const prefix = testMode ? "测试 " : "";
        const recordBadge = recordDirectory ? `<span id="game-record-status">正常对局自动记录</span>` : "";
        html = html.replace(
          "</body>",
          `<div id="test-version" class="test-version" aria-label="服务版本"><span id="test-version-label">${prefix}${esc(version)} + ${esc(aiLabel)}</span>${recordBadge}</div>\n</body>`,
        );
      }
      response.end(html);
    } else response.end(content);
  } catch (error) {
    const isApi = request.url?.startsWith("/api/");
    const status = error.status || (isApi ? 500 : 404);
    if (status >= 500) console.error("[xingbei-web]", error?.stack || error);
    if (isApi) {
      response.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      const clientMessage = status === 502 || status === 504
        ? (error.message || "Upstream error")
        : status >= 500 ? "Server error" : (error.message || "Request error");
      response.end(JSON.stringify({ error: clientMessage }));
    } else {
      response.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
      response.end(status === 404 ? "Not found" : "Server error");
    }
  }
});

server.listen(port, host, () => {
  const displayHost = host === "0.0.0.0" ? "<服务器IP>" : host;
  console.log(`星杯传说 Web：http://${displayHost}:${port}（监听 ${host}:${port}）`);
});

function gracefulShutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[xingbei-web] 收到 ${signal}，等待在途请求完成后退出…`);
  multiplayer.shutdown();
  server.close(() => process.exit(0));
  server.closeIdleConnections?.();
  setTimeout(() => {
    server.closeAllConnections?.();
    process.exit(0);
  }, 30000).unref();
}

process.on("SIGTERM", () => gracefulShutdown("SIGTERM"));
process.on("SIGINT", () => gracefulShutdown("SIGINT"));

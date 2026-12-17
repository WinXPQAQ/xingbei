// Thin client for V_draft v2 + BP/CM-BP AI endpoints served via /api/model/draft/*.
import { Cancelled } from "./session.js";

let cachedInfo = null;
const RETRYABLE_HTTP_STATUS = new Set([408, 429, 500, 502, 503, 504]);
const DRAFT_RETRY_DELAYS_MS = [500, 1200];

export function isDraftAiAvailable() {
  return window.XINGBEI_MODEL === true && window.XINGBEI_MODEL_META?.draftReady !== false;
}

async function parseJsonResponse(response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function requestJson(url, options = {}, { session = null, timeoutMs = 20000, retry = false } = {}) {
  const maxAttempts = retry ? DRAFT_RETRY_DELAYS_MS.length + 1 : 1;
  let lastError = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    session?.assert?.();
    let response = null;
    let data = null;
    let retriable = false;
    try {
      response = await fetch(url, {
        ...options,
        headers: { "Content-Type": "application/json", ...(options.headers ?? {}) },
        signal: AbortSignal.timeout(timeoutMs),
      });
      session?.assert?.();
      data = await parseJsonResponse(response);
      session?.assert?.();
    } catch (err) {
      if (err instanceof Cancelled || session?.cancelled) throw err;
      retriable = retry;
      lastError = new Error(`选将服务连接中断：${err?.name === "TimeoutError" ? "响应超时" : (err?.message || "网络异常")}`);
    }
    if (!retriable && response) {
      if (response.ok && data) return data;
      if (retry && (RETRYABLE_HTTP_STATUS.has(response.status) || (response.ok && !data))) {
        retriable = true;
        lastError = new Error(data?.error || `选将服务暂不可达 (HTTP ${response.status})`);
      } else {
        throw new Error(data?.error || `选将服务请求失败 (HTTP ${response.status})`);
      }
    }
    if (retriable && attempt < maxAttempts) {
      const waitMs = DRAFT_RETRY_DELAYS_MS[attempt - 1];
      if (session?.delay) await session.delay(waitMs);
      else await new Promise(resolve => setTimeout(resolve, waitMs));
      continue;
    }
    throw lastError || new Error("选将服务请求失败");
  }
}

export async function fetchDraftInfo(session = null, { force = false } = {}) {
  if (!force && cachedInfo) return cachedInfo;
  if (!isDraftAiAvailable()) return null;
  const info = await requestJson("/api/model/draft/info", { method: "GET" }, { session, timeoutMs: 8000, retry: true });
  cachedInfo = info;
  return info;
}

export async function requestNormalPick({
  mode = "normal",
  teams,
  layoutId,
  pools,
  humanSeats = [],
  knownSeats = {},
  temperature,
  maxDrop,
}, session = null) {
  const serializedPools = {};
  for (let seat = 0; seat < pools.length; seat++) {
    serializedPools[String(seat)] = pools[seat].map(h => (typeof h === "string" ? h : h.id));
  }
  return requestJson("/api/model/draft/normal-pick", {
    method: "POST",
    body: JSON.stringify({
      mode,
      teams,
      layoutId,
      pools: serializedPools,
      humanSeats,
      knownSeats,
      ...(temperature != null ? { temperature } : {}),
      ...(maxDrop != null ? { maxDrop } : {}),
    }),
  }, { session, timeoutMs: 15000, retry: true });
}

export async function bpStart({ mode, humanTeam, poolSize, includeSpecial }, session = null) {
  return requestJson("/api/model/draft/bp-start", {
    method: "POST",
    body: JSON.stringify({
      mode,
      humanTeam,
      ...(poolSize != null ? { poolSize } : {}),
      ...(includeSpecial != null ? { includeSpecial } : {}),
    }),
  }, { session, timeoutMs: 15000, retry: true });
}

export async function bpStep({ sessionId, action }, session = null) {
  return requestJson("/api/model/draft/bp-step", {
    method: "POST",
    body: JSON.stringify({ sessionId, action }),
  }, { session, timeoutMs: 15000, retry: false });
}

export async function bpAiMove({ sessionId, simulations = 120 }, session = null) {
  return requestJson("/api/model/draft/bp-ai", {
    method: "POST",
    body: JSON.stringify({ sessionId, simulations }),
  }, { session, timeoutMs: 30000, retry: false });
}

export async function solveBlindSeating({
  redHeroes,
  blueHeroes,
  layoutIdx = 0,
  humanTeam = "red",
  humanOrder = null,
}, session = null) {
  return requestJson("/api/model/draft/seating-solve", {
    method: "POST",
    body: JSON.stringify({
      redHeroes,
      blueHeroes,
      layoutIdx,
      humanTeam,
      ...(humanOrder ? { humanOrder } : {}),
    }),
  }, { session, timeoutMs: 15000, retry: true });
}

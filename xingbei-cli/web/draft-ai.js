// Thin client for V_draft v2 + BP/CM-BP AI endpoints served via /api/model/draft/*.
let cachedInfo = null;

export function isDraftAiAvailable() {
  return window.XINGBEI_MODEL === true && window.XINGBEI_MODEL_META?.draftReady !== false;
}

async function requestJson(url, options = {}, { session = null, timeoutMs = 20000 } = {}) {
  session?.assert?.();
  const response = await fetch(url, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers ?? {}) },
    signal: AbortSignal.timeout(timeoutMs),
  });
  session?.assert?.();
  const data = await response.json().catch(() => ({}));
  session?.assert?.();
  if (!response.ok) {
    throw new Error(data?.error || `选将服务请求失败 (${response.status})`);
  }
  return data;
}

export async function fetchDraftInfo(session = null, { force = false } = {}) {
  if (!force && cachedInfo) return cachedInfo;
  if (!isDraftAiAvailable()) return null;
  const info = await requestJson("/api/model/draft/info", { method: "GET" }, { session, timeoutMs: 8000 });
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
  }, { session, timeoutMs: 15000 });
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
  }, { session, timeoutMs: 15000 });
}

export async function bpStep({ sessionId, action }, session = null) {
  return requestJson("/api/model/draft/bp-step", {
    method: "POST",
    body: JSON.stringify({ sessionId, action }),
  }, { session, timeoutMs: 15000 });
}

export async function bpAiMove({ sessionId, simulations = 120 }, session = null) {
  return requestJson("/api/model/draft/bp-ai", {
    method: "POST",
    body: JSON.stringify({ sessionId, simulations }),
  }, { session, timeoutMs: 30000 });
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
  }, { session, timeoutMs: 15000 });
}

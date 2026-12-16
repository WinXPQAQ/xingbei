import { createHash, randomUUID } from 'node:crypto';
import { appendFile, mkdir, open, readFile, readdir, rename, rm } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

export const RECORD_FORMAT = 'xingbei-human-game-v2';
const SUPPORTED_MODES = new Set(['normal', 'multi', 'bp', 'cm-bp', 'team']);
const MAX_BODY_BYTES = 8 * 1024 * 1024;

const digest = value => createHash('sha256').update(value).digest('hex');
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

async function readJson(file) {
  try { return JSON.parse(await readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function safeChildPath(baseDir, childName) {
  const root = resolve(baseDir);
  const target = resolve(root, childName);
  const rel = relative(root, target);
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || rel.includes('/') || rel.includes('\\')) {
    fail(400, '非法记录路径');
  }
  return target;
}

// Commit complete files atomically so a lost HTTP response can safely retry the same sequence.
async function saveJson(file, value) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  const handle = await open(temporary, 'wx', 0o600);
  try {
    await handle.writeFile(JSON.stringify(value) + '\n');
    await handle.sync();
  } finally {
    await handle.close();
  }
  try {
    await rename(temporary, file);
    const dir = await open(dirname(file), 'r');
    try { await dir.sync(); } finally { await dir.close(); }
  } finally {
    await rm(temporary, { force: true });
  }
}

function validateInitialConfiguration(body, identity) {
  if (!body || typeof body !== 'object') fail(400, '缺少对局配置');
  const { mode, humanSeat, aiSeats, initialConfig } = body;
  if (!SUPPORTED_MODES.has(mode)) fail(400, '不支持的对局模式');
  if (!Number.isInteger(humanSeat) || humanSeat < 0 || humanSeat > 5) fail(400, '无效的人类席位');

  const teams = initialConfig?.teams ?? ['red', 'blue', 'blue', 'red', 'red', 'blue'];
  const validTeams = Array.isArray(teams)
    && teams.length === 6
    && teams.every(t => t === 'red' || t === 'blue')
    && teams.filter(t => t === 'red').length === 3;
  if (!validTeams) fail(400, '无效的六人阵营配置');

  const humanTeam = body.humanTeam ?? teams[humanSeat];
  if (humanTeam !== teams[humanSeat]) fail(400, '人类阵营与席位不匹配');

  const controlMode = body.controlMode ?? (mode === 'multi' || mode === 'team' ? 'multi' : 'single');
  if (controlMode !== 'single' && controlMode !== 'multi') fail(400, '无效的控制模式');

  const expectedSeats = controlMode === 'multi'
    ? teams.map((t, idx) => (t === humanTeam ? idx : -1)).filter(idx => idx >= 0)
    : [humanSeat];
  const humanSeats = Array.isArray(body.humanSeats) ? body.humanSeats : expectedSeats;
  if (humanSeats.length !== expectedSeats.length
      || new Set(humanSeats).size !== humanSeats.length
      || humanSeats.some(seat => !expectedSeats.includes(seat))) {
    fail(400, '人类控制席位与控制模式不一致');
  }

  if (controlMode === 'multi' && body.informationScope && body.informationScope !== 'team-memory') {
    fail(400, '多控模式信息域必须为 team-memory');
  }

  if (!Array.isArray(aiSeats)
      || aiSeats.length !== 6 - expectedSeats.length
      || aiSeats.some(seat => !Number.isInteger(seat) || seat < 0 || seat > 5)
      || new Set([...humanSeats, ...aiSeats]).size !== 6) {
    fail(400, 'AI 席位与人类席位未构成完整六人局');
  }

  if (!Number.isSafeInteger(initialConfig?.seed)
      || !Array.isArray(initialConfig?.heroIds)
      || initialConfig.heroIds.length !== 6
      || initialConfig.heroIds.some(h => typeof h !== 'string' || !h)) {
    fail(400, '初始配置缺少有效种子或六位英雄');
  }

  const expectedModelHash = identity.model?.checkpointSha256 ?? null;
  const submittedModelHash = body.modelHash ?? null;
  if (expectedModelHash && submittedModelHash && submittedModelHash !== expectedModelHash) {
    fail(400, '模型哈希与当前服务不一致');
  }
  if (body.ruleRevision && identity.ruleRevision && body.ruleRevision !== identity.ruleRevision) {
    fail(400, '规则版本与当前服务不一致');
  }

  return { teams, humanTeam, controlMode, humanSeats };
}

export function createGameRecordStore(directory, identity = {}) {
  const pending = new Map();
  const baseDir = directory ? resolve(directory) : null;

  return async function handleRecords(request, response, pathname) {
    if (!pathname.startsWith('/api/game-records')) return false;
    if (!baseDir) fail(404, '对局记录未启用');
    if (request.method !== 'POST') fail(405, '只接受记录写入');

    const match = /^\/api\/game-records\/([a-f0-9]{48})(?:\/(\d{1,8}))?$/.exec(pathname);
    if (!match) fail(404, '记录地址无效');
    const [, id, sequenceText] = match;

    const token = request.headers.authorization?.replace(/^Bearer /, '') ?? '';
    if (!/^[a-f0-9]{48}$/.test(token)) fail(401, '记录凭据无效');

    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) fail(413, '记录过大');
      chunks.push(chunk);
    }

    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { fail(400, '记录格式无效'); }

    const previous = pending.get(id) ?? Promise.resolve();
    const task = previous.catch(() => {}).then(async () => {
      const folder = safeChildPath(baseDir, id);
      const metadataFile = join(folder, 'metadata.json');
      const summaryFile = join(folder, 'summary.json');
      const jsonlFile = join(folder, 'events.jsonl');
      const metadata = await readJson(metadataFile);
      const tokenHash = digest(token);
      if (metadata && metadata.tokenHash !== tokenHash) fail(403, '记录凭据不匹配');

      if (sequenceText === undefined) {
        const { teams, humanTeam, controlMode, humanSeats } = validateInitialConfiguration(body, identity);
        const requestHash = digest(JSON.stringify(body));
        if (metadata && metadata.requestHash !== requestHash) fail(409, '对局已创建且内容不同');
        if (!metadata) {
          const createdAt = new Date().toISOString();
          await mkdir(folder, { recursive: true, mode: 0o700 });
          await saveJson(metadataFile, {
            format: RECORD_FORMAT,
            id,
            tokenHash,
            requestHash,
            createdAt,
            applicationVersion: identity.applicationVersion ?? null,
            ruleRevision: identity.ruleRevision ?? null,
            model: identity.model ?? null,
            configuration: {
              ...body,
              humanTeam,
              controlMode,
              humanSeats,
              initialConfig: { ...body.initialConfig, teams },
            },
          });
          await saveJson(summaryFile, {
            format: RECORD_FORMAT,
            id,
            mode: body.mode,
            controlMode,
            humanTeam,
            humanSeats,
            aiSeats: body.aiSeats,
            heroIds: body.initialConfig.heroIds,
            teams,
            layoutShort: body.layoutShort ?? null,
            hasBpSummary: Boolean(body.bpSummary),
            modelLabel: identity.model?.label ?? null,
            modelBaseLabel: identity.model?.baseLabel ?? null,
            modelSha256: identity.model?.checkpointSha256 ?? null,
            ruleRevision: identity.ruleRevision ?? null,
            lastSequence: -1,
            decisionCount: 0,
            humanDecisionCount: 0,
            aiDecisionCount: 0,
            modelChoiceCount: 0,
            turnCount: 0,
            status: 'incomplete',
            winner: null,
            finalTeams: null,
            createdAt,
            updatedAt: createdAt,
          });
        }
        return { id, format: RECORD_FORMAT };
      }

      if (!metadata) fail(404, '对局尚未创建');
      const sequence = Number(sequenceText);
      if (!body || typeof body.type !== 'string' || !body.type) fail(400, '缺少记录类型');

      const filename = join(folder, `${String(sequence).padStart(8, '0')}.json`);
      const existing = await readJson(filename);
      let isNewCommit = false;
      const receivedAt = new Date().toISOString();
      if (existing) {
        if (JSON.stringify(existing.event) !== JSON.stringify(body)) fail(409, '序号已使用且内容不同');
      } else {
        const entries = (await readdir(folder)).filter(name => /^\d{8}\.json$/.test(name)).sort();
        if (sequence !== entries.length) fail(409, '记录序号不连续');
        const last = entries.length ? await readJson(join(folder, entries.at(-1))) : null;
        if (last?.event?.type === 'finished') fail(409, '已结束的对局不能继续写入');
        if (body.type === 'finished' && (!['red', 'blue'].includes(body.winner) || body.state?.winner !== body.winner)) {
          fail(400, '缺少有效终局结果');
        }
        const recordRow = { sequence, receivedAt, event: body };
        await saveJson(filename, recordRow);
        await appendFile(jsonlFile, JSON.stringify(recordRow) + '\n', { encoding: 'utf8', mode: 0o600 });
        isNewCommit = true;
      }

      const prevSummary = await readJson(summaryFile) ?? {};
      if (isNewCommit || typeof prevSummary.lastSequence !== 'number' || sequence > prevSummary.lastSequence) {
        const cfg = metadata.configuration ?? {};
        const nextSummary = {
          format: RECORD_FORMAT,
          id,
          mode: cfg.mode ?? null,
          controlMode: cfg.controlMode ?? null,
          humanTeam: cfg.humanTeam ?? null,
          humanSeats: cfg.humanSeats ?? [],
          aiSeats: cfg.aiSeats ?? [],
          heroIds: cfg.initialConfig?.heroIds ?? [],
          teams: cfg.initialConfig?.teams ?? [],
          layoutShort: cfg.layoutShort ?? null,
          hasBpSummary: Boolean(cfg.bpSummary),
          modelLabel: metadata.model?.label ?? null,
          modelBaseLabel: metadata.model?.baseLabel ?? null,
          modelSha256: metadata.model?.checkpointSha256 ?? null,
          ruleRevision: metadata.ruleRevision ?? null,
          lastSequence: Math.max(sequence, prevSummary.lastSequence ?? -1),
          decisionCount: (prevSummary.decisionCount ?? 0) + (isNewCommit && body.type === 'decision-request' ? 1 : 0),
          humanDecisionCount: (prevSummary.humanDecisionCount ?? 0) + (isNewCommit && body.type === 'decision-request' && body.controller === 'human' ? 1 : 0),
          aiDecisionCount: (prevSummary.aiDecisionCount ?? 0) + (isNewCommit && body.type === 'decision-request' && body.controller === 'ai' ? 1 : 0),
          modelChoiceCount: (prevSummary.modelChoiceCount ?? 0) + (isNewCommit && body.type === 'model-choice' ? 1 : 0),
          turnCount: (prevSummary.turnCount ?? 0) + (isNewCommit && body.type === 'command' && body.name === 'beginTurn' ? 1 : 0),
          status: body.type === 'finished' ? 'completed' : (prevSummary.status === 'completed' ? 'completed' : 'incomplete'),
          winner: body.type === 'finished' ? body.winner : (prevSummary.winner ?? null),
          finalTeams: body.type === 'finished' ? (body.finalTeams ?? body.state?.teams ?? null) : (prevSummary.finalTeams ?? null),
          createdAt: prevSummary.createdAt ?? metadata.createdAt ?? receivedAt,
          updatedAt: receivedAt,
        };
        await saveJson(summaryFile, nextSummary);
      }

      return { id, sequence, saved: true };
    });

    pending.set(id, task);
    try {
      const result = await task;
      response.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify(result));
      return true;
    } finally {
      if (pending.get(id) === task) pending.delete(id);
    }
  };
}

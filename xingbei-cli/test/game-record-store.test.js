import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGameRecordStore, RECORD_FORMAT } from '../tools/game-record-store.mjs';

const MODEL_SHA = '37cab6c4b390bcf7f6ff1ad9f930680fed3cb97a40e46ce8706ee470fb0cb2c1';
const GAME_ID = 'a'.repeat(48);
const TOKEN = 'b'.repeat(48);
const HEROES = ['berserker', 'windSwordmaster', 'marksman', 'sealer', 'guardianAngel', 'priest'];
const TEAMS = ['red', 'blue', 'blue', 'red', 'red', 'blue'];

async function startRecordServer(dir, identity = {
  applicationVersion: '0.16.1',
  ruleRevision: 'xingbei-1.7.4-v3.9',
  model: { label: 'V3.9-Student-256x4 · 深度(H12)', baseLabel: 'V3.9-Student-256x4', checkpointSha256: MODEL_SHA },
}) {
  const handleRecords = createGameRecordStore(dir, identity);
  const server = createServer(async (req, res) => {
    try {
      const pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      if (await handleRecords(req, res, pathname)) return;
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    } catch (err) {
      res.writeHead(err.status || 500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: err.message }));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return { server, baseUrl: `http://127.0.0.1:${port}` };
}

test('game-record-store: 完整写入 normal/bp 元信息、事件序列、events.jsonl、summary.json 与幂等重试', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xb-rec-test-'));
  const { server, baseUrl } = await startRecordServer(dir);
  try {
    const auth = { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` };
    const createBody = {
      mode: 'bp',
      controlMode: 'multi',
      humanSeat: 0,
      humanTeam: 'red',
      humanSeats: [0, 3, 4],
      aiSeats: [1, 2, 5],
      informationScope: 'team-memory',
      layoutShort: '122112',
      bpSummary: { mode: 'simple_bp', includeSpecial: true, redBans: ['sage'], blueBans: ['adventurer', 'priest'], actualMatchupRedWR: 0.512 },
      initialConfig: { seed: 20261217, heroIds: HEROES, teams: TEAMS },
      modelHash: MODEL_SHA,
      ruleRevision: 'xingbei-1.7.4-v3.9',
    };

    const rCreate = await fetch(`${baseUrl}/api/game-records/${GAME_ID}`, { method: 'POST', headers: auth, body: JSON.stringify(createBody) });
    assert.equal(rCreate.status, 200);
    assert.deepEqual(await rCreate.json(), { id: GAME_ID, format: RECORD_FORMAT });

    // Idempotent create retry succeeds.
    const rRetryCreate = await fetch(`${baseUrl}/api/game-records/${GAME_ID}`, { method: 'POST', headers: auth, body: JSON.stringify(createBody) });
    assert.equal(rRetryCreate.status, 200);

    // Append initial + beginTurn + human decision + model-choice + finished.
    const seqEvents = [
      { type: 'initial', state: { current: 0, winner: null, teams: { red: { morale: 15, cups: 0 }, blue: { morale: 15, cups: 0 } } } },
      { type: 'command', name: 'beginTurn', args: [0] },
      { type: 'decision-request', decisionId: 0, actingSeat: 0, controller: 'human', request: { type: 'action' } },
      { type: 'model-choice', seat: 1, requestType: 'action', stage: 'direction', choice: 0, greedy: 0, searched: true, overridden: false, latencyMs: 740 },
      { type: 'finished', winner: 'red', finalTeams: { red: { morale: 8, cups: 5 }, blue: { morale: 4, cups: 2 } }, state: { winner: 'red', teams: { red: { morale: 8, cups: 5 }, blue: { morale: 4, cups: 2 } } } },
    ];
    for (let i = 0; i < seqEvents.length; i++) {
      const r = await fetch(`${baseUrl}/api/game-records/${GAME_ID}/${i}`, { method: 'POST', headers: auth, body: JSON.stringify(seqEvents[i]) });
      assert.equal(r.status, 200);
      assert.deepEqual(await r.json(), { id: GAME_ID, sequence: i, saved: true });
    }

    // Idempotent sequence retry succeeds, while conflicting payload or post-finish append is 409.
    const rSame = await fetch(`${baseUrl}/api/game-records/${GAME_ID}/2`, { method: 'POST', headers: auth, body: JSON.stringify(seqEvents[2]) });
    assert.equal(rSame.status, 200);
    const rConflict = await fetch(`${baseUrl}/api/game-records/${GAME_ID}/2`, { method: 'POST', headers: auth, body: JSON.stringify({ type: 'other' }) });
    assert.equal(rConflict.status, 409);
    const rAfterEnd = await fetch(`${baseUrl}/api/game-records/${GAME_ID}/${seqEvents.length}`, { method: 'POST', headers: auth, body: JSON.stringify({ type: 'command' }) });
    assert.equal(rAfterEnd.status, 409);

    const meta = JSON.parse(await readFile(join(dir, GAME_ID, 'metadata.json'), 'utf8'));
    assert.equal(meta.format, RECORD_FORMAT);
    assert.equal(meta.model.checkpointSha256, MODEL_SHA);
    assert.equal(meta.configuration.bpSummary.redBans[0], 'sage');

    const summary = JSON.parse(await readFile(join(dir, GAME_ID, 'summary.json'), 'utf8'));
    assert.equal(summary.status, 'completed');
    assert.equal(summary.winner, 'red');
    assert.equal(summary.lastSequence, 4);
    assert.equal(summary.humanDecisionCount, 1);
    assert.equal(summary.modelChoiceCount, 1);
    assert.equal(summary.turnCount, 1);
    assert.equal(summary.hasBpSummary, true);

    const jsonlLines = (await readFile(join(dir, GAME_ID, 'events.jsonl'), 'utf8')).trim().split('\n').map(l => JSON.parse(l));
    assert.equal(jsonlLines.length, seqEvents.length);
    assert.equal(jsonlLines[4].event.winner, 'red');
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

test('game-record-store: 拒绝路径穿越、错误凭据、非法模式与未启用写入', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'xb-rec-sec-'));
  const { server, baseUrl } = await startRecordServer(dir);
  try {
    const auth = { 'Content-Type': 'application/json', Authorization: `Bearer ${TOKEN}` };
    const rTrav = await fetch(`${baseUrl}/api/game-records/..%2F..%2Fetc%2Fpasswd`, { method: 'POST', headers: auth, body: '{}' });
    assert.equal(rTrav.status, 404);

    const rNoAuth = await fetch(`${baseUrl}/api/game-records/${GAME_ID}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(rNoAuth.status, 401);

    const rGet = await fetch(`${baseUrl}/api/game-records/${GAME_ID}`, { method: 'GET', headers: auth });
    assert.equal(rGet.status, 405);

    const rBadMode = await fetch(`${baseUrl}/api/game-records/${GAME_ID}`, {
      method: 'POST', headers: auth,
      body: JSON.stringify({ mode: 'developer', humanSeat: 0, humanSeats: [0], aiSeats: [1, 2, 3, 4, 5], initialConfig: { seed: 1, heroIds: HEROES, teams: TEAMS } }),
    });
    assert.equal(rBadMode.status, 400);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await rm(dir, { recursive: true, force: true });
  }
});

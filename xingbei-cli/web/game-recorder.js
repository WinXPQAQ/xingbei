import { Cancelled } from './session.js';
import { decisionPlayer } from '../training/candidates.mjs';

const RECORDABLE_MODES = new Set(['normal', 'multi', 'bp', 'cm-bp']);
const MAX_UPLOAD_ATTEMPTS = 3;
const FINISH_FLUSH_TIMEOUT_MS = 4000;

const randomId = () => [...crypto.getRandomValues(new Uint8Array(24))]
  .map(n => n.toString(16).padStart(2, '0'))
  .join('');

function detached(value, game) {
  const stack = new Set();
  function copy(item) {
    if (typeof item === 'function' || item === game) return undefined;
    if (item == null || typeof item !== 'object') return item;
    if (stack.has(item)) return '[Circular]';
    stack.add(item);
    const source = typeof item.toJSON === 'function' ? item.toJSON() : item;
    const result = source instanceof Set ? [...source].map(copy)
      : source instanceof Map ? Object.fromEntries([...source].map(([key, val]) => [key, copy(val)]))
      : Array.isArray(source) ? source.map(copy)
      : Object.fromEntries(
        Object.entries(source)
          .filter(([, val]) => typeof val !== 'function' && val !== game)
          .map(([key, val]) => [key, copy(val)]),
      );
    stack.delete(item);
    return result;
  }
  return copy(value);
}

// Non-blocking, durable human-game recorder. Disk/network errors must NEVER disrupt gameplay.
export function installGameRecorder(game, {
  mode,
  controlMode = 'single',
  humanSeat = 0,
  humanTeam = 'red',
  humanSeats = [humanSeat],
  layoutShort = null,
  bpSummary = null,
  session,
  developerScene = false,
}) {
  const flag = document.querySelector('#game-record-status');
  const setStatus = text => { if (!session?.cancelled && flag) flag.textContent = text; };
  if (!window.XINGBEI_RECORDING) return null;
  if (!RECORDABLE_MODES.has(mode) || developerScene) {
    setStatus('本模式不记录');
    return null;
  }

  const id = randomId();
  const token = randomId();
  // Use quoted root-relative prefix so sub-path reverse proxies rewrite cleanly.
  const base = '/api/game-records/' + id;
  let sequence = 0;
  let ended = false;
  let disabled = false;
  let logOffset = 0;
  let auditOffset = 0;
  let historyOffset = 0;
  let decisionNumber = 0;
  let commandDepth = 0;
  const decisionStack = [];
  const outboxPromise = openRecordOutbox().catch(() => null);

  function snapshotState() {
    return detached({
      current: game.current,
      winner: game.winner,
      teams: game.teams,
      players: game.players.map(player => player.toJSON()),
      cards: [...game.cards.values()],
      deck: game.deck.map(card => card.id),
      discard: game.discard.map(card => card.id),
      field: game.field.map(card => card.id),
      outside: game.outside.map(card => card.id),
      turn: game.turn.state,
      extraTurns: game.turn.extraTurns,
      followupTurns: game.turn.followupTurns,
      resumePlayerId: game.turn.resumePlayerId,
      publicHistory: game.publicHistory,
    }, game);
  }

  async function sendWithRetry(path, data, authorization = token) {
    const body = JSON.stringify(data);
    for (let attempt = 1; attempt <= MAX_UPLOAD_ATTEMPTS; attempt++) {
      if (session?.cancelled) return false;
      try {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 12000);
        let response;
        try {
          response = await fetch(path, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${authorization}` },
            body,
            signal: controller.signal,
          });
        } finally {
          clearTimeout(timeout);
        }
        if (response.ok) {
          setStatus(`记录已保存 · ${id.slice(0, 6)}`);
          return true;
        }
        if (response.status >= 400 && response.status < 500) {
          console.warn(`[game-recorder] rejected (${response.status}) on ${path}`);
          setStatus('记录暂未落盘（不影响游玩）');
          return false;
        }
      } catch (err) {
        if (attempt === MAX_UPLOAD_ATTEMPTS) {
          console.warn('[game-recorder] upload error:', err?.message || err);
        }
      }
      if (attempt < MAX_UPLOAD_ATTEMPTS) {
        await new Promise(resolve => setTimeout(resolve, 1500 * attempt));
      }
    }
    setStatus('记录暂存本地（不影响游玩）');
    return false;
  }

  const informationScope = controlMode === 'multi' ? 'team-memory' : 'individual';
  const aiSeats = game.players.filter(p => !humanSeats.includes(p.id)).map(p => p.id);
  const metaPayload = detached({
    mode,
    controlMode,
    humanSeat,
    humanTeam,
    humanSeats,
    informationScope,
    aiSeats,
    layoutShort,
    bpSummary,
    initialConfig: game.initialConfig,
    modelHash: window.XINGBEI_MODEL_META?.checkpointSha256 ?? null,
    modelLabel: window.XINGBEI_MODEL_META?.label ?? null,
    searchMode: window.XINGBEI_MODEL_META?.searchMode ?? null,
    ruleRevision: window.XINGBEI_RULE_REVISION ?? null,
  }, game);

  let queue = (async () => {
    const outbox = await outboxPromise;
    if (outbox) {
      try {
        for (const entry of await outbox.pending()) {
          if (session?.cancelled) return;
          const ok = await sendWithRetry(entry.path, entry.data, entry.token);
          if (ok) await outbox.remove(entry.path).catch(() => {});
          else break;
        }
      } catch (err) {
        console.warn('[game-recorder] outbox replay skipped:', err?.message || err);
      }
    }
    const created = await sendWithRetry(base, metaPayload, token);
    if (!created) {
      disabled = true;
      return;
    }
  })().catch(err => {
    disabled = true;
    console.warn('[game-recorder] init failed:', err?.message || err);
    setStatus('记录暂未落盘（不影响游玩）');
  });

  function append(event) {
    if (disabled) return Promise.resolve(false);
    const data = detached({
      ...event,
      at: new Date().toISOString(),
      log: game.log.slice(logOffset),
      audit: game.auditTrail.slice(auditOffset),
      publicActions: game.publicHistory.actions.filter(item => item.sequence > historyOffset),
    }, game);
    logOffset = game.log.length;
    auditOffset = game.auditTrail.length;
    historyOffset = game.publicHistory.actionSequence;
    const index = sequence++;
    const path = base + '/' + index;

    queue = queue.then(async () => {
      if (disabled) return false;
      const outbox = await outboxPromise;
      if (outbox) await outbox.put({ path, data, token, createdAt: Date.now(), sequence: index }).catch(() => {});
      const ok = await sendWithRetry(path, data, token);
      if (ok && outbox) await outbox.remove(path).catch(() => {});
      return ok;
    }).catch(err => {
      if (!(err instanceof Cancelled)) {
        console.warn('[game-recorder] append failed:', err?.message || err);
        setStatus('记录暂未落盘（不影响游玩）');
      }
      return false;
    });
    return queue;
  }

  append({ type: 'initial', state: snapshotState() });

  async function recordDecision(request, operation) {
    if (decisionStack.at(-1)?.request === request) return operation();
    const decisionId = decisionNumber++;
    const parentDecisionId = decisionStack.at(-1)?.id ?? null;
    decisionStack.push({ id: decisionId, request });
    try {
      const actingSeat = decisionPlayer(request);
      append({
        type: 'decision-request',
        decisionId,
        parentDecisionId,
        actingSeat,
        controller: humanSeats.includes(actingSeat) ? 'human' : 'ai',
        request,
        state: snapshotState(),
      });
      const choice = await operation();
      append({ type: 'decision-choice', decisionId, choice });
      return choice;
    } finally {
      decisionStack.pop();
    }
  }

  for (const name of ['interactiveDecision', 'onDecision']) {
    if (typeof game[name] !== 'function') continue;
    const original = game[name].bind(game);
    game[name] = (request, ...args) => recordDecision(request, () => original(request, ...args));
  }

  for (const name of [
    'executeAction', 'activateAsync', 'playWithDecisions', 'attackWithDecisions',
    'playMagicWithDecisions', 'resolveOverflowWithDecisions', 'beginTurn', 'endTurnWithDecisions',
  ]) {
    if (typeof game[name] !== 'function') continue;
    const original = game[name].bind(game);
    game[name] = async (...args) => {
      const shouldRecord = commandDepth === 0 || name === 'resolveOverflowWithDecisions';
      commandDepth++;
      try {
        if (shouldRecord) append({ type: 'command', name, args, depth: commandDepth - 1, state: snapshotState() });
        if (name === 'beginTurn' && args[1]?.chooseWeakness) {
          const decide = args[1].chooseWeakness;
          args[1] = { ...args[1], chooseWeakness: request => recordDecision(request, () => decide(request)) };
        }
        const result = await original(...args);
        if (shouldRecord) append({ type: 'command-result', name, state: snapshotState() });
        return result;
      } catch (error) {
        if (!(error instanceof Cancelled) && shouldRecord) {
          append({ type: 'command-error', name, message: error?.message ?? String(error), state: snapshotState() });
        }
        throw error;
      } finally {
        commandDepth--;
      }
    };
  }

  if (typeof game.skipExtraActions === 'function') {
    const skip = game.skipExtraActions.bind(game);
    game.skipExtraActions = playerId => {
      const before = snapshotState();
      const result = skip(playerId);
      append({ type: 'command', name: 'skipExtraActions', args: [playerId], state: before });
      return result;
    };
  }

  game.onModelDecision = input => {
    append({ type: 'model-choice', ...input });
  };

  return {
    id,
    viewed(playerId, handCardIds) {
      append({ type: 'perspective-change', playerId, handCardIds, informationScope });
    },
    sorted(playerId) {
      append({ type: 'hand-order', playerId, cardIds: game.player(playerId).hand.map(card => card.id) });
    },
    async finish() {
      if (ended || disabled) return;
      ended = true;
      const done = append({
        type: 'finished',
        winner: game.winner,
        finalTeams: game.teams,
        state: snapshotState(),
      });
      const ok = await Promise.race([
        done,
        new Promise(resolve => setTimeout(() => resolve(false), FINISH_FLUSH_TIMEOUT_MS)),
      ]);
      if (ok) setStatus(`整局已保存 · ${id.slice(0, 6)}`);
    },
  };
}

function openRecordOutbox() {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('xingbei-game-records', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('pending', { keyPath: 'path' });
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const transact = (mode, operation) => new Promise((done, fail) => {
        const transaction = db.transaction('pending', mode);
        const result = operation(transaction.objectStore('pending'));
        transaction.oncomplete = () => done(result.result);
        transaction.onerror = () => fail(transaction.error);
        transaction.onabort = () => fail(transaction.error ?? new Error('记录缓存事务中断'));
      });
      resolve({
        put: entry => transact('readwrite', store => store.put(entry)),
        remove: path => transact('readwrite', store => store.delete(path)),
        pending: async () => (await transact('readonly', store => store.getAll()))
          .sort((a, b) => a.createdAt - b.createdAt || a.sequence - b.sequence),
      });
    };
  });
}

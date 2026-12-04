// Collect and audit the complete entities-v7 vocabulary under hero-menus-v3.3.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { driveGame } from '../driver.mjs';
import { DECISION_MODE_V3 } from '../decision-space.mjs';
import { teacherIndex } from '../teacher.mjs';
import { createEntityEncoder, ENTITY_SCHEMA, SHAPE_SYMBOLS, TACTICAL_V34_SYMBOLS, CARD_COUNT_V36_SYMBOLS } from './observation.mjs';
import { selectEntityDecision } from './decisions.mjs';
import { ALL_HERO_IDS, roster, focalRoster } from './rosters.mjs';
import { heroFields } from './hero-state.mjs';
import { createHero } from '../../src/hero.js';
import { ACTION_CAPABILITY_SYMBOLS } from '../../src/ai/action-capability.js';
import { AI_POLICY_VERSION } from '../../src/ai.js';

export const MENU_VERSION = 'hero-menus-v3.3';

const text = value => (value == null ? 'None' : value === true ? 'True' : value === false ? 'False' : String(value));

export function vocabularyDigest(symbols) {
  return createHash('sha256').update(JSON.stringify(symbols)).digest('hex');
}

export function extractObservationSymbols(observation, counts = new Map()) {
  const hit = symbol => counts.set(symbol, (counts.get(symbol) ?? 0) + 1);
  for (const token of [...observation.entities, ...observation.candidates]) {
    hit('kind=' + token.kind);
    for (const [key, value] of Object.entries(token.categorical ?? {})) {
      if (value === undefined) continue;
      for (const item of Array.isArray(value) ? value : [value]) {
        hit(`${key}=${text(item)}`);
      }
    }
    for (const [key, value] of Object.entries(token.numbers ?? {})) {
      if (value != null) hit('number:' + key);
    }
    for (const [role, pointers] of Object.entries(token.refs ?? {})) {
      for (let index = 0; index < pointers.length; index++) {
        hit('ref:' + role + (role === 'targets' ? ':' + index : ''));
      }
    }
  }
  return counts;
}

export function staticCatalogSymbols({ tacticalV34 = false, cardCountV36 = false } = {}) {
  const symbols = new Set([
    ...ACTION_CAPABILITY_SYMBOLS,
    ...SHAPE_SYMBOLS,
    ...(tacticalV34 ? TACTICAL_V34_SYMBOLS : []),
    ...(cardCountV36 ? CARD_COUNT_V36_SYMBOLS : []),
    'kind=player', 'kind=team', 'kind=card', 'kind=skill', 'kind=heroState',
    'kind=piles', 'kind=turn', 'kind=question', 'kind=candidate', 'kind=decisionPrefix',
    'kind=activationPreview', 'kind=activationEvent', 'kind=activationInteraction',
    'kind=pendingDamage',
  ]);
  for (const id of ALL_HERO_IDS) {
    symbols.add(`hero=${id}`);
    for (const entry of createHero(id).getSkills()) {
      const skill = entry?.skill ?? entry;
      const skillId = typeof skill === 'string' ? skill : skill?.id;
      if (!skillId) continue;
      symbols.add(`skill=${skillId}`);
      symbols.add(`skillId=${skillId}`);
      symbols.add(`intentSkill=${skillId}`);
      symbols.add(`sourceSkill=${skillId}`);
    }
    for (const field of Object.keys(heroFields[id] ?? {})) {
      symbols.add(`field=${field}`);
    }
  }
  for (const stage of [
    'action', 'amount', 'amount+targets', 'card', 'cards', 'cardSet', 'complete', 'completion',
    'confirm', 'costCards', 'coveredCards', 'direction', 'element', 'element+amount',
    'element+targets', 'fees', 'fees+targets', 'mode', 'select', 'selectCards', 'selectTargets',
    'target', 'targetCount', 'targets',
  ]) symbols.add(`stage=${stage}`);
  for (const element of ['dark', 'earth', 'fire', 'light', 'thunder', 'water', 'wind']) {
    symbols.add(`element=${element}`);
    symbols.add(`elements=${element}`);
    symbols.add(`attackElements=${element}`);
  }
  for (const mode of [
    'add', 'alienBlade', 'attack', 'basic', 'blueSoul', 'crystal', 'demonBlade',
    'discard', 'draw', 'gem', 'invoke', 'light', 'normal', 'raging', 'remove',
    'reset', 'skip', 'spell', 'yellowSoul',
  ]) {
    symbols.add(`mode=${mode}`);
    symbols.add(`value=${mode}`);
  }
  for (const refRole of [
    'actor', 'availablecards', 'availableskills', 'availabletargets', 'activationPreview',
    'card', 'cards', 'event', 'intentSkill', 'nextTarget', 'owner', 'participants',
    'protectedTarget', 'reservedTarget', 'selectedTarget', 'skill', 'source',
    'target', 'transferTarget',
  ]) symbols.add(`ref:${refRole}`);
  for (let i = 0; i < 6; i++) symbols.add(`ref:targets:${i}`);
  return [...symbols].sort();
}

function makeRng(seed) {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

export async function scanGame(index, { seedBase, exploreFraction, exploreEpsilon, includeTransformFocal, tacticalV34 = false }) {
  const seed = seedBase + index;
  const rng = makeRng(seed ^ 0x9e3779b9);
  const heroIds = includeTransformFocal && index < 12
    ? focalRoster(index, index < 6 ? 'cardinal' : 'swordChild')
    : roster(index);
  const explore = rng() < exploreFraction;
  const encoder = createEntityEncoder({ tacticalV34 });
  const counts = new Map();
  const exploredScopes = new WeakSet();
  let decisions = 0;
  const result = await driveGame({
    seed,
    heroIds,
    start: index % 6,
    decisionMode: DECISION_MODE_V3,
    allSeatsV3: true,
    profile: false,
  }, input => selectEntityDecision(input, step => {
    const obs = encoder(step);
    extractObservationSymbols(obs, counts);
    decisions++;
    const scope = step.decisionScope ?? step.rootRequest ?? step.request;
    if (explore && scope && (exploredScopes.has(scope) || (step.candidates.length > 1 && rng() < exploreEpsilon))) {
      exploredScopes.add(scope);
      return Math.floor(rng() * step.candidates.length);
    }
    return teacherIndex(step, index % 5 === 4 ? AI_POLICY_VERSION : 'handwritten-v3');
  }));
  return {
    seed,
    terminated: Boolean(result.terminated),
    truncated: Boolean(result.truncated),
    decisions,
    counts: [...counts.entries()],
  };
}

async function runPool(indices, settings, workerCount) {
  if (workerCount <= 1 || indices.length <= 2) {
    const results = [];
    for (const index of indices) results.push(await scanGame(index, settings));
    return results;
  }
  const results = new Array(indices.length);
  let next = 0;
  let completed = 0;
  const workers = [];
  try {
    await new Promise((resolve, reject) => {
      let settled = false;
      const fail = err => {
        if (settled) return;
        settled = true;
        reject(err);
      };
      const dispatch = worker => {
        if (next < indices.length) {
          const slot = next++;
          worker.postMessage({ slot, index: indices[slot] });
        }
      };
      for (let i = 0; i < Math.min(workerCount, indices.length); i++) {
        const worker = new Worker(new URL(import.meta.url), { workerData: settings });
        workers.push(worker);
        worker.on('error', fail);
        worker.on('exit', code => {
          if (!settled) fail(new Error(`Vocab worker exited unexpectedly (${code})`));
        });
        worker.on('message', msg => {
          if (settled) return;
          if (msg.error) {
            const err = new Error(msg.error.message);
            err.stack = msg.error.stack;
            fail(err);
            return;
          }
          results[msg.slot] = msg.result;
          completed++;
          if (completed === indices.length) {
            settled = true;
            resolve();
          } else {
            dispatch(worker);
          }
        });
        dispatch(worker);
      }
    });
  } finally {
    await Promise.allSettled(workers.map(w => w.terminate()));
  }
  return results;
}

export async function buildV33Vocabulary({
  games = 240,
  workers = 8,
  seedBase = 970000000,
  exploreFraction = 0.25,
  exploreEpsilon = 0.25,
  baseSymbols = null,
  tacticalV34 = false,
} = {}) {
  const settings = { seedBase, exploreFraction, exploreEpsilon, includeTransformFocal: true, tacticalV34 };
  const indices = Array.from({ length: games }, (_, i) => i);
  const runs = await runPool(indices, settings, workers);
  const counts = new Map();
  let decisions = 0;
  let truncated = 0;
  for (const run of runs) {
    decisions += run.decisions;
    if (run.truncated || !run.terminated) truncated++;
    for (const [symbol, n] of run.counts) counts.set(symbol, (counts.get(symbol) ?? 0) + n);
  }
  const catalogSet = new Set(staticCatalogSymbols({ tacticalV34 }));
  for (const symbol of counts.keys()) catalogSet.add(symbol);
  let symbols;
  if (baseSymbols) {
    if (baseSymbols[0] !== '<pad>' || baseSymbols[1] !== '<unknown>') {
      throw new Error('Base vocabulary must start with <pad>, <unknown>');
    }
    const existing = new Set(baseSymbols);
    const added = [...catalogSet].filter(s => !existing.has(s)).sort();
    symbols = [...baseSymbols, ...added];
  } else {
    symbols = ['<pad>', '<unknown>', ...[...catalogSet].filter(s => s !== '<pad>' && s !== '<unknown>').sort()];
  }
  return {
    schema: ENTITY_SCHEMA,
    menuVersion: MENU_VERSION,
    games,
    truncated,
    decisions,
    observedSymbolCount: counts.size,
    symbolCount: symbols.length,
    digest: vocabularyDigest(symbols),
    symbols,
    counts,
  };
}

function loadSymbolsJson(filePath) {
  const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (Array.isArray(raw)) return raw;
  if (Array.isArray(raw?.symbols)) return raw.symbols;
  throw new Error(`Expected JSON array or {symbols: [...]} in ${filePath}`);
}

async function main() {
  const { values } = parseArgs({
    options: {
      games: { type: 'string', default: '240' },
      workers: { type: 'string', default: '8' },
      'seed-base': { type: 'string', default: '970000000' },
      'explore-fraction': { type: 'string', default: '0.25' },
      'explore-epsilon': { type: 'string', default: '0.25' },
      'base-symbols': { type: 'string' },
      'check-against': { type: 'string' },
      'tactical-v34': { type: 'boolean', default: false },
      out: { type: 'string' },
    },
  });
  const games = Number(values.games);
  const workers = Number(values.workers);
  const seedBase = Number(values['seed-base']);
  const exploreFraction = Number(values['explore-fraction']);
  const exploreEpsilon = Number(values['explore-epsilon']);
  const tacticalV34 = Boolean(values['tactical-v34']);
  if (!Number.isSafeInteger(games) || games < 1 || !Number.isSafeInteger(workers) || workers < 1) {
    throw new Error('games and workers must be positive integers');
  }
  const baseSymbols = values['base-symbols'] ? loadSymbolsJson(values['base-symbols']) : null;
  const result = await buildV33Vocabulary({ games, workers, seedBase, exploreFraction, exploreEpsilon, baseSymbols, tacticalV34 });
  let audit = null;
  if (values['check-against']) {
    const target = new Set(loadSymbolsJson(values['check-against']));
    let totalFeats = 0;
    let unknownFeats = 0;
    const missing = [];
    for (const [symbol, count] of result.counts.entries()) {
      totalFeats += count;
      if (!target.has(symbol)) {
        unknownFeats += count;
        missing.push([symbol, count]);
      }
    }
    missing.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    audit = {
      checkedCount: target.size,
      totalObservedFeatures: totalFeats,
      unknownFeatures: unknownFeats,
      unknownRate: totalFeats ? unknownFeats / totalFeats : 0,
      missingSymbolCount: missing.length,
      missing,
    };
  }
  const payload = {
    schema: result.schema,
    menuVersion: result.menuVersion,
    games: result.games,
    truncated: result.truncated,
    decisions: result.decisions,
    observedSymbolCount: result.observedSymbolCount,
    symbolCount: result.symbolCount,
    digest: result.digest,
    symbols: result.symbols,
    ...(audit ? { audit } : {}),
  };
  if (values.out) {
    const outPath = path.resolve(values.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath + '.tmp', JSON.stringify(payload, null, 2) + '\n');
    fs.renameSync(outPath + '.tmp', outPath);
  }
  const summary = { ...payload };
  delete summary.symbols;
  if (summary.audit?.missing?.length > 40) {
    summary.audit = { ...summary.audit, missingTop40: summary.audit.missing.slice(0, 40) };
    delete summary.audit.missing;
  }
  console.log(JSON.stringify(summary, null, 2));
}

const isEntry = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMainThread) {
  if (isEntry) await main();
} else {
  parentPort.on('message', async ({ slot, index }) => {
    try {
      parentPort.postMessage({ slot, result: await scanGame(index, workerData) });
    } catch (error) {
      parentPort.postMessage({ error: { message: error.message, stack: error.stack } });
    }
  });
}

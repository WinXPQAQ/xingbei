// V3.3 72-hero decision-space red-light audit:
// 1. Width audit: reports widest questions across all 72 heroes & checks bounds.
// 2. Dual-mode threshold split audit: asserts zero cardSet/selectCards splits.
// 3. Entity encoding collision audit: asserts zero duplicate encoded candidates.
// 4. Teacher & rule-reachability audit: runs full games with AI_POLICY_VERSION
//    and handwritten-v3 across all 72 heroes plus exhaustive leaf reachability.
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
process.env.XINGBEI_DIAGNOSTIC_DIR ||= path.join(os.tmpdir(), 'xingbei-v33-audit-diagnostics');
import { Game } from '../src/engine.js';
import { HERO_DEFINITIONS } from '../src/hero.js';
import { AI_POLICY_VERSION } from '../src/ai.js';
import { cardSets, targetCounts, orderedSelections, combinations } from '../src/card-sets.js';
import { buildDecisionSpace, DECISION_MODE_V3, isOrderInvariantTargets, v3CardKey } from './decision-space.mjs';
import { driveGame } from './driver.mjs';
import { teacherIndex } from './teacher.mjs';
import { encodeEntities } from './entity/observation.mjs';
import { createWireEncoder } from './entity/wire.mjs';
import { ALL_HERO_IDS } from './entity/rosters.mjs';

const widthStats = new Map();
const cardChoiceStages = new Map();
const collisions = [];
let totalDecisions = 0;

function recordDecision(input) {
  totalDecisions++;
  const { game, playerId, request, candidates } = input;
  const hero = game.player(playerId).hero.id;
  const stage = request.stage ?? 'complete';
  const skill = request.skillId ?? (candidates[0]?.skillId ?? (request.prefix?.skillId ?? '-'));
  const key = `${hero}|${request.type}|${skill}|${stage}`;
  const prev = widthStats.get(key);
  if (!prev || candidates.length > prev.max) {
    widthStats.set(key, {
      hero, type: request.type, skill, stage, max: candidates.length,
      count: (prev?.count ?? 0) + 1,
      hand: game.player(playerId).hand.length,
    });
  } else {
    prev.count++;
  }
  if (request.type === 'cardChoice' && request.skillId) {
    const ck = `${hero}|${request.skillId}`;
    if (!cardChoiceStages.has(ck)) cardChoiceStages.set(ck, new Set());
    cardChoiceStages.get(ck).add(stage);
  }
  if (candidates.length > 1) {
    const obs = encodeEntities(input);
    const seen = new Map();
    for (let i = 0; i < obs.candidates.length; i++) {
      const sig = JSON.stringify(obs.candidates[i]);
      if (seen.has(sig)) {
        collisions.push({
          hero, type: request.type, skill, stage,
          i: seen.get(sig), j: i,
          a: candidates[seen.get(sig)], b: candidates[i],
        });
      } else {
        seen.set(sig, i);
      }
    }
  }
}

// 1. Run full games covering all registered heroes (disjoint 6-hero tables,
//    padding the trailing partial table with early heroes so every hero plays
//    under AI_POLICY_VERSION, handwritten-v3, and random).
const tables = [];
for (let i = 0; i < ALL_HERO_IDS.length; i += 6) {
  const slice = ALL_HERO_IDS.slice(i, i + 6);
  let pad = 0;
  while (slice.length < 6) {
    const candidate = ALL_HERO_IDS[pad++];
    if (!slice.includes(candidate)) slice.push(candidate);
  }
  tables.push(slice);
}
assert.equal(tables.length, Math.ceil(ALL_HERO_IDS.length / 6));

for (const policy of [AI_POLICY_VERSION, 'handwritten-v3', 'random']) {
  for (let t = 0; t < tables.length; t++) {
    const heroIds = tables[t];
    const seed = 33001 + t * 97 + (policy === 'handwritten-v3' ? 5000 : policy === 'random' ? 10000 : 0);
    let rnd = (seed * 2654435761) >>> 0;
    const nextRand = () => ((rnd = (rnd * 1664525 + 1013904223) >>> 0) / 2 ** 32);
    const result = await driveGame({
      seed,
      heroIds,
      turnLimit: policy === 'random' ? 80 : 500,
      decisionMode: DECISION_MODE_V3,
      seatDecisionModes: Array(6).fill(DECISION_MODE_V3),
    }, input => {
      recordDecision(input);
      if (policy === 'random') return Math.floor(nextRand() * input.candidates.length);
      return teacherIndex(input, policy);
    });
    if (policy !== 'random') {
      assert.ok(result.terminated, `Game failed to terminate for ${heroIds.join(',')} (${policy})`);
    }
  }
}

// 2. Walk every branch of targeted stress fixtures to verify leaf reachability
//    and worst-case widths on Sage, Guardian Angel, Saint, Inquisitor,
//    Talisman Master, Starfall Witch, Heretic, Magic Archer, Templar,
//    Elf Archer, Beast Warrior, Plague Mage, Apprentice Producer, Priest.
function collectLeaves(node, unordered, out = [], onNode = () => {}, visited = new Set()) {
  if (node.done) { out.push(node.value); return out; }
  const p = node.request.prefix ?? {};
  const stateKey = JSON.stringify([
    node.request.stage, p.mode ?? null,
    [...(p.cardIds ?? [])].sort(),
    unordered ? [...(p.targetIds ?? [])].sort((a, b) => a - b) : (p.targetIds ?? []),
  ]);
  if (visited.has(stateKey)) return out;
  visited.add(stateKey);
  onNode(node);
  for (const choice of node.candidates) collectLeaves(node.next(choice), unordered, out, onNode, visited);
  return out;
}

function canonicalLeafKey(game, playerId, action) {
  const unordered = isOrderInvariantTargets(game, action.skillId);
  const cards = (action.cardIds ?? []).map(id => v3CardKey(game, playerId, game.cards.get(id))).sort();
  const targets = unordered ? [...(action.targetIds ?? [])].sort((a, b) => a - b) : (action.targetIds ?? []);
  return JSON.stringify([action.skillId, action.mode ?? null, cards, targets]);
}

async function verifySkillReachability(heroIds, skillId, setupFn, { maxStepWidth = 20 } = {}) {
  const game = new Game({ seed: 17, heroIds }).setup();
  await game.beginTurn(0);
  await game.activateAsync(0, { activationSkill: null });
  setupFn(game, game.player(0));
  const root = buildDecisionSpace(game, 0, { type: 'action' }, { mode: DECISION_MODE_V3 });
  const matchingRoots = root.candidates.filter(c => c.direction === 'heroSkill' && c.skillId === skillId);
  assert.ok(matchingRoots.length > 0, `Missing root for ${heroIds[0]}.${skillId}`);
  const unordered = isOrderInvariantTargets(game, skillId);
  const actualKeys = new Set();
  let observedMax = 0;
  for (const r of matchingRoots) {
    const sub = root.next(r);
    const leaves = collectLeaves(sub, unordered, [], node => {
      observedMax = Math.max(observedMax, node.candidates.length);
      recordDecision({ game, playerId: 0, request: node.request, candidates: node.candidates, summaries: node.summaries, v3: { hero: heroIds[0] } });
    });
    for (const cmd of leaves) actualKeys.add(canonicalLeafKey(game, 0, cmd));
  }
  // Compare with exhaustive engine legal actions for this skill, and verify
  // every canonical engine leaf is also reachable via teacherIndex().
  const entry = game.legalSkillActions(0).find(e => e.skillId === skillId);
  assert.ok(entry, `Engine has no legal action for ${heroIds[0]}.${skillId}`);
  const expectedKeys = new Set();
  const expectedSamples = new Map();
  const p = game.player(0);
  for (const mode of entry.spec.modes?.map(m => m.value) ?? [undefined]) {
    const spec = game.skillActionSpec(0, { skillId, ...(mode === undefined ? {} : { mode }) });
    if (!spec) continue;
    const selectTargets = unordered ? combinations : orderedSelections;
    for (const cards of cardSets(p.hand, spec)) {
      for (const n of targetCounts(spec, cards.length)) {
        for (const targetIds of selectTargets(spec.targets ?? [], n)) {
          const cmd = { type: 'skill', skillId, ...(mode === undefined ? {} : { mode }), cardIds: cards.map(c => c.id), targetIds };
          const k = canonicalLeafKey(game, 0, cmd);
          expectedKeys.add(k);
          if (!expectedSamples.has(k)) expectedSamples.set(k, cmd);
        }
      }
    }
  }
  assert.deepEqual(actualKeys, expectedKeys, `Reachability mismatch for ${heroIds[0]}.${skillId}`);
  for (const [k, cmd] of expectedSamples) {
    let cur = root;
    while (!cur.done) cur = cur.next(cur.candidates[cur.teacherIndex(cmd)]);
    assert.equal(canonicalLeafKey(game, 0, cur.value), k, `teacherIndex mismatch for ${heroIds[0]}.${skillId}`);
  }
  assert.ok(observedMax <= maxStepWidth, `${heroIds[0]}.${skillId} max width ${observedMax} > ${maxStepWidth}`);
  return { leaves: actualKeys.size, maxWidth: observedMax };
}

const fillHand = (g, ids) => {
  for (const c of [...g.player(0).hand]) g.moveCard(c.id, { zone: 'outside' });
  for (const id of ids) g.moveCard(id, { zone: 'hand', playerId: 0 });
};
const pickBasic = (g, pred, n) => [...g.cards.values()].filter(c => c.category === 'basic' && c.location.zone === 'deck' && pred(c)).slice(0, n).map(c => c.id);

const reachabilityResults = [];
reachabilityResults.push(['sage.arcaneCodex', await verifySkillReachability(
  ['sage', 'berserker', 'priest', 'sealer', 'marksman', 'adjudicator'], 'arcaneCodex',
  (g) => { g.gainEnergy(0, 'gem'); fillHand(g, ['c49', 'c50', 'c140', 'c91', 'c7', 'c28', 'c112']); },
  { maxStepWidth: 8 })]);
reachabilityResults.push(['sage.holyCodex(unordered)', await verifySkillReachability(
  ['sage', 'berserker', 'priest', 'sealer', 'marksman', 'adjudicator'], 'holyCodex',
  (g) => { g.gainEnergy(0, 'gem'); fillHand(g, ['c49', 'c91', 'c7', 'c28', 'c70', 'c112']); },
  { maxStepWidth: 7 })]);
reachabilityResults.push(['sage.holyCodex(ordered/inquisitor)', await verifySkillReachability(
  ['sage', 'inquisitor', 'priest', 'sealer', 'marksman', 'adjudicator'], 'holyCodex',
  (g) => { g.gainEnergy(0, 'gem'); fillHand(g, ['c49', 'c91', 'c7', 'c28', 'c112']); },
  { maxStepWidth: 6 })]);
reachabilityResults.push(['guardianAngel.angelBlessing', await verifySkillReachability(
  ['guardianAngel', 'berserker', 'priest', 'sealer', 'marksman', 'adjudicator'], 'angelBlessing',
  (g) => { fillHand(g, pickBasic(g, c => c.element === 'water', 3)); },
  { maxStepWidth: 6 })]);
reachabilityResults.push(['saint.holyCure(ordered)', await verifySkillReachability(
  ['saint', 'berserker', 'priest', 'sealer', 'marksman', 'adjudicator'], 'holyCure',
  (g) => { g.gainEnergy(0, 'crystal'); },
  { maxStepWidth: 6 })]);
reachabilityResults.push(['saint.healingLight(unordered)', await verifySkillReachability(
  ['saint', 'berserker', 'priest', 'sealer', 'marksman', 'adjudicator'], 'healingLight',
  (g) => { fillHand(g, pickBasic(g, c => c.hasUniqueSkill('healingLight'), 1)); },
  { maxStepWidth: 6 })]);
reachabilityResults.push(['saint.healingLight(ordered/inquisitor)', await verifySkillReachability(
  ['saint', 'inquisitor', 'priest', 'sealer', 'marksman', 'adjudicator'], 'healingLight',
  (g) => { fillHand(g, pickBasic(g, c => c.hasUniqueSkill('healingLight'), 1)); },
  { maxStepWidth: 6 })]);
reachabilityResults.push(['adventurer.deception(7-fire)', await verifySkillReachability(
  ['adventurer', 'templar', 'priest', 'sage', 'marksman', 'sealer'], 'deception',
  (g) => { fillHand(g, ['c28', 'c33', 'c37', 'c41', 'c45', 'c125', 'c126']); },
  { maxStepWidth: 21 })]);
reachabilityResults.push(['inquisitor.divineSpur', await verifySkillReachability(
  ['inquisitor', 'berserker', 'priest', 'sealer', 'marksman', 'adjudicator'], 'divineSpur',
  (g, p) => { g.gainEnergy(0, 'crystal'); p.hero.state.rulings = 3; },
  { maxStepWidth: 20 })]);
reachabilityResults.push(['talismanMaster.thunderTalisman', await verifySkillReachability(
  ['talismanMaster', 'berserker', 'priest', 'sealer', 'marksman', 'adjudicator'], 'thunderTalisman',
  (g) => { fillHand(g, pickBasic(g, c => c.element === 'thunder', 3)); },
  { maxStepWidth: 15 })]);
reachabilityResults.push(['starfallWitch.starRing', await verifySkillReachability(
  ['starfallWitch', 'berserker', 'priest', 'sealer', 'marksman', 'adjudicator'], 'starRing',
  (g) => { fillHand(g, pickBasic(g, c => c.element === 'earth', 5)); },
  { maxStepWidth: 10 })]);
reachabilityResults.push(['apprenticeProducer.atomRestructure', await verifySkillReachability(
  ['apprenticeProducer', 'berserker', 'priest', 'sealer', 'marksman', 'adjudicator'], 'atomRestructure',
  (g, p) => { p.hero.state.atoms = 2; fillHand(g, ['c49', 'c91', 'c7', 'c28', 'c70', 'c112']); },
  { maxStepWidth: 7 })]);
reachabilityResults.push(['priest.sacredDomain', await verifySkillReachability(
  ['priest', 'berserker', 'sage', 'sealer', 'marksman', 'adjudicator'], 'sacredDomain',
  (g) => { g.gainEnergy(0, 'crystal'); g.changeHealing(0, 2); fillHand(g, ['c49', 'c91', 'c7', 'c28', 'c70', 'c112']); },
  { maxStepWidth: 6 })]);
reachabilityResults.push(['plagueMage.deathTouch', await verifySkillReachability(
  ['plagueMage', 'berserker', 'sage', 'sealer', 'marksman', 'adjudicator'], 'deathTouch',
  (g) => { g.changeHealing(0, 4); fillHand(g, [...pickBasic(g, c => c.element === 'fire', 3), ...pickBasic(g, c => c.element === 'water', 2)]); },
  { maxStepWidth: 12 })]);
reachabilityResults.push(['elderPriest.enterDream', await verifySkillReachability(
  ['elderPriest', 'berserker', 'sage', 'sealer', 'marksman', 'adjudicator'], 'enterDream',
  (g) => { g.gainEnergy(0, 'crystal'); },
  { maxStepWidth: 6 })]);
reachabilityResults.push(['sinBishop.faithShackle', await verifySkillReachability(
  ['sinBishop', 'berserker', 'sage', 'sealer', 'marksman', 'adjudicator'], 'faithShackle',
  (g) => { fillHand(g, [...pickBasic(g, c => c.fate === 'S', 3), ...pickBasic(g, c => c.fate !== 'S', 2)]); },
  { maxStepWidth: 6 })]);
reachabilityResults.push(['sinBishop.spiritualAuthority', await verifySkillReachability(
  ['sinBishop', 'berserker', 'sage', 'sealer', 'marksman', 'adjudicator'], 'spiritualAuthority',
  (g) => { g.gainEnergy(0, 'crystal'); },
  { maxStepWidth: 6 })]);

// 2b. Independent engine-execution checks (not reusing v3CardKey/isOrderInvariantTargets).
// Cross-zone Elf Archer playable card preservation + deployed-vocab wire collision check.
{
  const ea = new Game({ seed: 17, heroIds: ['elfArcher', 'sage', 'priest', 'adventurer', 'bard', 'assassin'] }).setup();
  await ea.beginTurn(0); await ea.activateAsync(0, { activationSkill: null });
  for (const c of [...ea.player(0).hand]) ea.moveCard(c.id, { zone: 'outside' });
  ea.moveCard('c28', { zone: 'hand', playerId: 0 });
  ea.moveCard('c33', { zone: 'hand', playerId: 0 });
  ea.player(0).hero.state.form = 'elfBlessing';
  ea.coverCards(0, [ea.cards.get('c33')], 'blessing');
  const eaRoot = buildDecisionSpace(ea, 0, { type: 'action' }, { mode: DECISION_MODE_V3 });
  assert.deepEqual(eaRoot.next(eaRoot.candidates.find(c => c.direction === 'attack' && !c.skillId)).candidates.map(c => c.index), [0, 1]);

  const sw = new Game({ seed: 44, heroIds: ['soulWarlock', 'sage', 'priest', 'berserker', 'marksman', 'sealer'] }).setup();
  const atk = [...sw.cards.values()].find(c => c.type === 'attack' && c.location.zone === 'deck');
  sw.moveCard(atk.id, { zone: 'hand', playerId: 0 });
  Object.assign(sw.player(0).hero.state, { yellowSoul: 2, blueSoul: 2 });
  await sw.beginTurn(0);
  await sw.activateAsync(0, { activationSkill: null });
  const swRoot = buildDecisionSpace(sw, 0, { type: 'action' }, { mode: DECISION_MODE_V3 });
  const pack = createWireEncoder(['<pad>', '<unknown>', 'value=yellowSoul', 'value=blueSoul']);
  const packed = pack(encodeEntities({ game: sw, playerId: 0, request: swRoot.request, candidates: swRoot.candidates, summaries: swRoot.summaries })).candidates;
  const idx = swRoot.candidates.flatMap((c, i) => c.direction === 'attack' && c.skillId === 'soulConvert' ? [i] : []);
  assert.equal(idx.length, 2);
  assert.notDeepEqual(packed[idx[0]], packed[idx[1]], 'Deployed-vocab wire collision on soulConvert roots');

  // 7-fire-card Spell Rebound width check (<= 8/step instead of 121).
  const sg = new Game({ seed: 17, heroIds: ['sage', 'templar', 'priest', 'marksman', 'sealer', 'adjudicator'] }).setup();
  for (const c of [...sg.player(0).hand]) sg.moveCard(c.id, { zone: 'outside' });
  for (const id of ['c28', 'c33', 'c37', 'c41', 'c45', 'c125', 'c126']) sg.moveCard(id, { zone: 'hand', playerId: 0 });
  const indices = [0, 1, 2, 3, 4, 5, 6], validSets = [];
  for (let m = 1; m < (1 << 7); m++) { const s = indices.filter(i => (m >> i) & 1); if (s.length >= 2) validSets.push(s); }
  const reb = buildDecisionSpace(sg, 0, { type: 'cardChoice', playerId: 0, skillId: 'spellRebound', optional: true, valid: indices, validSets }, { mode: DECISION_MODE_V3 });
  assert.equal(reb.request.stage, 'selectCards');
  assert.ok(reb.candidates.length <= 8, `spellRebound width ${reb.candidates.length} > 8`);
}

// 3. Assert red-light invariants!
const dualModeSplits = [...cardChoiceStages.entries()].filter(([, stages]) => stages.size > 1);
const nonDirectionWidths = [...widthStats.values()].filter(x => x.stage !== 'direction').sort((a, b) => b.max - a.max);

console.log(`=== V3.3 Audit Summary ===`);
console.log(`Total decisions audited: ${totalDecisions}`);
console.log(`Encoding collisions: ${collisions.length}`);
console.log(`Dual-mode cardChoice splits: ${dualModeSplits.length}`);
console.log(`Top 15 widest non-direction questions:`);
for (const entry of nonDirectionWidths.slice(0, 15)) {
  console.log(`  max=${String(entry.max).padStart(2)}  ${entry.hero}.${entry.skill} [${entry.type}/${entry.stage}] (n=${entry.count}, hand=${entry.hand})`);
}
console.log(`Exhaustive leaf reachability checks (${reachabilityResults.length} passed):`);
for (const [name, info] of reachabilityResults) {
  console.log(`  OK ${name}: ${info.leaves} canonical leaves reachable, max step width=${info.maxWidth}`);
}

if (collisions.length) {
  console.error('Sample collisions:', JSON.stringify(collisions.slice(0, 5), null, 2));
}
if (dualModeSplits.length) {
  console.error('Dual-mode splits:', dualModeSplits.map(([k, s]) => [k, [...s]]));
}

assert.equal(collisions.length, 0, `Found ${collisions.length} encoding collisions`);
assert.equal(dualModeSplits.length, 0, `Found ${dualModeSplits.length} dual-mode cardChoice splits`);
assert.ok((nonDirectionWidths[0]?.max ?? 0) <= 21, `Widest non-direction question ${nonDirectionWidths[0]?.max} exceeded 21`);
console.log('ALL V3.3 RED-LIGHT CHECKS PASSED!');

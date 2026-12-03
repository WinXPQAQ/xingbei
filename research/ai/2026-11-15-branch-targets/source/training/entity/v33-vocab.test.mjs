import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildV33Vocabulary,
  extractObservationSymbols,
  staticCatalogSymbols,
  vocabularyDigest,
} from './v33-vocab.mjs';

test('staticCatalogSymbols covers all 72 heroes, V3.3 stages, modes, and capability features', () => {
  const catalog = new Set(staticCatalogSymbols());
  for (const required of [
    'hero=sage', 'hero=adventurer', 'hero=cardinal', 'hero=lawgiver', 'hero=swordChild',
    'stage=element+targets', 'stage=coveredCards', 'stage=amount', 'stage=cardSet', 'stage=fees+targets',
    'mode=skip', 'mode=demonBlade', 'mode=alienBlade', 'mode=yellowSoul', 'mode=blueSoul',
    'number:abilityCanRefine', 'number:handSameGroup', 'ref:targets:0', 'ref:targets:5',
  ]) {
    assert.ok(catalog.has(required), `Missing required static symbol: ${required}`);
  }
});

test('extractObservationSymbols matches wire.mjs encoding conventions', () => {
  const obs = {
    entities: [{ kind: 'player', categorical: { hero: 'sage', flag: true, noneField: null, undefField: undefined, list: ['a', 'b'] }, numbers: { handCount: 0, skipNull: null }, refs: { owner: [0], targets: [1, 2] } }],
    candidates: [{ kind: 'candidate', categorical: { mode: 'skip' }, numbers: { count: 2 }, refs: { cards: [0] } }],
  };
  const counts = extractObservationSymbols(obs);
  for (const expected of [
    'kind=player', 'hero=sage', 'flag=True', 'noneField=None', 'list=a', 'list=b',
    'number:handCount', 'ref:owner', 'ref:targets:0', 'ref:targets:1',
    'kind=candidate', 'mode=skip', 'number:count', 'ref:cards',
  ]) {
    assert.equal(counts.get(expected), 1, `Expected symbol ${expected}`);
  }
  assert.equal(counts.has('undefField=undefined'), false);
  assert.equal(counts.has('number:skipNull'), false);
});

test('buildV33Vocabulary preserves base symbol ordering when appending new V3.3 symbols', async () => {
  const base = ['<pad>', '<unknown>', 'kind=player', 'hero=sage'];
  const built = await buildV33Vocabulary({ games: 4, workers: 1, seedBase: 971000000, baseSymbols: base });
  assert.deepEqual(built.symbols.slice(0, base.length), base);
  assert.equal(new Set(built.symbols).size, built.symbols.length);
  assert.equal(built.digest, vocabularyDigest(built.symbols));
  assert.ok(built.decisions > 50);
  // Every observed symbol must be present in the built vocabulary.
  const builtSet = new Set(built.symbols);
  for (const observed of built.counts.keys()) {
    assert.ok(builtSet.has(observed), `Observed symbol missing from built vocab: ${observed}`);
  }
});

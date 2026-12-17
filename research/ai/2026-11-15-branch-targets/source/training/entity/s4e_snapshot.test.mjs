import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {restoreSnapshot} from './snapshot.mjs';
import {Game} from '../../src/engine.js';
import {getAvailableHeroes} from '../../src/hero.js';

function snapshot(g) {
  return JSON.parse(JSON.stringify({
    players:g.players.map(p=>({...p.toJSON(),energyLimit:g.getEnergyLimit(p.id)})),
    cards:[...g.cards.values()].map(c=>c.toJSON()),
    ...Object.fromEntries(['deck','discard','field','outside'].map(k=>[k,g[k].map(c=>c.id)])),
    current:g.current,winner:g.winner,teams:g.teams,turn:g.turn.state,
    extraTurns:g.turn.extraTurns,followupTurns:g.turn.followupTurns,
    resumePlayerId:g.turn.resumePlayerId,publicHistory:g.publicHistory
  }));
}

function check(config,s) {
  const g=restoreSnapshot(config,s);
  for (const p of s.players) {
    const q=g.player(p.id);
    assert.equal(q.hero.id,p.hero.id);
    assert.deepEqual(q.hero.state,p.hero.state);
    assert.deepEqual(q.hero.toJSON().skillNames,p.hero.skillNames);
    assert.equal(q.handLimit,p.handLimit);
    if (p.energyLimit!=null) assert.equal(g.getEnergyLimit(p.id),p.energyLimit);
    for (const key of ['hand','covered']) assert.deepEqual(q[key].map(c=>c.id),p[key].map(c=>c.id));
    for (const skill of g.triggers.heroGroups.get(p.id).keys()) assert(q.hero.getSkills().includes(skill));
  }
  g.assertCardLocations();
  return g;
}

for (const [i,target] of [[13,'lawgiver'],[15,'windSwordmaster']]) {
  test('actual transformation '+(1956000000+i),()=>{
    const {ctx}=JSON.parse(gunzipSync(readFileSync(new URL('./s4e-'+i+'.json.gz',import.meta.url))));
    const {snapshot:s,startConfig:c}=ctx;
    assert.equal(c.seed,1956000000+i);
    assert(s.players.some(p=>p.hero.id===target && c.heroIds[p.id]!==target));
    const g=check(c,s);
    check(c,snapshot(g));
    if (i===13) {
      const seat=g.players.find(p=>p.hero.id===target).id;
      g.replaceHero(seat,'cardinal',g.player(seat).hero.state);
      check({...c,heroIds:s.players.map(p=>p.hero.id)},snapshot(g));
    }
  });
}

test('round trip all available heroes',()=>{
  const ids=getAvailableHeroes().map(h=>h.id);
  assert(ids.length>=72);
  for(let i=0;i<ids.length;i+=6) {
    const c={seed:123+i,heroIds:Array.from({length:6},(_,k)=>ids[(i+k)%ids.length])};
    const g=new Game(c);
    g.setup();
    check(c,snapshot(g));
  }
});

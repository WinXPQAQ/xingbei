import test from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../src/engine.js';
import { HERO_DEFINITIONS } from '../src/hero.js';
import { encodeEntities } from './entity/observation.mjs';
import { createWireEncoder } from './entity/wire.mjs';
import { attackDeclarations, plainAttack, attackExecutionOptions } from './v3-attacks.mjs';

function setup(hero) {
  const heroIds = [hero, ...['sage','priest','berserker','marksman','sealer','fighter'].filter(id => id !== hero).slice(0,5)];
  return new Game({heroIds, seed:44}).setup();
}
function give(game, card, id=0) { game.moveCard(card.id, {zone:'hand', playerId:id}); return card; }
function routes(game) { return attackDeclarations(game, 0, game.legalCards(0)); }
function findCard(game, predicate) { return [...game.cards.values()].find(c => c.category === 'basic' && predicate(c)); }
function attackCard(game, skill) {
  return give(game,findCard(game,c => c.type === 'attack' && (!skill || c.hasUniqueSkill(skill))));
}
function cover(game, pile, element) {
  const card = give(game, findCard(game,c => c.element===element && c.location.zone==='deck'));
  game.coverCards(0,[card],pile);
  return card;
}
const defaults = {choose:r=>r.defaultValue, chooseResponse:()=>null};

test('magic archer precommits attack, target and particular fire charge; bonus waits for hit', async () => {
  for (const plain of [false,true]) {
    const game = setup('magicArcher');
    const card = attackCard(game);
    const first = cover(game,'charge','fire');
    const second = cover(game,'charge','fire');
    await game.beginTurn(0); await game.activateAsync(0, defaults);
    const full = game.player(2);
    while (full.hand.length < full.handLimit) give(game,game.deck[0],2);
    const get = () => routes(game).find(r=>r.skillId==='magicPierce');
    assert.ok(get().commands.every(c => c.targetId!==2));
    const named = get().commands.find(c => c.targetId===1 && c.cardIds[0]===card.id && c.cardIds[1]===second.id);
    assert.ok(named);
    for (const flag of ['charged','multiShotUsed']) {
      game.player(0).hero.state[flag]=true;
      assert.equal(get(),undefined);
      game.player(0).hero.state[flag]=false;
    }
    const command = plain ? plainAttack(game,0,{type:'play',index:named.index,targetId:named.targetId}) : named;
    let later = 0;
    await game.executeAction(0,command,attackExecutionOptions(game,0,command,{...defaults,choose:r=>{
      assert.notEqual(r.skillId,'magicPierce','must not ask again at declaration');
      if (r.skillId==='magicPierceBonus') later++;
      return r.defaultValue;
    }}));
    assert.equal(second.location.zone,plain?'covered':'discard');
    assert.equal(first.location.zone,'covered');
    assert.equal(later,plain?0:1);
    game.assertCardLocations();
  }
});

test('fighter named route skips prior mutually exclusive strike, plain attack skips both', async () => {
  for (const id of [null,'chargedStrike','stunningBlow']) {
    const game=setup('fighter'); attackCard(game);
    await game.beginTurn(0); await game.activateAsync(0,defaults);
    game.player(0).hero.state.spirit=2;
    const options=routes(game);
    assert.deepEqual(options.map(r=>r.skillId).sort(), ['chargedStrike','stunningBlow']);
    const named=options.find(r=>r.skillId===(id??'chargedStrike')).commands[0];
    const action=id?named:plainAttack(game,0,{type:'play',index:named.index,targetId:named.targetId});
    await game.executeAction(0,action,attackExecutionOptions(game,0,action,defaults));
    assert.equal(game.player(0).hero.state.spirit, id==='chargedStrike'?3:id==='stunningBlow'?1:2);
    game.assertCardLocations();
  }
});

test('berserker unique declaration uses the real card and the exact target healing filter', async () => {
  const game=setup('berserker'); const roar=attackCard(game,'bloodyRoar');
  await game.beginTurn(0);
  for(const p of game.players)p.healing=0;
  game.player(1).healing=2;
  const options=routes(game).find(r=>r.skillId==='bloodyRoar');
  assert.ok(options?.commands.length);
  assert.ok(options.commands.every(c=>c.targetId===1 && game.player(0).hand[c.index].hasUniqueSkill('bloodyRoar')));
  assert.ok(options.commands.some(c=>c.cardIds[0]===roar.id));
  assert.ok(!routes(game).some(r=>r.skillId==='rend' || r.skillId==='rage'));
});

test('registered heroes build attack declarations from their own cards without advancing rules', async () => {
  for(const id of Object.keys(HERO_DEFINITIONS)){
    const game=setup(id);attackCard(game);
    await game.beginTurn(0);
    const before=JSON.stringify([game.players,game.teams,game.turn.state,game.log,game.auditTrail]);
    const options=routes(game);
    assert.equal(JSON.stringify([game.players,game.teams,game.turn.state,game.log,game.auditTrail]),before,id);
    for(const r of options) for(const c of r.commands){
      assert.ok(game.player(0).getSkills().some(({skill})=>skill.id===r.skillId),id);
      assert.ok(game.canAttackTarget(0,c.targetId),id);
      assert.ok(c.cardIds.length && c.declaration.skillId===r.skillId,id);
    }
  }
});

test('ranger may combine sword dance and a bullet; the chosen bullet effect is resolved afterwards', async () => {
  const game=setup('ranger');
  const card=attackCard(game);
  const bullet=cover(game,'bullets','light');
  await game.beginTurn(0); await game.activateAsync(0,defaults);
  game.gainEnergy(0,'crystal');
  const options=routes(game);
  const dance=options.find(r=>r.skillId==='elfSwordDance').commands.find(c=>c.cardIds[0]===card.id);
  const shot=options.find(r=>r.skillId==='bulletShot').commands.find(c=>c.cardIds[0]===card.id && c.cardIds.includes(bullet.id));
  assert.ok(dance && shot);
  assert.ok(shot.cardIds.includes(bullet.id));
  let effects=[];
  await game.executeAction(0,dance,attackExecutionOptions(game,0,dance,{...defaults,choose:r=>{
    if(r.skillId==='bulletShot') return bullet.id;
    if(r.skillId==='bulletElement'){
      effects=r.choices.map(c=>c.value);
      return 'thunder';
    }
    return r.defaultValue;
  }}));
  assert.equal(game.player(0).energy.crystal,0);
  assert.equal(bullet.location.zone,'discard');
  assert.deepEqual(effects.sort(),['earth','fire','thunder','water','wind']);
});

test('declaration fee separates skipping Iaido from committing zero souls', async () => {
  const game=setup('beastWarrior');attackCard(game);
  await game.beginTurn(0);await game.activateAsync(0,defaults);
  game.player(0).hero.state.form='iaido';
  const target=game.player(1);
  while(target.hand.length>3)game.moveCard(target.hand[0].id,{zone:'outside'});
  const zero=routes(game).find(r=>r.skillId==='reverseIaido').commands.find(c=>c.targetId===1);
  assert.equal(zero.count,0);
  const previous=target.hand.length;
  await game.executeAction(0,zero,attackExecutionOptions(game,0,zero,defaults));
  assert.equal(target.hand.length,previous-2);
});

test('unseen opponent faces are inaccessible while building and encoding declaration options for every hero', async () => {
  for (const hero of Object.keys(HERO_DEFINITIONS)) {
    const game=setup(hero); attackCard(game);
    await game.beginTurn(0);
    const snapshot=()=> {
      const choices=routes(game).flatMap(route=>route.commands);
      return [choices, encodeEntities({game,playerId:0,request:{type:'action',stage:'completion'},candidates:choices})];
    };
    const expected=snapshot();
    for (const opponent of game.players.slice(1)) {
      opponent.hand=new Proxy(opponent.hand,{get(hand,key){
        if (key==='length') return hand.length;
        throw new Error(hero + ' accessed opponent hand ' + String(key));
      }});
    }
    assert.deepEqual(snapshot(),expected,hero);
  }
});

test('named attack modes remain distinct in the deployed checkpoint vocabulary', async () => {
  // These four value symbols exist in the V3 checkpoint. Its mode symbols
  // do not include any of them, so recording only categorical.mode collapses
  // the two distinct choices for a fixed attack card and target to one vector.
  const symbols=['<pad>','<unknown>','value=spell','value=blessing','value=yellowSoul','value=blueSoul'];
  const pack=createWireEncoder(symbols);
  for (const [hero,skillId] of [['elfArcher','elementShot'],['soulWarlock','soulConvert']]) {
    const game=setup(hero), player=game.player(0);
    const attack=give(game,findCard(game,c=>c.type==='attack' && c.element==='fire'));
    if (hero==='elfArcher') {
      give(game,findCard(game,c=>c.type==='spell'));
      cover(game,'blessing','water');
    } else Object.assign(player.hero.state,{yellowSoul:2,blueSoul:2});
    await game.beginTurn(0);
    const candidates=routes(game).find(r=>r.skillId===skillId).commands
      .filter(c=>c.targetId===1 && c.cardIds[0]===attack.id);
    assert.equal(new Set(candidates.map(c=>c.mode)).size,2);
    const observation=encodeEntities({game,playerId:0,request:{type:'action',stage:'completion'},candidates});
    const packed=pack(observation).candidates;
    for (const [i,c] of candidates.entries()) assert.ok(packed[i][0].includes(symbols.indexOf('value='+c.mode)),c.mode);
    // Also verify the real V3 root menu keeps both named-attack roots distinct in the deployed vocabulary.
    await game.activateAsync(0, { activationSkill: null });
    const { buildDecisionSpace, DECISION_MODE_V3 } = await import('./decision-space.mjs');
    const root=buildDecisionSpace(game,0,{type:'action'},{mode:DECISION_MODE_V3});
    const rootObs=encodeEntities({game,playerId:0,request:root.request,candidates:root.candidates,summaries:root.summaries});
    const rootPacked=pack(rootObs).candidates;
    const namedIndices=root.candidates.flatMap((c,i)=>c.direction==='attack'&&c.skillId===skillId?[i]:[]);
    assert.equal(namedIndices.length,2,hero+' root count');
    assert.notDeepEqual(rootPacked[namedIndices[0]],rootPacked[namedIndices[1]],hero+' root wire collision');
  }
});

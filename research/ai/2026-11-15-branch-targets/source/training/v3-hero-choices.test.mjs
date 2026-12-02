import test from 'node:test';
import assert from 'node:assert/strict';
import { Game } from '../src/engine.js';
import { HERO_DEFINITIONS } from '../src/hero.js';
import { cardSets, targetCounts, orderedSelections } from '../src/card-sets.js';
import { buildDecisionSpace, DECISION_MODE_V3 } from './decision-space.mjs';
import { resolveDecision } from './decision-runner.mjs';
import { sealerEffects } from '../src/heroes/sealer/index.js';
import { decisionCandidates } from './candidates.mjs';
import { encodeEntities } from './entity/observation.mjs';
import { selectPlayers } from '../src/heroes/shared/selection.js';
import { v3SkillCompletions, v3ReactionCardSets, v3SameFee } from './v3-hero-choices.mjs';

const roster = ['sage','berserker','marksman','sealer','priest','adjudicator'];
function fixture(hero, seed = 14) {
  const heroIds = [hero, ...roster.filter(other => other !== hero).slice(0,5)];
  return new Game({seed, heroIds}).setup();
}
const entityKey = card => card.id;
const signature = c => JSON.stringify([c.mode, c.cardIds, c.targetIds]);

// Prepared states isolate rare cost/target menus; they are not win-rate games.
function prepareCosts(g,p,seed) {
  g.addStones(p.team,'gem',2);
  g.changeHealing(p.id,2); g.changeHealing(1,2);
  const costs = {
    elementalist:{elements:3}, apprenticeProducer:{atoms:2}, adjudicator:{judgment:3}, brave:{rage:1},
    bard:{inspiration:3}, bloodSwordSpirit:{blood:2}, redLotusKnight:{bloodSeals:1},
    soulWarlock:{yellowSoul:3,blueSoul:3}, holyLancer:{}, barrierMaster:{ritual:1},
    inquisitor:{rulings:2,courtHealing:3}, templar:{holySeals:2}, cardinal:{silverBullets:1},
    prayer:{form:'prayer',prayerRunes:2}, magicSwordsman:{form:'暗影'}, bloodWitch:{form:'bleeding'},
  };
  Object.assign(p.hero.state,costs[p.hero.id]);
  if (['holyArcher','primalArcher','trickHolyArcher'].includes(p.hero.id))
    Object.assign(p.hero.state,{faith:4,cannon:1,form:seed===1261?'radiant':null});
  if (p.hero.id==='azureFlameWitch') p.hero.state.rebirth=1;
  if (p.hero.id==='magicArcher' && seed===1279) {
    g.turn.state.completed=true;
    g.turn.addAttackAction({sourceSkillId:'multiShot'});
  }
  if (p.hero.id==='chronicler') g.moveCard(p.hero.state.bookCardId,{zone:'hand',playerId:p.id});
  const basics=[...g.cards.values()].filter(c=>c.category==='basic' && c.location.zone==='deck');
  if (p.hero.id==='mystic') {
    const word=basics.find(c=>c.type==='attack' && !c.getTraits({game:g,playerId:p.id}).elements.includes('light'));
    g.moveCard(word.id,{zone:'hand',playerId:p.id}); g.coverCards(p.id,[word],'word');
  }
  const skills=p.getSkills().map(e=>e.skill.id);
  for(const id of skills) {
    const card=basics.find(c=>c.hasUniqueSkill(id));
    if (card) g.moveCard(card.id,{zone:'hand',playerId:p.id});
  }
  for(const card of basics.filter(c=>c.getTraits({game:g,playerId:p.id}).elements.includes('fire') && c.type==='spell').slice(0,2))
    g.moveCard(card.id,{zone:'hand',playerId:p.id});
  if (['mischiefGirl','guardianAngel','sealer'].includes(p.hero.id)) {
    const poison=basics.find(c=>c.name==='poison');
    if(poison) g.attachCard(poison.id,1,{effectId:'poison',sourcePlayerId:p.id});
    if(p.hero.id==='mischiefGirl')g.moveCard(basics.find(c=>c.name==='holyShield').id,{zone:'hand',playerId:p.id});
  }
  if (p.hero.id==='magicArcher') {
    const card=basics.find(c=>c.getTraits({game:g,playerId:p.id}).elements.includes('thunder'));
    g.moveCard(card.id,{zone:'hand',playerId:p.id}); g.coverCards(p.id,[card],'charge');
  }
}

test('all registered heroes expose only their current action specs with their legal fees, modes and target orders', async t => {
  const observed = new Map();
  let joint = 0, wide = 0;
  for (const heroId of Object.keys(HERO_DEFINITIONS)) {
    const skills = new Set();
    for (const seed of [17, 391, 927, 1171, 1261, 1279]) {
      const g = fixture(heroId, seed);
      await g.beginTurn(0);
      if (!g.turn.needsAction()) continue;
      const p = g.player(0);
      // Sample both sides of activation, including special actions that are no
      // longer legal once the normal action route has started.
      if (seed !== 1171) await g.activateAsync(0);
      if (seed >= 1171) prepareCosts(g,p,seed);
      g.gainEnergy(0, 'gem', 2);
      g.gainEnergy(0, 'crystal');
      for (const entry of g.legalSkillActions(0)) {
        // Compare against actual legal skill specs, including grantable skills
        // present in this game. Modes can change both fee and target counts.
        const expected = new Set(), details = [];
        for (const mode of entry.spec.modes?.map(m=>m.value) ?? [undefined]) {
          const spec = g.skillActionSpec(0,{skillId:entry.skillId,mode});
          if (!spec) continue;
          const targets = spec.targets ?? [];
          for (const cards of cardSets(p.hand,spec)) for (const n of targetCounts(spec,cards.length))
            for (const targetIds of orderedSelections(targets,n)) expected.add(signature({mode,cardIds:cards.map(c=>c.id),targetIds}));
          details.push({mode,spec:{...spec,targets},available:p.hand.filter(spec.cardFilter ?? (()=>true)),
            validCounts:spec.cardCounts ?? [spec.cardCount ?? 0],predicate:spec.cardsFilter ?? (()=>true)});
        }
        const result = v3SkillCompletions(entry.skillId, details, entityKey);
        if (!result) {
          assert.ok(!expected.size || expected.size > 96, heroId+'/'+entry.skillId);
          if (expected.size) skills.add(entry.skillId);
          wide++; continue;
        }
        assert.deepEqual(new Set(result.map(signature)),expected,heroId+'/'+entry.skillId);
        assert.equal(result.length,expected.size);
        assert.ok(result.every(c=>c.skillId===entry.skillId && c.type==='skill'));
        const observation=encodeEntities({game:g,playerId:0,request:{type:'action',stage:'completion'},candidates:result});
        assert.ok(observation.candidates.every(c=>c.categorical.skill===entry.skillId));
        skills.add(entry.skillId); joint++;
      }
    }
    observed.set(heroId,skills);
    const declared=fixture(heroId).player(0).getSkills().map(e=>e.skill).filter(s=>s.action).map(s=>s.id);
    assert.deepEqual(declared.filter(id=>!skills.has(id)),[],heroId+' has untested active skills');
  }
  assert.equal(observed.size,72);
  assert.ok(joint>500);
  t.diagnostic(`${observed.size} live hero fixtures, ${joint} encoded skill menus, ${wide} wide/empty menus delegated to the hierarchical path, ${[...observed.values()].reduce((n,s)=>n+s.size,0)} distinct hero/active-skill pairs`);
});

test('combinatorial cardChoice skills pack without repeats while free multi-card choices delegate to selectCards', () => {
  const hand=[{key:'wind'},{key:'fire'},{key:'wind'}];
  const g={player:()=>({hand})}, key=c=>c.key;
  const combinatorial={type:'cardChoice',skillId:'sinkingConcerto',valid:[0,1,2],count:2,optional:true};
  assert.deepEqual(v3ReactionCardSets(g,0,combinatorial,key),[null,[0,1],[0,2]]);
  const filtered={...combinatorial,validSets:[[1,2]]};
  assert.deepEqual(v3ReactionCardSets(g,0,filtered,key),[null,[1,2]]);
  // Free multi-card choices and variable distinct-element sets return null -> autoregressive selectCards.
  for (const skillId of ['prophecyCards', 'chargeCover', 'magicRuneFusion', 'warGodBody', 'probe']) {
    assert.equal(v3ReactionCardSets(g,0,{type:'cardChoice',skillId,valid:[0,1,2],count:2,optional:true},key), null);
  }
  assert.equal(v3SameFee([1,2],[0,1],i=>key(hand[i])),true);
  assert.equal(v3SameFee([],null,i=>key(hand[i])),false);
});

test('target selection retains the previously selected seats and the number still required', () => {
  const g=fixture('mystic');
  const steps=selectPlayers(g,g.player(2),[0,1,3,4],3,'forbiddenTargets','');
  let request=steps.next().value;
  assert.equal(request.playerId,2);
  assert.deepEqual(request.selectedTargetIds,[]);
  request=steps.next(4).value;
  const input={game:g,playerId:2,request,candidates:decisionCandidates(g,request)};
  assert.deepEqual(input.candidates,[0,1,3]);
  const obs=encodeEntities(input);
  assert.equal(obs.entities[obs.question].numbers.remainingCount,2);
  assert.deepEqual(obs.entities[obs.question].refs.selectedTargets,[2]);
});

test('Tricky can privately inspect an exclusive host without exposing its face or category to the table', () => {
  const g=new Game({seed:47,heroIds:['mischiefGirl','godEater','sage','priest','sealer','marksman']}).setup();
  const girl=g.player(0), blade=g.player(1).hero.absent(g)[0];
  g.attachCard(blade.id,3,{effectId:'tricky',sourcePlayerId:0,sourceSkillId:'mysteriousForeshadow',data:{hidden:true}});
  const definition=girl.hero.getSkills().find(s=>s.id==='trickyShot');
  const steps=definition.resolve({game:g,player:girl,options:{}});
  const offer=steps.next().value;
  assert.equal(offer.skillId,'trickyShot');
  const peek=steps.next(true).value;
  assert.equal(peek.skillId,'trickyPeek');
  const encode=(request,id)=>encodeEntities({game:g,playerId:id,request,candidates:decisionCandidates(g,request)});
  let observation=encode(peek,0);
  const token=observation.entities[observation.candidates[0].refs.cards[0]];
  assert.equal(token.categorical.name,'hiddenEffect');
  assert.equal(token.categorical.category,null);
  const reveal=steps.next(blade.id).value;
  observation=encode(reveal,0);
  const shown=observation.candidates.find(c=>c.refs.cards?.length);
  assert.equal(observation.entities[shown.refs.cards[0]].categorical.name,blade.name);
  const opponent=encode({type:'numberChoice',playerId:4,choices:[{value:1}]},4);
  assert.equal(opponent.entities.find(t=>t.categorical.effect==='tricky').categorical.name,'hiddenEffect');
  assert.ok(steps.next(null).done);
});

test('a single seat changes menus on Cardinal → Lawgiver → Cardinal, including a new extra attack', async () => {
  const g=fixture('cardinal'), p=g.player(0);
  p.hero.state.silverBullets=1;
  await g.beginTurn(0);
  await g.activateAsync(0,{activationSkill:null});
  assert.ok(g.legalSkillActions(0).some(s=>s.skillId==='authorityReversal'));
  assert.ok(!p.getSkills().some(e=>e.skill.id==='castling'));
  await g.executeAction(0,{type:'skill',skillId:'authorityReversal',cardIds:[],targetIds:[]});
  assert.equal(p.hero.id,'lawgiver');
  assert.ok(!p.getSkills().some(e=>e.skill.id==='authorityReversal'));
  g.changeHealing(1,2);
  g.turn.addAction({type:'spell',sourceSkillId:'test'});
  assert.ok(g.legalSkillActions(0).some(s=>s.skillId==='castling'));
  await g.executeAction(0,{type:'skill',skillId:'castling',cardIds:[],targetIds:[]});
  assert.equal(p.hero.id,'cardinal');
  assert.ok(!p.getSkills().some(e=>e.skill.id==='castling'));
  assert.ok(p.getSkills().some(e=>e.skill.id==='authorityReversal'));
  assert.ok(g.turn.hasExtraActions());
});

test('spell damage updates Elementalist and Adjudicator resources without a skill confirmation', async () => {
  const game=new Game({seed:14,heroIds:['elementalist','adjudicator','sealer','priest','marksman','berserker']}).setup(), actor=game.player(0);
  const target=game.players.find(p=>p.hero.id==='adjudicator');
  assert.ok(target);
  const records=[];
  const opts={sourceId:0,damageType:'spell',overflow:'ai',choose:r=>{records.push(r);return r.defaultValue}};
  const {resolveAsync}=await import('../src/resolution/decisions.js');
  await resolveAsync(game.damageSteps(target.id,1,opts),opts.choose);
  assert.equal(actor.hero.state.elements,1);
  assert.equal(target.hero.state.judgment,1);
  assert.ok(records.every(r=>!['elementAbsorption','judgmentWave'].includes(r.skillId)));
});

test('numeric costs and a teammate payment are visible even if the composite mode is missing in a checkpoint', () => {
  const game=fixture('battleMage'), playerId=4;
  const inspect=(skillId,values)=>encodeEntities({game,playerId,v3:{},request:{type:'numberChoice',playerId,skillId},
    candidates:values}).candidates;
  assert.deepEqual(inspect('trickParadiseCost',['1:2'])[0].numbers,{gem:1,crystal:2});
  const cost=inspect('entropyCost',['0:gem'])[0];
  assert.deepEqual(cost.refs.targets,[2]);
  assert.equal(cost.numbers.gem,1);
  assert.equal(cost.categorical.value,'gem');
});

test('holy cure preserves target order so 2-target allocation maps to the exact chosen beneficiaries', async () => {
  for (const [targetIds, seat5Heal, seat1Heal] of [[[5, 1], 1, 2], [[1, 5], 2, 1]]) {
    const g = fixture('saint');
    await g.beginTurn(0); await g.activateAsync(0, { activationSkill: null });
    g.gainEnergy(0, 'crystal');
    const root = buildDecisionSpace(g, 0, { type: 'action' }, { mode: DECISION_MODE_V3 });
    const firstStep = root.next(root.candidates.find(c => c.skillId === 'holyCure'));
    assert.equal(firstStep.request.stage, 'targets');
    assert.equal(firstStep.candidates.length, 6);
    const teacher = { type: 'skill', skillId: 'holyCure', cardIds: [], targetIds };
    let n = root;
    while (!n.done) {
      assert.ok(n.candidates.length <= 6);
      n = n.next(n.candidates[n.teacherIndex(teacher)]);
    }
    assert.deepEqual(n.value, teacher);
    await g.executeAction(0, n.value, { choose: r => r.skillId === 'holyCure' && r.choices?.some(c => c.value === 1) ? 1 : r.defaultValue });
    assert.equal(g.player(5).healing, seat5Heal);
    assert.equal(g.player(1).healing, seat1Heal);
  }
});

test('Spirit Tide can actually attach a borrowed blessing in a roster without Prayer',async () => {
  const g=fixture('spiritTide');
  await g.beginTurn(0); await g.activateAsync(0,{activationSkill:null});
  const card=[...g.cards.values()].find(c=>c.hasUniqueSkill('speedBlessing'));
  g.moveCard(card.id,{zone:'hand',playerId:0}); g.gainEnergy(0,'crystal');
  const action={type:'skill',skillId:'speedBlessing',cardIds:[card.id],targetIds:[3]};
  let n=buildDecisionSpace(g,0,{type:'action'},{mode:DECISION_MODE_V3});
  while(!n.done) n=n.next(n.candidates[n.teacherIndex(action)]);
  await g.executeAction(0,n.value);
  assert.ok(g.player(3).getStatus('speedBlessing').includes(card));
});

test('a bound hero sees the draw count; fivefold binding is ordinary like weakness', async () => {
  const game = fixture('sealer');
  const player = game.player(1);
  const request = sealerEffects.fivefoldBinding.resolve({game, player}).next().value;
  const value = await resolveDecision(game, player.id, request, input => {
    assert.equal(input.v3.hero, player.hero.id);
    assert.deepEqual(input.v3.ordinary, [true, true]);
    const obs = encodeEntities(input);
    assert.equal(obs.entities[obs.question].numbers.drawCount, 2);
    return input.candidates.indexOf('skip');
  }, {mode: DECISION_MODE_V3});
  assert.equal(value, 'skip');
});

test('a parameter package is one question named by what varies, and a single package executes directly', async () => {
  const { packStage } = await import('./decision-space.mjs');
  const g = fixture('adjudicator'), p = g.player(0);
  p.hero.state.judgment = 3;
  g.gainEnergy(0, 'crystal');
  await g.beginTurn(0);
  await g.activateAsync(0, { activationSkill: null });
  const root = buildDecisionSpace(g, 0, { type: 'action' }, { mode: DECISION_MODE_V3 });
  // Judgment Balance is split at the root; each root executes without a mode question.
  const balance = root.candidates.filter(c => c.skillId === 'judgmentBalance');
  assert.deepEqual(balance.map(c => c.mode).sort(), ['discard', 'refill']);
  for (const choice of balance) {
    const next = root.next(choice);
    assert.ok(next.done);
    assert.equal(next.value.mode, choice.mode);
  }
  // Final Judgment asks only for its target.
  const judgment = root.next(root.candidates.find(c => c.skillId === 'finalJudgment'));
  assert.equal(judgment.request.stage, 'targets');
  assert.ok(judgment.candidates.every(c => c.targetIds.length === 1 && c.cardIds.length === 0));

  const base = { type: 'skill', skillId: 'x' };
  assert.equal(packStage([{ ...base, targetIds: [1] }, { ...base, targetIds: [2] }]), 'targets');
  assert.equal(packStage([{ ...base, cardIds: ['a'], targetIds: [1] }, { ...base, cardIds: ['b'], targetIds: [2] }]), 'costCards+targets');
  assert.equal(packStage([{ ...base, mode: '1', targetIds: [1] }, { ...base, mode: '2', targetIds: [1] }]), 'amount');
  assert.equal(packStage([{ type: 'skill', skillId: 'adventurerParadise', mode: '0:1' }, { type: 'skill', skillId: 'adventurerParadise', mode: '1:0' }]), 'fees');
  // An attack's card list starts with the attack card; the fee is the parameter.
  const attack = (index, fee, targetId) => ({ type: 'play', skillId: 'y', index, targetId, cardIds: [`c${index}`, fee],
    declaration: { fee: { cardId: fee } } });
  assert.equal(packStage([attack(0, 'f', 1), attack(1, 'f', 1)]), 'card');
  assert.equal(packStage([attack(0, 'f', 1), attack(0, 'g', 2)]), 'coveredCards+targets');
});

test('Deception: basic and dark roots, then element and target together, then which cards to give up', async () => {
  const g = fixture('adventurer'), p = g.player(0);
  await g.beginTurn(0);
  await g.activateAsync(0, { activationSkill: null });
  for (const card of [...p.hand]) g.moveCard(card.id, { zone: 'outside' });
  // Two fire pairs and three water cards: several same-element pairs, one water triple.
  const pick = (element, n) => [...g.cards.values()].filter(c => c.category === 'basic' && c.location.zone === 'deck' &&
    c.getTraits({ game: g, playerId: 0 }).elements.length === 1 && c.getTraits({ game: g, playerId: 0 }).elements[0] === element).slice(0, n);
  for (const card of [...pick('fire', 2), ...pick('water', 3)]) g.moveCard(card.id, { zone: 'hand', playerId: 0 });
  const root = buildDecisionSpace(g, 0, { type: 'action' }, { mode: DECISION_MODE_V3 });
  const roots = root.candidates.filter(c => c.skillId === 'deception');
  assert.deepEqual(roots.map(c => c.mode).sort(), ['basic', 'dark']);
  const plan = root.next(roots.find(c => c.mode === 'basic'));
  assert.equal(plan.request.stage, 'element+targets');
  assert.ok(plan.candidates.every(c => c.cardIds === undefined));
  assert.deepEqual([...new Set(plan.candidates.map(c => c.mode))].sort(), ['earth', 'fire', 'thunder', 'water', 'wind']);
  const fee = plan.next(plan.candidates[0]);
  assert.equal(fee.request.stage, 'costCards');
  assert.ok(fee.candidates.length > 1 && fee.candidates.every(c => c.mode === plan.candidates[0].mode && c.cardIds.length === 2));
  const command = fee.next(fee.candidates[0]);
  assert.ok(command.done && command.value.cardIds.length === 2 && command.value.targetIds.length === 1);
  // Dark: three water cards are the only fee, so only the target is asked and the forced 3-card fee auto-skips to leaf.
  const dark = root.next(roots.find(c => c.mode === 'dark'));
  assert.equal(dark.request.stage, 'targets');
  assert.ok(dark.candidates.every(c => {
    const done = dark.next(c);
    return done.done && done.value.mode === 'dark' && done.value.cardIds.length === 3;
  }));
});

test('a fee is asked separately only when it only decides which cards are kept', async () => {
  const { separableFee } = await import('./decision-space.mjs');
  const cmd = (cardIds, targetIds) => ({ type: 'skill', skillId: 'x', cardIds, targetIds });
  // Every two-card fee with every target: separable.
  assert.equal(separableFee([cmd(['a','b'],[1]), cmd(['a','b'],[2]), cmd(['c','d'],[1]), cmd(['c','d'],[2])]).length, 2);
  // The fee size changes the effect (codex X): packed.
  assert.equal(separableFee([cmd(['a','b'],[1]), cmd(['a','b','c'],[1]), cmd(['a','b'],[2]), cmd(['a','b','c'],[2])]), null);
  // A fee restricts the targets: packed.
  assert.equal(separableFee([cmd(['a','b'],[1]), cmd(['a','b'],[2]), cmd(['c','d'],[1])]), null);
  // One fee: nothing to separate.
  assert.equal(separableFee([cmd(['a','b'],[1]), cmd(['a','b'],[2])]), null);
});

test('V3.3 v3CardKey strips irrelevant fates and uniqueSkills while retaining relevant ones', async () => {
  const { v3CardKey } = await import('./decision-space.mjs');
  const plain = new Game({ seed: 17, heroIds: ['sage', 'priest', 'adventurer', 'bard', 'assassin', 'brave'] }).setup();
  // Two fire attacks differing in fate or absent hero's uniqueSkill merge in plain game.
  const fireAttacks = [...plain.cards.values()].filter(c => c.category === 'basic' && c.name === 'fireStrike');
  const firstSkillCard = fireAttacks[0];
  const diffSkillCard = fireAttacks.find(c => JSON.stringify(c.uniqueSkills) !== JSON.stringify(firstSkillCard.uniqueSkills));
  assert.ok(firstSkillCard && diffSkillCard);
  assert.equal(v3CardKey(plain, 0, firstSkillCard), v3CardKey(plain, 0, diffSkillCard));
  // With a fate hero (including newly added lawgiver/primalArcher/trickHolyArcher), fates remain distinct.
  for (const fateHero of ['primalArcher', 'trickHolyArcher', 'lawgiver']) {
    const fg = new Game({ seed: 17, heroIds: ['sage', fateHero, 'priest', 'adventurer', 'bard', 'assassin'] }).setup();
    const a = fireAttacks.find(c => c.fates.includes('S'));
    const b = fireAttacks.find(c => !c.fates.includes('S'));
    assert.ok(a && b);
    assert.notEqual(v3CardKey(fg, 0, fg.cards.get(a.id)), v3CardKey(fg, 0, fg.cards.get(b.id)), fateHero);
  }
  // With swordChild in the game, galeArt/stormArt uniqueSkills stay distinct even before transform.
  const sc = new Game({ seed: 17, heroIds: ['swordChild', 'sage', 'priest', 'adventurer', 'bard', 'assassin'] }).setup();
  const windAttacks = [...sc.cards.values()].filter(c => c.category === 'basic' && c.name === 'windStrike');
  const gale = windAttacks.find(c => c.hasUniqueSkill('galeArt'));
  const plainWind = windAttacks.find(c => !c.hasUniqueSkill('galeArt') && !c.hasUniqueSkill('stormArt'));
  assert.ok(gale && plainWind);
  assert.notEqual(v3CardKey(sc, 0, gale), v3CardKey(sc, 0, plainWind));
});

test('V3.3 routes free multi-card choices autoregressively, deduplicates unordered targets, and splits named attacks', async () => {
  // 1. Guardian Angel angelBlessing: 2-step order-preserving autoregressive targets (<= 6/step) instead of 36.
  const ga = fixture('guardianAngel');
  await ga.beginTurn(0); await ga.activateAsync(0, { activationSkill: null });
  const water = [...ga.cards.values()].find(c => c.category === 'basic' && c.element === 'water' && c.location.zone === 'deck');
  ga.moveCard(water.id, { zone: 'hand', playerId: 0 });
  const gaRoot = buildDecisionSpace(ga, 0, { type: 'action' }, { mode: DECISION_MODE_V3 });
  const gaStep1 = gaRoot.next(gaRoot.candidates.find(c => c.skillId === 'angelBlessing'));
  assert.equal(gaStep1.request.stage, 'targets');
  assert.equal(gaStep1.candidates.length, 6);
  const gaStep2 = gaStep1.next(gaStep1.candidates[2]);
  assert.equal(gaStep2.request.stage, 'targets');
  assert.equal(gaStep2.candidates.length, 6); // complete + 5 remaining
  // Order [2, 1] vs [1, 2] stays preserved.
  for (const order of [[2, 1], [1, 2]]) {
    let cur = gaRoot;
    const cmd = { type: 'skill', skillId: 'angelBlessing', cardIds: [water.id], targetIds: order };
    while (!cur.done) cur = cur.next(cur.candidates[cur.teacherIndex(cmd)]);
    assert.deepEqual(cur.value.targetIds, order);
  }

  // 2. Talisman Master thunderTalisman: 15 unordered target pairs instead of 30 ordered pairs.
  const tm = fixture('talismanMaster');
  await tm.beginTurn(0); await tm.activateAsync(0, { activationSkill: null });
  const thunder = [...tm.cards.values()].find(c => c.category === 'basic' && c.element === 'thunder' && c.location.zone === 'deck');
  for (const c of [...tm.player(0).hand]) tm.moveCard(c.id, { zone: 'outside' });
  tm.moveCard(thunder.id, { zone: 'hand', playerId: 0 });
  const tmRoot = buildDecisionSpace(tm, 0, { type: 'action' }, { mode: DECISION_MODE_V3 });
  const tmTargets = tmRoot.next(tmRoot.candidates.find(c => c.skillId === 'thunderTalisman'));
  assert.equal(tmTargets.request.stage, 'targets');
  assert.equal(tmTargets.candidates.length, 15);
  // Teacher passing reversed order [4, 1] still matches canonical [1, 4].
  assert.ok(tmTargets.teacherIndex({ type: 'skill', skillId: 'thunderTalisman', cardIds: [thunder.id], targetIds: [4, 1] }) >= 0);

  // 3. Templar holyJudgment: structurally split card -> targets -> amount AND root.teacherIndex replays named attacks intact.
  const tp = fixture('templar');
  await tp.beginTurn(0); await tp.activateAsync(0, { activationSkill: null });
  tp.player(0).hero.state.holySeals = 4;
  for (const c of [...tp.player(0).hand]) tp.moveCard(c.id, { zone: 'outside' });
  const atks = ['fire', 'water', 'wind'].map(el => [...tp.cards.values()].find(c => c.type === 'attack' && c.element === el && c.location.zone === 'deck'));
  for (const c of atks) tp.moveCard(c.id, { zone: 'hand', playerId: 0 });
  const tpRoot = buildDecisionSpace(tp, 0, { type: 'action' }, { mode: DECISION_MODE_V3 });
  const tpCard = tpRoot.next(tpRoot.candidates.find(c => c.direction === 'attack' && c.skillId === 'holyJudgment'));
  assert.equal(tpCard.request.stage, 'card');
  assert.equal(tpCard.candidates.length, 3);
  const tpTarget = tpCard.next(tpCard.candidates[0]);
  assert.equal(tpTarget.request.stage, 'targets');
  assert.equal(tpTarget.candidates.length, 3);
  const tpAmount = tpTarget.next(tpTarget.candidates[0]);
  assert.equal(tpAmount.request.stage, 'amount');
  assert.equal(tpAmount.candidates.length, 4);
  // Replay a full named holyJudgment command starting from the root via teacherIndex.
  const wantedJudgment = { type: 'play', skillId: 'holyJudgment', index: 0, cardIds: [atks[0].id], targetId: 1, count: 3 };
  let replay = tpRoot;
  while (!replay.done) replay = replay.next(replay.candidates[replay.teacherIndex(wantedJudgment)]);
  assert.equal(replay.value.declaration?.skillId, 'holyJudgment');
  assert.equal(replay.value.targetId, 1);
  assert.equal(replay.value.count, 3);

  // 4. Elf Archer cross-zone playable cards: hand fire attack vs last blessing fire attack never merge!
  const ea = new Game({ seed: 17, heroIds: ['elfArcher', 'sage', 'priest', 'adventurer', 'bard', 'assassin'] }).setup();
  await ea.beginTurn(0); await ea.activateAsync(0, { activationSkill: null });
  for (const c of [...ea.player(0).hand]) ea.moveCard(c.id, { zone: 'outside' });
  ea.moveCard('c28', { zone: 'hand', playerId: 0 });
  const spell = [...ea.cards.values()].find(c => c.type === 'spell' && c.location.zone === 'deck');
  ea.moveCard(spell.id, { zone: 'hand', playerId: 0 });
  ea.moveCard('c33', { zone: 'hand', playerId: 0 });
  ea.player(0).hero.state.form = 'elfBlessing';
  ea.coverCards(0, [ea.cards.get('c33')], 'blessing');
  const eaRoot = buildDecisionSpace(ea, 0, { type: 'action' }, { mode: DECISION_MODE_V3 });
  const eaPlain = eaRoot.next(eaRoot.candidates.find(c => c.direction === 'attack' && !c.skillId));
  assert.deepEqual(eaPlain.candidates.map(c => c.index), [0, 2]);
  const eaShot = eaRoot.next(eaRoot.candidates.find(c => c.direction === 'attack' && c.skillId === 'elementShot' && c.mode === 'spell'));
  assert.equal(eaShot.request.stage, 'card');
  assert.deepEqual(eaShot.candidates.map(c => c.index), [0, 2]);

  // 5. Adventurer dark Deception with 7 distinct fire cards uses autoregressive costCards (<= 7/step instead of 35).
  const adv = new Game({ seed: 17, heroIds: ['adventurer', 'templar', 'priest', 'sage', 'marksman', 'sealer'] }).setup();
  await adv.beginTurn(0); await adv.activateAsync(0, { activationSkill: null });
  for (const c of [...adv.player(0).hand]) adv.moveCard(c.id, { zone: 'outside' });
  for (const id of ['c28', 'c33', 'c37', 'c41', 'c45', 'c125', 'c126']) adv.moveCard(id, { zone: 'hand', playerId: 0 });
  const advRoot = buildDecisionSpace(adv, 0, { type: 'action' }, { mode: DECISION_MODE_V3 });
  const advDark = advRoot.next(advRoot.candidates.find(c => c.skillId === 'deception' && c.mode === 'dark'));
  assert.equal(advDark.request.stage, 'targets');
  const advCost1 = advDark.next(advDark.candidates[0]);
  assert.equal(advCost1.request.stage, 'costCards');
  assert.ok(advCost1.candidates.length <= 7);

  // 6. Heretic prophecyCards (6 free cards): autoregressive selectCards, <= hand.length candidates/step.
  const hr = fixture('heretic');
  const p = hr.player(0);
  while (p.hand.length < 9) hr.moveCard(hr.deck[0].id, { zone: 'hand', playerId: 0 });
  const propReq = { type: 'cardChoice', playerId: 0, skillId: 'prophecyCards', count: 6, valid: p.hand.map((_, i) => i), cards: p.hand };
  let propNode = buildDecisionSpace(hr, 0, propReq, { mode: DECISION_MODE_V3 });
  assert.equal(propNode.request.stage, 'selectCards');
  assert.ok(propNode.candidates.length <= 9);
  while (!propNode.done) propNode = propNode.next(propNode.candidates[0]);
  assert.equal(propNode.value.length, 6);

  // 7. synthesisOptions: ally trickAdventurer & delinquentGirl both disable automatic gem preservation.
  for (const allyHero of ['trickAdventurer', 'delinquentGirl']) {
    const withAlly = new Game({ seed: 17, heroIds: ['sage', 'berserker', 'marksman', allyHero, 'priest', 'sealer'] }).setup();
    withAlly.addStones('red', 'gem', 2);
    withAlly.addStones('red', 'crystal', 2);
    const redOpts = withAlly.synthesisOptions('red');
    assert.equal(redOpts.automatic, false, allyHero);
    assert.deepEqual(redOpts.choices, [1, 2], allyHero);
  }
  // Without enemy adventurer/trickAdventurer and without ally trickAdventurer/delinquentGirl, auto gem preservation remains.
  const withoutTrick = new Game({ seed: 17, heroIds: ['sage', 'berserker', 'marksman', 'sealer', 'priest', 'adjudicator'] }).setup();
  withoutTrick.addStones('red', 'gem', 2);
  withoutTrick.addStones('red', 'crystal', 2);
  const autoOpts = withoutTrick.synthesisOptions('red');
  assert.equal(autoOpts.automatic, true);
  assert.deepEqual(autoOpts.choices, [1]);

  // 8. V2 isolation: adding primalArcher to V3 FATE_HEROES does not alter hierarchical-v2 cardKey merging.
  const { DECISION_MODE_V2 } = await import('./decision-space.mjs');
  const v2Game = new Game({ seed: 17, heroIds: ['sage', 'primalArcher', 'priest', 'adventurer', 'bard', 'assassin'] }).setup();
  for (const c of [...v2Game.player(0).hand]) v2Game.moveCard(c.id, { zone: 'outside' });
  v2Game.moveCard('c28', { zone: 'hand', playerId: 0 });
  v2Game.moveCard('c33', { zone: 'hand', playerId: 0 });
  const v2Discard = buildDecisionSpace(v2Game, 0, { type: 'cardChoice', playerId: 0, valid: [0, 1], count: 1 }, { mode: DECISION_MODE_V2 });
  assert.equal(v2Discard.candidates.length, 1);
});

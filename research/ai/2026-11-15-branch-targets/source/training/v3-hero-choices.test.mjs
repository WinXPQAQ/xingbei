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

test('conditional costs and response cards retain matching concrete fees and do not repeat equal cards', () => {
  const hand=[{key:'wind'},{key:'fire'},{key:'wind'}];
  const g={player:()=>({hand})}, key=c=>c.key;
  const req={type:'cardChoice',skillId:'probe',valid:[0,1,2],count:2,optional:true};
  assert.deepEqual(v3ReactionCardSets(g,0,req,key),[null,[0,1],[0,2]]);
  const filtered={...req,validSets:[[1,2]]};
  assert.deepEqual(v3ReactionCardSets(g,0,filtered,key),[null,[1,2]]);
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

test('the wide ordered three-target holy cure is selectable through the real V3 action root', async () => {
  const g=fixture('saint');
  await g.beginTurn(0); await g.activateAsync(0,{activationSkill:null});
  g.gainEnergy(0,'crystal');
  const root=buildDecisionSpace(g,0,{type:'action'},{mode:DECISION_MODE_V3});
  for (const targetIds of [[3],[1,5],[4,2,0]]) {
    const expected={type:'skill',skillId:'holyCure',cardIds:[],targetIds};
    let n=root;
    while(!n.done) n=n.next(n.candidates[n.teacherIndex(expected)]);
    assert.deepEqual(n.value,expected);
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
  // Dark: three water cards are the only fee, so only the target is asked.
  const dark = root.next(roots.find(c => c.mode === 'dark'));
  assert.equal(dark.request.stage, 'targets');
  assert.ok(dark.candidates.every(c => c.mode === 'dark' && c.cardIds.length === 3));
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

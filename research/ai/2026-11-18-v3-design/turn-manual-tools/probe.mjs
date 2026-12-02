// One encoded input per identity plus skill metadata, from the fixed fixtures of
// the V3 rule tests. Usage: node probe.mjs <source-dir> > probe.json
// Fixture and prepareCosts are copied from training/v3-hero-choices.test.mjs.
import { pathToFileURL } from 'node:url';
const src = pathToFileURL(process.argv[2].replace(/\/?$/, '/'));
const imp = p => import(new URL(p, src));
const [{ Game }, { HERO_DEFINITIONS }, { buildDecisionSpace, DECISION_MODE_V3 }, { encodeEntities }] = await Promise.all([
  imp('src/engine.js'), imp('src/hero.js'), imp('training/decision-space.mjs'), imp('training/entity/observation.mjs')]);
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

const info = {};
const names = {};
const label = v => v.direction + (v.skillId ? '/' + v.skillId : '') + (v.mode != null ? '=' + v.mode : '');
for (const [id, definition] of Object.entries(HERO_DEFINITIONS)) {
  const hero = fixture(id).player(0);
  for (const { skill } of hero.getSkills()) names[skill.id] ??= skill.name;
  const obj = info[id] = { name: definition.name, starting: definition.startingHero !== false, sample: null, specTypes: {},
    skills: hero.getSkills().map(({ skill: s }) => ({ id: s.id, name: s.name, action: !!s.action, timings: s.timings || [] })) };
  for (const seed of [17, 391, 927, 1171, 1261, 1279]) {
    const g = fixture(id, seed); await g.beginTurn(0);
    if (!g.turn.needsAction()) continue;
    const p = g.player(0);
    if (seed !== 1171) await g.activateAsync(0);
    if (seed >= 1171) prepareCosts(g, p, seed);
    g.gainEnergy(0, 'gem', 2); g.gainEnergy(0, 'crystal');
    for (const entry of g.legalSkillActions(0)) obj.specTypes[entry.skillId] ??= entry.spec.type;
    const n = buildDecisionSpace(g, 0, { type: 'action' }, { mode: DECISION_MODE_V3 });
    if (n.done) continue;
    const encode = node => encodeEntities({ game: g, playerId: 0, request: node.request, candidates: node.candidates, summaries: node.summaries });
    for (const [i, opt] of n.candidates.entries()) {
      const sub = n.next(opt);
      const packed = !sub.done && sub.request.stage !== 'direction' && sub.candidates.length > 1;
      const score = (opt.skillId ? 20 : 0) + (packed ? 8 : 0) + (seed === 1171 ? 1 : 0);
      if (obj.sample && obj.sample.score >= score) continue;
      const cur = packed ? sub : n, idx = packed ? 0 : i, a = encode(cur).candidates[idx];
      obj.sample = { score, seed, stage: cur.request.stage, opt: label(opt), n: cur.candidates.length, idx,
        cat: Object.fromEntries(Object.entries(a.categorical).filter(([, v]) => v != null)),
        num: Object.fromEntries(Object.entries(a.numbers).filter(([, v]) => v !== 0)),
        ref: Object.fromEntries(Object.entries(a.refs).filter(([k, v]) => ['cards', 'targets', 'skill'].includes(k) && v?.length)) };
    }
  }
}
console.log(JSON.stringify({ heroes: info, names }));

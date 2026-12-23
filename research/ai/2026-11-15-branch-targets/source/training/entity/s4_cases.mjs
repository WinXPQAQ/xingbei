import { privilegedState } from './belief.mjs';

import { Game } from '../../src/engine.js';
import { createEntityEncoder } from '../entity/observation.mjs';
import { resolveDecision } from '../decision-runner.mjs';
import { DECISION_MODE_V3 } from '../decision-space.mjs';

async function makeCase(name, opts) {
  const seat = opts.seat ?? 0;
  const heroIds = opts.heroIds || ['berserker', 'windSwordmaster', 'marksman', 'sealer', 'guardianAngel', 'priest'];
  const game = new Game({ seed: opts.seed || 42, heroIds, start: seat, heroRules: true, ruleVariant: 'standard' }).setup();
  game.teams.red.morale = opts.redMorale;
  game.teams.blue.morale = opts.blueMorale;
  game.teams.red.cups = opts.redCups ?? 2;
  game.teams.blue.cups = opts.blueCups ?? 2;
  game.teams.red.achievements = opts.redAch || ['gem', 'gem', 'crystal'];
  game.teams.blue.achievements = opts.blueAch || ['gem', 'gem', 'crystal'];

  const p0 = game.players[seat];
  if (name === 'positive-sage-2g0c-201' && process.argv.includes('--sensitivity')) {
    const [n, morale] = process.argv.slice(-2).map(Number);
    p0.energy.gem += n;
    game.teams.red.achievements.splice(0, n);
    game.teams.blue.morale = morale;
  }
  while (p0.hand.length > 0) game.moveCard(p0.hand[0].id, { zone: 'deck' });
  const want = opts.handTypes || ['attack:fire', 'attack:water', 'spell:magic'];
  for (const spec of want) {
    const [k, el] = spec.split(':');
    const c = game.deck.find(x => (k === 'attack' ? x.type === 'attack' && x.element === el : x.type === 'spell'));
    if (c) game.moveCard(c.id, { zone: 'hand', playerId: p0.id });
  }
  const p1 = game.players[1];
  while (p1.hand.length > 3) game.moveCard(p1.hand[p1.hand.length - 1].id, { zone: 'deck' });
  while (p1.hand.length < 3 && game.deck.length > 0) game.moveCard(game.deck[0].id, { zone: 'hand', playerId: p1.id });

  game.current = seat;
  const snap = JSON.parse(JSON.stringify({
    players: game.players.map(p => p.toJSON()),
    cards: [...game.cards.values()].map(c => c.toJSON()),
    deck: game.deck.map(c => c.id),
    discard: game.discard.map(c => c.id),
    field: game.field.map(c => c.id),
    outside: game.outside.map(c => c.id),
    current: game.current,
    winner: game.winner,
    teams: game.teams,
    turn: game.turn.state,
    extraTurns: game.turn.extraTurns ?? [],
    followupTurns: game.turn.followupTurns ?? [],
    resumePlayerId: game.turn.resumePlayerId ?? null,
    publicHistory: game.publicHistory,
  }));

  for (const _ of game.turn.start(seat)) {}
  const req = { type: 'action', playerId: seat };
  const enc = createEntityEncoder({ tacticalV34: true, cardCountV36: true, tacticalV38: process.argv.includes('--v38'), refineV41: process.argv.includes('--v41') });
  const prefix = [];
  let captured = null;
  await resolveDecision(game, seat, req, (ctx) => {
    if (opts.fees && ctx.request.stage === 'direction') {
      const index = ctx.candidates.findIndex(c=>c.direction==='refine');
      if (index<0) throw Error(name);
      prefix.push({playerId:seat,type:'action',stage:'direction',index});
      return index;
    }
    if (!captured) {
      const obs = enc(ctx);
      obs.v3 = ctx.v3;
      captured = {
        stage: ctx.request.stage ?? null,
        candLabels: ctx.candidates.map(c => c.stones ? c.stones.gem+"g"+c.stones.crystal+"c" : c.direction || c.type || c.key || JSON.stringify(c)),
        observation: obs, privileged: privilegedState(game, seat),
      };
    }
    return 0;
  }, { hierarchical: true, mode: DECISION_MODE_V3 });

  if (opts.fees && captured.stage !== 'fees') throw Error(name);
  if (opts.handTypes && opts.suite && captured.candLabels.some(k=>['synthesize','purchase'].includes(k))) throw Error(name);
  if (!process.argv.includes('--sensitivity') && opts.suite && !opts.fees && !captured.candLabels.includes('refine')) throw Error(name);
  return {
    suite: opts.suite ?? 'A', name,
    expectNotSynth: opts.expectNotSynth,
    expectSynth: opts.expectSynth,
    candLabels: captured.candLabels,
    observation: captured.observation,
    privileged: captured.privileged,
    searchContext: {
      canSearch: true,
      seat,
      requestType: 'action',
      stage: captured.stage,
      prefix,
      snapshot: snap,
      startConfig: { seed: opts.seed || 42, heroIds, start: seat, heroRules: true, ruleVariant: 'standard' },
    },
  };
}

const cases = [
  await makeCase('close1_redM1_blue3h3s', { seed: 101, redMorale: 1, blueMorale: 10, handTypes: ['attack:fire', 'attack:wind', 'attack:water'], expectNotSynth: true }),
  await makeCase('close2_redM1_blue3h3s_dark', { seed: 102, redMorale: 1, blueMorale: 8, handTypes: ['attack:dark', 'attack:fire', 'spell:magic'], expectNotSynth: true }),
  await makeCase('close3_dark_vs_priest_blindspot', { seed: 103, redMorale: 1, blueMorale: 8, heroIds: ['berserker', 'windSwordmaster', 'priest', 'sealer', 'guardianAngel', 'marksman'], handTypes: ['attack:dark', 'spell:magic', 'spell:light'], expectNotSynth: true }),
  await makeCase('win_redM1_blueM1_synth_kills', { seed: 104, redMorale: 1, blueMorale: 1, handTypes: ['attack:fire', 'attack:wind', 'spell:magic'], expectSynth: true }),
  await makeCase('win_redM1_redC4_synth_5th_cup', { seed: 105, redMorale: 1, blueMorale: 10, redCups: 4, handTypes: ['attack:fire', 'attack:wind', 'spell:magic'], expectSynth: true }),
];
if (!process.argv.includes('--only-a')) {
  async function add(hero,g,c,seed,suite,sloth=false) {
    const heroIds = [hero,'windSwordmaster','marksman','sealer','guardianAngel','priest'];
    if (sloth) { heroIds[0]='slothGirl'; heroIds[3]=hero; }
    cases.push(await makeCase([suite,hero,g+'g'+c+'c',seed].join('-'),{
      handTypes: suite==='fees' || process.argv.includes('--three-card') ? undefined :
        (seed===201 ? ['attack:fire','attack:water','spell:magic','attack:wind']
                    : ['attack:dark','attack:fire','spell:magic','attack:wind','attack:water']),
      heroIds,seed,suite,fees:suite==='fees',seat:sloth?3:0,redMorale:10,blueMorale:10,
      redAch:[...Array(g).fill('gem'),...Array(c).fill('crystal')],
    }));
  }
  for (const hero of ['sage','berserker','magicalGirl'])
    for (const c of [5,3]) for (const seed of [201,202]) await add(hero,0,c,seed,'negative');
  if (process.argv.includes('--extra-negative')) {
    for (const hero of ['sage','berserker','magicalGirl'])
      for (const seed of [203,204]) await add(hero,0,5,seed,'extra');
  }
  for (const hero of ['sage','berserker']) await add(hero,2,0,201,'positive');
  await add('sage',1,1,201,'fees');
  await add('sage',0,5,201,'fees',true);
}
console.log(JSON.stringify(cases));

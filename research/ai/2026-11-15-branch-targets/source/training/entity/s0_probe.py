import json, subprocess, sys, time
from pathlib import Path

src = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(src.parents[3] / 'xingbei-cli/tools'))
import serve_v36_local as srv



js = r"""
import { Game } from './src/engine.js';
import { createEntityEncoder } from './training/entity/observation.mjs';
import { resolveDecision } from './training/decision-runner.mjs';
import { DECISION_MODE_V3 } from './training/decision-space.mjs';

async function makeCase(name, opts) {
  const heroIds = opts.heroIds || ['berserker', 'windSwordmaster', 'marksman', 'sealer', 'guardianAngel', 'priest'];
  const game = new Game({ seed: opts.seed || 42, heroIds, start: 0, heroRules: true, ruleVariant: 'standard' }).setup();
  game.teams.red.morale = opts.redMorale;
  game.teams.blue.morale = opts.blueMorale;
  game.teams.red.cups = opts.redCups ?? 2;
  game.teams.blue.cups = opts.blueCups ?? 2;
  game.teams.red.achievements = opts.redAch || ['gem', 'gem', 'crystal'];
  game.teams.blue.achievements = opts.blueAch || ['gem', 'gem', 'crystal'];

  const p0 = game.players[0];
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

  game.current = 0;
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

  for (const _ of game.turn.start(0)) {}
  const req = { type: 'action', playerId: 0 };
  const enc = createEntityEncoder({ tacticalV34: true, cardCountV36: true, tacticalV38: false });
  let captured = null;
  await resolveDecision(game, 0, req, (ctx) => {
    if (!captured) {
      const obs = enc(ctx);
      obs.v3 = ctx.v3;
      captured = {
        stage: ctx.request.stage ?? null,
        candLabels: ctx.candidates.map(c => c.direction || c.type || c.key || JSON.stringify(c)),
        observation: obs,
      };
    }
    return 0;
  }, { hierarchical: true, mode: DECISION_MODE_V3 });

  return {
    name,
    expectNotSynth: opts.expectNotSynth,
    expectSynth: opts.expectSynth,
    candLabels: captured.candLabels,
    observation: captured.observation,
    searchContext: {
      canSearch: true,
      seat: 0,
      requestType: 'action',
      stage: captured.stage,
      prefix: [],
      snapshot: snap,
      startConfig: { seed: opts.seed || 42, heroIds, start: 0, heroRules: true, ruleVariant: 'standard' },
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
console.log(JSON.stringify(cases));
"""
p = subprocess.run(['node', '--input-type=module', '-e', js], cwd=str(src), capture_output=True, text=True)
if p.returncode != 0:
    print('NODE ERR:', p.stderr)
    sys.exit(1)
cases = json.loads(p.stdout)

for tag, ckpt in ([(Path(f).stem, Path(f)) for f in sys.argv[1:]] or [
    ('V3.9-Student-256x4', Path('/Users/winxp/codex_doc/xingbei-ai/models/v9-student-256x4-72h.pt')),
    ('V4.0-640x8', Path('/Users/winxp/codex_doc/xingbei-ai/v40-sync/champion.pt')),
]):
    print(f'=== {tag} ===', flush=True)
    engine = srv.V36SearchEngine(ckpt, src, mode='deep', workers=16, threads=4, batch_wait_ms=2, label=tag)
    fast_times, deep_times, passed = [], [], 0
    for c in cases:
        t0 = time.perf_counter()
        res_fast = engine.choose(0, c['observation'], search_ctx=None, requested_mode='fast')
        fast_ms = (time.perf_counter() - t0) * 1000
        fast_times.append(fast_ms)

        t1 = time.perf_counter()
        res_deep = engine.choose(0, c['observation'], search_ctx=c['searchContext'], requested_mode='deep')
        deep_ms = (time.perf_counter() - t1) * 1000
        deep_times.append(deep_ms)

        lbl_fast = c['candLabels'][res_fast['choice']]
        lbl_deep = c['candLabels'][res_deep['choice']]
        ok = True
        if c.get('expectNotSynth'):
            ok = ('synthesize' not in lbl_deep.lower())
        if c.get('expectSynth'):
            ok = ('synthesize' in lbl_deep.lower())
        passed += int(ok)
        print(f"  {c['name']}: cands={c['candLabels']} | fast={lbl_fast} ({fast_ms:.1f}ms) | deep={lbl_deep} ({deep_ms:.0f}ms, searched={res_deep.get('searched')}, ov={res_deep.get('overridden')}, means={res_deep.get('means')}) -> {'PASS' if ok else 'FAIL'}", flush=True)
    print(f'  SUMMARY {tag}: {passed}/{len(cases)} PASS | warm_fast_avg={sum(fast_times[1:])/4:.1f}ms | deep_avg={sum(deep_times)/len(deep_times):.0f}ms', flush=True)
    engine.close()

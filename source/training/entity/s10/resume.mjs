import {trackRetention} from './retention.mjs';
import {markActivations} from './forfeits.mjs';
// Local-only continuations. Replay the verified prefix *up to* a decision.
// The caller controls every subsequent decision, including the first one.
import {isDeepStrictEqual as equal} from 'node:util';
import {resolveAsync} from '../../../src/resolution/decisions.js';
import {decisionPlayer} from '../../candidates.mjs';
import {PublicFaceMemory} from '../../public-hand-memory.mjs';
import {executeV3Activation, v3ActivationMenu} from '../../v3-activation.mjs';
import {attackExecutionOptions} from '../../v3-attacks.mjs';
import {restoreSnapshot} from '../snapshot.mjs';

function check(ok, code) {
  if (!ok) throw new Error('resume/' + code);
}

// A replay position must match the exact menu, not just the same hero and skill.
function checkRequest(expected, seat, req) {
  const r = expected.request;
  check(seat === expected.seat, 'seat');
  for (const key of ['type', 'skillId', 'purpose', 'optional', 'count', 'counts', 'validSets',
    'required', 'recipientId', 'chainDepth', 'canCounter', 'canHolyLight', 'isCounter']) {
    check(equal(req[key] ?? null, r[key] ?? null), 'request-' + key);
  }
  check(equal(req.choices?.map(c => c.value), r.choices?.map(c => c.value)), 'choices');
  for (const key of ['cards', 'revealedCards', 'counterTargets'])
    check(equal(req[key]?.map(c => c.id), r[key]?.map(c => c.id)), 'request-' + key);
  if (req.type === 'response') {
    const valid = a => a.valid.map(v => [v.index, v.card.id, !!v.asAttack]);
    check(equal(valid(req), valid(r)), 'responses');
  }
}

function checkState(game, s) {
  check(game.current === s.current && game.winner === s.winner, 'turn');
  const plain = object => JSON.parse(JSON.stringify(object));
  check(equal(game.teams, s.teams), 'teams');
  check(equal(plain(game.turn.state), s.turn), 'phase');
  check(equal(plain(game.turn.extraTurns), s.extraTurns ?? []), 'extra-turns');
  check(equal(plain(game.turn.followupTurns), s.followupTurns ?? []), 'followup-turns');
  check((game.turn.resumePlayerId ?? null) === (s.resumePlayerId ?? null), 'resume-turn');
  for (const p of game.players) {
    const expected = s.players[p.id];
    for (const key of ['handLimit', 'energy', 'healing']) check(equal(p[key], expected[key]), key);
    check(p.hero.id === expected.hero.id, 'hero');
    check(equal(plain(p.hero.state), expected.hero.state), 'hero-state');
    for (const key of ['hand', 'covered', 'statuses'])
      check(equal(p[key].map(c => c.id), expected[key].map(c => c.id)), key);
  }
  for (const key of ['field', 'deck', 'discard', 'outside'])
    check(equal(game[key].map(c => c.id), s[key]), key+'-'+game[key].length+'-'+s[key].length+'-'+game[key].findIndex((c,i)=>c.id!==s[key][i]));
}

// turns includes the partially played root turn. onTurn fires at the sampled
// root (n=0) and before each subsequent beginTurn. No snapshot or trace logging.
export async function resume(task, {decide, sample, turns, onTurn, onInvalidated, onRestore, restore=restoreSnapshot, validated=false}) {
  check(Number.isInteger(turns) && turns > 0, 'turn-limit');
  const {entry, cfg, pre, state} = task;
  const tick = onRestore && performance.now();
  const game = task.live ?? restore(cfg, entry?.state ?? pre ?? state, {validated});
  if (!task.live) {
    // Direct roots restore hero state but not transient card references.
    // Rebind only the active, public field card, also on reused scratch games.
    for (const p of game.players) if (p.hero.id === 'chronicler') {
      const id = p.hero.state.castingCardId;
      p.hero.revealedCards = id ? game.field.filter(c => c.id === id) : [];
    }
    markActivations(game);
    trackRetention(game);
  }
  if (entry?.rng) game.random=entry.rng.clone();
  // Restoring cards in registry order can invert equal-priority triggers.
  for(const id of entry?.triggerOrder??[])game.triggers.registerCard(game.cards.get(id));
  if (onRestore) onRestore(performance.now()-tick);
  if (pre && !validated) check(v3ActivationMenu(game, task.seat).direct, 'activation-window');
  let step = 0, started = !!task.live, decisions = 0;
  const options = {overflow:'defer', choose:ask, chooseTarget:ask, chooseResponse:ask, resolveOverflow:ask};

  async function ask(request) {
    const seat = decisionPlayer(request);
    let choice;
    if (!started && step < (entry?.prefix.length ?? 0)) {
      const expected = entry.prefix[step++];
      if (!validated) checkRequest(expected, seat, request);
      choice = structuredClone(expected.choice);
    } else {
      if (!started) {
        if (!validated) checkRequest(task, seat, request);
        if (entry && !validated) checkState(game, state);
        // Match the empty historical face memory used in the Layer 0 audit.
        game.publicFaceMemory = new PublicFaceMemory();
        check(!sample(game, seat, request)?.then, 'async-sampling');
        started = true;
        onTurn?.(game, 0);
      }
      check(++decisions <= 10000, 'decision-limit');
      choice = await decide(game, seat, request);
    }
    if (request.type === 'overflow' && !request.resolveInternally)
      return game.resolveOverflowWithDecisions(seat, choice, options);
    return choice;
  }

  if (entry && !entry.begin) {
    check(['executeAction','attackWithDecisions'].includes(entry.name), 'command');
    await game[entry.name](...structuredClone(entry.args), options);
    check(started, 'missed-root');
  }
  for (let n = 0; n < turns; n++) {
    const id = game.current;
    if (n > 0 || entry?.begin || task.live) {
      if(started)onTurn?.(game, n);
      await game.beginTurn(id, {...options, chooseWeakness:ask}, options);
    }
    while (game.turn.needsAction()) {
      if (started || entry?.begin) await resolveAsync(game.restoreRandomInability(id, options), ask);
      if (game.winner) break;
      const action = await ask({type:'action', playerId:id});
      if (action.type === 'pass') game.skipExtraActions(id);
      else if (action.type === 'activate') await executeV3Activation(game, id, action, options);
      else {
        const ordinary = action.type === 'play' ||
          (action.type === 'skill' && game.skillActionSpec(id, action)?.type !== 'special');
        if (ordinary && game.turn.state && !game.turn.state.activationDone)
          await game.activateAsync(id, {...options, intent:action, activationSkill:null});
        try {
          await game.executeAction(id, action, attackExecutionOptions(game, id, action, options));
        } catch (error) {
          if (!error?.actionInvalidated || !onInvalidated) throw error;
          onInvalidated(game, id);
        }
      }
      if (!validated) game.assertCardLocations();
      check(game.winner || !game.players.some(p => p.pendingOverflow), 'overflow');
    }
    await game.endTurnWithDecisions(options);
    check(started, 'missed-action');
    if (!validated) game.assertCardLocations();
    if (game.winner) break;
  }
  return game;
}

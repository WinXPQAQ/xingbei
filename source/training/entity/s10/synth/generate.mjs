// Same game driver and Macro V3 as worker.mjs. The two encoders see one
// decision, but only the unmodified actor vocabulary goes to inference.
import { createInterface } from 'node:readline';
import { driveGame } from '../../../driver.mjs';
import { DECISION_MODE_V3 } from '../../../decision-space.mjs';
import { roster } from '../../rosters.mjs';
import { macro, counters } from '../../macro-solvers.mjs';
import { selectEntityDecision } from '../../decisions.mjs';
import { createWireEncoder } from '../../wire.mjs';
import { encodeTensorWire } from '../../binary-wire.mjs';
import * as obs from '../../observation.mjs';

function encoder(symbols) {
  const encode = obs.createEntityEncoder({
    borrowTokens: true,
    tacticalV34: symbols.includes(obs.TACTICAL_V34_SENTINEL),
    cardCountV36: symbols.includes(obs.CARD_COUNT_V36_SENTINEL),
    tacticalV38: symbols.includes(obs.TACTICAL_V38_SENTINEL),
    refineV41: symbols.includes(obs.REFINE_V41_SENTINEL),
    obsV40: symbols.includes(obs.OBS_V40_SENTINEL),
    historyV40: symbols.includes(obs.HISTORY_V40_SENTINEL),
    keepLegacyHistory32: symbols.includes(obs.HISTORY_V40_LEGACY_SENTINEL),
    cleanUnansweredMissing: symbols.includes(obs.CLEAN_MISSING_V40_SENTINEL),
    teamCoordV42: symbols.includes(obs.TEAM_COORD_V42_SENTINEL),
  });
  const pack = createWireEncoder(symbols, { borrowTokens: true, delta: false });
  return input => encodeTensorWire(pack(encode(input)));
}

const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const next = async () => {
  const { value, done } = await lines.next();
  if (done) throw Error('unexpected EOF');
  return JSON.parse(value);
};
const send = msg => process.stdout.write(JSON.stringify(msg) + '\n');
const encode = Object.fromEntries(Object.entries(await next()).map(([k, symbols]) => [k, encoder(symbols)]));
const seats = [0, 1, 2, 3, 4, 5];
// Overkill can drive engine totals below zero. Lost morale is capped at
// the remaining resource, so six-turn deltas stay in [-30, 30].
const net = teams => Math.max(0, teams.red.morale) - Math.max(0, teams.blue.morale);
for (;;) {
  const job = await next();
  if (job === null) break;
  const { seed, start, red, blue, rosterIndex } = job;
  const macroStats = counters(), before = [];
  let step = 0;
  const query = async input => {
    const { game, turn, playerId: seat, v3, candidates, request } = input;
    if (!v3 || v3.hero !== game.player(seat).hero.id) throw Error('V3 route mismatch');
    const team = game.player(seat).team;
    const actor = team === 'red' ? red : blue;
    const policy = encode[actor](input), sample = encode.train(input);
    const direction = request.stage === 'direction';
    const header = {
      step: ++step, seat, team, turn, actor, score: net(game.teams), v3, direction,
      targets: request.stage === 'targets' || request.type === 'playerChoice',
      options: direction ? candidates.map(c => c.direction) : null,
      policy: policy.observation, sample: sample.observation,
      lengths: [policy.body.length, sample.body.length]
    };
    send(header);
    process.stdout.write(policy.body);
    process.stdout.write(sample.body);
    const reply = await next();
    if (reply.step !== step || !Number.isInteger(reply.choice) || reply.choice < 0 ||
        reply.choice >= candidates.length) throw Error('stale or illegal choice');
    return reply.choice;
  };
  const result = await driveGame({
    seed, start, heroIds: roster(rosterIndex), decisionMode: DECISION_MODE_V3,
    seatDecisionModes: seats.map(() => DECISION_MODE_V3), ruleVariant: 'standard',
    enablePublicFaceMemory: true, ySeats: seats,
  }, input => {
    const choice = macro(input, macroStats);
    if (choice !== null) return choice;
    if (input.candidates.length === 1) return 0;
    return selectEntityDecision(input, query);
  }, null, game => before.push(net(game.teams)));
  const { terminated, truncated, inabilityForfeits, publicBehavior, turns, winner } = result;
  if (!terminated || truncated || inabilityForfeits.length || macroStats.fallback || before.length !== turns)
    throw Error('incomplete, fallback, or forfeited synthetic game ' + seed);
  const teams = Object.fromEntries(Object.entries(publicBehavior.teams).map(([key, val]) => [key, val.end]));
  const cups = teams[winner].cups >= 5;
  if (!cups && teams[winner === 'red' ? 'blue' : 'red'].morale > 0) throw Error('unknown terminal cause');
  before.push(net(teams));
  send({ done: true, seed, turns, winner, cups, before, steps: step, macros: macroStats.steps });
}

// Paired comparison of a focal hero only; the same five rule policies play
// both arms. Output one record per seed so interrupted runs remain auditable.
import { driveGame } from '../driver.mjs';
import { teacherIndex } from '../teacher.mjs';
import { focalRoster, ALL_HERO_IDS } from '../entity/rosters.mjs';
import { AI_POLICY_VERSION } from '../../src/ai.js';

const [hero, countArg, seedArg] = process.argv.slice(2);
const count = Number(countArg), seed = Number(seedArg);
if (!ALL_HERO_IDS.includes(hero) || !Number.isSafeInteger(count) || count < 1 || !Number.isSafeInteger(seed))
  throw new Error('Usage: node training/handwritten/compare.mjs HERO GAMES FIRST_SEED');
for (let i = 0; i < count; i++) {
  const seat = i % 6, heroIds = focalRoster(i, hero);
  const config = { seed:seed+i, start:(i+Math.floor(i/6))%6, heroIds, decisionMode:'hierarchical-v3' };
  const outcomes = [];
  for (const teacher of [AI_POLICY_VERSION,'handwritten-v3']) {
    let focalDecisions = 0;
    const result = await driveGame(config, input => {
      const focal = input.playerId === seat && input.v3.hero === hero;
      if (focal && input.candidates.length > 1) focalDecisions++;
      return teacherIndex(input, focal ? teacher : AI_POLICY_VERSION);
    });
    if (!result.terminated) throw new Error('Truncated game at seed '+config.seed);
    outcomes.push({won:result.rewards[seat] === 1, focalDecisions, forfeits:result.inabilityForfeits.length});
  }
  console.log(JSON.stringify({seed:config.seed, heroIds, seat, start:config.start, baseline:outcomes[0], handwritten:outcomes[1]}));
}

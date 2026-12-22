import { AI_POLICY_VERSION } from '../../src/ai.js';
import { heroFields } from './hero-state.mjs';
import { createHero, HERO_DEFINITIONS } from '../../src/hero.js';
export const ALL_HERO_IDS = Object.keys(HERO_DEFINITIONS).sort();
export const EXCLUDED_TRAINING_HERO_IDS = ['magicArcherEX', ...ALL_HERO_IDS.filter(id=>HERO_DEFINITIONS[id].startingHero === false)];
export const HERO_IDS = ALL_HERO_IDS.filter(id=>!EXCLUDED_TRAINING_HERO_IDS.includes(id));
// A stride coprime to the roster size gives every starting hero every seat
// once per cycle, even when the roster size shares factors with six seats.
const gcd = (a,b) => b ? gcd(b,a%b) : a;
let stride = 6;
while (gcd(stride,HERO_IDS.length)!==1) stride++;
export function roster(index) {
  const epoch = Math.floor(index / HERO_IDS.length), offset=(index%HERO_IDS.length)*stride;
  let state = (71103 + epoch) >>> 0;
  const ids = [...HERO_IDS];
  for (let i = ids.length-1; i > 0; i--) {
    state = (Math.imul(state, 1664525)+1013904223) >>> 0;
    const j = state % (i+1); [ids[i],ids[j]] = [ids[j],ids[i]];
  }
  return Array.from({length:6},(_,seat)=>ids[(offset+seat)%ids.length]);
}
// Focal evaluation and demonstration games rotate the same seat convention.
export function focalRoster(index, hero) {
  if (!ALL_HERO_IDS.includes(hero)) throw new Error('Unknown focal hero: ' + hero);
  const ids = roster(index), seat = index % 6;
  const startingHero = hero === 'lawgiver' ? 'cardinal' : hero;
  const existing = ids.indexOf(startingHero);
  if (existing >= 0) ids[existing] = ids[seat];
  ids[seat] = startingHero;
  return ids;
}
if (process.argv[1]?.endsWith('rosters.mjs')) console.log(JSON.stringify({ heroes:HERO_IDS, ruleTeacher:AI_POLICY_VERSION, registeredHeroes:ALL_HERO_IDS, excludedTrainingHeroes:EXCLUDED_TRAINING_HERO_IDS, vocabularySymbols:[...new Set(ALL_HERO_IDS.flatMap(id=>[`hero=${id}`, ...createHero(id).getSkills().map(skill=>`skill=${skill.id}`), ...Object.keys(heroFields[id]).map(field=>`field=${field}`)]))], rosters:Array.from({length:2400},(_,i)=>roster(i)) }));

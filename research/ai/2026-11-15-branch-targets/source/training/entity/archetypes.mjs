import fs from 'node:fs';
import { HERO_IDS } from './rosters.mjs';

const DATA = JSON.parse(fs.readFileSync(new URL('./archetypes.json', import.meta.url), 'utf8'));
export const ARCHETYPES = DATA.archetypes;
export const TEAM_TEMPLATES = DATA.team_templates;
export const MATCHUP_PAIRS = DATA.matchup_pairs;

// Seat teams: 0=red, 1=blue, 2=blue, 3=red, 4=red, 5=blue
const RED_SEATS = [0, 3, 4];
const BLUE_SEATS = [1, 2, 5];

function makeRng(seed) {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function pickFrom(pool, used, rng) {
  const avail = pool.filter(h => !used.has(h));
  const src = avail.length ? avail : HERO_IDS.filter(h => !used.has(h));
  const choice = src[Math.floor(rng() * src.length)];
  used.add(choice);
  return choice;
}

export function synergyRoster(index) {
  const rng = makeRng(20261204 + index * 2654435761);
  const [aIdx, bIdx] = MATCHUP_PAIRS[index % MATCHUP_PAIRS.length];
  const flip = Math.floor(index / MATCHUP_PAIRS.length) % 2 === 1;
  const redTpl = TEAM_TEMPLATES[flip ? bIdx : aIdx];
  const blueTpl = TEAM_TEMPLATES[flip ? aIdx : bIdx];
  const used = new Set();
  const heroes = new Array(6);
  for (let i = 0; i < 3; i++) {
    heroes[RED_SEATS[i]] = pickFrom(ARCHETYPES[redTpl[i]], used, rng);
  }
  for (let i = 0; i < 3; i++) {
    heroes[BLUE_SEATS[i]] = pickFrom(ARCHETYPES[blueTpl[i]], used, rng);
  }
  return heroes;
}

// Pure mode/draft logic (DOM-free so both browser and Node tests share one source of truth).
import { DEFAULT_TEAMS, SEAT_LAYOUTS, seatNamesForTeams } from "../src/engine.js";
import { validateRoster } from "./roster-picker.js";

export const MIN_DRAFT_POOL_SIZE = 3;
export const MAX_DRAFT_POOL_SIZE = 10;
export const DEFAULT_DRAFT_POOL_SIZE = 5;

export { DEFAULT_TEAMS, SEAT_LAYOUTS, seatNamesForTeams };

export function pickRandomSeatLayout(rng = Math.random) {
  return SEAT_LAYOUTS[Math.floor(rng() * SEAT_LAYOUTS.length)] ?? SEAT_LAYOUTS[0];
}

export function seatRoleTag(teams, seat) {
  const team = teams[seat];
  const prevSame = seat > 0 && teams[seat - 1] === team;
  const nextSame = seat < 5 && teams[seat + 1] === team;
  if (seat === 0) return nextSame ? "先手连动前位" : "先手位";
  if (nextSame && !prevSame) return "连动前位";
  if (prevSame && !nextSame) return "连动后位";
  if (seat === 5) return teams[0] === team ? "跨轮连动前位" : "末位收口";
  return "间位";
}

export function seatMetaForTeams(teams = DEFAULT_TEAMS) {
  const names = seatNamesForTeams(teams);
  return teams.map((team, seat) => Object.freeze({
    seat,
    label: names[seat],
    team,
    roleTag: seatRoleTag(teams, seat),
    orderText: `${seat + 1}号位`,
  }));
}

export function teamSeatsForLayout(teams = DEFAULT_TEAMS, team = "red") {
  const seats = [];
  for (let seat = 0; seat < teams.length; seat++) {
    if (teams[seat] === team) seats.push(seat);
  }
  return seats;
}

export function clampDraftPoolSize(value) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return DEFAULT_DRAFT_POOL_SIZE;
  return Math.max(MIN_DRAFT_POOL_SIZE, Math.min(MAX_DRAFT_POOL_SIZE, parsed));
}

export function effectivePoolSize(heroCount, requestedSize) {
  const target = clampDraftPoolSize(requestedSize);
  const maxPerSeat = Math.floor(heroCount / 6);
  if (maxPerSeat < 1) throw new Error("可用角色数量不足 6 名，无法开局");
  return Math.min(target, maxPerSeat);
}

function shuffled(items, rng = Math.random) {
  const list = [...items];
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

// Deal 6 mutually disjoint candidate pools of size X so every seat (human & AI) is treated identically.
export function dealDraftPools(heroes, requestedSize = DEFAULT_DRAFT_POOL_SIZE, rng = Math.random) {
  const poolSize = effectivePoolSize(heroes.length, requestedSize);
  const deck = shuffled(heroes, rng);
  const pools = Array.from({ length: 6 }, (_, seat) => deck.slice(seat * poolSize, (seat + 1) * poolSize));
  return { poolSize, pools };
}

// Extension hook for future seat-aware / multi-control draft AI.
// Currently picks uniformly at random from this seat's dealt candidate pool.
export function pickAiHeroForSeat({ pool, pickedIds = new Set() }, rng = Math.random) {
  const available = pool.filter(hero => !pickedIds.has(hero.id));
  if (!available.length) throw new Error("AI 候选池为空，无法完成选角");
  return available[Math.floor(rng() * available.length)].id;
}

export function buildDraftRoster({ mode = "normal", heroes, pools, teams = DEFAULT_TEAMS, humanSeats = [], humanSelections = {}, aiChoices = null, rng = Math.random }) {
  const humanSet = new Set(humanSeats);
  const names = seatNamesForTeams(teams);
  const pickedBySeat = Array(6).fill(null);
  const pickedIds = new Set();

  for (const seat of humanSeats) {
    const heroId = humanSelections[seat];
    if (!heroId || !pools[seat]?.some(hero => hero.id === heroId)) {
      throw new Error(`请为${seat + 1}号位（${names[seat]}）选择候选角色`);
    }
    if (pickedIds.has(heroId)) throw new Error("不同座位不能选择相同角色");
    pickedBySeat[seat] = heroId;
    pickedIds.add(heroId);
  }

  for (let seat = 0; seat < 6; seat++) {
    if (humanSet.has(seat)) continue;
    const preferred = aiChoices?.[seat] ?? aiChoices?.[String(seat)] ?? null;
    const validPreferred = preferred && !pickedIds.has(preferred) && pools[seat]?.some(hero => hero.id === preferred);
    const heroId = validPreferred
      ? preferred
      : pickAiHeroForSeat({
        seat,
        team: teams[seat],
        teams,
        pool: pools[seat],
        pickedBySeat,
        pickedIds,
        mode,
      }, rng);
    pickedBySeat[seat] = heroId;
    pickedIds.add(heroId);
  }

  return validateRoster(pickedBySeat, heroes);
}

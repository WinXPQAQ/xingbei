import { cheapCards, damageTarget, discardTarget } from "../shared/ai/decisions.js";

const HARMFUL_EFFECTS = new Set(["poison", "weakness"]);

export const sinBishopAi = {
  id: "sinBishop",
  energyPreference: "crystal",
  sharedDecisionSkills: ["penance", "absolutionDiscard"],
  cardBonus: ({ card }) => (card.fates.includes("S") ? 8 : 0),
  resourceValue: p => (p.heroState.devotion ?? 0) * 5,
  refineBonus: ({ player, crystal }) => (crystal && !player.energy.crystal ? 7 : 0),
  scoreSkill({ player, skillId }) {
    if (skillId === "faithShackle") return 11;
    if (skillId === "spiritualAuthority") return player.count <= 4 ? 9 : 7;
    return null;
  },
  decisions: {
    absolution: () => true,
    absolutionTarget: discardTarget,
    absolutionDiscard: cheapCards,
    absolutionGain: ({ player, context }) =>
      player.count < player.limit || (player.healing < player.healingLimit && context?.card?.name === "holyLight"),
    oracle: ({ player }) => player.count > 0,
    oracleAttack: cheapCards,
    oracleTarget: damageTarget,
    gospel: ({ context, state, player }) => {
      const holder = state.players[context.targetId];
      if (!holder) return false;
      if (holder.team === player.team) return holder.count < holder.limit;
      return holder.count >= holder.limit;
    },
    gospelHealing: ({ state, player, request }) => {
      const ally = request.choices.find(
        c =>
          state.players[c.value].team === player.team &&
          state.players[c.value].healing < state.players[c.value].healingLimit,
      );
      return ally?.value ?? request.choices[0].value;
    },
    penance: ({ player }) => player.count + 2 <= player.limit,
    penanceCost: cheapCards,
    eucharist: ({ player, context, state, request, source }) => {
      if (player.energy.gem + player.energy.crystal <= (request.reservedEnergy ?? 0)) return false;
      const holder = state.players[context.targetId];
      if (!holder) return false;
      const isAlly = holder.team === player.team;
      const effects = holder.effects ?? [];
      const goodTake = isAlly
        ? effects.some(e => HARMFUL_EFFECTS.has(e.name))
        : effects.some(e => e.name === "holyShield");
      if (goodTake) return true;
      const hand = source?.hand ?? [];
      const goodPlace = isAlly
        ? hand.some(c => c.name === "holyShield")
        : hand.some(c => HARMFUL_EFFECTS.has(c.name));
      return goodPlace || (effects.length > 0 && (player.heroState.devotion ?? 0) >= 1 && !isAlly);
    },
    eucharistMode: ({ request, context, state, player, source }) => {
      const hasTake = request.choices.some(c => c.value === "take");
      const hasPlace = request.choices.some(c => c.value === "place");
      if (!hasTake) return "place";
      if (!hasPlace) return "take";
      const holder = state.players[context?.targetId];
      if (!holder) return "take";
      const isAlly = holder.team === player.team;
      const effects = holder.effects ?? [];
      const goodTake = isAlly
        ? effects.some(e => HARMFUL_EFFECTS.has(e.name))
        : effects.some(e => e.name === "holyShield");
      if (goodTake) return "take";
      const hand = source?.hand ?? [];
      const goodPlace = isAlly
        ? hand.some(c => c.name === "holyShield")
        : hand.some(c => HARMFUL_EFFECTS.has(c.name));
      if (goodPlace) return "place";
      return isAlly ? "place" : "take";
    },
    eucharistEffect: ({ request, game, player }) => {
      const scored = request.choices.map(c => {
        const card = game.cards.get(c.value);
        const owner = card?.location?.playerId != null ? game.player(card.location.playerId) : null;
        const isAlly = owner?.team === player.team;
        const eff = card?.attachment?.effectId ?? card?.name;
        let score = 0;
        if (isAlly) score = HARMFUL_EFFECTS.has(eff) ? 10 : eff === "holyShield" ? -10 : 1;
        else score = eff === "holyShield" ? 10 : HARMFUL_EFFECTS.has(eff) ? -5 : 2;
        return { value: c.value, score };
      });
      scored.sort((a, b) => b.score - a.score);
      return scored[0]?.value ?? request.defaultValue;
    },
    eucharistCost: (a, api) => {
      const { context, state, player, request, source } = a;
      const holder = state.players[context?.targetId];
      if (holder && source?.hand) {
        const isAlly = holder.team === player.team;
        const want = isAlly
          ? idx => source.hand[idx]?.name === "holyShield"
          : idx => HARMFUL_EFFECTS.has(source.hand[idx]?.name);
        const match = request.valid?.find(want);
        if (match !== undefined) return [match];
      }
      return cheapCards(a, api);
    },
  },
};

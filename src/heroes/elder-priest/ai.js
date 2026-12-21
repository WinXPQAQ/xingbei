import { cheapCards, cheapCovered, damageTarget } from "../shared/ai/decisions.js";

export const elderPriestAi = {
  id: "elderPriest",
  energyPreference: "crystal",
  sharedDecisionSkills: ["dreamDefense", "doomsdayOmenDiscard", "twistedLinkDiscard"],
  cardBonus: ({ card }) => (card.type === "spell" ? 6 : 0),
  resourceValue: p => (p.heroState.dreamFace ? 4 : 0),
  refineBonus: ({ player, crystal }) => (crystal && !player.energy.crystal ? 10 : 0),
  scoreSkill({ player, skillId }) {
    if (skillId !== "enterDream") return null;
    return player.count <= 4 ? 10 : 4;
  },
  decisions: {
    dreamFace: ({ source }) =>
      source.hand.filter(c => c.elements.some(e => ["thunder", "fire"].includes(e))).length >=
      source.hand.filter(c => c.elements.some(e => ["earth", "water"].includes(e))).length
        ? "thunderFire"
        : "earthWater",
    dreamOmenCards: cheapCards,
    enterDreamAction: ({ source }) => (source.hand.some(c => c.type === "attack") ? "attack" : "spell"),
    twistedLink: () => true,
    twistedLinkTarget: damageTarget,
    twistedLinkDiscard: cheapCards,
    twistedLinkCard: cheapCovered,
    apocalypse: ({ player }) => player.count <= 4,
    apocalypseElement: () => "water",
    apocalypseStone: ({ request }) => request.choices.find(c => c.value === "crystal")?.value ?? request.choices[0].value,
    doomsdayOmen: ({ context, state, player }) => state.players[context.targetId]?.team !== player.team,
    doomsdayOmenDiscard: cheapCards,
    dominate: ({ player }) => player.count >= 3,
    dreamOrder: ({ request, source }) =>
      [...request.choices].sort(
        (a, b) =>
          source.hand.filter(c => c.elements.includes(b.value)).length -
          source.hand.filter(c => c.elements.includes(a.value)).length,
      )[0].value,
    dreamCost: (a, api) =>
      cheapCards(
        {
          ...a,
          request: {
            ...a.request,
            validSets: [...a.request.validSets]
              .sort((x, y) => y.length - x.length)
              .filter(x => x.length === Math.max(...a.request.validSets.map(s => s.length))),
          },
        },
        api,
      ),
    dreamDefense: ({ request }) => [...request.validSets].sort((a, b) => b.length - a.length)[0],
    dreamTarget: (a, api) => damageTarget(a, api, a.context.amount ?? 2),
  },
};

import test from "node:test";
import assert from "node:assert/strict";
import { Game } from "../src/engine.js";
import { resolveSync } from "../src/resolution/decisions.js";

function setupMischiefWithWindSeal({ handCount = 1, redMorale = 15 } = {}) {
  const game = new Game({
    seed: 20261203,
    heroIds: [
      "mischiefGirl",
      "sealer",
      "guardianAngel",
      "priest",
      "berserker",
      "marksman",
    ],
  }).setup();
  game.teams.red.morale = redMorale;
  const mischief = game.player(0);
  // Clear initial hand so we control exact cards.
  for (const card of [...mischief.hand]) {
    game.moveCard(card.id, { zone: "discard" });
  }
  const windShield = [...game.cards.values()].find(
    (c) =>
      c.name === "holyShield" &&
      c.elements.includes("wind") &&
      c.location.zone !== "status",
  );
  assert.ok(windShield, "expected a wind holyShield card in deck");
  game.moveCard(windShield.id, { zone: "hand", playerId: 0 });

  while (mischief.hand.length < handCount) {
    const filler = game.deck.find((c) => c.id !== windShield.id);
    assert.ok(filler, "expected filler card in deck");
    game.moveCard(filler.id, { zone: "hand", playerId: 0 });
  }

  const windSealCard = game.deck.find((c) => c.id !== windShield.id);
  assert.ok(windSealCard, "expected card for windSeal");
  game.attachCard(windSealCard.id, 0, {
    effectId: "windSeal",
    sourcePlayerId: 1,
    sourceSkillId: "windSeal",
  });
  return { game, mischief, windShield, windSealCard };
}

test("rebelliousWall handles windSeal self-removal during showCardsSteps without crashing", () => {
  const { game, mischief, windShield, windSealCard } = setupMischiefWithWindSeal({
    handCount: 2,
    redMorale: 15,
  });
  const action = {
    skillId: "rebelliousWall",
    cardIds: [windShield.id],
    targetIds: [0],
  };
  resolveSync(game.skillActionSteps(0, action), (req) => {
    if (req.type === "effectChoice") return windSealCard.id;
    if (req.type === "cardChoice") return req.valid.slice(0, req.count);
    return req.defaultValue;
  });
  assert.equal(windSealCard.location.zone, "discard");
  assert.equal(windShield.location.zone, "status");
  assert.equal(windShield.location.playerId, 0);
  assert.equal(windShield.attachment?.effectId, "holyShield");
  assert.equal(mischief.getStatus("holyShield").length, 1);
  game.assertCardLocations();
});

test("rebelliousWall skips attachCard cleanly if shown holyShield is discarded by seal overflow", () => {
  const { game, mischief, windShield, windSealCard } = setupMischiefWithWindSeal({
    handCount: 6,
    redMorale: 15,
  });
  const action = {
    skillId: "rebelliousWall",
    cardIds: [windShield.id],
    targetIds: [0],
  };
  resolveSync(game.skillActionSteps(0, action), (req) => {
    if (req.type === "effectChoice") return windSealCard.id;
    if (req.type === "overflow") {
      // Explicitly discard the shown windShield during overflow!
      const idx = req.player.hand.findIndex((c) => c.id === windShield.id);
      const picks = [idx];
      for (let i = 0; i < req.player.hand.length && picks.length < req.player.hand.length - req.player.handLimit; i++) {
        if (i !== idx) picks.push(i);
      }
      const chosen = picks.map((i) => req.player.hand[i]);
      game.discardCards(req.player.id, chosen, { reason: "overflow", visibility: "hidden" });
      req.player.pendingOverflow = false;
      return;
    }
    if (req.type === "cardChoice") return req.valid.slice(0, req.count);
    return req.defaultValue;
  });
  assert.equal(windSealCard.location.zone, "discard");
  assert.equal(windShield.location.zone, "discard");
  assert.equal(mischief.getStatus("holyShield").length, 0);
  game.assertCardLocations();
});

test("rebelliousWall stops cleanly if seal damage during showCardsSteps ends the game", () => {
  const { game, windShield, windSealCard } = setupMischiefWithWindSeal({
    handCount: 6,
    redMorale: 2,
  });
  const action = {
    skillId: "rebelliousWall",
    cardIds: [windShield.id],
    targetIds: [0],
  };
  let promptedAfterWin = false;
  resolveSync(game.skillActionSteps(0, action), (req) => {
    if (game.winner) promptedAfterWin = true;
    if (req.type === "effectChoice") return windSealCard.id;
    if (req.type === "overflow") {
      const n = req.player.hand.length - req.player.handLimit;
      game.discardCards(req.player.id, req.player.hand.slice(0, n), {
        reason: "overflow",
        visibility: "hidden",
      });
      req.player.pendingOverflow = false;
      return;
    }
    if (req.type === "cardChoice") return req.valid.slice(0, req.count);
    return req.defaultValue;
  });
  assert.equal(game.winner, "blue");
  assert.equal(promptedAfterWin, false);
  game.assertCardLocations();
});

import { Game } from "../src/engine.js";
export function createHeroScene(id, seed) {
  const rawId = id.slice(5);
  const heroId = rawId === "elementalist-full" ? "elementalist" : rawId;
  const game = new Game({ seed, heroIds: [heroId, "none", "none", "none", "none", "none"] });
  const give = (playerId, predicate) => game.moveCard(game.deck.find(predicate).id, { zone: "hand", playerId });
  if (heroId === "berserker") {
    give(0, card => card.hasUniqueSkill("bloodyRoar"));
    give(0, card => card.hasUniqueSkill("bloodBlade"));
    give(1, card => card.name === "holyLight"); game.changeHealing(1, 2);
    const shield = game.deck.find(card => card.name === "holyShield"); game.attachCard(shield.id, 1, { effectId: "holyShield" });
    game.player(0).energy.gem = 1;
  }
  if (heroId === "windSwordmaster") {
    give(0, card => card.type === "attack" && card.hasUniqueSkill("galeArt"));
    give(0, card => card.type === "attack" && card.element === "wind");
    give(0, card => card.type === "attack" && card.element === "earth");
    game.player(0).energy.crystal = 1;
  }
  if (heroId === "marksman") {
    give(0, card => card.hasUniqueSkill("flashTrap"));
    give(0, card => card.name === "holyLight");
    game.player(0).handLimit = 4; game.player(0).energy.crystal = 1;
  }
  if (heroId === "sealer") {
    give(0, card => card.hasUniqueSkill("fireSeal")); give(0, card => card.name === "holyLight");
    give(1, card => card.name === "fireStrike"); game.player(0).energy.crystal = 2;
  }
  if (heroId === "guardianAngel") {
    give(0, card => card.hasUniqueSkill("angelWall")); give(0, card => card.element === "wind");
    const poison = game.deck.find(card => card.name === "poison"); game.attachCard(poison.id, 1, { effectId: "poison" });
  }
  if (heroId === "priest") {
    give(0, card => card.name === "holyLight"); give(0, card => card.name === "poison");
    give(0, card => card.name === "fireStrike"); game.changeHealing(0, 4); game.player(0).energy.crystal = 1;
  }
  if (rawId !== "elementalist-full" && ["saint", "holyLancer", "plagueMage", "elementalist", "valkyrie", "magicalGirl"].includes(heroId)) {
    give(0, card => card.type === "attack" && card.element === "water");
    give(0, card => card.type === "attack" && card.element === "fire");
    give(0, card => card.name === "magicBullet");
    game.player(0).energy.gem = 1; game.player(0).energy.crystal = 1;
    game.changeHealing(0, 2);
    if (heroId === "elementalist") game.player(0).hero.state.elements = 3;
  }
  if (heroId === "assassin") {
    give(0, card => card.element === "water" && card.type === "attack");
    give(0, card => card.element === "water" && card.type === "attack");
    give(0, card => card.name === "holyLight");
    give(0, card => card.element === "fire" && card.type === "attack");
    game.player(0).energy.gem = 2;
  }
  if (heroId === "magicSwordsman") {
    give(0, card => card.element === "fire" && card.type === "attack");
    give(0, card => card.element === "fire" && card.type === "attack");
    give(0, card => card.name === "poison");
    give(0, card => card.name === "weakness");
    game.player(0).energy.gem = 1;
  }
  if (heroId === "adjudicator") {
    give(0, card => card.name === "fireStrike");
    give(0, card => card.name === "magicBullet");
    game.player(0).hero.state.judgment = 3;
    game.player(0).energy = { gem: 1, crystal: 1 };
  }
  if (heroId === "sage") {
    for (const element of ["earth", "earth", "water", "fire"])
      give(0, card => card.element === element && card.type === "attack");
    game.player(0).energy.gem = 2;
  }
  if (heroId === "prayer") {
    give(0, card => card.hasUniqueSkill("powerBlessing"));
    give(0, card => card.hasUniqueSkill("speedBlessing"));
    give(0, card => card.name === "fireStrike");
    game.player(0).hero.state.form = "prayer";
    game.player(0).hero.state.prayerRunes = 2;
    game.player(0).energy.crystal = 2;
  }
  if (rawId === "elementalist-full") {
    for (const uniqueId of ["meteor", "freeze", "fireball", "windBlade", "lightning"]) {
      give(0, card => card.hasUniqueSkill(uniqueId));
    }
    give(0, card => card.element === "fire" && card.type === "attack" && !card.hasUniqueSkill("fireball"));
    game.player(0).hero.state.elements = 3;
    game.player(0).energy = { gem: 1, crystal: 1 };
  }
  if (heroId === "butterflyDancer") {
    give(0, card => card.name === "fireStrike");
    give(0, card => card.name === "poison");
    game.player(0).energy = { gem: 1, crystal: 1 };
    game.player(0).hero.state.chrysalises = 1;
    const cocoons = [game.deck.find(card => card.name === "waterStrike"), game.deck.find(card => card.name === "weakness")];
    game.coverCards(0, cocoons, "cocoon", { sources: ["deck"] });
  }
  if (heroId === "adventurer") {
    give(0, card => card.element === "fire" && card.type === "attack");
    give(0, card => card.element === "fire" && card.type === "attack");
    give(0, card => card.element === "water" && card.type === "attack");
    game.teams.red.achievements.push("gem", "crystal");
    game.player(0).energy = { gem: 0, crystal: 1 };
  }
  if (heroId === "witchHunter") {
    give(0, card => card.name === "poison");
    give(0, card => card.name === "fireStrike");
    give(1, card => card.name === "waterStrike");
    give(1, card => card.name === "earthStrike");
    game.player(0).energy = { gem: 1, crystal: 1 };
    const bottles = [game.deck.find(card => card.name === "weakness"), game.deck.find(card => card.name === "windStrike")];
    game.coverCards(0, bottles, "manaBottle", { sources: ["deck"] });
  }
  if (heroId === "mystic") {
    give(0, card => card.name === "fireStrike");
    give(0, card => card.name === "waterStrike");
    give(0, card => card.name === "earthStrike");
    const words = [game.deck.find(card => card.name === "thunderStrike"), game.deck.find(card => card.name === "poison")];
    game.coverCards(0, words, "word", { sources: ["deck"], reveal: true });
    game.player(0).hero.state.sorcery = 2;
  }
  if (heroId === "heroicPuppet") {
    for (const element of ["fire", "fire", "fire", "water", "water", "earth"])
      give(0, card => card.element === element && card.type === "attack");
    game.player(0).hero.state.battleRunes = 2;
    game.player(0).hero.state.magicRunes = 1;
    game.player(0).energy = { gem: 1, crystal: 2 };
  }
  if (heroId === "delinquentGirl") {
    give(0, card => card.type === "attack" && card.hasUniqueSkill("bloodyRoar"));
    give(0, card => card.type === "attack" && card.element === "fire");
    give(0, card => card.type === "attack" && card.element === "wind");
    give(1, card => card.name === "poison");
    give(2, card => card.name === "poison");
    game.changeHealing(2, 1);
    game.player(0).energy = { gem: 1, crystal: 1 };
    // Stack deck top (drawn from tail): 1st blood attack -> 2nd non-blood spell -> 3rd non-blood attack (3-card chain),
    // followed by a non-blood attack (1-card stop) on a subsequent hit.
    const nonBloodAttacks = game.deck.filter(card => card.type === "attack" && card.fate !== "X");
    const planned = [
      game.deck.find(card => card.type === "attack" && card.fate === "X"),
      game.deck.find(card => card.type === "spell" && card.fate !== "X"),
      nonBloodAttacks[0],
      nonBloodAttacks[1],
    ].filter(Boolean);
    for (const card of [...planned].reverse()) {
      game.moveCard(card.id, { zone: "outside" }, { animate: false });
      game.moveCard(card.id, { zone: "deck" }, { animate: false });
    }
  }
  game.log = []; game.assertCardLocations(); return game;
}


// Regression fixtures for a skill-generated magic chain; all cards are real entities.
export function createMagicFusionScene(id, seed) {
  const humanResponds = id === "magic-fusion-human";
  const actorId = humanResponds ? 1 : 0, targetId = humanResponds ? 0 : 1;
  const heroes = ["bard", "bard", "bard", "swordEmperor", "bard", "bard"];
  heroes[actorId] = "magicalGirl"; heroes[targetId] = "elementalist";
  const game = new Game({ seed, heroIds: heroes });
  const give = (playerId, predicate) => game.moveCard(game.deck.find(predicate).id, { zone: "hand", playerId });
  give(actorId, card => card.type === "attack" && card.element === "fire");
  give(targetId, card => card.name === "holyLight");
  for (let i = 0; i < 5; i++) give(targetId, card => card.type === "attack" && card.element === "water");
  game.current = actorId;
  game.log = []; game.assertCardLocations(); return game;
}

// Regression fixture: enemy Barrier Master (seat 1) in glassRealm form with 1 barrier (1/2)
// and 5 non-defensive cards in hand. Seat 0 attacks seat 1 -> seat 1 overflows -> blue morale loss
// -> seat 1 triggers glassRealm -> under production V36 AI targets enemy seat 0 for glassDiscard,
// displaying the live amber #hand-decision-banner warning that the discarded card may become a barrier.
export function createBarrierGlassScene(seed) {
  const game = new Game({ seed, heroIds: ["windSwordmaster", "barrierMaster", "none", "none", "none", "none"] });
  const give = (playerId, predicate) => game.moveCard(game.deck.find(predicate).id, { zone: "hand", playerId });
  give(0, card => card.name === "waterStrike");
  give(0, card => card.name === "earthStrike");
  give(0, card => card.name === "windStrike");
  give(0, card => card.name === "holyLight");
  for (let i = 0; i < 5; i++) give(1, card => card.name === "poison" || card.name === "weakness");
  const barrierCard = game.deck.find(card => card.name === "fireStrike");
  game.coverCards(1, [barrierCard], "barrier", { sources: ["deck"], reveal: true });
  game.player(1).hero.state.form = "glassRealm";
  game.player(1).hero.state.ritual = 1;
  game.current = 0;
  game.log = []; game.assertCardLocations(); return game;
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { driveGame } from './driver.mjs';
import { Game } from '../src/engine.js';
import { decisionCandidates } from './candidates.mjs';
import { ALL_HERO_IDS } from './entity/rosters.mjs';
import { executeV3Activation, v3ActivationMenu } from './v3-activation.mjs';

async function fixture(hero, configure = () => {}) {
  const others = ['sage','berserker','priest','sealer','marksman','guardianAngel'].filter(id => id !== hero).slice(0,5);
  const game = new Game({ seed: 17, heroIds: [hero,...others] }).setup();
  const p = game.player(0);
  p.energy = { gem: 1, crystal: 1 };
  game.changeHealing(0, 2);
  game.addStones(p.team, 'gem', 2);
  configure(game, p);
  await game.beginTurn(0);
  return game;
}

function options(game, seen = []) {
  const choose = request => {
    seen.push([request.playerId ?? request.player?.id, request.type, request.skillId]);
    return game.automaticDecision(request, {});
  };
  return { choose, chooseTarget: choose, chooseResponse: choose, resolveOverflow: choose };
}

test('all registered heroes expose only usable named activations and complete commands', async () => {
  assert.equal(ALL_HERO_IDS.length, 74);
  for (const hero of ALL_HERO_IDS) {
    const game = await fixture(hero);
    const usable = game.activationChoices(0).filter(s => !s.blockedReason).map(s => s.id);
    const { routes, direct, skip } = v3ActivationMenu(game, 0);
    const roots = new Set();
    for (const { root, commands } of routes) {
      assert.ok(usable.includes(root.skillId), hero);
      assert.ok(!roots.has(JSON.stringify(root)), hero);
      roots.add(JSON.stringify(root));
      assert.ok(commands.length > 0, hero);
      assert.ok(commands.every(c => c.type === 'activate' && c.skillId === root.skillId), hero);
    }
    if (direct) assert.ok(!routes.length && skip, hero);
  }
});

test('charge lets the network choose chargeDraw (0..4) instead of locking safe maximum', async () => {
  const game = await fixture('magicArcher');
  const p = game.player(0);
  const cmd = v3ActivationMenu(game, 0).routes.find(r => r.root.skillId === 'charge').commands[0];
  assert.equal(cmd.count, undefined);
  const before = p.hand.length;
  const seen = [];
  let drawChoices = null;
  const base = options(game, seen);
  const handlers = {
    ...base,
    choose(request) {
      if (request.skillId === 'chargeDraw') {
        drawChoices = request.choices.map(c => c.value);
        seen.push([request.playerId, request.type, request.skillId]);
        return 1; // intentionally draw 1 instead of safe maximum 2
      }
      return base.choose(request);
    },
  };
  await executeV3Activation(game, 0, cmd, handlers);
  assert.deepEqual(drawChoices, [0, 1, 2, 3, 4]);
  assert.equal(p.hero.state.charged, true);
  assert.equal(p.hand.length, Math.min(before, 4) + 1);
  assert.ok(!seen.some(([, type, skill]) => skill === 'magicEyeMode' ||
    (skill === 'charge' && type === 'skillChoice')));
  assert.equal(game.turn.state.activationDone, true);
  assert.deepEqual(v3ActivationMenu(game,0).routes, []);
  assert.equal(game.legalSkillActions(0).some(entry => entry.skillId === 'thunderScatter'), false);
  game.assertCardLocations();
});

test('discard eye commits to the target, who selects their own card', async () => {
  const game = await fixture('magicArcher');
  const p = game.player(0);
  const menu = v3ActivationMenu(game, 0);
  const target = game.player(2);
  const cmd = menu.routes.find(r => r.root.mode === 'discard').commands.find(c => c.targetId === target.id);
  const before = target.hand.length, seen = [];
  const handlers = options(game, seen);
  // mandatory cardChoice's automatic value is not needed in ordinary tests,
  // but here explicitly choose a legal card to ensure both seats are exercised.
  const choose = handlers.choose;
  handlers.choose = request => {
    if (request.type === 'cardChoice' && !request.optional) {
      seen.push([request.playerId,request.type,request.skillId]);
      return request.validSets?.[0] ?? request.valid.slice(0, request.count);
    }
    return choose(request);
  };
  await executeV3Activation(game,0,cmd,handlers);
  assert.equal(target.hand.length, before-1);
  assert.equal(p.hero.state.charged,false);
  assert.ok(seen.some(([seat,type,skill]) => seat===2 && type==='cardChoice' && skill==='magicEyeDiscard'));
  assert.ok(!seen.some(([, , skill]) => ['magicEyeMode','magicEyeTarget'].includes(skill)));
  game.assertCardLocations();
});

test('skip preserves public activation and discards no energy; empty-handed archer must use a supplying route', async () => {
  const game = await fixture('magicArcher');
  const p = game.player(0), energy = { ...p.energy };
  assert.ok(v3ActivationMenu(game,0).skip);
  await executeV3Activation(game,0,{type:'activate',mode:'skip'},options(game));
  assert.equal(p.hero.state.charged,false);
  assert.deepEqual(p.energy,energy);
  assert.equal(game.turn.state.activationDone,true);
  const empty = await fixture('magicArcher', (g, owner) => {
    for (const c of [...owner.hand]) g.moveCard(c.id,{zone:'outside'});
  });
  const menu = v3ActivationMenu(empty,0);
  assert.equal(menu.skip,false);
  assert.equal(menu.routes.some(r=>r.root.mode==='discard'),false);
  assert.ok(menu.routes.some(r=>r.root.mode==='draw'));
  await assert.rejects(executeV3Activation(empty,0,{type:'activate',mode:'skip'},options(empty)));
});

test('every named completion offered in all opening fixtures executes through the live rule iterator', async () => {
  let activations = 0;
  for (const hero of ALL_HERO_IDS) {
    const initial = await fixture(hero);
    const { routes } = v3ActivationMenu(initial, 0);
    for (const { commands } of routes) for (const command of commands) {
      const game = await fixture(hero);
      const choose = request => {
        const value = decisionCandidates(game, request)[0];
        if (request.type === 'overflow' && !request.resolveInternally)
          return game.resolveOverflowWithDecisions(request.player.id, value, handlers);
        return value;
      };
      const handlers = { choose, chooseTarget: choose, chooseResponse: choose, resolveOverflow: choose, overflow: 'defer' };
      await executeV3Activation(game, 0, command, handlers);
      assert.ok(game.turn.state.activationDone, hero);
      assert.equal(game.inabilityArchives.length, 0, hero);
      game.assertCardLocations();
      activations++;
    }
  }
  assert.ok(activations >= 40);
});

test('skipping the hero activation still resolves another hero’s provocation', async () => {
  const game = new Game({ seed: 17, heroIds: ['berserker','brave','sage','marksman','priest','sealer'] }).setup();
  await game.beginTurn(0);
  const attack = [...game.cards.values()].find(c => c.type === 'attack' && c.location.zone === 'deck');
  game.moveCard(attack.id,{zone:'hand',playerId:0});
  game.attachCard('provocation-1',0,{effectId:'provocation',sourcePlayerId:1,sourceSkillId:'provocation'});
  const menu = v3ActivationMenu(game, 0);
  assert.ok(menu.skip && !menu.direct);
  const seen = [];
  await executeV3Activation(game, 0, { type:'activate', mode:'skip' }, {
    choose(request) {
      seen.push(request.skillId);
      return request.skillId === 'provocation' ? 'skip' : game.automaticDecision(request, {});
    },
  });
  assert.ok(seen.includes('provocation'));
  assert.equal(game.turn.state.skipped, true);
});

test('moving hope fugue commits the draw but leaves the later choice of reward to the bard', async () => {
  const game = await fixture('bard', (g,p) => {
    g.attachCard(p.hero.state.movementCardId,3,{effectId:'eternalMovement',sourcePlayerId:0,sourceSkillId:'hopeFugue'});
  });
  const observed = [];
  const choose = request => {
    if (request.type === 'numberChoice' && request.skillId === 'hopeFugue') {
      observed.push(request.choices.map(choice => choice.value));
      return 'inspiration';
    }
    return decisionCandidates(game,request)[0];
  };
  const cmd = v3ActivationMenu(game,0).routes.find(route => route.root.count === 1).commands[0];
  const before = game.player(0).hero.state.inspiration;
  await executeV3Activation(game,0,cmd,{ choose, chooseTarget:choose, chooseResponse:choose });
  assert.equal(game.player(0).hero.state.inspiration,before+1);
  assert.equal(observed.length,1);
  assert.ok(observed[0].includes('inspiration'));
  assert.ok(!observed[0].includes(1));
});

test('sacrifice offers only safe elements when the activation must supply an ordinary action', async () => {
  // Heretic holds only an unusable Holy Light while the top prophecy card is a
  // wind attack: guessing wind discards it instead of supplying an action.
  const game = await fixture('heretic', (g, p) => {
    p.energy = { gem: 0, crystal: 0 };
    for (const c of [...p.hand]) g.moveCard(c.id, { zone: 'outside' });
    const light = [...g.cards.values()].find(c => c.name === 'holyLight' && c.location.zone === 'deck');
    const other = [...g.cards.values()].find(c => c.type === 'attack' && c.element === 'fire' && c.location.zone === 'deck');
    const windAttack = [...g.cards.values()].find(c => c.type === 'attack' && c.element === 'wind' && c.location.zone === 'deck');
    g.moveCard(light.id, { zone: 'hand', playerId: p.id });
    p.hero.state.prophecyFace = 'calamity';
    g.moveCard(p.hero.state.prophecyCardId, { zone: 'field' });
    p.hero.addProphecies(g, p, [other, windAttack]);
  });
  const menu = v3ActivationMenu(game, 0);
  const sacrificeRoutes = menu.routes.filter(r => r.root.skillId === 'sacrifice');
  assert.equal(sacrificeRoutes.length, 1);
  assert.equal(sacrificeRoutes[0].root.mode, undefined);
  let elements = null;
  await executeV3Activation(game, 0, sacrificeRoutes[0].commands[0], {
    choose(request) {
      if (request.skillId === 'sacrificeElement') {
        elements = request.choices.map(c => c.value);
        return elements[0];
      }
      return game.automaticDecision(request, {});
    },
  });
  assert.deepEqual(elements, ['dark', 'water', 'fire', 'thunder', 'earth', 'light']);
  game.assertCardLocations();
});

test('a blocked activation cannot be committed directly, even with a stale menu', async () => {
  for (const hero of ALL_HERO_IDS) {
    const game = await fixture(hero);
    for (const card of [...game.player(0).hand]) game.moveCard(card.id, {zone:'deck'});
    const menu = v3ActivationMenu(game, 0);
    for (const {id, blockedReason} of game.activationChoices(0)) {
      if (!blockedReason) continue;
      assert.ok(!menu.routes.some(r => r.root.skillId === id), hero);
      await assert.rejects(executeV3Activation(game, 0, {type:'activate', skillId:id}, options(game)));
      assert.equal(game.turn.state.activationDone, false, hero);
    }
  }
});

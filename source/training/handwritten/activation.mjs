// Reconsider a skipped activation or choose parameters of the selected skill.
// Labels before/after an engine suspension can have different representations.
export function refineActivation(input, baseline, planned) {
  const {game, playerId, candidates, v3} = input;
  const chosen = candidates[baseline];
  if ((chosen?.direction ?? chosen?.type) !== 'activate') return baseline;
  const actor = game.player(playerId);
  const room = actor.handLimit - actor.hand.length;
  if (input.request?.stage === 'direction' && chosen.direction === 'activate') {
    const select = (skillId, predicate) => {
      const index = candidates.findIndex(c => c.skillId === skillId && predicate(c));
      return index < 0 ? baseline : index;
    };
    if (['heroicPuppet','inquisitor'].includes(v3.hero) && planned?.plan?.decisionAware &&
        planned.plan.skillId && chosen.mode === 'skip') {
      return select(planned.plan.skillId, () => true);
    }
    if (v3.hero === 'assassin') {
      // The cap falls after drawing. Stealth adds attack damage from the
      // energy left after payment and prevents ordinary counter-attacks.
      if (chosen.skillId === 'stealth' || (room >= 1 && actor.hand.some(c => c.type === 'attack')))
        return select('stealth', c => c.count === Number(room >= 2 || !actor.hand.length));
    }
    if (v3.hero === 'azureFlameWitch') {
      const flameRoom = room + actor.hero.state.rebirth - 2;
      if (flameRoom >= 1 || chosen.skillId === 'witchWrath') {
        const legal = candidates.filter(c => c.skillId === 'witchWrath');
        const safe = legal.filter(c => c.count <= flameRoom);
        if (safe.length) return candidates.indexOf(safe.reduce((a,b)=>a.count >= b.count ? a : b));
        if (legal.length && chosen.skillId === 'witchWrath')
          return candidates.indexOf(legal.reduce((a,b)=>a.count <= b.count ? a : b));
      }
    }
    if (v3.hero === 'beastWarrior') {
      const canStrike = actor.hand.some(c => c.type === 'attack');
      const vulnerable = game.players.some(p => p.team !== actor.team && p.hand.length < 4);
      if (chosen.skillId === 'iaidoStance' || (canStrike && vulnerable))
        return select('iaidoStance', c => c.mode === (room > 0 ? 'draw' : 'skip'));
    }
  }
  if (chosen.mode === 'skip') {
    let skill;
    if (v3.hero === 'missionary' && room > 0) skill = 'preaching';
    if (v3.hero === 'bard' && room > 0 &&
        game.cards.get(`eternalMovement-${playerId}`).location.zone !== 'status') skill = 'hopeFugue';
    if (v3.hero === 'magicArcher' && (room >= 3 || game.players.some(p => p.team !== actor.team && p.hand.length === 1)))
      skill = 'magicEye';
    if (v3.hero === 'priest' && actor.healing >= 2 && game.players.some(p =>
        p !== actor && p.team === actor.team && p.healing === 0 && p.hand.length >= p.handLimit - 1)) skill = 'holyContract';
    if (!skill) return baseline;
    const index = candidates.findIndex(a => a.skillId === skill &&
      (skill === 'preaching' || skill === 'hopeFugue' ? a.count === 1 :
       skill === 'magicEye' ? a.mode === (room >= 3 ? 'draw' : 'discard') : true));
    return index < 0 ? baseline : index;
  }
  const options = candidates.map((action, index) => ({action, index}))
    .filter(({action}) => action?.skillId === chosen.skillId);
  if (options.length < 2) return baseline;

  if ((v3.hero === 'bard' && chosen.skillId === 'hopeFugue') ||
      (v3.hero === 'missionary' && chosen.skillId === 'preaching')) {
    // The draw resolves before a transfer/discard and can immediately overflow.
    const draw = room > 0 ? 1 : 0;
    return options.find(({action}) => action.count === draw)?.index ?? baseline;
  }
  if (v3.hero === 'magicArcher' && chosen.skillId === 'magicEye') {
    if (chosen.direction === 'activate') {
      const mode = room >= 3 ? 'draw' : 'discard';
      return options.find(({action}) => action.mode === mode)?.index ?? baseline;
    }
    if (chosen.mode === 'discard') {
      // Removing the final card deprives the target of hand responses.
      const enemies = options.filter(({action}) => game.player(action.targetId).team !== actor.team);
      enemies.sort((a,b) => game.player(a.action.targetId).hand.length - game.player(b.action.targetId).hand.length);
      return enemies[0]?.index ?? baseline;
    }
  }
  if (v3.hero === 'priest' && chosen.skillId === 'holyContract' && chosen.targetId != null) {
    // Keep one point for a future defense or damage-mode Sacred Domain when
    // possible. Transfer actual usable healing to allies exposed to overflow.
    const score = ({action}) => {
      const ally = game.player(action.targetId);
      const exposure = Math.max(0, 2 + ally.hand.length - ally.handLimit - ally.healing);
      return 3 * Math.min(action.gain, exposure) + action.gain - action.count
        - 2 * Number(action.count === actor.healing);
    };
    return options.reduce((best, item) => score(item) > score(best) ? item : best, options.find(x=>x.index===baseline)).index;
  }
  return baseline;
}

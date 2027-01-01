// Compare targets of a chosen skill. Keep the fee chosen by the original
// hero policy, so a different target cannot silently spend a reserved card.
const damage = {
  elementalist:{meteor:1, freeze:1, fireball:2, windBlade:1, lightning:1, elementIgnition:2,
    moonlight:({actor}) => actor.energy.gem + actor.energy.crystal},
  holyAdjudicator:{divineJudgmentTarget:2,leftScaleTarget:1},
  orchestraLeader:{movementdamage:1},
  nobleLady:{lessonSpellTargets:1,lessonFateTargets:1},
  inquisitor:{graceTarget:1}, yinYangMaster:{darkRitual:2},
  bloodSwordSpirit:{bloodBarrier:1}, magicLancer:{phantomStars:2},
  moonGoddess:{medusaDamage:1,moonDesecration:1},
  bloodWitch:{bloodCurse:2,bloodLament:({action}) => Number(action.mode)},
  apprenticeProducer:{meteor:1,freeze:1,fireball:2,windBlade:1,lightning:1},
  gluttonousGirl:{destructionStorm:2}, prayer:{darkCurse:2},
  plagueMage:{deathTouch:({action}) => {
    const [,cards,healing] = String(action.mode).split(':');
    return Number(cards) + Number(healing) - 3;
  }},
  magicalGirl:{destructionStorm:2}, holidayMage:{destructionStorm:2},
  elfArcher:{earthArrow:1,elfRitualEnd:2},
  battleMage:{entropyTargets:1},
  primalArcher:{primalBurstTarget:2},
  soulWarlock:{soulTreasure:({target}) => target.hand.length < 3 && target.handLimit > 5 ? 5 : 3},
  talismanMaster:{hundredGhosts:1, thunderTalisman:1},
  adjudicator:{finalJudgment:({actor}) => actor.hero.state.judgment},
  mystic:{wordDamageTarget:1,suppressionTarget:1},
  spiritTide:{spiritExorcism:1,ragingTide:({target}) => 1 + target.getBasicEffects().length},
  curseTalisman:{fireTalisman:({request}) => request.context.amount},
};
const healing = {
  orchestraLeader:{movementheal:1}, valkyrie:{heroicSummon:1}, nobleLady:{lessonHealing:1},
  inquisitor:{fanatic:1}, lawgiver:{silverGraceTarget:1}, moonGoddess:{moonCycle:1},
  holyArcher:{meteorHolyTarget:1}, primalArcher:{meteorHolyTarget:1},
  trickHolyArcher:{trickFillTarget:2,meteorHolyTarget:1},
  guardianAngel:{angelBond:1}, saint:{healingArt:2,healingLight:1,frostPrayer:1},
  prayer:{radiantFaith:1}, elementalist:{freeze:1},
};

function targetScore(game, actor, target, skill, action, request) {
  const sameTeam = actor.team === target.team;
  const hero = actor.hero.id;
  const healingAmount = healing[hero]?.[skill];
  // Freeze has both a damaging action and a later healing target request.
  if (healingAmount && (skill !== 'freeze' || request.type === 'playerChoice')) {
    const gain = Math.max(0, Math.min(healingAmount, game.getHealingLimit(target.id) - target.healing));
    const exposed = Math.max(0, target.hand.length + 2 - target.handLimit - target.healing);
    return (sameTeam ? 1 : -1) * (gain + Math.min(exposed, gain));
  }
  if ((hero === 'bloodSwordSpirit' && skill === 'bloodRose') ||
      (hero === 'defiler' && skill === 'ragingHeartTarget'))
    return (sameTeam ? -1 : 1) * Math.min(2, target.healing);
  if (hero === 'starfallWitch' && skill === 'starlightGem') {
    if (target.energy.gem + target.energy.crystal >= game.getEnergyLimit(target.id)) return 0;
    return sameTeam ? 1 : -1;
  }
  if (hero === 'butterflyDancer' && skill === 'reverseButterfly' && action.mode === 'damage')
    return (sameTeam ? -1 : 1) * Number(target.hand.length >= target.handLimit);
  if (skill === 'slothDrawTarget') {
    // The sloth's ally makes this choice. Direct draw ignores healing.
    return (sameTeam ? -1 : 1) * Number(target.hand.length >= target.handLimit);
  }
  if (hero === 'headMaid' && skill === 'prisonTarget') {
    // Keep the hero policy's ally-discard option unless an enemy can be finished.
    const loss = Math.max(0, target.hand.length + Math.max(0, 2-target.healing) - target.handLimit);
    return !sameTeam && loss >= game.teams[target.team].morale ? 10 : 0;
  }
  if (hero === 'curseTalisman' && skill === 'iceHealing')
    return target.healing > 0 ? (sameTeam ? -1 : 1) : 0;
  if (hero === 'soulWarlock' && skill === 'soulGrant')
    return (sameTeam ? 1 : -1) * Math.min(2, Math.max(0, game.getEnergyLimit(target.id) - target.energy.gem - target.energy.crystal));
  const rule = damage[hero]?.[skill];
  if (rule == null) return 0;
  const amount = typeof rule === 'function' ? rule({actor,target,action,request}) : rule;
  if (!(amount > 0)) return 0;
  const loss = Math.max(0,target.hand.length - target.handLimit + Math.max(0, amount - target.healing));
  return (sameTeam ? -1 : 1) * (loss + (loss >= game.teams[target.team].morale ? 10 : 0));
}

// These four skills need only a target. Cover the root and its continuation
// together, before asking a teacher that may have planned a different action.
export function finishingSpell(input) {
  const {game,playerId,request,candidates,summaries} = input;
  if (request.type !== 'action') return null;
  const actor = game.player(playerId);
  let bestMargin = -1, choice = null;
  for (const [i,action] of candidates.entries()) {
    const skill = action?.skillId;
    if (!['moonlight','elementIgnition','finalJudgment','darkCurse'].includes(skill)) continue;
    const rule = damage[actor.hero.id]?.[skill];
    if (!rule) continue;
    const targets = action.direction === 'heroSkill' ? summaries?.[i]?.targetIds : action.targetIds;
    for (const id of targets ?? []) {
      const target = game.player(id);
      const amount = typeof rule === 'function' ? rule({actor,target,action,request}) : rule;
      const margin = Math.max(0,amount-target.healing) + target.hand.length - target.handLimit - game.teams[target.team].morale;
      if (target.team !== actor.team && margin > bestMargin) {bestMargin=margin; choice=i;}
    }
  }
  return choice;
}

export function refineSpellTarget(input, baseline) {
  const {request,candidates,game,playerId} = input;
  const chosen = candidates[baseline];
  const actor = game.player(playerId);
  const hero = actor.hero.id;
  if (hero === 'prayer' && chosen?.direction === 'activate' && chosen.mode === 'skip' &&
      actor.hand.some(c => c.type === 'attack') && actor.hero.state.prayerRunes < 2) {
    const pray = candidates.findIndex(c => c.skillId === 'prayer');
    if (pray >= 0) return pray;
  }
  if (hero === 'trickHolyArcher' && request.skillId === 'trickFill' && actor.hero.state.cannon === 0) {
    const reload = candidates.indexOf('crystal');
    if (reload >= 0) return reload;
  }
  if (['holyArcher','primalArcher','trickHolyArcher'].includes(hero) && request.skillId === 'autoFillReward' &&
      actor.hero.state.cannon > 0 && actor.hero.state.faith < actor.hero.cannonCost(game,actor) &&
      (actor.healing > 0 || actor.hand.length < actor.handLimit)) {
    const faith = candidates.indexOf('faith');
    if (faith >= 0) return faith;
  }
  if (hero === 'soulWarlock' && request.skillId === 'soulTransfer' && request.type === 'numberChoice') {
    const {targetId,transferTargetId,actual} = request.context;
    const source = game.player(targetId), dest = game.player(transferTargetId);
    const n = Math.min(Math.max(0,source.hand.length + actual - source.handLimit),
      Math.max(0,dest.handLimit - dest.hand.length), actor.hero.state.blueSoul);
    return candidates.reduce((best,v,i)=>v <= n && v > candidates[best] ? i : best,candidates.indexOf(0));
  }
  const reaction = request.type === 'playerChoice';
  if (!reaction && !(chosen?.type === 'skill' && chosen.targetIds?.length)) return baseline;
  if (reaction && !candidates.every(Number.isInteger)) return baseline;
  // A sequential target prefix is replayed by the legacy teacher on its next
  // node. Change only the last target or a complete packaged command.
  if ((request.remainingMax ?? request.remainingCount) > 1) return baseline;
  const skill = reaction ? request.skillId : chosen.skillId;
  const score = action => {
    const ids = reaction ? [action] : action.targetIds;
    return ids.reduce((n,id) => n + targetScore(game,actor,game.player(id),skill,action,request),0);
  };
  let best = score(chosen), result = baseline;
  for (const [index,action] of candidates.entries()) {
    if (reaction && !Number.isInteger(action)) continue;
    if (!reaction && (!action || action.skillId !== skill || action.mode !== chosen.mode ||
        JSON.stringify(action.cardIds) !== JSON.stringify(chosen.cardIds))) continue;
    const value = score(action);
    if (value > best) {best=value; result=index;}
  }
  return result;
}

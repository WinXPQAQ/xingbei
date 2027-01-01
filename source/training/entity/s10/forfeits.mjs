// A search-only marker delimits the audit events of the actual activation.
// No card identities are written to diagnostics.
export function markActivations(game) {
  const record=game.recordPublicAction;
  game.recordPublicAction=function(event){
    if(event.type==='activation')this.auditTrail.push({type:'activationStart',playerId:event.playerId});
    return record.call(this,event);
  };
}

const tag=v=>typeof v==='string'&&/^[A-Za-z0-9_-]+$/.test(v)?v:'unknown';
export function forfeitStats(){
  return {liveForfeit:0,simForfeit:0,unexpectedSimForfeit:0,simForfeitBreakdown:{}};
}

function paidByAlly(game,x){
  const id=x.responsiblePlayerId, trail=x.auditTrail;
  const start=trail.findLastIndex(e=>e.type==='activationStart');
  if(start<0||trail[start].playerId!==id)return false;
  const i=trail.findLastIndex(e=>e.type==='cardChoice'&&e.skillId==='exorcismCost');
  if(i<=start)return false;
  const {playerId,cardIds}=trail[i];
  if(playerId===id||game.players[playerId]?.team!==game.player(id).team||cardIds?.length!==1)return false;
  return trail.slice(i+1).some(e=>e.type==='move'&&e.actorId===id&&e.skillId==='exorcismRite'&&
    e.from.zone==='hand'&&e.from.playerId===playerId&&e.to.zone==='discard'&&e.cardId===cardIds[0]);
}

export function countSimulation(game,stats,seed,world){
  for(const x of game.inabilityArchives){
    const id=x.responsiblePlayerId, hero=tag(game.players[id]?.hero.id);
    const basis=tag(x.evidence?.basis),key=[hero,tag(x.skillId),basis].join(':');
    const expected=hero==='cardinal'&&id===x.targetId&&x.skillId==='activation'&&
      basis==='activationEndedWithoutContinuation'&&paidByAlly(game,x);
    stats.simForfeit++;
    const counts=stats.simForfeitBreakdown;
    counts[key]=(counts[key]??0)+1;
    if(!expected)stats.unexpectedSimForfeit++;
    const line=[expected?'simForfeit':'unexpectedSimForfeit',stats.simForfeit,key,
      Number(seed),Number(world),Number(id),Number(x.targetId)].join(' ');
    console.error(line);
    if(!expected)throw Error(line);
  }
}

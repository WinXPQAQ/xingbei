import {actionRequired,canContinueWithHand} from '../../../src/inability.js';
import {Timing} from '../../../src/timing.js';

// Only these costs have a publicly inferable retention requirement. Never
// inspect the selected cards, private validSets, or the real remaining hand.
const costs=new Map([
  ['twistedLoveCost','twistedLove'],['magicEyeDiscard','magicEye'],
  ['iaidoStanceDiscard','iaidoStance'],['preachingCost','preaching'],
  ['warGodBody','warGodBody'],['trueShadowCards','trueShadow'],
  ['beastVigilanceDiscard','beastVigilance'],
]);
const pending=new WeakMap();
export function trackRetention(game){
  const choose=game.chooseHandCards;
  game.chooseHandCards=function*(id,count,predicate,options={}){
    const result=yield* choose.call(this,id,count,predicate,options);
    const state=this.turn.state, trigger=this.activeTrigger;
    const skill=costs.get(options.skillId);
    if(!result||!skill||trigger?.skillId!==skill||state?.phase!==Timing.ACTIVATION||
        !actionRequired(this,id)||!(options.preserveUsable||options.preserveAction))return result;
    const start=this.auditTrail.findLast(e=>e.type==='activationStart');
    if(start?.playerId!==id)return result;
    const hero=this.player(id).hero;
    pending.set(state,{start,skill,count,owner:trigger.ownerId,offset:this.auditTrail.length,
      hero:hero.id,form:hero.state.form,epoch:this.formEpochs.get(id),
      kind:options.preserveUsable?'usable':'action'});
    return result;
  };
}

export function retention(game,seat){
  const state=game.turn.state, cost=pending.get(state);
  if(!cost||state.phase!==Timing.ACTIVATION||state.randomActivationDraw||state.inabilityCause)return null;
  const id=state.playerId;
  if(id===seat||!actionRequired(game,id))return null;
  const hero=game.player(id).hero;
  if(hero.id!==cost.hero||hero.state.form!==cost.form||game.formEpochs.get(id)!==cost.epoch&&
     !(cost.skill==='twistedLove'&&hero.state.form==='raging'&&game.formEpochs.get(id)===(cost.epoch??0)+1))return null;
  let paid=0;
  for(let i=cost.offset;i<game.auditTrail.length;i++){
    const e=game.auditTrail[i];
    if(e.type==='activationStart'||e.type==='activationRefreshAllowed')return null;
    if(e.type!=='move')continue;
    if(e.from.playerId===id&&e.from.zone==='hand'&&e.actorId===cost.owner&&e.skillId===cost.skill&&
       e.to.zone===(cost.skill==='trueShadow'?'covered':'discard'))paid++;
    else if(e.from.playerId===id||e.to.playerId===id)return null;
  }
  return paid===cost.count&&game.auditTrail.findLast(e=>e.type==='activationStart')===cost.start?cost.kind:null;
}

export function satisfiesRetention(game,kind){
  const id=game.turn.state.playerId;
  return kind==='usable'?game.usableHandCards(id).length>0:canContinueWithHand(game,id,game.player(id).hand);
}

// Scratch games never escape the current probe. Restore already registered
// objects without generating game events or carrying instrumentation forward.
import {captureSnapshot,restoreSnapshot} from '../snapshot.mjs';
import {isDeepStrictEqual} from 'node:util';
const initial=new WeakMap();
export function resetToSnapshot(g,s){
  const base=initial.get(s);
  s=base.snap;
  for(const k of Object.keys(g))if(!base.keys.has(k))delete g[k];
  g.random=base.rng.clone();
  g.formEpochs.clear();
  g.processingRuleEvents=false;
  for(const p of s.players){
    const h=g.player(p.id);
    if(h.hero.id!==p.hero.id)g.replaceHero(p.id,p.hero.id,structuredClone(p.hero.state));
    h.hero.state=structuredClone(p.hero.state);
    if(!isDeepStrictEqual(h.hero._skills.map(x=>x.id??x),base.skills[p.id])){
      throw Error("skill mutation");
    }
    h.healing=p.healing;h.energy={...p.energy};h.pendingOverflow=p.pendingOverflow;
    for(const zone of ['hand','covered','statuses']){
      h[zone].length=p[zone].length;
      p[zone].forEach((c,i)=>h[zone][i]=g.cards.get(c.id));
    }
  }
  for(const x of s.cards){
    const c=g.cards.get(x.id),old=c.location.zone;
    c.setLocation(x.location);
    c.attachment=x.attachment?structuredClone(x.attachment):x.attachment;
    c.coveredVisibility=x.coveredVisibility;c.discardVisibility=x.discardVisibility;
    c.lastHolderId=base.last.get(x.id);c.committedTraits=c.pendingTraitSelection=null;
    if(old==='status'||x.location.zone==='status')g.triggers.registerCard(c);
  }
  for(const k of ['deck','discard','field','outside'])g[k]=s[k].map(id=>g.cards.get(id));
  g.publicHistory=Object.assign(Object.create(base.history),structuredClone(s.publicHistory));
  g.current=s.current;g.winner=s.winner;g.teams=structuredClone(s.teams);
  Object.assign(g.turn,{state:structuredClone(s.turn),extraTurns:structuredClone(s.extraTurns??[]),
    followupTurns:structuredClone(s.followupTurns??[]),resumePlayerId:s.resumePlayerId,lastEndedPlayerId:null});
  for(const k of ['log','auditTrail','timeline','pendingRuleEvents','inabilityArchives','presentationEvents'])g[k]=[];
  g.changedHands=new Set(base.changed);
  g.activeTrigger=structuredClone(s.activeTrigger);
  if(g.activeTrigger?.context?.cardId&&base.triggerCard)g.activeTrigger.context.card=g.cards.get(g.activeTrigger.context.cardId);
  g.pendingDamageSequences=structuredClone(s.pendingDamageSequences??[]);
  return g;
}
export function scratch(cfg,s,free){
  if(free.length&&initial.has(s))return resetToSnapshot(free.pop(),s);
  const g=restoreSnapshot(cfg,s,{validated:true});
  if(!initial.has(s))initial.set(s,{snap:captureSnapshot(g),keys:new Set(Object.keys(g)),rng:g.random.clone(),history:Object.getPrototypeOf(g.publicHistory),
    last:new Map([...g.cards].map(([id,c])=>[id,c.lastHolderId])),changed:[...g.changedHands??[]],
    skills:g.players.map(p=>p.hero._skills.map(x=>x.id??x)),triggerCard:!!g.activeTrigger?.context?.card});
  return g;
}

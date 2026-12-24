import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Game } from '../src/engine.js';

// Synthetic T40 position. Moving the link forces seats 2 and 3 to
// overflow, but only a lethal overflow permits the witch to stop here.
for (const mode of ['normal','lethal','large','chronicler']) {
  test('bloodSorrow continuation: '+mode, async () => {
    const heroIds=['primalArcher','adjudicator','elementalist','mystic','bloodWitch',mode==='chronicler'?mode:'prayer'];
    const g=new Game({seed:1962102017,heroIds,start:4});
    const actor=g.player(4);
    for (const [id,n] of [1,4,5,6,2,4].entries()) {
      const size=mode==='large' && [0,2,3].includes(id)?7:n;
      for(let i=0;i<size;i++){
        const card=g.deck.find(c=>id===4?c.name==='holyLight':c.type==='attack');
        g.moveCard(card.id,{zone:'hand',playerId:id});
      }
    }
    actor.hero.attach(g,actor,1);
    g.changeHealing(4,2);
    g.teams.blue.morale=mode==='lethal'?1:8;
    g.teams.red.morale=7;
    g.startTurn(4);
    const seen=[];
    const choose=r=>{
      if(r.type==='healing'){
        assert.ok(r.choices.some(c=>c.value===2));
        seen.push('heal');
        return 2;
      }
      if(r.skillId==='bloodSorrowMode'){
        seen.push('mode');
        const choices=r.choices.map(c=>c.value);
        assert.deepEqual(choices,mode==='lethal'?['move','remove']:['remove']);
        return choices[0];
      }
      if(r.skillId==='sharedFate'){seen.push('target');return 2;}
      return g.automaticDecision(r,{});
    };
    await g.activateAsync(4,{activationSkill:'bloodSorrow',choose,overflow:'first'});
    assert.equal(g.inabilityArchives.length,0);
    if(mode==='lethal'){
      assert.deepEqual(seen,['heal','mode','target']);
      assert.equal(g.winner,'red');
      assert.equal(g.teams.blue.morale,0);
    }else{
      assert.deepEqual(seen,['heal','mode']);
      assert.equal(g.winner,null);
      assert.ok(g.legalSkillActions(4).some(a=>a.skillId==='sharedFate'));
    }
  });
}

// Inspect proof-only helpers without adding public engine exports.
const base=new URL('../src/',import.meta.url);
const source=fs.readFileSync(new URL('resolution/activation-guard.js',base),'utf8')
  .replaceAll("from '../","from '"+base.href)+'\nexport {protectHiddenCards,proofValues,UNKNOWN,obscureFutureDeck};';
const {forkActivationGame,protectHiddenCards,proofValues,UNKNOWN,obscureFutureDeck}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
function unknown(fn){assert.throws(fn,e=>e===UNKNOWN);}
const live=(h='sage')=>new Game({seed:17,heroIds:['bloodWitch',h,'priest','sealer','marksman','guardianAngel']}).setup();
test('public identity retains movement and all overflow choices',()=>{
for(const h of ['godEater','chronicler']){
 const game=live(h);
 const special=[...game.cards.values()].find(c=>c.name===(h==='godEater'?'demonBlade':'chronicle'));
 assert.ok(special.publicIdentity);
 game.moveCard(special.id,{zone:'hand',playerId:1});
 while(game.player(1).hand.length<7)game.moveCard(game.deck.at(-1).id,{zone:'hand',playerId:1});
 const fork=forkActivationGame(game),card=fork.cards.get(special.id);
 protectHiddenCards(fork,game,0);
 obscureFutureDeck(fork);
 const hand=fork.player(1).hand;
 assert.equal(fork.cards.get(special.id),card);
 assert.ok(hand.includes(card)&&card.publicIdentity);
 assert.equal(hand.filter(c=>c.id.startsWith('activation-hidden-')).length,6);
 const sets=proofValues(fork,{type:'overflow',playerId:1,resolveInternally:true},0);
 assert.deepEqual(sets,hand.map((_,i)=>[i]));
 fork.discardCard(fork.player(1),hand.indexOf(card),{visibility:'hidden'});
 assert.equal(card.location.zone,'outside');
 if(h==='godEater')assert.equal(fork.pendingCardMoves.at(-1).card,card);
}
});
test('private movement hooks and exposures stay unknown',()=>{
for(const key of ['onMoved','destinationForMove'])for(const zone of ['hand','deck'])for(const inherited of [true,false]){
 const game=live(),fork=forkActivationGame(game);
 const c=zone==='hand'?fork.player(1).hand[0]:fork.deck[0];
 assert.ok(!c.publicIdentity);
 const hook={[key](){throw Error('must not execute');}};
 if(inherited)Object.setPrototypeOf(c,Object.assign(Object.create(Object.getPrototypeOf(c)),hook));
 else Object.assign(c,hook);
 if(zone==='hand')unknown(()=>protectHiddenCards(fork,game,0));
 else unknown(()=>obscureFutureDeck(fork));
}
 const game=live(),fork=forkActivationGame(game);
 protectHiddenCards(fork,game,0);
 const card=fork.player(1).hand[0];
 fork.queueExposure(1,[card],{visibility:'public',covered:true});
 assert.equal(fork.pendingRuleEvents.length,0);
 unknown(()=>fork.queueExposure(1,[card],{traits:[{}]}));
 unknown(()=>fork.discardCard(fork.player(1),0,{visibility:'public'}));
 unknown(()=>card.getTraits());
});

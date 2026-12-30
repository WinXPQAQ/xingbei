// Read-only instrumentation of live rule events. These counters are never
// policy inputs. Seat IDs stay inside this object and are not in the export.
import assert from 'node:assert/strict';
export function observe(g,seat) {
  const team=g.player(seat).team, enemy=team==='red'?'blue':'red';
  const ally=id=>id!=null&&id!==seat&&g.player(id).team===team;
  const foe=id=>id!=null&&g.player(id).team===enemy;
  const hero=id=>id==null?null:g.player(id).hero.id;
  const start=g.teams[team].morale, other=g.teams[enemy].morale;
  const t={seat,team,enemy,start,other,ally,age:0,
    hits:new Set(),helpers:new Set(),synth:0,feed:0,stone:0,gem:0,crystal:0,heal:0,
    offer:0,accept:0,refuse:0,prison:0,moon:0,refill:0,prisonLoss:0,moonLoss:0,
    rebounds:0,poisonRebounds:0,transferRebounds:0,mirrorRebounds:0,penanceLoss:0};
  let damage, overflow;
  // The public damage event has no skill name. Keep a stack for nested spells
  // and transfers, and use the overflow cause for actual morale debits.
  const deal=g.damageSteps;
  g.damageSteps=function* (id,n,opts={}) {
    const prior=damage;
    damage={skill:opts.skillId,target:id,source:opts.sourceId};
    try {return yield* deal.call(this,id,n,opts);}
    finally {damage=prior;}
  };
  const actual=g.damageAtPointSixSteps;
  g.damageAtPointSixSteps=function* (ctx,opts) {
    const prior=damage;
    if(ctx.soulTransfer)damage={skill:ctx.skillId,target:ctx.targetId,source:ctx.sourceId};
    try {return yield* actual.call(this,ctx,opts);}
    finally {damage=prior;}
  };
  const draw=g.drawSteps;
  g.drawSteps=function* (id,count,opts) {
    const penance=t.penaltyPending&&id===seat&&count===2;
    if(penance){t.penaltyPending=false;t.penaltyActive=true;}
    try {return yield* draw.call(this,id,count,opts);}
    finally {if(penance)t.penaltyActive=false;}
  };
  const spill=g.overflowSteps;
  g.overflowSteps=function* (id,indices,opts={}) {
    const prior=overflow;
    overflow={id,cause:opts.cause};
    try {return yield* spill.call(this,id,indices,opts);}
    finally {overflow=prior;}
  };
  t.decision=(_g,id,r,choice,root)=>{
    if(root) {
      t.route=choice?.skillId??choice?.type;
      t.target=r.type==='playerChoice'?choice:choice?.targetId??choice?.targetIds?.[0];
      if(r.skillId==='gospel'&&choice===true)t.paidGospel=true;
      if(r.skillId==='appetiteBlackHole'&&choice?.length)t.protect=r.context?.targetId;
    }
    if(ally(id)&&r.skillId==='trickParadiseTarget'&&r.type==='playerChoice'&&choice===seat)t.giftFrom=id;
    if(id===seat&&r.skillId==='penance'&&r.type==='skillChoice'&&!t.offer) {
      t.offer=1;t.accept=Number(choice===true);t.refuse=Number(choice===false);
      if(t.accept)t.penaltyPending=true;
    }
    if(ally(id)&&r.type==='weakness'&&hero(id)==='sage') {
      t.weakAsked=true;
      if(choice==='draw'&&id===t.weakSeat)t.refill=1;
    }
    if(ally(id)&&r.skillId==='sinAbsolution'&&choice>0&&id===t.penitent)
      t.bullets=g.player(id).hero.state.silverBullets;
    if(ally(id)&&r.skillId==='soulTransfer'&&choice>0&&hero(r.context?.transferTargetId)==='sage')
      t.toSage=true;
  };
  const origin=g.recordPublicAction;
  g.recordPublicAction=function(e) {
    const {playerId:id,sourceId:src,targetId:dst,skillId:skill,type}=e;
    if(type==='turn') {
      t.age++;
      if(id===t.sniped)t.sniped=null;
      if(id===t.converted&&t.age===1)t.oathTurn=true;
    }
    if(type==='effect'&&src===seat&&e.result==='attached'&&!t.age) {
      if(e.effectId==='poison'&&ally(dst))t.poisonSeat=dst;
      if(e.effectId==='weakness'&&ally(dst))t.weakSeat=dst;
    }
    if(type==='effect'&&id===seat&&e.effectId==='thunderSeal'&&e.result==='removed'&&!t.age)t.seal=true;
    if(type==='attackResult'&&e.actorId===seat&&e.result==='holyShield'&&!t.age)t.shield=dst;
    if(type==='skillAction') {
      if(id===seat&&skill==='snipe'&&!t.age&&foe(dst)&&g.player(dst).hand.length<5)t.sniped=dst;
      if(ally(id)&&skill==='moonlight'&&foe(dst))t.moon=1;
      if(ally(id)&&skill==='adventurerParadise'&&dst===seat)t.giftFrom=id;
      if(ally(id)&&id===t.echo&&skill==='azureCodex'&&foe(dst))t.codex=true;
    }
    if(type==='skillResponse'&&e.accepted) {
      if(ally(id)&&skill==='prisonRelease'&&!t.age)t.prison=1;
      if(ally(id)&&skill==='imaginarySword'&&t.shield!=null&&dst===t.shield&&t.age===1)t.imaginary=true;
      if(ally(id)&&skill==='penance'&&hero(id)==='lawgiver'&&!t.age)t.penitent=id;
      if(ally(id)&&skill==='deathMatch'&&id===t.poisonSeat&&damage?.source===seat&&
         damage.target===id&&!damage.skill)t.duel=true;
      if(ally(id)&&skill==='swordOath'&&t.cup&&!t.age)t.oath=id;
      if(skill==='gospel'&&!t.age){
        if(ally(id)&&t.thunderHit&&foe(dst))t.gospelEnemy=true;
        if(id===seat&&ally(t.target)&&hero(t.target)==='bard'&&foe(dst))t.bard=true;
        if(id===seat&&t.paidGospel&&ally(dst)&&hero(dst)==='plagueMage'&&t.gospelSeat==null)t.gospelSeat=dst;
      }
    }
    if(type==='heroChanged'&&t.oath===id&&e.heroId==='windSwordmaster')t.converted=id;
    if(type==='skillNote') {
      if(id===t.penitent&&skill==='sinAbsolution'&&g.player(id).hero.state.silverBullets>t.bullets)t.saved=true;
      if(id===seat&&skill==='appetiteBlackHole')t.redirect=true;
      if(ally(id)&&skill==='poisonPowder'&&damage?.skill==='trueWord'&&damage.target===t.target)t.powder=true;
      if(ally(id)&&skill==='spellRebound'&&hero(id)==='sage') {
        t.rebounds++;
        if(t.poisonHit&&!t.weakAsked&&damage?.target===id&&damage.source===seat&&!damage.skill)t.poisonRebounds++;
        if(t.transferHit&&t.toSage&&!t.age&&damage?.skill==='soulTransfer'&&damage.target===id)
          t.transferRebounds++;
        if(t.refill&&damage?.target===id&&damage.skill==='mirrorMoon')t.mirrorRebounds++;
      }
    }
    if(type==='damage'&&e.amount>0) {
      if(foe(dst)&&src!=null&&!foe(src)) {
        (src===seat?t.hits:t.helpers).add(dst);
        if(ally(src)&&t.sniped===dst)t.snipeHit=true;
        if(ally(src)&&damage?.skill==='shadowPrison'&&t.prison&&!t.age)t.prisonHit=dst;
        if(ally(src)&&damage?.skill==='moonlight'&&t.moon&&t.prisonHit!=null&&t.age===1) {
          t.combo=true;
          if(dst===t.prisonHit)t.same=true;
        }
        if(ally(src)&&damage?.skill==='destructionStorm'&&dst===t.sky)t.storm=true;
        if(ally(src)&&damage?.skill==='swordQiSlash')t.swordQi=true;
        if(src===seat&&damage?.skill==='skyfireRift'&&!t.age)t.sky=dst;
        if(src===seat&&damage?.skill==='divineScales'&&t.duel)t.scales=true;
        if(src===t.gospelSeat&&damage?.skill==='deathTouch')t.touch=true;
        if(src===seat&&damage?.skill==='trueWord'&&t.powder&&dst===t.target&&e.amount>=2)t.word=true;
      }
      if(t.seal&&!t.age&&dst===seat&&e.result==='spell'&&e.amount===3)t.thunderHit=true;
      if(src===seat&&ally(dst)&&damage?.skill==='doubleEcho'&&hero(dst)==='azureFlameWitch')t.echo=dst;
      if(dst===t.poisonSeat&&src===seat&&e.result==='spell'&&!damage?.skill&&e.amount===1)t.poisonHit=true;
      if(t.toSage&&hero(dst)==='sage'&&damage?.skill==='soulTransfer'&&e.amount===1)t.transferHit=true;
    }
    if(type==='morale'&&e.amount<0&&overflow&&g.player(overflow.id).team===e.team) {
      const cause=overflow.cause;
      if(e.team===enemy&&ally(cause?.sourceId)) {
        if(cause.skillId==='shadowPrison'&&t.prison&&!t.age)t.prisonLoss-=e.amount;
        if(cause.skillId==='moonlight'&&t.moon&&t.age===1)t.moonLoss-=e.amount;
      }
      if(t.penaltyActive&&overflow.id===seat)t.penanceLoss-=e.amount;
    }
    if(type==='synthesize') {
      if(ally(id))t.synth=1;
      if(id===seat&&!t.age)t.cup=true;
      if(id===t.protect&&t.redirect)t.rescue=true;
      if(ally(id)&&t.age===1)t.nextCup=true;
    }
    if(ally(id)&&type==='give'&&dst===seat)t.feed=1;
    if(type==='energy') {
      if(ally(id)&&!t.age) {
        if(e.gem>0&&hero(id)==='prayer')t.prayer=true;
        if(e.crystal>0&&hero(id)==='swordEmperor')t.emperor=true;
      }
      if(id===seat) {
        t.gem+=Math.max(0,-e.gem);t.crystal+=Math.max(0,-e.crystal);
        if(e.gem>0||e.crystal>0) {
          t.stone=1;
          if(t.giftFrom===g.current)t.returned=true;
        }
      }
    }
    if(id===seat&&type==='healingChange')t.heal+=Math.max(0,-e.amount);
    return origin.call(this,e);
  };
  return t;
}

export function metrics(t,g,gid,turn,roles,q) {
  const {team,enemy}=t;
  const own=g.teams[team].morale-t.start,opp=g.teams[enemy].morale-t.other;
  const focus=[...t.hits].some(id=>t.helpers.has(id));
  const chain={
    G01:t.prayer&&t.emperor, G02:t.combo, G04:t.imaginary,
    G05:t.route==='spiritualAuthority'&&t.saved, G06:t.snipeHit,
    G08:t.gospelEnemy, G11:t.oathTurn, G12:t.route==='purchase'&&t.returned,
    G13:t.codex, G15:t.bard, G16:t.duel, G17:t.storm,
    G18:t.rescue, G21:t.route==='refine'&&t.nextCup, G22:t.route==='refine'&&t.swordQi,
    G24:t.route==='plague'&&t.transferRebounds>0, G25:t.touch,
    G26:t.poisonRebounds>0, G27:t.mirrorRebounds>0, G28:t.word,
  };
  const {prison,moon,synth,offer,accept,refuse,gem,crystal,heal,prisonLoss,moonLoss,penanceLoss,
    refill,rebounds,poisonRebounds,transferRebounds,mirrorRebounds}=t;
  return {q,turn,own,opp,net:own-opp,win:Number(g.winner===team),loss:Number(g.winner===enemy),
    fiveLoss:Number(g.winner===enemy&&g.teams[enemy].cups>=5),
    ally:+roles.ally,enemy:+roles.enemy,self:+roles.self,focus:+focus,chain:+!!chain[gid],
    chainApplicable:+Object.hasOwn(chain,gid),
    prison,moon,both:+!!t.combo,prisonHit:+(t.prisonHit!=null),sameTarget:+!!t.same,
    prisonLoss,moonLoss,bothLoss:+!!(t.combo&&prisonLoss&&moonLoss),
    synth,offer,accept,refuse,penanceLoss,gem,crystal,heal,refill,rebounds,poisonRebounds,
    transferRebounds,mirrorRebounds,redirect:+!!t.redirect,deathMatch:+!!t.duel,scales:+!!t.scales};
}
function mean(list) {return list.reduce((a,b)=>a+b,0)/list.length;}
function aggregate(rows,critic) {
  const fields=Object.keys(rows[0]);
  return Object.fromEntries(fields.map(key=>[key,mean(rows.map(x=>key==='q'?x.q[critic]:x[key]))]));
}
function maxBy(xs,fn){return xs.reduce((a,b)=>fn(b)>fn(a)?b:a);}
export function backup(plans,paths,critic) {
  // The min reply and team plan are selected on K-world averages. No seat
  // obtains another seat's cards, opponent choices or a latent world index.
  const roots=paths.map((grid,i)=>{
    const scores=grid.map(row=>aggregate(row,critic));
    const policies=[];
    for(let j=0;j<scores.length;j+=2)
      policies.push(scores[j+1]?.q<scores[j].q?j+1:j);
    const best=maxBy(policies,j=>scores[j].q);
    const {family,matches,diagnostic}=plans[i];
    const fixed=maxBy(policies.filter(j=>!(j&2)),j=>scores[j].q);
    return {family,matches,diagnostic,best,...scores[best],baseline:scores[0],fixed:scores[fixed],
      sameRival:scores[policies[0]],
      reply:scores[1]?.q,allyQ:scores[2]?.q,selfQ:scores[4]?.q};
  });
  const ref=roots.findIndex(r=>r.matches), winner=maxBy(roots.filter(r=>!r.diagnostic),r=>r.q);
  assert(ref>=0 && roots.length>1 && roots.every(x=>Number.isFinite(x.q)));
  const rival=maxBy(roots.filter(r=>!r.matches&&!r.diagnostic),r=>r.q);
  const qgap=roots[ref].q-rival.q;
  return {roots,ref,top:roots.indexOf(winner),qgap,netgap:roots[ref].net-rival.net};
}

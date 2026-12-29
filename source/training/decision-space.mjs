// Read-only, lazy choices. A leaf is the sole command committed to the engine.
// In particular, no selected discard card leaves the hand before the last leaf.
import { combinations, targetCounts } from '../src/card-sets.js';
import { playableCards } from '../src/playable-cards.js';
import { v3ActivationMenu } from './v3-activation.mjs';
import { attackDeclarations, plainAttack } from './v3-attacks.mjs';
import { v3SkillCompletions, v3ReactionCardSets, v3SameFee } from './v3-hero-choices.mjs';
import { Timing } from '../src/timing.js';
import { overflowChoices } from '../src/inability.js';

const leaf = value => ({ done: true, value });
const key = value => JSON.stringify(value);
const unique = values => [...new Set(values)];
const contains = (set, prefix) => prefix.every(value => set.includes(value));
const sameSet = (a,b) => a.length===b.length && contains(a,b);

// V3 packs the parameters of one skill into as few questions as possible.
// A question's stage names what actually varies across its candidates, e.g.
// 'targets' or 'element+targets'. A package with one candidate executes directly.
const ELEMENTS = new Set(['water', 'fire', 'wind', 'thunder', 'earth', 'light', 'dark']);
// Skills whose numeric setting is a gem:crystal composition.
const STONE_MODES = new Set(['adventurerParadise']);
// A named mode is a root option. An element is a parameter of the action,
// except where it changes what the action is: Deception's dark attack costs
// three cards and cannot be countered.
export function rootModeGroup(skillId, mode) {
  if (skillId === 'deception') return mode === 'dark' ? 'dark' : 'basic';
  if (typeof mode !== 'string' || !/^[a-z]/i.test(mode)) return undefined;
  const head = mode.split(':')[0];
  return ELEMENTS.has(head) ? undefined : head;
}
const modeParts = mode => {
  const parts = typeof mode === 'string' ? mode.split(':') : mode == null ? [] : [String(mode)];
  return { element: parts.filter(part => ELEMENTS.has(part)), amount: parts.filter(part => /^\d+$/.test(part)) };
};
// The fee of a named attack is the part of cardIds after the attack card.
const costOf = command => command.index !== undefined ? command.cardIds?.slice(1) : command.cardIds;
export function packStage(commands) {
  const names = [];
  const varies = value => new Set(commands.map(command => key(value(command) ?? null))).size > 1;
  const add = name => { if (!names.includes(name)) names.push(name); };
  if (varies(c => c.index)) add('card');
  if (varies(c => modeParts(c.mode).element) || varies(c => c.element)) add('element');
  if (varies(c => modeParts(c.mode).amount) || varies(c => c.count))
    add(commands.every(command => STONE_MODES.has(command.skillId)) ? 'fees' : 'amount');
  if (varies(c => c.stones)) add('fees');
  if (varies(costOf)) {
    const fee = commands[0].declaration?.fee;
    add(fee?.cardId && !fee.fromHand ? 'coveredCards' : 'costCards');
  }
  if (varies(c => c.targetIds) || varies(c => c.targetId)) add('targets');
  return names.join('+') || 'completion';
}
// The plan of a command: everything except its fee and derived fields.
const planOf = command => {
  const { cardIds, declaration, attackDamageDelta, spellDamage, ...rest } = command;
  return command.index !== undefined ? { ...rest, cardIds: cardIds?.slice(0, 1) } : rest;
};
// A fee that only decides which cards are kept (same number of cards, every
// fee usable with every plan) is asked after the plan. A fee whose size
// changes the effect, or that restricts the plan, stays packed with it.
export function separableFee(commands) {
  const fees = unique(commands.map(command => key(costOf(command) ?? [])));
  if (fees.length < 2) return null;
  if (unique(commands.map(command => (costOf(command) ?? []).length)).length !== 1) return null;
  const plans = new Map();
  for (const command of commands) {
    const id = key(planOf(command));
    if (!plans.has(id)) plans.set(id, []);
    plans.get(id).push(command);
  }
  if (plans.size < 2 || plans.size * fees.length !== commands.length) return null;
  for (const list of plans.values()) if (list.length !== fees.length) return null;
  return [...plans.values()];
}

// v2: cards a player cannot tell apart by rules or public knowledge are one
// option. Key = name, type, traits as seen by the holder, unique skills and
// whether the card's identity is public.
export const DECISION_MODE_V2 = 'hierarchical-v2';
export const DECISION_MODE_V3 = 'hierarchical-v3';
// Fates matter only through these heroes' rules (including the fate-limited
// extra actions they grant); elsewhere cards differing only in fate are equal.
// Keep V2's original 14-hero predicate unchanged so mixed V2 controls stay stable.
const FATE_HEROES_V2 = new Set(["templar", "missionary", "swordWitch", "inquisitor", "battleMage", "cardinal", "nobleLady", "starfallWitch", "mystic", "delinquentGirl", "holyArcher", "yinYangMaster", "swordChild", "beastWarrior"]);
const fateRelevanceV2 = new WeakMap();
const fatesMatterV2 = game => {
  if (!fateRelevanceV2.has(game)) fateRelevanceV2.set(game, game.players.some(p => FATE_HEROES_V2.has(p.hero.id)));
  return fateRelevanceV2.get(game);
};
const FATE_HEROES = new Set([
  ...FATE_HEROES_V2, "lawgiver", "primalArcher", "trickHolyArcher", "sinBishop",
]);
const fatesMatterV3 = game => !game?.players ||
  game.players.some(p => FATE_HEROES.has(p.hero.id)) ||
  !!game.turn?.state?.pendingActions?.some(a => a.fate);
// A unique-skill tag on a card names the skill that uses it; for V2 it checks
// the holder's hero skills; for V3 it keeps any unique-skill tag used by any
// seat in the current game (preserving hand transfers, transforms and reshuffle
// denial while discarding tags of heroes absent from this game).
const gameSkillIds = (game, playerId) => new Set((game.player(playerId).hero.getSkills?.() ?? game.player(playerId).hero.skills ?? []).map(skill => skill.id));
function relevantUniqueSkills(game) {
  const ids = new Set();
  for (const player of game.players) {
    for (const entry of player.getSkills?.() ?? player.hero?.getSkills?.() ?? player.hero?.skills ?? []) {
      const skill = entry?.skill ?? entry;
      const id = typeof skill === 'string' ? skill : skill?.id;
      if (id) ids.add(id);
    }
    if (player.hero?.id === 'swordChild') { ids.add('galeArt'); ids.add('stormArt'); }
  }
  return ids;
}
function cardKey(game, playerId, card) {
  if (!card) return 'none';
  const traits = card.getTraits({ game, playerId });
  const skills = gameSkillIds(game, playerId);
  return JSON.stringify([card.name, card.type, traits.elements, fatesMatterV2(game) ? traits.fates : [],
    (card.uniqueSkills ?? []).filter(id => skills.has(id)),
    !!(card.publicIdentity || game.publicHandMemory?.knows?.(playerId, card))]);
}

export function v3CardKey(game, playerId, card) {
  // Exclusive cards can carry owner-specific effects. Keep their identity.
  if (card.category !== 'basic') return JSON.stringify(['entity', card.id]);
  const traits = card.getTraits({ game, playerId });
  const skills = game?.players ? relevantUniqueSkills(game) : null;
  // Preserve source zone/pile so playable reserve cards (e.g. Elf Archer's
  // blessing pile) never merge with otherwise identical hand cards.
  return JSON.stringify([
    card.name, card.type, [...traits.elements].sort(),
    fatesMatterV3(game) ? [...traits.fates].sort() : [],
    (card.uniqueSkills ?? []).filter(id => !skills || skills.has(id)).sort(),
    card.location?.zone ?? null, card.location?.pile ?? null,
    !!(card.publicIdentity || game?.publicHandMemory?.knows?.(playerId, card)),
  ]);
}

// Multi-target active skills whose resolveAction sorts via seatOrder or only
// applies identical independent healing mutations without a healing listener.
// Note: holyCure is intentionally excluded because 2-target allocation asks
// targetIds[0]'s share first, making target order semantically significant.
const ALWAYS_UNORDERED_TARGETS = new Set([
  'thunderTalisman', 'windTalisman', 'deadGirlsVault',
  'divineSpur', 'holyBurst', 'starRing',
]);
const HEALING_UNORDERED_TARGETS = new Set(['holyCodex', 'healingLight']);
const HEALING_ORDER_HEROES = new Set(['inquisitor', 'lawgiver', 'templar']);
export function isOrderInvariantTargets(game, skillId) {
  if (ALWAYS_UNORDERED_TARGETS.has(skillId)) return true;
  if (HEALING_UNORDERED_TARGETS.has(skillId))
    return !game?.players?.some(p => HEALING_ORDER_HEROES.has(p.hero.id));
  return false;
}

function bestIndex(candidates, score) {
  let best = 0;
  for (let index = 1; index < candidates.length; index++)
    if (score(candidates[index]) > score(candidates[best])) best = index;
  return best;
}
// Re-express a teacher's chosen set so it contains the already selected
// representatives: each selected value replaces one equivalent teacher value.
function alignEquivalent(values, selected, keyOf) {
  const result = [...values];
  for (const value of selected) {
    if (result.includes(value)) continue;
    const index = result.findIndex(v => !selected.includes(v) && keyOf(v) === keyOf(value));
    if (index >= 0) result[index] = value;
  }
  return result;
}
function distinctBy(values, keyOf) {
  const seen = new Set();
  return values.filter(value => { const k = keyOf(value); if (seen.has(k)) return false; seen.add(k); return true; });
}

function node(request, stage, candidates, next, teacher, summaries = [], prefix) {
  if (!candidates.length) throw new Error(`Empty conditional decision: ${stage}`);
  return { done:false, request:{...request,stage,...(prefix===undefined?{}:{prefix})}, candidates, summaries,
    next(value) {
      const index=candidates.findIndex(candidate=>key(candidate)===key(value));
      if(index<0)throw new Error(`Invalid conditional choice: ${stage}`);
      return next(candidates[index],index);
    },
    teacherIndex(command) {
      const index=teacher(command);
      if(!Number.isInteger(index)||index<0||index>=candidates.length)throw new Error(`Teacher cannot complete conditional choice: ${stage}`);
      return index;
    },
  };
}

// The existence search short-circuits. It never materializes C(n,k) arrays.
function completion(available, count, selected, predicate = () => true) {
  if(selected.length>count || !contains(available,selected))return false;
  const rest=available.filter(value=>!selected.includes(value)), missing=count-selected.length;
  if(rest.length<missing)return false;
  const visit=(offset,chosen)=>{
    if(chosen.length===missing)return predicate([...selected,...chosen]);
    for(let i=offset;i<=rest.length-(missing-chosen.length);i++)if(visit(i+1,[...chosen,rest[i]]))return true;
    return false;
  };
  return visit(0,[]);
}

function setSelection({request,available,counts,validSets,canSelect=()=>true,optional=false,selected=[],wrap=x=>x,finish=x=>leaf(x),teacherSet=x=>x,stage='selectCards',prefix=selected,summaries,equivalence=null,autoSkip=false}) {
  const canFinish = values => canSelect(values) && (validSets ? validSets.some(set=>sameSet(set,values)) : counts.includes(values.length));
  const canComplete = values => canSelect(values) && (validSets ? validSets.some(set=>contains(set,values))
    : counts.some(count=>count>=values.length&&count<=available.length));
  let extend=available.filter(value=>!selected.includes(value)&&canComplete([...selected,value]));
  if(equivalence)extend=distinctBy(extend,equivalence);
  const remainingCounts=unique(validSets?validSets.filter(set=>contains(set,selected)).map(set=>set.length-selected.length)
    :counts.filter(count=>count>=selected.length&&count<=available.length).map(count=>count-selected.length));
  if(canFinish(selected)&&!extend.length&&!(optional&&!selected.length))return finish([...selected].sort((a,b)=>a-b));
  const candidates=[...(optional&&!selected.length?[null]:[]),...(canFinish(selected)?[wrap([])]:[]),...extend.map(value=>wrap([value]))];
  if(autoSkip&&candidates.length===1){
    const only=candidates[0];
    if(only===null)return leaf(null);
    const skip=optional&&!selected.length?1:0;
    if(canFinish(selected)&&skip===0)return finish([...selected].sort((a,b)=>a-b));
    const picked=extend[0];
    return setSelection({request,available,counts,validSets,canSelect,optional,selected:[...selected,picked],wrap,finish,teacherSet,stage,
      prefix:Array.isArray(prefix)?[...selected,picked]:prefix,summaries,equivalence,autoSkip});
  }
  const stepRequest={...request,count:counts.length===1?counts[0]:null,remainingCount:remainingCounts.length===1?remainingCounts[0]:null,
    remainingCounts,remainingMin:remainingCounts.length?Math.min(...remainingCounts):null,remainingMax:remainingCounts.length?Math.max(...remainingCounts):null,selectedIndices:[...selected]};
  return node(stepRequest,stage,candidates,value=>{
    if(value===null)return leaf(null);
    const index=candidates.indexOf(value), skip=optional&&!selected.length?1:0;
    if(canFinish(selected)&&index===skip)return finish([...selected].sort((a,b)=>a-b));
    const picked=extend[index-skip-(canFinish(selected)?1:0)];
    return setSelection({request,available,counts,validSets,canSelect,optional,selected:[...selected,picked],wrap,finish,teacherSet,stage,
      prefix:Array.isArray(prefix)?[...selected,picked]:prefix,summaries,equivalence,autoSkip});
  },command=>{
    let values=teacherSet(command);
    if(values===null)return candidates.indexOf(null);
    if(equivalence&&Array.isArray(values))values=alignEquivalent(values,selected,equivalence);
    if(!Array.isArray(values)||!contains(values,selected))return -1;
    if(sameSet(values,selected))return candidates.findIndex(value=>value!==null&&key(value)===key(wrap([])));
    let chosen=extend.find(value=>values.includes(value));
    if(chosen===undefined&&equivalence){
      const wanted=new Set(values.filter(value=>!selected.includes(value)).map(equivalence));
      chosen=extend.find(value=>wanted.has(equivalence(value)));
    }
    return chosen===undefined?-1:candidates.findIndex(value=>key(value)===key(wrap([chosen])));
  },candidates.map(()=>summaries??{}),prefix);
}

function skillSpec(game,id,entry,mode) {
  const raw=game.skillActionSpec(id,{skillId:entry.skillId,...(mode===undefined?{}:{mode})});
  if(!raw)return null;
  const spec={...raw,targets:raw.targets??[]};
  const hand=game.player(id).hand, available=hand.filter(spec.cardFilter??(()=>true));
  const validCounts=(spec.cardCounts??[spec.cardCount??0]).filter(count=>targetCounts(spec,count).some(n=>n>=0&&n<=(spec.targets??[]).length));
  const predicate=cards=>(spec.cardsFilter?.(cards)??true);
  const feasible=selected=>validCounts.some(count=>completion(available,count,selected,predicate));
  return feasible([])?{spec,available,validCounts,predicate,feasible}:null;
}

export function buildDecisionSpace(game, playerId, request, { mode = 'hierarchical-v1', macroV3 = false } = {}) {
  const v3 = mode === DECISION_MODE_V3;
  const v2 = mode === DECISION_MODE_V2 || v3;
  const equivalentCard = card => v3CardKey(game, playerId, card);
  if (v3 && request.type === 'cardChoice') {
    const choices = v3ReactionCardSets(game,playerId,request,equivalentCard);
    if (choices) {
      if (choices.length === 1) return leaf(choices[0]);
      const hand = request.cards ?? game.player(playerId).hand;
      return node(request,'cardSet',choices,leaf,teacher=>
        choices.findIndex(choice=>v3SameFee(choice,teacher,index=>equivalentCard(hand[index]))));
    }
  }
  if(request.type==='overflow'||request.type==='cardChoice') {
    const player=game.player(playerId), overflow=request.type==='overflow';
    // cardChoice indices (with or without validSets) and overflow refer to the
    // chooser's own hand; validSets are derived from card traits.
    const handIndices=true;
    const available=overflow?player.hand.map((_,index)=>index):[...request.valid];
    const count=overflow?Math.max(0,player.hand.length-player.handLimit):request.count;
    return setSelection({request,available,counts:request.validSets?unique(request.validSets.map(set=>set.length)):[count],
      validSets:request.validSets,canSelect:overflow?overflowChoices(game,playerId).canSelect:undefined,optional:!!request.optional,
      equivalence:v2&&handIndices?index=>{
        const card=(Array.isArray(request.cards)?request.cards:player.hand)[index];
        return v3 && card ? equivalentCard(card) : cardKey(game,playerId,card);
      }:null,autoSkip:v3});
  }
  if(request.type!=='action')return null;
  if(game.winner)return leaf(null);
  const state=game.turn.state;
  if(!state||state.playerId!==playerId||!game.turn.needsAction())throw new Error('Action requested outside active action phase');
  const player=game.player(playerId), normal=state.activationDone||state.completed;
  // Public subscriptions describe potential preparation, not proof that a
  // contextual filter will accept after earlier activation effects resolve.
  const activationSkillIds=()=>unique((game.triggers?.get(Timing.ACTIVATION,state)??[])
    .filter(entry=>entry.player.id===playerId).map(entry=>entry.definition.id));
  const cardEntries=normal?game.legalCards(playerId):[];
  const modeCache=new Map();
  const skillModes=entry=>{
    if(!modeCache.has(entry.skillId))modeCache.set(entry.skillId,(entry.spec.modes?.map(mode=>mode.value)??[undefined]).flatMap(mode=>{
      const detail=skillSpec(game,playerId,entry,mode);return detail?[{mode,...detail}]:[];
    }));
    return modeCache.get(entry.skillId);
  };
  const skills=game.legalSkillActions(playerId).filter(entry=>(normal||entry.spec.type==='special')&&skillModes(entry).length);
  // V3 root: every named mode of a hero skill is its own root option. Purely
  // numeric settings (counts, stone splits) stay as follow-up parameters.
  const modeGroup=(mode,skillId)=>rootModeGroup(skillId,mode);
  const rootGroups=entry=>{
    if(!v3)return [undefined];
    const groups=unique(skillModes(entry).map(detail=>modeGroup(detail.mode,entry.skillId)));
    return groups.includes(undefined)?[undefined]:groups;
  };
  // A split root summarizes only its own group's cards and targets, so roots of
  // one skill stay distinguishable even when the group name is new to the vocabulary.
  const summaryTargets = spec => spec.targets.length ? spec.targets : (spec.relatedTargets ?? []);
  const groupSummary=(entry,group)=>{
    if(group===undefined)return skillSummary([entry]);
    const modes=skillModes(entry).filter(detail=>modeGroup(detail.mode,entry.skillId)===group);
    return {skillIds:[entry.skillId],cardIds:unique(modes.flatMap(detail=>detail.available.map(card=>card.id))),
      targetIds:unique(modes.flatMap(detail=>summaryTargets(detail.spec)))};
  };
  const cardSummary=entries=>({cardIds:unique(entries.map(entry=>entry.card.id)),targetIds:unique(entries.flatMap(entry=>entry.targets))});
  const skillSummary=entries=>({skillIds:entries.map(entry=>entry.skillId),
    cardIds:unique(entries.flatMap(entry=>skillModes(entry).flatMap(detail=>detail.available.map(card=>card.id)))),
    targetIds:unique(entries.flatMap(entry=>skillModes(entry).flatMap(detail=>summaryTargets(detail.spec))))});
  function targets(command,spec,costCount,selected=[],required=null,onDone=leaf) {
    const counts=unique(targetCounts(spec,costCount).filter(n=>n>=0&&n<=spec.targets.length)).sort((a,b)=>a-b);
    if (v3) {
      const unordered=isOrderInvariantTargets(game,command.skillId);
      const canonicalTargets=ids=>unordered?spec.targets.filter(id=>ids.includes(id)):ids;
      if(!selected.length&&counts.length===1){
        const n=counts[0];
        if(n===0)return onDone({...command,targetIds:[]});
        if(unordered){
          const combos=combinations(spec.targets,n);
          if(combos.length===1)return onDone({...command,targetIds:combos[0]});
          if(combos.length<=20){
            const choices=combos.map(targetIds=>({...command,targetIds}));
            return node({...request,count:n,remainingCount:n},'targets',choices,value=>onDone(value),
              teacher=>choices.findIndex(value=>sameSet(value.targetIds,teacher.targetIds??[])),[],command);
          }
        }
      }
      const maxCount=Math.max(...counts);
      const done=counts.includes(selected.length);
      const extend=selected.length<maxCount?spec.targets.filter(id=>!selected.includes(id)):[];
      if(done&&!extend.length)return onDone({...command,targetIds:canonicalTargets(selected)});
      const choices=[...(done?[{...command,targetIds:canonicalTargets(selected),complete:true}]:[]),
        ...extend.map(id=>({...command,targetIds:[...selected,id]}))];
      if(choices.length===1){
        const only=choices[0];
        return only.complete?onDone({...command,targetIds:canonicalTargets(selected)})
          :targets(command,spec,costCount,only.targetIds,required,onDone);
      }
      const remainingCounts=counts.filter(n=>n>=selected.length&&n<=spec.targets.length).map(n=>n-selected.length);
      const stepRequest={...request,count:counts.length===1?counts[0]:null,
        remainingCount:remainingCounts.length===1?remainingCounts[0]:null,
        remainingCounts,remainingMin:Math.min(...remainingCounts),remainingMax:Math.max(...remainingCounts),
        selectedTargetIds:[...selected]};
      return node(stepRequest,'targets',choices,
        value=>value.complete?onDone({...command,targetIds:canonicalTargets(selected)})
          :targets(command,spec,costCount,value.targetIds,required,onDone),
        teacher=>{
          const wanted=teacher.targetIds??[];
          if(unordered){
            if(!contains(wanted,selected))return -1;
            if(sameSet(wanted,selected))return choices.findIndex(value=>value.complete);
            const nextId=extend.find(id=>wanted.includes(id));
            return choices.findIndex(value=>!value.complete&&value.targetIds.at(-1)===nextId);
          }
          if(!selected.every((id,index)=>wanted[index]===id))return -1;
          if(wanted.length===selected.length)return choices.findIndex(value=>value.complete);
          const nextId=wanted[selected.length];
          return choices.findIndex(value=>!value.complete&&value.targetIds.at(-1)===nextId);
        },[],{...command,targetIds:selected});
    }
    if(required===null){
      if(counts.length===1)return targets(command,spec,costCount,selected,counts[0],onDone);
      const choices=counts.map(targetCount=>({...command,targetCount}));
      return node(request,'targetCount',choices,value=>targets(command,spec,costCount,[],value.targetCount,onDone),
        teacher=>choices.findIndex(value=>value.targetCount===teacher.targetIds.length),[],command);
    }
    if(selected.length===required)return onDone({...command,targetIds:selected});
    const choices=spec.targets.filter(id=>!selected.includes(id)).map(id=>({...command,targetIds:[...selected,id]}));
    return node({...request,count:required,remainingCount:required-selected.length},'targets',choices,value=>targets(command,spec,costCount,value.targetIds,required,onDone),
      teacher=>choices.findIndex(value=>value.targetIds.every((id,index)=>id===teacher.targetIds[index])),[],{...command,targetCount:required,targetIds:selected});
  }
  function costs(command,detail,selected=[],onDone=null) {
    const {available,validCounts,predicate,feasible,spec}=detail;
    const finish=cmd=>onDone?onDone(cmd):targets(cmd,spec,selected.length);
    const done=validCounts.includes(selected.length)&&predicate(selected);
    let extend=available.filter(card=>!selected.includes(card)&&feasible([...selected,card]));
    const equivalent = v3 ? equivalentCard : card => cardKey(game,playerId,card);
    if(v2)extend=distinctBy(extend,equivalent);
    const sorted=cards=>available.filter(card=>cards.includes(card)).map(card=>card.id);
    if(done&&!extend.length)return finish({...command,cardIds:sorted(selected)});
    const choices=[...(done?[{...command,cardIds:sorted(selected),complete:true}]:[]),...extend.map(card=>({...command,cardIds:[...selected,card].map(c=>c.id)}))];
    if(v3&&choices.length===1){
      return choices[0].complete?finish({...command,cardIds:sorted(selected)})
        :costs(command,detail,[...selected,extend[0]],onDone);
    }
    const remainingCounts=validCounts.filter(count=>completion(available,count,selected,predicate)).map(count=>count-selected.length);
    const stepRequest={...request,count:validCounts.length===1?validCounts[0]:null,remainingCount:remainingCounts.length===1?remainingCounts[0]:null,
      remainingCounts,remainingMin:Math.min(...remainingCounts),remainingMax:Math.max(...remainingCounts),selectedIndices:selected.map(card=>player.hand.indexOf(card))};
    return node(stepRequest,'costCards',choices,value=>value.complete?
      finish({...command,cardIds:sorted(selected)}):costs(command,detail,value.cardIds.map(id=>available.find(card=>card.id===id)),onDone),
      raw=>{
        let teacher=raw;
        if(v2&&raw?.cardIds){
          const cards=raw.cardIds.map(id=>game.cards.get(id)).filter(Boolean);
          teacher={...raw,cardIds:alignEquivalent(cards,selected,equivalent).map(card=>card.id)};
        }
        if(sameSet(teacher.cardIds??[],selected.map(c=>c.id)))return choices.findIndex(value=>value.complete);
        let next=extend.find(card=>teacher.cardIds?.includes(card.id));
        if(!next&&v2){
          const wanted=new Set((teacher.cardIds??[]).map(id=>game.cards.get(id)).filter(card=>card&&!selected.includes(card))
            .map(equivalent));
          next=extend.find(card=>wanted.has(equivalent(card)));
        }
        return choices.findIndex(value=>!value.complete&&value.cardIds.at(-1)===next?.id);
      },choices.map(()=>({cardIds:available.map(card=>card.id),targetIds:command.targetIds??spec.targets})),{...command,cardIds:selected.map(card=>card.id)});
  }
  function shouldPackSkill(modes){
    const hasConstraint=modes.some(d=>Boolean(d.spec.cardsFilter));
    const maxCards=Math.max(0,...modes.flatMap(d=>d.validCounts));
    // Pack only fixed 2-card cross-card combinatorial fees; variable-length or
    // 3+ card fees (e.g. codex, dark deception) use autoregressive costs().
    if(hasConstraint&&(maxCards>=3||modes.some(d=>d.spec.cardCounts!=null||d.validCounts.length>1)))return false;
    if(!hasConstraint&&maxCards>=2)return false;
    const wideVariableTargets=modes.some(d=>{
      const tcs=unique(d.validCounts.flatMap(c=>targetCounts(d.spec,c).filter(n=>n>=0&&n<=d.spec.targets.length)));
      return tcs.length>1&&Math.max(0,...tcs)>=2&&d.spec.targets.length>3;
    });
    if(wideVariableTargets)return false;
    if(modes.length>1&&modes.some(d=>{
      const tcs=unique(d.validCounts.flatMap(c=>targetCounts(d.spec,c).filter(n=>n>=0&&n<=d.spec.targets.length)));
      const maxN=Math.max(0,...tcs);
      return maxN>=2||(maxN===1&&d.spec.targets.length>3&&!modes.every(m=>ELEMENTS.has(m.mode)));
    }))return false;
    return true;
  }
  function runDetail(command,detail){
    if(!v3)return costs(command,detail);
    const {spec,validCounts}=detail;
    const targetGroups=unique(validCounts.map(count=>
      key(unique(targetCounts(spec,count).filter(n=>n>=0&&n<=spec.targets.length)).sort((a,b)=>a-b))));
    if(!spec.targetCountsByCardCount&&targetGroups.length===1)
      return targets(command,spec,validCounts[0],[],null,withTargets=>costs(withTargets,detail,[],leaf));
    return costs(command,detail);
  }
  function oneSkill(entry,group){
    const modes=skillModes(entry).filter(detail=>group===undefined||modeGroup(detail.mode,entry.skillId)===group);
    if (v3 && shouldPackSkill(modes)) {
      const unordered=isOrderInvariantTargets(game,entry.skillId);
      const choices=v3SkillCompletions(entry.skillId,modes,equivalentCard,{unorderedTargets:unordered});
      if (choices) return packaged(choices,{type:'skill',skillId:entry.skillId},teacher=>choices.findIndex(choice=>
        choice.mode===teacher.mode &&
        (unordered ? sameSet(choice.targetIds,teacher.targetIds ?? []) : key(choice.targetIds)===key(teacher.targetIds ?? [])) &&
        v3SameFee(choice.cardIds,teacher.cardIds ?? [],id=>equivalentCard(game.cards.get(id)))));
    }
    const commands=modes.map(({mode})=>({type:'skill',skillId:entry.skillId,...(mode===undefined?{}:{mode})}));
    if(commands.length===1)return runDetail(commands[0],modes[0]);
    // V3: a named mode is already the root. What is left is a number (amount,
    // healing, cards), element+amount, or a stone composition.
    const stage=!v3?'mode':STONE_MODES.has(entry.skillId)?'fees':packStage(commands);
    return node(request,stage,commands,(value,i)=>runDetail(value,modes[i]),teacher=>commands.findIndex(value=>value.mode===teacher.mode),
      modes.map(detail=>({cardIds:detail.available.map(c=>c.id),targetIds:detail.spec.targets})),{type:'skill',skillId:entry.skillId});
  }
  function namedAttack(commands, prefix) {
    if (commands.length === 1) return leaf(commands[0]);
    const cardMatch = (sample, raw) => {
      if (!raw) return false;
      if (sample.index === raw.index) return true;
      const a = game.cards.get(sample.cardIds?.[0]);
      const b = game.cards.get(raw.cardIds?.[0]) ?? playableCards(player)[raw.index];
      return !!(a && b && equivalentCard(a) === equivalentCard(b));
    };
    const pickFee = (sub, prev) => {
      if (sub.length === 1) return leaf(sub[0]);
      return node(request, packStage(sub), sub, leaf, raw => bestIndex(sub, command =>
        Number(command.count === raw?.count) * 4 + Number(command.mode === raw?.mode) * 4
        + Number(v3SameFee(costOf(command) ?? [], costOf(raw ?? {}) ?? [], id => equivalentCard(game.cards.get(id)))) * 4),
        [], prev);
    };
    const pickTarget = (sub, prev) => {
      const byTarget = new Map();
      for (const command of sub) {
        if (!byTarget.has(command.targetId)) byTarget.set(command.targetId, []);
        byTarget.get(command.targetId).push(command);
      }
      const targetGroups = [...byTarget.values()];
      if (targetGroups.length === 1) return pickFee(targetGroups[0], prev);
      const allLeaves = targetGroups.every(list => list.length === 1);
      const choices = targetGroups.map(list => allLeaves ? list[0] : {
        type: 'play', skillId: list[0].skillId, index: list[0].index, targetId: list[0].targetId,
        cardIds: list[0].cardIds.slice(0, 1),
        ...(list[0].mode === undefined ? {} : { mode: list[0].mode }),
        ...(list[0].element ? { element: list[0].element } : {}),
      });
      const summaries = targetGroups.map(list => ({
        skillIds: [list[0].skillId],
        cardIds: unique(list.flatMap(c => c.cardIds)),
        targetIds: [list[0].targetId],
      }));
      return node(request, 'targets', choices, (value, index) => pickFee(targetGroups[index], value),
        raw => bestIndex(targetGroups, list => Number(list[0].targetId === raw?.targetId)),
        summaries, prev);
    };
    const byCard = new Map();
    for (const command of commands) {
      const id = key([command.index, command.element ?? null]);
      if (!byCard.has(id)) byCard.set(id, []);
      byCard.get(id).push(command);
    }
    const cardGroups = [...byCard.values()];
    if (cardGroups.length === 1) return pickTarget(cardGroups[0], prefix);
    const choices = cardGroups.map(list => ({
      type: 'play', skillId: list[0].skillId, index: list[0].index,
      cardIds: list[0].cardIds.slice(0, 1),
      ...(list[0].mode === undefined ? {} : { mode: list[0].mode }),
      ...(list[0].element ? { element: list[0].element } : {}),
    }));
    const summaries = cardGroups.map(list => ({
      skillIds: [list[0].skillId],
      cardIds: unique(list.flatMap(c => c.cardIds)),
      targetIds: unique(list.map(c => c.targetId)),
    }));
    return node(request, packStage(choices), choices, (value, index) => pickTarget(cardGroups[index], value),
      raw => bestIndex(cardGroups, list => Number(cardMatch(list[0], raw)) * 2 + Number(!raw?.element || list[0].element === raw.element)),
      summaries, prefix);
  }
  function packaged(commands, prefix, teacher) {
    if (commands.length === 1) return leaf(commands[0]);
    const match = teacher ?? (raw => bestIndex(commands, command =>
      Number(command.index === raw?.index) + Number(command.targetId === raw?.targetId)
      + Number(command.mode === raw?.mode) + Number(command.count === raw?.count)));
    const plans = v3 ? separableFee(commands) : null;
    if (plans) {
      const choices = plans.map(list => planOf(list[0]));
      return node(request, packStage(plans.map(list => list[0])), choices,
        (value, index) => node(request, packStage(plans[index]), plans[index], leaf,
          raw => bestIndex(plans[index], command => v3SameFee(costOf(command) ?? [], costOf(raw ?? {}) ?? [], id => equivalentCard(game.cards.get(id))) ? 1 : 0),
          [], value),
        raw => Math.max(0, plans.findIndex(list => list.includes(commands[match(raw)]))), [], prefix);
    }
    return node(request, packStage(commands), commands, leaf, match, [], prefix);
  }
  function skillChoice(){
    const entries=skills.map(entry=>({entry,modes:skillModes(entry)})).filter(item=>item.modes.length);
    const choices=entries.map(({entry})=>({type:'skill',skillId:entry.skillId}));
    return node(request,'skill',choices,(_,index)=>{
      const {entry,modes}=entries[index];
      const commands=modes.map(({mode})=>({type:'skill',skillId:entry.skillId,...(mode===undefined?{}:{mode})}));
      if(commands.length===1)return costs(commands[0],modes[0]);
      return node(request,'mode',commands,(value,i)=>costs(value,modes[i]),teacher=>commands.findIndex(value=>value.mode===teacher.mode),
        modes.map(detail=>({cardIds:detail.available.map(c=>c.id),targetIds:detail.spec.targets})),choices[index]);
    },teacher=>choices.findIndex(value=>value.skillId===teacher.skillId),entries.map(({entry})=>skillSummary([entry])));
  }
  let cardEntriesOverride=null;
  function playChoice(type){
    const legal=(cardEntriesOverride??cardEntries).filter(entry=>entry.card.type===type);
    const entryKey = entry => JSON.stringify([equivalentCard(entry.card), entry.targets]);
    const entries=v3 ? distinctBy(legal, entryKey) : legal;
    const choices=entries.map(entry=>({type:'play',index:entry.index}));
    return node(request,'card',choices,(value,index)=>{
      const targets=entries[index].targets.map(targetId=>({...value,targetId}));
      return node(request,'targets',targets,choice=>leaf(v3 && type==='attack' ? plainAttack(game,playerId,choice) : choice),
        teacher=>targets.findIndex(c=>c.targetId===teacher.targetId),[],value);
    },teacher=>{
      const entry=legal.find(e=>e.index===teacher.index);
      return entries.findIndex(e=>e.index===teacher.index || (v3 && entry && entryKey(e)===entryKey(entry)));
    },entries.map(entry=>cardSummary([entry])));
  }
  function activationIntent(){
    const attacks=game.legalCards(playerId).filter(entry=>entry.card.type==='attack');
    const spells=game.legalCards(playerId).filter(entry=>entry.card.type==='spell');
    const normalSkills=game.legalSkillActions(playerId).filter(entry=>['attack','spell'].includes(entry.spec.type));
    // An intention never removes a legal activation: unknown draws/forms can
    // supply a continuation not currently represented by a concrete card.
    const intents=[{type:'flexible'},...(attacks.length?[{type:'attack'}]:[]),...(spells.length?[{type:'spell'}]:[]),
      ...normalSkills.map(entry=>({type:'skill',skillId:entry.skillId}))];
    const choices=intents.map(intent=>({type:'activate',intent}));
    const potentialActivation=activationSkillIds();
    const intentSummary=intent=>{
      let summary;
      if(intent.type==='attack'||intent.type==='spell')summary=cardSummary(intent.type==='attack'?attacks:spells);
      else if(intent.type==='skill')summary=skillSummary(normalSkills.filter(entry=>entry.skillId===intent.skillId));
      else {
        const cards=cardSummary([...attacks,...spells]), abilities=skillSummary(normalSkills);
        summary={cardIds:unique([...cards.cardIds,...abilities.cardIds]),targetIds:unique([...cards.targetIds,...abilities.targetIds]),skillIds:abilities.skillIds};
      }
      return {...summary,skillIds:unique([...potentialActivation,...(summary.skillIds??[])]),potentialActivationSkillIds:potentialActivation};
    };
    return node(request,'intent',choices,leaf,teacher=>{
      const action=teacher.plan?.action??teacher;
      const intent=teacher.intent??(action.type==='skill'?{type:'skill',skillId:action.skillId}:action.type==='play'?{type:playableCards(player)[action.index]?.type}:null);
      return intent?Math.max(0,choices.findIndex(value=>key(value.intent)===key(intent))):0;
    },intents.map(intentSummary));
  }
  const routes=[];
  const add=(direction,next,summary={},extra={})=>routes.push({direction,next,summary,extra});
  if(state.completed)add('pass',()=>leaf({type:'pass'}));
  if(game.canRefreshUnableHand(playerId))add('refresh',()=>leaf({type:'refresh'}));
  // v2 root: real actions only. A hero with activation triggers chooses
  // 'activate' (then ordinary actions after resolution) or a special action.
  // A hero without them picks the ordinary action directly; the driver runs the
  // effect-free activation first. No intent layer, skills listed individually.
  // Two-step root (activate / special actions) only when one of the hero's
  // activation skills can actually fire now; otherwise single-layer root.
  const usableActivation=v2&&!v3&&!normal?game.activationChoices(playerId).filter(skill=>!skill.blockedReason).map(skill=>skill.id):[];
  // Effects of any player (e.g. provocation) may also fire at activation and
  // change which actions are legal, so the single-layer root requires that
  // nothing at all subscribes to this turn's activation.
  const activationEffects=v2&&!v3&&!normal?(game.triggers?.get(Timing.ACTIVATION,state)??[]).length:0;
  const activation=v3 && !normal ? v3ActivationMenu(game,playerId) : null;
  const v2Direct=v3 ? !!activation?.direct : v2&&!normal&&!usableActivation.length&&!activationEffects;
  const completeRoute = (commands, prefix) => packaged(commands, prefix);
  if (activation) {
    // Expose the same legal commands. Decide whether to activate before draw count.
    const routes=[];
    for(const route of activation.routes){
      const id=route.root.skillId;
      if(macroV3 && ['stealth','witchWrath','hopeFugue','preaching'].includes(id)){
        let group=routes.find(x=>x.root.skillId===id);
        if(!group){group={root:{skillId:id},commands:[]};routes.push(group);}
        group.commands.push(...route.commands);
      }else routes.push(route);
    }
    for (const {root,commands} of routes) {
      if(macroV3 && root.skillId==='holyContract'){
        const choices=unique(commands.map(x=>x.targetId)).map(targetId=>({type:'activate',skillId:root.skillId,targetId}));
        add('activate',()=>node(request,'targets',choices,
          target=>completeRoute(commands.filter(x=>x.targetId===target.targetId),target),
          raw=>choices.findIndex(x=>x.targetId===raw.targetId)),{targetIds:choices.map(x=>x.targetId),skillIds:[root.skillId],cardIds:[]},root);
        continue;
      }
      const summary = { skillIds:[root.skillId], targetIds:unique(commands.flatMap(c=>c.targetId == null ? [] : [c.targetId])),
        cardIds:unique(commands.flatMap(c=>c.cardIds ?? [])) };
      add('activate',()=>completeRoute(commands,{type:'activate',...root}),summary,root);
    }
    if (activation.skip && !activation.direct)
      add('activate',()=>leaf({type:'activate',mode:'skip'}),{},{mode:'skip'});
  } else if(!v3&&v2&&!normal&&(usableActivation.length||activationEffects)&&game.canActivate(playerId)){
    add('activate',()=>leaf({type:'activate'}),{skillIds:usableActivation,potentialActivationSkillIds:usableActivation});
  } else if(!v2&&game.canActivate(playerId)){
    const cards=cardSummary(game.legalCards(playerId)), abilities=skillSummary(game.legalSkillActions(playerId).filter(e=>e.spec.type!=='special'));
    add('activate',activationIntent,{cardIds:unique([...cards.cardIds,...abilities.cardIds]),targetIds:unique([...cards.targetIds,...abilities.targetIds]),
      skillIds:unique([...abilities.skillIds,...activationSkillIds()]),potentialActivationSkillIds:activationSkillIds()});
  }
  const ordinaryEntries=v2Direct?game.legalCards(playerId):cardEntries;
  if(v2Direct)cardEntriesOverride=ordinaryEntries;
  for(const type of ['attack','spell'])if(ordinaryEntries.some(entry=>entry.card.type===type))add(type,()=>playChoice(type),cardSummary(ordinaryEntries.filter(entry=>entry.card.type===type)));
  if (v3) for (const {skillId,commands} of attackDeclarations(game,playerId,ordinaryEntries,equivalentCard)) {
    for (const group of unique(commands.map(command=>modeGroup(command.mode,skillId)))) {
      const own=commands.filter(command=>modeGroup(command.mode,skillId)===group);
      const summary={skillIds:[skillId],cardIds:unique(own.flatMap(c=>c.cardIds)),targetIds:unique(own.map(c=>c.targetId))};
      add('attack',()=>namedAttack(own,{type:'play',skillId,...(group===undefined?{}:{mode:group})}),summary,{skillId,...(group===undefined?{}:{mode:group})});
    }
  }
  const rootSkills=v2Direct?game.legalSkillActions(playerId).filter(entry=>skillModes(entry).length):skills;
  if(v2)for(const entry of rootSkills)for(const group of rootGroups(entry))
    add('heroSkill',()=>oneSkill(entry,group),groupSummary(entry,group),{skillId:entry.skillId,...(group===undefined?{}:{mode:group})});
  else if(skills.length)add('heroSkill',skillChoice,skillSummary(skills));
  if(game.canDrawSpecial(playerId)){
    add('purchase',()=>leaf({type:'purchase'}));
    const choices=game.synthesisOptions(player.team).choices.map(gemCount=>({type:'synthesize',gemCount}));
    if(choices.length)add('synthesize',()=>node(request,'fees',choices,leaf,teacher=>choices.findIndex(value=>value.gemCount===teacher.gemCount)));
  }
  if(game.canRefine(playerId)){
    const stones=game.stoneCounts(player.team),choices=[];
    for(let gem=0;gem<=Math.min(2,stones.gem);gem++)for(let crystal=0;crystal<=Math.min(2,stones.crystal);crystal++)
      if(gem+crystal>=1&&gem+crystal<=2&&gem+crystal+player.energy.gem+player.energy.crystal<=game.getEnergyLimit(playerId))choices.push({type:'refine',stones:{gem,crystal}});
    if(choices.length)add('refine',()=>node(request,'fees',choices,leaf,teacher=>choices.findIndex(value=>value.stones.gem===teacher.stones.gem&&value.stones.crystal===teacher.stones.crystal)));
  }
  const choices=routes.map(({direction,extra})=>({type:'direction',direction,...extra}));
  if(v2Direct){
    // Sub-nodes of a directly chosen ordinary action see the teacher's planned
    // follow-up; a plan-less 'activate' answer falls back to the first option.
    const norm=command=>command?.type==='activate'?(command.plan?.action??command.intent??command):command;
    const wrap=n=>n.done?n:{...n,next:value=>wrap(n.next(value)),
      teacherIndex:command=>{const c=norm(command);return c?.type==='activate'?0:n.teacherIndex(c);}};
    for(const route of routes){const next=route.next;route.next=()=>wrap(next());}
  }
  if(v2){
    // Rule teachers may answer 'activate' with a planned follow-up action.
    const resolveTeacher=teacher=>teacher?.type==='activate'&&v2Direct?(teacher.plan?.action??teacher.intent??teacher):teacher;
    return node(request,'direction',choices,(_,index)=>routes[index].next(),raw=>{
      const teacher=resolveTeacher(raw);
      if(v3 && !v2Direct && !normal && (teacher?.type==='activate' || teacher?.type==='play')) {
        const id=teacher?.skillId ?? teacher?.plan?.activationSkill;
        const idx=choices.findIndex(c=>c.direction==='activate' && (id ? c.skillId===id : c.mode==='skip'));
        if(idx>=0)return idx;
      }
      if(teacher?.type==='activate')return v2Direct?Math.max(0,choices.findIndex(c=>['attack','spell','heroSkill'].includes(c.direction)))
        :choices.findIndex(c=>c.direction==='activate');
      const ordinary=teacher.type==='play'||(teacher.type==='skill'&&game.skillActionSpec(playerId,teacher)?.type!=='special');
      if(ordinary&&!normal&&!v2Direct)return choices.findIndex(c=>c.direction==='activate');
      if(teacher.type==='play'){
        const attackSkill=teacher.skillId??teacher.declaration?.skillId;
        if(v3&&attackSkill){
          const group=modeGroup(teacher.mode,attackSkill);
          const named=choices.findIndex(c=>c.direction==='attack'&&c.skillId===attackSkill&&(c.mode===undefined||c.mode===group));
          if(named>=0)return named;
        }
        return choices.findIndex(c=>c.direction===playableCards(player)[teacher.index]?.type&&!c.skillId);
      }
      if(teacher.type==='skill'){
        const group=modeGroup(teacher.mode,teacher.skillId);
        return choices.findIndex(c=>c.direction==='heroSkill'&&c.skillId===teacher.skillId&&(c.mode===undefined||c.mode===group));
      }
      return choices.findIndex(c=>c.direction===teacher.type);
    },routes.map(route=>route.summary));
  }
  return node(request,'direction',choices,(_,index)=>routes[index].next(),teacher=>{
    const ordinary=teacher.type==='play'||(teacher.type==='skill'&&game.skillActionSpec(playerId,teacher)?.type!=='special');
    const direction=game.canActivate(playerId)&&ordinary?'activate':teacher.type==='play'?playableCards(player)[teacher.index]?.type:teacher.type==='skill'?'heroSkill':teacher.type;
    return choices.findIndex(value=>value.direction===direction);
  },routes.map(route=>route.summary));
}

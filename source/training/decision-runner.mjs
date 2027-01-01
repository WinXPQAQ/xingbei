import { forcedMagicArcherRefine, allowsMagicArcherAiAction, forcedMagicArcherAiChoice } from '../src/heroes/magic-archer/ai.js';
import { buildDecisionSpace, DECISION_MODE_V3 } from './decision-space.mjs';
import { actionCandidates, decisionCandidates } from './candidates.mjs';

function ordinaryChoice(request, candidate) {
  if (request.type === 'action')
    return !candidate?.skillId && !['heroSkill', 'skill', 'refine'].includes(candidate?.direction ?? candidate?.type);
  // A skill can cause a normal heal, response or overflow without owning that
  // new decision. Inspect the request itself, not the surrounding context.
  if (['healing', 'response', 'overflow', 'weakness', 'bindingChoice'].includes(request.type)) return true;
  if (request.type === 'energyChoice') return false;
  return request.skillId == null;
}

// 0=ordinaryPlay, 1=econ(purchase/synthesize), 2=refine, 3=activate, 4=heroSkill, 5=other
function candidateFamily(request, candidate) {
  if (request.type === 'action') {
    const tag = candidate?.direction ?? candidate?.type;
    if (tag === 'refine') return 2;
    if (tag === 'purchase' || tag === 'synthesize') return 1;
    if (tag === 'activate') return 3;
    if (tag === 'heroSkill' || tag === 'skill' || candidate?.skillId != null) return 4;
    if (tag === 'play' || tag === 'attack' || tag === 'spell') return 0;
    return 5;
  }
  if (request.skillId === 'activationRoute') return 3;
  if (['healing', 'response', 'overflow', 'weakness', 'bindingChoice'].includes(request.type)) return 0;
  if (request.skillId != null) return 4;
  return 5;
}

// A scope lasts for one engine request. Only the final command leaves this
// function; partial choices never move cards or advance the engine.
export async function resolveDecision(game, playerId, request, select, {
  hierarchical = true, macroV3 = false,
  mode = 'hierarchical-v1',
  measureCandidates = operation => operation(),
} = {}) {
  const decisionScope = {};
  const v3 = mode === DECISION_MODE_V3;
  async function choose(current, candidates, extra = {}) {
    if (!v3 && request.type === 'action') {
      const indices=candidates.flatMap((candidate,index)=>allowsMagicArcherAiAction(game,playerId,candidate)?[index]:[]);
      if(indices.length!==candidates.length) {
        const originalTeacher=extra.teacherIndex;
        candidates=indices.map(index=>candidates[index]);
        extra={...extra,summaries:extra.summaries?indices.map(index=>extra.summaries[index]):undefined,
          teacherIndex:originalTeacher?command=>indices.indexOf(originalTeacher(command)):undefined};
        if(candidates.length===1)current={...current,required:true};
      }
    }
    if (!candidates.length) throw new Error(`Empty candidates: ${current.type}`);
    // V3: the engine settles how personal energy is paid. Crystal first, a gem
    // only when no crystal is available; the network never sees this question.
    if (v3 && current.type === 'energyChoice' && candidates.length > 1) {
      candidates = [candidates.reduce((best, value) => value.crystal > best.crystal ? value : best)];
      current = { ...current, required: true };
    }
    const ownTeam = game.player(playerId).team;
    const routing = v3 ? {
      v3: {
        hero: game.player(playerId).hero.id,
        form: game.player(playerId).hero.state.form ?? null,
        ordinary: candidates.map(value => ordinaryChoice(current, value)),
        roster: Array.from({ length: 6 }, (_, offset) => game.player((playerId + offset) % 6).hero.id),
        teams: Array.from({ length: 6 }, (_, offset) => game.player((playerId + offset) % 6).team === ownTeam ? 0 : 1),
        actionFamily: candidates.map(value => candidateFamily(current, value)),
      },
    } : {};
    const index = await select({ game, playerId, request: current, candidates,
      rootRequest: request, decisionScope, ...extra, ...routing });
    if (!Number.isInteger(index) || index < 0 || index >= candidates.length) {
      throw new Error(`Invalid candidate index ${index}`);
    }
    return candidates[index];
  }

  // Explicit AI curriculum constraint, not a rule-level loss of legal actions.
  if (!v3) {
    const forced = request.type === 'action' ? forcedMagicArcherRefine(game, playerId) : null;
    if (forced) return choose({...request, required:true}, [forced]);
    const forcedChoice=forcedMagicArcherAiChoice(game,playerId,request);
    if(forcedChoice!==undefined)return choose({...request,required:true},[forcedChoice]);
  }
  let node = hierarchical ? measureCandidates(() => buildDecisionSpace(game, playerId, request, { mode, macroV3 })) : null;
  if (node) {
    while (!node.done) {
      const value = await choose(node.request, node.candidates,
        { summaries: node.summaries, teacherIndex: node.teacherIndex });
      node = measureCandidates(() => node.next(value));
    }
    return node.value;
  }
  const candidates = measureCandidates(() => request.type === 'action'
    ? actionCandidates(game, playerId) : decisionCandidates(game, request));
  return choose(request, candidates);
}

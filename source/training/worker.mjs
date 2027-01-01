import {captureSnapshot as s9Snapshot} from './entity/snapshot.mjs';
import {teamWindow,stoneMustKind,cupWarn,paidOptions,TEAM_COORD_V42_SENTINEL} from './entity/s9-coord.mjs';
import {macro as v2Macro,counters as v2Counters} from './entity/y-v2.mjs';
import {macro,counters} from './entity/macro-solvers.mjs';
import { createInterface } from 'node:readline';
import { driveGame } from './driver.mjs';
import { DECISION_MODE_V2, DECISION_MODE_V3 } from './decision-space.mjs';
import { driveSageDrill, SAGE_DRILL, SAGE_POISON_DRILL } from './entity/sage-drill.mjs';
import { encodeDecision } from './observation.mjs';
import { createEntityEncoder, ENTITY_SCHEMA, TACTICAL_V34_SENTINEL, CARD_COUNT_V36_SENTINEL, TACTICAL_V38_SENTINEL, REFINE_V41_SENTINEL, OBS_V40_SENTINEL, HISTORY_V40_SENTINEL, HISTORY_V40_LEGACY_SENTINEL, CLEAN_MISSING_V40_SENTINEL } from './entity/observation.mjs';
import { encodeTensorWire } from './entity/binary-wire.mjs';
import { createWireEncoder } from './entity/wire.mjs';
import { enrichPreview } from './preview.mjs';
import { selectEntityDecision } from './entity/decisions.mjs';
import { teacherIndex } from './teacher.mjs';
import { takeLegacyCoverage } from './legacy/policy.mjs';
import { firstSageRefinement, removeExerciseObjective } from './entity/sage-transfer.mjs';
import { createBranchControl } from './entity/branch.mjs';
import { handLabels, poolCounts, privilegedState } from './entity/belief.mjs';

// JSON control headers may be followed by a length-delimited numeric payload.
// Each worker runs one game at a time; launch
// several workers and batch their pending decisions in the Python learner.
let running = false, waiting = null, sequence = 0;
const send = (value, body = null) => {
  process.stdout.write(JSON.stringify(value) + '\n');
  if (body) process.stdout.write(body);
};
createInterface({ input: process.stdin }).on('line', async line => {
  try {
    const message = JSON.parse(line);
    if (message.type === 'select') {
      if (!waiting || waiting.id !== message.id) throw new Error('Stale or unsolicited selection');
      const pending = waiting; waiting = null;
      pending.resolve(
        message.stopSearch ? { index: message.index, stopSearch: true }
          : message.stopRollout ? { index: message.index, stopRollout: true }
          : message.index
      );
      return;
    }
    if (message.type !== 'start' || running) throw new Error('Expected start while idle');
    if (message.schema && ![2, ENTITY_SCHEMA].includes(message.schema)) throw new Error('Unsupported observation schema');
    if (message.schema === ENTITY_SCHEMA && (message.baseline || message.seatBaselines)) throw new Error('Legacy residual baseline is incompatible with entity schema');
    if (message.schema === ENTITY_SCHEMA && message.teacher) throw new Error('Hierarchical teacher labels require a teacher-executed path; use collect-all or teacher seat policies');
    if (message.wire && (!['sparse-v1', 'sparse-delta-v1', 'tensor-v1'].includes(message.wire) || message.schema !== ENTITY_SCHEMA)) throw new Error('Unsupported wire format');
    const tensorWire = message.wire === 'tensor-v1';
    const vocabMap = message.vocabularies ?? (message.vocabulary ? { current: message.vocabulary } : {});
    const encoders = Object.fromEntries(Object.entries(message.vocabularies ?? {current:message.vocabulary}).map(([key,vocabulary]) => [key,message.wire ? createWireEncoder(vocabulary, { borrowTokens: tensorWire, delta: message.wire === 'sparse-delta-v1', cachePrefix:process.env.XINGBEI_PREFIX_CACHE==='1' }) : value=>value]));
    const tacticalV34ByModel = Object.fromEntries(Object.entries(vocabMap).map(([key, vocabulary]) => [key, Array.isArray(vocabulary) && vocabulary.includes(TACTICAL_V34_SENTINEL)]));
    const cardCountV36ByModel = Object.fromEntries(Object.entries(vocabMap).map(([key, vocabulary]) => [key, Array.isArray(vocabulary) && vocabulary.includes(CARD_COUNT_V36_SENTINEL)]));
    const tacticalV38ByModel = Object.fromEntries(Object.entries(vocabMap).map(([key, vocabulary]) => [key, Array.isArray(vocabulary) && vocabulary.includes(TACTICAL_V38_SENTINEL)]));
    const refineV41ByModel = Object.fromEntries(Object.entries(vocabMap).map(([key, vocabulary]) => [key, Array.isArray(vocabulary) && vocabulary.includes(REFINE_V41_SENTINEL)]));
    const obsV40ByModel = Object.fromEntries(Object.entries(vocabMap).map(([key, vocabulary]) => [key, Array.isArray(vocabulary) && vocabulary.includes(OBS_V40_SENTINEL)]));
    const historyV40ByModel = Object.fromEntries(Object.entries(vocabMap).map(([key, vocabulary]) => [key, Array.isArray(vocabulary) && vocabulary.includes(HISTORY_V40_SENTINEL)]));
    const keepLegacyHistory32ByModel = Object.fromEntries(Object.entries(vocabMap).map(([key, vocabulary]) => [key, Array.isArray(vocabulary) && vocabulary.includes(HISTORY_V40_LEGACY_SENTINEL)]));
    const cleanMissingByModel = Object.fromEntries(Object.entries(vocabMap).map(([key, vocabulary]) => [key, Array.isArray(vocabulary) && vocabulary.includes(CLEAN_MISSING_V40_SENTINEL)]));
    const enablePublicFaceMemory = Object.values(cardCountV36ByModel).some(Boolean) || message.config.cardCountV36 === true || message.config.enablePublicFaceMemory === true;
    const entityEncoders = new Map();
    const getEntityEncoder = (tacticalV34, cardCountV36, tacticalV38 = false, refineV41 = false, obsV40 = false, historyV40 = false, keepLegacyHistory32 = false, cleanUnansweredMissing = false, teamCoordV42 = false) => {
      const k = `${teamCoordV42}:${tacticalV34 ? 1 : 0}:${cardCountV36 ? 1 : 0}:${tacticalV38 ? 1 : 0}:${refineV41 ? 1 : 0}:${obsV40 ? 1 : 0}:${historyV40 ? 1 : 0}:${keepLegacyHistory32 ? 1 : 0}:${cleanUnansweredMissing ? 1 : 0}`;
      if (!entityEncoders.has(k)) {
        entityEncoders.set(k, createEntityEncoder({ borrowTokens: tensorWire, tacticalV34, cardCountV36, tacticalV38, refineV41, obsV40, historyV40, keepLegacyHistory32, cleanUnansweredMissing, teamCoordV42 }));
      }
      return entityEncoders.get(k);
    };
    const forcedChoices = {};
    const macroStats=message.config.yV2?v2Counters():counters();
    const sageTransfer = { refined: false, decisions: 0 };
    const branch = message.config.branch ? createBranchControl(message.config.branch) : null;
    const profiling=message.config.profile===true;
    const pipeline={entityMs:0,packMs:0,wireMs:0,teacherMs:0,modelWaitMs:0};
    const cpuStarted=profiling?process.cpuUsage():null;
    const elapsedStarted=profiling?performance.now():0;
    const timed=(key,operation)=>{
      if(!profiling)return operation();
      const start=performance.now(),cpuStart=process.cpuUsage();
      try{return operation();}finally{
        pipeline[key]+=performance.now()-start;
        const cpu=process.cpuUsage(cpuStart),cpuKey=key.replace(/Ms$/,'CpuMs');
        pipeline[cpuKey]=(pipeline[cpuKey]??0)+(cpu.user+cpu.system)/1000;
      }
    };
    const requestIds = new WeakMap();
    let nextRequestId = 0;
    takeLegacyCoverage();
    running = true;
    try {
      if (message.config.exercise && ![SAGE_DRILL, SAGE_POISON_DRILL].includes(message.config.exercise)) throw new Error('Unknown exercise');
      const driver = [SAGE_DRILL, SAGE_POISON_DRILL].includes(message.config.exercise) ? driveSageDrill : driveGame;
      const requestedMode = message.config.decisionMode;
      const decisionMode = message.schema === ENTITY_SCHEMA
        ? [DECISION_MODE_V2, DECISION_MODE_V3].includes(requestedMode) ? requestedMode : 'hierarchical-v1'
        : 'flat';
      const policyForSeat = playerId => message.seatPolicies?.[playerId] ?? 'model';
      const allV3 = message.config.allSeatsV3 === true;
      const mixedV3 = message.config.mixedSeatsV3 === true;
      if (allV3 && mixedV3)
        throw new Error('allSeatsV3 and mixedSeatsV3 are mutually exclusive');
      const v3AllSeats = allV3 || mixedV3;
      if (allV3 && (decisionMode !== DECISION_MODE_V3 || message.seatPolicies?.length !== 6 || !message.seatPolicies.every(p => p === 'model' || p.startsWith('model:'))))
        throw new Error('All-seat V3 requires neural policies at all seats');
      if (mixedV3 && (decisionMode !== DECISION_MODE_V3 || message.seatPolicies?.length !== 6))
        throw new Error('Mixed-seat V3 requires hierarchical-v3 and six seat policies');
      const heroRoutes = {};
      // The trained form of each seat; a focal non-starting specialist (Lawgiver)
      // starts as another hero (Cardinal) and owns only its own form's decisions.
      const seatForm = id => id === message.config.focusSeat && message.config.focusForm
        ? message.config.focusForm : message.config.heroIds[id];
      if (v3AllSeats && message.config.menuVersion !== 'hero-menus-v3.3')
        throw new Error('Training menu version mismatch');
      const seatDecisionModes = decisionMode === DECISION_MODE_V3
        ? Array.from({ length: 6 }, (_, id) => v3AllSeats || policyForSeat(id) === 'model' || policyForSeat(id) === 'handwritten-v3' ? DECISION_MODE_V3 : DECISION_MODE_V2)
        : null;
      if (seatDecisionModes && (message.config.exercise || message.config.gemPolicy))
        throw new Error('V3 requires the full-game learner route');
      // Search rollouts run from resampled hidden states; a rule failure there
      // invalidates that one rollout (archived by the driver), not the batch.
      const tolerate = message.config.resample != null || message.config.tolerateFailures === true;
      let neuralSteps = 0, stepLimited = false;
      const limit = message.config.rolloutMaxSteps;
      const audit={hidden:0,missingSageContext:0,claims:[]};
      const Engine=message.config.yIndependent==='cli'?(await import('./entity/y-replay.mjs')).Game:undefined;
      let s9Start;
      const s9Turn = message.config.s9Capture ? game => {
        s9Start = {snapshot:s9Snapshot(game), publicFaceMemory:game.publicFaceMemory.toJSON()};
      } : null;
      const result = await driver({ ...message.config, Engine, enablePublicFaceMemory, decisionMode, seatDecisionModes }, async input => {
        const currentHero = input.game.player(input.playerId).hero.id;
        const changedOwner = v3AllSeats && currentHero !== seatForm(input.playerId);
        const seatTransforms = message.config.seatTransformPolicies?.[String(input.playerId)] ?? message.config.seatTransformPolicies?.[input.playerId];
        const policy = !changedOwner
          ? policyForSeat(input.playerId)
          : mixedV3
            ? (seatTransforms?.[currentHero] ?? policyForSeat(input.playerId))
            : message.config.transformPolicies?.[currentHero];
        if (v3AllSeats && (!policy || input.v3?.hero !== currentHero))
          throw new Error(`Missing V3 route at seat ${input.playerId} for ${currentHero}`);
        if (allV3 && message.config.handwrittenComparison === true && policy === 'model' &&
            input.playerId === message.config.focusSeat) {
          const route = [input.playerId, currentHero, 'handwritten-v3'].join('/');
          heroRoutes[route] = (heroRoutes[route] ?? 0) + 1;
          return timed('teacherMs', () => teacherIndex(input, 'handwritten-v3'));
        }
        if (policy !== 'model' && !policy.startsWith('model:')) {
          if (v3AllSeats) {
            const route = [input.playerId, currentHero, policy].join('/');
            heroRoutes[route] = (heroRoutes[route] ?? 0) + 1;
          }
          return timed('teacherMs',()=>teacherIndex(input, policy));
        }
        let recordNode = null, searchGate = null;
        if (branch && branch.owns(input.playerId)) {
          const step = branch.step(input);
          if (step.index !== undefined) return step.index;
          recordNode = step.record ?? null;
          searchGate = step.gate ?? null;
        }
        const mustKind = message.config.s9Capture && message.config.s9CaptureV2 === true &&
          !recordNode && !searchGate && !input.rolloutLeaf ? stoneMustKind(input) : null;
        let captureMacro = null;
        if(!recordNode && !searchGate && !input.rolloutLeaf &&
           (message.config.macroSeats?.includes(input.playerId) ||
            (message.config.winSeats?.includes(input.playerId)&&input.request.stage==='direction'))){
          const index=(message.config.yV2 || (message.config.yOldHeal && input.request.type==='healing'))?v2Macro(input,macroStats):macro(input,macroStats);
          if(message.config.yIndependent){
            const {game:g,playerId:id,request:r}=input;
            const shadow=Object.create(g);
            shadow.deck=[...g.deck].reverse();
            shadow.players=g.players.map(q=>q.id===id?q:Object.assign(Object.create(q),{hand:q.hand.map(()=>({name:'hidden'}))}));
            if(macro({...input,game:shadow},counters())!==index)throw Error('hidden mismatch');
            audit.hidden++;
            if(currentHero==='sage'&&r.type==='healing'&&!r.context?.skillId&&r.context?.amount>3&&index!==null)
              {
                audit.missingSageContext++;
                if(['arcaneCodex','holyCodex'].includes(g.auditDamageSkill)){
                  const counts=counters();
                  const alternative=macro({...input,request:{...r,context:{...r.context,skillId:g.auditDamageSkill}}},counts);
                  if(counts.codexHeal)audit.degraded=(audit.degraded??0)+1;
                  if(index!==alternative)audit.changed=(audit.changed??0)+1;
                }
              }
            if(input.candidates[index]?.direction==='synthesize')audit.claims.push([input.turn,g.player(id).team]);
            if(input.candidates[index]?.direction==="synthesize")audit.before={hero:currentHero,room:g.player(id).handLimit-g.player(id).hand.length,morale:g.teams[g.player(id).team].morale,cups:g.teams[g.player(id).team].cups};
          }
          if (index !== null) {
            if (!mustKind) return index;
            captureMacro = index;
          }
        }
        if (captureMacro === null && policy === 'model' && message.config.sageRefineFirst === true) {
          const forced = firstSageRefinement(input, sageTransfer);
          if (forced !== null) return forced;
        }
        // Keep driveGame.pick in the path so forced choices remain replayable.
        // No observation, GPU request or policy-gradient sample is necessary.
        if (message.schema === ENTITY_SCHEMA && input.candidates.length === 1 && !recordNode && !searchGate && !input.rolloutLeaf) {
          const kind = [input.request.type, input.request.stage ?? 'complete'].join('/');
          forcedChoices[kind] = (forcedChoices[kind] ?? 0) + 1;
          return 0;
        }
        // Only pending network choices count. Forced replay, macros and
        // singleton decisions above consume no inference budget.
        if (message.config.resample && !input.rolloutLeaf && !recordNode && !searchGate &&
            Number.isSafeInteger(limit) && limit > 0 && neuralSteps >= limit) {
          input.rolloutLeaf = true;
          stepLimited = true;
        }
        // Optional gem specialist: the learner seat's decisions while it holds
        // at least one gem are answered by another network (same observation).
        const gemRoute = policy === 'model' && message.config.gemPolicy &&
          input.game.player(input.playerId).energy.gem > 0;
        const actorKey = policy === 'model' ? (gemRoute ? message.config.gemPolicy : 'current') : policy.slice(6);
        // Select the leaf vocabulary before encoding, including on an opponent turn.
        const modelKey = input.rolloutLeaf && message.config.resample
          ? message.config.leafModel ?? actorKey : actorKey;
        if (v3AllSeats) {
          const route = [input.playerId, currentHero, modelKey].join('/');
          heroRoutes[route] = (heroRoutes[route] ?? 0) + 1;
        }
        const pack = message.wire ? encoders[modelKey] : (value => value);
        if (!pack) throw new Error('Unknown network route');
        const fullTeacher = message.teacher ? teacherIndex(input, message.teacher) : null;
        const useTacticalV34 = Object.prototype.hasOwnProperty.call(tacticalV34ByModel, modelKey)
          ? tacticalV34ByModel[modelKey]
          : message.config.tacticalV34 === true;
        const useCardCountV36 = Object.prototype.hasOwnProperty.call(cardCountV36ByModel, modelKey)
          ? cardCountV36ByModel[modelKey]
          : message.config.cardCountV36 === true;
        const useTacticalV38 = Object.prototype.hasOwnProperty.call(tacticalV38ByModel, modelKey)
          ? tacticalV38ByModel[modelKey]
          : message.config.tacticalV38 === true;
        const useRefineV41 = refineV41ByModel[modelKey] ?? (message.config.refineV41 === true);
        const useObsV40 = Object.prototype.hasOwnProperty.call(obsV40ByModel, modelKey)
          ? obsV40ByModel[modelKey]
          : message.config.obsV40 === true;
        const useHistoryV40 = Object.prototype.hasOwnProperty.call(historyV40ByModel, modelKey)
          ? historyV40ByModel[modelKey]
          : message.config.historyV40 === true;
        const useKeepLegacyHistory32 = Object.prototype.hasOwnProperty.call(keepLegacyHistory32ByModel, modelKey)
          ? keepLegacyHistory32ByModel[modelKey]
          : message.config.keepLegacyHistory32 === true;
        const useCleanMissing = Object.prototype.hasOwnProperty.call(cleanMissingByModel, modelKey)
          ? cleanMissingByModel[modelKey]
          : message.config.cleanUnansweredMissing === true;
        const encodeForModel = getEntityEncoder(useTacticalV34, useCardCountV36, useTacticalV38, useRefineV41, useObsV40, useHistoryV40, useKeepLegacyHistory32, useCleanMissing, vocabMap[modelKey]?.includes(TEAM_COORD_V42_SENTINEL));
        const query = (input, teacher) => {
          const observation = timed('entityMs',()=>message.schema === ENTITY_SCHEMA ? encodeForModel(input) : encodeDecision(input));
          if (message.schema === ENTITY_SCHEMA && message.config.exercise && message.config.hideExerciseObjective === true) {
            removeExerciseObjective(observation);
          }
          const baselineVersion = message.seatBaselines?.[input.playerId] ?? message.baseline;
          if (baselineVersion && !['v1.5','experimental/hero-foundation-1'].includes(baselineVersion)) throw new Error('Unsupported baseline');
          const baseline = baselineVersion ? teacherIndex(input, baselineVersion) : null;
          if (baselineVersion) enrichPreview(observation);
          neuralSteps++;
          const id = ++sequence;
          return new Promise(resolve => {
            let sentAt;
            waiting = { id, resolve:value=>{
              if(profiling)pipeline.modelWaitMs+=performance.now()-sentAt;
              resolve(value);
            } };
            const packed = timed('packMs',()=>pack(observation));
            const scope = input.decisionScope ?? input.request;
            if (!requestIds.has(scope)) requestIds.set(scope, ++nextRequestId);
            const team = input.game.player(input.playerId).team;
            const otherTeam = team === 'red' ? 'blue' : 'red';
            // Belief training labels: true hands of the other seats, attached only to
            // the learner's top-level action decisions. Never encoded into observations.
            const beliefRecord = !recordNode && message.config.beliefLabels === true && modelKey === 'current' &&
              input.request.type === 'action' && input.request.stage === 'direction'
              ? { belief: handLabels(input.game, input.playerId), pool: poolCounts(input.game, input.playerId) } : null;
            const isRolloutLeaf = input.rolloutLeaf === true && message.config.resample != null;
            const rolloutLeafMeta = isRolloutLeaf ? {
              seat: input.playerId,
              sign: input.game.player(input.playerId).team === input.game.player(message.config.resample.seat).team ? 1 : -1,
              valueMode: message.config.rolloutValueMode ?? 'priv',
            } : null;
            // Omniscient CTDE critic & auxiliary belief bundle: strictly outside observation,
            // attached only during learner training collection or inside resampled imagined rollout leaves.
            const privileged = !recordNode && (
              (modelKey === 'current' && message.config.privilegedCritic === true) ||
              (isRolloutLeaf && rolloutLeafMeta.valueMode === 'priv')
            ) ? privilegedState(input.game, input.playerId) : null;
            const window = mustKind ? 'stone_must' : message.config.s9Capture ? teamWindow(input,observation) : null;
            const header = { type: 'decision', id, seat: input.playerId, modelKey, teacher, baseline,
              ...(input.v3 && (v3AllSeats || modelKey === 'current') ? { v3: input.v3 } : {}),
              ...(recordNode ?? beliefRecord ? { record: recordNode ?? beliefRecord } : {}),
              ...(searchGate ? { searchGate } : {}),
              ...(rolloutLeafMeta ? { rolloutLeaf: rolloutLeafMeta } : {}),
              ...(privileged ? { privileged } : {}),
              ...(input.cfRoot && modelKey === 'current' ? {record:input.cfRoot} : {}),
              ...(window ? {record:{...s9Start,window,seat:input.playerId,prefix:input.turnPrefix(),
                ...(mustKind ? {mustKind, macroChoice:captureMacro} : {}),
                requestType:input.request.type,stage:input.request.stage,
                skill:observation.entities[observation.question].categorical.skill}} : {}),
              ...(input.refine ? {refine:input.refine} : {}),
              learning: { requestId: requestIds.get(scope),
                ...(message.config.s8bV2 ? {
                  refineIndex:input.request.stage==='direction'?input.candidates.findIndex(c=>c.direction==='refine'):-1,
                  cupWarn:cupWarn(input.game),
                  teamKLFree:observation.candidates.some(c=>c.numbers.candAllyHighRiskMissing || c.numbers.candSynthStarvesNextAlly)
                    || ['gospelHealing','ragingTide'].includes(observation.entities[observation.question].categorical.skill),
                  crisis:Object.values(input.game.teams).some(t=>t.cups>=4||t.morale<=2) ||
                    observation.candidates.some(c=>c.numbers?.candImmediateSynthWin),
                  paidOptions:paidOptions(input),
                  hero:currentHero,
                } : {}),
                ownMorale: input.game.teams[team].morale,
                enemyMorale: input.game.teams[otherTeam].morale } };
            if (message.wire === 'tensor-v1') {
              const frame = timed('wireMs',()=>encodeTensorWire(packed));
              send({ ...header, observation: frame.observation, binaryBytes: frame.body.length }, frame.body);
            } else send({ ...header, observation: packed });
            if(profiling)sentAt=performance.now();
          });
        };
        if (captureMacro !== null) {
          // The instant-win macro would otherwise bypass recording. Its live
          // choice still wins over the network prediction for this harvest.
          await query(input, null);
          return captureMacro;
        }
        if (recordNode) {
          // The observation is stored by the learner; the answer is unused.
          await query(input, null);
          branch.stop('node');
        }
        if (searchGate) {
          const reply = await query(input, null);
          if (reply && typeof reply === 'object' && reply.stopSearch) {
            branch.markNode(searchGate);
            branch.stop('node');
          }
          return typeof reply === 'object' ? reply.index : reply;
        }
        if (input.rolloutLeaf === true && message.config.resample != null) {
          const reply = await query(input, null);
          if (reply && typeof reply === 'object' && reply.stopRollout) {
            const err = new Error('Rollout leaf reached');
            err.branchStop = 'rolloutLeaf';
            throw err;
          }
          return typeof reply === 'object' ? reply.index : reply;
        }
        return message.schema === ENTITY_SCHEMA ? selectEntityDecision(input, query, { teacher: fullTeacher }) : query(input, fullTeacher);
      }, null, s9Turn).catch(error => {
        if (!tolerate) throw error;
        return { seed: message.config.seed, heroIds: message.config.heroIds, failed: true,
          error: String(error?.message ?? error).slice(0, 300), terminated: false, truncated: true,
          winner: null, rewards: null, forcedUsed: -1, engineRequests: 0, replayedEngineRequests: 0 };
      });
      if(profiling){
        const cpu=process.cpuUsage(cpuStarted);
        pipeline.cpuMs=(cpu.user+cpu.system)/1000;
        pipeline.elapsedMs=performance.now()-elapsedStarted;
      }
      if(message.config.yIndependent){
        audit.turns=result.turns; audit.finish=result.finish;
        audit.misses=audit.claims.filter(([turn,team])=>turn!==result.turns||team!==result.winner||!(['cup','synthesize'].includes(result.finish)||(Engine&&result.finish==='directMorale'))).length;
        result.audit=audit;
      }
      if(message.config.yAudit){
        const auditStart=performance.now();
        const {replay}=await import('./entity/y-replay.mjs');
        result.audit=await replay({...message.config,enablePublicFaceMemory,decisionMode,seatDecisionModes},result,macroStats);
        result.audit.ms=performance.now()-auditStart;
        if(result.audit.error){
          const {gzipSync}=await import("node:zlib");
          const {writeFileSync}=await import("node:fs");
          writeFileSync(process.env.R+"/prefix-"+message.config.seed+".gz",gzipSync(JSON.stringify({config:{...message.config,decisionMode,seatDecisionModes,enablePublicFaceMemory},result,macroStats})));
        }
        delete result.choices;
      }
      send({ type: 'result', result: { ...result, ...(limit ? { neuralSteps, stepLimited } : {}), ...(v3AllSeats ? { seatDecisionModes, seatPolicies: message.seatPolicies, heroRoutes, menuVersion: message.config.menuVersion } : {}), macroStats, forcedChoices, legacyCoverage: takeLegacyCoverage(),
        ...(message.config.sageRefineFirst ? {sageTransfer} : {}),
        ...(branch ? { branchInfo: branch.info() } : {}),
        ...(profiling?{pipeline}: {}) } });
    } finally { running = false; }
  } catch (error) {
    send({ type: 'error', error: error.stack });
    process.exitCode = 1;
    process.stdin.destroy();
  }
});

"""Persistent simulators sharing a batched policy. No state shared between seats.

The queue holds detached observations only. The Node workers retain commands,
rule state and legal-candidate ordering. Useful for evaluation and later rollout.
"""
import asyncio
import random
import json
import os
from pathlib import Path
import time
import torch
from model import SCHEMA, collate, collate_privileged
from s5_config import intervene
from wire import WireDecoder
from binary_wire import decode_tensor
try:
    from orjson import loads as load_json
except ImportError:
    from json import loads as load_json

ROOT = Path(__file__).resolve().parents[2]
ROSTERS = [
    ['berserker', 'windSwordmaster', 'marksman', 'sealer', 'guardianAngel', 'priest'],
    ['saint', 'holyLancer', 'plagueMage', 'elementalist', 'valkyrie', 'magicalGirl'],
    ['assassin', 'magicSwordsman', 'adjudicator', 'sage', 'prayer', 'heroicPuppet'],
]


def simulator_node_flags():
    """Read the optional V8 tier-up threshold for the training worker."""
    flag = os.environ.get('XINGBEI_NODE_FLAGS', '').strip()
    if not flag:
        return ()
    option, _, value = flag.partition('=')
    if (option != '--invocation-count-for-turbofan' or not value.isascii() or
            not value.isdecimal() or len(value) > 10 or not 0 < int(value) < 2**31):
        raise ValueError('XINGBEI_NODE_FLAGS expects --invocation-count-for-turbofan=<positive integer>')
    return (f'{option}={int(value)}',)


async def spawn_simulator(flags=None):
    flags = simulator_node_flags() if flags is None else flags
    creation = asyncio.create_task(asyncio.create_subprocess_exec('node', *flags, 'training/worker.mjs', cwd=ROOT,
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, limit=32*1024*1024))
    try:
        process = await asyncio.shield(creation)
    except asyncio.CancelledError:
        process = await creation
        await stop_simulators([process])
        raise
    process.node_flags = flags
    return process


async def stop_simulators(processes):
    for process in processes:
        if process.returncode is None:
            process.terminate()
    await asyncio.gather(*(process.wait() for process in processes))


class SimulationWorkers:
    """Keep the JavaScript runtime warm, never keep a game's state or commands."""
    def __init__(self):
        self.idle = []

    async def acquire(self):
        flags = simulator_node_flags()
        while self.idle:
            process = self.idle.pop()
            if process.returncode is None and process.node_flags == flags:
                return process, True
            await stop_simulators([process])
        return await spawn_simulator(flags), False

    async def release(self, processes, healthy):
        if healthy:
            self.idle.extend(processes)
        else:
            # A failed/cancelled batch may leave a worker waiting for an answer.
            # It must never be handed to a later round or another checkpoint.
            await stop_simulators(processes)

    async def close(self):
        await stop_simulators(self.idle)
        self.idle.clear()


class GameRuntime:
    """One event loop and worker pool across collect/evaluate/update boundaries."""
    def __enter__(self):
        self.loop = asyncio.Runner()
        self.pool = SimulationWorkers()
        self.resources = None
        path = os.environ.get('XINGBEI_RESOURCE_BUDGET')
        if path:
            budget = json.loads(Path(path).read_text())
            jobs = budget['jobs']
            if (type(budget['total_workers']) is not int or budget['total_workers'] < 1 or
                any(type(job['workers']) is not int or job['workers'] < 1 or
                    type(job['threads']) is not int or job['threads'] < 1 for job in jobs.values()) or
                sum(job['workers'] for job in jobs.values()) > budget['total_workers']):
                raise ValueError('Invalid shared simulator resource budget')
            self.resources = jobs[os.environ['XINGBEI_RESOURCE_JOB']]
            settings = {'threads':('XINGBEI_TORCH_THREADS',None),
                        'collate':('XINGBEI_COLLATE_MODE',('legacy','gpu')),
                        'decode':('XINGBEI_DECODE_MODE',('legacy','packed')),
                        'wire':('XINGBEI_WIRE_MODE',('legacy','typed')),
                        'prefix_cache':('XINGBEI_PREFIX_CACHE',(0,1))}
            for key,(name,allowed) in settings.items():
                value=self.resources[key]
                if allowed is not None and value not in allowed:
                    raise ValueError(f'Invalid resource setting: {key}')
                os.environ[name]=str(value)
        return self

    def worker_limit(self, requested):
        return min(requested,self.resources['workers']) if self.resources else requested

    def run(self, *args, **kwargs):
        kwargs['workers'] = self.worker_limit(kwargs.get('workers',16))
        return self.loop.run(run_games(*args, **kwargs, process_pool=self.pool))

    def __exit__(self, *args):
        try:
            self.loop.run(self.pool.close())
        finally:
            self.loop.close()


def evaluation_choices(logits, temperature, uniforms):
    scaled = logits / temperature
    if all(u is None for u in uniforms):
        return torch.distributions.Categorical(logits=scaled).sample().tolist()
    # CPU float64 cumulative sums keep padded candidates out of the draw.
    cdf = scaled.double().softmax(-1).cumsum(-1)
    draws = torch.tensor([random.random() if u is None else u for u in uniforms],
                         device=logits.device, dtype=torch.float64)
    return (cdf <= draws[:, None] * cdf[:, -1:]).sum(-1).tolist()


def resolve_search_gate(active_model, batch, search_gates, fallback_temp=0):
    want_belief = any(g is not None and g.get('beliefMode') == 'model' for g in search_gates) and getattr(active_model, 'v36_ctde', False)
    if want_belief:
        logits, belief_delta = active_model.policy_and_belief_logits(batch)
        belief_exp = belief_delta.clamp(-6.0, 6.0).exp().cpu().tolist()
    else:
        logits = active_model.policy_logits(batch)
        belief_exp = None
    probs_all = logits.softmax(-1).cpu().tolist()
    greedy_all = logits.argmax(-1).tolist()
    sampled_fallback = (
        torch.distributions.Categorical(logits=logits / fallback_temp).sample().tolist()
        if fallback_temp > 0 else greedy_all
    )
    choices = []
    for bi, (greedy, gate) in enumerate(zip(greedy_all, search_gates)):
        if gate is None:
            choices.append(sampled_fallback[bi])
            continue
        num_cands = int(gate['numCandidates'])
        row_probs = probs_all[bi][:num_cands]
        top1_prob = float(row_probs[greedy])
        max_top1 = float(gate.get('maxTop1Prob', 0.82))
        min_p = float(gate.get('minCandProb', 0.05))
        top_k = max(2, int(gate.get('topK', 3)))
        order = sorted(range(num_cands), key=lambda idx: -row_probs[idx])
        cand_indices = [greedy] + [idx for idx in order if idx != greedy and row_probs[idx] >= min_p][:top_k - 1]
        for fidx in (gate.get('forceCandIndices') or ()):
            fidx = int(fidx)
            if 0 <= fidx < num_cands and fidx not in cand_indices:
                cand_indices.append(fidx)
        # Universal zero-hardcoding exploration: deterministic hash per (seat, turn, req, stage, num_cands, top1)
        audit_rate = float(gate.get('highConfAuditRate', 0.0) or 0.0)
        tail_prob = float(gate.get('tailProbeProb', 0.0) or 0.0)
        eff_max_top1 = max_top1
        tail_probed = False
        tail_inclusion_prob = None
        if (audit_rate > 0.0 or tail_prob > 0.0) and num_cands >= 2:
            import hashlib as _hl
            _key = f"{gate.get('seat')}:{gate.get('turn')}:{gate.get('requestType')}:{gate.get('stage')}:{num_cands}:{int(top1_prob*10000)}:{order[0]}:{order[1]}"
            _hv = int.from_bytes(_hl.blake2b(_key.encode('utf-8'), digest_size=8).digest(), 'big')
            _u1 = (_hv & 0xFFFFFFFF) / 4294967296.0
            _u2 = ((_hv >> 32) & 0xFFFFFFFF) / 4294967296.0
            if audit_rate > 0.0 and top1_prob >= eff_max_top1 and _u1 < audit_rate:
                eff_max_top1 = 1.01
                if len(cand_indices) < 2:
                    cand_indices.append(order[1])
            if tail_prob > 0.0 and _u2 < tail_prob:
                remaining = [idx for idx in range(num_cands) if idx not in cand_indices]
                if remaining:
                    pick = remaining[_hv % len(remaining)]
                    cand_indices.append(pick)
                    tail_probed = True
                    tail_inclusion_prob = round(tail_prob / len(remaining), 6)
        if top1_prob < eff_max_top1 and len(cand_indices) >= 2:
            seat = int(gate['seat'])
            b_weights = (
                {str((seat + offset) % 6): belief_exp[bi][offset - 1] for offset in range(1, 6)}
                if (belief_exp is not None and gate.get('beliefMode') == 'model') else None
            )
            choices.append(dict(
                choice=greedy,
                stopSearch=True,
                top1Prob=top1_prob,
                candIndices=cand_indices,
                candProbs=[float(row_probs[idx]) for idx in cand_indices],
                priorMass=float(sum(row_probs[idx] for idx in cand_indices)),
                tailProbed=tail_probed,
                tailInclusionProb=tail_inclusion_prob,
                beliefWeights=b_weights,
            ))
        else:
            choices.append(dict(choice=greedy, stopSearch=False))
    return choices


async def run_games(model, vocabulary, configs, *, workers=16, device='cpu', opponent=None,
                    sparse=True, batch_wait_ms=0, trajectory=False, models=None, delta=True, binary=False,
                    opponent_temperature=0.0, evaluation_temperature=0.0, process_pool=None,
                    continuation_temperature=1.0, collect_states=False, greedy_filter=None):
    if greedy_filter is not None:
        assert not (sparse or trajectory or evaluation_temperature)
    if workers < 1 or not configs: raise ValueError('Need workers and game configs')
    if not 0 <= opponent_temperature < float('inf'):
        raise ValueError('Invalid opponent temperature')
    if not 0 <= evaluation_temperature < float('inf'):
        raise ValueError('Invalid evaluation temperature')
    if not 0 < continuation_temperature <= 1:
        raise ValueError('Continuation temperature must be in (0, 1]')
    jobs = asyncio.Queue()
    for index, config in enumerate(configs): jobs.put_nowait((index, config))
    pending = asyncio.Queue()
    results = [None] * len(configs)
    stats = dict(decisions=0, candidates=0, bytes=0, batches=0, max_batch=0,
                 collate_seconds=0., infer_seconds=0., collate_infer_seconds=0., parse_seconds=0.,
                 decode_seconds=0., binary_read_seconds=0., queue_wait_seconds=0.,
                 decode_cpu_seconds=0., collate_cpu_seconds=0., infer_cpu_seconds=0.,
                 reused_prefixes=0, model_decisions={}, workers_started=0, workers_reused=0,
                 timing_semantics='Host wall-clock phases. Combined collation and inference ends after results return to CPU.')
    networks = {**({'current': (model, vocabulary)} if model is not None else {}), **(models or {})}
    shared = getattr(model, 'shared_inferer', None)
    if shared is None:
        for network,_ in networks.values(): network.to(device).eval()
    else:
        assert binary and not (trajectory or batch_wait_ms or collect_states)
        assert all(c.get('stableGreedy') for c in configs)
    processes = []

    async def send(process, message):
        process.stdin.write((json.dumps(message, separators=(',', ':')) + '\n').encode())
        await process.stdin.drain()

    async def simulator():
        if process_pool:
            process, reused = await process_pool.acquire()
            stats['workers_reused' if reused else 'workers_started'] += 1
        else:
            process = await spawn_simulator()
            stats['workers_started'] += 1
        processes.append(process)
        while not jobs.empty():
            try: index, config = jobs.get_nowait()
            except asyncio.QueueEmpty: break
            # Mirror model side across games; protocol does not infer strength
            # from this small throughput sample.
            # An opt-in evaluation stream belongs to the simulated world, not the batch.
            stream = random.Random(config['evaluationSeed']) if evaluation_temperature > 0 and 'evaluationSeed' in config else None
            probe_rng = random.Random(config['seed']) if config.get('s5') else None
            moves = []
            choice_trace = []
            recorded = []
            decoder = WireDecoder()
            red = index % 2 == 0
            rival = config.get('opponent', opponent)
            policies = config.get('seatPolicies')
            if policies is None:
                cfg_teams = config.get('teams')
                is_red_seat = (lambda s: cfg_teams[s] == 'red') if (isinstance(cfg_teams, list) and len(cfg_teams) == 6) else (lambda s: s in (0, 3, 4))
                policies = ['model' if rival is None or rival == 'self' or (is_red_seat(seat) == red) else rival for seat in range(6)]
            if len(policies) != 6 or any(not isinstance(policy, str) for policy in policies):
                raise ValueError('Expected six explicit seat policies')
            possible_policies = set(policies) | set(config.get('transformPolicies', {}).values())
            for mapping in (config.get('seatTransformPolicies') or {}).values():
                possible_policies.update(mapping.values())
            for policy in possible_policies:
                if policy == 'model' and 'current' not in networks:
                    raise ValueError('Missing current model for seat policy')
                if policy.startswith('model:') and policy[6:] not in networks:
                    raise ValueError(f'Missing seat model: {policy}')
            v3_all_seats = bool(config.get('allSeatsV3') or config.get('mixedSeatsV3'))
            vocab_map = {key: v.symbols for key, (_, v) in networks.items()
                         if not v3_all_seats or key == 'current' or 'model:'+key in possible_policies or key == config.get('leafModel')}
            await send(process, dict(type='start', schema=SCHEMA, config=config, seatPolicies=policies,
                **(dict(wire='tensor-v1' if binary else 'sparse-delta-v1' if delta else 'sparse-v1',
                        vocabulary=vocabulary.symbols if vocabulary is not None else None,
                        vocabularies=vocab_map) if sparse else (dict(vocabularies=vocab_map) if greedy_filter else {}))))
            rollout_leaf_value = None
            while True:
                line = await process.stdout.readline()
                if not line: raise RuntimeError(f'Simulator exited: {process.returncode}')
                stats['bytes'] += len(line)
                start = time.perf_counter(); message = load_json(line); stats['parse_seconds'] += time.perf_counter()-start
                if message['type'] == 'error': raise RuntimeError(message['error'])
                if message['type'] == 'result':
                    if shared is not None and hasattr(shared, "completed"):
                        shared.completed.append(time.monotonic())
                    results[index] = message['result']
                    if config.get('traceRollout'): results[index]['traceRollout']=choice_trace
                    results[index]['opponent'] = rival or 'self'
                    results[index]['curriculumKind'] = config.get('curriculumKind', 'full')
                    results[index]['learnerSeats'] = [seat for seat, policy in enumerate(policies) if policy == 'model']
                    sample_k = int(config.get('sampleRootFrames') or 0)
                    if collect_states and sample_k > 0:
                        if results[index].get('terminated') and not results[index].get('truncated') and results[index].get('rewards'):
                            if len(moves) > sample_k:
                                moves = random.Random(int(config.get('seed', index)) ^ 0x5EED1B).sample(moves, sample_k)
                            rew = results[index]['rewards']
                            for mv in moves:
                                mv['terminal'] = rew[str(mv['seat'])]
                        else:
                            moves = []
                    if trajectory or collect_states: results[index]['trajectory'] = moves
                    if recorded: results[index]['recorded'] = recorded
                    if rollout_leaf_value is not None: results[index]['rolloutLeafValue'] = rollout_leaf_value
                    break
                start = time.perf_counter(); cpu_start = time.thread_time()
                if message['observation'].get('wire') == 'sparse-delta-v1' and 'prefix' not in message['observation']:
                    stats['reused_prefixes'] += 1
                if message['observation'].get('wire') == 'tensor-v1':
                    size = message.get('binaryBytes')
                    if type(size) is not int or not 0 < size <= 32 * 1024 * 1024:
                        raise ValueError('Invalid tensor payload size')
                    body = await process.stdout.readexactly(size)
                    stats['binary_read_seconds'] += time.perf_counter()-start
                    stats['bytes'] += len(body)
                    key = message.get('modelKey', 'current')
                    start = time.perf_counter(); cpu_start = time.thread_time()
                    if shared is None:
                        message['observation'] = decode_tensor(message['observation'], body, networks[key][1])
                    else:
                        message['observation']['body'] = body
                else:
                    message['observation'] = decoder.decode(message['observation'],
                        (message.get('modelKey', 'current'), message['seat']))
                # Routing is in the control header for both sparse and binary
                # observations. Keep it in the trajectory for PPO collation.
                if 'v3' in message:
                    routing = message['v3']
                    observation = message['observation']
                    count = (observation['action_count'] if observation.get('wire') == 'tensor-v1'
                             else len(observation['candidates']))
                    if (not isinstance(routing.get('hero'), str) or
                            not isinstance(routing.get('ordinary'), list) or
                            len(routing['ordinary']) != count or
                            any(type(value) is not bool for value in routing['ordinary'])):
                        raise ValueError('Invalid V3 routing metadata')
                    observation['v3'] = routing
                elif config.get('allSeatsV3') or config.get('mixedSeatsV3') or (config.get('decisionMode') == 'hierarchical-v3' and message.get('modelKey') == 'current'):
                    raise ValueError('Missing learner V3 routing metadata')
                stats['decode_seconds'] += time.perf_counter()-start
                stats['decode_cpu_seconds'] += time.thread_time()-cpu_start
                future = asyncio.get_running_loop().create_future()
                if shared is not None:
                    assert not config.get('traceRollout')
                    assert not (message.get('searchGate') and message.get('rolloutLeaf'))
                    assert message['observation'].get('body')
                    shared.submit(networks[key][0].name, message['observation'], future,
                                  message.get('rolloutLeaf'), message.get('privileged'),
                                  evaluation_temperature, stream.random() if stream else None,
                                  gate=message.get('searchGate'))
                    stats['decisions'] += 1
                else:
                    await pending.put((message['observation'], future, message.get('modelKey','current'), time.perf_counter(), message.get('privileged'), message.get('searchGate'), message.get('rolloutLeaf'), stream.random() if stream else None,
                                       message.get('refine', {}).get('root', -1)))
                selection = await future
                if config.get('traceRollout'):
                    choice_trace.append([message['seat'],message['modelKey'],selection.get('choice') if isinstance(selection,dict) else selection,
                                         *getattr(future,'top',[])])
                if config.get('c0Telemetry'):
                    moves.append(dict(seat=message['seat'], refine=message.get('refine'),
                                      choice=selection['choice'] if isinstance(selection, dict) else selection,
                                      observation=message['observation'] if config['c0Telemetry']=='ref' else None))
                elif collect_states and message['seat'] in [i for i, p in enumerate(policies) if p == 'model']:
                    obs_cur = message['observation']
                    is_root = (obs_cur.get('decision_type') == 'action' and obs_cur.get('decision_stage') == 'direction')
                    if not config.get('sampleRootFrames') or is_root:
                        moves.append(dict(observation=obs_cur, seat=message['seat'],
                                          modelKey=message.get('modelKey', 'current'),
                                          choice=selection['choice'] if isinstance(selection, dict) else selection))
                        # Training labels must stay outside the public policy observation.
                        if config.get('privilegedCritic') and message.get('privileged') is not None:
                            moves[-1]['privileged'] = message['privileged']
                if message.get('record') is not None:
                    recorded.append(dict(observation=message['observation'], seat=message['seat'], record=message['record'],
                                         choice=selection['choice'] if isinstance(selection, dict) else selection))
                stop_search = isinstance(selection, dict) and selection.get('stopSearch') is True
                stop_rollout = isinstance(selection, dict) and selection.get('stopRollout') is True
                if stop_search:
                    recorded.append(dict(observation=message['observation'], seat=message['seat'],
                                         record=message['searchGate'], choice=selection['choice'],
                                         search=selection))
                if stop_rollout:
                    rollout_leaf_value = float(selection['leafValue'])
                if trajectory and message.get('modelKey','current') == 'current':
                    entry = dict(observation=message['observation'], seat=message['seat'],
                                 learning=message.get('learning'), **selection)
                    if message.get('privileged') is not None:
                        entry['privileged'] = message['privileged']
                    if message.get('refine') and probe_rng:
                        intervene(entry, message['refine'], probe_rng, config['s5']['epsilon'], moves[-1] if moves else None)
                        selection = entry
                    moves.append(entry)
                    choice = selection['choice']
                elif isinstance(selection, dict):
                    choice = selection['choice']
                else:
                    choice = selection
                await send(process, dict(type='select', id=message['id'], index=choice,
                                         **({'stopSearch': True} if stop_search else {}),
                                         **({'stopRollout': True} if stop_rollout else {})))

    def mark(logits,indices):
        if configs[0].get('traceRollout'):
            values,ids=logits.topk(min(2,logits.shape[1]),dim=-1)
            for i,v,j in zip(indices,values.tolist(),ids.tolist()):
                active_futures[i].top=[len(indices),j,v]

    active_futures=[]
    def predict(key, observations, privileged_list=None, search_gates=None, rollout_leaves=None, uniforms=None, refine_indices=None):
        active_model, active_vocab = networks[key]
        def greedy(logits,indices):
            if not configs[0].get('stableGreedy') or logits.shape[1]<2:
                return logits.argmax(-1).tolist()
            # Resolve near ties at a fixed shape, without rounding or changing argmax.
            values,ids=logits.topk(2,dim=-1)
            picks=ids[:,0].tolist()
            for i in ((values[:,0]-values[:,1])<=1e-4).nonzero().flatten().tolist():
                single=collate([observations[indices[i]]],active_vocab,device)
                picks[i]=int(active_model.policy_logits(single)[0].argmax().item())
            return picks
        batch_start = start = time.perf_counter()
        cpu_start = time.thread_time()
        leaf_indices = [i for i, r in enumerate(rollout_leaves or ()) if r is not None]
        if leaf_indices:
            step_indices = [i for i in range(len(observations)) if rollout_leaves[i] is None]
            choices = [None] * len(observations)
            leaf_obs = [observations[i] for i in leaf_indices]
            leaf_batch = collate(leaf_obs, active_vocab, device)
            step_batch = collate([observations[i] for i in step_indices], active_vocab, device) if step_indices else None
            stats['collate_seconds'] += time.perf_counter()-start
            stats['collate_cpu_seconds'] += time.thread_time()-cpu_start
            start = time.perf_counter(); cpu_start = time.thread_time()
            with torch.inference_mode():
                priv_sub = [privileged_list[i] for i in leaf_indices] if privileged_list else None
                use_priv = (
                    priv_sub is not None
                    and all(p is not None for p in priv_sub)
                    and any(rollout_leaves[i].get('valueMode') == 'priv' for i in leaf_indices)
                    and getattr(active_model, 'v36_ctde', False)
                )
                if use_priv:
                    vals = active_model.predict_values(leaf_batch, privileged=collate_privileged(priv_sub, device)).cpu().tolist()
                else:
                    vals = active_model.predict_values(leaf_batch).cpu().tolist()
                for idx, val in zip(leaf_indices, vals):
                    sign = float(rollout_leaves[idx].get('sign', 1.0))
                    choices[idx] = dict(choice=0, stopRollout=True, leafValue=sign * float(val))
                if step_batch is not None:
                    logits = active_model.policy_logits(step_batch)
                    if not trajectory and evaluation_temperature > 0:
                        step_choices = evaluation_choices(logits, evaluation_temperature, [uniforms[i] for i in step_indices])
                    else:
                        step_choices = greedy(logits,step_indices)
                    mark(logits,step_indices)
                    for idx, ch in zip(step_indices, step_choices):
                        choices[idx] = ch
            stats['infer_seconds'] += time.perf_counter()-start
            stats['infer_cpu_seconds'] += time.thread_time()-cpu_start
            stats['collate_infer_seconds'] += time.perf_counter()-batch_start
            stats['batches'] += 1; stats['decisions'] += len(observations)
            stats['candidates'] += sum(o['action_count'] if o.get('wire') == 'tensor-v1' else len(o['candidates']) for o in observations)
            stats['max_batch'] = max(stats['max_batch'], len(observations))
            stats['model_decisions'][key] = stats['model_decisions'].get(key, 0) + len(observations)
            return choices
        batch = collate(observations, active_vocab, device)
        stats['collate_seconds'] += time.perf_counter()-start
        stats['collate_cpu_seconds'] += time.thread_time()-cpu_start
        start = time.perf_counter()
        cpu_start = time.thread_time()
        with torch.inference_mode():
            if trajectory and key == 'current':
                priv_batch = collate_privileged(privileged_list, device) if privileged_list else None
                logits = active_model.policy_logits(batch)
                values = active_model.predict_values(batch, privileged=priv_batch) if priv_batch is not None else active_model.predict_values(batch)
                temperatures = []
                for observation in observations:
                    if observation.get('wire'):
                        kind = observation.get('decision_type')
                        stage = observation.get('decision_stage')
                    else:
                        question = observation['entities'][observation['question']]['categorical']
                        kind, stage = question['type'], question.get('stage')
                    temperatures.append(1.0 if kind == 'action' and stage == 'direction' else continuation_temperature)
                temperature_tensor = torch.tensor(temperatures, device=device).unsqueeze(1)
                distribution = torch.distributions.Categorical(logits=logits / temperature_tensor)
                selected = distribution.sample()
                log_probs = distribution.log_prob(selected)
                # Transfer one result matrix after all GPU work is queued.
                # Float64 preserves both integer choices and float32 values.
                columns = [selected.to(torch.float64), log_probs, values]
                if max(refine_indices) >= 0:
                    roots = torch.tensor(refine_indices, device=device).clamp_min(0)
                    columns.append(distribution.probs.gather(1, roots[:, None]).squeeze(1))
                outputs = torch.stack(columns, dim=1).cpu().tolist()
                choices = [dict(choice=int(choice), old_log_prob=logp, old_value=value, policy_temperature=temperature)
                           for (choice, logp, value, *_), temperature in zip(outputs, temperatures)]
                for row, output, index in zip(choices, outputs, refine_indices):
                    if index >= 0:
                        row['p_old_refine'] = output[3]
            elif search_gates and any(g is not None for g in search_gates):
                choices = resolve_search_gate(active_model, batch, search_gates,
                                              opponent_temperature if trajectory else evaluation_temperature)
            elif trajectory and opponent_temperature > 0:
                choices = torch.distributions.Categorical(
                    logits=active_model.policy_logits(batch)/opponent_temperature).sample().tolist()
            elif not trajectory and evaluation_temperature > 0:
                choices = evaluation_choices(active_model.policy_logits(batch), evaluation_temperature, uniforms)
            else:
                logits=active_model.policy_logits(batch)
                choices=greedy(logits,range(len(observations)))
                if greedy_filter:
                    choices=greedy_filter(observations,logits,choices)
                mark(logits,list(range(len(observations))))
        stats['infer_seconds'] += time.perf_counter()-start
        stats['infer_cpu_seconds'] += time.thread_time()-cpu_start
        stats['collate_infer_seconds'] += time.perf_counter()-batch_start
        stats['batches'] += 1; stats['decisions'] += len(observations)
        stats['candidates'] += sum(o['action_count'] if o.get('wire') == 'tensor-v1' else len(o['candidates']) for o in observations)
        stats['max_batch'] = max(stats['max_batch'], len(observations))
        stats['model_decisions'][key] = stats['model_decisions'].get(key, 0) + len(observations)
        return choices

    async def infer():
        while True:
            items = [await pending.get()]
            if batch_wait_ms: await asyncio.sleep(batch_wait_ms / 1000)
            while not pending.empty(): items.append(pending.get_nowait())
            grouped = {}
            for item in items: grouped.setdefault(item[2], []).append(item)
            for key, items in grouped.items():
                stats['queue_wait_seconds'] += sum(time.perf_counter()-item[3] for item in items)
                observations = [item[0] for item in items]
                privileged_list = [item[4] for item in items]
                search_gates = [item[5] for item in items]
                rollout_leaves = [item[6] for item in items]
                # Keep the event loop receiving simulator messages during GPU work.
                if configs[0].get('traceRollout'):active_futures[:]=[item[1] for item in items]
                prediction = asyncio.create_task(asyncio.to_thread(predict, key, observations, privileged_list, search_gates, rollout_leaves, [i[7] for i in items], [i[8] for i in items]))
                try:
                    choices = await asyncio.shield(prediction)
                except asyncio.CancelledError:
                    # Finish the in-flight read before the caller can reuse the model.
                    await prediction
                    raise
                for (_, future, *_), choice in zip(items, choices): future.set_result(choice)
    start = time.perf_counter()
    inference = asyncio.create_task(infer())
    simulations = [asyncio.create_task(simulator()) for _ in range(min(workers, len(configs)))]
    all_done = asyncio.gather(*simulations)
    healthy = False
    try:
        done, _ = await asyncio.wait([all_done, inference], return_when=asyncio.FIRST_COMPLETED)
        for task in done: task.result()  # Propagate inference errors instead of hanging workers.
        await all_done
        healthy = True
    finally:
        for task in simulations: task.cancel()
        inference.cancel()
        await asyncio.gather(all_done, *simulations, inference, return_exceptions=True)
        if process_pool:
            await process_pool.release(processes, healthy)
        else:
            await stop_simulators(processes)
    stats['seconds'] = time.perf_counter()-start
    stats['games_per_second'] = len(results)/stats['seconds']
    stats['decisions_per_second'] = stats['decisions']/stats['seconds']
    stats['fresh_engine_requests'] = sum(result['engineRequests'] - result['replayedEngineRequests'] for result in results)
    stats['engine_requests_per_second'] = stats['fresh_engine_requests']/stats['seconds']
    stats['mean_batch'] = stats['decisions']/max(1, stats['batches'])
    stats['forced_choices'] = sum(sum(result.get('forcedChoices', {}).values()) for result in results)
    return dict(results=results, stats=stats)


if __name__ == '__main__':
    import argparse
    from model import EntityPolicy
    parser = argparse.ArgumentParser()
    parser.add_argument('checkpoint')
    parser.add_argument('--games', type=int, default=12)
    parser.add_argument('--workers', type=int, default=16)
    parser.add_argument('--device', default='cpu')
    parser.add_argument('--opponent', default=None)
    parser.add_argument('--raw', action='store_true')
    parser.add_argument('--output')
    parser.add_argument('--profile', action='store_true')
    args = parser.parse_args()
    if args.games < 1 or args.workers < 1: parser.error('games and workers must be positive')
    torch.set_num_threads(2)
    model, vocabulary = EntityPolicy.restore(torch.load(args.checkpoint, map_location='cpu', weights_only=False))
    configs = [dict(seed=211102300+i, heroIds=ROSTERS[i % 3], start=i % 6, profile=args.profile) for i in range(args.games)]
    report = asyncio.run(run_games(model, vocabulary, configs, workers=args.workers, device=args.device,
                                  opponent=args.opponent, sparse=not args.raw))
    text = json.dumps(report, indent=2)
    if args.output:
        with open(args.output, 'x') as file: file.write(text + '\n')
    print(json.dumps(report['stats'], indent=2))

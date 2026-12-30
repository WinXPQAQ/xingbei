"""Lockstep Node simulation. Batch composition never depends on IPC timing."""
import contextlib
import json
import math
import random
import subprocess
import time
from pathlib import Path

import torch
from binary_wire import decode_tensor
from model import EntityPolicy, collate
from s10.synth.data import STRIPE, compact, digest, finalize, recipes, save_block, training_vocab, verify_block


class Simulator:
    def __init__(self, symbols):
        self.p = subprocess.Popen(['node', str(Path(__file__).with_name('generate.mjs'))],
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE)
        self.send(symbols)

    def close(self):
        if self.p.poll() is None:
            self.p.terminate()
        self.p.wait()
        self.p.stdin.close()
        self.p.stdout.close()

    def send(self, message):
        self.p.stdin.write(compact(message))
        self.p.stdin.flush()

    def start(self, job):
        self.job = job
        self.frames = []
        self.rng = random.Random(job['seed'] ^ 7154)
        self.send(job)

    def read(self, vocabs):
        line = self.p.stdout.readline()
        if not line:
            raise RuntimeError(f"simulation exited on {self.job['seed']}")
        h = self.header = json.loads(line)
        if h.get('done'):
            return None
        seat = h['seat']
        if (h['step'] != len(self.frames) + 1 or not 0 <= seat < 6 or
                h['team'] != ('red' if seat in (0, 3, 4) else 'blue') or h['actor'] != self.job[h['team']]):
            raise ValueError('wrong seat, policy, or step')
        a, b = h['lengths']
        observation = decode_tensor(h['policy'], self.p.stdout.read(a), vocabs[h['actor']], pipeline=True)
        observation['v3'] = h['v3']
        self.body = self.p.stdout.read(b)
        if (len(self.body) != b or h['sample']['vocabulary'] != vocabs['train'].digest or
                observation['action_count'] != h['sample']['action_count']):
            raise ValueError('truncated or misrouted sample')
        return observation

    def answer(self, logits):
        h = self.header
        scores = logits[:h['policy']['action_count']]
        if not all(map(math.isfinite, scores)):
            raise ValueError('invalid actor logits')
        if self.job['explore'] == h['team']:
            peak = max(scores)
            weights = [math.exp((s - peak) / 1.1) for s in scores]
            choice = self.rng.choices(range(len(scores)), weights, k=1)[0]
        else:
            choice = max(range(len(scores)), key=scores.__getitem__)
        bucket = 'targets' if h['targets'] else 'other'
        if h['direction']:
            label = h['options'][choice]
            bucket = label if label in ('refine', 'heroSkill') else 'direction'
        row = {k: h[k] for k in ('turn', 'seat', 'team', 'score', 'v3', 'direction')}
        self.frames.append((dict(**row, bucket=bucket, header=h['sample'], choice=choice), self.body))
        self.send(dict(step=h['step'], choice=choice))


def simulate(jobs, workers, networks, vocabs, device):
    active = workers[:len(jobs)]
    todo = iter(jobs)
    finished = {}
    for w in active:
        w.start(next(todo))
    while active:
        requests = {'V': [], 'M': []}
        for w in active:
            while True:
                obs = w.read(vocabs)
                if obs is not None:
                    requests[w.header['actor']].append((w, obs))
                    break
                finished[w.job['seed']] = (w.job, w.frames, w.header)
                job = next(todo, None)
                if job is None:
                    break
                w.start(job)
        active = [w for w in active if not w.header.get('done')]
        for key, batch in requests.items():
            if batch:
                inputs = collate([o for w, o in batch], vocabs[key], device)
                scores = networks[key].policy_logits(inputs).float().tolist()
                for (w, _), logits in zip(batch, scores, strict=True):
                    w.answer(logits)
    return [finished[job['seed']] for job in jobs]


@torch.inference_mode()
def collect(folder, paths, smoke, workers, device, expanded=False):
    started = time.monotonic()
    folder.mkdir(exist_ok=True, parents=True)
    config = dict(weights={k: digest(p) for k, p in paths.items()}, workers=workers, smoke=smoke,
                  version=3 if expanded else 2, device=device)
    networks, vocabs = {}, {}
    for key, p in paths.items():
        model, vocab = EntityPolicy.restore(torch.load(p, map_location='cpu', weights_only=False))
        networks[key] = model.to(device).eval()
        vocabs[key] = vocab
    vocabs['train'] = training_vocab(vocabs['V'])
    jobs = recipes(smoke, expanded)
    blocks = []
    with contextlib.ExitStack() as stack:
        pool = []
        for start in range(0, len(jobs), STRIPE):
            path = folder / f'games-{start:04}.bin'
            if path.with_suffix('.json').exists():
                block = verify_block(path, config)
            else:
                while len(pool) < workers:
                    sim = Simulator({k: v.symbols for k, v in vocabs.items()})
                    stack.callback(sim.close)
                    pool.append(sim)
                # Reproduce the original 16-worker validation batches exactly.
                active = pool[:16] if expanded and start in (2160, 2280) else pool
                games = simulate(jobs[start:start + STRIPE], active, networks, vocabs, device)
                block = save_block(path, games, config)
                del games
            blocks.append(block)
            print(json.dumps(dict(block=start, stats=block['stats'], elapsed=round(time.monotonic()-started, 3))), flush=True)
    return finalize(folder, blocks, vocabs['train'], smoke, expanded)

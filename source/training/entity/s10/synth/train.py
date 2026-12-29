"""S10 pure simulation only. Run from training/entity with PYTHONPATH=."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import time

import numpy as np
import torch
import torch.nn.functional as F

from model import collate_prepared, prepare_observation
from s10.synth.net import LegalNet, load_export

SLICES = {'A': ('N0', 'N1'), 'B': ('N2', 'N3')}
SEED = 7154
BUCKETS = ('direction', 'refine', 'heroSkill', 'targets', 'other')
AUX = ('win_by_morale', 'win_by_cups', 'turns_left_norm', 'delta_morale_6t')


def atomic(path, obj):
    tmp = path.with_name(path.name + '.partial')
    with tmp.open('wb') as f:
        if path.suffix == '.json':
            f.write((json.dumps(obj, allow_nan=False, indent=2) + '\n').encode())
        else:
            torch.save(obj, f)
        f.flush()
        os.fsync(f.fileno())
    tmp.replace(path)
    fd = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def prepare(rows, vocab):
    seeds = set()
    summaries = 0
    summary_id = vocab.id('kind=turnSummary')
    for r in rows:
        obs = r.pop('obs')
        seed = r['seed']
        if not 2004100000 <= seed < 2004200000 or r['bucket'] not in BUCKETS:
            raise ValueError('Invalid simulation row')
        seeds.add(seed)
        aux = r['aux']
        if (r['win'] not in (0, 1) or len(aux) != 4 or sum(aux[:2]) != r['win']
                or any(a not in (0, 1) for a in aux[:2])
                or not 0 <= aux[2] <= 1 or not -1 <= aux[3] <= 1):
            raise ValueError('Invalid result targets')
        x = prepare_observation(obs, vocab)
        if not 0 <= r['choice'] < x['actions'] or x['actions'] < 2:
            raise ValueError('Invalid strategy target')
        summaries += int(bool((x['ids'] == summary_id).any()))
        r['x'] = x
    if not rows or not summaries:
        raise ValueError('No usable history in split')
    return seeds, summaries


def collate(rows, device):
    batch = collate_prepared([r['x'] for r in rows], device)
    targets = torch.tensor([[r['choice'], r['win'], *r['aux']] for r in rows],
                           dtype=torch.float32, device=device)
    return batch, targets[:, 0].long(), targets[:, 1], targets[:, 2:]


def losses(heads, choice, win, aux):
    policy, logit, out = heads
    ce = F.cross_entropy(policy, choice)
    bce = F.binary_cross_entropy_with_logits(logit, win)
    extra = bce.new_zeros(())
    if out is not None:
        extra = (F.binary_cross_entropy_with_logits(out[:, :2], aux[:, :2])
                 + F.mse_loss(out[:, 2].sigmoid(), aux[:, 2])
                 + F.mse_loss(out[:, 3].tanh(), aux[:, 3]))
    return torch.stack([ce + bce + .25 * extra, ce, bce, extra])


def schedule(step, steps, lr):
    warm = min(256, max(1, steps // 10))
    if step < warm:
        return lr * (step + 1) / warm
    t = (step - warm) / max(1, steps - warm - 1)
    return lr * (.55 + .45 * math.cos(math.pi * t))


def order(n, batch, steps):
    # Epoch shuffles are identical across arms, including after a partial restart.
    rng = np.random.default_rng(SEED)
    count = batch * steps
    if n < batch:
        raise ValueError('Need at least one training batch')
    return np.concatenate([rng.permutation(n) for _ in range(math.ceil(count / n))])[:count].reshape(steps, batch)


def train(arm, rows, vocab, args, signature, batches):
    torch.manual_seed(SEED)
    net = LegalNet(arm, vocab).to(args.device).train()
    opt = torch.optim.AdamW(net.parameters(), lr=args.lr, weight_decay=.01,
                            fused=args.device == 'cuda')
    state_path = args.work / (arm + '.resume.pt')
    t0 = time.monotonic()
    first = 0
    totals = torch.zeros(4, device=args.device, dtype=torch.float64)
    previous = 0.
    if state_path.exists():
        state = torch.load(state_path, map_location='cpu', weights_only=True)
        if state['signature'] != signature or state['arm'] != arm:
            raise ValueError('Checkpoint recipe/data mismatch')
        first = state['step']
        if state['next'] != batches[first:first+1].tolist():
            raise ValueError('Resume first batch mismatch')
        net.load_state_dict(state['weights'])
        opt.load_state_dict(state['optimizer'])
        totals.copy_(state['totals'])
        previous = state['seconds']
        del state
    for step in range(first, args.steps):
        x, choice, win, aux = collate([rows[i] for i in batches[step]], args.device)
        opt.zero_grad(set_to_none=True)
        opt.param_groups[0]['lr'] = schedule(step, args.steps, args.lr)
        with torch.autocast('cuda', dtype=torch.bfloat16, enabled=args.device == 'cuda'):
            loss = losses(net(x, training_heads=True), choice, win, aux)
        loss[0].backward()
        torch.nn.utils.clip_grad_norm_(net.parameters(), 1., error_if_nonfinite=True)
        opt.step()
        totals += loss.detach()
        done = step + 1
        if done % args.save_every == 0 or done == args.steps:
            if not torch.isfinite(totals).all():
                raise ValueError('Nonfinite loss')
            elapsed = previous + time.monotonic() - t0
            atomic(state_path, dict(signature=signature, arm=arm, step=done, seconds=elapsed,
                                    next=batches[done:done+1].tolist(), totals=totals.cpu(),
                                    weights=net.state_dict(), optimizer=opt.state_dict()))
            print(arm, done, 'loss', float(totals[0]/done), 'seconds', round(elapsed, 2), flush=True)
    path = args.work / (arm + '.pt')
    atomic(path, net.export(vocab))
    if path.stat().st_size > 70 * 2**20:
        raise ValueError('Export exceeds the 70 MiB model budget')
    return dict(seconds=previous + time.monotonic() - t0,
                parameters=sum(p.numel() for p in net.parameters()), bytes=path.stat().st_size,
                loss=dict(zip(['total', 'policy', 'bce', 'aux'], (totals / args.steps).tolist())),
                resumedAt=first, config=net.config, singleTrunk=arm == 'N3',
                summary=arm != 'N0', aux=list(AUX) if arm != 'N0' else [])


def calibration(y, p):
    # Mann-Whitney on probability ties, ECE on 10 equally spaced bins.
    _, j = np.unique(p, return_inverse=True)
    pos = np.bincount(j, weights=y)
    neg = np.bincount(j, weights=1-y)
    auc = (float((pos * (neg.cumsum() - neg/2)).sum() / (pos.sum() * neg.sum()))
           if pos.sum() and neg.sum() else None)
    bins = np.minimum((10*p).astype(int), 9)
    return dict(n=len(y), brier=float(np.mean((p-y)**2)), auc=auc,
                ece=float(np.abs(np.bincount(bins, weights=p-y)).sum()/len(y)),
                mean=float(p.mean()), actual=float(y.mean()))


@torch.inference_mode()
def evaluate(path, rows, args):
    t0 = time.monotonic()
    net, _ = load_export(path, args.device)
    scored = []
    aux_err = []
    for i in range(0, len(rows), args.batch_size):
        x, choice, y, aux = collate(rows[i:i + args.batch_size], args.device)
        logits, value, pred = net(x, training_heads=True)
        nll = F.cross_entropy(logits, choice, reduction='none')
        hit = (logits.argmax(1) == choice).float()
        scored.append(torch.stack([y, value.sigmoid(), nll, hit], dim=1).cpu())
        if pred is not None:
            pred = torch.cat([pred[:, :3].sigmoid(), pred[:, 3:].tanh()], dim=1)
            aux_err.append((pred - aux).square().cpu())
    scores = torch.cat(scored).double().numpy()
    if not np.isfinite(scores).all():
        raise ValueError('Nonfinite validation scores')
    y, p, nll, hit = scores.T
    policy = {}
    for b in ('all', *BUCKETS):
        # direction includes all root directions. refine/heroSkill overlap intentionally.
        mask = np.asarray([b == 'all' or r['bucket'] == b or (b == 'direction' and r['direction'])
                           for r in rows])
        policy[b] = dict(n=int(mask.sum()), nll=float(nll[mask].mean()) if mask.any() else None,
                         top1=float(hit[mask].mean()) if mask.any() else None)
    seeds, j = np.unique([r['seed'] for r in rows], return_inverse=True)
    # Per-seed sufficient statistics let both slices be bootstrapped identically.
    sums = np.stack([np.bincount(j, weights=v) for v in (np.ones_like(y), (y-p)**2, nll, hit)], 1)
    return dict(seconds=time.monotonic() - t0, value=calibration(y, p), policy=policy,
                aux_mse=dict(zip(AUX, torch.cat(aux_err).mean(0).tolist())) if aux_err else None,
                games=len(seeds), seedColumns=['seed', 'n', 'brierSum', 'nllSum', 'hits'],
                seedStats=[[int(seed), *s] for seed, s in zip(seeds, sums.tolist())])


def paired(a, b):
    """95% paired intervals. Delta = b - a, resampling whole validation games."""
    left = np.array(a['seedStats'])
    right = np.array(b['seedStats'])
    if not np.array_equal(left[:, :2], right[:, :2]):
        raise ValueError('Unpaired validation games')
    rng = np.random.default_rng(SEED)
    draws = rng.integers(len(left), size=(3000, len(left)))
    counts = left[draws, 1].sum(axis=1)
    deltas = right[:, 2:] - left[:, 2:]
    point = deltas.sum(0) / left[:, 1].sum()
    bounds = np.quantile(deltas[draws].sum(axis=1) / counts[:, None], [.025, .975], axis=0)
    return {k: [float(v), float(lo), float(hi)]
            for k, v, lo, hi in zip(('brier', 'nll', 'top1'), point, *bounds)}


def run(args):
    from s10.synth.data import load_data
    t0 = time.monotonic()
    if args.work.resolve() == args.out.resolve() or args.work.resolve().is_relative_to(args.out.resolve()):
        raise ValueError('Keep working files outside the output bundle')
    for d in (args.work, args.out):
        d.mkdir(exist_ok=True, parents=True)
    if min(args.steps, args.batch_size, args.save_every, args.lr) <= 0:
        raise ValueError('Expected positive training parameters')
    os.environ.setdefault('CUBLAS_WORKSPACE_CONFIG', ':4096:8')
    torch.set_num_threads(1)
    torch.use_deterministic_algorithms(True)
    torch.backends.mha.set_fastpath_enabled(False)
    manifest = json.loads((args.data / 'manifest.json').read_text())
    vocab, training, validation = load_data(args.data)
    tr, ntr = prepare(training, vocab)
    va, nva = prepare(validation, vocab)
    if tr & va or (len(tr), len(va)) != (manifest['train'], manifest['val']):
        raise ValueError('Invalid simulation split')
    batches = order(len(training), args.batch_size, args.steps)
    signature = dict(recipe='S10-1', data=manifest['digest'], vocab=vocab.digest, seed=SEED,
                     trainingGames=len(tr), validationGames=len(va), steps=args.steps, lr=args.lr,
                     device=args.device, batch=args.batch_size, torch=str(torch.__version__),
                     order=hashlib.sha256(batches.tobytes()).hexdigest())
    report = dict(recipe=signature, trainRows=len(training), validationRows=len(validation),
                  summaryRows=[ntr, nva], models={}, loadSeconds=time.monotonic()-t0)
    arms = SLICES[args.slice]
    for arm in arms:
        result = train(arm, training, vocab, args, signature, batches)
        result['val'] = evaluate(args.work / (arm + '.pt'), validation, args)
        report['models'][arm] = result
        atomic(args.work / (arm + '.json'), result)
        print(arm, result['val']['value'], result['bytes'], flush=True)
    val = {k: v['val'] for k, v in report['models'].items()}
    report['pairedSecondMinusFirst'] = paired(*(val[a] for a in arms))
    winner = min(arms, key=lambda k: (val[k]['value']['brier'], val[k]['policy']['all']['nll'], k))
    report.update(winner=winner, selection='min validation Brier; tie: policy NLL, arm',
                  seconds=time.monotonic()-t0)
    for arm in (arms if args.slice == 'A' else [winner]):
        path = args.work / (arm + '.pt')
        dest = args.out / path.name
        temp = dest.with_suffix('.partial')
        temp.write_bytes(path.read_bytes())
        temp.replace(dest)
    if sum(p.stat().st_size for p in args.out.glob('*.pt')) > 74 * 2**20:
        raise ValueError('Unexpected extra weights in output bundle')
    atomic(args.out / 'metrics.json', report)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    for key in ['data', 'out', 'work']:
        parser.add_argument('--' + key, type=Path, required=True)
    parser.add_argument('--slice', choices=SLICES, required=True)
    parser.add_argument('--device', choices=['cpu', 'cuda'], default='cuda')
    parser.add_argument('--steps', type=int, default=6144)
    parser.add_argument('--batch-size', type=int, default=128)
    parser.add_argument('--save-every', type=int, default=256)
    parser.add_argument('--lr', type=float, default=2e-4)
    run(parser.parse_args())

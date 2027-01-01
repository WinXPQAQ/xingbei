"""Synthetic S10 only. Never opens a replay or imports an evaluation reader."""
import hashlib
import json
import os
import random
from collections import Counter
from pathlib import Path

from binary_wire import decode_tensor
from model import HISTORY_V40_LEGACY_SENTINEL, HISTORY_V40_SENTINEL, HISTORY_V40_SYMBOLS, Vocabulary

BASE = 2004100000
TOTAL = 2400
TRAIN = 2160
STRIPE = 120
# Early pipeline debugging consumed validation seed BASE + 2166. Preserve
# its style, side, roster and first player while reserving a fresh deal.
RETIRED_VALIDATION = BASE + 2166
REPLACEMENT = BASE + TOTAL


def recipes(smoke=False, expanded=False):
    # Each 120-game stripe has the exact 20/35/25/20 mix. Alternate the
    # exploring colour and balance all 4 actor / opponent combinations.
    rows = []
    for offset in range(0, 6480 if expanded else TOTAL, STRIPE):
        styles = [('VV', 'V', 'V', None)] * 24 + [('MM', 'M', 'M', None)] * 30
        styles += [('MV', 'M', 'V', None), ('MV', 'V', 'M', None)] * 21
        styles += [('explore', r, b, side) for r in 'VM' for b in 'VM'
                   for side in ('red', 'blue')] * 3
        random.Random(BASE + offset).shuffle(styles)
        for j, (style, red, blue, explore) in enumerate(styles):
            i = offset + j
            seed = REPLACEMENT if BASE + i == RETIRED_VALIDATION else BASE + i
            if i >= TOTAL:
                seed = BASE + (i + 1 if i < 6240 else 10000 + i - 6240)
            rows.append(dict(seed=seed, start=i % 6, rosterIndex=i, val=TRAIN <= i < TOTAL,
                             style=style, red=red, blue=blue, explore=explore))
    if smoke:
        # A fresh development pair, outside both formal training and validation.
        rows = [dict(seed=BASE+99998, start=0, rosterIndex=99998, val=False,
                     style='MV', red='M', blue='V', explore=None),
                dict(seed=BASE+99999, start=1, rosterIndex=99999, val=True,
                     style='explore', red='V', blue='M', explore='red')]
        if expanded:
            rows.append(dict(rows[0], seed=BASE+99997, rosterIndex=99997, start=2))
    if expanded:
        for r in rows:
            r['test'] = r['seed'] == BASE+99997 if smoke else r['seed'] >= BASE+10000
    return rows


def training_vocab(vocab):
    return Vocabulary(list(dict.fromkeys([*vocab.symbols, *HISTORY_V40_SYMBOLS, HISTORY_V40_LEGACY_SENTINEL])))


def labels(row, end):
    """T through T+5 inclusive, just before T+6. Clamp the horizon at terminal."""
    t, n = row['turn'], end['turns']
    if not 1 <= t <= n or len(end['before']) != n + 1:
        raise ValueError('invalid turn ledger')
    win = int(row['team'] == end['winner'])
    sign = 1 if row['team'] == 'red' else -1
    delta = sign * (end['before'][min(t + 5, n)] - row['score'])
    return win, [int(win and not end['cups']), int(win and end['cups']),
                 min((n - t) / 100, 1.), delta / 30.]


def compact(payload):
    return json.dumps(payload, sort_keys=True, separators=(',', ':'), allow_nan=False).encode() + b'\n'


def digest(path):
    with Path(path).open('rb') as src:
        return hashlib.file_digest(src, 'sha256').hexdigest()


def commit(tmp, path):
    os.replace(tmp, path)
    fd = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def atomic(path, payload):
    tmp = path.with_suffix(path.suffix + '.tmp')
    with tmp.open('wb') as stream:
        stream.write(payload)
        stream.flush()
        os.fsync(stream.fileno())
    commit(tmp, path)


def save_block(path, games, config):
    """Write one stripe and then a commit marker. A missing marker forces regeneration."""
    tmp = path.with_suffix('.tmp')
    stats = Counter()
    with tmp.open('wb') as stream:
        for job, frames, end in games:
            if end['seed'] != job['seed'] or end['steps'] != len(frames) or not frames:
                raise ValueError('corrupt game boundary')
            stats.update({'games': 1, 'macros': end['macros'], 'cups': int(end['cups']),
                          'turns': end['turns'], 'frames': len(frames), job['style']: 1})
            stream.write(compact(dict(job=job, end=end)))
            for row, body in frames:
                win, aux = labels(row, end)
                stream.write(compact(dict(**row, win=win, aux=aux, length=len(body))))
                stream.write(body)
        stream.flush()
        os.fsync(stream.fileno())
    commit(tmp, path)
    meta = dict(file=path.name, sha256=digest(path), stats=stats, config=config)
    atomic(path.with_suffix('.json'), compact(meta))
    return meta


def verify_block(path, config):
    meta = json.loads(path.with_suffix('.json').read_bytes())
    if meta['config'] != config or meta['file'] != path.name or digest(path) != meta['sha256']:
        raise ValueError('cache mismatch, refuse mixing datasets')
    return meta


def finalize(folder, blocks, vocab, smoke, expanded=False):
    jobs = recipes(smoke, expanded)
    stats = sum((Counter(b['stats']) for b in blocks), Counter())
    if stats['games'] != len(jobs):
        raise ValueError('missing game')
    manifest = dict(smoke=smoke, symbols=vocab.symbols, blocks=blocks, **stats,
                    train=sum(not row['val'] for row in jobs), val=sum(row['val'] for row in jobs),
                    failures=0, fallbacks=0)
    if expanded:
        manifest['test'] = sum(r['test'] for r in jobs)
        manifest['train'] -= manifest['test']
    manifest['digest'] = hashlib.sha256(compact(manifest)).hexdigest()
    atomic(folder / 'manifest.json', compact(manifest))
    return manifest


def load_data(path):
    folder = Path(path)
    manifest = json.loads((folder / 'manifest.json').read_bytes())
    if manifest.pop('digest') != hashlib.sha256(compact(manifest)).hexdigest():
        raise ValueError('bad dataset digest')
    vocab = Vocabulary(manifest['symbols'])
    history = vocab.ids[HISTORY_V40_SENTINEL]
    expanded = 'test' in manifest
    jobs = recipes(manifest['smoke'], expanded)
    train, val, test = [], [], []
    i = summaries = 0
    for block in manifest['blocks']:
        file = folder / block['file']
        if verify_block(file, block['config']) != block:
            raise ValueError('bad block manifest')
        with file.open('rb') as stream:
            while header := stream.readline():
                item = json.loads(header)
                if item['job'] != jobs[i]:
                    raise ValueError('seed or split mismatch')
                job, end = jobs[i], item['end']
                i += 1
                target = test if job.get('test') else val if job['val'] else train
                for _ in range(end['steps']):
                    row = json.loads(stream.readline())
                    if (row['win'], row['aux']) != labels(row, end):
                        raise ValueError('label drift')
                    raw = stream.read(row.pop('length'))
                    obs = decode_tensor(row.pop('header'), raw, vocab, pipeline=True)
                    obs['v3'] = row.pop('v3')
                    if not 0 <= row['choice'] < obs['action_count'] or obs['action_count'] <= 1:
                        raise ValueError('choice out of bounds')
                    summaries += int((obs['tensors']['ids'] == history).any())
                    target.append(dict(**row, seed=job['seed'], obs=obs))
    if i != len(jobs) or not summaries or len(train) + len(val) + len(test) != manifest['frames']:
        raise ValueError('incomplete dataset or missing turnSummary')
    return (vocab, train, val, test) if expanded else (vocab, train, val)

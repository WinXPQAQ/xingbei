"""Block 2. Fixed R10 and R20, one non-blind evaluation seed."""
import json
import subprocess

import torch
import s2_run as panel
from s4b_probe import features
from s4b_gate import awake, activity

D = panel.OUT.parent / 's4c'
B = D.parent / 's4b'
ANCHOR = B / 's4b-r20.pt'
SEED = 1955000000


def read(path):
    return json.loads(path.read_text())


def command(rounds):
    args = read(B/'command-10-0.json')
    args[3] = str(D/'ppo')
    for flag, value in {
        '--initial': ANCHOR, '--bc-anchor': ANCHOR, '--extra-opponents': ANCHOR,
        '--revision': 's4c', '--actor-lr': '1.2e-5', '--critic-lr': '5e-5',
        '--entropy-schedule': '1:0.004,11:0.002', '--rounds': rounds,
        '--seed-base': 1798000000, '--dev-seed-base': 1888000000,
        '--replay-kl-seed-base': 1676000000,
    }.items():
        args[args.index(flag)+1] = str(value)
    return args


def stage(n):
    ppo = D/'ppo'
    done = max([int(p.stem.split('-')[1]) for p in ppo.glob('round-*.pt')
                if p.with_suffix('.pt.json').exists()] + [0])
    if done < n:
        args = command(n-done)
        panel.write_json_atomic(D/f'command-{n}-{done}.json', args)
        subprocess.run(args, check=True)
    dev = read(ppo/f'evaluations/dev-{n:06d}.json')
    assert dev['round'] == n and dev['dev_seed_base'] == 1888000000
    dst = D/f's4c-r{n}.pt'
    if not dst.exists():
        panel.export_weights_only(ppo/f'round-{n:06d}.pt', dst)
    assert panel.sha256_file(dst) == read(dst.with_suffix('.pt.json'))['sha256']
    cp = torch.load(dst, map_location='cpu', weights_only=False)
    assert len(cp['symbols']) == 3342
    f = features(cp)
    a = dev['anchors']
    metric = activity(a['handwritten-v3'], a['cup-anchor'])
    rounds = {d['round']: d['rollout_summary'] for pat in ('round-*.pt.json','reports/round-*.json')
              for p in ppo.glob(pat) for d in [read(p)] if d['round'] <= n}
    clean = set(rounds) == set(range(1,n+1)) and all(
        r['completed'] == 512 and not r['truncated'] for r in rounds.values())
    ok = clean and awake(f) and metric['passed']
    panel.write_json_atomic(D/f'gate-{n}.json',dict(features=f, awake=awake(f), clean=clean,
                            score=dev['dev_score'], activity=metric, passed=ok))
    return clean and (n == 20 or ok)


def main():
    assert panel.sha256_file(ANCHOR) == 'a3ecd89a9e622f715929d467b6c1af0c5ad020fd12ea25a6996b853ebe23ab7b'
    assert panel.sha256_file(B/'command-10-0.json') == '1d65a29126ad2ec581cc762448ff53a882b7a3b4ebbce69e2b5094110c50422d'
    for n in (10,20):
        if not stage(n):
            print('STOP', n, flush=True)
            return
    panel.D = D
    refs = {'v39': panel.inc, 'b20': ANCHOR}
    opponents = [*refs.values(), panel.g09, panel.g07, 'handwritten-v3']
    candidates = {f'r{i}': D/f's4c-r{i}.pt' for i in (20,10)}
    results = {}
    for name, path in {**refs, **candidates}.items():
        opps = [o for o in opponents if o != path]
        r = panel.evaluate(name, path, opps, SEED)
        assert len(r['opponents']) == len(opps)
        assert all(v['completed'] == 800 and not v['truncated'] for v in r['opponents'].values())
        results[name] = dict(activity=activity(r['opponents']['handwritten-v3']))
        if name in candidates:
            for ref, base in refs.items():
                ev = panel.eval_against_panel(path, base, panel.g09, panel.g07,
                    seed_base=SEED, pairs=400, out_json=D/(name+'.json'),
                    base_json=D/(ref+'.json'), workers=96, device='cuda', confirm=True)
                results[name][ref] = dict(ev, composite=panel.composite_gain(ev),
                                           decision=panel.decide_v40_promotion(ev))
    panel.write_json_atomic(D/'confirm.json', results)


if __name__ == '__main__':
    main()

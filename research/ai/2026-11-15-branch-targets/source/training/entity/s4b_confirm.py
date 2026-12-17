"""Non-blind paired S4-B evaluation. Never deploy or promote."""
import json
import torch
import s2_run as panel
from s4b_probe import features
from s4b_gate import awake, activity

D = panel.OUT.parent / 's4b'
SEED = 1954000000


def prepare():
    stats = {}
    for n in (5, 10, 15, 20):
        src = D / f'ppo/round-{n:06d}.pt'
        dst = D / f's4b-r{n:02d}.pt'
        if not dst.exists():
            panel.export_weights_only(src, dst)
        digest = panel.sha256_file(dst)
        assert digest == json.loads(dst.with_suffix('.pt.json').read_text())['sha256']
        dev = json.loads((D / f'ppo/evaluations/dev-{n:06d}.json').read_text())
        assert dev['round'] == n and dev['dev_seed_base'] == 1887000000
        f = features(torch.load(dst, map_location='cpu', weights_only=False))
        a = dev['anchors']
        stats[n] = dict(sha256=digest, features=f, awake=awake(f), score=dev['dev_score'],
                        activity=activity(a['handwritten-v3'], a['cup-anchor']))
    selected = [20, max((5,10,15), key=lambda n: stats[n]['score'])]
    panel.write_json_atomic(D/'selection.json', dict(stats=stats, selected=selected))
    return selected


def main():
    assert json.loads((D/'ppo/status.json').read_text())['completed_games'] == 10240
    selected = prepare()
    panel.D = D
    refs = {'v39': panel.inc, 'm1b': panel.K[2]}
    opponents = [*refs.values(), *panel.panel[1:]]
    candidates = {f'r{i:02d}': D/f's4b-r{i:02d}.pt' for i in selected}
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

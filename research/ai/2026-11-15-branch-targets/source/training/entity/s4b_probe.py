"""CPU diagnostics for the two S4-B checkpoints."""
import json
import statistics
import sys
from pathlib import Path

import torch
from model import TACTICAL_V38_SYMBOLS, REFINE_V41_SYMBOLS


def features(cp):
    results = {}
    for side in ('actor', 'critic'):
        w = cp['state'][side+'.features.weight'].float()
        for group, names in [('v38', TACTICAL_V38_SYMBOLS), ('v41', REFINE_V41_SYMBOLS)]:
            selected = w[[cp['symbols'].index(k) for k in names]]
            results[side+'_'+group] = dict(
                rms=selected.square().mean().sqrt().item(),
                rows=selected.square().mean(1).sqrt().tolist())
    return results


if __name__ == '__main__':
    import s4_probes as probes
    path = Path(sys.argv[1]).resolve()
    probes.OUT = path.parent
    f = features(torch.load(path, map_location='cpu', weights_only=False))
    print(f, flush=True)
    rows = probes.run(path)
    summary = probes.summarize(rows)
    summary['features'] = f
    for mode in ('fast', 'deep'):
        summary[mode]['mean_ms'] = statistics.mean(r[mode+'_ms'] for r in rows)
    path.with_suffix('.summary.json').write_text(json.dumps(summary, indent=2, allow_nan=False))

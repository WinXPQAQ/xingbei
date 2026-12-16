import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
"""Guard child, run from isolated source/training/entity. Confirm only."""
import json
from pathlib import Path
import subprocess
import sys

from run_v40_ladder import (eval_against_panel, composite_gain, decide_v40_promotion,
                            sha256_file, write_json_atomic)

root = Path('/tmp/v40-staging')
models = root / 'models'
run = root / 'run'
inc = models / 'v9-student-256x4-72h.pt'
g09 = models / 'v8-exit-g09-72h.pt'
g07 = models / 'v8-exit-g07-72h-init.pt'
teacher = run / 'rung-01-640x8/block-01/640x8-b01-r06-weights.pt'
targets = [run / rung / 'stepup-harvest' / f'targets-shard-{i:02d}.pt'
           for rung in ('rung-01-640x8', 'rung-02-768x8') for i in range(6)]
history = [g09, g07, models / 'morale-opponent-72h.pt', inc]


def command(width, layers, heads, output):
    init = inc if width == 256 else models / 'v9-teacher-384x6-72h.pt'
    warm = ['--init-student', init, '--lr', '8e-5', '--dagger-student-ratio', '0.25']
    if width == 384 and not init.exists():
        warm = ['--lr', '2e-4']
    return list(map(str, [sys.executable, '-u', 'distill_student.py', '--teacher', teacher,
        '--width', width, '--layers', layers, '--heads', heads, '--output', output,
        '--games', 1600, '--seed-base', 1570000000, '--epochs', 4, *warm,
        '--dagger-rounds', 2, '--dagger-extra-games', 800, '--dagger-polish-epochs', 2,
        '--workers', 96, '--device', 'cuda', '--hist-opponents', *[f'unified:{p}' for p in history],
        '--search-mix-ratio', '0.30', '--search-targets', *targets]))


def main():
    dest = Path.cwd().parents[2] / 'outputs'
    dest.mkdir(exist_ok=True)
    if sha256_file(teacher) != 'e482b8ed1518609dc4da820a4650665128d60f064203808e83bd60e030d566a6':
        raise ValueError('Unexpected teacher')
    for p in targets + history:
        if not p.is_file():
            raise FileNotFoundError(p)
    summary = {}
    for w, l, h in [(384, 6, 6), (256, 4, 4)]:
        name = f's0-{w}x{l}'
        pt = dest / (name + '.pt')
        cmd = command(w, l, h, pt)
        write_json_atomic(dest / (name + '-command.json'), cmd)
        if not (pt.exists() and pt.with_suffix('.pt.json').exists()):
            print('TRAIN', *cmd, flush=True)
            subprocess.run(cmd, check=True)
        print('CONFIRM', name, flush=True)
        ev = eval_against_panel(pt, inc, g09, g07, seed_base=1948000000, pairs=400,
             out_json=dest / (name + '-confirm.json'), base_json=dest / 'baseline.json',
             workers=96, device='cuda', confirm=True)
        ok, reason = decide_v40_promotion(ev)
        summary[name] = dict(ev, passed=ok, reason=reason, comp=composite_gain(ev),
                             sha256=sha256_file(pt))
        write_json_atomic(dest / (name + '-gate.json'), summary[name])
        print(json.dumps(summary[name]), flush=True)
    write_json_atomic(dest / 'summary.json', summary)


if __name__ == '__main__':
    main()

"""Standalone launcher for one pure-synthetic S10 slice. No service imports."""
import argparse
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

HERE = Path(__file__).resolve().parent
ENTITY = HERE.parents[1]
sys.path.insert(0, str(ENTITY))
os.environ.update(CUBLAS_WORKSPACE_CONFIG=':4096:8', XINGBEI_WIRE_MODE='typed',
                  PYTHONDONTWRITEBYTECODE='1', OMP_NUM_THREADS='1', MKL_NUM_THREADS='1',
                  OPENBLAS_NUM_THREADS='1', XINGBEI_COLLATE_MODE='gpu')
os.environ['PYTHONPATH'] = os.pathsep.join([str(ENTITY), str(HERE), os.environ.get('PYTHONPATH', '')])
from s10.synth.data import atomic, compact


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--v', type=Path, required=True)
    p.add_argument('--m', type=Path, required=True)
    p.add_argument('--slice', required=True, choices=['A', 'B', 'C'])
    p.add_argument('--work', type=Path)
    p.add_argument('--out', type=Path, required=True)
    p.add_argument('--smoke', action='store_true')
    p.add_argument('--device', choices=['cpu', 'cuda'], default='cuda')
    p.add_argument('--workers', type=int, choices=range(1, 21))
    p.add_argument('--collect-only', action='store_true')
    p.add_argument('--expect-digest')
    args = p.parse_args()
    if not args.work:
        args.work = Path(tempfile.mkdtemp(prefix='s10-synth-', dir='/tmp'))
    work, out = args.work.resolve(), args.out.resolve()
    if work == out or out in work.parents or work in out.parents:
        p.error('keep local scratch and exported inference artifacts disjoint')
    workers = args.workers or (1 if args.smoke else 16)
    path = work / 'data'
    if args.collect_only:
        import torch
        from s10.synth.collect import collect
        torch.set_num_threads(1)
        torch.use_deterministic_algorithms(True)
        torch.backends.cuda.matmul.allow_tf32 = False
        os.environ['XINGBEI_DIAGNOSTIC_DIR'] = str(work / 'diagnostics')
        collect(path, {'V': args.v, 'M': args.m}, args.smoke, workers, args.device, args.slice == "C")
        return
    started = time.monotonic()
    print(f'work={work} slice={args.slice} workers={workers}', flush=True)
    subprocess.run([sys.executable, '-B', __file__, *sys.argv[1:], '--work', str(work), '--collect-only'], check=True)
    meta = json.loads((path / 'manifest.json').read_bytes())
    if args.expect_digest and args.expect_digest != meta['digest']:
        raise ValueError('synthetic samples differ across slices')
    out.mkdir(parents=True, exist_ok=True)
    summary = {k: v for k, v in meta.items() if k not in ('symbols', 'blocks')}
    summary.update(seconds=round(time.monotonic() - started, 3), strategy='greedy+one-sided-T1.1',
                   workers=workers, weights=meta['blocks'][0]['config']['weights'])
    atomic(out / 'collection.json', compact(summary))
    print(summary, flush=True)
    command = [sys.executable, '-B', str(HERE / 'train.py'), '--data', str(path),
               '--work', str(work / args.slice), '--out', str(out), '--slice', args.slice,
               '--device', args.device]
    if args.slice == 'C':
        command[2] = str(HERE / 'v2.py')
        command += ['--v', str(args.v)]
    if args.smoke:
        command += ['--steps', '1', '--batch-size', '8']
    subprocess.run(command, check=True)
    size = sum(f.stat().st_size for f in out.rglob('*') if f.is_file())
    if any(f.is_symlink() for f in out.rglob('*')) or size > (85 if args.slice == "C" else 75) * 2**20:
        raise ValueError('unsafe or oversized export')
    print(f'completed in {time.monotonic()-started:.2f}s, exported bytes {size}', flush=True)


if __name__ == '__main__':
    main()

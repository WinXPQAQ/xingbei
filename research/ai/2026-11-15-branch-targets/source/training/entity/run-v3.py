"""Train a V3 shared scorer or continue from a shared checkpoint into an isolated hero run."""
import argparse
import fcntl
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys

from checkpoint_io import recover_checkpoint
from league import SPECIALIST_HEROES

FROZEN = ('frozen-current.pt', 'frozen-417.pt')
SOURCE = Path(__file__).resolve().parents[2]


def sha256(path):
    with path.open('rb') as data:
        return hashlib.file_digest(data, 'sha256').hexdigest()


def prepare(directory, initial, opponents, revision, phase, hero='sage'):
    directory.mkdir(exist_ok=True)
    checkpoints = {name: opponents / name for name in FROZEN}
    initial_name = f'{hero}-initial.pt'
    checkpoints[initial_name] = initial
    digests = {name: sha256(path) for name, path in checkpoints.items()}
    manifest = {
        'revision': revision,
        'ruleVariant': 'standard',
        'checkpoint_sha256': {name: digests[name] for name in FROZEN},
        'initial_checkpoints': {hero: {'file': initial_name, 'sha256': digests[initial_name]}},
        'lineage': {'initial': str(initial), 'mode': 'hierarchical-v3', 'phase': phase},
        'training_offset': 3700000 if phase == 'shared' else 3900000,
    }
    metadata = directory / 'manifest.json'
    if metadata.exists() and json.loads(metadata.read_text()) != manifest:
        raise ValueError(f'Run parameters differ from existing manifest: {directory}')
    for name, path in checkpoints.items():
        target = directory / name
        if not target.exists():
            pending = target.with_suffix('.pt.copying')
            shutil.copyfile(path, pending)
            pending.replace(target)
        if sha256(target) != digests[name]:
            raise ValueError(f'Checkpoint content changed: {target}')
    if not metadata.exists():
        pending = metadata.with_suffix('.json.tmp')
        pending.write_text(json.dumps(manifest, indent=2) + '\n')
        pending.replace(metadata)


def latest(directory):
    return next((p for p in sorted((directory / 'sage').glob('round-*.pt'), reverse=True)
                 if recover_checkpoint(p)), None)


def train(args, directory, phase, rounds, hero='sage'):
    cmd = [sys.executable, 'training/entity/specialists.py', str(directory),
           '--heroes', hero, '--decision-mode', 'hierarchical-v3', '--v3-phase', phase,
           '--workers', str(args.workers), '--games', str(args.games),
           '--eval-games', str(args.eval_games), '--eval-seed', str(args.eval_seed),
           '--rounds', str(rounds)]
    if phase == 'shared':
        cmd.append('--team')
    if args.rotation_start is not None:
        cmd.extend(['--rotation-start', str(args.rotation_start)])
    if args.champion_pool:
        cmd.extend(['--champion-pool', str(Path(args.champion_pool).resolve())])
    print(json.dumps({'phase': phase, 'workers': args.workers, 'directory': str(directory), 'rounds': rounds}), flush=True)
    subprocess.run(cmd, cwd=SOURCE, check=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('directory', type=Path)
    start = parser.add_mutually_exclusive_group(required=True)
    start.add_argument('--initial', type=Path)
    start.add_argument('--from-shared', type=Path, help='Start directly from a completed V3 shared checkpoint')
    parser.add_argument('--hero', default='sage', choices=SPECIALIST_HEROES)
    parser.add_argument('--opponents', type=Path, required=True)
    parser.add_argument('--revision', required=True)
    parser.add_argument('--workers', type=int, required=True)
    parser.add_argument('--games', type=int, default=192)
    parser.add_argument('--eval-games', type=int, default=288)
    parser.add_argument('--eval-seed', type=int, default=940000000)
    parser.add_argument('--rotation-start', type=int, help='Completed round at entry into the rolling specialist queue')
    parser.add_argument('--champion-pool', help='Use the per-hero evaluation winners at all seats')
    parser.add_argument('--shared-rounds', type=int, default=8)
    parser.add_argument('--hero-rounds', '--sage-rounds', dest='hero_rounds', type=int, default=0, help='Additional rounds. Zero runs until paused.')
    args = parser.parse_args()
    if args.rotation_start is not None and (args.rotation_start < 0 or not args.from_shared):
        parser.error('Rotation requires --from-shared and a nonnegative entry round')
    if (min(args.workers, args.games, args.eval_games, args.shared_rounds) < 1
            or args.games % 6 or args.eval_games % 6 or args.hero_rounds < 0):
        parser.error('Use positive workers/rounds and game counts divisible by six')
    directory = args.directory.resolve()
    initial = (args.from_shared or args.initial).resolve()
    opponents = args.opponents.resolve()
    directory.mkdir(parents=True, exist_ok=True)
    with (directory / 'pipeline.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if args.from_shared:
            phase = 'sage' if args.hero == 'sage' else 'specialist'
            branch = directory / args.hero
            prepare(branch, initial, opponents, args.revision, phase, args.hero)
            train(args, branch, phase, args.hero_rounds, args.hero)
            return
        shared = directory / 'shared'
        prepare(shared, initial, opponents, args.revision, 'shared')
        checkpoint = latest(shared)
        completed = int(checkpoint.stem.split('-')[1]) if checkpoint else 0
        if completed > args.shared_rounds:
            raise ValueError('Shared phase already went beyond the requested Sage starting round')
        if (shared / 'PAUSE').exists():
            return
        if completed < args.shared_rounds:
            train(args, shared, 'shared', args.shared_rounds - completed)
            checkpoint = latest(shared)
        if (shared / 'PAUSE').exists():
            return
        if not checkpoint or checkpoint.name != f'round-{args.shared_rounds:06d}.pt':
            raise RuntimeError('Shared phase did not finish at the requested checkpoint')
        phase = 'sage' if args.hero == 'sage' else 'specialist'
        branch = directory / args.hero
        prepare(branch, checkpoint, opponents, args.revision, phase, args.hero)
        train(args, branch, phase, args.hero_rounds, args.hero)


if __name__ == '__main__':
    main()

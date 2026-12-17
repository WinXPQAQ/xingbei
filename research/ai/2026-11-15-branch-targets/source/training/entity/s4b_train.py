"""Run only the requested stage. Resume against the absolute stage boundary."""
from s2_run import OUT, inc, g09, g07, K, sys, subprocess, write_json_atomic, export_weights_only
from s2_exploit import command

D = OUT.parent / 's4b'


def train(n):
    assert n in (10, 20)
    ppo = D / 'ppo'
    if n == 20 and not (D / 'r10.passed').exists():
        raise RuntimeError('Missing reviewed R10 gate')
    src = D / 'M1b-v41-init.pt'
    args = command(src)
    args[3] = str(ppo)
    for flag, value in {
        '--revision': 's4b', '--opponent-temperature': '1.0',
        '--bc-kl-schedule': '1:0.015', '--replay-kl-weight': '0.015',
        '--seed-base': '1797000000', '--dev-seed-base': '1887000000',
    }.items():
        args[args.index(flag)+1] = value
    args = args[:args.index('--extra-opponents')] + [
        '--extra-opponents', str(K[2]), str(g09), str(g07), '--bc-anchor', str(src),
        '--replay-kl-games', '200', '--replay-kl-seed-base', '1675000000',
        '--skill-kl-mult', '1.5']
    done = max([int(p.stem.split('-')[1]) for p in ppo.glob('round-*.pt')
                if p.with_suffix('.pt.json').exists()] + [0])
    if done < n:
        args += ['--rounds', str(n-done)]
        write_json_atomic(D / f'command-{n}-{done}.json', args)
        subprocess.run(args, check=True)
    assert (ppo / f'evaluations/dev-{n:06d}.json').is_file()
    export_weights_only(ppo / f'round-{n:06d}.pt', D / f's4b-r{n}.pt')


if __name__ == '__main__':
    train(int(sys.argv[1]))

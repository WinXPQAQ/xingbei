"""Package committed S0 source from the new repo. Default is a read-only Pod check."""
import argparse
import base64
import hashlib
import json
from pathlib import Path
import subprocess

REPO = Path.home() / 'Atelier/XingbeiAI/code'
POD = 'mmdit-vae-checker-kserve-7b55dd7fbc-8ms52'
SOURCE = 'research/ai/2026-11-15-branch-targets/source'


def remote(command):
    raw = subprocess.check_output([
        'koala-cli', 'pod', 'exec', POD, '--cluster', 'tenc-szr3212j',
        '--project-id', 'ieg-infra', '-n', 'ieg-infra', '-c', 'main',
        '-o', 'json', '--', command], timeout=120)
    response = json.loads(raw)
    result = response['results'][0]
    if not response['success'] or result['exitCode']:
        raise RuntimeError(result)
    return result['output'].strip()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--upload', action='store_true')
    parser.add_argument('--s1', action='store_true')
    parser.add_argument('--s1b', action='store_true')
    args = parser.parse_args()
    branch = 'daphne/s1b' if args.s1b else 'daphne/s1-critic' if args.s1 else 'daphne/s0'
    git = ['git', '-C', str(REPO)]
    rev = subprocess.check_output(git + ['rev-parse', 'refs/heads/'+branch], text=True).strip()
    data = subprocess.check_output(git + ['archive', '--format=tar.gz', f'{rev}:{SOURCE}'])
    digest = hashlib.sha256(data).hexdigest()
    print(REPO, rev, POD, len(data), digest)
    print(remote('cd /tmp/v40-staging && PATH="$PWD/bin:$PATH" node -v && '
                 'PYTHONPATH="$PWD/pydeps" python3 -c "import orjson;print(orjson.__version__)"'))
    if not args.upload:
        return
    folder = remote('mktemp -d /tmp/daphne-s1.XXXXXXXX' if args.s1 or args.s1b else 'mktemp -d /tmp/daphne-s0.XXXXXXXX')
    import re
    if not re.fullmatch(r'/tmp/daphne-s[01]\.[a-zA-Z0-9]{8}', folder):
        raise ValueError(folder)
    print(folder, flush=True)
    for pos in range(0, len(data), 48000):
        chunk = base64.b64encode(data[pos:pos+48000]).decode()
        remote(f'echo {chunk} | base64 -d >> {folder}/src.tgz')
    print(remote(f'cd {folder} && echo "{digest}  src.tgz" | sha256sum -c - && '
                 'mkdir source && tar xzf src.tgz -C source && test -s source/training/entity/distill_student.py'))


if __name__ == '__main__':
    main()

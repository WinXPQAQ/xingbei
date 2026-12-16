"""Watch one isolated guard and mirror immutable completed artifacts."""
import importlib.util
import json
from pathlib import Path
import re
import subprocess
import sys
import time
from s0_sync import POD

docs = Path.home() / 'codex_doc/xingbei-ai'
spec = importlib.util.spec_from_file_location('puller', docs / 'scripts/pull-exit-72h.py')
pull = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pull)


def collect(folder):
    if not re.fullmatch(r'/tmp/daphne-s0\.[a-zA-Z0-9]{8}', folder):
        raise ValueError(folder)
    out = docs / 'daphne-s0' / Path(folder).name
    out.mkdir(exist_ok=True)
    while True:
        status = pull.pod_exec(POD, f'cd {folder} && tail -2 guard/guard.log; tail -c 600 guard/child.log; echo')
        print(time.ctime(), status, flush=True)
        inventory = pull.pod_exec(POD, f'cd {folder}/outputs && for f in *.pt *.json; do '
            'test -f "$f" || continue; echo "$(stat -c %s "$f") $(sha256sum "$f")"; done')
        files = {}
        for line in inventory.splitlines():
            size, sha, name = line.split()
            if not re.fullmatch(r'[a-zA-Z0-9.-]+\.(pt|json)', name):
                raise ValueError(name)
            files[name] = (int(size), sha)
        for name, (size, sha) in files.items():
            if name.endswith('.pt') and name + '.json' not in files:
                continue
            path = out / name
            if not path.exists() or pull.sha256_file(path) != sha:
                print('pull', name, size, sha, flush=True)
                pull.download_file(POD, f'{folder}/outputs/{name}', path, size, sha)
                if pull.sha256_file(path) != sha:
                    raise ValueError(name)
            if name.endswith('.pt'):
                for n in (1, 2):
                    log = out / f'{name}-probe{n}.log'
                    if not log.exists():
                        tmp = log.with_suffix('.tmp')
                        with tmp.open('w') as f:
                            subprocess.run([sys.executable, str(Path(__file__).with_name('s0_probe.py')), str(path)], stdout=f, check=True)
                        tmp.replace(log)
                        print(log.read_text(), flush=True)
        if 'summary.json' in files:
            print((out/'summary.json').read_text())
            return
        time.sleep(90)


if __name__ == '__main__':
    collect(sys.argv[1])

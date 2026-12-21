"""CPU-only simulation and transport check. Run from the repository root."""
import argparse
import hashlib
import importlib
import json
import os
from pathlib import Path
import resource
import shutil
import subprocess
import sys
import threading
import time

ROOT = Path(__file__).resolve().parent
import signal
sys.dont_write_bytecode = True
SHA = '9a79828c1707014945288abd228119f8075924cfae6258a306c13613e9a0d80e'


def read(path):
    try:
        return Path(path).read_text().strip()
    except OSError:
        return None


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream,'sha256').hexdigest()


def quotas():
    cg = Path('/sys/fs/cgroup')
    rel = next((s[3:].lstrip('/') for s in (read('/proc/self/cgroup') or '').splitlines()
                if s.startswith('0::')), '')
    path = cg/rel if '..' not in Path(rel).parts and (cg/rel).is_dir() else cg
    levels = []
    while path.is_relative_to(cg):
        levels.append({k:read(path/k) for k in ('cpu.max','memory.max','memory.current',
                                                'pids.max','pids.current','cpuset.cpus.effective')})
        path = path.parent
    mem = {line.split(':')[0]:line.split(':')[1].strip()
           for line in (read('/proc/meminfo') or '').splitlines()
           if line.startswith(('MemTotal:', 'MemAvailable:', 'SwapTotal:'))}
    return dict(cpu_count=os.cpu_count(), affinity=len(os.sched_getaffinity(0)),
                nproc=resource.getrlimit(resource.RLIMIT_NPROC), meminfo=mem,
                cgroup_leaf_to_root=levels, total_bytes={k:shutil.disk_usage(k).total for k in ("/tmp","/dev/shm") if Path(k).exists()}, free_bytes={k:shutil.disk_usage(k).free
                for k in ('/tmp','/dev/shm') if Path(k).exists()})


def rss(pid):
    return next((int(s.split()[1]) for s in (read(f'/proc/{pid}/status') or '').splitlines()
                 if s.startswith('VmRSS:')), 0)


def simulate(workers):
    nodes = []
    stop = threading.Event()
    peaks = dict(python_kib=0, children_kib=0, combined_kib=0)
    def monitor():
        while not stop.is_set():
            children = (read(f'/proc/self/task/{os.getpid()}/children') or '').split()
            parent, nodes = rss('self'), sum(map(rss,children))
            for k,x in zip(peaks,(parent,nodes,parent+nodes)):
                peaks[k] = max(peaks[k],x)
            stop.wait(.05)
    thread = threading.Thread(target=monitor,daemon=True)
    thread.start()
    def batch(first):
        data = []
        for offset in range(0,8,workers):
            for i,node in enumerate(nodes):
                node.stdin.write(str(first+offset+i)+'\n')
                node.stdin.flush()
            for i,node in enumerate(nodes):
                row = json.loads(node.stdout.readline())
                if row['pid'] != node.pid or row['seed'] != first+offset+i:
                    raise RuntimeError('IPC mismatch')
                data.append(row)
        return data

    try:
        start = time.monotonic()
        for _ in range(workers):
            nodes.append(subprocess.Popen(['node','probe.mjs'], stdin=subprocess.PIPE,
                                          stdout=subprocess.PIPE, text=True))
        cold = batch(1959100000)
        mid = time.monotonic()
        warm = batch(1959100008)
        elapsed = time.monotonic()-mid
        rows = cold + warm
        complete = sum(r['terminated'] and not r['truncated'] and not r['inabilityForfeits']
                       and r['decisions']>0 for r in rows)
        return dict(workers=workers, reused=len({r['pid'] for r in cold} & {r['pid'] for r in warm}),
                    cold_s=mid-start, warm_s=elapsed, warm_games_per_s=8/elapsed,
                    complete=complete, rows=rows, peak_rss=peaks, ok=complete==16)
    finally:
        stop.set()
        thread.join()
        for node in nodes:
            if node.poll() is None:
                node.kill()
            node.wait()


def timeout(*_):
    raise TimeoutError('preflight deadline')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--workers',type=int,nargs='+',choices=[2,4,8],default=[2,4,8])
    args = parser.parse_args()
    os.environ['CUDA_VISIBLE_DEVICES']=''
    signal.signal(signal.SIGALRM, timeout)
    signal.alarm(250)
    out = args.out
    os.environ['XINGBEI_DIAGNOSTIC_DIR']=str(out/'diag')
    out.mkdir(parents=True,exist_ok=True)
    report = dict(python=sys.version.split()[0],resources=quotas(),packages={},runs=[],ok=False)
    def save():
        data = json.dumps(report,indent=2)
        (out/'preflight.json').write_text(data)
    try:
        for name in ('torch','numpy','orjson'):
            try:
                report['packages'][name]=importlib.import_module(name).__version__
            except Exception as exc:
                report['packages'][name]=dict(error=type(exc).__name__)
        try:
            report['node'] = subprocess.check_output(['node','--version'],text=True,timeout=10).strip()
        except (OSError,subprocess.SubprocessError) as exc:
            report['node_error'] = type(exc).__name__
        source = ROOT/'sample.txt'
        report['bytes'] = source.stat().st_size
        report['sha256'] = digest(source)
        if report['sha256'] != SHA:
            raise ValueError('sample.txt hash mismatch')
        dest = out/'echo_sample.txt'
        shutil.copyfile(source,dest)
        report['echo_sha256'] = digest(dest)
        if report['echo_sha256'] != SHA:
            raise ValueError('echo mismatch')
        if 'torch' in sys.modules:
            report['cuda_build'] = sys.modules['torch'].version.cuda
        save()
        if 'node_error' in report:
            return
        for w in args.workers:
            report['runs'].append(simulate(w))
            save()
        report['ok']=all(r['ok'] and r['workers']==r['reused'] for r in report['runs']) and isinstance(report['packages']['torch'],str)
    except Exception as exc:
        report['error']=type(exc).__name__+': '+str(exc)[:180]
    finally:
        save()
        print(json.dumps(report),flush=True)


if __name__=='__main__':
    main()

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
sys.path.insert(0, str(ROOT/'training/entity'))
sys.dont_write_bytecode = True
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


def simulate(model, vocab, workers, jobs):
    from pool import GameRuntime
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
    try:
        with GameRuntime() as rt:
            def batch(n):
                start = time.monotonic()
                result = rt.run(model,vocab,jobs[:n],workers=workers,device='cpu',binary=True)
                elapsed = time.monotonic()-start
                stats = result['stats']
                rows = result['results']
                complete = sum(bool(r['terminated'] and not r['truncated'] and not r.get('failed')
                                    and not r.get('inabilityForfeits')) for r in rows)
                return dict(games=n,complete=complete,seconds=elapsed,games_per_s=n/elapsed,
                            started=stats['workers_started'],reused=stats['workers_reused'],
                            binary_frames=stats["binary_frames"],binary_bytes=stats["binary_bytes"],
                            truncated=sum(bool(r["truncated"]) for r in rows),
                            forfeits=sum(bool(r.get("inabilityForfeits")) for r in rows),
                            decisions=stats['decisions'],wins=[r.get('winner') for r in rows])
            cold = batch(workers)
            warm = batch(8)
    finally:
        stop.set()
        thread.join()
    good = (cold['started']==warm['reused']==workers and cold['complete']==workers
            and warm['complete']==8 and all(b['binary_frames']==b['decisions']>0 for b in (cold,warm)))
    return dict(workers=workers,cold=cold,warm=warm,peak_rss=peaks,ok=good)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--out',type=Path,required=True)
    parser.add_argument('--workers',type=int,nargs='+',choices=[2,4,8],default=[2,4,8])
    args = parser.parse_args()
    out = args.out
    out.mkdir(parents=True,exist_ok=True)
    report = dict(python=sys.version.split()[0],resources=quotas(),packages={},runs=[],ok=False)
    report.update(PATH=os.environ.get('PATH'), node_path=shutil.which('node'))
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
        payload = hashlib.shake_256(b'xingbei-r16-preflight-03').digest(1 << 20)
        dest = out/'sample.bin'
        dest.write_bytes(payload)
        report['bytes'] = dest.stat().st_size
        report['sha256'] = hashlib.sha256(payload).hexdigest()
        report['echo_sha256'] = digest(dest)
        if report['echo_sha256'] != report['sha256']:
            raise ValueError('sample mismatch')
        import torch
        torch.set_num_threads(1)
        report['cuda_build'] = torch.version.cuda
        save()
        if 'node_error' in report:
            return
        from s5_refine_eval import panel
        from model import EntityPolicy, Vocabulary
        torch.random.default_generator.manual_seed(42)
        vocab = Vocabulary()
        model = EntityPolicy(len(vocab.symbols),width=16,layers=1).eval()
        os.environ['XINGBEI_DIAGNOSTIC_DIR']=str(out.resolve()/'diag')
        jobs = panel(4,'handwritten-v3',seed_base=1959100000)
        for j in jobs:
            j.update(measureUltimates=False,revision='cpu-preflight')
        for w in args.workers:
            report['runs'].append(simulate(model,vocab,w,jobs))
            save()
            if not report['runs'][-1]['ok']:
                return
        report['ok']=int(report['node'].lstrip('v').split('.')[0])>=20
    except Exception as exc:
        report['error']=type(exc).__name__+': '+str(exc)[:180]
    finally:
        save()
        print(json.dumps(report),flush=True)


if __name__=='__main__':
    main()

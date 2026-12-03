"""Yielding traffic guard for V3.3 training on shared inference pods (e.g. qtj95).

Runs a configured training command ONLY while the local checker service is ready
and idle (no decode jobs queued/running in StarRocks, no active job-* dirs in
H3_VAE_CHECKER_WORK_DIR, and no HOLD file). Fails closed if StarRocks is
configured but unavailable, and reaps the entire child process group on yield
or exit so no CUDA grandchild can survive.
"""
import argparse
import ctypes
import datetime
import errno
import fcntl
import json
import os
from pathlib import Path
import select
import signal
import struct
import subprocess
import sys
import threading
import time
import urllib.request

WORKSPACES = Path(os.environ.get('H3_VAE_CHECKER_WORK_DIR', '/tmp/h3-vae-checker-work'))
IDLE_SECONDS = 60
EVENT = struct.Struct('iIII')
CREATE = 0x100 | 0x80
WATCH_LOST = 0x4000 | 0x8000 | 0x400 | 0x800


def log(event, **fields):
    print(json.dumps(dict(time=datetime.datetime.now(datetime.timezone.utc).isoformat(), event=event, **fields)), flush=True)


def pgid_alive(pgid):
    """Return True if any non-zombie process still belongs to process group `pgid`."""
    proc_root = Path('/proc')
    if proc_root.is_dir():
        for entry in proc_root.iterdir():
            if not entry.name.isdigit():
                continue
            try:
                stat = (entry / 'stat').read_text()
            except OSError:
                continue
            rparen = stat.rfind(')')
            if rparen < 0:
                continue
            fields = stat[rparen + 2:].split()
            if len(fields) >= 3:
                state = fields[0]
                try:
                    pgrp = int(fields[2])
                except ValueError:
                    continue
                if pgrp == pgid and state not in ('Z', 'X'):
                    return True
        return False
    try:
        os.killpg(pgid, 0)
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True


def kill_process_group(pgid, *, proc=None, timeout=10.0):
    """Send SIGTERM then SIGKILL to the full process group, reaping `proc` so no zombie pins PGID."""
    try:
        os.killpg(pgid, signal.SIGTERM)
    except ProcessLookupError:
        if proc is not None and proc.poll() is None:
            try:
                proc.wait(timeout=1.0)
            except subprocess.TimeoutExpired:
                pass
        return True
    time.sleep(0.15)
    if proc is not None:
        proc.poll()
    if not pgid_alive(pgid):
        return True

    try:
        os.killpg(pgid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    if proc is not None:
        try:
            proc.wait(timeout=min(5.0, timeout))
        except subprocess.TimeoutExpired:
            pass
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if proc is not None:
            proc.poll()
        if not pgid_alive(pgid):
            return True
        try:
            os.killpg(pgid, signal.SIGKILL)
        except ProcessLookupError:
            return True
        time.sleep(0.1)
    if proc is not None:
        proc.poll()
    return not pgid_alive(pgid)


def supervised_worker(expected_parent, cwd, command):
    """Run child inside its own process group; reap the entire group on exit or parent death."""
    if os.getppid() != expected_parent:
        return 1
    child = subprocess.Popen(['nice', '-n', '10', *command], cwd=cwd)
    try:
        while os.getppid() == expected_parent:
            try:
                return child.wait(timeout=0.25)
            except subprocess.TimeoutExpired:
                pass
        os.killpg(os.getpgrp(), signal.SIGKILL)
        return 1
    finally:
        # Ensure no background grandchild spawned by command survives wrapper exit.
        try:
            child.kill()
        except ProcessLookupError:
            pass


def terminate_group(proc, pgid, reason):
    if proc is None and pgid is None:
        return
    target_pgid = pgid if pgid is not None else proc.pid
    log('yield', reason=reason, pgid=target_pgid)
    gone = kill_process_group(target_pgid, proc=proc, timeout=10.0)
    if not gone or pgid_alive(target_pgid):
        log('group-still-alive', pgid=target_pgid, reason=reason)
        raise RuntimeError(f'Failed to terminate process group {target_pgid} cleanly')
    log('group-stopped', pgid=target_pgid)


def run_guard(work_dir, source_dir, command, *, extra_env, restart_on_zero=False):
    work_dir = Path(work_dir).resolve()
    work_dir.mkdir(parents=True, exist_ok=True)
    probe = ['starting', 0.0]
    shutdown = threading.Event()
    sr_required = bool(os.getenv('H3_VAE_DECODE_ARTIFACT_ROOT'))

    def poll_queue_and_readiness():
        store = None
        while not shutdown.is_set():
            try:
                with urllib.request.urlopen('http://127.0.0.1:8000/readyz', timeout=2) as response:
                    ready = json.load(response).get('ready') is True
                if not ready:
                    reason = 'not-ready'
                elif sr_required:
                    # Fail-closed: retry SRStore init if unavailable; never assume idle.
                    if store is None:
                        from h3_vae_checker.state_store import SRStore
                        store = SRStore.from_env(dict(os.environ, H3_VAE_DECODE_SR_TIMEOUT_SECONDS='2'))
                    with store._session('v33 training idle check') as cur:
                        cur.execute(f"SELECT 1 FROM {store.qualified} WHERE state IN ('queued','running') LIMIT 1")
                        busy = bool(cur.fetchone())
                    reason = 'decode-queue' if busy else ''
                else:
                    reason = ''
            except Exception as error:
                store = None
                reason = 'probe-error-' + type(error).__name__
            probe[0], probe[1] = reason, time.monotonic()
            shutdown.wait(4)

    libc = ctypes.CDLL(None, use_errno=True)
    fd = libc.inotify_init1(os.O_NONBLOCK | os.O_CLOEXEC)
    if fd < 0:
        raise OSError(ctypes.get_errno(), 'inotify_init1')
    if libc.inotify_add_watch(fd, os.fsencode(WORKSPACES), CREATE | 0x400 | 0x800) < 0:
        err = ctypes.get_errno()
        os.close(fd)
        raise OSError(err, 'inotify_add_watch')

    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: shutdown.set())

    threading.Thread(target=poll_queue_and_readiness, daemon=True).start()
    child = None
    child_pgid = None
    last_busy = time.monotonic()
    previous = None
    env = dict(os.environ, **extra_env)

    try:
        while not shutdown.is_set():
            now = time.monotonic()
            event_busy = False
            if select.select([fd], [], [], 0.15)[0]:
                try:
                    data = os.read(fd, 65536)
                except OSError as e:
                    if e.errno != errno.EAGAIN:
                        raise
                    data = b''
                offset = 0
                while offset < len(data):
                    _, mask, _, size = EVENT.unpack_from(data, offset)
                    name = data[offset + EVENT.size:offset + EVENT.size + size].rstrip(b'\0')
                    offset += EVENT.size + size
                    if mask & WATCH_LOST:
                        raise RuntimeError('checker workspace watch invalidated')
                    if (mask & CREATE) and name.startswith(b'job-'):
                        event_busy = True
            if not (WORKSPACES / '.owner').is_file():
                raise RuntimeError('checker workspace missing')
            reason, updated = probe[0], probe[1]
            if now - updated > 12:
                reason = 'probe-unavailable'
            if event_busy or any(p.name.startswith('job-') for p in WORKSPACES.iterdir()):
                reason = 'checker-workspace'
            if (work_dir / 'HOLD').exists():
                reason = 'operator-hold'

            if reason:
                last_busy = time.monotonic()
                if child is not None or child_pgid is not None:
                    terminate_group(child, child_pgid, reason)
                    child = None
                    child_pgid = None
                state = 'waiting'
            elif now - last_busy < IDLE_SECONDS:
                state = 'cooldown'
            else:
                if child is not None:
                    code = child.poll()
                    if code is not None:
                        # Reap any lingering grandchildren in the session process group before clearing state.
                        terminate_group(child, child_pgid, 'child-exit-cleanup')
                        log('child-exited', returncode=code)
                        child = None
                        child_pgid = None
                        if code != 0:
                            raise RuntimeError(f'Guarded command exited with code {code}')
                        if not restart_on_zero:
                            log('done')
                            return 0
                if child is None and not (work_dir / 'PAUSE').exists():
                    log_file = work_dir / 'runner.log'
                    with log_file.open('ab') as out:
                        wrapper = [
                            sys.executable, str(Path(__file__).resolve()),
                            '--internal-worker', str(os.getpid()), str(source_dir), '--', *command,
                        ]
                        child = subprocess.Popen(
                            wrapper, env=env, cwd=str(source_dir), start_new_session=True,
                            stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT,
                        )
                    child_pgid = child.pid
                    (work_dir / 'runner.pid').write_text(f'{child_pgid}\n')
                    log('started', pid=child_pgid, command=command)
                state = 'running' if child is not None else 'paused'

            current = (state, reason, child_pgid)
            if current != previous:
                log('state', state=state, reason=reason, pid=child_pgid)
                previous = current
    finally:
        terminate_group(child, child_pgid, 'guard-exit')
        os.close(fd)
    return 0


def main():
    if len(sys.argv) >= 5 and sys.argv[1] == '--internal-worker':
        parent_pid = int(sys.argv[2])
        cwd = sys.argv[3]
        sep = sys.argv.index('--', 4)
        cmd = sys.argv[sep + 1:]
        raise SystemExit(supervised_worker(parent_pid, cwd, cmd))

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--work-dir', type=Path, required=True)
    parser.add_argument('--source-dir', type=Path, required=True)
    parser.add_argument('--node-bin', type=Path, default=Path('/tmp/v3-sage-training.j70XUfXo/deps/node-v22.11.0-linux-x64/bin'))
    parser.add_argument('--deps-python', type=Path, default=Path('/tmp/v3-sage-training.j70XUfXo/deps/python'))
    parser.add_argument('--restart-on-zero', action='store_true')
    parser.add_argument('command', nargs=argparse.REMAINDER)
    args = parser.parse_args()
    cmd = args.command[1:] if args.command and args.command[0] == '--' else args.command
    if not cmd:
        parser.error('Provide command after --')

    args.work_dir.mkdir(parents=True, exist_ok=True)
    extra_env = {
        'PATH': f"{args.node_bin}:{os.environ.get('PATH', '')}",
        'PYTHONPATH': f"{args.deps_python}:{args.source_dir / 'training/entity'}",
        'OMP_NUM_THREADS': '2',
        'MKL_NUM_THREADS': '2',
        'OPENBLAS_NUM_THREADS': '2',
        'XINGBEI_TORCH_THREADS': '2',
        'XINGBEI_NODE_FLAGS': '--invocation-count-for-turbofan=100000',
        'PYTHONDONTWRITEBYTECODE': '1',
        'PYTHONUNBUFFERED': '1',
    }
    with (args.work_dir / 'traffic-guard.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        raise SystemExit(run_guard(args.work_dir, args.source_dir, cmd, extra_env=extra_env, restart_on_zero=args.restart_on_zero))


if __name__ == '__main__':
    main()

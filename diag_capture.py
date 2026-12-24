"""One-shot diagnostics for #4910. Never write tournament results."""
import json
import threading
import time
import traceback
from pathlib import Path

local = threading.local()
owners = {}
lock = threading.Lock()
stop = threading.Event()
path = Path("outputs/diag_o31.json")
start = time.monotonic()
fast = []


class Cancelled(Exception):
    pass


def check():
    if stop.is_set():
        raise Cancelled()


def context(cfg, ctx):
    seat = ctx["seat"]
    local.node = dict(seed=cfg["seed"], side=cfg["candidateTeam"], seat=seat,
                      hero=ctx["diagHero"], turn=ctx["diagTurn"],
                      requestType=ctx["requestType"], skillId=ctx.get("skillId"),
                      stage=ctx.get("stage"), canSearch=ctx["canSearch"],
                      prefix_length=len(ctx["prefix"]), failures=[])


def inspect_batch(jobs, results, valid_values):
    for job, result in zip(jobs, results):
        r = result or {}
        used, expected = r.get("forcedUsed", 0), len(job["forced"])
        if not result or r.get("failed"):
            reason = "worker_failure"
        elif used != expected or r.get("diagProgress"):
            reason = "prefix_length"
        elif r.get("inabilityForfeits"):
            reason = "inabilityForfeits"
        elif "resample" in job and not list(valid_values([0], [job], [r])):
            reason = "invalid_value"
        else:
            continue
        node = owners[id(job)]
        node["failures"].append(dict(
            reason=reason, sample_error=r.get("error") or r.get("truncationReason") or reason,
            forcedUsed=used, len_forced=expected, inabilityForfeits=r.get("inabilityForfeits"),
            resample_seed=job.get("resample", {}).get("seed"), forced=job["forced"],
            progress=r.get("diagProgress"), terminated=r.get("terminated"), winner=r.get("winner")))


def batch_error(jobs, exc):
    nodes = {id(owners[id(j)]): owners[id(j)] for j in jobs}
    sources = [dict(n) for n in nodes.values() if n["failures"]]
    for node in nodes.values():
        node.update(sources=sources, batch_size=len(jobs), batch_nodes=len(nodes),
                    batch_exception=repr(exc), trace=traceback.format_exc()[-1600:])


def finish(status, decision=None, exc=None):
    with lock:
        if stop.is_set():
            return
        d = decision or {}
        node = getattr(local, "node", {})
        sources = node.get("sources") or ([node] if node.get("failures") else [])
        bad = [f for n in sources for f in n["failures"]]
        report = dict(status=status, seconds=time.monotonic()-start, fast_tail=fast,
                      observer=node, sources=sources, decision=d,
                      searchFallback=d.get("searchFallback"),
                      exception=repr(exc) if exc else None,
                      failing_rollout_count=len(bad) if bad else None,
                      sample_error=bad[0]["sample_error"] if bad else node.get("batch_exception"),
                      **{k: bad[0].get(k) if bad else None for k in
                         ("forcedUsed", "len_forced", "inabilityForfeits")})
        report.update({k:v for k,v in (sources or [node])[0].items() if k not in
                       ("sources","failures","trace")})
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(report, indent=2, ensure_ascii=False, default=str))
        tmp.replace(path)
        stop.set()

"""Synthetic paired search evaluation. One shared rollout pool, serial CPU smoke."""

import argparse
import collections
import hashlib
import json
import os
import queue
import threading
from concurrent.futures import Future, ThreadPoolExecutor
import subprocess
import sys
import time
from functools import partial
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parent
ENTITY = ROOT / "research/ai/2026-11-15-branch-targets/source/training/entity"
sys.path[:0] = [str(ENTITY), str(ROOT / "xingbei-cli/tools")]
import torch
import serve_v36_local as srv
from model import collate, EntityPolicy
from phase_weights import PREFIX
from pool import GameRuntime
from search_v36 import build_harvest_configs, select_search_choice
from track_probes import probes

WEIGHT = ROOT / "phase2a_critic_v39.pt"
DELTA = ROOT / "v39_critic_only_fp32.pt"
CAP = 48
MAX_GAMES = 16


def configure_pipeline(device):
    os.environ["XINGBEI_DECODE_MODE"] = "packed"
    os.environ["XINGBEI_WIRE_MODE"] = "typed"
    if device == "cuda":
        os.environ["XINGBEI_COLLATE_MODE"] = "gpu"


def network(baseline=False):
    assert (
        hashlib.sha256(WEIGHT.read_bytes()).hexdigest()
        == "4c737b1718c0fa665656045ce39579637fa767beae3548c71fea6fbffcb2d5cb"
    )
    cp = torch.load(WEIGHT, map_location="cpu", weights_only=True)
    if baseline:
        delta = torch.load(DELTA, map_location="cpu", weights_only=True)
        assert set(delta["state"]) == {k for k in cp["state"] if k.startswith(PREFIX)}
        cp["state"].update(delta["state"])
        cp["config"]["value_scale"] = delta["value_scale"]
    m, v = EntityPolicy.restore(cp)
    assert m.value_scale == (1.55 if baseline else 1.0)
    return m.eval().requires_grad_(False), v


local = threading.local()


def evidence(jobs, results):
    bad = [i for i, (j, r) in enumerate(zip(jobs, results))
           if not r or r.get("failed") or r.get("forcedUsed", 0) != len(j["forced"])
           or r.get("inabilityForfeits")]
    i = bad[0]
    r = results[i] or {}
    entries = r.get("inabilityForfeits") or []
    record = dict(job=jobs[i], rollout_index=i, failing_rollout_count=len(bad),
                  bad_indices=bad, slice_size=len(jobs), forfeits=entries,
                  error_kind="inabilityForfeits" if entries else "invalid_prefix")
    try:
        record["archive"] = json.loads(Path(entries[0]["file"]).read_text())
    except (IndexError, KeyError, TypeError, OSError, ValueError) as exc:
        record["archive_error"] = repr(exc)
    return record


class CheckedPool:
    def __init__(self, rt):
        self.rt = rt
        self.worlds = 0
        self.pool_stats = collections.Counter()
        self.last = time.monotonic()

    def run(self, model, vocab, jobs, **kw):
        self.check_inputs(jobs)
        out = self._evaluate(model, vocab, jobs, **kw)
        self.validate(jobs, out["results"])
        return out

    @staticmethod
    def check_inputs(jobs):
        assert all(j.get("startState") and j.get("startConfig") for j in jobs)

    def _evaluate(self, model, vocab, jobs, **kw):
        if kw["device"] == "cpu" and time.monotonic() - self.last > 115:
            print("CPU batch complete", self.worlds, flush=True)
            time.sleep(15)
            self.last = time.monotonic()
        out = self.rt.run(model, vocab, jobs, **kw)
        stats = out["stats"]
        for key in ("parse_seconds", "decode_seconds", "collate_seconds",
                    "infer_seconds", "queue_wait_seconds", "decisions", "batches"):
            self.pool_stats[key] += stats[key]
        self.pool_stats["max_batch"] = max(self.pool_stats["max_batch"], stats["max_batch"])
        assert len(jobs) == len(out["results"])
        return out

    def validate(self, jobs, results):
        assert len(jobs) == len(results)
        for job, r in zip(jobs, results):
            assert (
                r
                and not r.get("failed")
                and r.get("forcedUsed", 0) == len(job["forced"])
            ), "invalid prefix"
            assert not r.get("inabilityForfeits")
        self.worlds += sum("resample" in job for job in jobs)


class Broker:
    """Only the rollout broker enters GameRuntime. Callers block once per request."""

    def __init__(self, kind, evaluate, stats, pool=None):
        self.pool = pool
        self.kind, self.evaluate, self.stats = kind, evaluate, stats
        self.queue = queue.Queue()
        self.thread = threading.Thread(target=self.loop, name=kind)
        self.thread.start()

    def run(self, proxy, vocab, jobs, **options):
        if self.pool is not None:
            self.pool.check_inputs(jobs)
        future = Future()
        options.pop("workers", None)  # Pool size applies to the merged batch.
        key = (
            proxy.model,
            options.get("evaluation_temperature", None),
            "branch" in jobs[0],
        )
        self.queue.put((key, future, jobs, vocab, options))
        try:
            return future.result()
        except Exception as exc:
            if hasattr(exc, "evidence") and "job" not in local.row:
                local.row.update(exc.evidence)
            raise

    def loop(self):
        while (item := self.queue.get()) is not None:
            batch = [item]
            time.sleep(0.003)
            while not self.queue.empty():
                batch.append(self.queue.get_nowait())
            groups = collections.defaultdict(list)
            for key, future, jobs, vocab, options in batch:
                groups[key].append((future, jobs, vocab, options))
            for (model, _, _), group in groups.items():
                try:
                    jobs = [job for _, part, _, _ in group for job in part]
                    _, _, vocab, options = group[0]
                    assert all(
                        v is vocab and opts == options for _, _, v, opts in group
                    )
                    self.stats[self.kind + "_max"] = max(
                        self.stats[self.kind + "_max"], len(group)
                    )
                    self.stats[self.kind + "_batches"] += 1
                    results = self.evaluate(model, vocab, jobs, options)
                    assert len(results) == len(jobs)
                    offset = 0
                    for future, part, _, _ in group:
                        end = offset + len(part)
                        try:
                            if self.pool is not None:
                                try:
                                    self.pool.validate(part, results[offset:end])
                                except AssertionError as exc:
                                    exc.evidence = evidence(part, results[offset:end])
                                    raise
                            future.set_result(results[offset] if self.kind == "policy"
                                              else dict(results=results[offset:end]))
                        except Exception as error:
                            future.set_exception(error)
                        offset = end
                except Exception as error:
                    for future, *_ in group:
                        if not future.done():
                            future.set_exception(error)

    def close(self):
        # Producers have joined before the sentinel is sent.
        self.queue.put(None)
        self.thread.join()


class PolicyProxy:
    def __init__(self, policy, model, vocab):
        self.policy, self.model, self.vocab = policy, model, vocab

    def policy_and_belief_logits(self, obs):
        assert len(obs) == 1
        return self.policy.run(self, self.vocab, obs)


def batched_games(configs, nets, pool, args, max_games):
    @torch.inference_mode()
    def policy_batch(model, vocab, jobs, options):
        logits, belief = model.policy_and_belief_logits(
            collate(jobs, vocab, args.device)
        )
        logits = logits.cpu()
        if belief is not None:
            belief = belief.cpu()
        return [
            (
                logits[i : i + 1, : len(obs["candidates"])],
                None if belief is None else belief[i : i + 1],
            )
            for i, obs in enumerate(jobs)
        ]

    def rollout_batch(model, vocab, jobs, options):
        return pool._evaluate(model, vocab, jobs, **dict(options, workers=args.workers))[
            "results"
        ]

    pool.batch_stats = getattr(pool, "batch_stats", collections.Counter())
    policy = Broker("policy", policy_batch, pool.batch_stats)
    rollout = Broker("rollout", rollout_batch, pool.batch_stats, pool)
    try:
        proxies = [(PolicyProxy(policy, m, v), v) for m, v in nets]
        start = time.monotonic()
        rows = []
        with ThreadPoolExecutor(max_workers=max_games) as executor:
            # Keep input order even when the blue game finishes first.
            for row in executor.map(
                partial(play, nets=proxies, pool=rollout, args=args), configs
            ):
                rows.append(row)
                print(
                    len(rows),
                    pool.worlds,
                    round(time.monotonic() - start, 1),
                    flush=True,
                )
        return rows
    finally:
        policy.close()
        rollout.close()


def play(cfg, nets, pool, args):
    row = local.row = dict(seed=cfg["seed"], side=cfg["candidateTeam"],
                           status="failed", error_kind=None)
    try:
        game = play_inner(cfg, nets, pool, args)
        row.update(status="completed", turns=game["turns"], stats=game["stats"])
    except Exception as exc:
        tb = exc.__traceback__
        while tb:
            if tb.tb_frame.f_code.co_name == "_choose_on_worker":
                frame = tb.tb_frame.f_locals
                row.update(top1Prob=frame.get("top1_prob"),
                           attempted_rollouts=frame.get("attempted", 0),
                           latencyMs=1000*(time.perf_counter()-frame["t0"]))
            tb = tb.tb_next
        row["error_kind"] = row["error_kind"] or type(exc).__name__
        row["error"] = repr(exc)[:2000]
    finally:
        del local.row
    return row


def play_inner(cfg, nets, pool, args):
    engines = [
        SimpleNamespace(
            model=m,
            vocabulary=v,
            device=args.device,
            workers=args.workers,
            batch_wait_ms=2,
            revision="track1",
            stats=collections.Counter(),
            collate=(lambda obs, *_: obs) if isinstance(m, PolicyProxy) else collate,
            select_search_choice=partial(
                select_search_choice, dominance_gain=0.02 if a else 0.20
            ),
            _runtime=pool,
        )
        for a, (m, v) in enumerate(nets)
    ]
    plans = [None, None]
    counts = [collections.Counter(), collections.Counter()]
    log = []
    choices = hashlib.sha256()
    side = cfg["candidateTeam"]
    with subprocess.Popen(
        ["node", ENTITY / "s4d_live.mjs"],
        cwd=ENTITY,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        text=True,
    ) as proc:
        try:
            print(json.dumps(dict(cfg, teacher=True)), file=proc.stdin, flush=True)
            for line in proc.stdout:
                msg = json.loads(line)
                if "terminated" in msg:
                    assert (
                        msg["terminated"]
                        and msg["winner"] in ("red", "blue")
                        and not msg["forfeits"]
                    )
                    for eng, c in zip(engines, counts):
                        for k in ("originalEligible", "eligible"):
                            c[k] = min(args.cap, eng.stats[k])
                        c["rawOriginalEligible"] = eng.stats["originalEligible"]
                        c["rawEligible"] = eng.stats["eligible"]
                        c["capHit"] = int(eng.stats["eligible"] > args.cap)
                    return dict(
                        seed=cfg["seed"],
                        side=side,
                        win=int(msg["winner"] == side),
                        roster=cfg["heroIds"],
                        start=cfg["start"],
                        turns=msg["turns"],
                        stats=counts,
                        log=log,
                        choices_sha256=choices.hexdigest(),
                        truncated=not msg["terminated"],
                        forfeits=len(msg["forfeits"]),
                    )
                a = int(msg["candidate"])
                ctx = msg["ctx"]
                seat = ctx["seat"]
                assert (ctx["snapshot"]["players"][seat]["team"] == side) == bool(a)
                local.row.update(seat=seat, hero=ctx["snapshot"]["players"][seat]["hero"]["id"],
                                 turn=msg["turnNumber"], requestType=ctx["requestType"],
                                 stage=ctx.get("stage"), skillId=ctx.get("skillId"))
                local.row.update(top1Prob=None, latencyMs=None, attempted_rollouts=0,
                                 failing_rollout_count=0)
                c = counts[a]
                d = srv.follow_commitment(
                    plans[a], ctx, seat, len(msg["labels"]), "deep"
                )
                if d is None:
                    deep = a or args.stage == "1b"
                    mode = "deep" if deep else "fast"
                    preset = dict(
                        srv.SEARCH_PRESETS[mode],
                        track1=bool(deep and a),
                        capped=c["nodes"] >= args.cap,
                        strict=True,
                    )
                    d = srv.V36SearchEngine._choose_on_worker(
                        engines[a], seat, msg["observation"], ctx, mode, preset
                    )
                local.row.update({k: d.get(k) for k in ("top1Prob", "latencyMs", "attempted_rollouts",
                                                        "invalid_rollouts", "searchFallback")})
                if "job" in local.row:
                    raise AssertionError("diagnostic rollout failure")
                plans[a] = d.pop("_plan", None)
                c.update(
                    fallbacks=int("searchFallback" in d),
                    invalid=d.get("invalid_rollouts", 0),
                )
                assert "searchFallback" not in d and not d.get("invalid_rollouts"), d
                c["decisions"] += 1
                if d["searched"]:
                    kind = ctx["requestType"]
                    c.update(
                        nodes=1,
                        overrides=int(d["overridden"]),
                        rollouts=d["attempted_rollouts"],
                        stage2=int(d["stage2Ms"] is not None),
                        stage2_ms=d["stage2Ms"] or 0,
                        search_ms=d["latencyMs"],
                    )
                    c[kind] += 1
                    log.append(
                        [
                            a,
                            seat,
                            kind,
                            ctx.get("skillId"),
                            d["greedy"],
                            d["choice"],
                            d["latencyMs"],
                            d["stage2Ms"],
                        ]
                    )
                choices.update(f"{seat},{ctx['requestType']},{d['choice']}\n".encode())
                print(d["choice"], file=proc.stdin, flush=True)
        except Exception:
            proc.terminate()
            try:
                proc.wait(timeout=3)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
            raise
        finally:
            proc.stdin.close()
    raise RuntimeError("missing terminal state")


def select_configs(args):
    offsets = args.offsets
    if offsets is None:
        offsets = range(args.offset, args.offset + args.pairs)
    if (not offsets or len(offsets) != args.pairs or sorted(set(offsets)) != list(offsets)
            or offsets[0] < 0 or offsets[-1] >= 50):
        raise ValueError("expected --pairs strictly increasing offsets in 0..49")
    args.offset = offsets[0]
    configs = build_harvest_configs(offsets[-1] + 1, args.seed_base, "track1")
    return [configs[2 * i + side] for i in offsets for side in (0, 1)]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--stage", choices=["1a", "1b"], required=True)
    parser.add_argument("--shard", type=int, required=True)
    parser.add_argument("--pairs", type=int, required=True)
    parser.add_argument("--seed-base", type=int, required=True)
    parser.add_argument("--workers", type=int, required=True)
    parser.add_argument("--cpu-check", action="store_true")
    selection = parser.add_mutually_exclusive_group()
    selection.add_argument("--offset", type=int, default=0)
    selection.add_argument("--offsets", type=lambda s: list(map(int, s.split(","))),
                           help="strictly increasing comma-separated pair indices")
    args = parser.parse_args()
    # Keep local smoke to two full H12 searches per game. Never reduce K or horizon.
    args.cap = 2 if args.cpu_check else CAP
    args.device = "cpu" if args.cpu_check else "cuda"
    assert args.workers in ((2,) if args.cpu_check else (16, 18, 20, 32, 36, 40, 48))
    assert (
        args.seed_base
        == (1962000000 if args.stage == "1a" else 1962100000) + 1000 * args.shard
    )
    assert (args.stage, args.shard, args.offset, args.pairs, args.workers, args.offsets) == (
        "1b", 2, 15, 5, 40, None)
    configs = select_configs(args)
    torch.set_num_threads(1)
    torch.manual_seed(args.seed_base)
    out = Path("outputs")
    out.mkdir(exist_ok=True)

    candidate = network()
    nets = [network(True) if args.stage == "1b" else candidate, candidate]
    for m, v in nets:
        m.to(args.device)
    wall_start = time.monotonic()
    configure_pipeline(args.device)
    with GameRuntime() as runtime:
        probes(runtime, candidate, args.workers, args.device)
        rows = batched_games(configs, nets, CheckedPool(runtime), args, MAX_GAMES)
        assert len(rows) == 10
        data = dict(games=rows, config=vars(args), seconds=time.monotonic()-wall_start)
        (out / "diag_o15.json").write_text(json.dumps(data, allow_nan=False))
        print([(r["seed"], r["side"], r["status"], r["error_kind"]) for r in rows])


if __name__ == "__main__":
    main()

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


class CheckedPool:
    def __init__(self, rt):
        self.rt = rt
        self.worlds = 0
        self.failure_saved = False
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
            if r and r.get("inabilityForfeits") and not self.failure_saved:
                # Preserve the first synthetic failure before the strict assertion.
                path = Path("outputs/rollout_failure.json")
                path.parent.mkdir(exist_ok=True)
                archives = []
                for entry in r["inabilityForfeits"]:
                    try:
                        archives.append(json.loads(Path(entry["file"]).read_text()))
                    except (KeyError, OSError, ValueError) as error:
                        archives.append(dict(archive_error=str(error)))
                path.write_text(json.dumps(dict(job=job, forfeits=r["inabilityForfeits"],
                                                archives=archives)))
                self.failure_saved = True
            assert (
                r
                and not r.get("failed")
                and r.get("forcedUsed", 0) == len(job["forced"])
            ), "invalid prefix"
            assert not r.get("inabilityForfeits"), (
                f"inabilityForfeits skillId={r['inabilityForfeits'][0].get('skillId')} "
                f"responsiblePlayerId={r['inabilityForfeits'][0].get('responsiblePlayerId')}"
            )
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
        return future.result()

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
                                self.pool.validate(part, results[offset:end])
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
        finally:
            proc.stdin.close()
    raise RuntimeError("missing terminal state")


def summarize(rows, elapsed):
    import numpy as np

    assert len(rows) % 2 == 0 and len({r["seed"] for r in rows}) == len(rows) // 2
    for x, y in zip(rows[::2], rows[1::2]):
        assert x["seed"] == y["seed"] and x["side"] == "red" and y["side"] == "blue"
        assert x["roster"] == y["roster"] and x["start"] == y["start"]
    scores = np.array([r["win"] for r in rows]).reshape(-1, 2).mean(1)
    boot = np.random.default_rng(4436).choice(scores, (10000, len(scores))).mean(1)
    stats = []
    for a in (0, 1):
        c = collections.Counter()
        for r in rows:
            counts = r["stats"][a]
            assert ("rawEligible" in counts) == ("rawOriginalEligible" in counts)
            c.update(counts)
            if "rawEligible" in counts:
                c["raw_games"] += 1
        # Legacy shards have no uncapped counts. Use only measured games.
        if c["raw_games"]:
            base = c["rawOriginalEligible"]
            c["raw_increment"] = c["rawEligible"] / base - 1 if base else None
        lat = [entry[6] for r in rows for entry in r["log"] if entry[0] == a]
        sub = sum(c[k] for k in ("playerChoice", "skillChoice", "numberChoice"))
        stats.append(
            dict(
                c,
                sub_nodes=sub,
                sub_rate=sub / max(1, c["nodes"]),
                stage2_rate=c["stage2"] / max(1, sub),
                nodes_per_game=c["nodes"] / len(rows),
                increment=c["eligible"] / c["originalEligible"] - 1
                if c["originalEligible"]
                else None,
                p90_ms=float(np.quantile(lat, 0.9)) if lat else None,
            )
        )
    worlds = sum(c.get("rollouts", 0) for c in stats)
    return dict(
        games=len(rows),
        wins=sum(r["win"] for r in rows),
        wr=float(scores.mean()),
        paired_ci95=np.quantile(boot, [0.025, 0.975]).tolist(),
        opponent=stats[0],
        candidate=stats[1],
        seconds=elapsed,
        rollouts=worlds,
        rollouts_s=worlds / elapsed,
    )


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
    configs = select_configs(args)
    torch.set_num_threads(1)
    torch.manual_seed(args.seed_base)
    out = Path("outputs")
    out.mkdir(exist_ok=True)
    prefix = f"{args.stage}_s{args.shard + 1}"
    candidate = network()
    nets = [network(True) if args.stage == "1b" else candidate, candidate]
    for m, v in nets:
        m.to(args.device)
    wall_start = time.monotonic()
    configure_pipeline(args.device)
    with GameRuntime() as runtime:
        if not args.cpu_check:
            result = probes(runtime, candidate, args.workers, args.device)
            (out / "s4_cases_21.json").write_text(json.dumps(result))
        pool = CheckedPool(runtime)
        start = time.monotonic()
        if args.cpu_check:
            rows = []
            for cfg in configs:
                rows.append(play(cfg, nets, pool, args))
                if len(rows) < len(configs):
                    time.sleep(15)
                    pool.last = time.monotonic()
        else:
            rows = []
            # Close each wave on a pair boundary before considering a timeout.
            for offset in range(0, len(configs), 2 * MAX_GAMES):
                rows.extend(
                    batched_games(
                        configs[offset : offset + 2 * MAX_GAMES],
                        nets, pool, args, max_games=MAX_GAMES,
                    )
                )
                if time.monotonic() - wall_start > 3120:
                    break
        metrics = summarize(rows, time.monotonic() - start)
        assert pool.worlds == metrics["rollouts"] > 0
        metrics.update(
            shard_complete=len(rows) == len(configs),
            next_offset=(args.offsets[len(rows) // 2 - 1] + 1 if args.offsets
                         else args.offset + len(rows) // 2),
            wall_seconds=time.monotonic() - wall_start,
            snapshot_worlds=pool.worlds,
            invalid_rollout_rate=sum(c["invalid"] for r in rows for c in r["stats"])
            / pool.worlds,
            fallbacks=sum(c["fallbacks"] for r in rows for c in r["stats"]),
            truncated=sum(r["truncated"] for r in rows),
            forfeits=sum(r["forfeits"] for r in rows),
            config=vars(args),
            max_games=1 if args.cpu_check else MAX_GAMES,
            pool_stats=pool.pool_stats,
            batches=getattr(pool, "batch_stats", {}),
        )
        for name, data in [("metrics", metrics), ("games", rows)]:
            (out / f"{prefix}_{name}.json").write_text(
                json.dumps(data, allow_nan=False)
            )
        print(metrics)


if __name__ == "__main__":
    main()

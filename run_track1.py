"""Synthetic paired search evaluation. One shared rollout pool, serial CPU smoke."""

import argparse
import collections
import hashlib
import json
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
        self.last = time.monotonic()

    def run(self, model, vocab, jobs, **kw):
        assert all(j.get("startState") and j.get("startConfig") for j in jobs)
        if kw["device"] == "cpu" and time.monotonic() - self.last > 115:
            print("CPU batch complete", self.worlds, flush=True)
            time.sleep(15)
            self.last = time.monotonic()
        out = self.rt.run(model, vocab, jobs, **kw)
        assert len(jobs) == len(out["results"])
        for job, r in zip(jobs, out["results"]):
            assert (
                r
                and not r.get("failed")
                and r.get("forcedUsed", 0) == len(job["forced"])
            ), "invalid prefix"
            assert not r.get("inabilityForfeits")
            self.worlds += int("resample" in job)
        return out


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
            collate=collate,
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
            c.update(r["stats"][a])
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


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--stage", choices=["1a", "1b"], required=True)
    parser.add_argument("--shard", type=int, required=True)
    parser.add_argument("--pairs", type=int, required=True)
    parser.add_argument("--seed-base", type=int, required=True)
    parser.add_argument("--workers", type=int, required=True)
    parser.add_argument("--cpu-check", action="store_true")
    parser.add_argument("--offset", type=int, default=0)
    args = parser.parse_args()
    # Keep local smoke to two full H12 searches per game. Never reduce K or horizon.
    args.cap = 2 if args.cpu_check else CAP
    args.device = "cpu" if args.cpu_check else "cuda"
    assert args.workers in ((2,) if args.cpu_check else (16, 18, 20))
    assert (
        args.seed_base
        == (1962000000 if args.stage == "1a" else 1962100000) + 1000 * args.shard
    )
    assert 0 <= args.offset < args.offset + args.pairs <= 50
    torch.set_num_threads(1)
    torch.manual_seed(args.seed_base)
    out = Path("outputs")
    out.mkdir(exist_ok=True)
    prefix = f"{args.stage}_s{args.shard + 1}"
    candidate = network()
    nets = [network(True) if args.stage == "1b" else candidate, candidate]
    for m, v in nets:
        m.to(args.device)
    configs = build_harvest_configs(args.offset + args.pairs, args.seed_base, "track1")[
        2 * args.offset :
    ]
    wall_start = time.monotonic()
    with GameRuntime() as runtime:
        if not args.cpu_check:
            result = probes(runtime, candidate, args.workers, args.device)
            (out / "s4_cases_21.json").write_text(json.dumps(result))
        pool = CheckedPool(runtime)
        start = time.monotonic()
        rows = []
        for cfg in configs:
            rows.append(play(cfg, nets, pool, args))
            if args.cpu_check and len(rows) < len(configs):
                time.sleep(15)
                pool.last = time.monotonic()
            print(
                len(rows), pool.worlds, round(time.monotonic() - start, 1), flush=True
            )
            # Preserve completed pairs before a hard runner timeout. Continue ONLY
            # with the exact unplayed suffix; partial shards cannot pass gates.
            if (
                not args.cpu_check
                and len(rows) % 2 == 0
                and time.monotonic() - wall_start > 3120
            ):
                break
        metrics = summarize(rows, time.monotonic() - start)
        assert pool.worlds == metrics["rollouts"] > 0
        metrics.update(
            shard_complete=len(rows) == len(configs),
            next_offset=args.offset + len(rows) // 2,
            wall_seconds=time.monotonic() - wall_start,
            snapshot_worlds=pool.worlds,
            invalid_rollout_rate=sum(c["invalid"] for r in rows for c in r["stats"])
            / pool.worlds,
            fallbacks=sum(c["fallbacks"] for r in rows for c in r["stats"]),
            truncated=sum(r["truncated"] for r in rows),
            forfeits=sum(r["forfeits"] for r in rows),
            config=vars(args),
        )
        for name, data in [("metrics", metrics), ("games", rows)]:
            (out / f"{prefix}_{name}.json").write_text(
                json.dumps(data, allow_nan=False)
            )
        print(metrics)


if __name__ == "__main__":
    main()

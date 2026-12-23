"""CPU-only paired replay. Run serial and batched in separate processes."""

import json
import sys
import time
from types import SimpleNamespace

import run_track1 as run


def check(max_games):
    assert max_games in (1, 2)
    run.torch.set_num_threads(1)
    run.torch.manual_seed(1962000000)
    args = SimpleNamespace(device="cpu", workers=2, stage="1a", cap=2, cpu_check=True)
    run.configure_pipeline(args.device)
    net = run.network()
    configs = run.build_harvest_configs(1, 1962000000, "track1")
    with run.GameRuntime() as runtime:
        pool = run.CheckedPool(runtime)
        start = time.monotonic()
        if max_games == 1:
            rows = [run.play(cfg, [net, net], pool, args) for cfg in configs]
        else:
            rows = run.batched_games(configs, [net, net], pool, args, max_games)
            assert pool.batch_stats["policy_max"] == 2
        metrics = run.summarize(rows, time.monotonic() - start)
        assert metrics["rollouts"] == pool.worlds > 0
        assert 0 < pool.pool_stats["max_batch"] <= args.workers
        assert pool.pool_stats["decisions"] >= pool.pool_stats["batches"] > 0
        assert metrics["candidate"]["raw_games"] == len(rows)
        metrics["pool_stats"] = pool.pool_stats
        for row in rows:
            assert not row["truncated"] and not row["forfeits"]
            for stats in row["stats"]:
                assert not stats["fallbacks"] and not stats["invalid"]
                for key in ("stage2_ms", "search_ms"):
                    stats.pop(key, None)
            row["log"] = [entry[:6] + [entry[7] is not None] for entry in row["log"]]
        print(
            json.dumps(
                dict(
                    rows=rows, metrics=metrics, batches=getattr(pool, "batch_stats", {})
                )
            )
        )


def check_split():
    from collections import Counter
    from concurrent.futures import Future
    from threading import Event

    # Hold the first batch until both unequal requests are queued.
    entered, release = Event(), Event()

    def echo(model, vocab, jobs, options):
        if jobs == [0]:
            entered.set()
            assert release.wait(5)
        return jobs

    stats = Counter()
    broker = run.Broker("rollout", echo, stats)
    key = (object(), None, False)
    parts = [[0], [1, 2], [3, 4, 5]]
    futures = []
    try:
        for jobs in parts:
            future = Future()
            futures.append(future)
            broker.queue.put((key, future, jobs, None, {}))
            assert entered.wait(5)
        release.set()
        assert [f.result(timeout=5)["results"] for f in futures] == parts
        assert stats == {"rollout_max": 2, "rollout_batches": 2}
        print("unequal rollout split OK", dict(stats))
    finally:
        release.set()
        broker.close()


if __name__ == "__main__":
    if len(sys.argv) == 2:
        check(int(sys.argv[1]))
    else:
        first, second = [json.loads(open(p).readlines()[-1]) for p in sys.argv[1:]]
        check_split()
        # Compare with archived a227726 rows without reconstructing missing counts.
        for data in (first, second):
            for row in data["rows"]:
                for counts in row["stats"]:
                    for key in ("rawEligible", "rawOriginalEligible"):
                        counts.pop(key, None)
        assert first["rows"] == second["rows"]
        print("identical pair", [r["choices_sha256"] for r in first["rows"]])

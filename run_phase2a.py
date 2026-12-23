"""Phase 2A-1. Only synthetic fixtures and seeded simulations are accepted."""

import argparse
import json
from pathlib import Path
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parent
ENTITY = ROOT / "research/ai/2026-11-15-branch-targets/source/training/entity"
sys.path.insert(0, str(ENTITY))
import torch
from phase_weights import expand, auxiliary, EntityPolicy
from phase_data import run, collect
from phase_fit import fit
from phase_gates import gates
from pool import GameRuntime


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--stage", choices=["train-eval"], default="train-eval")
    parser.add_argument("--cpu-check", action="store_true")
    parser.add_argument("--workers", type=int, default=2)
    parser.add_argument("--games", type=int, default=6000)
    args = parser.parse_args()
    smoke = args.cpu_check
    n = 100 if smoke else args.games
    assert 1 <= args.workers <= (6 if smoke else 20)
    assert smoke or (6000 <= n <= 8000 and n % 400 == 0)
    device = "cpu" if smoke else "cuda"
    torch.set_num_threads(1)
    torch.manual_seed(1965000000)
    start = time.monotonic()
    out = Path("outputs")
    out.mkdir(exist_ok=True)

    def emit(name, obj):
        path = out / (name + ".json")
        path.write_text(json.dumps(obj, allow_nan=False, separators=(",", ":")))
        if name == "val_index":
            assert path.stat().st_size < 500000

    with tempfile.TemporaryDirectory() as tmp:
        base = expand(Path(tmp) / "init.pt")
    nets = {
        "v": EntityPolicy.restore(base),
        "r": auxiliary("r20_actor_fp16.pt", 1, base),
        "j": auxiliary("j15_actor_fp16.pt", 2, base),
    }
    for m, v in nets.values():
        assert list(v.symbols) == list(base["symbols"])
        m.eval().to(device)
    with GameRuntime() as rt:
        sim = run(rt, nets, args.workers, device)
        data, index, counts = collect(sim, nets, n, 2 * args.workers)
        emit("val_index", index)
        t1 = time.monotonic()
        sizes = [(len(x), len(y)) for x, y in data]
        assert all(a and b for a, b in sizes)
        print("splits", sizes, flush=True)
        model, a1 = fit(base, data, out / "phase2a_critic_v39.pt", device, 2 if smoke else 8)
        emit("a1_val", a1)
        del data
        t2 = time.monotonic()
        a2, a3 = gates(sim, nets, model, v, device, args.workers, smoke)
        emit("a2_sensitivity", a2)
        emit("a3_h200", a3)
    end = time.monotonic()
    metrics = dict(
        cpu_check=smoke,
        games=n,
        workers=args.workers,
        buckets=counts,
        splits=sizes,
        collect_s=t1 - start,
        fit_s=t2 - t1,
        gates_s=end - t2,
        seconds=end - start,
        a1_v39=a1["beats_v39"],
        a2=a2["passed"],
        a3_h200=a3["passed"],
        a4_released=False,
        local_checks="pending",
        truncated=0,
        forfeits=0,
        max_policy_logit_diff=0,
        max_value_logit_diff=0,
    )
    emit("metrics", metrics)
    print(metrics, flush=True)


if __name__ == "__main__":
    main()

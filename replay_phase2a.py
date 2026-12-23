"""Local CPU-only A1 follow-up on the synthetic validation index."""

import argparse
import base64
import json
from pathlib import Path
import zlib
from run_phase2a import GameRuntime, EntityPolicy, torch
from phase_weights import read
from phase_data import H, TEAMS, configs, run, source_fraction
from phase_fit import evaluate, beats


def replay(sim, index, width):
    rows = []
    pairs = []
    for first in range(0, len(index), width * 2):
        chunk = index[first : first + width * 2]
        jobs = []
        for item in chunk:
            seed = item["seed"]
            assert source_fraction(seed) < 0.1
            j = configs(1, seed, 0)[0]
            path = list(zlib.decompress(base64.b64decode(item["path"])))
            j.update(
                start=item["start"],
                heroIds=item["heroIds"],
                phase2=dict(path=path, branchOffset=item["branch_offset"]),
            )
            if item["bucket"] == "C":
                j["resample"] = dict(seat=item["focal_seat"], seed=item["world"], strictPublic=True)
            jobs.append(j)
        results = sim(jobs)
        for i, (r, item) in enumerate(zip(results, chunk)):
            assert r["winner"] == item["winner"] and r["decisions"] == len(jobs[i]["phase2"]["path"])
            assert item["seed"] == chunk[i ^ 1]["seed"]
            found = {x["record"]["offset"]: x for x in r["recorded"]}
            seat = item["focal_seat"]
            y = int(r["winner"] == TEAMS[seat])
            frame = {}
            for offset in item["sampled_decision_offsets"]:
                x = found[offset]
                frame[x["record"]["h"]] = len(rows)
                x.update(
                    bucket=item["bucket"],
                    focal_sign=1 if TEAMS[seat] == TEAMS[x["seat"]] else -1,
                    y_obs=int(r["winner"] == TEAMS[x["seat"]]),
                )
                rows.append(x)
            if item["bucket"] == "C":
                if i % 2 == 0:
                    arms = []
                arms.append((frame, y, r["turns"], r["resampleTurn"]))
                if i % 2:
                    for h in H:
                        if any(h in f for f, *_ in arms) and all(
                            h in f or t < start + h for f, _, t, start in arms
                        ):
                            pairs.append([(f.get(h), label) for f, label, *_ in arms])
    return rows, pairs


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("r20")
    parser.add_argument("outputs", type=Path)
    parser.add_argument("--workers", type=int, default=4)
    args = parser.parse_args()
    assert 1 <= args.workers <= 6
    torch.set_num_threads(1)
    net = EntityPolicy.restore(read(args.r20, 1))
    net[0].eval()
    with GameRuntime() as rt:
        data = replay(
            run(rt, {"v": net}, args.workers, "cpu"),
            json.loads((args.outputs / "val_index.json").read_text()),
            args.workers,
        )
    d = json.loads((args.outputs / "a1_val.json").read_text())
    baseline = evaluate(*net, data, "cpu")
    print(json.dumps(dict(r20=baseline, beats_r20=beats(d["candidate"], baseline)), allow_nan=False))

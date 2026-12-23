"""Synthetic sources, matched worlds and root-only terminal labels."""

import base64
import zlib
import random
import time
from collections import Counter
import torch
from critic import source_fraction
from model import collate
from search_v36 import build_harvest_configs
from s5_config import TARGET, GEM
from v33_opponents import TEAMS

H = (1, 6, 12, 18)


def configs(n, seed, focus):
    jobs = build_harvest_configs(n, seed, "phase2a")
    inject = set(random.Random(seed).sample(range(n), round(n * focus)))
    for i in range(n):
        a, b = jobs[2 * i : 2 * i + 2]
        ids = list(a["heroIds"])
        if i in inject:
            hero = TARGET[i % 16]
            if hero not in ids:
                ids[i % 6] = hero
        a["heroIds"] = ids
        b["heroIds"] = [ids[j] for j in (1, 0, 3, 2, 5, 4)]
        b["start"] = a["start"] ^ 1
        for j in (a, b):
            j.update(phase2={}, enablePublicFaceMemory=True)
    return jobs


def run(runtime, nets, workers, device):
    def simulate(jobs):
        for j in jobs:
            if source_fraction(j["seed"]) < 0.1 and not j["phase2"].get("leaves"):
                j["returnChoices"] = True
        rs = runtime.run(
            *nets["v"], jobs, models=nets, workers=workers, device=device, binary=True, batch_wait_ms=2
        )["results"]
        assert len(rs) == len(jobs)
        for j, r in zip(jobs, rs):
            assert (
                r["terminated"]
                and not r["truncated"]
                and not r.get("failed")
                and not r["inabilityForfeits"]
            ), (j["seed"], r.get("truncationReason"))
            assert r["forcedUsed"] == len(j.get("forced", []))
            seen = set()
            for row in r.get("recorded", []):
                p = row["record"]
                assert p["type"] == "action" and p.get("stage") in (None, "direction")
                assert p["requestId"] not in seen
                seen.add(p["requestId"])
                row["privileged"] = p.pop("privileged")
        return rs

    return simulate


def eligible(p, kind):
    hero = p["hero"]
    if (
        p.get("stage") != "direction"
        or "refine" not in p["directions"]
        or len(p["directions"]) < 2
        or not p["free"]
    ):
        return False
    bad = hero in GEM and not p["stones"]["gem"]
    if kind == "zero":
        return bad and p["stones"]["crystal"] > 0
    return not bad and (hero in TARGET) == (kind == "target")


@torch.no_grad()
def branch(j, row, prefix, net, key, world, leaves=False):
    p = row["record"]
    m, v = net
    b = collate([row["observation"]], v, next(m.parameters()).device)
    logits = m.policy_logits(b)[0]
    idx = p["directions"].index("refine")
    logits[idx] = -torch.inf
    alt = int(logits.argmax())
    assert alt != idx and alt < len(p["directions"])
    seat = row["seat"]
    return [
        dict(
            j,
            returnChoices=False,
            seatPolicies=[key] * 6,
            forced=prefix + [dict(type="action", stage="direction", playerId=seat, index=k)],
            resample=dict(seat=seat, seed=world, strictPublic=True),
            phase2=dict(
                gemFee=k == idx and p["hero"] in GEM and p["stones"]["gem"] > 0,
                leaves=H if leaves else None,
            ),
        )
        for k in (idx, alt)
    ]


def points(sim, nets, base, kinds, width):
    # Independent source streams. Never select by outcome.
    tries = Counter()
    todo = list(enumerate(kinds))
    while todo:
        batch, todo = todo[:width], todo[width:]
        jobs = []
        for i, (kind, key) in batch:
            seed = base + i + tries[i] * 2000
            assert tries[i] < 48
            tries[i] += 1
            j = configs(1, seed, 0)[0]
            pool = sorted(GEM) if kind == "zero" else TARGET
            if kind != "other":
                ids = j["heroIds"]
                for s in range(4):
                    hero = pool[(i + s + tries[i]) % len(pool)]
                    if hero not in ids:
                        ids[s] = hero
            j.update(returnChoices=True, seatPolicies=[key] * 6, start=i % 6)
            jobs.append(j)
        for (i, (kind, key)), j, r in zip(batch, jobs, sim(jobs)):
            row = next((x for x in r.get("recorded", []) if eligible(x["record"], kind)), None)
            if not row:
                todo.append((i, (kind, key)))
                continue
            yield i, kind, key, j, row, r["choices"][: row["record"]["offset"]]
    print("source attempts", sum(tries.values()), len(kinds), flush=True)


def select(rows, n, rng):
    k = min(len(rows), n)
    return [rng.choice(rows[i * len(rows) // k : (i + 1) * len(rows) // k]) for i in range(k)]


def collect(sim, nets, n, width):
    data = [([], []), ([], [])]
    sources = [set(), set()]
    index = []
    counts = Counter()

    def save(bucket, jobs, results):
        seed = jobs[0]["seed"]
        val = int(source_fraction(seed) < 0.10)
        assert seed not in sources[val]
        sources[val].add(seed)
        rows, pairs = data[val]
        arms = []
        for j, r in zip(jobs, results):
            cf = "resample" in j
            seat = j["resample"]["seat"] if cf else j["start"]
            y = int(r["winner"] == TEAMS[seat])
            frame = {}
            available = r.get("recorded", [])
            chosen = select(
                [x for x in available if x["record"]["h"] not in H], 5 if cf else 10, random.Random(seed)
            )
            if cf:
                assert r["resampleTurn"] is not None
                chosen.extend(x for x in available if x["record"]["h"] in H)
            for x in chosen:
                p = x["record"]
                if cf:
                    assert p["turn"] == r["resampleTurn"] + p["h"]
                    frame[p["h"]] = len(rows)
                x.update(
                    source_seed=seed,
                    bucket=bucket,
                    focal_seat=seat,
                    y_focal=y,
                    focal_sign=1 if TEAMS[seat] == TEAMS[x["seat"]] else -1,
                    y_obs=int(r["winner"] == TEAMS[x["seat"]]),
                )
                rows.append(x)
            arms.append((frame, y, r["turns"], r.get("resampleTurn")))
            if val:
                path = base64.b64encode(zlib.compress(bytes(x["index"] for x in r["choices"]))).decode()
                index.append(
                    dict(
                        path=path,
                        bucket=bucket,
                        seed=seed,
                        heroIds=j["heroIds"],
                        start=j["start"],
                        seatPolicies=j["seatPolicies"],
                        focal_seat=seat,
                        pair_id=seed,
                        sampled_decision_offsets=[x["record"]["offset"] for x in chosen],
                        winner=r["winner"],
                        branch_offset=len(j.get("forced", [])) - 1,
                        world=j.get("resample", {}).get("seed"),
                        action=j["forced"][-1]["index"] if cf else None,
                        gemFee=j["phase2"].get("gemFee", False),
                    )
                )
        if bucket == "C":
            assert arms[0][3] == arms[1][3] and jobs[0]["resample"] == jobs[1]["resample"]
            for h in H:
                if any(h not in f and t >= start + h for f, y, t, start in arms):
                    counts["missing_root"] += 1
                    continue
                if any(h in f for f, *_ in arms):
                    counts["pair_h" + str(h)] += 1
                    pairs.append([(f.get(h), y) for f, y, *_ in arms])
        counts[bucket] += 2

    for name, base, rate in [("A", 1965000000, 0.25), ("B", 1965100000, 0.5)]:
        t = time.monotonic()
        jobs = configs(n * 3 // 20, base, rate)
        if n == 100 and name == "A":  # first A validation source in the fixed split
            for job in jobs[:2]:
                job["seed"] = base + 32
        if name == "B":
            for i, j in enumerate(jobs):
                j["seatPolicies"] = [
                    "model:r" if i // 2 % 4 in (0, 3) or team == j["candidateTeam"] else "model"
                    for team in TEAMS
                ]
        for i in range(0, len(jobs), 2 * width):
            batch = jobs[i : i + 2 * width]
            rs = sim(batch)
            for k in range(0, len(batch), 2):
                save(name, batch[k : k + 2], rs[k : k + 2])
        print(name, len(jobs), time.monotonic() - t, flush=True)
    t = time.monotonic()
    kinds = [
        ("target" if i % 20 < 16 else "zero" if i % 20 < 18 else "other", "model:j" if i % 2 else "model")
        for i in range(n // 5)
    ]
    pending = []
    for i, kind, key, j, x, prefix in points(sim, nets, 1965200000, kinds, width):
        counts[kind + key] += 1
        pending += branch(j, x, prefix, nets[key[-1] if ":" in key else "v"], key, 1965300000 + i)
        if len(pending) >= 2 * width or counts["C"] + len(pending) == 2 * len(kinds):
            rs = sim(pending)
            for k in range(0, len(rs), 2):
                save("C", pending[k : k + 2], rs[k : k + 2])
            pending = []
    print("C", counts, time.monotonic() - t, flush=True)
    assert not pending and not sources[0] & sources[1] and sum(map(len, sources)) == n // 2
    assert all(counts["pair_h" + str(h)] > 0 for h in H)
    return data, index, counts

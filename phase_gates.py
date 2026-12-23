"""Held-out AI-only CRN worlds. One full rollout supplies all horizons."""

import json
import statistics as stats
import subprocess
from collections import Counter
import torch
import s4_probes
from phase_data import H, TEAMS, branch, configs, points
from phase_fit import logits


@torch.no_grad()
def sensitivity(m, v, device):
    rows = []
    for g, morale in [(0, 10), (1, 10), (2, 10), (0, 15), (0, 11), (0, 7), (0, 3)]:
        raw = subprocess.check_output(
            [
                "node",
                s4_probes.HERE / "s4_cases.mjs",
                "--v38",
                "--v41",
                "--sensitivity",
                str(g),
                str(morale),
            ]
        )
        rows.append(next(c for c in json.loads(raw) if c["name"] == "positive-sage-2g0c-201"))
    values = (2 * logits(m, v, rows, device)).sigmoid().tolist()
    out = {}
    for i, key in enumerate(("pub", "priv")):
        base, one, two, *morale = [p[i] for p in values]
        out[key] = dict(
            base=base,
            one=one - base,
            two=two - base,
            morale=morale,
            passed=one - base >= -0.015
            and two - base >= -0.03
            and morale[1] - morale[0] >= 0.03
            and all(a < b for a, b in zip(morale, morale[1:])),
        )
    return out


def controls():
    for c in s4_probes.cases(True, True):
        if not c["name"].startswith(("negative-sage-0g5c", "negative-berserker-0g5c")):
            continue
        ctx = c["searchContext"]
        cfg = ctx["startConfig"]
        j = configs(1, cfg["seed"], 0)[0]
        j.update(startState=ctx["snapshot"], startConfig=cfg, heroIds=cfg["heroIds"], start=ctx["seat"])
        row = dict(
            seat=ctx["seat"],
            observation=c["observation"],
            record=dict(directions=c["candLabels"], hero=cfg["heroIds"][0], stones={"gem": 0}),
        )
        yield c["name"], j, row, ctx["prefix"]


@torch.no_grad()
def score_point(sim, net, critic, j, row, prefix, seed, k, device, key="model"):
    m, v = critic
    seat = row["seat"]
    template = branch(j, row, prefix, net, key, seed, True)
    jobs = [dict(job, resample=dict(job["resample"], seed=seed + w)) for w in range(k) for job in template]
    results = sim(jobs)
    full = [int(r["winner"] == TEAMS[seat]) for r in results]
    frames = [x for r in results for x in r.get("recorded", [])]
    for i in range(0, len(frames), 128):
        batch = frames[i : i + 128]
        for x, p in zip(batch, (2 * logits(m, v, batch, device)[:, 1]).sigmoid().tolist()):
            x["p"] = p if TEAMS[x["seat"]] == TEAMS[seat] else 1 - p
    lookup = [{x["record"]["h"]: x for x in r.get("recorded", [])} for r in results]
    out = dict(
        full=stats.mean(a - b for a, b in zip(full[::2], full[1::2])), hero=row["record"]["hero"], seed=seed
    )
    for h in H:
        ds = []
        lag = Counter()
        unconverted = []
        for a in range(0, 2 * k, 2):
            x, y = [next((f for offset, f in lookup[i].items() if offset >= h), None) for i in (a, a + 1)]
            for frame in (x, y):
                lag[str(frame["record"]["h"] - h) if frame else "terminal"] += 1
            d = (x["p"] if x else full[a]) - (y["p"] if y else full[a + 1])
            ds.append(d)
            if x and y and not x["record"]["converted"]:
                unconverted.append(d)
        out[h] = dict(delta=stats.mean(ds) if ds else None, n=len(ds), lag=lag, conv0=unconverted)
    return out


def summary(rows, neg):
    full = [r["full"] for r in rows]
    out = {}
    for h in H:
        d = [r[h]["delta"] for r in rows]
        bad = [r[h]["delta"] for r in neg]
        conv = [x for r in rows for x in r[h]["conv0"]]
        if None in d + bad:
            out[h] = dict(incomplete=True)
            continue
        signs = [x * y > 0 for x, y in zip(d, full) if y]
        out[h] = dict(
            mean=stats.mean(d),
            gap=stats.mean(d) - stats.mean(bad),
            conv0=stats.mean(conv) if conv else None,
            conv0_n=len(conv),
            r=stats.correlation(d, full) if len(set(d)) > 1 and len(set(full)) > 1 else None,
            sign=stats.mean(signs) if signs else None,
        )
    return out


def gates(sim, nets, m, v, device, width, smoke):
    k = 4 if smoke else 64
    pos = []
    neg = []
    a2 = sensitivity(m, v, device)
    for i, kind, key, j, row, prefix in points(
        sim, nets, 1964000000, [("target", "model")] * (5 if smoke else 15), width
    ):
        pos.append(score_point(sim, nets["v"], (m, v), j, row, prefix, 1964100000 + 100 * i, k, device))
    for i, (name, j, row, prefix) in enumerate(controls()):
        neg.append(
            dict(
                score_point(sim, nets["v"], (m, v), j, row, prefix, 1964200000 + 100 * i, k, device),
                name=name,
            )
        )
    assert len(neg) == 4
    s = summary(pos, neg)
    a2["zero5"] = {h: [r[h]["delta"] for r in neg] for h in (1, 12)}
    a2["passed"] = a2["priv"]["passed"] and all(
        None not in d and max(d) < 0 and stats.mean(d) <= -0.03 for d in a2["zero5"].values()
    )
    passed = not smoke and all(
        s[h].get(metric) is not None and s[h][metric] >= threshold
        for h, metric, threshold in [
            (1, "mean", -0.025),
            (12, "conv0", -0.025),
            (12, "r", 0.35),
            (12, "gap", 0.06),
            (18, "r", 0.55),
        ]
    )
    return a2, dict(k=k, positive=pos, negative=neg, summary=s, passed=passed)

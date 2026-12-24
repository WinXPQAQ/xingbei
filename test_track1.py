import json
import re
import subprocess
import tempfile
from pathlib import Path
import torch
from run_track1 import ENTITY, DELTA, network, select_search_choice, PREFIX, srv
from phase_weights import expand, probes
from v33_opponents import load_unified_checkpoint


def test_offsets():
    from types import SimpleNamespace
    from run_track1 import build_harvest_configs, select_configs

    for base, indices in [(1962100000, [8, 22, 23, 33, 43]), (1962101000, [12, 13, 23])]:
        full = build_harvest_configs(50, base, "track1")
        args = SimpleNamespace(offsets=indices, pairs=len(indices), seed_base=base)
        assert select_configs(args) == [cfg for i in indices for cfg in full[2*i:2*i+2]]
        assert args.offset == indices[0]
        args.offsets, args.offset, args.pairs = None, 46, 4
        assert select_configs(args) == full[92:]
        for args.offsets in ([], [0], [0, 1, 1, 2], [0, 2, 1, 3], [-1, 1, 2, 3], [1, 2, 3, 50]):
            try:
                select_configs(args)
            except ValueError:
                continue
            raise AssertionError(args.offsets)


def test_broker_isolation():
    import collections
    import contextlib
    from concurrent.futures import Future
    from run_track1 import Broker, CheckedPool

    with tempfile.TemporaryDirectory() as tmp, contextlib.chdir(tmp):
        Path("archive.json").write_text('{"evidence":"fixture"}')
        for bad in ({"inabilityForfeits": [{"file": "archive.json", "skillId": "activation", "responsiblePlayerId": 4}]},
                    {"failed": True}, {"forcedUsed": 0}):
            pool = CheckedPool(None)
            stats = collections.Counter()
            good = dict(forcedUsed=1)
            def evaluate(*args):
                return [good, {**good, **bad}, good, good]
            broker = Broker("rollout", evaluate, stats, pool)
            first, second = Future(), Future()
            job = dict(startState=True, startConfig=True, forced=[0], resample={})
            try:
                for future, count in [(first, 2), (second, 2)]:
                    broker.queue.put(((None, None, False), future, [job]*count, None, {}))
                error = first.exception(timeout=2)
                assert isinstance(error, AssertionError) and str(error)
                if bad.get("inabilityForfeits"):
                    assert "skillId=activation responsiblePlayerId=4" in str(error)
                assert second.result(timeout=2)["results"] == [good, good]
                assert stats["rollout_max"] == 2 and pool.worlds == 2
            finally:
                broker.close()
        saved = json.loads(Path("outputs/rollout_failure.json").read_text())
        assert saved["job"] == job and saved["archives"] == [{"evidence": "fixture"}]


def test_skills():
    # Compare every offer followed by payment inside the same generator,
    # including the enclosing offer for a nested paid choice.
    expected = set(
        json.loads(
            subprocess.check_output(
                [
                    "node",
                    "--input-type=module",
                    "-e",
                    "import {PAID_SKILL_CHOICES as ids} from './branch.mjs'; console.log(JSON.stringify([...ids]))",
                ],
                cwd=ENTITY,
            )
        )
    )
    found = set()
    for f in (ENTITY / "../../src/heroes").glob("*/index.js"):
        src = f.read_text()
        for m in re.finditer(r"(?:function\s*)?\*\s*\w*\s*\([^)]*\)\s*\{", src):
            depth = 1
            for i in range(m.end(), len(src)):
                depth += (src[i] == "{") - (src[i] == "}")
                if not depth:
                    break
            block = src[m.end() : i]
            for offer in re.finditer(r"""\.offerSkill\([^,]+,\s*['"](\w+)""", block):
                if re.search(r"\.pay(?:Skill)?Energy\(", block[offer.end() :]):
                    found.add(offer[1])
    assert found == expected and len(found) == 51, found ^ expected
    subprocess.run(
        ["node", "phase_branch_test.mjs"],
        cwd=ENTITY,
        check=True,
        stdout=subprocess.DEVNULL,
    )


def test_search():
    def decide(g, a, **kw):
        return select_search_choice(
            [0, 1], 0, {0: g, 1: a}, margin=0.06, z=1.75, dominance_gain=0.02, **kw
        )

    g = dict.fromkeys(range(16), -1.0)
    a = dict(g)
    a[0] = -0.92
    assert decide(g, a)[0] == 1
    assert select_search_choice([0, 1], 0, {0: g, 1: a})[0] == 0
    assert decide(g, {**a, 1: -1.001})[0] == 0
    assert decide(g, {k: v for k, v in a.items() if k != 1})[0] == 0
    assert decide(g, {**a, 0: -0.995})[0] == 0
    g = dict.fromkeys(range(32), 0.0)
    a = {k: 0.11 + (-1) ** k * 0.30 for k in g}
    first = lambda d: {i: d[i] for i in range(16)}
    assert decide(first(g), first(a))[1]["resample_alt"] == 1
    assert decide(g, a)[0] == 1 and decide(g, a, original_m=4)[0] == 0
    assert decide(g, {k: 0.059 for k in g})[1]["resample_alt"] is None


def test_two_stage():
    from types import SimpleNamespace
    from collections import Counter
    from functools import partial

    ctx = dict(
        canSearch=True,
        snapshot={},
        startConfig=dict(seed=23, heroIds=list(range(6))),
        requestType="playerChoice",
        seat=0,
        subGate=dict(maxTop1Prob=1.01, topK=5),
    )
    calls = []

    class Synthetic:
        def run(self, model, vocab, jobs, **kwargs):
            calls.append(jobs)
            rows = []
            for job in jobs:
                ci = job["forced"][0]["index"]
                value = (
                    (0.11 + (-1) ** (job["resample"]["seed"] % 2) * 0.30)
                    if ci == 1
                    else 0.0
                )
                rows.append(dict(forcedUsed=1, rolloutLeafValue=value))
            return dict(results=rows)

    eng = SimpleNamespace(
        model=SimpleNamespace(
            policy_and_belief_logits=lambda _: (
                torch.tensor([[9.0, 0.0, 0.0, 0.0, 0.0]]),
                None,
            )
        ),
        vocabulary=None,
        device="cpu",
        collate=lambda *a: None,
        stats=Counter(),
        revision="check",
        select_search_choice=partial(select_search_choice, dominance_gain=0.02),
        workers=2,
        batch_wait_ms=2,
        _runtime=Synthetic(),
    )
    d = srv.V36SearchEngine._choose_on_worker(
        eng,
        0,
        dict(candidates=[0] * 5),
        ctx,
        "deep",
        dict(srv.SEARCH_PRESETS["deep"], track1=True),
    )
    assert (
        [len(c) for c in calls] == [80, 32]
        and d["shared"] == 32
        and not d["overridden"]
    )
    seeds = [{j["resample"]["seed"] for j in jobs} for jobs in calls]
    assert len(seeds[0]) == len(seeds[1]) == 16 and seeds[0].isdisjoint(seeds[1])
    assert {j["forced"][0]["index"] for j in calls[1]} == {0, 1}
    assert d["attempted_rollouts"] == 112 and d["invalid_rollouts"] == 0


def test_delta():
    with tempfile.TemporaryDirectory() as tmp:
        base = expand(Path(tmp) / "expanded.pt")
    torch.save(
        dict(
            value_scale=1.55,
            state={k: v for k, v in base["state"].items() if k.startswith(PREFIX)},
        ),
        DELTA,
    )
    original = probes(*load_unified_checkpoint("v39.pt")[:2], False)
    actor = probes(*network(), actor=True)
    restored = probes(*network(True))
    assert len(actor) == 21 and len(restored) == len(original) == 63
    assert all(torch.equal(x, y) for x, y in zip(actor, original[::3]))
    assert all(torch.equal(x, y) for x, y in zip(restored, original))
    print(
        "21 probes: policy, restored policy and both restored value logit max errors = 0"
    )


if __name__ == "__main__":
    torch.set_num_threads(1)
    test_offsets()
    test_broker_isolation()
    test_skills()
    test_search()
    test_two_stage()
    test_delta()

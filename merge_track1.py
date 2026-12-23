"""Merge only complete, non-overlapping, predeclared Track 1 pairs."""

import json
import sys
from pathlib import Path
from run_track1 import build_harvest_configs, summarize


def merge(stage, width, files):
    total = {"1a": 100, "1b": 150}[stage]
    assert width in ([50] if stage == "1a" else [30, 50])
    base = 1962000000 if stage == "1a" else 1962100000
    expected = {}
    for i in range(total // width):
        for cfg in build_harvest_configs(width, base + 1000 * i, "track1"):
            expected[cfg["seed"], cfg["candidateTeam"]] = cfg
    rows = {}
    seconds = 0.0
    for path in files:
        m = json.loads(path.read_text())
        c = m["config"]
        assert not c["cpu_check"] and c["stage"] == stage and c["cap"] == 48
        assert not any(
            m[k] for k in ("invalid_rollout_rate", "fallbacks", "truncated", "forfeits")
        )
        assert m["rollouts"] == m["snapshot_worlds"] > 0
        assert (
            json.loads((path.parent / "s4_cases_21.json").read_text())["summary"][
                "endings"
            ]
            == 5
        )
        seconds += m["seconds"]
        games = json.loads(
            path.with_name(path.name.replace("_metrics", "_games")).read_text()
        )
        assert len(games) == m["games"] and sum(g["win"] for g in games) == m["wins"]
        for g in games:
            key = g["seed"], g["side"]
            assert key not in rows
            assert (
                g["start"] == expected[key]["start"]
                and g["roster"] == expected[key]["heroIds"]
            )
            rows[key] = g
    assert rows.keys() == expected.keys()
    result = summarize([rows[k] for k in expected], seconds)
    growth = result["candidate"]["increment"]
    result["numeric_gate"] = (
        growth is not None
        and growth <= 0.25
        and result["wr"] >= (0.53 if stage == "1a" else 0.52)
    )
    result["requires_stellan_review"] = True
    return result


if __name__ == "__main__":
    print(
        json.dumps(
            merge(sys.argv[1], int(sys.argv[2]), list(map(Path, sys.argv[3:]))),
            indent=2,
        )
    )

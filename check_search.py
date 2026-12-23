from search_v36 import GameRuntime, load_unified_checkpoint, build_harvest_configs, run_team_search
from s5_config import TARGET
import torch

torch.set_num_threads(1)
m, v, _ = load_unified_checkpoint("v39.pt")
jobs = build_harvest_configs(10, 1965500000, "phase2a", focus_heroes=TARGET, focus_fraction=1.0)
with GameRuntime() as runtime:
    results, decisions, stats, _, seconds = run_team_search(
        runtime,
        m.eval(),
        v,
        jobs,
        models={},
        workers=4,
        device="cpu",
        samples=4,
        max_nodes_per_game=36,
        rollout_horizon=12,
        probe_target16_refine=True,
        allow_skill_subchoices=True,
    )
    print(stats, seconds, [len(d) for d in decisions])
    assert len(results) == 20 and all(x["terminated"] for x in results)
    assert (
        stats["rollouts"] and stats["invalid_rollout_rate"] == 0 and not stats.get("real_forced_mismatch")
    )

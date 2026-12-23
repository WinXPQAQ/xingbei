import serve_v36_local as srv
import collections
import torch
import s4_probes
from model import collate
from pool import GameRuntime
from search_v36 import select_search_choice
from v33_opponents import load_unified_checkpoint


@torch.inference_mode()
def probes(runtime, net, workers, device):
    model, vocab = net
    cases = s4_probes.cases(True, True)
    rows = []
    for i, c in enumerate(cases):
        if device == "cpu" and i in (4, 12):
            import time

            time.sleep(15)
        ctx = c["searchContext"]
        obs = c["observation"]
        labels = c["candLabels"]
        num_c = len(labels)
        batch = collate([obs], vocab, device)
        logits, belief_delta = model.policy_and_belief_logits(batch)
        probs = logits[0, :num_c].softmax(-1).tolist()
        greedy = int(logits[0, :num_c].argmax().item())
        top1 = probs[greedy]
        seat = ctx["seat"]
        belief_exp = belief_delta[0].clamp(-6.0, 6.0).exp().tolist()
        belief_weights = {
            str((seat + off) % 6): belief_exp[off - 1] for off in range(1, 6)
        }

        # Live deep preset gating (with criticalEndgame check identical to serve_v36_local)
        snap = ctx["snapshot"]
        my_team = snap["players"][seat]["team"]
        en_team = "blue" if my_team == "red" else "red"
        crit = (
            snap["teams"][my_team]["morale"] <= 2
            or snap["teams"][en_team]["morale"] <= 2
            or snap["teams"][my_team]["cups"] >= 4
            or snap["teams"][en_team]["cups"] >= 4
        )
        eff_max = 1.01 if crit else 0.88
        eff_min = 0.0 if crit else 0.04
        eff_k = 4 if (crit and ctx["stage"] == "direction") else 3
        order = sorted(range(num_c), key=lambda i: -probs[i])
        cand_indices = [greedy] + [
            i for i in order if i != greedy and probs[i] >= eff_min
        ][: eff_k - 1]
        chosen = greedy
        if top1 < eff_max and len(cand_indices) >= 2:
            jobs, owners = srv.build_rollout_jobs(
                ctx,
                cand_indices,
                belief_weights,
                srv.SEARCH_PRESETS["deep"],
                "track1",
                0,
            )
            for j, (_, w) in zip(jobs, owners):
                j["resample"]["seed"] = 1968100000 + w * 97
            results = runtime.run(
                model,
                vocab,
                jobs,
                workers=workers,
                device=device,
                models={},
                binary=True,
                batch_wait_ms=2,
            )["results"]
            vals = collections.defaultdict(dict)
            for (ci, w), value in srv.valid_values(owners, jobs, results):
                vals[ci][w] = value
            assert sum(map(len, vals.values())) == len(jobs)
            chosen, _ = select_search_choice(
                cand_indices, greedy, vals, margin=0.06, z=1.75, dominance_gain=0.02
            )
        rows.append(
            dict(
                name=c["name"],
                suite=c["suite"],
                fast=labels[greedy],
                deep=labels[chosen],
                expect=c.get("expectSynth"),
            )
        )
    summary = dict(
        endings=sum(
            (r["deep"] == "synthesize") == bool(r["expect"])
            for r in rows
            if r["suite"] == "A"
        ),
        fees=[r["deep"] for r in rows if r["suite"] == "fees"],
        negative=sum(r["deep"] == "refine" for r in rows if r["suite"] == "negative"),
    )
    print(summary, flush=True)
    # V3.9 deep also refines these three cases (Stellan explore-B, 1968100000).
    baseline = {
        "negative-sage-0g5c-201",
        "negative-sage-0g5c-202",
        "negative-sage-0g3c-201",
    }
    mistakes = {
        r["name"] for r in rows if r["suite"] == "negative" and r["deep"] == "refine"
    }
    assert (
        len(rows) == 21
        and summary["endings"] == 5
        and summary["fees"] == ["1g1c", "0g1c"]
    )
    assert mistakes <= baseline, mistakes - baseline
    return dict(summary=summary, rows=rows)


if __name__ == "__main__":
    torch.set_num_threads(1)
    with GameRuntime() as rt:
        print(
            probes(rt, load_unified_checkpoint("phase2a_critic_v39.pt")[:2], 4, "cpu")
        )

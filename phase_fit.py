"""Source-disjoint critic-only calibration. Pair indices are local to each split."""

import math
import random
import torch
from torch.nn import functional as F
from phase_weights import PREFIX, EntityPolicy, collate, collate_privileged


def logits(m, v, rows, device):
    b = collate([x["observation"] for x in rows], v, device)
    priv = collate_privileged(rows, device)
    assert priv is not None and priv["mask"].all()
    return torch.stack([m.value_logits(b), m.value_logits(b, priv)], -1).float().reshape(-1, 2)


def pair_mse(prob, rows, pairs):
    idx, y, sign = [], [], []
    for pair in pairs:
        for i, label in pair:
            idx.append(i if i is not None else -1)
            y.append(label)
            sign.append(rows[i]["focal_sign"] if i is not None else 0)
    idx = torch.tensor(idx, device=prob.device)
    sign = torch.tensor(sign, device=prob.device)[:, None]
    y = torch.tensor(y, device=prob.device)[:, None]
    # Constant terminal arms have exactly zero residual and no gradient.
    residual = torch.where(sign == 0, 0.0, 0.5 + sign * (prob[idx] - 0.5) - y)
    return (residual[::2] - residual[1::2]).square().mean(0)


def metrics(p, y):
    p = p.double().clamp(1e-6, 1 - 1e-6)
    y = y.double()
    _, idx, n = torch.unique(p, return_inverse=True, return_counts=True)
    ranks = (n.cumsum(0) - (n - 1) / 2)[idx]
    pos = int(y.sum())
    auc = (
        float((ranks[y.bool()].sum() - pos * (pos + 1) / 2) / (pos * (len(y) - pos)))
        if 0 < pos < len(y)
        else None
    )
    ece = sum(abs(float((p - y)[(p * 10).long() == i].sum())) for i in range(10)) / len(y)
    return dict(
        n=len(y),
        brier=float((p - y).square().mean()),
        nll=float(F.binary_cross_entropy(p, y)),
        ece=ece,
        auc=auc,
    )


@torch.no_grad()
def evaluate(m, v, data, device):
    rows, pairs = data
    m.eval()
    z = torch.cat([logits(m, v, rows[i : i + 128], device).cpu() for i in range(0, len(rows), 128)])
    y = torch.tensor([r["y_obs"] for r in rows])
    out = {}
    for name, p in [
        ("normalized", (2 * z).sigmoid()),
        ("clipped", (0.5 + 0.5 * m.value_scale * z.tanh()).clamp(0, 1)),
    ]:
        scores = {}
        for i, head in enumerate(["pub", "priv"]):
            d = {}
            for k in ["all", "A", "B", "C"]:
                mask = torch.tensor([k == "all" or r["bucket"] == k for r in rows])
                assert mask.any()
                d[k] = metrics(p[mask, i], y[mask])
            d["pair"] = float(pair_mse(p, rows, pairs)[i])
            scores[head] = d
        out[name] = scores
    return out


def beats(candidate, baseline):
    for head, a in candidate.items():
        for b in baseline.values():
            if not a["pair"] < b[head]["pair"]:
                return False
            for metric in ("nll", "brier"):
                if not a["all"][metric] < b[head]["all"][metric]:
                    return False
                if any(a[k][metric] > b[head][k][metric] for k in "AB"):
                    return False
    return True


def fit(base, data, path, device, epochs):
    m, v = EntityPolicy.restore(base)
    m.to(device)
    (rows, pairs), val = data
    baseline = evaluate(m, v, val, device)
    print("epoch0", baseline, flush=True)
    m.config = dict(m.config, value_scale=1.0)
    m.value_scale = 1.0
    for name, p in m.named_parameters():
        p.requires_grad_(name.startswith(PREFIX))
    params = [p for p in m.parameters() if p.requires_grad]
    opt = torch.optim.AdamW(params, lr=1e-4, weight_decay=0.01)
    half = math.ceil(len(rows) / 1024)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, 2 * epochs * half, eta_min=1e-5)
    best = float("inf")
    curve = []
    rng = random.Random(1965000000)
    order = list(range(len(rows)))
    for epoch in range(epochs):
        rng.shuffle(order)
        for step in range(2):
            m.train()
            for idx in range(half):
                front = order[step::2][idx * 512 : (idx + 1) * 512]
                # Keep each CRN pair together. Normalize by the full batch, including
                # the short final batch of each half epoch, before accumulating gradients.
                opt.zero_grad(set_to_none=True)
                sample = rng.choices(pairs, k=128)
                for chunk in range(4):
                    single = front[chunk::4]
                    selected = [rows[i] for i in single]
                    local = []
                    for pair in sample[chunk::4]:
                        arms = []
                        for i, y in pair:
                            arms.append((len(selected) if i is not None else None, y))
                            if i is not None:
                                selected.append(rows[i])
                        local.append(arms)
                    with torch.autocast("cuda", dtype=torch.bfloat16, enabled=device == "cuda"):
                        z = logits(m, v, selected, device)
                    loss = 0.25 * pair_mse((2 * z).sigmoid(), selected, local).mean() / 4
                    if single:
                        labels = z.new_tensor([rows[i]["y_obs"] for i in single])[:, None]
                        bce = F.binary_cross_entropy_with_logits(
                            2 * z[: len(single)], labels.expand(-1, 2), reduction="sum"
                        )
                        loss = loss + bce / (2 * len(front))
                    loss.backward()
                torch.nn.utils.clip_grad_norm_(params, 1.0, error_if_nonfinite=True)
                opt.step()
                sched.step()
            scores = evaluate(m, v, val, device)["normalized"]
            score = sum(0.5 * d["all"]["brier"] + 0.2 * d["all"]["nll"] for d in scores.values())
            curve.append(dict(score=score, metrics=scores))
            print("epoch", len(curve) / 2, score, flush=True)
            if score < best:
                best = score
                point = len(curve)
                torch.save({**base, **m.checkpoint(v)}, path)
            if len(curve) - point >= 4:
                break
        if len(curve) - point >= 4:
            break
    cp = torch.load(path, map_location="cpu", weights_only=True)
    changed = [
        k
        for k, t in base["state"].items()
        if not k.startswith(PREFIX) and not torch.equal(cp["state"][k], t)
    ]
    restored, v = EntityPolicy.restore(cp)
    restored.eval()
    assert restored.config["value_scale"] == restored.value_scale == 1 and not changed
    b = collate([rows[0]["observation"]], v)
    z = restored.value_logits(b)
    assert torch.equal(restored.predict_values(b), z.tanh()) and torch.allclose(
        z.tanh(), 2 * (2 * z).sigmoid() - 1, atol=1e-6
    )
    candidate = curve[point - 1]["metrics"]
    return restored.to(device), dict(
        baseline=baseline,
        curve=curve,
        best_epoch=point / 2,
        candidate=candidate,
        changed_frozen=changed,
        source_overlap=0,
        beats_v39=beats(candidate, baseline),
        r20="pending local verification",
    )

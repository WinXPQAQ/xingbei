import hashlib
from pathlib import Path
import torch
from model import EntityPolicy, collate, collate_privileged
from expand_vocab import expand_checkpoint_vocab, TACTICAL_V38_SYMBOLS, REFINE_V41_SYMBOLS
from s4_probes import cases
from v33_opponents import load_unified_checkpoint

# Fixed global scale reduces fp16 rounding error on the 21 calibration probes.
SCALE = 1.75
PREFIX = ("critic.", "v34_critic_cond.", "v36_priv_critic.", "value.")
HASH = [
    "89d6247cffe03bb8f581d2709e0fd4ee1bc3504e1d50e4326725af828498f554",
    "868cea0068802b8abb3f37392027f3699c3f194a39184e15702ec2e4e5d255da",
    "8ee4b9feb2bb2a1c20f3224dfaad8176e0b423b389e3f41ae5effaeea7bb0939",
]


def read(path, i):
    assert hashlib.sha256(Path(path).read_bytes()).hexdigest() == HASH[i]
    return torch.load(path, map_location="cpu", weights_only=True)


@torch.no_grad()
def probes(m, v, expanded=True, actor=False):
    out = []
    for c in cases(expanded, expanded):
        b = collate([c["observation"]], v, "cpu")
        out.append(m.eval().policy_logits(b).flatten())
        if not actor:
            out.extend([m.value_logits(b), m.value_logits(b, collate_privileged([c]))])
    return out


def auxiliary(path, i, base):
    cp = torch.load(path, map_location="cpu", weights_only=True)
    assert cp["storage_scale"] == SCALE and cp["actor_only_fp16"] and cp["source_sha256"] == HASH[i]
    assert set(cp["state"]) == {k for k in base["state"] if not k.startswith(PREFIX)}
    cp["state"] = {
        **base["state"],
        **{k: t.float() / SCALE if t.is_floating_point() else t for k, t in cp["state"].items()},
    }
    return EntityPolicy.restore(cp)


def expand(path):
    cp = read("v39.pt", 0)
    extra = TACTICAL_V38_SYMBOLS + REFINE_V41_SYMBOLS
    new = expand_checkpoint_vocab(cp, list(cp["symbols"]) + [s for s in extra if s not in cp["symbols"]])
    torch.save(new, path)
    m, v, _ = load_unified_checkpoint(path)
    a = probes(*load_unified_checkpoint("v39.pt")[:2], False)
    b = probes(m, v)
    assert len(v.symbols) == 3342 and len(a) == len(b) == 63
    print("expansion", max((x - y).abs().max().item() for x, y in zip(a, b)))
    assert all(torch.equal(x, y) for x, y in zip(a, b))
    return new


if __name__ == "__main__":
    import sys

    base = expand("/tmp/phase2a-init.pt")
    for i, name in enumerate(["r20", "j15"], 1):
        cp = read(sys.argv[i], i)
        a = probes(*EntityPolicy.restore(cp), actor=True)
        cp.update(
            storage_scale=SCALE,
            actor_only_fp16=True,
            source_sha256=HASH[i],
            state={
                k: (t * SCALE).half() if t.is_floating_point() else t
                for k, t in cp["state"].items()
                if not k.startswith(PREFIX)
            },
        )
        path = name + "_actor_fp16.pt"
        torch.save(cp, path)
        b = probes(*auxiliary(path, i, base), actor=True)
        diff = max((x - y).abs().max().item() for x, y in zip(a, b))
        same = sum(int(x.argmax() == y.argmax()) for x, y in zip(a, b))
        print(name, len(a), diff, same)
        assert diff < 0.005 and same == len(a) == 21

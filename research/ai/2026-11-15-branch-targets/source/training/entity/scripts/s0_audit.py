import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
"""CPU weight diagnostics for unified checkpoints."""
import sys
import torch
from model import CARD_COUNT_V36_SYMBOLS


def rms(x):
    return x.float().square().mean().sqrt().item()


def audit(path):
    ck = torch.load(path, map_location='cpu', weights_only=False)
    state = ck['state']
    table = state['actor.features.weight']
    rows = table[[ck['symbols'].index(s) for s in CARD_COUNT_V36_SYMBOLS]]
    print(path, 'rows', len(rows), 'card RMS', rms(rows), 'table RMS', rms(table))
    for s, row in zip(CARD_COUNT_V36_SYMBOLS, rows):
        print(s, rms(row))
    for name, tensor in state.items():
        if name.startswith('v36_priv_critic.fuse.'):
            print(name, rms(tensor))


if __name__ == '__main__':
    for path in sys.argv[1:]:
        audit(path)

"""CPU integration regression for the actual binary KD collector."""
import sys
from pathlib import Path
import torch
from distill_student import collect_teacher_dataset, load_unified_checkpoint
from model import collate_privileged

if __name__ == '__main__':
    torch.set_num_threads(4)
    model, vocab, _ = load_unified_checkpoint(Path(sys.argv[1]))
    data = collect_teacher_dataset(model, vocab, games=4, seed_base=1570000000,
                                   workers=2, device='cpu')
    rows = [row for _, game in data for row in game]
    priv = collate_privileged(rows)
    count = int(priv['mask'].sum()) if priv is not None else 0
    print(len(data), len(rows), count)
    assert len(data) == 4 and count == len(rows) > 0
    assert all('privileged' not in row['observation'] for row in rows)

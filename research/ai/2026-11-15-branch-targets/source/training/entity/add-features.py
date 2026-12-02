"""Add new entity feature symbols to a v7 checkpoint with zero-initialized embeddings.

Behavior is unchanged until training moves the new rows. Optimizer moments for
the vocabulary-shaped tensors are extended with zeros.

    python add-features.py IN.pt OUT.pt
"""
import argparse
import copy
import hashlib
import json
import subprocess
from pathlib import Path

import torch

from checkpoint_io import save_checkpoint
from learning import parameter_groups
from model import EntityPolicy

ROOT = Path(__file__).resolve().parents[2]
EMBEDDINGS = ('actor.features.weight', 'actor.roles.weight', 'critic.features.weight', 'critic.roles.weight')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('checkpoint', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    script = "import { SHAPE_SYMBOLS } from './training/entity/observation.mjs'; console.log(JSON.stringify(SHAPE_SYMBOLS));"
    symbols = json.loads(subprocess.check_output(['node', '--input-type=module', '-e', script], cwd=ROOT, text=True))
    checkpoint = torch.load(args.checkpoint, map_location='cpu', weights_only=False)
    previous = checkpoint['symbols']
    added = [s for s in symbols if s not in previous]
    if not added:
        raise SystemExit('No new symbols to add')
    old_model, _ = EntityPolicy.restore(checkpoint)
    names = {id(p): n for n, p in old_model.named_parameters()}
    result = copy.deepcopy(checkpoint)
    result['symbols'] = previous + added
    result['config']['vocabulary_size'] = len(result['symbols'])
    for name in EMBEDDINGS:
        original = checkpoint['state'][name]
        expanded = original.new_zeros((len(result['symbols']), original.shape[1]))
        expanded[:len(previous)] = original
        result['state'][name] = expanded
    if result.get('optimizer'):
        groups = parameter_groups(old_model)
        for key, optimizer in result['optimizer'].items():
            ids = [i for g in optimizer['param_groups'] for i in g['params']]
            for index, parameter in zip(ids, groups[key]):
                if names[id(parameter)] not in EMBEDDINGS:
                    continue
                for field, value in optimizer['state'].get(index, {}).items():
                    if isinstance(value, torch.Tensor) and value.shape == parameter.shape:
                        grown = value.new_zeros(result['state'][names[id(parameter)]].shape)
                        grown[:len(previous)] = value
                        optimizer['state'][index][field] = grown
    result['feature_migration'] = dict(added_symbols=added, initialization='zero',
                                       source_sha256=hashlib.sha256(args.checkpoint.read_bytes()).hexdigest())
    save_checkpoint(args.output, result, result['feature_migration'])
    print(json.dumps(result['feature_migration']))


if __name__ == '__main__':
    main()

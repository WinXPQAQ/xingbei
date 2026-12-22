"""Append-only vocabulary expansion for entities-v7 (entity / entity-v3) checkpoints."""
import argparse
import copy
import hashlib
import json
from pathlib import Path

import torch

from checkpoint_io import save_checkpoint
from learning import parameter_groups
from model import EntityPolicy, SCHEMA, CARD_COUNT_V36_SYMBOLS, TACTICAL_V38_SYMBOLS, REFINE_V41_SYMBOLS, HEROES_V33, HERO_IDS_V33, upgrade_v34_checkpoint_to_v36

EMBEDDINGS = (
    'actor.features.weight',
    'actor.roles.weight',
    'critic.features.weight',
    'critic.roles.weight',
)
HERO_EMBEDDINGS = (
    'v33_hero_embed.weight',
    'v33_critic_cond.hero_embed.weight',
    'v34_hero_embed.weight',
    'v34_critic_cond.hero_embed.weight',
)


def load_symbols(path):
    raw = json.loads(Path(path).read_text())
    if isinstance(raw, list):
        symbols = raw
    elif isinstance(raw, dict) and isinstance(raw.get('symbols'), list):
        symbols = raw['symbols']
    else:
        raise ValueError(f'Expected JSON array or {{"symbols": [...]}}: {path}')
    if len(symbols) < 2 or symbols[0] != '<pad>' or symbols[1] != '<unknown>':
        raise ValueError('Vocabulary must start with ["<pad>", "<unknown>"]')
    if len(set(symbols)) != len(symbols) or any(not isinstance(s, str) for s in symbols):
        raise ValueError('Vocabulary must contain unique strings')
    return symbols


def expand_checkpoint_vocab(checkpoint, target_symbols, *, init='zero', init_std=0.02, seed=20261203):
    if checkpoint.get('schema') != SCHEMA:
        raise ValueError(f'Expected schema {SCHEMA}, found {checkpoint.get("schema")!r}')
    if checkpoint.get('architecture', 'entity') not in ('entity', 'entity-v3', 'entity-v3.3', 'entity-v3.4', 'entity-v3.6'):
        raise ValueError(f'Unsupported architecture: {checkpoint.get("architecture")!r}')
    if init not in ('zero', 'normal'):
        raise ValueError(f'Unsupported embedding init: {init!r}')
    previous_symbols = list(checkpoint['symbols'])
    if len(previous_symbols) < 2 or previous_symbols[:2] != ['<pad>', '<unknown>']:
        raise ValueError('Checkpoint has invalid base vocabulary')
    existing = set(previous_symbols)
    added = [s for s in target_symbols if s not in existing]
    if not added:
        result = copy.deepcopy(checkpoint)
        result['vocab_expansion'] = dict(
            previous_size=len(previous_symbols),
            new_size=len(previous_symbols),
            added_count=0,
            added_symbols=[],
            init=init,
        )
        return result

    new_symbols = previous_symbols + added
    result = copy.deepcopy(checkpoint)
    result['symbols'] = new_symbols
    result['config'] = {**checkpoint['config'], 'vocabulary_size': len(new_symbols)}

    generator = torch.Generator()
    generator.manual_seed(seed)
    for name in EMBEDDINGS:
        original = checkpoint['state'][name]
        if original.shape[0] != len(previous_symbols):
            raise ValueError(f'Embedding/vocabulary mismatch for {name}')
        expanded = original.new_zeros((len(new_symbols), original.shape[1]))
        expanded[:len(previous_symbols)] = original
        if init == 'normal':
            noise = torch.empty((len(added), original.shape[1]), dtype=original.dtype)
            noise.normal_(mean=0.0, std=init_std, generator=generator)
            expanded[len(previous_symbols):] = noise.to(original.device)
        result['state'][name] = expanded

    # Preserve optimizer moments for unchanged symbols; zero-pad moments for new rows.
    if checkpoint.get('optimizer'):
        old_model, _ = EntityPolicy.restore(checkpoint)
        names = {id(parameter): name for name, parameter in old_model.named_parameters()}
        split = isinstance(result['optimizer'], dict) and 'actor' in result['optimizer']
        optimizers = result['optimizer'] if split else {'joint': result['optimizer']}
        groups = parameter_groups(old_model) if split else {'joint': list(old_model.parameters())}
        for group, opt_state in optimizers.items():
            ids = [index for entry in opt_state['param_groups'] for index in entry['params']]
            group_params = groups[group]
            if len(ids) != len(group_params):
                forms = {id(p) for name in ('v3_form_input', 'v3_form_score') if hasattr(old_model, name)
                         for p in getattr(old_model, name).parameters()}
                trailing = [id(p) for p in group_params[len(ids):]]
                if group == 'actor' and len(ids) < len(group_params) and trailing and set(trailing) <= forms:
                    group_params = group_params[:len(ids)]
                else:
                    raise ValueError(f'Optimizer parameter count differs for group {group}')
            for index, parameter in zip(ids, group_params):
                name = names[id(parameter)]
                if name not in EMBEDDINGS:
                    continue
                for key, value in opt_state['state'].get(index, {}).items():
                    if isinstance(value, torch.Tensor) and value.shape == parameter.shape:
                        expanded = value.new_zeros(result['state'][name].shape)
                        expanded[:len(previous_symbols)] = value
                        opt_state['state'][index][key] = expanded

    result['vocab_expansion'] = dict(
        previous_size=len(previous_symbols),
        new_size=len(new_symbols),
        added_count=len(added),
        added_symbols=added,
        init=init,
    )
    # Validate clean restoration.
    EntityPolicy.restore(result)
    return result


def expand_checkpoint_heroes(
    checkpoint,
    target_symbols=None,
    *,
    hero_warm_start=None,
    init='zero',
    init_std=0.02,
    seed=20261208,
):
    """Append-only hero embedding (e.g. 72 -> 74) + vocabulary expansion with exact Step-0 preservation."""
    result = (
        expand_checkpoint_vocab(checkpoint, target_symbols, init=init, init_std=init_std, seed=seed)
        if target_symbols is not None
        else copy.deepcopy(checkpoint)
    )
    target_num_heroes = len(HEROES_V33)
    warm_map = dict(hero_warm_start or {})
    present_keys = [k for k in HERO_EMBEDDINGS if k in result['state']]
    if not present_keys:
        raise ValueError('Checkpoint has no V3.3/V3.4/V3.6 hero embedding tables to expand')
    prev_num_heroes = int(result['state'][present_keys[0]].shape[0]) - 1
    if prev_num_heroes > target_num_heroes:
        raise ValueError(f'Checkpoint has more heroes ({prev_num_heroes}) than HEROES_V33 ({target_num_heroes})')
    added_heroes = list(HEROES_V33[prev_num_heroes:target_num_heroes])
    if prev_num_heroes < target_num_heroes:
        result['config'] = {**result['config'], 'num_heroes': target_num_heroes}
        for key in present_keys:
            old_w = result['state'][key]
            if old_w.shape[0] != prev_num_heroes + 1:
                raise ValueError(f'Hero embedding size mismatch on {key}')
            new_w = old_w.new_zeros((target_num_heroes + 1, old_w.shape[1]))
            new_w[:prev_num_heroes + 1] = old_w
            mean_row = old_w[1:prev_num_heroes + 1].mean(dim=0)
            for hero in added_heroes:
                dst_idx = HERO_IDS_V33[hero]
                src = warm_map.get(hero, 'mean')
                if isinstance(src, str) and src in HERO_IDS_V33 and HERO_IDS_V33[src] <= prev_num_heroes:
                    new_w[dst_idx] = old_w[HERO_IDS_V33[src]]
                else:
                    new_w[dst_idx] = mean_row
            result['state'][key] = new_w
        # Drop optimizer state if hero table shapes changed (fresh RL stage resets optimizer cleanly).
        result.pop('optimizer', None)

    result['hero_expansion'] = dict(
        previous_num_heroes=prev_num_heroes,
        new_num_heroes=target_num_heroes,
        added_heroes=added_heroes,
        warm_start={h: warm_map.get(h, 'mean') for h in added_heroes},
    )
    EntityPolicy.restore(result)
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('checkpoint', type=Path)
    parser.add_argument('symbols_json', type=Path, nargs='?')
    parser.add_argument('output', type=Path)
    parser.add_argument('--upgrade-v36', action='store_true',
                        help='Upgrade entity-v3.4 checkpoint to entity-v3.6 CTDE + zero-init V3.6 card-count vocab')
    parser.add_argument('--add-v36-symbols', action='store_true',
                        help='Append zero-init V3.6 card-count symbols without changing architecture (for bc-anchor alignment)')
    parser.add_argument('--add-refine-v41', action='store_true', help='Append eight public refine symbols')
    parser.add_argument('--add-tactical-v38', action='store_true',
                        help='Append zero-init V3.8 public endgame/energy tactical symbols (6 symbols, step-0 exact identity)')
    parser.add_argument('--expand-heroes', action='store_true',
                        help='Append-only expand V3.4/V3.6 hero embeddings to len(HEROES_V33) and optionally append symbols_json')
    parser.add_argument('--warm-start', type=str, default='elderPriest=heretic,sinBishop=mean',
                        help='Comma-separated hero=source_hero|mean warm-start pairs for --expand-heroes')
    parser.add_argument('--init', choices=['zero', 'normal'], default='zero')
    parser.add_argument('--init-std', type=float, default=0.02)
    parser.add_argument('--seed', type=int, default=20261203)
    args = parser.parse_args()

    source = torch.load(args.checkpoint, map_location='cpu', weights_only=False)
    extra = (TACTICAL_V38_SYMBOLS if args.add_tactical_v38 else ()) + (REFINE_V41_SYMBOLS if args.add_refine_v41 else ())
    if args.upgrade_v36:
        expanded = upgrade_v34_checkpoint_to_v36(source)
        meta = expanded['v36_upgrade']
    elif args.add_v36_symbols:
        symbols = list(source['symbols']) + [s for s in CARD_COUNT_V36_SYMBOLS if s not in set(source['symbols'])]
        expanded = expand_checkpoint_vocab(source, symbols, init=args.init, init_std=args.init_std, seed=args.seed)
        meta = expanded['vocab_expansion']
    elif extra and not args.expand_heroes:
        symbols = list(source['symbols']) + [s for s in extra if s not in set(source['symbols'])]
        expanded = expand_checkpoint_vocab(source, symbols, init=args.init, init_std=args.init_std, seed=args.seed)
        meta = expanded['vocab_expansion']
    elif args.expand_heroes:
        symbols = load_symbols(args.symbols_json) if args.symbols_json is not None else list(source['symbols'])
        if extra:
            seen = set(symbols)
            symbols = list(symbols) + [s for s in extra if s not in seen]
        warm_map = {}
        for item in (args.warm_start or '').split(','):
            if '=' in item:
                k, v = item.split('=', 1)
                warm_map[k.strip()] = v.strip()
        expanded = expand_checkpoint_heroes(
            source, symbols, hero_warm_start=warm_map, init=args.init, init_std=args.init_std, seed=args.seed,
        )
        meta = {
            **expanded.get('vocab_expansion', {}),
            'hero_expansion': expanded['hero_expansion'],
        }
    else:
        if args.symbols_json is None:
            parser.error('symbols_json is required unless --upgrade-v36 or --add-v36-symbols is set')
        symbols = load_symbols(args.symbols_json)
        expanded = expand_checkpoint_vocab(source, symbols, init=args.init, init_std=args.init_std, seed=args.seed)
        meta = expanded['vocab_expansion']
    if extra and (args.upgrade_v36 or args.add_v36_symbols):
        expanded = expand_checkpoint_vocab(expanded, list(expanded['symbols']) + list(extra), init=args.init, init_std=args.init_std, seed=args.seed)
        meta = {**meta, 'extra': expanded['vocab_expansion']}
    expanded['parent_checkpoint'] = str(args.checkpoint.resolve())
    report = dict(
        source=str(args.checkpoint.resolve()),
        source_sha256=hashlib.sha256(args.checkpoint.read_bytes()).hexdigest(),
        output=str(args.output.resolve()),
        **meta,
    )
    save_checkpoint(args.output, expanded, report)
    print(json.dumps({k: v for k, v in report.items() if k != 'added_symbols'}, indent=2))


if __name__ == '__main__':
    main()

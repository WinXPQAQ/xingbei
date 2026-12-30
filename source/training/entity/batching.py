"""Batch numeric observations without changing their feature or action order."""
import torch


def collate_gpu(entries, device, *, policy=None):
    entities = max(entry['entities'] for entry in entries)
    actions = max(entry['actions'] for entry in entries)
    width, count = entities + actions, len(entries)
    sizes = [[entry['entities'], entry['actions'], entry['rows'].numel(), entry['source'].numel()]
             for entry in entries]
    features = sum(size[2] for size in sizes)
    references = sum(size[3] for size in sizes)
    keys = ('rows', 'ids', 'source', 'target', 'roles', 'question')
    # Two host-to-device transfers, instead of one for each tensor. Padding and
    # reference offsets are applied to the private device buffer in batch.
    routing = {}
    if policy is not None:
        from model import ACTION_FAMILY_OTHER
        for entry, row in zip(entries, sizes):
            row.extend(entry['route_ids'])
            if policy:
                padding = actions - entry['actions']
                row.extend(entry['ordinary'] + [0] * padding)
                row.extend(entry['families'] + [ACTION_FAMILY_OTHER] * padding)
    columns_per_row = len(sizes[0])
    packed = torch.cat([entry[key] for key in keys for entry in entries] +
                       [torch.tensor(sizes, dtype=torch.long).flatten()]).to(device, non_blocking=True)
    rows, ids, source, target, roles, question, metadata = packed.split(
        [features, features, references, references, references, count, count * columns_per_row])
    metadata = metadata.view(count, columns_per_row)
    if policy is not None:
        routing.update(v3_roster_ids=metadata[:, 4:10], v3_teams=metadata[:, 10:16],
                       v3_form_ids=metadata[:, 16])
        if policy:
            routing.update(v3_ordinary=metadata[:, 17:17+actions].bool(),
                           v3_action_family=metadata[:, 17+actions:])
    weights = torch.cat([entry['weights'] for entry in entries]).to(device, non_blocking=True)
    entity_counts, action_counts = metadata[:, 0], metadata[:, 1]
    layout = torch.stack((entity_counts, entities - entity_counts,
                          torch.arange(count, device=device) * width), dim=1)
    for values, lengths, total in ((rows, metadata[:, 2], features),
                                   (source, metadata[:, 3], references)):
        positions = torch.repeat_interleave(layout, lengths, dim=0, output_size=total)
        values.add_((values >= positions[:, 0]) * positions[:, 1] + positions[:, 2])
        if values is source:
            target.add_(positions[:, 2])
    columns = torch.arange(width, device=device).unsqueeze(0)
    mask = ((columns >= entity_counts.unsqueeze(1)) &
            ((columns < entities) | (columns >= entities + action_counts.unsqueeze(1))))
    return dict(rows=rows, ids=ids, weights=weights, source=source, target=target, roles=roles,
                question=question, mask=mask, entities=entities, actions=actions, **routing)

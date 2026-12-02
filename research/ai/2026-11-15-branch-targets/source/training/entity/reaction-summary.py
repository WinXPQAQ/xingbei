"""Summarize reaction search results against the reviewed principles.

Healing: group by damage type/amount and healing available; does search prefer
taking spell damage that triggers wisdom codex (>3) or rebound (exactly 1)?
Discards: for wisdom-codex discards, is the chosen card's element one that
keeps the largest same-element group (rule 2)?

usage: python reaction-summary.py search-output.json [...]
"""
import collections
import json
import sys

rows = collections.defaultdict(lambda: collections.defaultdict(list))
changes = collections.Counter()
for path in sys.argv[1:]:
    report = json.load(open(path))
    for game in report['per_game']:
        for d in game['decisions']:
            if not d['means']:
                continue
            c = d.get('context') or {}
            kind = 'heal' if d['stage'] == 'healing' else (c.get('skillId') or d['stage'])
            if kind == 'heal':
                amount = c.get('amount')
                bucket = 'spell=1' if c.get('damageType') == 'spell' and amount == 1 else \
                         'spell>3' if c.get('damageType') == 'spell' and (amount or 0) > 3 else \
                         f"{c.get('damageType')} 2-3" if amount in (2, 3) else f"{c.get('damageType')} {amount}"
                key = (bucket, f"hand {c.get('hand')}/{c.get('handLimit')}")
            else:
                key = (c.get('skillId'), len(d['means']))
            rows[kind][key].append(d)
            if d['greedy'] != d['chosen']:
                changes[(kind, d['greedy'], d['chosen'])] += 1
for kind, groups in rows.items():
    print(f'== {kind}')
    for key, decisions in sorted(groups.items()):
        totals = collections.defaultdict(list)
        best = collections.Counter(); greedy = collections.Counter()
        for d in decisions:
            for label, mean in d['means'].items(): totals[label].append(mean)
            best[max(d['means'], key=d['means'].get)] += 1
            greedy[d['greedy']] += 1
        print(' ', key, 'n=', len(decisions))
        for label in sorted(totals):
            values = totals[label]
            print(f'    {label:28s} mean={sum(values)/len(values):+.3f} best={best[label]:3d} greedy={greedy[label]:3d}')
print('significant changes:')
for (kind, a, b), n in changes.most_common(20): print(f'  {n:3d} {a} -> {b}')

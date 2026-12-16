"""Compact valid deterministic attack branches, preserving raw per-world values."""
import json,sys
from collections import defaultdict
from statistics import mean

for line in open(sys.argv[1]):
    d=json.loads(line)
    groups=defaultdict(list)
    for t in d['trace']:
        if t.get('valid') and not t['temp'] and t['prefix'][0][1]==0:
            groups[tuple(f[1] for f in t['prefix'])].append(t)
    for path,rows in groups.items():
        leaves=[t['leaf'] for t in rows if t['leaf'] is not None]
        terminal=[t['terminal'] for t in rows if t['terminal'] is not None]
        values=terminal+[max(-1,min(1,x)) for x in leaves]
        print(d['model'],d['case'],d['mode'],path,len(terminal),len(leaves),
              round(mean(values),5),[round(x,5) for x in leaves])

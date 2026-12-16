import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
"""Replay the three reconstructable guards from archived Confirm reports."""
import json
import sys
from pathlib import Path
from run_v40_ladder import paired_upper

for folder in sorted(Path(sys.argv[1]).glob('rung-*/block-*')):
    for f in folder.glob('confirm-r*.json'):
        candidate = json.loads(f.read_text())
        base = json.loads((folder / 'confirm-base-incumbent.json').read_text())
        a, b = candidate['opponents'], base['opponents']
        print(folder.parent.name, folder.name, f.stem)
        for key in b:
            print(key, paired_upper(a[key], b[key], base['pairs']))
        print('P10', 'available' if 'hero_pairs' in b['handwritten-v3'] else 'missing hero pairs')

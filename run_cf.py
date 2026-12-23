"""Isolated R20 counterfactual entry point."""
import hashlib
import os
from pathlib import Path
import sys

root = Path(__file__).resolve().parent
entity = root / 'research/ai/2026-11-15-branch-targets/source/training/entity'
sys.path.insert(0, str(entity))
sys.dont_write_bytecode = True

if __name__ == '__main__':
    from s5_ult_cf_eval import main
    os.chdir(entity)
    for name, expected in [('G.pt', '868cea0068802b8abb3f37392027f3699c3f194a39184e15702ec2e4e5d255da'),
                           ('v39.pt', '89d6247cffe03bb8f581d2709e0fd4ee1bc3504e1d50e4326725af828498f554')]:
        if hashlib.sha256((root/name).read_bytes()).hexdigest() != expected:
            raise ValueError(name)
    main([str(root/'v39.pt'), str(root/'outputs'), 'G', '--checkpoint', str(root/'G.pt'), *sys.argv[1:]])

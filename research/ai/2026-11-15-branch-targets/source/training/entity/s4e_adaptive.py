"""S3 harvest settings, evaluation only. S3-spaced 30-pair shards."""
import json, subprocess, sys
from s3_harvest import ROOT, FOCUS, sha256_file, write_json_atomic

D = ROOT/'s4e'
BASE = ROOT/'s4b/s4b-r20.pt'
SEED = 1957000000
SHA = 'a3ecd89a9e622f715929d467b6c1af0c5ad020fd12ea25a6996b853ebe23ab7b'


def main():
    assert sha256_file(BASE) == SHA
    for i in range(5):
        seed = SEED + 1000*i
        dest = D/f'adaptive-{i}.json'
        if dest.exists():
            continue
        tmp = dest.with_suffix('.pending')
        cmd=[sys.executable,'-u','search_v36.py','--candidate',f'unified:{BASE}',
            '--seed-base',str(seed),*"""--suite harvest --pairs 30 --workers 128 --device cuda
            --rollout-horizon 12 --rollout-value-mode priv --samples 8 --samples-refine 24
            --refine-gap 0.12 --refine-alt-tol 0.03 --max-nodes-per-game 30 --full-chain-search
            --save-all-searched --tail-probe-prob 0.20 --high-conf-audit-rate 0.08
            --synergy-fraction 0.50 --focus-fraction 0.25 --focus-heroes""".split(),FOCUS,
            '--output',str(tmp)]
        subprocess.run(cmd,check=True)
        r=json.loads(tmp.read_text())
        assert r['candidate']['sha256']==SHA and r['seed_base']==seed
        r['command']=cmd
        write_json_atomic(dest,r)


if __name__=='__main__':
    main()

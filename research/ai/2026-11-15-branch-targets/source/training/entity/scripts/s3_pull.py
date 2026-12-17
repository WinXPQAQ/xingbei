"""Incremental mirror after completion of each S3 stage."""
import importlib.util
from pathlib import Path
import re
import sys
from s0_sync import POD,remote

docs = Path.home() / 'codex_doc/xingbei-ai'
spec = importlib.util.spec_from_file_location('puller',docs/'scripts/pull-exit-72h.py')
pull = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pull)
folder = sys.argv[1]
assert re.fullmatch('/tmp/daphne-s1[.][A-Za-z0-9]{8}',folder)
dest = docs/'daphne-s3'/Path(folder).name
dest.mkdir(exist_ok=True,parents=True)
listing = remote(f'cd {folder} && for f in s3/*.json s3/s3-g1-shard-*.pt s3/E?.pt guard-s3*/guard.log guard-s3*/child.log; do '
                 'test -f "$f" || continue; echo "$(stat -c %s "$f") $(sha256sum "$f")"; done')
for line in listing.splitlines():
    size,sha,rel = line.split()
    if len(sys.argv)>2 and not re.fullmatch(sys.argv[2],rel):
        continue
    if rel.endswith("-kd.pt") and rel.replace("-kd.pt",".pt") in listing.split():
        continue
    assert re.fullmatch(r'(s3|guard[a-zA-Z0-9-]*)/[a-zA-Z0-9.-]+',rel)
    out = dest/rel
    if out.exists() and pull.sha256_file(out)==sha:
        continue
    print(rel,size,sha,flush=True)
    pull.download_file(POD,f'{folder}/{rel}',out,int(size),sha)
    assert pull.sha256_file(out)==sha

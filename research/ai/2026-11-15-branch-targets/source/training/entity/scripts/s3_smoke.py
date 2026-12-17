"""CPU-only offline plumbing check. No game generation or evaluation seed usage."""
import tempfile
import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import s3_exit as e

docs = Path.home()/'codex_doc/xingbei-ai'
root = 'daphne-s1.oMUvzWtv'
e.torch.set_num_threads(4)
path = docs/'daphne-s1b'/root/'outputs/M1b-kd.pt'
assert e.sha256_file(path) == e.SHA
teacher,vocab,ck = e.load_unified_checkpoint(path)
teacher.eval().requires_grad_(False)
data = e.torch.load(docs/'daphne-s3'/root/'s3/s3-g1-shard-00.pt',weights_only=True,map_location='cpu')
train,val = e.partition(data['targets'])
prep = e.PreparedObservations([r['observation'] for r in train+val],vocab)
with tempfile.TemporaryDirectory() as td:
    e.OUT = Path(td)
    e.train_arm('E1', ck,teacher,prep,train[:64],val[:32],[r['observation'] for r in train[64:96]],
                [r['observation'] for r in val[32:64]],device='cpu')

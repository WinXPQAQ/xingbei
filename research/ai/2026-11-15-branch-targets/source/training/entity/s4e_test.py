import gzip
import hashlib
import json
from pathlib import Path
import unittest
import torch

from s4_probes import srv, DOC
from pool import GameRuntime
from v33_opponents import load_unified_checkpoint


class SnapshotSearch(unittest.TestCase):
    def test_rejected(self):
        jobs=[dict(forced=[0],resample=dict(seat=1))]*6
        results=[None,dict(failed=True),dict(forcedUsed=0),dict(forcedUsed=1),
                 dict(forcedUsed=1,rolloutLeafValue=float('nan')),
                 dict(forcedUsed=1,terminated=True,rewards={'1':1})]
        self.assertEqual(list(srv.valid_values(range(6),jobs,results)),[(5,1.)])
        self.assertEqual(srv.rollout_metrics(6,5,0)['invalid_rollout_rate'],5/6)

    def test_transformed_h12(self):
        path=DOC/'daphne-s4b/s4b-r20.pt'
        if not path.exists():
            self.skipTest('Requires frozen S4-B checkpoint')
        prior=torch.get_num_threads()
        self.addCleanup(torch.set_num_threads,prior)
        torch.set_num_threads(4)
        model,vocab,_=load_unified_checkpoint(path)
        with GameRuntime() as rt:
            for i in (13,15):
                with self.subTest(seed=1956000000+i):
                    with gzip.open(Path(__file__).with_name(f's4e-{i}.json.gz')) as f:
                        row=json.load(f)
                    ctx=row['ctx']
                    key=[ctx['startConfig']['seed'],ctx['seat'],ctx['prefix']]
                    seed=int.from_bytes(hashlib.sha256(json.dumps(key,sort_keys=True).encode()).digest()[:4],'big')
                    jobs,owners=srv.build_rollout_jobs(ctx,row['indices'],row['weights'],srv.SEARCH_PRESETS['deep'],'s4e',seed)
                    out=rt.run(model.eval(),vocab,jobs,workers=16,device='cpu',models={},binary=True)
                    valid=list(srv.valid_values(owners,jobs,out['results']))
                    print(i,len(valid),len(jobs))
                    self.assertEqual(len(jobs),16*len(row['indices']))
                    self.assertGreaterEqual(len(jobs),32)
                    self.assertEqual(len(valid),len(jobs))
                    self.assertEqual([o for o,v in valid],owners)

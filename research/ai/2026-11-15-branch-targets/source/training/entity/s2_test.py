import collections,runpy,sys,unittest
from pathlib import Path
from s1b_test import srv
build=runpy.run_path(str(Path(__file__).with_name('run-v33.py')))['build_round_configs']

class S2(unittest.TestCase):
    def test_mix(self):
        for i in (1,10,20):
            cfg=build(round_number=i,games=512,revision='s2',rule_variant='standard',has_history=True,
                has_morale=True,has_v31=False,v31_router=None,mode='exploiter',start_seed=1796000000,
                has_cup=True,extra_opponent_keys=['extra'],synergy_mix=.4)
            mix=collections.Counter(c['opponent'] for c in cfg)
            self.assertEqual(set(mix),{'model:cup','model:extra','self'})
            self.assertEqual(mix['self'],102)
            self.assertEqual(sum(mix.values()),512)
            self.assertTrue(all(set(c['seatPolicies'])<= {'model','model:cup','model:extra'} for c in cfg))

    def test_extension(self):
        ctx=dict(snapshot={},startConfig={'heroIds':['h']*6},requestType='action',stage='direction',seat=0)
        def worlds(n,k=0,seed=892340):
            jobs,pairs=srv.build_rollout_jobs(ctx,[1,2],None,dict(samples=n,horizon=12),'s2',seed,start_k=k)
            return {p:j['resample']['seed'] for p,j in zip(pairs,jobs)}
        self.assertEqual(worlds(16)|worlds(48,16),worlds(48))
        self.assertEqual(len(set(worlds(48).values())),48)
        self.assertFalse(set(worlds(48).values()) & set(worlds(48,seed=892341).values()))

import unittest
import numpy as np
from s1_duel import Duel, configs
from s1_critic import split, metrics


class Evaluation(unittest.TestCase):
    def test_route_by_searcher(self):
        class Runtime:
            def run(self,net,vocab,jobs,**kwargs):
                return dict(results=[dict(net=net,rolloutLeafValue=.2) for j in jobs])
        duel = Duel(Runtime(),'base','warm')
        items = [dict(cfg,resample=dict(seat=seat)) for cfg in configs(1) for seat in (0,1)]
        out = duel.run('base',None,items,workers=4)
        self.assertEqual([v['net'] for v in out['results']],['warm','base','base','warm'])

    def test_no_leakage(self):
        data = [(i if i%400<280 else i//2*2,[]) for i in range(3200)]
        train,val = split(data)
        self.assertEqual(len(val),320)
        self.assertFalse(set(dict(train)) & set(dict(val)))

    def test_auc_ties(self):
        self.assertEqual(metrics(np.array([0,1,1,0]),np.full(4,.5))['auc'],.5)

    def test_grouped_delta(self):
        from s1_critic import grouped_ci
        seed = np.repeat(np.arange(5),2)
        y = np.tile([1.,0.],5)
        self.assertEqual(grouped_ci(seed,y,y,np.full(10,.5)),[-.25,-.25])

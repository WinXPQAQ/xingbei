import unittest
import torch
from distill_search import mirror
from s3c_exit import passed, select


class Plus(unittest.TestCase):
    def test_unlock(self):
        prior = torch.tensor([.7,.3])
        def target(d, paired=True):
            r = dict(greedy=0,choice=0,is_override=False,world_values={0:[0.]*8,1:[d]*8} if paired else {})
            return mirror(r,{0:0.,1:d},[0,1],prior,.25,.08,.15,True,True)
        for d in (-1.,-.05,0.):
            q = target(d)
            self.assertGreaterEqual(q[0],prior[0])
            self.assertEqual(q.argmax(),0)
        torch.testing.assert_close(target(.079),prior)
        torch.testing.assert_close(target(.2,False),prior)
        self.assertGreater(target(.2)[1],.5)

    def test_gate(self):
        ok = dict(val_anchor_kl=.02,val_belief_mse=.003,val_cf_q_delta=-.0005,
                  val_clear_cf_retention=.925,val_net_q_gain=.0018,val_expected_regret=.0558)
        self.assertTrue(passed(ok))
        for k,x in dict(val_anchor_kl=.0201,val_belief_mse=.0031,val_cf_q_delta=-.00051,
                        val_clear_cf_retention=.924,val_net_q_gain=.00179,val_expected_regret=.05581).items():
            self.assertFalse(passed({**ok,k:x}))
        def pick(**scores):
            return select({k:dict(best=dict(ok,val_net_q_gain=v)) for k,v in scores.items()})
        self.assertEqual(pick(C1=.0017),[])
        self.assertEqual(pick(C2=.002,C4=.0019),['C2'])
        self.assertEqual(pick(C1=.0021,C3=.0018),['C1'])
        self.assertEqual(pick(C2=.002,C1=.0018),['C2','C1'])

import unittest
import torch
from distill_search import build_mass_preserving_targets, pairwise_rank_loss


class Mirror(unittest.TestCase):
    def setUp(self):
        self.row = dict(greedy=0,choice=0,means={0:0.,1:.45,2:-.5},is_override=False,
                        world_values={0:[0.]*8,1:[.45]*8,2:[-.5]*8})

    def test_target(self):
        x = torch.tensor([[2.,1.,0.,-1.]])
        for ov in (False,True):
            r = dict(self.row,is_override=ov,choice=int(ov))
            y = build_mass_preserving_targets(x,x.isfinite(),[r],target_mode='mirror_descent')[0]
            p = x.softmax(1)
            self.assertGreaterEqual(y[0,0] if not ov else y[0,1],p[0,0] if not ov else p[0,1]+.5)
            self.assertEqual(y.argmax().item(),int(ov))
            torch.testing.assert_close(y[:,3],p[:,3])

    def test_rank(self):
        for ov in (False,True):
            x = torch.zeros(1,3,requires_grad=True)
            r = dict(self.row,is_override=ov,choice=int(ov))
            pairwise_rank_loss(x,[r],[3],verified_only=True).backward()
            self.assertLess(x.grad[0,int(ov)],0)
            self.assertEqual(x.grad[0,2 if ov else 1],0)
        r = dict(self.row,world_values={})
        self.assertEqual(pairwise_rank_loss(x,[r],[3],verified_only=True),0)

    def test_hard_stop(self):
        from s3b_exit import passed
        gate = dict(val_net_q_gain=.002,val_expected_regret=.0556,val_cf_retention=.94,
                    val_anchor_kl=.025,val_belief_mse=.005)
        self.assertTrue(passed(gate))
        for k,v in dict(val_net_q_gain=.00199,val_expected_regret=.05561,val_cf_retention=.939,
                        val_anchor_kl=.0251,val_belief_mse=.0051).items():
            self.assertFalse(passed({**gate,k:v}))
        self.assertFalse(passed(None))

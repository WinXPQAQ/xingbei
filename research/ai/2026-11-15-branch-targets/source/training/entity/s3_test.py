import unittest
from search_v36 import needs_resample as test_gap
from s3_harvest import gate

class Screening(unittest.TestCase):
    def test_legacy(self):
        for a in (-.3,-.1,-.05,0.,.3):
            for gap in (0.,.12,.25,.3):
                self.assertEqual(test_gap(a,0,gap,False),a>=-.05 or gap<.25)

    def test_joint(self):
        self.assertTrue(test_gap(-.03,0,.03,False,.12,.03))
        self.assertFalse(test_gap(-.04,0,.04,False,.12,.03))
        self.assertFalse(test_gap(.12,0,.12,False,.12,.03))
        self.assertTrue(test_gap(-1,1,2,True,.12,.03))

    def test_gate(self):
        m=dict(completed=60,truncated=0,errors=0,per_min=50,refined_rate=.25,override_rate=.035,wins=30)
        self.assertTrue(all(gate(m).values()))
        for key,x in dict(completed=59,truncated=1,errors=1,per_min=49.99,refined_rate=.701,override_rate=.034,wins=29).items():
            self.assertFalse(all(gate({**m,key:x}).values()))


class Exit(unittest.TestCase):
    def test_anchor_weight(self):
        from s3_exit import anchor_loss, torch
        from distill_student import dual_temp_kl
        t = torch.tensor([[1.,2.,-torch.inf]])
        s = torch.tensor([[2.,1.,-torch.inf]])
        valid = t.isfinite()
        for af,mult in [([0,1,2],1.),([0,2,5],1.5),([4,1,5],1.5)]:
            torch.testing.assert_close(anchor_loss(t,s,valid,torch.tensor([af])),dual_temp_kl(t,s,valid)[0]*mult)

    def test_split_selection(self):
        from s3_exit import partition, select
        train,val = partition([dict(game_seed=i) for i in range(300)]*2)
        self.assertEqual(len(val),90)
        self.assertFalse({r['game_seed'] for r in train}&{r['game_seed'] for r in val})
        ok = dict(val_expected_regret=.01,val_belief_mse=.025,val_anchor_kl=.035)
        self.assertEqual(select(dict(E1=ok,E2=dict(ok,val_expected_regret=.009),
                                     E3=dict(ok,val_expected_regret=.001,val_anchor_kl=.0351))),['E2','E1'])

    def test_activity(self):
        from s3_exit import verdict
        eligible = dict(vs_incumbent=.53,comp=.0,truncated=0,upper95=dict.fromkeys(['HW','G09','G07','hw_p10'],-.01))
        ref = dict(total_refine=300,total_turns=100000,active_heroes=7)
        self.assertTrue(verdict(eligible,eligible,ref)['breakthrough'])
        for change in [dict(active_heroes=6),dict(total_refine=299)]:
            self.assertFalse(verdict(eligible,eligible,dict(ref,**change))['breakthrough'])
        self.assertFalse(verdict(eligible,dict(eligible,truncated=1),ref)['breakthrough'])

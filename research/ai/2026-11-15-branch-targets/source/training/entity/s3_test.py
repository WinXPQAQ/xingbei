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

import unittest
from s4d_report import delta


def panel(seeds):
    return dict(pair_outcomes=[[s, s%3, 2] for s in seeds])


class Paired(unittest.TestCase):
    def test_alignment(self):
        d=delta(panel(range(20)),panel(reversed(range(20))))
        self.assertEqual(d['ci'],[0.,0.])
        self.assertEqual(d['lower95'],0.)

    def test_mismatch(self):
        for seeds in ([1,2,2],[1,2,4]):
            with self.assertRaises(AssertionError):
                delta(panel([1,2,3]),panel(seeds))

    def test_partial(self):
        b=panel(range(4))
        b['pair_outcomes'][1][2]=1
        with self.assertRaises(AssertionError):
            delta(panel(range(4)),b)

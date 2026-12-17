import unittest
from s4c_pair import combine


def sample(start, sha='test'):
    return dict(candidate=dict(sha256=sha), opponents={'v9-student-256x4-72h#x':dict(
        opponent_identity=dict(sha256='x'), truncated=0,
        pair_outcomes=[[start+i,1,2] for i in range(400)])})


class TestMirrors(unittest.TestCase):
    def test_same_seeds(self):
        with self.assertRaises(ValueError):
            combine([sample(0),sample(399)])

    def test_identity(self):
        with self.assertRaises(ValueError):
            combine([sample(0),sample(400,'changed')])

    def test_mirrors(self):
        self.assertEqual(combine([sample(0),sample(400)]),
                         dict(wins=800,games=1600,rate=.5,ci=[.5,.5]))

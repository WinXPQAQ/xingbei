import json
import subprocess
import unittest
from run_phase2a import ENTITY
from phase_fit import pair_mse, torch
from phase_data import source_fraction, TARGET, GEM, configs, eligible


class PhaseTests(unittest.TestCase):
    def test_sign(self):
        z = torch.tensor([[0.3], [0.2]], requires_grad=True)
        p = (2 * z).sigmoid()
        self.assertTrue(torch.allclose(1 - p[0], (-2 * z[0]).sigmoid()))
        rows = [dict(focal_sign=-1), dict(focal_sign=1)]
        mse = pair_mse(p, rows, [[(0, 1), (1, 0)]])
        self.assertAlmostEqual(mse.item(), float((p[0] + p[1]).detach().square().item()), places=6)
        mse.backward()
        self.assertTrue((z.grad > 0).all())
        z.grad = None
        pair_mse((2 * z).sigmoid(), rows, [[(None, 1), (1, 0)]]).backward()
        self.assertEqual(z.grad[0].item(), 0.0)
        self.assertGreater(z.grad[1].item(), 0.0)

    def test_sources(self):
        sources = [set(), set()]
        for seed in [1965000000, 1965100000, 1965200000]:
            jobs = configs(100, seed, 0.25)
            for a, b in zip(jobs[::2], jobs[1::2]):
                self.assertEqual(a["seed"], b["seed"])
                self.assertEqual(a["heroIds"][a["start"]], b["heroIds"][b["start"]])
                sources[int(source_fraction(a["seed"]) < 0.1)].add(a["seed"])
        self.assertTrue(all(sources) and sources[0].isdisjoint(sources[1]))

    def test_branch(self):
        target, gem = json.loads(subprocess.check_output(["node", ENTITY / "phase_branch_test.mjs"]))
        self.assertEqual(tuple(target), TARGET)
        self.assertEqual(set(gem), GEM)
        for hero in GEM:
            p = dict(
                hero=hero,
                stage="direction",
                directions=["refine", "purchase"],
                free=1,
                stones=dict(gem=0, crystal=5),
            )
            self.assertTrue(eligible(p, "zero"))
            self.assertFalse(eligible(p, "target"))


if __name__ == "__main__":
    unittest.main()

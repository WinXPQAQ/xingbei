import hashlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from rotation import EvaluationWindow, RotationQueue, retirement


class RotationTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.folder = self.root/'runs/a/a/a'
        self.folder.mkdir(parents=True)
        self.window = EvaluationWindow(self.folder, 'a', 288, 0)

    def evaluate(self, round_number, wins, completed=288):
        row = dict(hero='a', round=round_number, specialist=dict(wins=wins, completed=completed),
                   control=dict(completed=288), paired=dict(paired_completed=completed))
        checkpoint = self.folder/f'round-{round_number:06d}.pt'
        checkpoint.write_bytes(str(round_number).encode())
        Path(str(checkpoint)+'.json').write_text(json.dumps({'round':round_number}))
        (self.folder/f'evaluation-{round_number:06d}-288.json').write_text(json.dumps(row))
        self.window.observe(row)

    def test_strict_records_and_exact_deadline(self):
        self.assertFalse(self.window.due(0))
        self.assertTrue(self.window.due(1))
        self.evaluate(1, 150)
        self.assertFalse(self.window.due(10))
        self.assertTrue(self.window.due(11))
        self.evaluate(11, 151)
        self.evaluate(47, 151)
        self.assertEqual(self.window.deadline, 61)
        self.evaluate(57,150)
        self.assertFalse(self.window.due(60))
        self.assertTrue(self.window.due(61))
        self.assertFalse(self.window.finish_if_stalled(61))  # needs the deciding evaluation
        self.evaluate(61,152)
        self.assertFalse(self.window.finish_if_stalled(61))
        self.assertEqual(self.window.deadline,111)

    def test_incomplete_eval_or_interrupted_eval(self):
        self.evaluate(1, 150)
        self.evaluate(41, 149)
        restarted = EvaluationWindow(self.folder, 'a', 288, 0)
        self.assertTrue(restarted.due(51))
        self.assertFalse(restarted.finish_if_stalled(51))
        self.evaluate(51, 175, 287)
        self.assertFalse(self.window.finish_if_stalled(51))
        self.assertTrue(self.window.due(52))
        self.evaluate(52,150)
        self.assertTrue(self.window.finish_if_stalled(52))
        r=json.loads(retirement(self.folder,0).read_text())
        self.assertEqual((r['best_round'],r['wins'],r['retired_round']), (1,150,52))
        self.assertEqual(r['sha256'],hashlib.sha256(b'1').hexdigest())

    def test_persisted_fifo_handoff_and_return(self):
        initial=('a','b'); allowed=('a','b','c','d','paused')
        def reload_queue():
            return RotationQueue(self.root, initial, allowed, ('paused',))
        queue=reload_queue()
        self.evaluate(1,100)
        self.assertIsNone(queue.replace_if_retired('a'))
        self.evaluate(51,100)
        self.assertTrue(self.window.finish_if_stalled(51))
        self.assertTrue(EvaluationWindow(self.folder,'a',288,0).finish_if_stalled(51))
        self.assertEqual(queue.replace_if_retired('a'),'c')
        fresh=reload_queue()
        self.assertEqual(fresh.state,dict(active={'b':0,'c':0},waiting=['d','a']))
        # Retire c with d manually paused: the previous a rejoins from round 51.
        (self.root/'runs/d/d').mkdir(parents=True)
        (self.root/'runs/d/d/PAUSE').touch()
        m=retirement(self.root/'runs/c/c/c',0)
        m.parent.mkdir(parents=True)
        m.write_text(json.dumps(dict(hero='c',entry_round=0)))
        self.assertEqual(fresh.replace_if_retired('c'),'a')
        self.assertEqual(reload_queue().state['active']['a'],51)
        returning=EvaluationWindow(self.folder,'a',288,51)
        self.assertEqual(returning.deadline,101)
        self.assertFalse(returning.finish_if_stalled(51))

    def test_saved_queue_appends_newly_eligible_heroes(self):
        RotationQueue(self.root, ('a','b'), ('a','b','c'), ())
        queue = RotationQueue(self.root, ('a','b'), ('a','b','c','lawgiver'), ())
        self.assertEqual(queue.state, dict(active={'a':0,'b':0}, waiting=['c','lawgiver']))
        self.assertEqual(json.loads(queue.path.read_text()), queue.state)
        with self.assertRaises(ValueError):
            RotationQueue(self.root, ('a','b'), ('a','b','lawgiver'), ())

    def test_evaluation_window_ignores_stale_menu_versions(self):
        stale = dict(hero='a', round=10, menuVersion='hero-menus-v3.2',
                     specialist=dict(wins=220, completed=288),
                     control=dict(completed=288), paired=dict(paired_completed=288))
        (self.folder/'evaluation-000010-288.json').write_text(json.dumps(stale))
        fresh = dict(hero='a', round=11, menuVersion='hero-menus-v3.3',
                     specialist=dict(wins=140, completed=288),
                     control=dict(completed=288), paired=dict(paired_completed=288))
        (self.folder/'evaluation-000011-288.json').write_text(json.dumps(fresh))
        window = EvaluationWindow(self.folder, 'a', 288, 0, menu_version='hero-menus-v3.3')
        self.assertEqual(window.last, 11)
        self.assertEqual(window.best, dict(round=11, wins=140))


if __name__ == '__main__':
    unittest.main()

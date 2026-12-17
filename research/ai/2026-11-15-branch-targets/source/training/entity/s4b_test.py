import unittest
from s4b_gate import activity, awake
from model import TACTICAL_V38_SYMBOLS


def panel(n, games=120, stones=3):
    return dict(completed=games, truncated=0, refine=dict(total_refine=stones,total_turns=1000),
                by_hero={i:dict(refine=1,refine_actions=1) for i in range(n)})


class Gate(unittest.TestCase):
    def test_entity(self):
        self.assertEqual(tuple(TACTICAL_V38_SYMBOLS[:2]), ('number:enemySynthThreat','number:actsBeforeNextAlly'))
        f = {s+'_'+k:dict(rows=[1.]*n) for s in ('actor','critic') for k,n in [('v38',6),('v41',8)]}
        f['critic_v38']['rows'][2:] = [0]*4
        f['critic_v41']['rows'] = [0]*8
        self.assertTrue(awake(f))
        for k,n in [('actor_v38',6),('actor_v41',8),('critic_v38',2)]:
            for i in range(n):
                for x in (0,float('nan'),float('inf')):
                    f[k]['rows'][i] = x
                    self.assertFalse(awake(f))
                f[k]['rows'][i] = 1

    def test_dev(self):
        self.assertTrue(activity(panel(2),panel(5))['passed'])
        self.assertFalse(activity(panel(4),panel(4))['passed'])
        self.assertFalse(activity(panel(5,stones=2),panel(5))['passed'])

    def test_confirm(self):
        self.assertTrue(activity(panel(7,800))['passed'])
        self.assertFalse(activity(panel(6,800))['passed'])
        self.assertFalse(activity(panel(7,800,2))['passed'])
        with self.assertRaises(ValueError):
            activity(panel(7))

    def test_binary_probe_detail(self):
        import json
        from s4_probes import encode_binary
        payload = bytes(range(256))
        saved = json.loads(json.dumps({'detail': payload}, default=encode_binary))
        self.assertEqual(bytes.fromhex(saved['detail']['bytes_hex']), payload)

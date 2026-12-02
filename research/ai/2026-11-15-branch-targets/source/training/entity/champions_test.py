import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from champions import ChampionPool


class ChampionTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.pool = ChampionPool(self.root/'pool')
        self.weights = self.root/'a.pt'
        self.weights.write_bytes(b'a')
        shared = self.root/'shared.pt'
        shared.write_bytes(b'shared')
        self.shared = self.pool.descriptor(shared,round=8)
        self.pool.publish(self.shared, {'a':(self.weights,1,150,288)})

    def test_only_full_strict_win_records_promote(self):
        old = json.loads(self.pool.index.read_text())
        for score in (149,150):
            self.assertEqual(self.pool.publish(None, {'a':(self.weights,3,score,288)}),old)
        with self.assertRaises(ValueError):
            self.pool.publish(None, {'a':(self.weights,3,153,287)})
        self.assertEqual(self.pool.publish(None, {'a':(self.weights,3,151,288)})['heroes']['a']['round'],3)
        # Scores from an older menu version cannot block a promotion evaluated
        # under a newer menu version, even with fewer raw wins.
        old_ver = self.pool.publish(None, {'a':(self.weights,4,220,288)}, menu_version='hero-menus-v3.2')
        self.assertEqual(old_ver['heroes']['a']['menuVersion'], 'hero-menus-v3.2')
        new_ver = self.pool.publish(None, {'a':(self.weights,5,140,288)}, menu_version='hero-menus-v3.3')
        self.assertEqual(new_ver['heroes']['a']['round'], 5)
        self.assertEqual(new_ver['heroes']['a']['menuVersion'], 'hero-menus-v3.3')

    def test_pinned_six_seats_and_shared_fallback(self):
        with patch.object(self.pool,'weights',side_effect=lambda r,hero=None:r['path']):
            configs=[dict(heroIds=list('abcdef'),focusSeat=i) for i in [2]]
            old,actor,opponents=self.pool.pin(configs,'c')
            self.assertEqual(actor,'shared.pt')
            self.assertEqual(opponents, {'shared':'shared.pt','a':'a.pt'})
            self.assertEqual(configs[0]['seatPolicies'], ['model:a','model:shared','model','model:shared','model:shared','model:shared'])
            self.pool.publish(None, {'b':(self.weights,5,160,288)})
            self.assertNotIn('b', old['heroes'])
            self.assertEqual(json.loads((self.pool.directory/'snapshots'/(old['id']+'.json')).read_text()),old)
            self.assertEqual(self.pool.pin(configs,'c')[2]['b'],'a.pt')

    def test_cardinal_and_lawgiver_are_separate_specialists(self):
        self.pool.publish(None, {'cardinal':(self.weights,2,149,288)})
        with patch.object(self.pool, 'weights', side_effect=lambda r,hero=None: hero or 'initial'):
            configs = [dict(heroIds=['a','cardinal','b','c','d','e'], focusSeat=0)]
            _,_,routes = self.pool.pin(configs, 'a')
            self.assertEqual(configs[0]['seatPolicies'][1], 'model:cardinal')
            self.assertEqual(configs[0]['transformPolicies'], {'cardinal':'model:cardinal','lawgiver':'model:shared'})
            self.assertEqual(routes['cardinal'], 'cardinal')
            # Lawgiver trains from a Cardinal seat; the Cardinal form keeps its champion.
            configs = [dict(heroIds=['cardinal','a','b','c','d','e'], focusSeat=0, focusForm='lawgiver')]
            self.pool.pin(configs, 'lawgiver')
            self.assertEqual(configs[0]['seatPolicies'][0], 'model')
            self.assertEqual(configs[0]['transformPolicies']['cardinal'], 'model:cardinal')
            for bad in (dict(heroIds=['cardinal','a','b','c','d','e'], focusSeat=0),
                        dict(heroIds=['lawgiver','a','b','c','d','e'], focusSeat=0)):
                with self.assertRaises(ValueError):
                    self.pool.pin([bad], 'lawgiver')

    def test_sword_oath_pins_the_wind_swordmaster_champion_for_any_seat(self):
        self.pool.publish(None, {'windSwordmaster':(self.weights,8,151,288)})
        with patch.object(self.pool, 'weights', side_effect=lambda r,hero=None: hero or 'initial'):
            for focal,seat in [('swordChild',0),('a',1)]:
                configs = [dict(heroIds=['swordChild','a','b','c','d','e'],focusSeat=seat)]
                _,_,routes = self.pool.pin(configs, focal)
                self.assertEqual(configs[0]['transformPolicies'], {'windSwordmaster':'model:windSwordmaster'})
                self.assertEqual(routes['windSwordmaster'], 'windSwordmaster')

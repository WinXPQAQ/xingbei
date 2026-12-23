import json
import subprocess
import unittest

from s5_config import TARGET, intervene
from s5_r1 import HEROES, configs


class R17(unittest.TestCase):
    def test_schedule(self):
        jobs = [configs('G', n) for n in range(21,31)]
        self.assertEqual([sum(j['s5']['warm'] for j in batch) for batch in jobs],
                         [51,51,52,51,51,0,0,0,0,0])
        self.assertEqual([j['seed'] for batch in jobs for j in batch], list(range(1800005120,1800007680)))
        self.assertFalse(any(j['s5']['epsilon'] for batch in jobs for j in batch))

    def test_requests(self):
        cases = [
            dict(type='action',stage='direction'),
            dict(type='playerChoice',skillId='swordQiSlash'),
            dict(type='skillChoice',skillId='unyielding'),
            dict(type='numberChoice',skillId='hopeFugue'),
            *[dict(type=k+'Choice') for k in ('card','effect','energy','binding')],
            dict(type='action',intent='heroSkill'), dict(type='action',intent='activate'),
            dict(type='action',prefix=dict(type='skill',skillId='hopeFugue')),
            dict(type='action',skillId='hopeFugue')]
        positive = len(cases)
        cases += [dict(type='action',prefix=dict(type='play',index=1)),
                  dict(type='action',stage='fees',prefix=dict(type='refine')),
                  *[dict(type=k,skillId='unyielding') for k in ('response','healing','overflow','weakness')]]
        script = """import {exemptRequest} from '../driver.mjs';
        console.log(JSON.stringify(JSON.parse(process.argv[1]).map(exemptRequest)))"""
        flags = json.loads(subprocess.check_output(['node','--input-type=module','-e',script,json.dumps(cases)]))
        self.assertEqual(len(set(HEROES)-set(TARGET)),56)
        for h in HEROES:
            for i,flag in enumerate(flags):
                d = {}
                intervene(d,dict(hero=h,klCandidate=flag,direction=i==0,root=-1,fees=[]),None,0,None)
                self.assertEqual(bool(d.get('kl_exempt')),h in TARGET and i<positive,(h,i))
                self.assertEqual(bool(d.get('focus_direction')),h in TARGET and i==0)

    def test_override(self):
        import torch
        from reinforce import anchor_kl
        rows = [dict(kl_exempt=True),dict(focus_direction=True),
                dict(kl_exempt=True,bad_refine_index=1)]
        lp = torch.tensor([[.2,.8]]*3).log()
        _,mask = anchor_kl(lp,lp,torch.ones_like(lp,dtype=torch.bool),rows)
        self.assertEqual(mask.tolist(),[False,True,True])

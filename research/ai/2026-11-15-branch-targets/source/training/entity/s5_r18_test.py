from collections import Counter
import math
import unittest
import torch
from reinforce import bad_refine_loss, saturated_skill_loss, sample_bad
from s5_r1 import configs, schedule, P_WAKE


class R18(unittest.TestCase):
    def test_bad(self):
        p = torch.tensor([.01,.02,.021,.9])
        logits = torch.stack([p,1-p],1).log().requires_grad_()
        rows = [dict(bad_refine_index=0)]*3 + [{}]
        loss, hits = bad_refine_loss(logits, rows, count=True)
        self.assertEqual(hits,1)
        self.assertAlmostEqual(loss.item(),-math.log(.979)/4)
        loss.backward()
        self.assertEqual(logits.grad[[0,1,3]].count_nonzero(),0)
        self.assertGreater(logits.grad[2,0],0)
        self.assertEqual(len(sample_bad(list(range(20)))),4)

    def test_sat(self):
        skill = dict(kl_exempt=True,observation=dict(wire=True,decision_type='skillChoice'))
        rows = [skill]*4 + [dict(skill,kl_exempt=False),dict(skill,bad_refine_index=0),
                           dict(skill,observation=dict(wire=True,decision_type='playerChoice'))]
        p = torch.tensor([.84,.85,.86,.99,.99,.99,.99])
        logits = torch.stack([p,1-p,torch.ones_like(p)],1).log().requires_grad_()
        valid = torch.tensor([[True,True,False]]*7)
        valid[3,1] = False
        loss,hits = saturated_skill_loss(logits,valid,rows)
        self.assertEqual(hits,1)
        self.assertAlmostEqual(loss.item(),-math.log(.86*.14)/14)
        loss.backward()
        self.assertEqual(logits.grad.count_nonzero(),2)
        self.assertGreater(logits.grad[2,0],0)
        self.assertLess(logits.grad[2,1],0)

    def test_phases(self):
        self.assertEqual(P_WAKE,.16)
        jobs = []
        for n in range(1,16):
            s = schedule(n)
            batch = configs('J',n)
            jobs.extend(batch)
            self.assertEqual(len(batch),256)
            self.assertEqual(s['new_vocab_start'],3334)
            self.assertEqual(s['new_vocab_lr_mult'],100 if n<=5 else 1)
            self.assertEqual(s['sat_weight'],.5 if n<=10 else 0)
            self.assertEqual(s['sil_weight'],2 if n<=10 else 0)
            self.assertEqual(s['style'],'refine_ult' if n<=10 else 'win')
            self.assertEqual(s['style_weight'],[.1,.05,0][(n-1)//5])
            self.assertEqual(s['bc_kl_weight'],.03)
            self.assertEqual(s['replay_kl_weight'],.03)
            self.assertEqual((s['skill_kl_mult'],s['ordinary_kl_mult'],s['bad_refine_weight']),(2,1,10))
            self.assertAlmostEqual(batch[0]['s5']['epsilon'],min(.15,max(0,(11-n)*.03)))
        self.assertEqual([j['seed'] for j in jobs],list(range(1800000000,1800003840)))
        self.assertEqual([sum(j['s5']['warm'] for j in jobs[i:i+1280]) for i in range(0,3840,1280)],[384,320,0])
        for i in range(0,len(jobs),10):
            self.assertEqual(Counter(j['opponent'] for j in jobs[i:i+10]),
                             {'model:v39':4,'self':5,'handwritten-v3':1})

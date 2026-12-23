import random
import unittest
from s5_r1 import configs, ENERGY
from s5_config import intervene, GEM
from learning import style_score, training_samples


class R1(unittest.TestCase):
    def test_panel(self):
        arms = {a:[j for n in range(1,21) for j in configs(a,n)] for a in 'GH'}
        for a,jobs in arms.items():
            self.assertEqual(sum(j['s5']['warm'] for j in jobs),1536)
            self.assertEqual([j['s5']['epsilon'] for j in jobs[::256]], [.15]*12+[i*.01875 for i in reversed(range(8))])
            self.assertEqual(sum(j['opponent']=='self' for j in jobs),1707)
            self.assertTrue(all(len(set(j['heroIds']))==6 for j in jobs))
            self.assertEqual([(j['seed'],j['heroIds'],j['seatPolicies']) for j in jobs],
                             [(j['seed'],j['heroIds'],j['seatPolicies']) for j in arms['G']])
        self.assertEqual({k for k,v in ENERGY.items() if v=='gem'},GEM.intersection(ENERGY)|{'prayer','brave','magicArcher'})
        self.assertEqual(len(GEM),15)

    def test_probe(self):
        rng = random.Random(5)
        d = dict(seat=0,choice=0)
        m = dict(hero='swordWitch',klCandidate=True,direction=True,root=-1,ordinal=1)
        intervene(d,m,rng,1,None)
        self.assertEqual(d,dict(seat=0,choice=0,focus_direction=True,kl_exempt=True,bad_refine_index=-1))
        awake = dict(d,p_old_refine=.20)
        intervene(awake,dict(m,root=3),rng,1,None)
        self.assertTrue(awake['skipped_awake'])
        self.assertEqual(awake['choice'],0)
        d['p_old_refine'] = .199
        intervene(d,dict(m,root=3),rng,1,None)
        self.assertTrue(d['probed_refine'])
        fee = dict(seat=0)
        intervene(fee,dict(m,klCandidate=False,direction=False,fees=[2]),rng,1,d)
        self.assertEqual((d['choice'],fee['choice'],fee['refine_index']),(3,2,1))

    def test_no_gem_penalty(self):
        for choice in (0,1):
            d = dict(choice=choice,seat=0,old_value=0.,learning={'requestId':1})
            intervene(d,dict(hero='sage',direction=True,gemOnlyNoGem=True,refineIndex=1),None,0,None)
            self.assertTrue(d['gem_only_no_gem'])
            result = dict(terminated=True,truncated=False,rewards={'0':1},trajectory=[d])
            self.assertEqual(training_samples([result],method='gae')[0]['advantage'],1-.25*choice)

    def test_credit(self):
        b = dict(hero='prayer',refinedStones=4,refinedStonesConverted=2,convertedByAction=[0,2],convertedGem=0)
        r = dict(terminated=True,truncated=False,rewards={'0':1},heroBehavior={'0':b},
                 trajectory=[dict(seat=0,old_value=0,focus_direction=True,probed_refine=True,refine_index=i) for i in [0,1]])
        r['trajectory'].append(dict(r['trajectory'][1],focus_direction=False))
        self.assertEqual([x['sil'] for x in training_samples([r])],[False,True,False])
        self.assertEqual(style_score(r,0,'refine_ult'),1)
        r['rewards']['0']=-1
        self.assertFalse(any(x['sil'] for x in training_samples([r])))
        self.assertEqual(style_score(r,0,'refine_ult'),.2)
        b['hero']='sage'
        self.assertEqual(style_score(r,0,'refine_ult'),-1.)
        b['refinedStones']=0
        self.assertEqual(style_score(r,0,'refine_ult'),0)

    def test_crn(self):
        from s5_ult_cf_eval import branches, score
        point = dict(seat=1,hero='swordChild',offset=0,skill='swordAfterimage')
        jobs = branches(0, (dict(seed=123,candidateTeam='red'),point,[dict(type='skillChoice',index=0)]))
        self.assertEqual(len({j['resample']['seed'] for j in jobs}),16)
        for a,b in zip(jobs[::2],jobs[1::2]):
            self.assertEqual(a['resample'],b['resample'])
            self.assertEqual(b['forced'][0]['index'],1)
        pair = [dict(terminated=True,forcedUsed=1,paidChoices=[point],winner='red'),
                dict(terminated=True,forcedUsed=1,paidChoices=[],winner='blue')]
        self.assertEqual(score(point,jobs,pair*16)['gain'],1.)
        self.assertEqual(score(point,jobs,[pair[1]]*32)['valid'],0)

    def test_no_eval_interventions(self):
        from s5_r1_eval import jobs_for
        for j in jobs_for('model:v39',200):
            self.assertNotIn('s5',j)
            self.assertTrue(1959000000<=j['seed']<1959001000)

    def test_ppo_mask_and_focus_exemption(self):
        import torch
        from v39_test import make_v34_obs
        from model import EntityPolicy, Vocabulary
        from prepared import PreparedObservations
        from reinforce import update, make_optimizers
        obs = [make_v34_obs('bloodWitch') for _ in range(4)]
        vocab = Vocabulary.fit(obs)
        def net():
            return EntityPolicy(len(vocab.symbols),width=32,layers=1,heads=4,v34=True,v36_ctde=True)
        m,anchor = net(),net().eval()
        opt = make_optimizers(m,actor_lr=1e-3,critic_lr=1e-3)
        for group in opt["actor"].param_groups:
            group["weight_decay"] = 0.  # Isolate policy gradients from AdamW decay.
        rows = [dict(observation=o,choice=0,old_log_prob=-1000.,old_value=0.,advantage=1.,
                     terminal_return=1.,potential=0.,source_seed=i,game_id=i,seat=0,root_id=str(i),
                     probed_refine=True,focus_direction=True,kl_exempt=True,bad_refine_index=-1,**{'return':1.}) for i,o in enumerate(obs)]
        def step(**kwargs):
            return update(m,vocab,opt,rows,batch_size=4,epochs=1,device='cpu',critic_mode='grouped',
                          critic_updates=1,critic_loss='mse',bc_anchor=anchor,bc_kl_weight=.015,
                          replay_prepared=PreparedObservations(obs,vocab),replay_rows=rows,replay_kl_weight=.015,**kwargs)
        before = [p.detach().clone() for p in m.actor.parameters()]
        metrics = step()
        self.assertEqual([metrics[k] for k in ['bc_kl_batches','replay_kl_batches','approx_kl']],[0,0,0])
        self.assertTrue(all(torch.equal(p,q) for p,q in zip(before,m.actor.parameters())))
        rows[0]['sil'] = True
        self.assertEqual(step()['sil_active'],0)
        self.assertTrue(all(torch.equal(p,q) for p,q in zip(before,m.actor.parameters())))

        # Freeze the policy to compare identical bad roots under both KL multipliers.
        for group in opt['actor'].param_groups:
            group['lr'] = 0.
        rows[0]['bad_refine_index'] = 1
        one = step(bad_refine_weight=10.)
        four = step(bad_refine_weight=10.,skill_kl_mult=4.)
        for key in ('bc_kl','replay_kl'):
            self.assertGreater(one[key],0.)
            self.assertAlmostEqual(four[key],4*one[key],places=5)

    def test_gated_loss(self):
        import torch
        from reinforce import gated_sil
        rows = [dict(sil=True,focus_direction=i!=3) for i in range(5)]
        lp = torch.tensor([.01,.21,.01,.01,.04]).log().requires_grad_()
        loss,n = gated_sil(lp,torch.tensor([3.,1.,-1.,1.,.5]),rows)
        self.assertEqual(n,2)
        loss.backward()
        torch.testing.assert_close(lp.grad,torch.tensor([-.4,0.,0.,0.,-.1]))

    def test_gate_counts_each_hero(self):
        from s5_r15_select import assess
        rows = [dict(name=f'extra-{h}-0g5c-{n}',suite='extra',fast='attack')
                for h in ('sage','berserker','magicalGirl') for n in range(4)]
        p = dict(rows=rows,zero5=1,deep_end=4)
        v = dict(win_rate=.48,target=dict(active=13,rate=.03,conv=.65),non_target=dict(rate=.05))
        report = dict(probes=p,v39=v,hw=dict(win_rate=.75))
        rows[0]['fast']='refine'
        self.assertTrue(all(assess(report)['gates'].values()))
        rows[0]['fast'],rows[4]['fast']='attack','refine'
        self.assertFalse(assess(report)['gates']['zero5'])

    def test_active_cf_skips_paid_runner_up_and_caps_each_hero(self):
        from s5_ult_cf_eval import branches, select_points
        point = dict(seat=0,hero='magicArcher',offset=0,skill='magicEye',direction='activate')
        prefix = [dict(type='action',stage='direction',index=0)]
        options = [(1,dict(direction='activate',skillId='charge')),(2,dict(direction='attack'))]
        def run(jobs):
            self.assertEqual(jobs[0]['forced'][0]['index'],1)
            return [dict(forcedUsed=1,terminated=True,truncated=False,paidChoices=[dict(point,skill='charge')])]
        samples = [(dict(seed=1),point,prefix,options)]*7
        selected = select_points(samples,run)
        self.assertEqual(len(selected),5)
        self.assertEqual(branches(0,selected[0])[1]['forced'][0]['index'],2)

    def test_clean_anchor_and_suppression(self):
        import math
        import torch
        from reinforce import anchor_kl, bad_refine_loss
        rows = [dict(focus_direction=True,kl_exempt=True,bad_refine_index=1,choice=0),{},dict(bad_refine_index=0)]
        valid = torch.tensor([[True,True,True],[True,True,False],[True,False,False]])
        lp = torch.tensor([[.1,.6,.3],[.4,.6,0],[1.,0,0]]).log().requires_grad_()
        kl,keep = anchor_kl(lp.detach(),lp.log_softmax(-1),valid,rows)
        self.assertEqual(keep.tolist(),[True,True,False])
        torch.testing.assert_close(kl,torch.tensor([-math.log(.4),0.,0.]))
        kl.sum().backward()
        torch.testing.assert_close(lp.grad[0],torch.tensor([-.15,.6,-.45]))
        loss = bad_refine_loss(lp[:2],rows[:2])
        self.assertAlmostEqual(loss.item(),-math.log(.4)/2,places=6)
        self.assertTrue(torch.isfinite(bad_refine_loss(lp,rows)))

    def test_resume_round_and_arm(self):
        import tempfile
        import torch
        from types import SimpleNamespace
        from pathlib import Path
        from model import EntityPolicy, Vocabulary
        from s5_r1 import load_segment
        vocab = Vocabulary()
        model = EntityPolicy(len(vocab.symbols),width=32,layers=1,heads=4,v34=True,v36_ctde=True)
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp)/'G.pt'
            torch.save(dict(model.checkpoint(vocab),arm='G',round=5),path)
            args = SimpleNamespace(resume=path,arm='G',start_round=6)
            restored,_ = load_segment(args,None,vocab)
            torch.testing.assert_close(model.state_dict(),restored.state_dict())
            for args.arm,args.start_round in [('H',6),('G',5),('G',7)]:
                with self.assertRaises(ValueError):
                    load_segment(args,None,vocab)

class SegmentB(unittest.TestCase):
    def test_vocab_step(self):
        import torch
        from types import SimpleNamespace
        from reinforce import actor_step
        for mult in (1.,100.):
            layer = torch.nn.Embedding(4,2)
            layer.weight.detach().zero_()
            layer.weight.grad = torch.tensor([[3.,4.],[3.,4.],[.03,.04],[3.,4.]])
            opt = torch.optim.SGD(layer.parameters(),lr=1.)
            model = SimpleNamespace(actor=SimpleNamespace(features=layer))
            actor_step(opt,model,2,mult,14.)
            torch.testing.assert_close(layer.weight.norm(dim=1),
                                       torch.tensor([5.,5.,.05*mult,min(14.,5.*mult)]))

    def test_replay_bad_and_skill(self):
        import torch
        from reinforce import sample_bad, skill_roots
        for n in (0,2,4,8):
            sample = sample_bad(list(range(n)))
            self.assertEqual(len(set(sample)),min(4,n))
        family = torch.tensor([[0,2],[3,0],[0,4],[1,5],[0,2]])
        valid = torch.ones_like(family,dtype=torch.bool)
        valid[-1,-1] = False
        self.assertEqual(skill_roots(dict(v3_action_family=family),valid).tolist(),
                         [True,True,True,False,False])

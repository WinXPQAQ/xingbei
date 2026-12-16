import json
import sys
import threading
import unittest
from pathlib import Path
from http.server import ThreadingHTTPServer
from urllib.request import Request, urlopen
import torch
from pool import evaluation_choices
from search_v36 import select_search_choice
from s1b_ppo import select
sys.path.insert(0,str(Path(__file__).resolve().parents[6]/'xingbei-cli/tools'))
import serve_v36_local as srv


def entry(stage, index):
    return dict(playerId=0,type='action',stage=stage,index=index)


path = [entry('direction',0),entry('card',2),entry('targets',1)]


def context(n):
    return dict(snapshot={'turn':1},startConfig={'seed':123},canSearch=True,
                seat=0,prefix=path[:n],requestType='action',stage=path[n]['stage'])


def plan():
    return dict(path=path,next=1,turn=srv.turn_key(context(0)),mode='deep')


class Escape(unittest.TestCase):
    def test_dominance(self):
        g = dict.fromkeys(range(16),-1.)
        a = dict(g)
        def choice():
            return select_search_choice([0,1],0,{0:g,1:a},margin=.06)[0]
        for a[0], expected in [(-.6535,1),(-.8,1),(-.801,0)]:
            self.assertEqual(choice(),expected)
        a[0] = -.65
        g[1] = -.99
        self.assertEqual(choice(),0)
        a[1] = g[1] = -.94
        self.assertEqual(choice(),0)
        a[1] = g[1] = -1.
        del a[2]
        self.assertEqual(choice(),0)

    def test_three_cards(self):
        paths = srv.card_branches(0,'card',[2,1,3,0],path[:1])
        self.assertEqual([p[-1]['index'] for p in paths],[2,1,3])
        self.assertEqual(len({str(p+[entry('targets',t)]) for p in paths for t in range(3)}),9)

    def test_prefix(self):
        for changes in [dict(snapshot={}),dict(stage='targets'),dict(prefix=[]),
                        dict(prefix=[entry('direction',1)]),dict(seat=1),dict(canSearch=False)]:
            self.assertIsNone(srv.follow_commitment(plan(),dict(context(1),**changes),0,3,'deep'))
        for n,m in [(2,'deep'),(3,'fast')]:
            self.assertIsNone(srv.follow_commitment(plan(),context(1),0,n,m))
        singleton = dict(plan(),next=2)
        self.assertEqual(srv.follow_commitment(singleton,context(2),0,3,'deep')['choice'],1)

    def test_seeded_batch(self):
        x = torch.tensor([[.1,.4,-torch.inf],[.8,.1,.5]])
        for _ in range(10):
            self.assertEqual(evaluation_choices(x,1,[.95,.05]),[1,0])
            self.assertEqual(evaluation_choices(x.flip(0),1,[.05,.95]),[0,1])

    def test_http(self):
        class Engine:
            def choose(self,*args,**kw):
                return dict(choice=0,_plan=plan())
            def health(self):
                return dict(protocol='p',architecture='a',checkpointSha256='s',label='l')
            def validate_observation(self,obs):
                pass
        obs = dict(candidates=[1,2,3],v3=dict(hero='x',ordinary=[True]*3,roster=['x']*6,
                   teams=[0,1]*3,actionFamily=[1]*3))
        with ThreadingHTTPServer(('127.0.0.1',0),srv.create_handler(Engine())) as server:
            thread = threading.Thread(target=server.serve_forever,daemon=True)
            thread.start()
            def request(n,session='a',seq=None):
                payload = dict(session=session*20,seat=0,sequence=n if seq is None else seq,
                    observation=obs,searchContext=context(n),searchMode='deep')
                req = Request('http://127.0.0.1:%d/choose'%server.server_port,
                    data=json.dumps(payload).encode(),headers={'Content-Type':'application/json'})
                with urlopen(req,timeout=3) as response:
                    data=json.load(response)
                    self.assertNotIn('_plan',data)
                    return data['choice']
            try:
                self.assertEqual([request(0),request(1,'b',0),request(1),request(1),request(2)],[0,0,2,2,1])
            finally:
                server.shutdown()
                thread.join()

    def test_selection(self):
        def score(x):
            return dict(val_expected_regret=x,val_net_q_gain=-x,val_soft_q_kl=x)
        arms = dict(M0=score(3),M1a=score(2),M1b=score(1))
        self.assertEqual(select(arms),['M0','M1b','M1a'])
        arms['M1a']=score(4)
        self.assertEqual(select(arms),['M0','M1b'])

    def test_non_greedy_card_target_end_to_end(self):
        from types import SimpleNamespace
        from collections import Counter
        seen=set()
        def simulate(job):
            fp=job['forced']
            result=dict(forcedUsed=len(fp))
            if 'branch' in job:
                record=dict(seat=0,requestType='action',stage='card' if len(fp)==1 else 'targets')
                return dict(result,branchInfo=dict(status='node'),choices=fp,
                            recorded=[dict(record=record,search=dict(candIndices=[0,1,2,3]))])
            if len(fp)==3:
                seen.add(tuple(t['index'] for t in fp[1:]))
            return dict(result,terminated=True,rewards={'0':1. if fp==path else -1.})
        runtime=SimpleNamespace(run=lambda m,v,jobs,**kw:dict(results=list(map(simulate,jobs))))
        model=SimpleNamespace(policy_and_belief_logits=lambda b:(torch.tensor([[0.,2.]]),None))
        engine=SimpleNamespace(collate=lambda *a:None,stats=Counter(),vocabulary=None,
            device='cpu',model=model,revision='test',workers=2,batch_wait_ms=0,_runtime=runtime,
            select_search_choice=select_search_choice)
        ctx=context(0)
        ctx['snapshot']=dict(players=[dict(team='red')],teams=dict(red=dict(morale=1)))
        ctx['startConfig']['heroIds']=['h']*6
        for _ in range(2):
            d=srv.V36SearchEngine._choose_on_worker(engine,0,dict(candidates=[0,1]),
                                                     ctx,'deep',srv.SEARCH_PRESETS['deep'])
            self.assertTrue(d['twoPlyEscape'])
            self.assertEqual(d['_plan']['path'],path)
            self.assertEqual(len(seen),9)
            for n in (1,2):
                d=srv.follow_commitment(d['_plan'],dict(ctx,prefix=path[:n],stage=path[n]['stage']),0,4,'deep')
                self.assertEqual(d['choice'],path[n]['index'])
            self.assertIsNone(d['_plan'])

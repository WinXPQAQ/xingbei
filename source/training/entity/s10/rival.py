from collections import Counter
from pathlib import Path
import torch
import serve_v36_local as srv


class Rival:
    def __init__(self,paths,device='cuda',workers=4):
        self.style='burst' if 'M' in paths else 'balanced'
        self.engine=e=srv.V36SearchEngine(paths['V'],Path(__file__).resolve().parents[3],
            burst_checkpoint=paths.get('M'),mode='deep',device=device,workers=workers,threads=1)
        for net,_,_ in e.styles.values():
            assert all(p.dtype==torch.float32 for p in net.parameters())
        self.symbols=e.styles[self.style][1].symbols
        run=e._runtime.run
        def replay(model,vocab,jobs,**kw):
            for j in jobs:
                j['prefixPlainSeats']=[i for i,p in enumerate(j['startState']['players']) if p['team']==self.team]
            return run(model,vocab,jobs,**kw)
        e._runtime.run=replay

    def reset(self,team):
        self.team=team
        self.plan=None
        self.routes=Counter()
        self.before=Counter(self.engine.stats)
        self.engine._seed_counter=0

    def choose(self,ctx,obs):
        seat=ctx['seat']
        assert ctx['snapshot']['players'][seat]['team']!=self.team
        d=srv.follow_commitment(self.plan,ctx,seat,len(obs['candidates']),'deep')
        if d is None:
            d=self.engine.choose(seat,obs,ctx,'deep',self.style)
            assert d['aiStyle']==self.style
            if d['searched']:
                self.routes[d['route']]+=1
        self.plan=d.get('_plan')
        return int(d['choice'])

    def finish(self,r):
        diff=Counter(self.engine.stats)-self.before
        bad={k:diff[k] for k in ('fallbacks','invalid_rollouts','macroFallbacks','twoPlyEscapeSkipped','survivalProbeSkipped')}
        if any(bad.values()) or r['macros']['fallback']:
            raise RuntimeError(str(bad))
        r.update(routes=self.routes,opponentStats=diff,faults=bad)

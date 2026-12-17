"""Independent non-blind replication, frozen B20."""
import s2_run as p
from s4b_gate import activity
D = p.OUT.parent/'s4d'
B20 = D.parent/'s4b/s4b-r20.pt'
SEED = 1955000000

if __name__ == '__main__':
    assert p.sha256_file(B20)=='a3ecd89a9e622f715929d467b6c1af0c5ad020fd12ea25a6996b853ebe23ab7b'
    p.D=D
    common=[p.g09,p.g07,'handwritten-v3']
    r=p.evaluate('r20',B20,[p.inc,p.K[2],*common],SEED)
    b=p.evaluate('v39',p.inc,common,SEED)
    assert all(v['completed']==800 and not v['truncated'] for x in (r,b) for v in x['opponents'].values())
    ev=p.eval_against_panel(B20,p.inc,p.g09,p.g07,seed_base=SEED,pairs=400,
        out_json=D/'r20.json',base_json=D/'v39.json',workers=96,device='cuda',confirm=True)
    p.write_json_atomic(D/'independent.json',dict(ev,composite=p.composite_gain(ev),
        decision=p.decide_v40_promotion(ev),activity=activity(r['opponents']['handwritten-v3'])))

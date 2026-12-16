import sys, json, subprocess
from scripts.s0_run import inc,g09,g07,models
from s1_critic import BASE,OUT,sha256_file,write_json_atomic
from run_v40_ladder import eval_against_panel, composite_gain,decide_v40_promotion,export_weights_only
D=OUT.parent/'s2'
D.mkdir(exist_ok=True)
K=[OUT/(name+'-kd.pt') for name in ('M0','M1a','M1b')]
panel=[inc,BASE,g09,g07,'handwritten-v3']

def evaluate(name,pt,opps,seed):
    dst=D/(name+'.json')
    if not dst.exists():
        subprocess.run([sys.executable,'-u','eval_health.py','--candidate',f'unified:{pt}',
            '--opponents',*[f'unified:{p}' if p!='handwritten-v3' else p for p in opps],
            '--pairs','400','--seed-base',str(seed),'--workers','96','--device','cuda',
            '--output',str(dst),'--markdown',str(dst.with_suffix('.md'))],check=True)
    r=json.loads(dst.read_text())
    assert r['candidate']['sha256']==sha256_file(pt) and r['seed_base']==seed and r['pairs']==400
    return r

def kd():
    for p in K:
        assert sha256_file(p)==json.loads(p.with_suffix('.json').read_text())['sha']
    seed=1950000000
    m=evaluate('M0kd',K[0],panel+[K[2]],seed)
    evaluate('M1akd',K[1],[K[0]],seed)
    b=json.loads((OUT/'M1b-confirm.json').read_text())
    assert b['candidate']['sha256']==sha256_file(K[2]) and b['seed_base']==seed
    # Direct rematch also avoids rounding/inverting paired outcomes.
    b['opponents']={k:v for k,v in b['opponents'].items() if 'M0#' not in k}
    b['opponents'].update(evaluate('reverse',K[2],[K[0]],seed)['opponents'])
    write_json_atomic(D/'M1bkd.json',b)
    for cand,ref,report,base in [(K[0],inc,D/'M0kd.json',OUT/'baseline.json'),(K[2],K[0],D/'M1bkd.json',D/'M0kd.json')]:
        ev=eval_against_panel(cand,ref,g09,g07,seed_base=seed,pairs=400,out_json=report,base_json=base,workers=96,device='cuda',confirm=True)
        assert ev['truncated']==0
        write_json_atomic(D/(cand.stem+'-gate.json'),dict(ev,comp=composite_gain(ev),gate=decide_v40_promotion(ev)))

if __name__=='__main__':
    kd()

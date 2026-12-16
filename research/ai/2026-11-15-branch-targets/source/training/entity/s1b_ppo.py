"""Stage two and non-blind paired Confirm. Run only under the traffic guard."""
import json
import subprocess
import sys
from run_v40_ladder import (eval_against_panel, composite_gain, decide_v40_promotion,
                            sha256_file, write_json_atomic, export_weights_only)
from scripts.s0_run import inc, teacher, g09, g07, models
from s1_critic import BASE, OUT


def select(arms):
    def score(name):
        a = arms[name]
        return a['val_expected_regret'], -a['val_net_q_gain'], a['val_soft_q_kl']
    ranked = sorted(['M1a','M1b'], key=score)
    clear = [n for n in ranked if all(x < y for x,y in zip(score(n),score('M0')))]
    return ['M0'] + (clear or ranked[:1])


def train(name):
    src = OUT / (name+'-kd.pt')
    directory = OUT.parent / ('ppo-'+name)
    dst = OUT / (name+'.pt')
    cmd = [sys.executable, '-u', 'run-v33.py', str(directory), '--initial', str(src),
           *"""--mode main --revision s1b --games 256 --workers 96 --batch 256 --epochs 2
           --total-rounds 10 --eval-every 10 --eval-pairs 60 --device cuda
           --actor-lr 1e-5 --critic-lr 6e-5 --target-kl 0.025 --trace-lambda 0.95
           --morale-schedule 1:0.0 --entropy-schedule 1:0.004 --bc-anchor""".split(), str(src),
           *"""--bc-kl-schedule 1:0.05 --replay-kl-games 120 --replay-kl-weight 0.04
           --replay-kl-batch 64 --replay-kl-seed-base 1675000000 --skill-kl-mult 1.5
           --ordinary-kl-mult 1.0 --privileged-critic --belief-loss-weight 0.12
           --critic-updates 40 --lr-schedule cosine --min-lr-ratio 0.35 --legacy-guard
           --synergy-mix 0.4 --cup-opponent""".split(), str(g09), '--morale-opponent',
           str(models/'morale-opponent-72h.pt'), '--seed-base','1795000000',
           '--dev-seed-base','1885000000','--keep-every','2','--use-bf16',
           '--extra-opponents', str(inc),str(BASE),str(teacher)]
    if not dst.exists():
        write_json_atomic(OUT/(name+'-cmd.json'),cmd)
        print('PPO',name,*cmd,flush=True)
        subprocess.run(cmd,check=True)
        tmp = dst.with_suffix('.tmp')
        export_weights_only(directory/'round-000010.pt',tmp)
        tmp.replace(dst)
    return dst


def main():
    arms = json.loads((OUT/'stage1.json').read_text())['arms']
    selected = select(arms)
    print('selected',selected,flush=True)
    weight = {name:train(name) for name in selected}
    summary = {}
    for name in ('M0','M1a','M1b'):
        pt = weight.get(name,OUT/(name+'-kd.pt'))
        report = OUT/(name+'-confirm.json')
        opp = [inc,BASE,g09,g07]+([weight['M0']] if name!='M0' else [])
        if not report.exists():
            print('CONFIRM',name,pt,flush=True)
            tmp = report.with_suffix('.tmp')
            subprocess.run([sys.executable,'-u','eval_health.py','--candidate',f'unified:{pt}',
                '--opponents',*[f'unified:{p}' for p in opp],'handwritten-v3',
                '--pairs','400','--seed-base','1950000000','--workers','96','--device','cuda',
                '--output',tmp,'--markdown',report.with_suffix('.md')],check=True)
            tmp.replace(report)
        summary[name] = dict(ppo=name in selected,sha256=sha256_file(pt))
        for key,ref,base in [('V39',inc,'baseline.json'),('M0',weight['M0'],'M0-confirm.json')]:
            if pt == ref:
                continue
            ev = eval_against_panel(pt,ref,g09,g07,seed_base=1950000000,pairs=400,
                out_json=report,base_json=OUT/base,workers=96,device='cuda',confirm=True)
            ok,reason = decide_v40_promotion(ev)
            summary[name][key] = dict(ev,passed=ok,reason=reason,comp=composite_gain(ev))
        write_json_atomic(OUT/'summary.json',summary)
        print(name,json.dumps(summary[name]),flush=True)


if __name__ == '__main__':
    main()

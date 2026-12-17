"""Guard child, after ten validated M1b shards. No blind seed or PPO."""
import json
import math
import random
import subprocess
import sys
from collections import Counter

import torch
from distill_search import build_mass_preserving_targets, evaluate_distillation, pairwise_rank_loss
from distill_student import collect_teacher_dataset, load_unified_checkpoint
from learning import parameter_groups
from model import EntityPolicy
from prepared import PreparedObservations
from run_v40_ladder import composite_gain, eval_against_panel, sha256_file, write_json_atomic
from s1_critic import BASE as S0
from s3_harvest import BASE, OUT, SHA, gate
from scripts.s0_run import g07, g09, inc, models, targets

SEED = 1610000000
CONFIRM = 1953000000
HW = 'handwritten-v3'


def save(obj, path):
    tmp = path.with_suffix('.pending')
    torch.save(obj, tmp)
    tmp.replace(path)


def partition(rows):
    seeds = sorted({r['game_seed'] for r in rows})
    random.Random(SEED).shuffle(seeds)
    held = set(seeds[:round(len(seeds)*.15)])
    return ([r for r in rows if r['game_seed'] not in held],
            [r for r in rows if r['game_seed'] in held])


def dataset(vocab):
    fresh, old = [], []
    for i in range(10):
        f = OUT/f's3-g1-shard-{i:02d}.pt'
        rep = json.loads(f.with_suffix('.json').read_text())
        checks = gate(rep['metrics'])
        assert checks['clean'] and (i or all(checks.values()))
        assert sha256_file(f) == rep['sha256']
        shard = torch.load(f, weights_only=True, map_location='cpu')
        assert shard['symbols'] == vocab.symbols and shard['candidate']['sha256'] == SHA
        assert shard['seed_base'] == 1520000000+i*1000
        fresh.extend(shard['targets'])
    assert len({r['game_seed'] for r in fresh}) == 300
    for f in targets[6:]:
        shard = torch.load(f, weights_only=True, map_location='cpu')
        assert shard['symbols'] == vocab.symbols
        assert shard['candidate']['sha256'].startswith('e482b8ed1518')
        old.extend(shard['targets'])
    train, val = partition(fresh)
    assert not {r['game_seed'] for r in old}.intersection(r['game_seed'] for r in val)
    return train, val, old


def anchors(model, vocab):
    path = OUT/'anchors.pt'
    if not path.exists():
        # Four 80-game blocks avoid dropping an incomplete mirror pair.
        opps = [inc, g09, models/'morale-opponent-72h.pt', inc]
        games = collect_teacher_dataset(model, vocab, games=1600, seed_base=SEED, workers=96,
                                        hist_opponents=['unified:'+str(p) for p in opps])
        assert len(games) == 1600
        data = [(seed, rows[0]['source_tag'], [r['observation'] for r in rows]) for seed, rows in games]
        save(data, path)
    else:
        data = torch.load(path, weights_only=False, map_location='cpu')
    assert len(data) == 1600
    return split_anchors(data)


def split_anchors(data):
    train, val = [], []
    for tag in sorted({tag for _, tag, _ in data}):
        group = [(s, obs) for s, t, obs in data if t == tag]
        seeds = sorted({s for s, _ in group})
        random.Random(SEED).shuffle(seeds)
        held = set(seeds[:round(.15*len(seeds))])
        for s, obs in group:
            (val if s in held else train).extend(obs)
    print('anchors', Counter(t for _, t, _ in data), len(train), len(val), flush=True)
    return train, val


def anchor_loss(t, s, valid, af):
    mult = torch.where((valid & (af >= 2) & (af <= 4)).any(-1), 1.5, 1.)
    def kl(temp):
        a = (t/temp).log_softmax(-1).masked_fill(~valid, 0)
        b = (s/temp).log_softmax(-1).masked_fill(~valid, 0)
        return (mult * (a.exp()*(a-b)).sum(-1).clamp_min(0)).mean()
    return .7*kl(1) + 1.2*kl(2)


def train_arm(name, ck, teacher, prep, train, val, obs, hold, device="cuda"):
    path = OUT/(name+'.pt')
    meta = OUT/(name+'.json')
    if meta.exists():
        result = json.loads(meta.read_text())
        assert sha256_file(path) == result['sha']
        return result
    model, _ = EntityPolicy.restore(ck)
    model.to(device).train()
    groups = parameter_groups(model)
    for p in groups['critic']:
        p.requires_grad_(False)
    model.v36_belief_head.requires_grad_(False)
    new = [p for k,p in model.named_parameters() if k.startswith('v39_cand_')]
    ids = set(map(id,new))
    old = [p for p in groups['actor'] if p.requires_grad and id(p) not in ids]
    assert old and new
    opt = torch.optim.AdamW([dict(params=old, lr=2e-5), dict(params=new, lr=1.2e-4)], weight_decay=1e-4)
    sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, 4*math.ceil(len(obs)/256))
    mode = 'none' if name == 'E2' else 'snr'
    torch.manual_seed(SEED)
    order, sample = random.Random(SEED), random.Random(SEED+1)
    for epoch in range(4):
        shuffled = list(obs)
        order.shuffle(shuffled)
        for i in range(0, len(obs), 256):
            chunk = shuffled[i:i+256]
            rows = sample.choices(train, k=len(chunk))
            a = prep.collate(chunk, device)
            b = prep.collate([r['observation'] for r in rows], device)
            av, bv = [~x['mask'][:, x['entities']:] for x in (a,b)]
            with torch.no_grad():
                t, tb = teacher.policy_and_belief_logits(a)
                soft, _, _, use = build_mass_preserving_targets(
                    teacher.policy_logits(b), bv, rows, tau_q=.10, shrink_mode=mode)
            s, sb = model.policy_and_belief_logits(a)
            kd = anchor_loss(t, s, av, a['v3_action_family']) + .25*torch.nn.functional.mse_loss(sb,tb)
            logits = model.policy_logits(b)
            lp = logits.log_softmax(-1).masked_fill(~bv, 0)
            kl = (soft * (soft.clamp_min(1e-9).log()-lp)).sum(-1)
            rank = pairwise_rank_loss(logits, rows, bv.sum(1).tolist())
            loss = .5*kd + .5*((kl*use).sum()/use.sum().clamp_min(1)+.25*rank)
            opt.zero_grad(set_to_none=True)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(old+new, 1., error_if_nonfinite=True)
            opt.step()
            sched.step()
        print(name, epoch+1, sched.last_epoch, float(loss.detach()), flush=True)
    frozen = [k for k,p in model.named_parameters() if not p.requires_grad]
    state = {k:v.cpu() for k,v in model.state_dict().items()}
    assert frozen and all(torch.equal(state[k], ck['state'][k]) for k in frozen)
    # All arms scored against identical unshrunk Q targets.
    info = evaluate_distillation(model.eval(), teacher, prep, val, prep, hold, device=device)
    save(dict(ck,state=state), path)
    info.update(sha=sha256_file(path), frozen=len(frozen), train=len(train), shrink=mode)
    write_json_atomic(meta, info)
    print(name, info, flush=True)
    return info


def select(arms):
    eligible = [k for k,v in arms.items() if v['val_anchor_kl'] <= .035
                and v['val_belief_mse'] <= .025 and math.isfinite(v['val_expected_regret'])]
    return sorted(eligible, key=lambda k: arms[k]['val_expected_regret'])[:2]


def offline():
    teacher, vocab, ck = load_unified_checkpoint(BASE)
    train, val, old = dataset(vocab)
    obs, hold = anchors(teacher, vocab)
    teacher.cuda().eval().requires_grad_(False)
    prep = PreparedObservations(obs+hold+[r['observation'] for r in train+val+old], vocab)
    arms = {'M1b':evaluate_distillation(teacher,teacher,prep,val,prep,hold)}
    for name in ('E1','E2','E3'):
        arms[name] = train_arm(name, ck, teacher, prep, train+old if name=='E3' else train, val, obs, hold)
    top = select({k:v for k,v in arms.items() if k!='M1b'})
    write_json_atomic(OUT/'offline.json', dict(arms=arms, selected=top, train=len(train), val=len(val),
                      old=len(old), anchors=len(obs), holdout=len(hold), held=sorted({r['game_seed'] for r in val})))
    return top


def evaluate(tag, path, opponents, out=OUT, seed=CONFIRM):
    dest = out/(tag+'-confirm.json')
    if not dest.exists():
        temp = dest.with_suffix('.pending')
        subprocess.run([sys.executable, '-u', 'eval_health.py', '--candidate', f'unified:{path}',
                        '--opponents', *[f'unified:{p}' if p != HW else HW for p in opponents],
                        '--pairs','400','--seed-base',str(seed),'--workers','96','--device','cuda',
                        '--output',str(temp),'--markdown',str(dest.with_suffix('.md'))], check=True)
        temp.replace(dest)
    report = json.loads(dest.read_text())
    assert report['candidate']['sha256'] == sha256_file(path)
    assert report['seed_base'] == seed and report['pairs'] == 400
    assert len(report['opponents']) == len(opponents)
    return report['opponents']


def verdict(a, b, ref):
    clean = all(not ev['truncated'] and all(ev['upper95'].get(k,-1) >= -.01
                for k in ('G09','G07','HW','hw_p10')) for ev in (a,b))
    rate = ref['total_refine']/ref['total_turns']
    activity = rate >= .003 and ref['active_heroes'] >= 7
    direct = a['vs_incumbent'] >= .53 and b['vs_incumbent'] >= .515
    comp = a['comp'] >= .015 and b['comp'] >= .01
    return dict(clean=clean, activity=activity, rate=rate, direct=direct, composite=comp,
                breakthrough=clean and activity and (direct or comp))


def confirm(names, out=OUT, seed=CONFIRM):
    refs = {'V39':inc, 'M1b':BASE}
    panel = [g09,g07,HW]
    scores = {}
    if names:
        for tag, ref in refs.items():
            evaluate(tag,ref,panel,out,seed)
    for name in names:
        path = out/(name+'.pt')
        opponents = evaluate(name,path,[inc,BASE,S0,*panel],out,seed)
        score = {}
        for tag, ref in refs.items():
            ev = eval_against_panel(path,ref,g09,g07,seed_base=seed,pairs=400,
                                    out_json=out/(name+'-confirm.json'),base_json=out/(tag+'-confirm.json'),
                                    workers=96,device='cuda',confirm=True)
            score[tag] = dict(ev,comp=composite_gain(ev))
        score['gate'] = verdict(score['V39'],score['M1b'],opponents[HW]['refine'])
        scores[name] = score
        print(name,score['gate'],flush=True)
    write_json_atomic(out/'summary.json',scores)


if __name__ == '__main__':
    torch.set_num_threads(2)
    assert sha256_file(BASE) == SHA
    confirm(offline())

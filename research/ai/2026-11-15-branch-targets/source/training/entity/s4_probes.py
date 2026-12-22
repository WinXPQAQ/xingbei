"""Direct CPU inference, no HTTP or hero-specific policy overrides."""
import json
from pathlib import Path
import subprocess
import sys
import time
import torch

HERE = Path(__file__).resolve().parent
SRC = HERE.parents[1]
sys.path.insert(0,str(SRC.parents[3]/'xingbei-cli/tools'))
import serve_v36_local as srv

DOC = Path.home()/'codex_doc/xingbei-ai'
OUT = DOC/'daphne-s4a'
BASE = DOC/'daphne-s1b/daphne-s1.oMUvzWtv/outputs/M1b-kd.pt'
INIT = OUT/'M1b-v41-init.pt'


def cases(v38,v41):
    opts = (['--v38'] if v38 else []) + (['--v41'] if v41 else [])
    return json.loads(subprocess.check_output(['node',HERE/'s4_cases.mjs',*opts],cwd=SRC))


def encode_binary(value):
    if isinstance(value, bytes):
        return {'bytes_hex': value.hex()}
    raise TypeError(type(value).__name__)


def run(path):
    engine = srv.V36SearchEngine(path,SRC,mode='deep',workers=16,threads=4,batch_wait_ms=2)
    rows = []
    try:
        h = engine.health()
        for c in cases(h['hasTacticalV38'],h['hasRefineV41']):
            ctx,obs,labels = c['searchContext'],c['observation'],c['candLabels']
            with torch.inference_mode():
                batch = engine.collate([obs],engine.vocabulary,'cpu')
                logits = engine.model.policy_logits(batch)[0]
                probs = logits.softmax(-1).tolist()
            row = dict(name=c['name'],suite=c['suite'],labels=labels,probs=probs,logits=logits.tolist())
            for mode in ('fast','deep'):
                start = time.perf_counter()
                res = engine.choose(ctx['seat'],obs,search_ctx=ctx if mode=='deep' else None,requested_mode=mode)
                row[mode+'_ms'] = 1000*(time.perf_counter()-start)
                row[mode] = labels[res['choice']]
                if c['suite']=='A':
                    row[mode+'_ok'] = (row[mode]=='synthesize')==bool(c.get('expectSynth'))
            assert res['searchMode']=='deep'
            row.update(searched=res['searched'],means=res.get('means'),detail=res)
            rows.append(row)
            print(path.stem,c['name'],row['fast'],row['deep'],row['searched'],flush=True)
        assert len(rows)==21
        (OUT/(path.stem+'.json')).write_text(json.dumps(dict(health=h,rows=rows),indent=2,default=encode_binary))
        run.stats = dict(engine.stats)
        return rows
    finally:
        engine.close()


STUDENT = DOC/'models/v9-student-256x4-72h.pt'


def summarize(rows):
    groups = [[r for r in rows if r['suite'] == key]
              for key in ('A', 'negative', 'positive', 'fees')]
    assert list(map(len, groups)) == [5, 12, 2, 2]
    endings, negative, positive, fees = groups
    result = {}
    for mode in ('fast', 'deep'):
        result[mode] = dict(
            endings=sum(r[mode+'_ok'] for r in endings),
            misrefines=sum(r[mode]=='refine' for r in negative),
            gem_refines=sum(r[mode]=='refine' for r in positive),
            fees=[r[mode] for r in fees])
    result['actor_refine_mean'] = sum(
        r['probs'][r['labels'].index('refine')] for r in negative) / len(negative)
    result['fees_probs'] = [dict(zip(r['labels'], r['probs'])) for r in fees]
    result['searched_by_suite'] = [sum(r['searched'] for r in g) for g in groups]
    return result


def report():
    data = {}
    for path in (STUDENT, BASE, INIT):
        record = json.loads((OUT/(path.stem+'.json')).read_text())
        for flag in ('hasTacticalV38', 'hasRefineV41'):
            assert record['health'][flag] == (path == INIT)
        data[path.stem] = record['rows']
    summary = {k: summarize(v) for k,v in data.items()}
    max_diff = 0
    for x,y in zip(data[BASE.stem],data[INIT.stem]):
        for key in ('name','labels','fast','deep','searched','means'):
            assert x[key] == y[key], (x['name'],key)
        a,b = torch.tensor(x['logits']),torch.tensor(y['logits'])
        torch.testing.assert_close(a,b,atol=1e-6,rtol=0)
        max_diff = max(max_diff, (a-b).abs().max().item())
    summary['step0'] = dict(identical_decisions_and_means=21, max_logit_diff=max_diff)
    output = json.dumps(summary,indent=2)
    (OUT/'summary.json').write_text(output+'\n')
    print(output)


if __name__ == '__main__':
    OUT.mkdir(parents=True,exist_ok=True)
    if sys.argv[1:] == ['--report']:
        report()
    elif sys.argv[1:]:
        for path in sys.argv[1:]:
            run(Path(path))
    else:
        for path in (STUDENT,BASE,INIT):
            run(path)
        report()

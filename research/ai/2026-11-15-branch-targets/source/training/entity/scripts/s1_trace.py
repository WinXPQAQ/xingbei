"""Instrument local engine in memory only. Record all forced prefixes and signed H12 leaves."""
import inspect
import json
from pathlib import Path
import sys
import textwrap
import torch

probe = Path(__file__).with_name('s0_probe.py')
exec(probe.read_text().split('for tag, ckpt in ')[0])
original = textwrap.dedent(inspect.getsource(srv.V36SearchEngine._choose_on_worker))
needle = 'next_hop.append((c_idx, s_pref + [entry]))'
assert original.count(needle) == 1
expanded = original.replace(needle, 'next_hop.extend((c_idx, s_pref + [dict(entry,index=i)]) for i in s_cands)')
# Diagnostic only: inspect substeps even when the root already escaped.
expanded = expanded.replace("and not info['overridden']", "").replace("and max(info['means'].values()) <= -0.80", "")
namespace = vars(srv).copy()
exec(expanded, namespace)
for path in sys.argv[1:]:
    engine = srv.V36SearchEngine(Path(path), src, mode='deep', workers=16, threads=4, batch_wait_ms=2)
    run = engine._runtime.run
    def traced(model, vocab, jobs, **opts):
        out = run(model, vocab, jobs, **opts)
        for job, result in zip(jobs, out['results']):
            forced = [[f.get('stage'),f['index']] for f in job['forced']]
            entry = dict(prefix=forced, temp=opts.get('evaluation_temperature',0))
            if job.get('resample'):
                entry.update(seed=job['resample']['seed'], leaf=result.get('rolloutLeafValue'),
                             terminal=(result.get('rewards') or {}).get('0'),
                             valid=result.get('forcedUsed') == len(forced) and not result.get('failed'))
            elif result.get('recorded'):
                rec = result['recorded'][0]
                meta = rec['search']
                entry.update(stage=rec['record']['stage'], greedy=rec['choice'],
                             probs=dict(zip(meta['candIndices'],meta['candProbs'])))
            log.append(entry)
        return out
    engine._runtime.run = traced
    for case in cases[:3]:
        for mode in ('stock','all_cards'):
            log = []
            engine._seed_counter = int(case['name'][5])-1
            torch.manual_seed(853)
            if mode == 'all_cards':
                engine._choose_on_worker = namespace['_choose_on_worker'].__get__(engine)
            else:
                engine._choose_on_worker = srv.V36SearchEngine._choose_on_worker.__get__(engine)
            result = engine.choose(0,case['observation'],search_ctx=case['searchContext'],requested_mode='deep')
            print(json.dumps(dict(model=Path(path).stem, case=case['name'][:6],mode=mode,
                 labels=case['candLabels'],decision=result,trace=log)),flush=True)
    engine.close()

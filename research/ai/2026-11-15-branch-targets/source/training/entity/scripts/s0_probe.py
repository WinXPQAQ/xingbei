import json, subprocess, sys, time
from pathlib import Path

src = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(src.parents[3] / 'xingbei-cli/tools'))
import serve_v36_local as srv



p = subprocess.run(['node', str(src/'training/entity/s4_cases.mjs'), '--only-a'], cwd=str(src), capture_output=True, text=True)
if p.returncode != 0:
    print('NODE ERR:', p.stderr)
    sys.exit(1)
cases = json.loads(p.stdout)

for tag, ckpt in ([(Path(f).stem, Path(f)) for f in sys.argv[1:]] or [
    ('V3.9-Student-256x4', Path('/Users/winxp/codex_doc/xingbei-ai/models/v9-student-256x4-72h.pt')),
    ('V4.0-640x8', Path('/Users/winxp/codex_doc/xingbei-ai/v40-sync/champion.pt')),
]):
    print(f'=== {tag} ===', flush=True)
    engine = srv.V36SearchEngine(ckpt, src, mode='deep', workers=16, threads=4, batch_wait_ms=2, label=tag)
    fast_times, deep_times, passed = [], [], 0
    for c in cases:
        t0 = time.perf_counter()
        res_fast = engine.choose(0, c['observation'], search_ctx=None, requested_mode='fast')
        fast_ms = (time.perf_counter() - t0) * 1000
        fast_times.append(fast_ms)

        t1 = time.perf_counter()
        res_deep = engine.choose(0, c['observation'], search_ctx=c['searchContext'], requested_mode='deep')
        deep_ms = (time.perf_counter() - t1) * 1000
        deep_times.append(deep_ms)

        lbl_fast = c['candLabels'][res_fast['choice']]
        lbl_deep = c['candLabels'][res_deep['choice']]
        ok = True
        if c.get('expectNotSynth'):
            ok = ('synthesize' not in lbl_deep.lower())
        if c.get('expectSynth'):
            ok = ('synthesize' in lbl_deep.lower())
        passed += int(ok)
        print(f"  {c['name']}: cands={c['candLabels']} | fast={lbl_fast} ({fast_ms:.1f}ms) | deep={lbl_deep} ({deep_ms:.0f}ms, searched={res_deep.get('searched')}, ov={res_deep.get('overridden')}, means={res_deep.get('means')}) -> {'PASS' if ok else 'FAIL'}", flush=True)
    print(f'  SUMMARY {tag}: {passed}/{len(cases)} PASS | warm_fast_avg={sum(fast_times[1:])/4:.1f}ms | deep_avg={sum(deep_times)/len(deep_times):.0f}ms', flush=True)
    engine.close()

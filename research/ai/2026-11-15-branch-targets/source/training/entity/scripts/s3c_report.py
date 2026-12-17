"""Export the 40 validation points and independently check selection."""
import json, csv, sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from s3c_exit import eligible, passed, sha256_file
folder = Path(sys.argv[1])
report = json.loads((folder/'offline.json').read_text())
rows = []
for name,arm in report['arms'].items():
    curve = json.loads((folder/(name+'-curve.json')).read_text())
    assert [m['step'] for m in curve] == list(range(15,151,15))
    valid = [m for m in curve if eligible(m)]
    best = max(valid,key=lambda m:m['val_net_q_gain'],default=None)
    assert best==arm['best'] and passed(best)==arm['passed']
    if best:
        assert sha256_file(folder/(name+'.pt'))==arm['sha']
    assert not any(passed(m) for m in curve) or arm['passed']
    peak = max(curve,key=lambda m:m['val_net_q_gain'])
    print(name,len(valid),max(m['val_clear_cf_retention'] for m in curve))
    for m in [peak] + ([best] if best and best!=peak else []):
        print([m[k] for k in ('epoch','val_net_q_gain','val_expected_regret','val_clear_cf_retention','val_anchor_kl','val_belief_mse','val_ov_q_gain','val_cf_q_delta')])
        print({k:round(v*m['val_stage_counts'][k],4) for k,v in m['val_stage_net_q_gain'].items()})
    for m in curve:
        assert abs(m['val_ov_q_gain']*260+m['val_cf_q_delta']*2547-m['val_net_q_gain']*2807)<1e-6
        rows.append(dict(arm=name,eligible=eligible(m),passed=passed(m),
                         **{k:v for k,v in m.items() if not isinstance(v,dict)},**m['val_stage_net_q_gain']))
with open(folder.parent.parent/'curve.csv','w') as f:
    w = csv.DictWriter(f,fieldnames=list(rows[0]))
    w.writeheader()
    w.writerows(rows)

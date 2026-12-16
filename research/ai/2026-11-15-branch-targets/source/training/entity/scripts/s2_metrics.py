import json,sys,statistics as st
from pathlib import Path
B=Path.home()/'codex_doc/xingbei-ai/daphne-s2'
for tag in ('probe','old'):
    rows=list(map(json.loads,(B/(tag+'.jsonl')).open()))
    for dev in (True,False):
        data=[d for d in rows if (d['ok'] is not None)==dev]
        n=len(data)//2
        assert n in (5,11)
        pairs=list(zip(data[:n],data[n:][::-1]))
        assert all(a['id']==b['id'] for a,b in pairs)
        t=[x['times'][1] for x in data]
        print(tag,dev,n,'pass',sum(bool(x['ok']) for x in data),
            'same',sum(a['choice']==b['choice'] for a,b in pairs),'means',sum(a['means']==b['means'] for a,b in pairs),
            'fast',round(st.mean(x['times'][0] for x in data if x is not rows[0]),2),
            'deep',round(st.mean(t),2),'max',max(t),'over2500',sum(x>2500 for x in t),
            'valid',sum(d['validRollouts'] for d in data),sum(d['totalRollouts'] for d in data))

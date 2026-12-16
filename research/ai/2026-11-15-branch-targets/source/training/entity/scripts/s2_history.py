"""Read archived pre-turn snapshots, without modifying cards or morals."""
import json, sys, tarfile
from pathlib import Path
src=Path(__file__).resolve().parents[3]
meta={}
rows=[]
with tarfile.open(fileobj=sys.stdin.buffer,mode='r|') as archive:
    for m in archive:
        if not m.isfile():continue
        path=Path(m.name)
        key=path.parent.name
        if path.name=='metadata.json':
            meta[key]=json.load(archive.extractfile(m))['configuration']['initialConfig']
        if not path.stem.isdigit():continue
        data=archive.extractfile(m).read()
        if b'beginTurn' not in data:continue
        x=json.loads(data)
        event=x['event']
        if event.get('type')!='command' or event.get('name')!='beginTurn' or event.get('depth'):continue
        s=event['state']
        if s['current']!=event['args'][0]:continue
        team=s['players'][s['current']]['team']
        if s['teams'][team]['morale']<=2:
            rows.append((key,x['sequence'],s))
for k,n,s in sorted(rows):
    print(json.dumps(dict(gameId=k,sequence=n,state=s,config=meta[k])))

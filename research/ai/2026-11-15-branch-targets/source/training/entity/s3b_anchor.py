import torch
from s3_exit import BASE, SHA, OUT, g07, load_unified_checkpoint, collect_teacher_dataset, save, sha256_file

DEST = OUT.parent/'s3b'
CACHE = DEST/'anchors-s3b.pt'

if __name__ == '__main__':
    DEST.mkdir(exist_ok=True)
    assert sha256_file(BASE)==SHA and (OUT/'anchors.pt').exists()
    if not CACHE.exists():
        model,vocab,_ = load_unified_checkpoint(BASE)
        games = collect_teacher_dataset(model,vocab,games=400,seed_base=1610010000,
            hist_opponents=['unified:'+str(g07)],history_only=True,workers=96)
        assert len(games)==400 and len({s for s,_ in games})==200
        data = torch.load(OUT/'anchors.pt',weights_only=False,map_location='cpu')
        assert len(data)==1600 and not {s for s,_ in games}.intersection(s for s,_,_ in data)
        data.extend((s,'G07',[r['observation'] for r in rows]) for s,rows in games)
        save(data,CACHE)
        print('G07',len(games),sum(len(r) for _,r in games),len(data),sha256_file(CACHE))

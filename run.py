"""Single-arm R1.7 batch. CPU checks never enter the training loop."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import threading
import time

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parent
ENTITY = ROOT/'research/ai/2026-11-15-branch-targets/source/training/entity'
sys.path.insert(0,str(ENTITY))
import torch
import s5_r1 as r
from s5_r1_eval import evaluate
from expand_vocab import expand_checkpoint_vocab, TACTICAL_V38_SYMBOLS, REFINE_V41_SYMBOLS


def monitor(stop, report):
    while not stop.is_set():
        total = 0
        pids = {"self"}
        for file in Path("/proc/self/task").glob("*/children"):
            try:
                pids.update(file.read_text().split())
            except OSError:
                continue
        for pid in pids:
            try:
                total += int(Path(f'/proc/{pid}/statm').read_text().split()[1])*os.sysconf('SC_PAGE_SIZE')
            except (OSError,IndexError):
                pass
        report['rss_peak_bytes'] = max(total,report.get('rss_peak_bytes',0))
        stop.wait(.1)


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--arm',choices=['G'],required=True)
    p.add_argument('--workers',type=int,default=20)
    p.add_argument('--start-round',type=int,default=21)
    p.add_argument('--end-round',type=int,default=30)
    p.add_argument('--probes-only',action='store_true')
    p.add_argument('--resume',type=Path)
    p.set_defaults(smoke=False)
    p.add_argument('--cpu-check',action='store_true')
    args = p.parse_args()
    if not (1 <= args.workers <= 20 and (args.start_round,args.end_round)==(21,30)
            and args.resume and (args.cpu_check or not args.probes_only)):
        p.error('Expected Arm G R21–R30 with R20 checkpoint')
    args.resume = args.resume.resolve(strict=True)
    if hashlib.sha256(args.resume.read_bytes()).hexdigest() != '868cea0068802b8abb3f37392027f3699c3f194a39184e15702ec2e4e5d255da':
        p.error('R20 hash mismatch')
    args.base = ROOT/'v39.pt'
    assert hashlib.sha256(args.base.read_bytes()).hexdigest()=='89d6247cffe03bb8f581d2709e0fd4ee1bc3504e1d50e4326725af828498f554'
    out = ROOT/'outputs'
    out.mkdir()
    os.chdir(ENTITY)
    torch.set_num_threads(1)
    device = 'cpu' if args.cpu_check else 'cuda'
    r.OPTIONS.update(workers=args.workers,device=device)
    if not args.cpu_check:
        assert torch.cuda.is_available() and torch.cuda.is_bf16_supported()
    report = dict(device_name='cpu' if args.cpu_check else torch.cuda.get_device_name(),
                  torch=torch.__version__,cuda=torch.version.cuda,workers=args.workers,
                  start_round=args.start_round,end_round=args.end_round,probes_only=args.probes_only,
                  resume_sha256=hashlib.sha256(args.resume.read_bytes()).hexdigest() if args.resume else None,
                  output_pt_sha256=None,arm=args.arm,smoke=args.smoke,optimizer_resumed=False)
    print(report,flush=True)
    start = time.monotonic()
    stop = threading.Event()
    sampler = threading.Thread(target=monitor,args=(stop,report),daemon=True)
    sampler.start()
    with tempfile.TemporaryDirectory(dir='/tmp') as tmp:
        args.out = Path(tmp)
        os.environ['XINGBEI_DIAGNOSTIC_DIR'] = str(args.out/'diag')
        cp = torch.load(args.base,map_location='cpu',weights_only=True)
        extra = TACTICAL_V38_SYMBOLS + REFINE_V41_SYMBOLS
        init = args.out/'init.pt'
        torch.save(expand_checkpoint_vocab(cp,list(cp['symbols'])+
                   [s for s in extra if s not in cp['symbols']]),init)
        report['max_logit_diff'] = r.check(args.base,init)
        del cp
        if args.cpu_check:
            _,vocab,_ = r.load_unified_checkpoint(init)
            model,checkpoint = r.load_segment(args,init,vocab)
            report['restored_round'] = checkpoint['round']
            del model,checkpoint
            shutil.copyfile(args.resume,args.out/f'{args.arm}.pt')
        else:
            r.train(args)
            torch.cuda.synchronize()
            report['train_with_bank_s'] = time.monotonic()-start
        evaluate(args)
        if not args.cpu_check:
            report.update(allocated_peak=torch.cuda.max_memory_allocated(),
                          reserved_peak=torch.cuda.max_memory_reserved())
        for suffix in ['-train.json','-eval.json','.pt']:
            path = args.out/(args.arm+suffix)
            if suffix=='.pt' and (args.cpu_check or args.smoke):
                continue
            if args.cpu_check and suffix=='-train.json':
                continue
            assert path.is_file() and not path.is_symlink()
            shutil.copyfile(path,out/path.name)
            if suffix=='.pt':
                report['output_pt_sha256'] = hashlib.sha256((out/path.name).read_bytes()).hexdigest()
    stop.set()
    sampler.join()
    report['seconds'] = time.monotonic()-start
    (out/'metrics.json').write_text(json.dumps(report,indent=2))
    print(report,flush=True)


if __name__=='__main__':
    main()

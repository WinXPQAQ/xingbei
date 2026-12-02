"""One-off: copy the hand-written parts of generated hero pages into notes/<hero>.md.

Sections: header (weight/identity lines), rules (body of 规则要点), tail
(everything after the sample block of 一次实际输入). gen.py reads them back.
"""
import re, sys
from pathlib import Path
pages = Path(sys.argv[1]); notes = Path(__file__).parent / 'notes'
for page in sorted(pages.glob('*.md')):
    if page.name == 'README.md': continue
    text = page.read_text()
    header = [l for l in text.splitlines() if l.startswith(('**权重归属**', '**身份**'))]
    rules = re.search(r'^## 规则要点\n(.*?)(?=^## )', text, re.S | re.M).group(1)
    rules = rules.replace('样本覆盖不到的分支以这里和规则源码为准。', '').strip()
    sample = re.search(r'^## 一次实际输入\n.*?\n```text\n.*?\n```\n(.*)', text, re.S | re.M)
    tail = sample.group(1).strip() if sample else ''
    (notes / page.name).write_text(f'<!-- header -->\n{chr(10).join(header)}\n<!-- rules -->\n{rules}\n<!-- tail -->\n{tail}\n')
print(len(list(notes.glob('*.md'))))

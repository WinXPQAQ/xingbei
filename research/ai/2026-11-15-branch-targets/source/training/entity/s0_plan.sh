#!/bin/bash
# Preview the exact cloud commands without launching training.
set -eu
cd "$(dirname "$0")"
python3 - <<'PY'
from s0_run import command
import shlex
for w,l,h in [(384,6,6),(256,4,4)]:
    print(shlex.join(command(w,l,h,f's0-{w}x{l}.pt')))
PY

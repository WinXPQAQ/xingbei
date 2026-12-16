#!/bin/bash
# Print commands only. Run training through the traffic guard after parameter review.
set -euo pipefail
root=/tmp/v40-staging
models=$root/models
run=$root/run
teacher=$run/rung-01-640x8/block-01/640x8-b01-r06-weights.pt
targets=()
for rung in rung-01-640x8 rung-02-768x8; do
  for i in 00 01 02 03 04 05; do
    targets+=("$run/$rung/stepup-harvest/targets-shard-$i.pt")
  done
done
print_cmd() { printf '%q ' "$@"; printf '\n'; }
echo "export PATH=$root/bin:\$PATH PYTHONPATH=$root/pydeps"
for spec in 384-6-6 256-4-4; do
  IFS=- read -r width layers heads <<< "$spec"
  print_cmd python3 -u distill_student.py --teacher "$teacher" --width "$width" --layers "$layers" --heads "$heads" \
    --output "s0-${width}x$layers.pt" --games 1600 --seed-base 1570000000 --epochs 4 \
    --dagger-rounds 2 --dagger-extra-games 800 --dagger-polish-epochs 2 --workers 96 --device cuda \
    --hist-opponents "unified:$models/v8-exit-g09-72h.pt" "unified:$models/v8-exit-g07-72h-init.pt" \
    --search-mix-ratio 0.30 --search-targets "${targets[@]}"
done
echo '# Sealed release only, after selection. Set FINAL to the frozen checkpoint.'
echo 'test -s "${FINAL:?}" && python3 -u eval_health.py --candidate "unified:$FINAL" --seed-base 1995000000 --pairs 400 --workers 96 --device cuda --output blind-v3.json --opponents' \
  "unified:$models/v9-student-256x4-72h.pt unified:$models/v8-exit-g09-72h.pt unified:$models/v8-exit-g07-72h-init.pt handwritten-v3"

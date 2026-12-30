# s10-1a3-pcr-bench-v5

Primary run in this directory. Independent recovery run in repeat/. Both used Node v22.24.0 and the same command.

    python3 source/training/entity/s10/arena.py --h200 --models . --dest outputs --workers 36 --pcr-count 72 --batch-window 0.004 --max-batch 192 --profile

Both runs finished on the GPU. TLS timeouts interrupted both CLI downloads. The original per-seed JSON files are unavailable. Each pcr_bench.json was serialized from the complete printed summary in the status log. Each games.csv contains the 72 logged results in completion order, with elapsed completion times from the summary. Individual game durations were printed to two decimal places. The steady interval spans completions 1 through 36 (35 intervals).

Receipt size and sha describe the remote archive reported by status. Neither archive could be verified locally. SHA256SUMS covers the delivered files. Run shasum -a 256 -c outputs/SHA256SUMS and shasum -a 256 -c outputs/inputs.sha256 from the repository root.

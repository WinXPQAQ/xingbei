#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
repo=$(git rev-parse --show-toplevel)
py=${PYTHON:-$HOME/code/vae-service/.venv/bin/python}
export PYTHONDONTWRITEBYTECODE=1
"$py" -c 'import orjson; print(orjson.__version__)'
for port in 4273 4275; do
  if lsof -nP -iTCP:$port -sTCP:LISTEN; then exit 1; fi
done
"$py" -u "$repo/xingbei-cli/tools/serve_v36_local.py" --host 127.0.0.1 --port 4275 --workers 2 --threads 4 --mode deep --checkpoint "$HOME/codex_doc/xingbei-ai/models/v9-student-256x4-72h.pt" &
backend=$!
frontend=''
cleanup() {
  if [[ -n "$frontend" ]]; then kill "$frontend" 2>/dev/null || true; fi
  kill "$backend" 2>/dev/null || true
  wait || true
}
trap cleanup EXIT
wait_ready() {
  for i in {1..60}; do
    kill -0 "$1"
    if curl -fs --max-time 2 "$2"; then return; fi
    sleep .5
  done
  return 1
}
wait_ready "$backend" http://127.0.0.1:4275/health
HOST=127.0.0.1 PORT=4273 MODEL_PORT=4275 node "$repo/xingbei-cli/server.js" &
frontend=$!
wait_ready "$frontend" http://127.0.0.1:4273/api/model/health
curl -fsS http://127.0.0.1:4273/ >/dev/null

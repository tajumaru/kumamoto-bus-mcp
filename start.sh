#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
mkdir -p logs
exec 9>logs/start.lock
flock 9
if [[ -s server.pid ]]; then
    read -r pid < server.pid
    if [[ $pid =~ ^[1-9][0-9]*$ ]] && kill -0 "$pid" 2>/dev/null; then
        if [[ $(readlink "/proc/$pid/cwd" || true) == "$PWD" ]] &&
           tr '\0' '\n' < "/proc/$pid/cmdline" | grep -Fxq "$PWD/server.py"; then
            echo "稼働中 PID $pid"
            exit 0
        fi
    fi
fi
test -x .venv/bin/python
test -r data/bus.sqlite
nohup .venv/bin/python "$PWD/server.py" >>logs/server.log 2>&1 </dev/null 9>&- &
pid=$!
for attempt in {1..50}; do
    if ! kill -0 "$pid" 2>/dev/null; then
        echo "起動失敗。logs/server.log を確認してください。" >&2
        exit 1
    fi
    if curl --silent --output /dev/null --max-time 1 --noproxy '*' \
        -H 'Accept: application/json, text/event-stream' -H 'Content-Type: application/json' \
        --fail --data '{"jsonrpc":"2.0","id":1,"method":"ping"}' http://127.0.0.1:8765/mcp; then
        sleep 0.2
        if kill -0 "$pid" 2>/dev/null; then
            echo "$pid" > server.pid
            echo "http://127.0.0.1:8765/mcp (PID $pid)"
            exit 0
        fi
    fi
    sleep 0.1
done
kill "$pid" 2>/dev/null || true
echo "起動タイムアウト。logs/server.log を確認してください。" >&2
exit 1

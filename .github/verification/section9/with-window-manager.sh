#!/usr/bin/env bash
set -euo pipefail

openbox > /tmp/bjj67-section9-openbox.log 2>&1 &
manager_pid=$!
trap 'kill "$manager_pid" 2>/dev/null || true' EXIT

for attempt in $(seq 1 50); do
  if xprop -root _NET_SUPPORTING_WM_CHECK | grep -q 'window id'; then
    break
  fi
  if ! kill -0 "$manager_pid" 2>/dev/null || [ "$attempt" -eq 50 ]; then
    cat /tmp/bjj67-section9-openbox.log
    exit 1
  fi
  sleep 0.1
done

"$@"

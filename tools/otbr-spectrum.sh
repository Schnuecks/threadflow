#!/bin/bash
# Measures the noise on all Thread channels with the OpenThread border router's own radio and
# appends one JSON line per scan to a file ThreadFlow reads (default: its data directory).
#
# ThreadFlow cannot run commands inside the otbr container itself, so this runs on the host, e.g.
# every 5 minutes from a systemd timer or cron. Each scan takes the border router off its channel
# for about half a second; the mesh retries what it misses in that time.
#
#   otbr-spectrum.sh [output file] [scans per run]
#   OTBR_CONTAINER=otbr  name of the border router container
set -uo pipefail
OUT=${1:-/opt/threadflow/data/spectrum.jsonl}
SCANS=${2:-3}
CONTAINER=${OTBR_CONTAINER:-otbr}

# keep the file small: ThreadFlow notices a new file and continues there
if [ -f "$OUT" ] && [ "$(stat -c %s "$OUT")" -gt 5000000 ]; then mv -f "$OUT" "$OUT.1"; fi

for i in $(seq 1 "$SCANS"); do
  [ "$i" -gt 1 ] && sleep 3
  line=$(docker exec "$CONTAINER" ot-ctl scan energy 32 2>/dev/null | tr -d '\r' | awk -F'|' -v at="$(date +%s%3N)" '
    /^\| +[0-9]+ +\| +-?[0-9]+ +\|/ { gsub(/ /, "", $2); gsub(/ /, "", $3); v = v (v ? "," : "") "\"" $2 "\":" $3 }
    END { if (v) printf "{\"at\":%s,\"source\":\"otbr\",\"scan\":{%s}}\n", at, v }')
  [ -n "$line" ] && echo "$line" >> "$OUT"
done

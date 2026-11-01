#!/bin/bash
# Writes the OpenThread border router's versions to a file ThreadFlow reads (default: its data
# directory): the border router software and the firmware of its radio (RCP), plus the name of the
# USB radio, so ThreadFlow can compare it with the vendor's releases.
#
# ThreadFlow cannot run commands inside the otbr container itself, so this runs on the host, e.g.
# every few hours from a systemd timer or cron. It only reads.
#
#   otbr-info.sh [output file]
#   OTBR_CONTAINER=otbr  name of the border router container
set -uo pipefail
OUT=${1:-/opt/threadflow/data/otbr-info.json}
CONTAINER=${OTBR_CONTAINER:-otbr}

# read the whole output; ot-ctl logs a warning when the reader hangs up early
first() { tr -d '\r' | sed -n 1p; }
otbr=$(timeout 10 docker exec "$CONTAINER" ot-ctl version 2>/dev/null | first)
rcp=$(timeout 10 docker exec "$CONTAINER" ot-ctl rcp version 2>/dev/null | first)
# the USB radio, by its stable name (e.g. usb-Nabu_Casa_ZBT-2_…)
radio=$(ls /dev/serial/by-id/ 2>/dev/null | grep -m1 -iE "zbt|skyconnect|sonoff|slzb|smlight|thread" || true)
[ -z "$otbr$rcp" ] && exit 1

json() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }
tmp="$OUT.tmp"
printf '{"at":%s,"otbr":"%s","rcp":"%s","radio":"%s"}\n' "$(date +%s%3N)" "$(json "$otbr")" "$(json "$rcp")" "$(json "$radio")" > "$tmp" && mv -f "$tmp" "$OUT"

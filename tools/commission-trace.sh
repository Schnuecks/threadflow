#!/bin/bash
# Records what happens while a device is being added: start it, then commission the device. For
# every address the Matter server tries, it pings the device and notes the commissioning steps, so
# "joined the mesh but not reachable" can be seen as a timeline. Only reads; the setup code is not
# part of what is logged.
#
# ThreadFlow cannot do this itself: the server names the address only in its log, and the container
# may not send pings. Stops by itself after the given time.
#
#   commission-trace.sh [seconds] [output file]
#   MATTER_CONTAINER=matter-server  name of the Matter server container
set -uo pipefail
SECONDS_TO_RUN=${1:-300}
OUT=${2:-commission-trace-$(date +%Y%m%d-%H%M%S).log}
CONTAINER=${MATTER_CONTAINER:-matter-server}
STAMP=$(mktemp)
trap 'rm -f "$STAMP"' EXIT

note() { echo "$(date +%T) $*" | tee -a "$OUT"; }

note "trace started, $SECONDS_TO_RUN s, commission the device now"
timeout "$SECONDS_TO_RUN" docker logs -f --since 0s "$CONTAINER" 2>&1 | sed -u -E 's/\x1b\[[0-9;]*m//g' | while IFS= read -r line; do
  case "$line" in
    *"commissioning step"* | *connection_failed* | *"Commission failed"* | *unreachable* | *"Discovered commissionable"*)
      note "server: $(printf '%s' "$line" | cut -c1-200)"
      ;;
  esac
  addr=$(printf '%s' "$line" | grep -oE '(ip|udp)://\[[0-9a-fA-F:]+\]' | tail -1 | grep -oE '[0-9a-fA-F:]{6,}')
  [ -n "$addr" ] && echo "$addr" > "$STAMP"
done &

last=""
end=$((SECONDS + SECONDS_TO_RUN))
while [ "$SECONDS" -lt "$end" ]; do
  addr=$(cat "$STAMP" 2>/dev/null)
  if [ -n "$addr" ]; then
    [ "$addr" != "$last" ] && note "address $addr, route: $(ip -6 route get "$addr" 2>/dev/null | head -1)"
    last=$addr
    if ping -6 -c1 -W1 "$addr" >/dev/null 2>&1; then note "ping ok"; else note "ping lost"; fi
  fi
  sleep 2
done
wait
note "trace ended, written to $OUT"

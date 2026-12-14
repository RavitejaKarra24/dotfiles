#!/usr/bin/env bash

set -u
umask 077

prev_file="${TMPDIR:-/tmp}/sketchybar_net_prev_${UID}"
route_info=$(route -n get default 2>/dev/null)
if [[ ! $route_info =~ interface:[[:space:]]+([^[:space:]]+) ]]; then
  sketchybar --set "$NAME" label="--"
  exit 0
fi
interface=${BASH_REMATCH[1]}
now=$(date +%s)
elapsed=0
previous=0
if [[ -r $prev_file ]] && read -r stamp bytes device < "$prev_file" &&
  [[ $device == "$interface" && $stamp =~ ^[0-9]+$ && $bytes =~ ^[0-9]+$ ]]; then
  elapsed=$((now - stamp))
  previous=$bytes
fi

# Use the link total, not an arbitrary IPv4/IPv6 address row. Tunnel devices
# can omit the hardware address, so count Ibytes from the right on macOS.
if ! read -r current rate < <(netstat -ibn -I "$interface" 2>/dev/null | awk \
  -v elapsed="$elapsed" -v previous="$previous" '
  $3 ~ /^<Link#/ && NF >= 10 && $(NF-4) ~ /^[0-9]+$/ {
    bytes = $(NF-4)
    rate = elapsed > 0 && bytes >= previous ? (bytes - previous) / elapsed : 0
    printf "%s ", bytes
    if (rate >= 1073741824) printf "%.1f GB/s\n", rate / 1073741824
    else if (rate >= 1048576) printf "%.1f MB/s\n", rate / 1048576
    else if (rate >= 1024) printf "%.1f KB/s\n", rate / 1024
    else printf "%d B/s\n", rate
    exit
  }'); then
  sketchybar --set "$NAME" label="--"
  exit 0
fi

printf '%s %s %s\n' "$now" "$current" "$interface" > "$prev_file.$$" && mv -f "$prev_file.$$" "$prev_file"
sketchybar --set "$NAME" label="$rate"

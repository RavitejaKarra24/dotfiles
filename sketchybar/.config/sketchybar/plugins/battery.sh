#!/bin/bash

source "$CONFIG_DIR/colors.sh"

BATTERY_INFO="$(pmset -g batt)"
if [[ $BATTERY_INFO != *InternalBattery* || ! $BATTERY_INFO =~ ([0-9]+)% ]]; then
  sketchybar --set "$NAME" drawing=off
  exit 0
fi
PERCENTAGE=${BASH_REMATCH[1]}

COLOR=$WHITE
case "${PERCENTAGE}" in
[8-9][0-9] | 100)
  ICON=""
  COLOR=$GREEN
  ;;
[3-7][0-9])
  ICON=""
  COLOR=$YELLOW
  ;;
# [3-5][0-9])
#   ICON=""
#   COLOR=$YELLOW
#   ;;
[1-2][0-9])
  ICON=""
  COLOR=$RED
  ;;
*) ICON="" ;;
esac

if [[ $BATTERY_INFO == *"AC Power"* ]]; then
  ICON=""
fi

sketchybar --set "$NAME" drawing=on icon="$ICON" label="${PERCENTAGE}%" icon.color="$COLOR"

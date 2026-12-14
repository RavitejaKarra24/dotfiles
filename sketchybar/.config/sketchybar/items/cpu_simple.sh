#!/bin/bash

# The logical CPU count is stable for the bar's lifetime.
cores=$(sysctl -n hw.logicalcpu 2>/dev/null)
[[ $cores =~ ^[1-9][0-9]*$ ]] || cores=1
cpu_simple=(
  icon=󰻠
  icon.font="$FONT:Bold:16.0"
  icon.color="$BLUE"
  label.font="$FONT:Semibold:12.0"
  label.color="$LABEL_COLOR"
  label="0%"
  padding_right=8
  update_freq=8
  updates=on
  script="\"$PLUGIN_DIR/cpu_simple.sh\" $cores"
)

sketchybar --add item cpu_simple right \
  --set cpu_simple "${cpu_simple[@]}"

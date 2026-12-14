# Share WezTerm's palette without leaving helper variables in the shell.
() {
  local config_file line assignment
  local theme_pattern='^[[:space:]]*local active_theme = "([^"]+)"'
  local MATCH MBEGIN MEND
  local -a match mbegin mend
  if [[ -z $DOTFILES_THEME ]]; then
    for config_file in "$HOME/.wezterm.lua" "$HOME/.dotfiles/wezterm/.wezterm.lua"; do
      [[ -r $config_file ]] || continue
      while IFS= read -r line || [[ -n $line ]]; do
        if [[ $line =~ $theme_pattern ]]; then
          DOTFILES_THEME=$match[1]
          break 2
        fi
      done < "$config_file"
    done
  fi
  export DOTFILES_THEME=${DOTFILES_THEME:-coolnight}

  # .p10k.zsh already supplies defaults when Lua or a color is missing.
  (( $+commands[lua] )) || return 0
  local colors
  colors=$(lua - "$DOTFILES_THEME" "$HOME/.config/wezterm/themes.lua" \
    "$HOME/.dotfiles/wezterm/.config/wezterm/themes.lua" <<'LUA'
for i = 2, #arg do
  local ok, themes = pcall(dofile, arg[i])
  if ok and type(themes) == "table" then
    local selected = themes[arg[1]] or themes.coolnight
    for key, value in pairs(selected and selected.prompt or {}) do
      print(string.upper(key) .. "=" .. tostring(value))
    end
    break
  end
end
LUA
  ) || return 0
  for assignment in "${(@f)colors}"; do
    [[ $assignment == [A-Z_]*=* ]] && typeset -gx "DOTFILES_P10K_$assignment"
  done
}

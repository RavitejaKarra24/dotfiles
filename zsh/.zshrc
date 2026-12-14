typeset -g POWERLEVEL9K_INSTANT_PROMPT=off
typeset -U path PATH fpath FPATH
export EDITOR=nvim VISUAL=nvim

# Interactive shells started by editors may never have read .zprofile.
if [[ -x /opt/homebrew/bin/brew ]]; then
  path=(/opt/homebrew/bin /opt/homebrew/sbin $path)
  fpath=(/opt/homebrew/share/zsh/site-functions $fpath)
fi
[[ -d "$HOME/.grok/completions/zsh" ]] && fpath=("$HOME/.grok/completions/zsh" $fpath)

# Keep manual `brew upgrade` checks fresh, even in a shell opened by Brew.
unset HOMEBREW_AUTO_UPDATE_CHECKED HOMEBREW_AUTO_UPDATE_COMMAND
unset HOMEBREW_AUTO_UPDATING HOMEBREW_COMMAND_DEPTH HOMEBREW_API_UPDATED
unset HOMEBREW_BREW_FILE HOMEBREW_PATH
export HOMEBREW_AUTO_UPDATE_SECS=0 HOMEBREW_API_AUTO_UPDATE_SECS=0

export ZSH="$HOME/.oh-my-zsh"
ZSH_THEME="powerlevel10k/powerlevel10k"
plugins=(git web-search zsh-autosuggestions zsh-syntax-highlighting)
HISTFILE=$HOME/.zhistory
[[ ! -r "$ZSH/oh-my-zsh.sh" ]] || source "$ZSH/oh-my-zsh.sh"
[[ ! -r ~/.config/zsh/theme.zsh ]] || source ~/.config/zsh/theme.zsh
[[ ! -r ~/.p10k.zsh ]] || source ~/.p10k.zsh

# Atuin is primary. Override Oh My Zsh's larger native history defaults.
SAVEHIST=5000
HISTSIZE=5000
setopt share_history hist_expire_dups_first hist_ignore_dups hist_ignore_space hist_verify
bindkey '^[[A' history-search-backward
bindkey '^[[B' history-search-forward

[[ ! -s "$HOME/.config/envman/load.sh" ]] || source "$HOME/.config/envman/load.sh"
[[ -d "$HOME/go/bin" ]] && path+=("$HOME/go/bin")
[[ -d "$HOME/.lmstudio/bin" ]] && path+=("$HOME/.lmstudio/bin")
[[ -d /opt/homebrew/anaconda3/bin ]] && path=(/opt/homebrew/anaconda3/bin $path)

# Keep credentials out of the repository.
[[ ! -r ~/.zshrc.secrets ]] || source ~/.zshrc.secrets

if [[ -r "$HOME/Downloads/google-cloud-sdk/path.zsh.inc" ]]; then
  source "$HOME/Downloads/google-cloud-sdk/path.zsh.inc"
fi
if [[ -r "$HOME/Downloads/google-cloud-sdk/completion.zsh.inc" ]]; then
  source "$HOME/Downloads/google-cloud-sdk/completion.zsh.inc"
fi

export BUN_INSTALL="${BUN_INSTALL:-$HOME/.bun}"
[[ -d "$BUN_INSTALL/bin" ]] && path=("$BUN_INSTALL/bin" $path)
[[ ! -s "$BUN_INSTALL/_bun" ]] || source "$BUN_INSTALL/_bun"
[[ -d "$HOME/.local/share/solana/install/active_release/bin" ]] && path=("$HOME/.local/share/solana/install/active_release/bin" $path)
[[ -d "$HOME/.npm-global/bin" ]] && path=("$HOME/.npm-global/bin" $path)
[[ -d /opt/homebrew/bin ]] && path=(/opt/homebrew/bin $path)
[[ -d "$HOME/.local/bin" ]] && path=("$HOME/.local/bin" $path)
[[ -d "$HOME/.antigravity-ide/antigravity-ide/bin" ]] && path=("$HOME/.antigravity-ide/antigravity-ide/bin" $path)

# Avoid loading NVM just to rediscover Homebrew Node. When NVM has a
# version installed, keep its usual default alias and .nvmrc selection.
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
if [[ -s "$NVM_DIR/nvm.sh" ]]; then
  _load_nvm() {
    unfunction _load_nvm nvm node npm npx 2>/dev/null
    source "$NVM_DIR/nvm.sh"
    [[ ! -s "$NVM_DIR/bash_completion" ]] || source "$NVM_DIR/bash_completion"
  }
  nvm() { _load_nvm; nvm "$@"; }
  if [[ -d "$NVM_DIR/versions/node" || -d "$NVM_DIR/versions/io.js" ||
        -e "$NVM_DIR/alias/default" ]] || (( ! $+commands[node] )); then
    node() { _load_nvm; node "$@"; }
    npm()  { _load_nvm; npm "$@"; }
    npx()  { _load_nvm; npx "$@"; }
  fi
fi

# Prefer the matching files shipped with fzf. Atuin binds Ctrl-R last.
if (( $+commands[fzf] )); then
  fzf_shell=${commands[fzf]:A:h:h}/shell
  if [[ -r $fzf_shell/key-bindings.zsh && -r $fzf_shell/completion.zsh ]]; then
    source "$fzf_shell/key-bindings.zsh"
    source "$fzf_shell/completion.zsh"
  else
    source <(fzf --zsh)
  fi
  unset fzf_shell
fi
if (( $+commands[atuin] )); then
  eval "$(atuin init zsh)"
fi
if (( $+commands[eza] )); then
  alias ls="eza --icons=always"
fi
if (( $+commands[zoxide] )); then
  eval "$(zoxide init zsh)"
  (( $+functions[z] )) && alias cd=z
fi

if [[ $TERM_PROGRAM == kiro ]] && (( $+commands[kiro] )); then
  if kiro_init=$(kiro --locate-shell-integration-path zsh) && [[ -r $kiro_init ]]; then
    source "$kiro_init"
  fi
  unset kiro_init
fi

alias n=nvim lg=lazygit bt=btop

function cursor() {
  if (( $# == 0 )); then
    open -a "Cursor"
  elif (( $+commands[cursor] )); then
    command cursor "$@"
  else
    local arg
    local -a paths
    for arg in "$@"; do
      paths+=("${arg:a}")
    done
    open -a "Cursor" "${paths[@]}"
  fi
}

function y() {
  local tmp cwd
  tmp=$(mktemp "${TMPDIR:-/tmp}/yazi-cwd.XXXXXXXX") || return 1
  {
    yazi "$@" --cwd-file="$tmp" || return $?
    cwd=$(<"$tmp")
    if [[ -n $cwd && $cwd != $PWD ]]; then
      builtin cd -- "$cwd"
    fi
  } always {
    rm -f -- "$tmp"
  }
}

codex-personal() {
  CODEX_HOME="$HOME/.codex-accounts/personal" command codex "$@"
}

codex-work() {
  CODEX_HOME="$HOME/.codex-accounts/work" command codex "$@"
}

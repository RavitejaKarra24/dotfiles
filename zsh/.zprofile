# Keep non-interactive login shells usable on both Apple Silicon and Intel.
typeset -U path PATH fpath FPATH
for brew_bin in /opt/homebrew/bin/brew /usr/local/bin/brew; do
  [[ -x $brew_bin ]] || continue
  eval "$("$brew_bin" shellenv zsh)"
  break
done
unset brew_bin

[[ -d "$HOME/.local/share/solana/install/active_release/bin" ]] && path=("$HOME/.local/share/solana/install/active_release/bin" $path)
[[ -d "$HOME/.local/bin" ]] && path=("$HOME/.local/bin" $path)

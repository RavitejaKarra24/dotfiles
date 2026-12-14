export XDG_CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"

if [[ -d "$HOME/.local/bin" && ":$PATH:" != *":$HOME/.local/bin:"* ]]; then
    export PATH="$HOME/.local/bin:$PATH"
fi
if [[ -d "$HOME/.lmstudio/bin" && ":$PATH:" != *":$HOME/.lmstudio/bin:"* ]]; then
    export PATH="$PATH:$HOME/.lmstudio/bin"
fi
[[ ! -r "$HOME/.cargo/env" ]] || source "$HOME/.cargo/env"

[[ $- == *i* ]] || return 0
[[ ! -r "$HOME/.bash-preexec.sh" ]] || source "$HOME/.bash-preexec.sh"
if command -v atuin >/dev/null; then
    eval "$(atuin init bash)"
fi
if [[ ${TERM_PROGRAM:-} == kiro ]] && command -v kiro >/dev/null; then
    if kiro_init="$(kiro --locate-shell-integration-path bash)" && [[ -r "$kiro_init" ]]; then
        # shellcheck disable=SC1090
        source "$kiro_init"
    fi
    unset kiro_init
fi

#!/usr/bin/env bash

set -Eeuo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
DRY_RUN=0
ALL_PACKAGES=(
    zsh bash git wezterm nvim ghostty aerospace sketchybar lazygit
    yazi btop atuin zed agents codex pi
)
PACKAGES=("${ALL_PACKAGES[@]}")
STOW_ARGS=(
    --no-folding
    '--ignore=(^|/)\.DS_Store$'
    '--ignore=(^|/)node_modules($|/)'
    '--ignore=(^|/)\.env$'
    '--ignore=(^|/)(auth|trust|models-store)\.json$'
    '--ignore=.*\.(log|tmp|bak|swp|swo)$'
)

is_known_package() {
    local candidate="$1"
    local known
    for known in "${ALL_PACKAGES[@]}"; do
        [[ "$candidate" == "$known" ]] && return 0
    done
    return 1
}

while (($# > 0)); do
    case "$1" in
    --dry-run) DRY_RUN=1 ;;
    -h | --help)
        echo "Usage: $0 [--dry-run] [package...]"
        echo "Removes the stow-managed symlinks. Packages and application data stay."
        exit 0
        ;;
    --)
        shift
        break
        ;;
    -*)
        echo "Unknown option: $1" >&2
        exit 2
        ;;
    *) break ;;
    esac
    shift
done
if (($# > 0)); then
    PACKAGES=("$@")
fi

for package in "${PACKAGES[@]}"; do
    if ! is_known_package "$package" || [[ ! -d "$ROOT/$package" ]]; then
        echo "Unknown package: $package" >&2
        exit 2
    fi
done

if ! command -v stow >/dev/null 2>&1; then
    echo "GNU Stow is required to remove managed links." >&2
    exit 1
fi

for package in "${PACKAGES[@]}"; do
    args=(--delete --verbose -d "$ROOT" -t "$HOME" "${STOW_ARGS[@]}" "$package")
    if ((DRY_RUN == 1)); then
        output="$(mktemp "${TMPDIR:-/tmp}/dotfiles-unstow-output.XXXXXX")"
        if ! stow --simulate "${args[@]}" >"$output" 2>&1; then
            cat "$output" >&2
            rm -f -- "$output"
            exit 1
        fi
        count="$(awk '/^UNLINK:/ { n++ } END { print n + 0 }' "$output")"
        printf '%s: %s managed links would be removed\n' "$package" "$count"
        rm -f -- "$output"
    else
        stow "${args[@]}"
    fi
done

if ((DRY_RUN == 1)); then
    echo "Dry run complete; no links were removed."
else
    echo "Dotfile links removed. Packages and application data were left intact."
fi

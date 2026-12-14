#!/usr/bin/env bash

set -Eeuo pipefail

APPLY=0
MANIFEST=""

while (($# > 0)); do
    case "$1" in
    --apply) APPLY=1 ;;
    --manifest)
        if (($# < 2)) || [[ -z "$2" || "$2" == -* ]]; then
            echo "Missing value for --manifest" >&2
            exit 2
        fi
        MANIFEST="$2"
        shift
        ;;
    --manifest=*)
        MANIFEST="${1#*=}"
        if [[ -z "$MANIFEST" ]]; then
            echo "Missing value for --manifest" >&2
            exit 2
        fi
        ;;
    -h | --help)
        echo "Usage: $0 [--manifest PATH] [--apply]"
        echo "Without --apply, prints and verifies the restore plan."
        exit 0
        ;;
    *)
        echo "Unknown argument: $1" >&2
        exit 2
        ;;
    esac
    shift
done

if [[ -z "$MANIFEST" && -d "$HOME/.dotfiles-backup" ]]; then
    MANIFEST="$(find "$HOME/.dotfiles-backup" -mindepth 2 -maxdepth 2 -name manifest.tsv -type f 2>/dev/null | sort | tail -1 || true)"
fi
[[ -f "$MANIFEST" ]] || {
    echo "No backup manifest found. Pass --manifest PATH." >&2
    exit 1
}

echo "Manifest: $MANIFEST"
while IFS=$'\t' read -r target backup type checksum || [[ -n "$target" ]]; do
    [[ "$target" == "target" && "$backup" == "backup" ]] && continue
    if [[ "$target" != /* || "$backup" != /* || -z "$checksum" ]]; then
        echo "Invalid restore manifest entry: $target" >&2
        exit 1
    fi
    # Check every parent before consuming the first backup. A missing directory
    # is fine, but mkdir -p cannot repair a file in the middle of a path.
    parent="${target%/*}"
    while [[ -n "$parent" && "$parent" != "$HOME" ]]; do
        if [[ (-e "$parent" || -L "$parent") && ! -d "$parent" ]] ||
            [[ "$parent" == "$HOME"/* && -L "$parent" ]]; then
            echo "Invalid restore parent: $parent" >&2
            exit 1
        fi
        parent="${parent%/*}"
    done
    [[ -e "$backup" || -L "$backup" ]] || {
        echo "Missing backup: $backup" >&2
        exit 1
    }
    if [[ "$checksum" != "-" ]]; then
        if [[ ! -f "$backup" || -L "$backup" ]]; then
            echo "Expected regular file backup for checksum verification: $backup" >&2
            exit 1
        fi
        actual="$(shasum -a 256 "$backup" | awk '{print $1}')"
        [[ "$actual" == "$checksum" ]] || {
            echo "Checksum mismatch: $backup" >&2
            exit 1
        }
    fi
    if [[ -e "$target" || -L "$target" ]]; then
        echo "Refusing to overwrite existing target: $target" >&2
        exit 1
    fi
    printf '%s <- %s (%s)\n' "$target" "$backup" "$type"
done <"$MANIFEST"

if ((APPLY == 0)); then
    echo "Restore plan verified. Re-run with --apply after unstowing affected packages."
    exit 0
fi

while IFS=$'\t' read -r target backup _type _checksum || [[ -n "$target" ]]; do
    [[ "$target" == "target" && "$backup" == "backup" ]] && continue
    mkdir -p -- "$(dirname "$target")"
    mv -- "$backup" "$target"
done <"$MANIFEST"

echo "Backup restored successfully."

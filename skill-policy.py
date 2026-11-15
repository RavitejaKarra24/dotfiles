#!/usr/bin/env python3
"""Check or restore `disable-model-invocation: true` on skills listed in skill-policy.txt."""

import argparse
import os
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
HOME = Path.home()
DEFAULT_ROOTS = [
    HOME / ".agents/skills",
    HOME / ".pi/agent/skills",
    HOME / ".codex/skills",
]
FRONTMATTER = re.compile(r"---\n(.*?)\n---\n", re.S)
FLAG = re.compile(r"^disable-model-invocation:\s*(\S+)\s*$", re.M)


def read_policy(path):
    names = []
    for line in path.read_text().splitlines():
        line = line.split("#", 1)[0].strip()
        if line:
            names.append(line)
    return names


def skill_files(roots):
    """Map skill name to the real SKILL.md paths that declare it."""
    found = {}
    for root in roots:
        for directory, subdirs, files in os.walk(root, followlinks=True):
            # Hidden folders hold tool-managed skills, e.g. Codex's ~/.codex/skills/.system.
            subdirs[:] = [d for d in subdirs if d != "node_modules" and not d.startswith(".")]
            if "SKILL.md" not in files:
                continue
            path = Path(directory, "SKILL.md")
            if not path.exists():
                print(f"broken link, skipped: {path}")
                continue
            match = FRONTMATTER.match(path.read_text())
            name = match and re.search(r"^name:\s*(\S+)\s*$", match.group(1), re.M)
            if name:
                found.setdefault(name.group(1).strip("'\""), set()).add(path.resolve())
    return found


def is_explicit(path):
    match = FRONTMATTER.match(path.read_text())
    flag = match and FLAG.search(match.group(1))
    return bool(flag) and flag.group(1).strip("'\"").lower() == "true"


def set_explicit(path):
    text = path.read_text()
    match = FRONTMATTER.match(text)
    body = FLAG.sub("", match.group(1)).rstrip("\n")
    body = re.sub(r"^user-invocable:\s*false\s*\n?", "", body, flags=re.M).rstrip("\n")
    path.write_text(f"---\n{body}\ndisable-model-invocation: true\n---\n{text[match.end():]}")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--apply", action="store_true", help="restore missing flags")
    parser.add_argument("--policy", type=Path, default=ROOT / "skill-policy.txt")
    parser.add_argument("--root", type=Path, action="append", help="skill root to scan (repeatable)")
    args = parser.parse_args()

    policy = read_policy(args.policy)
    found = skill_files(args.root or DEFAULT_ROOTS)
    missing = [name for name in policy if name not in found]
    drifted = sorted(
        path for name in policy for path in found.get(name, ()) if not is_explicit(path)
    )

    for name in missing:
        print(f"listed but not installed: {name} (remove it from {args.policy.name})")
    for path in drifted:
        if args.apply:
            set_explicit(path)
            print(f"restored: {path}")
        else:
            print(f"model-visible but listed as call-by-name: {path}")

    if missing or (drifted and not args.apply):
        if drifted and not args.apply:
            print(f"Run {Path(__file__).name} --apply to restore the flags.")
        return 1
    print(f"Skill policy OK: {len(policy)} call-by-name skills.")
    return 0


if __name__ == "__main__":
    sys.exit(main())

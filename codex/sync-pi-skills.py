#!/usr/bin/env python3
"""Preview or apply native Codex aliases to current, enabled Pi skill sources."""

import argparse
import importlib.util
import os
import re
import sys
from datetime import datetime
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--apply",
        action="store_true",
        help="Apply aliases; preserve replaced entries in a timestamped backup",
    )
    args = parser.parse_args()
    source = (
        Path(__file__).resolve().parent
        / ".codex/skills/skill-router/scripts/select_skills.py"
    )
    spec = importlib.util.spec_from_file_location("pi_skill_router", source)
    router = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = router
    spec.loader.exec_module(router)
    pi = (
        Path(os.environ.get("PI_CODING_AGENT_DIR") or Path.home() / ".pi/agent")
        .expanduser()
        .resolve()
    )
    codex = (
        Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")
        .expanduser()
        .resolve()
    )
    settings = router.read_config(pi / "settings.json")
    # Pi discovers ~/.agents/skills natively; shared skills are not linked
    # into pi/skills, so include that root directly.
    roots = [pi / "skills", Path.home() / ".agents/skills"]
    for entry in settings.get("skills", []):
        if isinstance(entry, str) and entry and not entry.startswith(("-", "!")):
            roots.append(router.resource_path(entry.removeprefix("+"), pi))
    candidates = {
        path.resolve() for root in roots for path in router.walk_skill_files(root)
    }
    # Root cwd avoids importing a particular project's skill overrides.
    active = router.discover_skills(Path(Path.cwd().anchor))
    aliases = {
        skill.name: skill.path.parent
        for skill in active
        if skill.path in candidates and skill.path.name == "SKILL.md"
    }
    aliases["skill-router"] = source.parent.parent
    if any(not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", name) for name in aliases):
        raise ValueError("Unsupported native skill alias name")
    changes = [
        (codex / "skills" / name, target)
        for name, target in sorted(aliases.items())
        if (codex / "skills" / name).resolve() != target.resolve()
    ]
    print(f"Active Pi/native aliases: {len(aliases)}; changes: {len(changes)}")
    for path, target in changes:
        print(f"{path} -> {target}")
    if not args.apply:
        print("Preview only. Pass --apply to update aliases; nothing is removed.")
        return
    backup = (
        codex / "backups" / ("pi-skills-" + datetime.now().strftime("%Y%m%dT%H%M%S%f"))
    )
    for path, target in changes:
        if path.exists() or path.is_symlink():
            backup.mkdir(parents=True, exist_ok=True, mode=0o700)
            path.rename(backup / path.name)
        path.parent.mkdir(parents=True, exist_ok=True)
        # Codex 0.164 skips Stow's symlinked SKILL.md files: point to the
        # canonical source directory, not a directory of file-level links.
        path.symlink_to(target.resolve(), target_is_directory=True)
    if backup.exists():
        print(f"Replaced entries preserved in: {backup}")
    print(
        "Aliases updated. Restart Codex to refresh discovery. Removed/disabled aliases are not deleted; the router filters them."
    )


if __name__ == "__main__":
    main()

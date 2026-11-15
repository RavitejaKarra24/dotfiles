#!/usr/bin/env python3
"""Check native Codex skill discovery without creating a thread or model request."""

import importlib.util
import json
import os
import select
import subprocess
import sys
import time
from pathlib import Path


def native_skills():
    process = subprocess.Popen(
        ["codex", "app-server", "--stdio"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
        text=True,
        bufsize=1,
    )

    def send(message):
        process.stdin.write(json.dumps(message) + "\n")
        process.stdin.flush()

    def response(request_id):
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            remaining = max(0, deadline - time.monotonic())
            if not select.select([process.stdout], [], [], remaining)[0]:
                break
            line = process.stdout.readline()
            if not line:
                raise RuntimeError("Codex app server exited before responding")
            message = json.loads(line)
            if message.get("id") == request_id:
                if "error" in message:
                    raise RuntimeError(str(message["error"]))
                return message["result"]
        raise TimeoutError("Codex local app-server response timed out")

    try:
        send(
            {
                "jsonrpc": "2.0",
                "id": 1,
                "method": "initialize",
                "params": {
                    "clientInfo": {"name": "pi-config-sync-check", "version": "1.0.0"},
                    "capabilities": {"experimentalApi": True},
                },
            }
        )
        response(1)
        send({"jsonrpc": "2.0", "method": "initialized"})
        send(
            {
                "jsonrpc": "2.0",
                "id": 2,
                "method": "skills/list",
                "params": {"cwds": [str(Path.home())], "forceReload": True},
            }
        )
        return response(2)
    finally:
        process.terminate()
        try:
            process.wait(timeout=3)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
        process.stdin.close()
        process.stdout.close()


def main():
    result = native_skills()
    skills = []
    for group in result.get("data", []):
        if group.get("errors"):
            raise RuntimeError(f"Skill discovery errors: {group['errors']}")
        skills.extend(group.get("skills", []))
    print(f"Native Codex discovery: {len(skills)} skills; no discovery errors")
    for name in [
        "frontend-design-guidelines",
        "brand-design",
        "android-kotlin",
        "browser-tools",
        "skill-router",
        "hatch-pet",
        "design-taste",
    ]:
        matches = [skill for skill in skills if skill.get("name") == name]
        print(
            name
            + ": "
            + json.dumps(
                [
                    {"path": skill["path"], "enabled": skill.get("enabled")}
                    for skill in matches
                ]
            )
        )
    source = (
        Path(__file__).resolve().parent
        / ".codex/skills/skill-router/scripts/select_skills.py"
    )
    spec = importlib.util.spec_from_file_location("verified_skill_router", source)
    router = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = router
    spec.loader.exec_module(router)
    home = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex").expanduser()
    enabled = {
        Path(skill["path"]).resolve() for skill in skills if skill.get("enabled")
    }
    expected = {
        skill.path
        for skill in router.discover_skills(Path.home())
        if (home / "skills" / skill.name / "SKILL.md").is_file()
        and (home / "skills" / skill.name / "SKILL.md").resolve() == skill.path
    }
    missing = expected - enabled
    if missing:
        raise RuntimeError(
            "Active native aliases missing from Codex: "
            + ", ".join(map(str, sorted(missing)))
        )
    config = router.read_config(home / "config.toml", toml=True)
    disabled = {
        router.resource_path(entry["path"], home)
        for entry in config.get("skills", {}).get("config", [])
        if entry.get("enabled") is False
    }
    if disabled & enabled:
        raise RuntimeError("Codex enabled explicitly disabled skill paths")
    print(f"Verified {len(expected)} active native aliases and disabled-path handling")
    return skills


if __name__ == "__main__":
    main()

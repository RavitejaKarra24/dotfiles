#!/usr/bin/env python3
"""Rank active local skills for a task without injecting the full catalog."""

from __future__ import annotations

import argparse
import json
import math
import os
import re
import subprocess
import tomllib
from dataclasses import dataclass
from pathlib import Path

WORD_RE = re.compile(r"[a-z0-9]+")
STOP_WORDS = {
    "a",
    "an",
    "and",
    "are",
    "as",
    "at",
    "be",
    "by",
    "do",
    "for",
    "from",
    "how",
    "i",
    "in",
    "is",
    "it",
    "make",
    "my",
    "of",
    "on",
    "or",
    "the",
    "this",
    "to",
    "use",
    "want",
    "when",
    "with",
}


@dataclass(frozen=True)
class Skill:
    name: str
    description: str
    path: Path
    disable_model_invocation: bool = False


def normalize(text: str):
    return " ".join(WORD_RE.findall(text.lower()))


def terms(text: str):
    return [term for term in WORD_RE.findall(text.lower()) if term not in STOP_WORDS]


def unquote(value: str):
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in {'"', "'"}:
        return value[1:-1]
    return value


def parse_frontmatter(path: Path):
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return None

    if not text.startswith("---"):
        return None

    parts = text.split("---", 2)
    if len(parts) < 3:
        return None

    lines = parts[1].splitlines()
    values: dict[str, str] = {}
    index = 0
    while index < len(lines):
        match = re.match(r"^([A-Za-z0-9_-]+):\s*(.*)$", lines[index])
        if not match:
            index += 1
            continue

        key, value = match.groups()
        if value in {">", ">-", "|", "|-"}:
            block: list[str] = []
            index += 1
            while index < len(lines) and (
                not lines[index].strip() or lines[index][:1].isspace()
            ):
                block.append(lines[index].strip())
                index += 1
            values[key] = " ".join(part for part in block if part)
            continue

        value = unquote(value)
        index += 1
        if key == "description":
            continuation: list[str] = []
            while index < len(lines) and lines[index][:1].isspace():
                continuation.append(lines[index].strip())
                index += 1
            if continuation:
                value = " ".join([value, *continuation])
        values[key] = value

    name = values.get("name", "").strip()
    description = values.get("description", "").strip()
    if not name or not description:
        return None
    disabled = unquote(values.get("disable-model-invocation", "false").split("#", 1)[0])
    return Skill(
        name=name,
        description=description,
        path=path.resolve(),
        disable_model_invocation=disabled.lower() == "true",
    )


def project_skill_roots(cwd: Path):
    cwd = cwd.expanduser().resolve()
    try:
        result = subprocess.run(
            ["git", "-C", str(cwd), "rev-parse", "--show-toplevel"],
            check=True,
            capture_output=True,
            text=True,
        )
        boundary = Path(result.stdout.strip()).resolve()
    except (OSError, subprocess.CalledProcessError):
        boundary = cwd.anchor and Path(cwd.anchor) or cwd

    roots: list[Path] = []
    current = cwd.resolve()
    while True:
        # The home catalog is global, even without a repository boundary.
        if current != Path.home().resolve():
            roots.append(current / ".agents" / "skills")
        if current == boundary or current.parent == current:
            break
        current = current.parent
    return roots


def walk_skill_files(root: Path):
    if root.is_file():
        if root.suffix.lower() == ".md":
            yield root
        return
    if not root.is_dir():
        return

    visited_dirs: set[Path] = set()
    for directory, dirnames, filenames in os.walk(root, followlinks=True):
        dirnames[:] = sorted(
            name
            for name in dirnames
            if not name.startswith(".") and name != "node_modules"
        )
        resolved_directory = Path(directory).resolve()
        if resolved_directory in visited_dirs:
            dirnames[:] = []
            continue
        visited_dirs.add(resolved_directory)
        if "SKILL.md" in filenames:
            # Pi treats this as a skill root; nested references are not a
            # second implicit skill catalog.
            dirnames[:] = []
            yield Path(directory) / "SKILL.md"


def read_config(path: Path, *, toml=False):
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return {}
    # Invalid/unreadable configuration must not silently re-enable skills.
    data = tomllib.loads(text) if toml else json.loads(text)
    if not isinstance(data, dict):
        # A malformed config value, rather than an invalid caller argument.
        raise ValueError(f"Expected a configuration object in {path}")  # noqa: TRY004
    return data


def resource_path(value: str, base: Path):
    path = Path(value).expanduser()
    return (base / path).resolve()


def within(path: Path, root: Path):
    return path == root or root in path.parents


def unique_skills(skills):
    seen_names: set[str] = set()
    seen_paths: set[Path] = set()
    for skill in skills:
        name = skill.name.casefold()
        path = skill.path.resolve()
        if name not in seen_names and path not in seen_paths:
            seen_names.add(name)
            seen_paths.add(path)
            yield skill


def plugin_skill_roots(codex_home: Path, config: dict):
    """Only enabled plugin identities, one (newest cached) version each."""
    for identity, options in sorted(config.get("plugins", {}).items()):
        if not isinstance(options, dict) or options.get("enabled") is not True:
            continue
        name, separator, marketplace = identity.partition("@")
        if not separator or not all(
            re.fullmatch(r"[A-Za-z0-9_-][A-Za-z0-9_.-]*", part)
            for part in (name, marketplace)
        ):
            continue
        cache = codex_home / "plugins" / "cache" / marketplace / name
        if not cache.is_dir():
            continue
        versions = [
            entry
            for entry in cache.iterdir()
            if entry.is_dir() and re.fullmatch(r"v?\d[\w.+-]*", entry.name)
        ]
        if not versions:
            continue
        # Natural order: 1.10 follows 1.9, independent of directory traversal order.
        version = max(
            versions,
            key=lambda path: tuple(
                (1, int(part)) if part.isdigit() else (0, part)
                for part in re.split(r"(\d+)", path.name.removeprefix("v"))
            ),
        )
        manifest = read_config(version / ".codex-plugin" / "plugin.json")
        paths = manifest.get("skills", ["./skills"])
        if isinstance(paths, str):
            paths = [paths]
        if not isinstance(paths, list):
            continue
        for value in paths:
            if isinstance(value, str):
                root = resource_path(value, version)
                if within(root, version.resolve()):
                    yield root


def discover_skills(cwd: Path):
    codex_home = (
        Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")
        .expanduser()
        .resolve()
    )
    # Verified in Pi 1.4.0's config.js and environment-variables.md.
    pi_home = (
        Path(os.environ.get("PI_CODING_AGENT_DIR") or Path.home() / ".pi/agent")
        .expanduser()
        .resolve()
    )
    pi_config = read_config(pi_home / "settings.json")
    codex_config = read_config(codex_home / "config.toml", toml=True)
    roots = [pi_home / "skills"]
    excluded_roots: list[Path] = []
    excluded_names: set[str] = set()
    for entry in pi_config.get("skills", []):
        if not isinstance(entry, str) or not entry or entry.startswith("!"):
            continue
        value = entry[1:] if entry.startswith(("+", "-")) else entry
        if not value:
            continue
        root = resource_path(value, pi_home)
        if entry.startswith("-"):
            excluded_roots.append(root)
            # Keep exclusions effective even if the Pi copy was removed.
            if root.name == "SKILL.md":
                name = root.parent.name
            elif root.suffix.lower() == ".md":
                name = root.stem
            else:
                name = root.name
            excluded_names.add(name.casefold())
            for path in walk_skill_files(root):
                skill = parse_frontmatter(path)
                if skill:
                    excluded_names.add(skill.name.casefold())
        else:
            roots.append(root)

    disabled_paths = [
        resource_path(entry["path"], codex_home)
        for entry in codex_config.get("skills", {}).get("config", [])
        if isinstance(entry, dict)
        and entry.get("enabled") is False
        and isinstance(entry.get("path"), str)
    ]
    roots.extend([codex_home / "skills", Path.home() / ".agents/skills"])
    roots.extend(plugin_skill_roots(codex_home, codex_config))

    skills: list[Skill] = []
    # Collect excluded identities before project discovery, including alias paths.
    global_skills: list[Skill] = []
    for root in roots:
        for path in walk_skill_files(root):
            skill = parse_frontmatter(path)
            if skill:
                global_skills.append(skill)
                if any(within(skill.path, blocked) for blocked in excluded_roots):
                    excluded_names.add(skill.name.casefold())
    excluded_paths = {
        skill.path for skill in global_skills if skill.name.casefold() in excluded_names
    }

    for root in project_skill_roots(cwd):
        for path in walk_skill_files(root):
            skill = parse_frontmatter(path)
            if not skill:
                continue
            # A local copy may override a global exclusion; a link back to the
            # disabled global file is not a project-owned override.
            owned = within(skill.path, root.parent.parent.resolve())
            excluded = skill.name.casefold() in excluded_names or any(
                within(skill.path, blocked) for blocked in excluded_roots
            )
            global_alias = skill.path in excluded_paths and path != skill.path
            if excluded and (not owned or global_alias):
                continue
            skills.append(skill)
    skills.extend(
        skill for skill in global_skills if skill.name.casefold() not in excluded_names
    )
    return list(
        unique_skills(
            skill
            for skill in skills
            if not any(within(skill.path, blocked) for blocked in disabled_paths)
        )
    )


def explicitly_invoked(skill: Skill, query: str):
    name = re.escape(skill.name)
    if re.search(
        rf"(?<![\w/])(?:\$|/(?:skill:)?){name}(?![\w-])", query, re.IGNORECASE
    ):
        return True
    if skill.name.casefold() == "caveman":
        return bool(
            re.search(
                r"\bcaveman mode\b|\btalk like (?:a )?caveman\b", query, re.IGNORECASE
            )
        )
    if skill.name.casefold() == "i-have-adhd":
        return bool(
            re.search(
                r"\b(?:use|enable|activate|turn on) (?:i-have-adhd|adhd mode)\b",
                query,
                re.IGNORECASE,
            )
        )
    return False


def rank_skills(skills: list[Skill], query: str):
    # Precedence is settled before scoring or gating: stale descriptions never
    # outscore the active copy, even when the active copy is explicit-only.
    skills = [
        skill
        for skill in unique_skills(skills)
        if not (
            skill.disable_model_invocation
            or skill.name.casefold() in {"caveman", "i-have-adhd"}
        )
        or explicitly_invoked(skill, query)
    ]
    query_terms = terms(query)
    if not query_terms:
        return []

    document_frequency: dict[str, int] = {}
    searchable: list[tuple[Skill, list[str], list[str]]] = []
    for skill in skills:
        name_terms = terms(skill.name.replace("-", " "))
        description_terms = terms(skill.description)
        searchable.append((skill, name_terms, description_terms))
        for term in set(name_terms + description_terms):
            document_frequency[term] = document_frequency.get(term, 0) + 1

    total = max(len(skills), 1)
    normalized_query = normalize(query)
    ranked: list[tuple[float, Skill]] = []
    for skill, name_terms, description_terms in searchable:
        normalized_name = normalize(skill.name.replace("-", " "))
        normalized_description = normalize(skill.description)
        name_counts = {term: name_terms.count(term) for term in set(name_terms)}
        description_counts = {
            term: description_terms.count(term) for term in set(description_terms)
        }
        score = 0.0

        if normalized_name and normalized_name in normalized_query:
            score += 18.0

        for term in query_terms:
            frequency = document_frequency.get(term, 0)
            inverse_frequency = math.log((total + 1) / (frequency + 1)) + 1
            score += 7.0 * inverse_frequency * min(name_counts.get(term, 0), 2)
            score += 2.2 * inverse_frequency * min(description_counts.get(term, 0), 3)

            if len(term) >= 4 and term not in name_counts and term in normalized_name:
                score += 2.0
            if (
                len(term) >= 5
                and term not in description_counts
                and term in normalized_description
            ):
                score += 0.6

        matched_terms = sum(
            1
            for term in set(query_terms)
            if term in name_counts or term in description_counts
        )
        score += 1.5 * matched_terms * matched_terms / len(set(query_terms))

        if score > 0:
            ranked.append((score, skill))

    ranked.sort(key=lambda item: (-item[0], item[1].name, str(item[1].path)))
    return ranked


def main():
    parser = argparse.ArgumentParser(
        description="Find the installed skills most relevant to a task."
    )
    parser.add_argument("query", nargs="*", help="Task or focused capability query")
    parser.add_argument(
        "--cwd", type=Path, default=Path.cwd(), help="Project directory"
    )
    parser.add_argument("--limit", type=int, default=6, help="Maximum matches")
    parser.add_argument(
        "--all", action="store_true", help="List every discovered skill"
    )
    args = parser.parse_args()

    if not args.query and not args.all:
        parser.error("a query is required unless --all is used")
    try:
        skills = discover_skills(args.cwd)
    except (OSError, ValueError) as error:
        parser.error(f"Cannot discover active skills: {error}")
    if args.all:
        ranked = [(0.0, skill) for skill in sorted(skills, key=lambda item: item.name)]
    else:
        ranked = rank_skills(skills, " ".join(args.query))[: max(args.limit, 1)]

    if not ranked:
        print("No matching installed skills found.")
        return

    print(f"Discovered {len(skills)} skills; showing {len(ranked)} match(es):")
    for score, skill in ranked:
        score_text = "" if args.all else f" score={score:.2f}"
        print(f"\n- {skill.name}{score_text}")
        print(f"  path: {skill.path}")
        print(f"  description: {skill.description}")


if __name__ == "__main__":
    main()

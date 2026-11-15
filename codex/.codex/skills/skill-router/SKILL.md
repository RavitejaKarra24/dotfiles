---
name: skill-router
description: Select relevant active project, Pi, and Codex skills on demand without injecting the full catalog into every thread. Use when routing a task to specialist skills.
---

# Dynamic Skill Router

Codex is configured with `skills.include_instructions = false`. Installed skills remain enabled and explicitly invokable, but their metadata is not added to every thread.

## Route a task

Run the bundled selector (Python 3.11+, standard library only) with the user's request and any detected project stack:

```bash
python3 ~/.codex/skills/skill-router/scripts/select_skills.py \
  --cwd "$PWD" \
  "<task and project stack>"
```

The selector searches in this precedence order:

1. Project `.agents/skills` directories, nearest working directory first, through the repository root (through ancestors if Git is unavailable). The home `.agents/skills` directory always remains global.
2. Pi's active `<agent-dir>/skills`, recursively, then positive extra skill files/directories from `<agent-dir>/settings.json` (`skills` entries, plain paths or `+path`). Relative entries resolve from the agent directory; `~` and absolute paths work.
3. Legacy `~/.codex/skills`.
4. Shared `~/.agents/skills`.
5. Only Codex plugins explicitly enabled by `[plugins."name@marketplace"]` with `enabled = true` in `config.toml`.

Pi's agent directory defaults to `~/.pi/agent`; `PI_CODING_AGENT_DIR` overrides it. This variable is documented and implemented by the installed Pi 1.4.0. Codex's home defaults to `~/.codex`; `CODEX_HOME` overrides it.

Pi's exact `-path` exclusions (including `-skills/name`) suppress the excluded global names across all fallback locations and symlink aliases. A distinct project-owned skill may override a globally excluded name; a project link back to an excluded global skill may not. Codex `[[skills.config]]` entries with `enabled = false` suppress their resolved file/directory paths in every source, but do not disable a distinct project copy with the same name.

Names (case-insensitive) and resolved paths are deduplicated **before ranking**, keeping the first eligible copy. Stale duplicate descriptions therefore cannot win on score. Directory traversal is deterministic and symlink-cycle safe. Only frontmatter metadata is used for ranking; full skill instructions are not injected into model context.

### Explicit-only skills

`disable-model-invocation: true` requires an exact `$name`, `/name`, or `/skill:name` invocation. Caveman and `i-have-adhd` are always opt-in, even if a legacy copy lacks that flag:

- Caveman: an explicit command above, `caveman mode`, or `talk like caveman` / `talk like a caveman`.
- ADHD: an explicit command above, or `use`, `enable`, `activate`, or `turn on` followed by `i-have-adhd` or `adhd mode`.

Requests such as “be brief” or incidental ADHD/accessibility mentions do not enable these modes. Pass the user's actual request, not invented mode triggers. `--all` may show explicit-only skills for catalog management; it still excludes disabled skills and stale duplicates.

### Discovery boundaries

This is a local metadata selector, not a full Pi/Codex runtime resolver. It does not load Pi package declarations, glob resource patterns/exclusions, project `.pi/settings.json`, or session/CLI-only resource overrides. Missing configuration is allowed; unreadable or malformed configuration fails discovery rather than silently re-enabling skills.

Enabled plugins are scoped to `plugins/cache/<marketplace>/<name>/<version>` and their manifest's `skills` paths (default `./skills`). Only the newest naturally ordered numeric/`v`-numeric cached version is scanned, never every version or unrelated cache directories. This is a deterministic local fallback, not proof of which version Codex currently has loaded.

## Apply matches

1. Read the complete `SKILL.md` for only the best 1–3 genuinely relevant matches.
2. Follow relative references from each selected skill's directory.
3. Ignore weak or incidental matches.
4. If no match applies, proceed without a skill.
5. For multi-domain tasks, use focused subqueries rather than loading the full catalog.

Use `--limit N` to change the result count. Use `--all` only for explicit catalog-management requests (no query required):

```bash
python3 ~/.codex/skills/skill-router/scripts/select_skills.py --cwd "$PWD" --all
```

Run the isolated acceptance tests without writing bytecode into the shared tree:

```bash
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover \
  -s codex/.codex/skills/skill-router/scripts -p 'test_select_skills.py' -v
```

The test command is relative to the dotfiles repository root. Tests use temporary homes/catalogs and stub Git's repository-boundary probe; no real user catalog, network, model, or additional packages are required.

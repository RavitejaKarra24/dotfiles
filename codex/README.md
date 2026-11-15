# Codex

Portable Codex instructions, skill routing, and a bounded Pi Exa adapter, managed with GNU Stow.

## Shared with Pi

`~/.codex/AGENTS.md` tells Codex to read `~/.pi/agent/AGENTS.md` before substantive work. Pi remains the live source of coding, verification, UI, privacy, delegation, and git-safety preferences. The Codex file translates runtime-specific rules; it does not pretend Pi's tools or account pool exist in Codex.

The startup skill catalog stays hidden (`skills.include_instructions = false`). The on-demand router searches project skills first, then current Pi skills and positive configured extra paths, legacy Codex skills, shared skills, and explicitly enabled plugins. It respects Pi exclusions, Codex disabled paths, opt-in modes, and name precedence **before ranking**. See [the router](.codex/skills/skill-router/SKILL.md) for exact boundaries.

```sh
python3 ~/.codex/skills/skill-router/scripts/select_skills.py \
  --cwd "$PWD" "<task and detected stack>"
```

Shared skills mentioning Pi APIs must use the capability adapter in Codex's `AGENTS.md`. Reading a skill does not install its tools or grant permission to run its scripts.

### Native skill discovery and aliases

Codex CLI 0.164.0 skipped Stow directories containing symlinked `SKILL.md` files in local `skills/list` verification. Directory aliases pointing to the **canonical source parent** fixed discovery. Do not copy skill contents or point aliases at another directory of Stow file links.

Preview or apply native aliases after adding/moving Pi skills or re-stowing:

```sh
python3 ~/.dotfiles/codex/sync-pi-skills.py
python3 ~/.dotfiles/codex/sync-pi-skills.py --apply
```

The script reuses the router's enabled-skill selection, follows real source paths, skips nested reference skills, and preserves replaced entries under `~/.codex/backups/`. It does not delete removed skills, modify credentials, or rewrite `config.toml`. Router discovery follows future Pi settings changes immediately; native aliases and native `[[skills.config]]` exclusions are snapshots and need refreshing when the catalog changes. `PI_CODING_AGENT_DIR` and `CODEX_HOME` are supported by the router/sync script.

## Extension compatibility

| Pi feature                             | Codex equivalent / boundary                                                                     |
| -------------------------------------- | ----------------------------------------------------------------------------------------------- |
| Exa `search`, `scrape`, `get_contents` | `pi_exa` MCP, reusing the live allowlisted Pi extension                                         |
| REA                                    | Same `rea-agents@6.5.0` MCP; offline launch prevents implicit package downloads                 |
| `fd` / `rg`                            | Installed system binaries through native execution; no downloader                               |
| Background terminals                   | Native ongoing command sessions; Pi `/ps`, completion notifications and cleanup are not assumed |
| Ask user                               | Native `request_user_input` when exposed/allowed; otherwise one question in chat                |
| Subagents                              | Native Codex multi-agent; cross-harness selection and Pi workflow scripting are not native      |
| Git/model/status                       | Codex controls and native git commands                                                          |
| Account pool/checkpoint hooks          | Pi-only. Native Codex keeps its existing login; no account rotation is installed                |
| Theme/footer/copy-all/UI hooks         | Pi-only; existing Codex UI/plugins retained                                                     |
| Performance recorder                   | Not ported or enabled in Codex                                                                  |

No approvals, sandbox, authentication, or existing browser/computer/document integrations are changed by this adapter. Inherited `PI_MODEL`/`PI_SESSION_ID` values do not identify a Codex session.

### Machine-local MCP setup

The current machine has these additional entries in `~/.codex/config.toml`:

```toml
[mcp_servers.pi_exa]
command = "/opt/homebrew/bin/node"
args = ["/Users/ravitejakarra/.codex/pi-bridge/server.mjs"]
env_vars = ["EXA_API_KEY"]
startup_timeout_sec = 30
tool_timeout_sec = 180

[mcp_servers.pi_exa.env]
PI_OFFLINE = "1"
PI_TELEMETRY = "0"

[mcp_servers.rea]
command = "/opt/homebrew/bin/npx"
args = ["--offline", "--yes", "rea-agents@6.5.0", "mcp"]
startup_timeout_sec = 60

[mcp_servers.rea.env]
HOPPER_LAUNCHER_PATH = "/Users/ravitejakarra/Applications/Hopper Disassembler.app/Contents/MacOS/hopper"
```

Discover the actual Node/npx paths on another machine; do not paste machine-specific paths blindly. REA must already be cached/installed. Set up missing prerequisites explicitly rather than removing `--offline` to trigger an unreviewed install.

The bridge uses existing Pi dependencies and explicitly loads only `extensions/exa-search/index.ts`; it never discovers all extensions or starts a Pi session. `env_vars` forwards the exported key by name, not value. Launch Codex from an environment containing `EXA_API_KEY`; a Finder-launched desktop app may not inherit your shell environment. The existing Pi `.env` fallback also works, but this setup does not add a key there. Exa credentials remain in the existing environment or machine-local `~/.pi/agent/.env`, are read lazily by the original extension, and are never copied into Codex config. See [bridge details and tests](.codex/pi-bridge/README.md). Its installed-Pi loader dependency is checked at startup and may need updating after a Pi API change.

`~/.codex/pi-bridge` must point to this package's `.codex/pi-bridge` directory (Stow creates that on a fresh install). Restart Codex after MCP/config changes. Existing sessions are not proof of newly loaded tools.

## Tracked versus machine-local

Tracked:

- `.codex/AGENTS.md`, keybindings, and allowlisted rules/skills
- `.codex/skills/skill-router/` and isolated tests
- `.codex/pi-bridge/` and offline MCP tests
- `sync-pi-skills.py`, `check-pi-integration.py`, and alias tests

`config.toml` is gitignored because Codex rewrites trust entries, plugin state, app paths, and browser hashes. Durable defaults live in `seeds/codex/config.toml`; `install.sh` seeds only a missing config. Optional MCP blocks stay machine-local because they depend on installed Pi/REA and machine-specific paths.

Authentication, sessions, databases, logs, caches, backups, and generated plugin state remain machine-local. Shared skill sources stay in the `agents/` and `pi/` packages.

## Verification

From the dotfiles repository root:

```sh
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover \
  -s codex/.codex/skills/skill-router/scripts -p 'test_select_skills.py' -v
PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover \
  -s codex -p 'test_sync_pi_skills.py' -v
node --test codex/.codex/pi-bridge/tests/bridge.test.mjs
codex --strict-config app-server --print-startup-config
python3 codex/check-pi-integration.py
```

The bridge tests use a real MCP client/stdio transport and installed Pi loader with fake fetch/credentials; they do not test Exa's live service. The native-discovery check uses a local Codex app server and `skills/list`, without a thread or model request. Its output is metadata only and does not prove a skill was used by a model.

Python quality checks use the existing Ruff installation:

```sh
ruff check codex/check-pi-integration.py codex/sync-pi-skills.py \
  codex/test_sync_pi_skills.py codex/.codex/skills/skill-router/scripts
ruff format --check codex/check-pi-integration.py codex/sync-pi-skills.py \
  codex/test_sync_pi_skills.py codex/.codex/skills/skill-router/scripts
```

Run existing Pi Prettier against the changed Markdown/bridge JavaScript. No new formatter or dependency is installed.

## Fresh machine

```sh
stow -d ~/.dotfiles -t ~ --no-folding codex
python3 ~/.dotfiles/codex/sync-pi-skills.py --apply
```

Install/stow the shared Pi/agents sources first, and sign in to Codex separately. Existing files are not silently overwritten by the seed installer.

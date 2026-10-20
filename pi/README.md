# pi

Global [pi](https://github.com/earendil-works/pi) coding-agent config (my-pi-setup style).

Stow target: `~/.pi/agent/`

## What this provides

### Extensions
- ask-user, background-terminals, copy-all, file-search (`fd`/`rg`), exa-search
- git-info, model-info, subagents, ui-customization, workflows, shared helpers
- codex-accounts: pooled subscription routing, 5% reserve, private continuation checkpoints
- performance-recorder: bounded, local-only allowlisted metadata (no prompts or uploads)

### Skills (pi-local, under `skills/`)
- **Core (my-pi-setup):** `background-terminals`, `subagents`
- **pi-skills:** brave-search, browser-tools, gccli, gdcli, gmcli, transcribe, vscode, youtube-transcript
- **Android / Kotlin / mobile:** adaptive, android-*, appfunctions, camerax, compose-*, kotlin-*, navigation-3, play-*, r8-analyzer, styles, verified-email, …

### Shared skills
Cross-agent skills live in the **`agents`** package (`~/.agents/skills/`).  
`install.sh` links them into `~/.pi/agent/skills/` so pi sees them too.

### Other
- Theme: `github-dark-default` (pi-spark dark theme filtered out)
- Package: `npm:pi-spark` (extension polish)
- `AGENTS.md`, `package.json` deps (`effect`, etc.), `SETUP.md`
- Durable settings, REA MCP server, and Spark preferences in `seeds/pi/`
- REA skill in `agents`; opt-in Caveman/ADHD skills in `codex/.codex/skills`
  (the Pi settings seed preserves their explicit paths)

## Fresh machine

`./install.sh` stows `agents` + `pi`, installs
`@earendil-works/pi-coding-agent` if needed, runs `npm ci` in the unified
workspace, links shared skills, and installs only allowlisted skill
dependencies from lockfiles.

Manual:

```bash
stow -d ~/.dotfiles -t ~ --no-folding agents
stow -d ~/.dotfiles -t ~ --no-folding pi
npm install -g @earendil-works/pi-coding-agent
# Install next to the *real* package.json (stow target). Extensions resolve
# modules from that path, not from ~/.pi/agent/node_modules alone.
cd "$(dirname "$(realpath ~/.pi/agent/package.json)")" && npm ci
# The account pool keeps its own locked SDK/dependencies.
cd ~/.dotfiles/pi/.pi/agent/extensions/codex-accounts
npm ci --ignore-scripts --no-fund --no-audit
# link shared skills into pi (or re-run install.sh setup)
for s in ~/.agents/skills/*; do
  name=$(basename "$s")
  dest=~/.pi/agent/skills/"$name"
  [ -e "$dest" ] || ln -s "../../../.agents/skills/$name" "$dest"
done
# optional reviewed skill package deps
cd ~/.pi/agent/skills/pi-skills/brave-search
npm ci --ignore-scripts --no-fund --no-audit
# Export EXA_API_KEY before launching Pi, or add it to ~/.pi/agent/.env
```

## Not tracked (machine-local)

- `auth.json`, `.env`, `sessions/`, `models-store.json`, `node_modules/`, `bin/`
- Pi install payloads, MCP OAuth credentials/backups, account-pool state/backups,
  private checkpoints, and performance recordings/control files
- Skill `node_modules` (reinstalled by `install.sh`)
- `settings.json` — pi rewrites `lastChangelogVersion` on upgrade and reformats
  the file, so the live copy is machine-local. The durable settings (default
  model and provider, thinking level, theme, and the curated skill allow/deny
  list) live in `seeds/pi/settings.json`, which `install.sh` copies into place
  on a machine that has no settings yet. Edit the seed by hand to carry a
  change to another Mac. The seed omits transient `lastChangelogVersion`.
- `mcp.json` and `spark.json` are also machine-local, with durable seeds in
  `seeds/pi/`. `install.sh` seeds absent copies without replacing existing
  ones. REA is pinned to `rea-agents@6.5.0`; its Hopper launcher path uses
  `${HOME}/Applications/Hopper Disassembler.app/Contents/MacOS/hopper`.
  Install Hopper separately or adjust the local path. No MCP credentials are
  tracked. Do not copy private reports, backups, or session-analysis exports.

## Offline verification

```sh
cd ~/.dotfiles
python3 -m unittest discover -s tests
bash -n install.sh
node pi/scripts/check-pi-host.mjs
cd pi/.pi/agent
npm run check
npm run test:unit
npm run format:check
cd extensions/codex-accounts
npm run check
npm test
npm run format:check
```

The recorder checker validates the saved source against the installed **Pi
1.3.0** host with synthetic, network-blocked fixtures; it does not install
packages or test live providers. The main extension workspace still pins the
older **0.80.6** development SDK, and the account pool has a separate **1.0.1**
lockfile. A root type-check against the old SDK is not an installed-host
compatibility test. The recorder and account-pool READMEs describe their
privacy, quota, and verification limitations.

## Exa

Optional. Export `EXA_API_KEY` before launching Pi, or put it in the untracked `~/.pi/agent/.env`. The `exa-search` extension provides web search, single-page reading, and batch URL content retrieval. See [Exa's docs](https://exa.ai/docs).

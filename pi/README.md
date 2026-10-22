# pi

Global [pi](https://github.com/earendil-works/pi) coding-agent config (my-pi-setup style).

Stow target: `~/.pi/agent/`

## What this provides

### Extensions

- ask-user, background-terminals, copy-all, file-search (`fd`/`rg`), exa-search
- git-info, model-info, subagents, ui-customization, workflows, shared helpers
- One-row footer: location/git/job status left, Codex account centered,
  context/cost/tokens-per-second right; model/provider stays above the editor
- codex-accounts: pooled subscription routing, 5% reserve, private continuation checkpoints
- performance-recorder: bounded, local-only allowlisted metadata (no prompts or uploads)

### Skills (pi-local, under `skills/`)

- **Core (my-pi-setup):** `background-terminals`, `subagents`
- **pi-skills:** brave-search, browser-tools, gccli, gdcli, gmcli, transcribe, vscode, youtube-transcript
- **Android / Kotlin / mobile:** adaptive, android-_, appfunctions, camerax, compose-_, kotlin-_, navigation-3, play-_, r8-analyzer, styles, verified-email, …

### Shared skills

Cross-agent skills live in the **`agents`** package (`~/.agents/skills/`).  
`install.sh` links them into `~/.pi/agent/skills/` so pi sees them too.

### Other

- Theme: `github-dark-default` (pi-spark dark theme filtered out)
- Package: `npm:pi-spark@1.1.0` (extension polish; explicit reviewed updates)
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

The root workspace and account-pool lockfile pin **Pi 1.4.0**. CLI/RPC fixtures
use the managed launcher (or explicit `PI_TEST_CLI`) and assert its version;
recorder checks follow `install/current-version` (or explicit `PI_TEST_HOST`).
These are synthetic local checks, not live-provider or manual TUI verification.
`npm test` runs every test group even if an earlier group fails. GitHub Actions
runs locked installs, type/format checks, synthetic tests, recorder host checks,
and bootstrap regressions without provider credentials.

Commands work from the real dotfiles directory and the live Stow path. Some
older extensions remain physical live copies: compare changed source files and
link reviewed copies before claiming a saved change is active. Keep private
backups; do not replace `node_modules` links blindly.

### After a Pi upgrade

1. Run `pi --version`. Align the four root `@earendil-works/pi-*` pins and the
   account pool's two development pins with an explicit npm install command;
   review both lockfile diffs. Do not change the account pool's wildcard peers.
2. Install locked dependencies next to the real `package.json`; reconcile any
   separate live dependency tree. Run the reviewed `npm run prepare` compiler
   patch after an `--ignore-scripts` install.
3. Run the checks above, then run `npm run check:host` and the account-pool
   CLI fixtures through `~/.pi/agent` too. CI's explicit host is a separate path
   and should be checked without relying on a retained managed release.
4. Restart Pi or `/reload`; inspect extension diagnostics and `/mcp`. Make a
   normal request only when live provider testing is intended. Keep the previous
   release until the new runtime is verified.

### Skill context: catalog, not full instructions

Pi advertises skill **names, descriptions, and paths**, then reads selected
`SKILL.md` bodies on demand. The current catalog has 106 advertised skills and
about 49.5K characters (~12.4K tokens by characters/4, not tokenizer measurement).
It has no built-in per-request semantic catalog shortlist. A smaller library
is not automatically better: prioritize concrete procedures and avoid loading
several overlapping design guides for one task.

Use `/skill:pdf ...` to force an important workflow. For a narrowly scoped run,
`pi --no-skills --skill /absolute/path/to/SKILL.md` loads only explicitly supplied
skills. `disable-model-invocation: true` hides a skill from the catalog while
retaining its explicit command; `enableSkillCommands: false` does not shrink the
catalog. Pi also discovers `~/.agents/skills`, so deleting only a Pi symlink is
not a reliable exclusion. No skills or thinking defaults were changed during
the conservative review; see [review notes](README-review.md).

## Exa

Optional. Export `EXA_API_KEY` before launching Pi, or put it in the untracked `~/.pi/agent/.env`. The `exa-search` extension provides web search, single-page reading, and batch URL content retrieval. See [Exa's docs](https://exa.ai/docs).

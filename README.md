# Dotfiles

macOS developer environment managed with [GNU Stow](https://www.gnu.org/software/stow/) and a `Brewfile`.

## Quick start

```bash
git clone git@github.com:RavitejaKarra24/dotfiles.git ~/.dotfiles
cd ~/.dotfiles && ./install.sh
```

Without an SSH key, use:

```bash
git clone https://github.com/RavitejaKarra24/dotfiles.git ~/.dotfiles
```

Preview first with `./install.sh --dry-run`. The installer is safe to re-run,
backs up real conflicts with a manifest, and refuses to replace unrelated
symlinks. Use `--non-interactive` to skip opt-in macOS preferences.

## Update installed packages

Run the global updater to refresh Homebrew formulae/casks, language runtimes,
global CLI packages, Mac App Store apps (when `mas` is installed), and
VS Code/Cursor extensions:

```bash
cd ~/.dotfiles
./update.sh
```

Preview the detected update tasks without changing anything:

```bash
./update.sh --dry-run
```

Project-local dependencies are intentionally not included. Update those inside
each project so dependency changes, lockfiles, and tests stay together.

## Layout

| Package | Purpose |
|---------|---------|
| `aerospace/` | AeroSpace tiling window manager |
| `zsh/` | Shell config (Oh My Zsh, Atuin, fzf, zoxide) |
| `bash/` | Bash fallback with optional shell integrations |
| `atuin/` | History filters and search settings |
| `zed/` | Zed editor configuration |
| `nvim/` | Neovim (Lazy, LSP, FFF, oil, gitsigns, …) |
| `ghostty/` | Ghostty terminal |
| `wezterm/` | WezTerm terminal |
| `sketchybar/` | macOS status bar |
| `lazygit/` | Git TUI + delta |
| `git/` | Global gitconfig (delta, aliases) |
| `yazi/` | File manager TUI |
| `btop/` | System monitor |
| `pi/` | pi coding agent global config (`~/.pi/agent`) — extensions, themes, pi-local skills |
| `codex/` | Codex config (`~/.codex`) — settings, instructions, keybindings, rules, skill router |
| `agents/` | Shared agent skills (`~/.agents/skills`) used by pi, Claude, Codex, … |
| `seeds/` | Durable settings for the app-rewritten config files (see below) |
| `Brewfile` | All Homebrew packages/casks |
| `install.sh` | Safe bootstrap: preflight, Brew, Stow, dependencies |
| `update.sh` | Update global packages, runtimes, apps, and editor extensions |
| `doctor.sh` | Repository-wide config, Stow, security, and Pi validation |
| `uninstall.sh` / `restore.sh` | Remove managed links and restore conflict backups |

Neovim keybindings: see [`nvim/.config/nvim/README.md`](nvim/.config/nvim/README.md).

### App-rewritten settings (`seeds/`)

Codex, Zed, and pi rewrite their own settings files whenever a model is switched, a plugin refreshes, or a directory is trusted. Because those files are Stow symlinks into this repository, every such change dirtied the working tree with values that are timestamps, absolute paths into app bundles, or client hashes.

Five files are therefore gitignored and stay machine-local:

| Live file (gitignored) | Tracked seed | Why it churns |
|---|---|---|
| `codex/.codex/config.toml` | `seeds/codex/config.toml` | Project trust entries, marketplace timestamps, plugin state, app version, browser client hashes |
| `zed/.config/zed/settings.json` | `seeds/zed/settings.json` | `agent.default_model` rewritten on every model switch |
| `pi/.pi/agent/settings.json` | `seeds/pi/settings.json` | `lastChangelogVersion` rewritten on upgrade |
| `pi/.pi/agent/mcp.json` | `seeds/pi/mcp.json` | Local MCP server settings |
| `pi/.pi/agent/spark.json` | `seeds/pi/spark.json` | Local Spark preferences |

The seeds hold the settings worth carrying to another Mac. `install.sh` copies a seed into place only when the live file is missing, so an existing machine's state is never overwritten. To carry a deliberate change to another Mac, edit the seed by hand — changing the setting in the app alone no longer reaches the repository, which is the point.

## Window management (AeroSpace)

**yabai + skhd were removed.** Window management is **AeroSpace** only.

- Config: `aerospace/.aerospace.toml`
- **Meh** = `cmd + ctrl + alt`
- **Meh + hjkl** → focus window
- **Meh + Shift + hjkl** → move window
- **Alt + 1–9 / B E M N P T V** → workspaces
- **Alt + Shift + …** → move window to workspace
- AeroSpace starts a display-aware controller: SketchyBar runs on the built-in
  Mac display and stops whenever an external monitor is connected
- Display callbacks handle plug/unplug immediately. A 15-second fallback
  recovers after missed events or an unexpected bar exit. Network and CPU
  readings refresh every 5 and 8 seconds respectively.
- Workspace indicators are off. To enable them, source `items/aerospace.sh`
  in `sketchybarrc` and uncomment the matching AeroSpace workspace hook.

Installer stows `aerospace`; AeroSpace's display controller is the single owner
of SketchyBar startup.

## Packages (Brewfile highlights)

| Added / primary | Removed / replaced |
|-----------------|--------------------|
| AeroSpace (tiling WM) | yabai, skhd |
| `git-delta` | — |

## Git + lazygit

- Credential helper: **osxkeychain**
- Pager/editor: **delta** / **nvim**
- Pull rebase, push auto-setup-remote, zdiff3 conflicts
- Aliases: `st`, `co`, `br`, `ci`, `lg`, `undo`, `amend`, …
- Lazygit: nerd fonts, deep-ocean theme, delta pager, `P` = create PR, `p` = push `-u`

## Shell (zsh)

- **Lazy NVM** — `nvm` loads on demand. With no NVM versions or default,
  `node`, `npm`, and `npx` go directly to the system installation.
- Single fzf init; larger history (5000) with Atuin primary
- Conditional Anaconda PATH
- `EDITOR` / `VISUAL` = nvim
- Aliases: `n` (nvim), `lg` (lazygit), `bt` (btop)
- PATH for Antigravity, local npm, Homebrew

## Neovim (summary of recent plugin work)

| Change | Detail |
|--------|--------|
| Colorscheme | Default **onedark** (deep_ocean / WezTerm-aligned); was rose-pine |
| oil.nvim | File explorer; `<leader>pv` and `-` |
| gitsigns | Hunk nav/stage/reset/blame (`]h` `[h` `<leader>h*`) |
| lazygit.nvim | `<leader>gg` / `gf` / `gl` |
| which-key | Leader group hints |
| Conform | rustfmt, gofmt, ruff, stylua; `<leader>f` prefers Conform |
| Treesitter | More langs + indent; playground removed |
| Format | `<leader>f` → Conform with LSP fallback |

Full map: [`nvim/.config/nvim/README.md`](nvim/.config/nvim/README.md).

## Terminal & tools

- **Ghostty**: deep_ocean palette (was coolnight)
- **btop**: v1.4.7 options (GPU graphs, presets, mouse, etc.)

## pi coding agent

Stow package `pi/` → `~/.pi/agent` (extensions, theme, settings, package deps).

- Installer runs `npm install -g @earendil-works/pi-coding-agent` if needed, then `npm ci` in the unified workspace
- Theme: `github-dark-default`; package `npm:pi-spark` with its dark theme filtered to avoid collisions
- Secrets stay local: `auth.json`, `.env`, `sessions/`, `models-store.json` (not in git)
- Optional Exa search: `EXA_API_KEY` in `~/.pi/agent/.env`

Details: [`pi/README.md`](pi/README.md).

## Codex

Stow package `codex/` links only durable configuration into the existing `~/.codex/` directory. Authentication, sessions, history, caches, generated files, and other runtime state remain machine-local.

Edits to `~/.codex/config.toml` stay machine-local. Copy portable settings to `seeds/codex/config.toml` deliberately.

Details: [`codex/README.md`](codex/README.md).

## Validation

Run the complete local audit before committing:

```bash
./doctor.sh
```

Use `./doctor.sh --quick` for config syntax, application-aware Yazi validation,
bootstrap regression tests, and a disposable Stow plan without the Pi test suite.
The secret scan checks current tracked and unignored files, including unstaged
edits; machine-local settings and credentials stay outside that scan. Run the
bootstrap regression tests alone with `python3 tests/test_bootstrap.py`.
The Yazi check creates its own pseudo-terminal. The Pi workflow also runs
synthetic extension and bootstrap checks in CI; the desktop checks need macOS.

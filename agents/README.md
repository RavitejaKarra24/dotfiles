# agents

Shared agent skills at `~/.agents/skills/`.

Used by pi (which discovers `~/.agents/skills/` natively), Claude Code, Codex, Grok, and other tools that read the agents skills directory.

## Fresh machine

Stowed by `./install.sh` (package `agents`). Manual:

```bash
stow -d ~/.dotfiles -t ~ --no-folding agents
```

Most skills set `disable-model-invocation: true`, so pi keeps them out of the
system prompt and loads them only via `/skill:<name>`.
The list lives in `../skill-policy.txt`. `doctor.sh` checks it. After
`npx skills update` (which rewrites SKILL.md files), run
`./skill-policy.py --apply` from the repo root to restore the flags.

## Not tracked

- Runtime/cache under `~/.agents/` other than skills + skill-lock
- `node_modules` inside any skill

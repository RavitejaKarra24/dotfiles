---
name: file-pr
description: File a short pull request that leads with the problem, not an inventory of changes. Use for /skill:file-pr or when asked to file, open, or create a PR.
disable-model-invocation: true
---

# File PR

Adapted from `file-pr` in t3dotgg/tstack (MIT).

Before filing, check whether a PR for this branch already exists (`gh pr list --head <branch>`). Review the diff against the base branch (usually `origin/main`) and make sure it contains only what the goal needs. For a contribution to someone else's repo, read its CONTRIBUTING file and PR template first, and follow them over this skill.

PR titles usually become commit messages, so follow the repository's title conventions. Check recently merged PRs and git history for examples. Prefer a short, human-readable title that says why the change matters:

BAD

> perf(server): negotiate permessage-deflate on the websocket

GOOD

> perf(server): cut websocket frame size by 70%+ with gzipping

Open the description with a plain explanation of the problem, based on the user's original request, then briefly explain the fix. Do not lead with an implementation inventory:

BAD

> Removed implicit workspace carry-over from every "new thread" entry point (cmd+n / cmd+shift+o, sidebar buttons, command palette). Deleted buildContextualThreadOptions and the seed-context machinery.

GOOD

> My "new worktree" default was ignored when starting new threads on existing worktrees. Now your preferences always apply.

Say how the change was verified: the command you ran or the behavior you checked.

End the description with the public model name and harness that made the change, for example `Created with <model> in pi.` Include subagent models that wrote part of it. Use the model name the harness reports; if it is unavailable, name the harness without guessing a model.

Before submitting, check the title, description, quotes, and attachments for secrets and private details.

Open a real PR, not a draft, so checks and review bots run. If `gh pr create` fails because the GraphQL rate limit is used up, use REST: `gh api repos/<owner>/<repo>/pulls -f title=... -f head=... -f base=... -F body=@<file>`.

Do not post a follow-up comment unless it serves the user's request. When one is needed, follow `../leaving-pr-comments/SKILL.md`.

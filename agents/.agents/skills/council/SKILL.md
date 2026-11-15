---
name: council
description: Three models from different providers try to break a change in parallel. Only findings proven by a run survive; fix and re-review until they agree. Use for /skill:council, "council", or a multi-model review.
disable-model-invocation: true
---

# Council

Get a review from one strong model per provider, keep only findings that a run proves, fix them, and loop until the council is satisfied.

Adapted from `council` in t3dotgg/tstack and `interrogate` in cursor/plugins pstack (both MIT).

## 1. Prepare

- Fix known issues and run the project's checks first. Give the council the current code, not a version you already know is broken.
- Scope is what the user names. Otherwise it is the diff from `git merge-base HEAD origin/<default-branch>` (or `HEAD` when there is no remote) through the working tree, including untracked files. Use the same diff command every round.
- Write the intent in one or two sentences: the goal, and what is out of scope.

## 2. Pick the members

Use the members the user names. Otherwise pick one strong model per provider through the `subagent_spawn` tool (see the `subagents` skill for harness details):

| Seat | Harness | Model |
|---|---|---|
| OpenAI | `codex` | latest Sol, `high` |
| Anthropic | `claude` | latest Fable or Opus, `high` |
| Third provider | `pi` | strongest non-OpenAI, non-Anthropic model the account can call (see the `subagents` skill's pi table) |

Check what is available rather than assuming. A model in `pi --list-models` can still fail on quota, billing, or login. When a seat's provider fails, report it and run with fewer seats. Never fill a seat with a second model from a provider that already has one.

## 3. Brief each member

Spawn all members in parallel with `working_dir` set to the repo. Each prompt is self-contained: the scope command, the intent, and this brief.

> Review only. Do not edit, stage, or commit files in this checkout. Write scratch repros under `/tmp`.
> Break this change. Prove each finding with a run against the real code: a failing test, a repro script, or command output that shows the wrong behavior. Report each finding with a title, severity (blocker / should / nit), the exact command, the output it printed, and the output the intent requires. Leave out anything you did not run, except nits, which you mark as nits. No findings is a valid result. End with a score out of 10 for whether this change is ready.

## 4. Verify while they run

Do not wait idle. When a result arrives, rerun each finding's command yourself. Keep a finding when the output shows the failure and the failure breaks the intent. Merge findings that share a root cause. Do not edit files while a member is still reviewing the same checkout.

## 5. Fix and loop

- Make the smallest change that fixes each verified blocker or should. Rerun the checks.
- Start a new round with fresh members. Later rounds review only the changed code and still-open findings.
- Default limit: 3 rounds. Go to 5 only for security, data loss, or concurrency findings that are still open with evidence, or when the user asks.
- Stop early when a round returns only nits.
- Keep the scope tight. Push back on findings that ask for a different feature.

## Output

- **Intent**: the restatement.
- **Rounds**: a table with one row per member and one column per round, holding the score. Write `no score` when a member gave none; never invent one.
- **Fixed**: each verified finding, its proof command, and the fix.
- **Dropped**: per member, how many findings were dropped and why (not reproduced, out of scope, nit).
- **Open**: anything verified but not fixed, and why.

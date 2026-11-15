---
name: correct
description: Find mistakes agents keep repeating in this repo and make each impossible, preferring architecture, then types, then a lint or check, then a test, and docs last. Use for /skill:correct or after correcting an agent for the same thing twice.
disable-model-invocation: true
---

# Correct

The user keeps correcting agents in this repo for the same mistakes. Change the repo so the next agent cannot make them.

Adapted from `correct` in cursor/plugins pstack (MIT).

Assume every contributor is an agent that sees only the files it opened, copies the nearest example, and takes the shortest path that compiles. Design the repo so a change that looks right from one file is right for the whole repo.

## Find the mistake classes

Read recent commits, reverts, the project's AGENTS.md or CLAUDE.md, comments that explain workarounds, and what the user just corrected. Group mistakes into classes. A class counts once it has happened twice.

## Fix each class at the highest level that works

1. **Architecture**: give each piece of state one owner and each task one supported way. Hide internals so the wrong import or call fails. Replace hand-synced lists with one source of truth. Delete old ways and dead code that an agent would copy.
2. **Types**: make the bad state impossible to write. In Swift: enums with associated values over flag combinations, non-optional where a value must exist, `@MainActor` or actor isolation instead of a comment saying "main thread only".
3. **A check whose error names the fix**: a lint rule, a build-phase script, a `check` or `test` script, or a git hook. If the pattern is already common, fail only when a change adds more.
4. **A behavior test**: fix or delete any test that still passes when its behavior breaks, or fails when only internals change.
5. **Docs or agent rules last**, only for judgment calls. Nothing fails when an agent skips a rule.

## Fix and prove

Fix the most frequent classes now, one commit each when the user wants commits. Prove each new check fails on a real past mistake: reintroduce it temporarily, show the failure, then revert. Make the check run through the same command locally that any CI would run.

## Keep the rule table

Keep a short table in the project's AGENTS.md pairing each rule with what enforces it. When the user corrects you, fix the mistake and add the rule. If the rule was already there and nothing enforces it, that is a repeat: fix it at the highest level in the same change. Drop a rule once its mistake can no longer happen.

**Reply**: each class with its evidence, the level you picked, and why a higher level did not work.

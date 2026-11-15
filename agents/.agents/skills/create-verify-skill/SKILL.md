---
name: create-verify-skill
description: Generate a project-local verify-<app> skill that builds, launches, and drives the real app the way a user does (macOS, web, CLI/TUI, Android) and captures evidence. Use for /skill:create-verify-skill or when a project has no scripted way to prove a change works.
disable-model-invocation: true
---

# Create a verify skill

"It builds" is not proof. Every project needs a scripted way to launch the real app, use a feature like a user would, and capture evidence. This skill writes that as a project-local skill at `.agents/skills/verify-<app>/SKILL.md`, which pi loads when you work in that repo. Write it for an agent that has never seen the app and reads it cold, mid-task.

Adapted from `create-verification-skill` in cursor/plugins pstack (MIT).

## 1. Learn the app from the repo

Answer these from the code. Ask the user only what you cannot observe.

- **Surface**: what does a user touch? A macOS app, a menu bar app, a web UI, a CLI/TUI, an Android app? Pick the primary one.
- **Build**: the exact build command. For Xcode projects use `xcodebuild` with the scheme and a `-derivedDataPath` inside the repo (see the `macos-build` skill). For SwiftPM use `swift build`. Note the built product path.
- **Launch**: how to start that build, not an installed copy. For macOS: `open -n <path>.app --args <flags>` or run the binary directly. Record the PID you started.
- **Drive**: how an agent can operate it. Prefer the app's own hooks first: launch arguments or env vars for a test mode, a URL scheme, an AppleScript dictionary, a CLI, a debug HTTP port. Only then fall back to generic recipes:
  - macOS: `osascript` with System Events UI scripting (needs Accessibility permission for the terminal), keyboard shortcuts, menu items by name.
  - Web: Playwright (see the `webapp-testing` skill).
  - CLI/TUI: a tmux session per run, `tmux send-keys` and `tmux capture-pane`.
  - Android: the `android` CLI or argent emulator tools.
- **Observe**: what proves a result? `screencapture -x -l <windowid>` or `screencapture -x` for screenshots, `log show --predicate 'process == "<App>"' --last 2m` for logs, files written, audio device state, menu bar state, exit codes.
- **Isolate**: can two instances run at once? Does the app need permissions (microphone, screen recording, accessibility) that a fresh build triggers? Say so in the skill.

If the project does not build or launch as-is, fix that or report it precisely before you write anything. A skill written against a broken base teaches wrong steps.

## 2. Write the skill

Write `.agents/skills/verify-<app>/SKILL.md` with frontmatter (`name: verify-<app>`, a `description` naming the app, its surface, and when to use it, and `disable-model-invocation: true`). Use these sections, filled with real commands from this repo and no placeholders:

- **Build and launch**: exact commands, and how to tell the app is ready (a window exists, a log line, a port answers).
- **Doctor**: one read-only check that says whether the running instance is the one we just built: PID we started, build path, version.
- **Drive**: recipes with stable handles (menu item names, accessibility labels, URL scheme actions, CLI flags), not screen coordinates.
- **Evidence**: what to capture and where. Use `/tmp/verify-<app>/<timestamp>/`. Capture the action and the resulting state, and check side effects (files, settings, device state), not only the final screen.
- **Features**: the top 3 to 5 user-facing features. For each, how to reach it, how to drive it, and the observable end state that proves it works.
- **Cleanup**: stop only the processes you started, by PID. Never kill by process name. Keep the evidence.

Put any helper script in `.agents/skills/verify-<app>/scripts/`, make it executable, and show its exact invocation in the skill.

## 3. Prove it before handing it over

Run the new skill once end to end: build, launch, doctor, drive one feature, capture evidence, clean up. Confirm the evidence still exists after cleanup. Fix whatever failed and rerun. A verify skill that was never run is a draft.

## 4. Report

Give the user the skill path, the feature you proved, where the evidence is, and any permission prompts or manual steps the skill could not automate.

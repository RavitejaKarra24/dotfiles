---
name: blast-radius
description: Find what a change could break outside its diff, and prove the one fact it is safe because of by running real code. Use for /skill:blast-radius, "what could this break", or a small diff you don't trust.
disable-model-invocation: true
---

# Blast radius

Find what a change breaks somewhere else, before it ships. Listing callers is not the job; grep does that in a second. The job is the breakage grep won't show.

Adapted from `blast-radius` in cursor/plugins pstack (MIT).

## Don't trust your own writeup

A writeup that sounds right is worthless, because it reads as convincing whether or not it is true. Find the one or two facts the change's safety depends on, and get each as far down this list as is cheap. Say where it stopped.

1. You said so. Worthless on its own.
2. You pointed at the line: a real `file:line`, or the library's own source.
3. You walked the failure step by step and showed it cannot happen.
4. You ran it: a script or test that calls the real code and fails loudly if you are wrong.
5. You reproduced it in the running app (see the project's `verify-<app>` skill if it has one).

Step 4 is usually one small script that imports the same library the app ships and calls the exact function you are worried about.

## Steps

1. Read the change: the diff, the symbols it adds, changes, and deletes, and what it now does differently, including what the diff doesn't spell out.
2. Find the one fact it is safe because of. Most risky-looking changes are safe because of a single fact. If it holds, most risks clear at once. Spend your time here.
3. Look where grep stops: the source of the framework or library you call at its pinned version; when things run (main actor vs background, run loop, deinit, app lifecycle, notification order); data that crosses a boundary (UserDefaults keys, file formats, JSON, Core Audio properties, IPC, another process reading the same bytes).
4. Be honest about each risk: a real chance of happening and a real cost if it does. Keep confirmed risks. List checked-and-cleared ones separately. Never invent a caller or an API.
5. Prove the one fact. Write the script or test, run it, and paste what happened.
6. For a big or wide change, run `/skill:council` on the same question. Different models catch different real bugs.

## What to hand back

- **What it does**: what changed, including the non-obvious part.
- **The one fact it is safe because of**: the fact, the step you got it to, and the proof. Write "unproven" if you could not prove it.
- **Risks**: how each breaks, `file:line`, likelihood and cost, how to check. Paste proof for the ones that matter.
- **Cleared**: what you checked and why it is fine.

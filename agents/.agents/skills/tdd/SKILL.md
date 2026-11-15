---
name: tdd
description: Fix a bug test-first. Write a focused regression test that fails before the fix and passes after, only when a cheap local test target exists. Use for /skill:tdd or when asked for TDD, a failing test, or a regression test.
disable-model-invocation: true
---

# TDD bug fix

Make the broken behavior executable before changing production code. The goal is one focused regression test that fails before the fix and passes after it.

Adapted from `tdd` in cursor/plugins pstack (MIT).

Do not force a test when it would be impractical. If the test needs broad harness setup, brittle mocks, slow end-to-end infrastructure, production-only state (real audio hardware, system permissions), vague reproduction steps, or large fixture churn, skip it and use the closest useful check instead.

## Workflow

1. **Understand the bug**: intended behavior, current behavior, the affected path, and the smallest observable reproduction.
2. **Choose the narrowest check**: the closest existing unit, integration, or regression test for that path (`swift test`, an XCTest or Swift Testing target, `npm test`, `cargo test`). If none is practical, don't build a harness from scratch just for this.
3. **Write the failing test first**: the smallest test that would have caught the bug. It encodes intended behavior, not the current implementation.
4. **Run it before fixing**: confirm it fails for the intended reason. If it passes, or fails for an unrelated reason, fix the test first.
5. **Fix the bug**: the smallest production change that meets the intended behavior.
6. **Rerun**: the new test passes, and nearby tests still pass.

## If a failing test is impractical

Use the closest executable check: a targeted script, a command-line repro, a `verify-<app>` skill run, a log assertion, or a screenshot comparison.

Prefer no new test over a bad test. A bad test mostly tests mocks, encodes implementation details, depends on timing or global state, needs expensive infrastructure for a small fix, or would be deleted right after.

## Guardrails

- Never change a test just to match a wrong implementation.
- Never weaken an existing assertion unless the expected behavior truly changed, and say why.
- Keep the test focused on this bug.
- For a flaky bug, make the test deterministic where possible and say what signal it locks down.

## Final response

- The failing-before test or check, and the failure it produced.
- The passing-after run, and any nearby checks you ran.
- If you could not show failing-before evidence, say why and what you used instead.

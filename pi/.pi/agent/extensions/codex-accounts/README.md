# Codex accounts for Pi

Local extension, tested with synthetic CLI/RPC fixtures against installed Pi **1.5.2** (development dependencies are pinned to the same version), installed at `~/.pi/agent/extensions/codex-accounts/` and discovered automatically. Default model: `openai-codex/gpt-6.1-sol`, confirmed by [OpenAI's current model documentation](https://learn.chatgpt.com/docs/models) on October 4, 2026. It uses ChatGPT subscription authentication at the Codex backend.

Restart Pi or run `/reload` in an existing session. Continue using the `openai-codex` provider for automatic routing. Direct selection of `openai-codex-personal` or `openai-codex-work` pins one account and bypasses the pool.

| Command                      | Effect                                                                             |
| ---------------------------- | ---------------------------------------------------------------------------------- |
| `/codex-accounts status`     | Show preference, cached reserve state, cooldowns, and current-run checkpoint path. |
| `/codex-accounts limits`     | Fetch each account's five-hour and weekly usage.                                   |
| `/codex-accounts checkpoint` | Show the latest private checkpoint path for this session.                          |
| `/codex-accounts personal`   | Prefer personal; clear its cooldown for an explicit retry.                         |
| `/codex-accounts work`       | Prefer work; clear its cooldown for an explicit retry.                             |

The pool initially prefers personal. After successful failover it keeps using work, avoiding another failed request against an exhausted account. Preference and cooldowns persist in `~/.pi/agent/codex-accounts-state.json`. Once its cooldown expires, an account becomes eligible as a backup. It does not interrupt a request to return to personal automatically.

## Proactive 5% reserve and graceful pause

Before a pooled model request, the selected account's five-hour **and** weekly windows are checked. At **5% or less in either window**, normal work moves to the other usable account. Healthy/fresh observations are cached for 15 seconds; known numeric response headers can trigger the next-boundary handoff sooner. Partial headers cannot erase a known low weekly window or indefinitely postpone full checks. Checks have a five-second timeout, run only on demand, and are forced again for a new user request; there is no polling daemon. Missing/failed usage is **unknown, not zero**: the reactive quota-error path remains available. Known low capacity is preserved until its known reset when a usage check fails.

When neither account is usable, the extension first writes a **no-model fallback**. In TUI/RPC, if a positive reserve remains, it may then claim **one globally coordinated checkpoint-only response**. Normal tools/spawns are blocked for that response. It requests minimal reasoning and at most 1,024 output tokens, and enforces a 20-second stream timeout / approximately 6,000 text-character cutoff. The Codex backend may ignore the token option, so this is **not a guaranteed token/credit ceiling**. If it fails, is aborted, or no capacity remains, the fallback is already saved. Headless children never spend another model response on a handoff and retain a **nonzero exit** so parents cannot confuse a pause with task completion.

Private handoffs live in `~/.pi/agent/checkpoints/codex-<session-hash>.{md,json}` (directory `0700`, files `0600`; relocated with `PI_CODING_AGENT_DIR`). Each session's latest snapshot records the task, bounded reported progress, files mentioned in edit/write calls, result statuses, and a resume checklist. A reserved model response can supply a more precise done/partial/next plan. Reported progress is **not independent verification**. No raw tool output, commands, thinking, or credentials are deliberately copied; text redaction is best-effort, not anonymization. These notes contain private task context, have no automatic expiry, and must remain local.

If checkpoint storage fails, a bounded fallback is attached to the session. If both file writing and session persistence are unavailable (`--no-session`), headless mode emits the redacted fallback to stderr; retain that output. No mechanism can guarantee durable recovery if every writable destination fails.

After recharge, **resume the same saved Pi session and say `continue`**. Capacity is rechecked; only a checkpoint matching that session's active branch is restored. Already-resumed or superseded snapshots are not injected. Existing transcript/tool results remain authoritative; do not replay completed actions. With `--no-session`, keep the current in-memory session open or have the parent use the child handoff. A fresh unrelated session cannot infer which old task you intended.

The pause does not commit, stash, roll back, clean files, or kill existing jobs. Current atomic operations/previously launched background jobs may finish; inspect them before starting replacements. Quota observations can lag, accounts may also be used elsewhere, and in-flight responses are not interrupted merely because usage drops below 5%. Live remote quota accuracy and real recharge behavior have not been tested in this change. This routing applies to Pi's pooled provider, **not standalone Codex CLI or explicitly pinned providers**.

## Credentials

Each account first uses its dedicated Pi OAuth login, if stored in `~/.pi/agent/auth.json`. Otherwise it reads its existing Codex file:

- Personal: `~/.codex-accounts/personal/auth.json`
- Work: `~/.codex-accounts/work/auth.json`

The initial setup moved the existing independent personal Pi login to `openai-codex-personal`; it did not clone a Codex refresh token. The work slot uses its Codex file until you give it a dedicated Pi login. Existing auth/settings backups are in `~/.pi/agent/codex-accounts-backups/` with private permissions. The `codex-account-pool` key under `openai-codex` is a local routing marker, not an OpenAI API key; the extension replaces it with the selected subscription access token before making any request.

If you use Codex CLI and Pi concurrently, create independent Pi logins once:

```text
/login openai-codex-personal
/login openai-codex-work
```

Select the matching account in the browser for each login. A rejected dedicated login needs reauthentication; the extension does not silently override that choice with a different login from disk.

Pi processes coordinate Codex-file refreshes with a lock, re-read credentials after refresh, preserve newer external changes, and write atomically with mode `0600`. **Codex CLI does not honor this lock:** a remaining read/write or rotating-refresh-token race is possible when both applications share the same login. Dedicated Pi logins remove that shared-refresh race.

The Codex shell functions should use literal `$HOME` and `"$@"`:

```sh
codex-personal() { CODEX_HOME="$HOME/.codex-accounts/personal" command codex "$@"; }
codex-work() { CODEX_HOME="$HOME/.codex-accounts/work" command codex "$@"; }
```

## Failover and context

A quota/rate-limit response, a recognized subscription credit-exhaustion message, or an HTTP 401 advances to the other eligible login. Normal server/network errors stay on the same account for Pi's usual retry policy. Provider retries are disabled within the pool so they cannot delay account failover. If both accounts are unavailable, the request ends with an explanation and reset times; it never switches to an API-billed provider or loops indefinitely.

Before any output, the extension retries the failed model request with the same transcript, system instructions, tools, and reasoning settings. After partial output, it stops the failed stream and adds a hidden handoff entry at `turn_end`, then requests continuation at `agent_before_settle`. The original user prompt is not replayed. Completed tool results stay in context; tool calls in an errored response are not executed by Pi.

When moving between accounts, the extension drops response IDs, encrypted reasoning signatures, and server item IDs. It retains assistant text, message phases, tool arguments, and paired tool results. Both users may share a workspace ID, so transport/cache keys also include the user identity. SSE avoids cross-account WebSocket state. The transcript is not modified in place, and existing sessions remain on the public `openai-codex` provider/model ID.

`--no-extensions` disables this routing. To test only this extension, include it explicitly:

```sh
pi --no-extensions -e ~/.pi/agent/extensions/codex-accounts
```

`PI_CODING_AGENT_DIR` relocates Pi settings, auth, and pool state. The two Codex credential paths remain under `$HOME/.codex-accounts/`.

## Verification

```sh
cd ~/.pi/agent/extensions/codex-accounts
npm run check
npm test
npm run format:check
```

The CLI fixtures resolve `~/.pi/agent/bin/pi` before changing HOME, so npm's PATH cannot silently select an old SDK. `PI_TEST_CLI` can select an explicit executable in CI. Its reported version must match the pinned development SDK. `PI_TEST_EXTENSION` can point at the live extension's `index.ts` when checking a physical copy separately from the saved source. After a host upgrade, align both lockfiles and rerun these checks.

The tests use synthetic credentials and temporary directories. Installed Pi CLI/RPC tests intercept every network request, covering reactive/partial failover, proactive reserve switching, both-zero fallback, checkpoint storage failure, one bounded parent handoff, blocked reserve-phase tool calls, and synthetic recharge followed by `continue`. They verify that the completed action runs exactly once and the work account receives its result without personal-account reasoning IDs. Storage tests cover refresh concurrency, permissions, external credential changes, cancellation, and secret redaction.

The earlier session successfully made a live `gpt-6.1-sol` request. The resumed session could resolve both real logins locally but could not repeat live requests because its shell network access was disabled. Local tests do not establish current remote quota or refresh-token validity.

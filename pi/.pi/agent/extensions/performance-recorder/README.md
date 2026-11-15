# Local performance metadata recorder (Pi 1.5.2)

New, dependency-free personal extension. Pi discovers `~/.pi/agent/extensions/performance-recorder/index.ts` on the next startup or `/reload` unless excluded in settings. Recording defaults **on**, as approved in improvement decision 12. This change does not edit Pi settings, other extensions, credentials, telemetry settings, or historical sessions. The integration owner handles resource enablement/exclusions.

## Controls

- `/performance-recorder status` — show enabled/storage state and fixed retention limits.
- `/performance-recorder off` — persistently disable; discard this instance's buffered metadata.
- `/performance-recorder on` — persistently enable for subsequent events.
- Commands do not start a model turn or append transcript entries. Notifications are available in TUI/RPC; headless users can inspect/edit the local control file.

The fixed destination is `~/.pi/agent/performance/` (0700), independent of cwd, project settings, session paths, and `PI_CODING_AGENT_DIR`. Its optional **0600**, regular, single-link `control.json` contains only:

```json
{ "enabled": false }
```

Absent means enabled; invalid, public-readable, symlinked, hardlinked, oversized, or unreadable controls fail closed. Do not put credentials or arbitrary settings in this file. Controls are rechecked on events and immediately before writes, including shutdown. Other running instances stop at their next event/flush; existing files are not erased by `off`. To remove existing data, stop Pi processes first, then remove the recorder's `metadata-*.jsonl` files. Disabling this recorder does **not** disable ordinary Pi transcripts or other extensions' storage/network activity.

## What is stored

Versioned JSONL, one sanitized observation per line. Order observations within a run by `sequence`, not directory enumeration or UUID filename order (chunks can share a millisecond):

- Random per-recording-interval `run` UUID, sequence, recorder wall-clock timestamp (re-enabling starts a new interval).
- Fixed-allowlist tool name (otherwise `other`), `ok`/`error`/`unknown`, host-reported duration when valid, generated numeric call/parent IDs.
- Fixed-allowlist provider/model identifiers (otherwise `other`), assistant stop category, host-reported duration and nonnegative safe-integer recorded token counts. Codex personal/work provider aliases collapse to `openai-codex`; no account label survives. Exact model/tool allowlists are in `metadata.ts`; adding names requires source review, never deriving them from titles, URLs, arguments, or prefixes.
- Observable structured terminal/subagent status transitions, with generated numeric job IDs. Repeated polls and matching custom completions do not create duplicate outcomes. Spawn acceptance with no status is `unknown`, not successful work.
- Started/settled/aborted/closed boundaries, and a bounded metadata-drop marker on capacity limits.

**Never stored:** prompts, input/user text, tool arguments, commands, content/thinking/images/signatures, raw errors/output, URLs, source identifiers, paths/cwd/session filenames, titles, account/user identities, auth/credential fields, provider request/response metadata, or cost/billing values. No source event object is serialized. Correlation uses an ephemeral random-key HMAC in memory; only generated numeric IDs reach disk. This recorder makes no network requests, spawns no jobs, and never calls a model.

### Accounting and observation limits

- Tokens mean **recorded counts, not a bill**. Reasoning is a subset of output; do not add it again. This is not an all-session usage total or extension reliability score.
- Only future live events are observed. No transcript scans/backfills, source session linkage, cross-run deduplication, branch reconstruction, or child transcript parsing.
- `tool_execution_end` is the sole completed-tool denominator, including nested calls. Tool-result messages and their `nestedCalls` summaries are deliberately ignored to prevent duplicate summaries. Missing events cannot be reconstructed. Parent tool duration includes waiting for nested work; do not sum nested and parent durations as wall time.
- The collector records assistant `message_end` usage only. Tool/nested inclusive usage, cache warming usage entries, compaction, Spark recap/title usage, and workflow/child token totals are intentionally omitted rather than double-counted.
- Child adapters accept only the current background-terminal/subagent structured result-detail layouts and their known custom-message details. No text parsing, heuristic error classification, cancellation inference, per-child title, or workflow/`btw` outcome reconstruction. `error` remains `error`; a cancellation represented only by error text cannot be distinguished. Explicit terminal `killed` is not a crash. A running job is not marked completed on shutdown.
- Started tools without an end event are closed as `unknown` at orderly shutdown, not inferred aborted. Run cancellation is recorded only from `agent_settled.aborted`. A tool `error` does not establish an extension defect.

## Bounds, retention, and filesystem safety

- At most **64 records / 64 KiB** buffered; flush at either threshold, `agent_settled`, startup, and orderly shutdown/reload. No timers/watchers, background queue, factory I/O, or unbounded retry. Idle buffers are flushed at settlement; an abrupt crash can lose up to that bounded buffer or leave a partial final file. Readers should tolerate an incomplete final JSONL line.
- Unique, exclusively-created **0600** chunks, at most **64 KiB** each. Retain at most **128 files / 8 MiB / 14 days**. Oldest files are pruned before each write and at startup/settlement. Age uses the recorder-generated filename timestamp. Retention is opportunistic: no background daemon deletes files while Pi is stopped or the recorder is off. On next enabled activity, expired files are pruned. Unrelated files and controls are never deleted and do not count against the log-byte budget.
- At most 4096 tool-ID states and 1024 job-ID states per run, 128 child snapshots per result; capacity emits one drop marker and stops adding states instead of evicting/recounting. Directory scans stop/fail closed above 512 entries.
- No recursive mkdir, arbitrary destination/config path, or event-derived filename. All ancestors must be nonsymlink directories owned by the current user or root, not group/world writable (except root-owned sticky system dirs). The private leaf must be user-owned. Opens use `O_NOFOLLOW`; logs/controls must be regular, owned, single-link files. Directory and deletion inode/device checks reject replacements. Platforms without the required POSIX features fail closed.
- A cooperating-process exclusive `.recorder-lock` serializes rotation/writes. Contention drops the bounded pending chunk, never blocks/waits. After an abrupt process death a stale empty lock can remain; status reports dropped/unavailable writes. **Only after stopping all Pi processes**, remove that lock to recover. It is never automatically stolen. Malformed/unsafe controls likewise need manual repair/removal.
- This relies on normal filesystem permissions and trusted same-UID processes. Node on this actual macOS host has no usable directory-relative `openat` facility; ancestor/inode checks are defense-in-depth, **not a claim of race-free confinement against a malicious same-UID process concurrently renaming ancestors**. Such a process can already alter the extension/control files. Static symlinks, hardlinks, FIFOs, and untrusted path data fail closed in fixtures.
- I/O/metadata failures discard bounded data without raw diagnostics or agent failures. Status reports only a generic storage-error bit. No recording completeness/performance guarantee or measured speedup is claimed. Small bounded synchronous writes can briefly delay event handling; network/provider timing is not measured.

## Offline validation

From `~/.dotfiles` (checks the saved recorder source):

```sh
node pi/scripts/check-pi-host.mjs
node ~/.pi/agent/node_modules/prettier/bin/prettier.cjs --check \
  pi/.pi/agent/extensions/performance-recorder pi/scripts/check-pi-host.mjs
```

The checker follows the managed launcher's `install/current-version` pointer (**1.5.2** when verified), not an old retained release or npm's PATH. CI can select an installed package root with `PI_TEST_HOST` and its agent directory with `PI_CODING_AGENT_DIR`. It invokes the already-installed compiler with a temporary isolated strict config mapped to the actual host declarations, emits into a temporary directory, runs fixtures through the actual host file loader and `ExtensionRunner`, and removes its temporary output. Third-party declaration checking is skipped; recorder and typed host fixtures are checked. No package versions/lockfiles/root configs change.

Fixtures block attempted network connections and use in-memory session managers and a registry that throws on access: no provider/auth discovery, MCP startup, CLI bootstrap, credential files, or `.env` reads. Synthetic secret canaries cover excluded fields, malformed metadata, unknown names, nested summary deduplication, structured child correlation, disabled/cross-instance behavior, reload/cancellation, bounds/retention, filesystem errors, and symlink/hardlink/FIFO escapes. Tests do not write production performance data. No new dependency or lint package is required; strict/no-unused compiler checks plus installed Prettier are the scoped checks. The checker exports host resolution/import helpers for the integration owner to extend later.

Runtime validation here is **synthetic actual-host compatibility**, not a live-provider or manual TUI verification. Future real sessions require discovery/enablement confirmation after reload by the integration owner.

# Pi Exa → MCP bridge

A bounded, stdio-only MCP adapter for Codex. Loads the **currently installed** Pi
Exa extension at process startup; it does not copy Exa code or credential values.
No configuration outside this directory is changed.

## Launch contract

Command: `/opt/homebrew/bin/node`

Argument: the absolute path to this directory's `server.mjs`, normally:

```text
/Users/ravitejakarra/.dotfiles/codex/.codex/pi-bridge/server.mjs
```

No working-directory dependency, installation, build, download, or network access
is needed to initialize or list tools. The parent integration owns Codex MCP
configuration. Start a new bridge process after updating the Pi extension.

Prerequisites already provided by the host:

- Node compatible with Pi 1.4.0 (Node >=22.19; tested with `/opt/homebrew/bin/node`).
- `~/.pi/agent/package.json` and its existing dependency tree, including
  `@modelcontextprotocol/sdk`, `@earendil-works/pi-coding-agent`, and Pi's `typebox`.
- `~/.pi/agent/extensions/exa-search/index.ts` and its existing local imports.

`PI_CODING_AGENT_DIR` optionally selects another **absolute agent directory**
containing `package.json`, `node_modules`, and `extensions/exa-search/index.ts`.
Dependency resolution uses `createRequire` anchored to that agent's package.json;
Pi's internal loader and TypeBox are resolved from the installed Pi package.
This accommodates Pi's ESM-only export map without importing the public session
SDK to discover extensions.

There is exactly one hardcoded extension entry point:
`extensions/exa-search/index.ts` under the selected agent directory. No arbitrary
extension-path option or directory/config/project discovery exists. The bridge
calls the actual Pi `dist/core/extensions/loader.js` `loadExtensions` with that
single explicit path, then reads registered `.tools` Map `.definition` entries.
It fails closed if the expected tool set or supported registration shape changes.

## Credentials and trust

Credentials remain owned by the original extension. Its original `execute`
resolves `EXA_API_KEY` lazily from the launching environment or
`~/.pi/agent/.env`. **The directory override does not change the original
extension's `.env` lookup** (which follows the process HOME). The bridge never
reads, saves, prints, or configures a key itself. Initialization succeeds without
a key; a tool invocation then fails safely until the original lookup succeeds.

Returned content is already sanitized by the live extension. The bridge does not
reimplement its credential lookup, redaction, HTTP transport, retries, timeouts,
batching, or output formatting. Arbitrary thrown exception text is deliberately
withheld rather than inspected for secrets. Console diagnostics are suppressed;
startup errors use fixed actionable messages on stderr, never raw exceptions.
Stdout carries only MCP JSON-RPC.

This is a trusted-code adapter, **not an extension sandbox**. The allowlisted
extension, its transitive imports, and installed SDK code run with the user's OS
permissions. Review changes to that code before restarting. The bridge does not
instantiate sessions, models, accounts, telemetry, hook dispatch, UI, or other
MCP clients/servers. Pi's SDK loader supplies its unbound registration runtime;
no agent runtime is bound and no lifecycle events are emitted. Current Exa tools
ignore `ctx`; it is explicitly passed as `undefined`. This is not general Pi
extension/runtime compatibility.

## MCP input/output contract

Only `search`, `scrape`, and `get_contents` are advertised and callable.

- `tools/list`: original names, labels, descriptions, and JSON-serializable
  TypeBox parameter schemas. Original `promptGuidelines` appear both in tool
  descriptions and initialize instructions. No schema is handwritten or widened.
- Arguments: checked against the original schemas with Pi-installed
  `typebox/value` `Value.Check`, without coercion/default injection. Additional
  properties follow the original schema's policy. Unknown tools and invalid
  arguments produce JSON-RPC `InvalidParams` (`-32602`), without echoing inputs.
- Successful/returned-error calls: `{ content, isError }`, preserving the original
  final content and setting `isError` to the original boolean (otherwise false).
  Scrape normally returns plain page text; `includeMetadata: true` appends
  metadata. Search and batch contents normally return JSON **inside text**.
  Batch partial failures retain their original per-URL statuses.
- Pi `details`, `structuredContent`, usage, renderers, and incremental `onUpdate`
  messages are **not** forwarded. In particular, unbounded details cannot bypass
  Exa's existing 50KB/2000-line text truncation. Truncation notices still reference
  the original extension's local temporary output files; their creation and
  retention remain the original extension's behavior. No MCP resources expose
  these files, and no output schema promises structured results.
- Thrown exceptions become a fixed `isError: true` text response with credential,
  request, and Exa availability/credit troubleshooting hints. Raw upstream error
  bodies/causes are never added by the bridge. Returned `isError` results keep
  the original sanitized text. Exception specificity is intentionally lost.
- At most 16 tool executions are admitted concurrently, without a bridge queue;
  excess calls immediately return `isError: true` with a retry-later message.
  The original extension's transport limits/retries remain in effect underneath.
- MCP cancellation passes the SDK's `AbortSignal` directly to the original
  execution; cancelled requests follow SDK semantics (no late response). Stdin
  EOF or SIGINT/SIGTERM closes the server and aborts active handlers. There is no
  Pi progress/event stream or experimental task support.

## Isolated verification

From this directory:

```sh
/opt/homebrew/bin/node --test tests/bridge.test.mjs
/opt/homebrew/bin/node ~/.pi/agent/node_modules/prettier/bin/prettier.cjs --check server.mjs 'tests/*.mjs' README.md
```

Tests use the **real installed MCP SDK client over stdio**, the real Pi loader,
and the current allowlisted extension. A test-only Node preload replaces fetch,
blocks socket connections, and guards sensitive file reads. Children use a
temporary HOME, synthetic credentials, and symlinks to existing dependencies and
Exa source. Nothing reads real credential values or makes network/model calls.
Poison global/project extensions verify no autoloading. Tests cover initialization,
three schemas/guidance, validation, lazy/environment credential lookup, all three
tools, partial/all failures, redaction, timeout/cancellation, admission limits,
output truncation, EOF cleanup, and actionable missing prerequisites.

These tests do not prove live Exa connectivity or Codex configuration integration;
those are deliberately outside this directory's scope. No shared validation runs.

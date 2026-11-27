import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import net from "node:net";
import tls from "node:tls";
import http from "node:http";
import https from "node:https";
import { createRequire, syncBuiltinESMExports } from "node:module";

let networkAttempts = 0;
const noNetwork = () => {
  networkAttempts++;
  throw new Error("Network forbidden in recorder fixtures");
};
globalThis.fetch = noNetwork;
net.connect = noNetwork;
net.createConnection = noNetwork;
net.Socket.prototype.connect = noNetwork;
tls.connect = noNetwork;
http.request = noNetwork;
http.get = noNetwork;
https.request = noNetwork;
https.get = noNetwork;
syncBuiltinESMExports();
const built = process.env.PI_RECORDER_TEST_BUILD;
const host = process.env.PI_RECORDER_TEST_HOST;
assert.ok(built && host, "Run through scripts/check-pi-host.mjs");
const from = (base, name) => import(pathToFileURL(join(base, name)).href);
const { createRecorderExtension } = await from(built, "index.js");
const { createCollector, METADATA_LIMIT } = await from(built, "metadata.js");
const { createStorage, POLICY } = await from(built, "storage.js");
const { CANARY, poison, toolStart, toolEnd, assistant } = await from(
  built,
  "tests/host-fixtures.js",
);
const { loadExtensions, loadExtensionFromFactory, createExtensionRuntime } =
  await from(host, "dist/core/extensions/loader.js");
const { ExtensionRunner } = await from(host, "dist/core/extensions/runner.js");
const { createEventBus } = await from(host, "dist/core/event-bus.js");
const { SessionManager } = await from(host, "dist/core/session-manager.js");
const source = new URL("../index.ts", import.meta.url).pathname;

function temporary(t) {
  const root = fs.realpathSync(
    fs.mkdtempSync(join(tmpdir(), "recorder-fixture-")),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
function logs(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory).filter((name) => name.endsWith(".jsonl"));
}
function records(directory) {
  return logs(directory)
    .flatMap((name) =>
      fs
        .readFileSync(join(directory, name), "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map(JSON.parse),
    )
    .sort((a, b) => a.run.localeCompare(b.run) || a.sequence - b.sequence);
}
function privateOutput(directory) {
  assert.equal(fs.statSync(directory).mode & 0o777, 0o700);
  const output = [];
  for (const name of fs.readdirSync(directory)) {
    assert.doesNotMatch(name, /CANARY|secret|Users|\.env/);
    const filename = join(directory, name);
    const stat = fs.lstatSync(filename);
    assert.equal(stat.mode & 0o777, 0o600);
    assert.equal(stat.nlink, 1);
    output.push(fs.readFileSync(filename, "utf8"));
  }
  assert.doesNotMatch(
    output.join("\n"),
    /CANARY|\/|\\\\|https:|\.env|secret-user|Authorization|1158/,
  );
}
async function fixture(t, existingDirectory) {
  const directory = existingDirectory ?? join(temporary(t), "performance");
  const runtime = createExtensionRuntime();
  const extension = await loadExtensionFromFactory(
    createRecorderExtension(directory),
    "/synthetic/CANARY/cwd",
    createEventBus(),
    runtime,
  );
  // The real runner is used, but registry access is forbidden: no auth/model/provider startup.
  let registryReads = 0;
  let sessionReads = 0;
  const registry = new Proxy(
    {},
    {
      get() {
        registryReads++;
        throw new Error("Registry access forbidden");
      },
    },
  );
  const manager = SessionManager.inMemory("/synthetic/CANARY/cwd");
  const noHistory = new Proxy(manager, {
    get() {
      sessionReads++;
      throw new Error("Session history/identity access forbidden");
    },
  });
  const runner = new ExtensionRunner(
    [extension],
    runtime,
    "/synthetic/CANARY/cwd",
    noHistory,
    registry,
  );
  const errors = [];
  runner.onError((error) => errors.push(error));
  const command = (args) =>
    runner
      .getCommand("performance-recorder")
      .handler(args, runner.createCommandContext());
  const emit = (event) => runner.emit(event);
  const message = (message) =>
    runner.emitMessageEnd({ type: "message_end", message });
  t.after(() => {
    assert.deepEqual(errors, []);
    assert.equal(registryReads, 0);
    assert.equal(sessionReads, 0);
    assert.equal(
      manager.getEntries().length,
      0,
      "No transcript entries or user turns",
    );
  });
  return { directory, runner, emit, message, command, extension, runtime };
}
const lifecycle = (status) => ({
  kind: "lifecycle",
  status,
  schema: 1,
  run: randomUUID(),
  sequence: 1,
  at: Date.now(),
});

test("actual host file loader registers only the recorder and does no factory I/O", async () => {
  const result = await loadExtensions([source], "/synthetic/CANARY");
  assert.deepEqual(result.errors, []);
  assert.equal(result.extensions.length, 1);
  const extension = result.extensions[0];
  assert.equal(extension.commands.size, 1);
  assert.equal(extension.tools.size, 0);
  assert.equal(result.runtime.pendingProviderRegistrations.length, 0);
  assert.equal(result.runtime.mcpServers.list().length, 0);
  assert.equal(extension.handlers.has("input"), false);
  assert.equal(extension.handlers.has("provider_stream_event"), false);
});

test("host runner: excluded fields never persist; nested events and custom child updates deduplicate", async (t) => {
  const f = await fixture(t);
  assert.equal(
    fs.existsSync(f.directory),
    false,
    "No resources started by factory",
  );
  await f.emit({
    type: "session_start",
    reason: "startup",
    previousSessionFile: CANARY,
  });
  await f.emit({
    type: "model_select",
    model: { ...poison, id: CANARY, provider: CANARY, baseUrl: CANARY },
    previousModel: poison,
    source: "set",
  });
  await f.emit(toolStart(CANARY, "codemode"));
  await f.emit(toolStart(`${CANARY}/1`, "read", CANARY));
  await f.emit(toolEnd(`${CANARY}/1`, "read", poison, CANARY));
  await f.emit(toolEnd(CANARY, "codemode", poison));
  await f.emit(toolEnd(CANARY, "codemode", poison)); // same observed call is not a new call
  await f.message({
    role: "toolResult",
    toolName: "codemode",
    toolCallId: CANARY,
    content: poison.content,
    details: poison,
    isError: false,
    nestedCalls: {
      complete: false,
      calls: [
        {
          id: `${CANARY}/1`,
          name: "read",
          arguments: poison,
          error: CANARY,
          status: "ok",
          durationMs: 12,
        },
      ],
    },
    usage: assistant().message.usage,
    timestamp: 1,
  });
  await f.emit(toolEnd("launch", "bg_start", { ...poison, id: CANARY }));
  await f.emit(
    toolEnd("poll", "bg_status", { ...poison, id: CANARY, status: "failed" }),
  );
  await f.message({
    role: "custom",
    customType: "background-terminal-result",
    content: CANARY,
    details: { ...poison, id: CANARY, status: "failed" },
    timestamp: 1,
    display: true,
  });
  await f.emit(
    toolEnd("spawn", "subagent_spawn", { ...poison, id: `${CANARY}-agent` }),
  );
  await f.emit(
    toolEnd("wait", "subagent_wait", {
      ...poison,
      results: [{ ...poison, id: `${CANARY}-agent`, status: "error" }],
    }),
  );
  await f.message({
    role: "custom",
    customType: "subagent-result",
    content: CANARY,
    details: { ...poison, id: `${CANARY}-agent`, status: "error" },
    timestamp: 1,
    display: true,
  });
  await f.message(assistant().message);
  await f.message({
    ...assistant().message,
    model: CANARY,
    provider: CANARY,
    usage: {
      ...poison,
      input: CANARY,
      output: NaN,
      cacheRead: Infinity,
      cacheWrite: -1,
      totalTokens: 1e100,
    },
    stopReason: CANARY,
  });
  await f.message({
    role: "user",
    content: [
      { type: "image", data: CANARY, mimeType: CANARY },
      { type: "text", text: CANARY },
    ],
    timestamp: 1,
  });
  await f.message({
    role: "system",
    content: CANARY,
    sections: poison,
    timestamp: 1,
  });
  await f.message({
    role: "bashExecution",
    command: CANARY,
    output: CANARY,
    fullOutputPath: CANARY,
    timestamp: 1,
  });
  await f.emit(toolEnd("unknown-tool", CANARY, poison));
  await f.emit({ type: "agent_settled", aborted: true });
  await f.emit({
    type: "session_shutdown",
    reason: "reload",
    targetSessionFile: CANARY,
  });
  const rows = records(f.directory);
  const nested = rows.find((row) => row.kind === "tool" && row.tool === "read");
  const parent = rows.find(
    (row) => row.kind === "tool" && row.tool === "codemode",
  );
  assert.equal(nested.parent, parent.call);
  assert.equal(
    rows.filter((row) => row.kind === "tool" && row.tool === "read").length,
    1,
  );
  assert.equal(
    rows.filter((row) => row.kind === "tool" && row.tool === "codemode").length,
    1,
  );
  assert.deepEqual(
    rows
      .filter((row) => row.kind === "child")
      .map((row) => [row.childKind, row.status]),
    [
      ["terminal", "unknown"],
      ["terminal", "failed"],
      ["subagent", "unknown"],
      ["subagent", "error"],
    ],
  );
  const answer = rows.find(
    (row) => row.kind === "assistant" && row.model === "gpt-5.4",
  );
  assert.equal(answer.provider, "openai-codex");
  assert.equal(answer.tokens.output, 20); // reasoning is already part of output
  assert.equal(answer.durationMs, 55);
  assert.deepEqual(
    rows.find((row) => row.kind === "assistant" && row.model === "other")
      .tokens,
    {},
  );
  assert.equal(
    rows.find((row) => row.kind === "tool" && row.tool === "other").status,
    "ok",
  );
  assert.equal(new Set(rows.map((row) => row.run)).size, 1);
  assert.equal(
    rows.filter((row) => row.kind === "lifecycle" && row.status === "aborted")
      .length,
    1,
  );
  privateOutput(f.directory);
});

test("disabled is persistent, cross-instance, discards buffers and never initiates a turn", async (t) => {
  const f = await fixture(t);
  await f.command("off");
  await f.emit({ type: "session_start", reason: "startup" });
  await f.emit(toolEnd("disabled"));
  await f.emit({ type: "agent_settled", aborted: false });
  assert.deepEqual(logs(f.directory), []);
  const other = await fixture(t, f.directory);
  await other.emit({ type: "session_start", reason: "startup" });
  assert.deepEqual(logs(f.directory), []);
  await other.command("on");
  await f.emit(toolEnd("buffered"));
  await other.command("off");
  await f.emit({ type: "session_shutdown", reason: "quit" });
  assert.deepEqual(logs(f.directory), []);
  await f.command(CANARY);
  await f.command("status");
  await other.command("on");
  await other.emit(toolEnd("enabled"));
  await other.emit({ type: "session_shutdown", reason: "quit" });
  assert.equal(
    records(f.directory).filter((row) => row.kind === "tool").length,
    1,
  );
  privateOutput(f.directory);
});

test("cancellation is not inferred from errors or missing results; reload/shutdown is idempotent", async (t) => {
  const f = await fixture(t);
  await f.emit({ type: "session_start", reason: "startup" });
  await f.emit(toolStart("pending", "bash"));
  await f.emit({
    ...toolEnd("error", "bash"),
    isError: true,
    durationMs: undefined,
  });
  await f.emit(
    toolEnd("killed", "bg_kill", {
      results: [{ id: "job", status: "killed", title: CANARY, killed: true }],
    }),
  );
  await f.emit(
    toolEnd("cancel", "subagent_cancel", {
      results: [{ id: "agent", status: "error", errorText: CANARY }],
    }),
  );
  await f.emit({ type: "agent_settled", aborted: true });
  await f.emit({ type: "session_shutdown", reason: "reload" });
  const before = records(f.directory);
  await f.emit({ type: "session_shutdown", reason: "reload" });
  assert.deepEqual(records(f.directory), before);
  assert.equal(
    before.filter((row) => row.kind === "tool" && row.status === "unknown")
      .length,
    1,
  );
  assert.equal(
    before.find((row) => row.kind === "tool" && row.status === "error")
      .durationMs,
    undefined,
  );
  assert.deepEqual(
    before.filter((row) => row.kind === "child").map((row) => row.status),
    ["killed", "error"],
  );
  const next = await fixture(t, f.directory);
  await next.emit({ type: "session_start", reason: "reload" });
  await next.emit({ type: "session_shutdown", reason: "quit" });
  assert.equal(new Set(records(f.directory).map((row) => row.run)).size, 2);
  privateOutput(f.directory);
});

test("bounded memory and disk while no idle event occurs; saturation does not recount summaries", (t) => {
  const directory = join(temporary(t), "performance");
  const store = createStorage(directory);
  const collector = createCollector(store.write);
  for (let i = 0; i < METADATA_LIMIT + 100; i++)
    collector.end(String(i), "read", undefined, false, 1, undefined);
  collector.close();
  store.flush();
  const rows = records(directory);
  assert.equal(
    rows.filter((row) => row.kind === "tool").length,
    METADATA_LIMIT,
  );
  assert.equal(rows.filter((row) => row.kind === "limit").length, 1);
  assert.ok(logs(directory).length <= POLICY.files);
  assert.ok(
    fs
      .readdirSync(directory)
      .reduce(
        (sum, name) => sum + fs.statSync(join(directory, name)).size,
        0,
      ) <= POLICY.bytes,
  );
  for (const name of logs(directory))
    assert.ok(fs.statSync(join(directory, name)).size <= POLICY.chunkBytes);
});

test("rotation bounds file count, total size, and age, without touching non-recorder files", (t) => {
  const directory = join(temporary(t), "performance");
  let time = Date.now();
  const store = createStorage(directory, () => time);
  assert.equal(store.active(), true);
  const unrelated = join(directory, "leave-alone.txt");
  fs.writeFileSync(unrelated, "fixture", { mode: 0o600 });
  const seed = (at, size) =>
    fs.writeFileSync(
      join(directory, `metadata-${at}-${randomUUID()}.jsonl`),
      "x".repeat(size),
      { mode: 0o600 },
    );
  seed(time - 20 * 86400_000, 100);
  for (let i = 0; i < POLICY.files + 3; i++) seed(time + i, 70_000);
  store.write(lifecycle("started"));
  store.flush();
  assert.ok(logs(directory).length <= POLICY.files);
  assert.ok(
    logs(directory).reduce(
      (sum, name) => sum + fs.statSync(join(directory, name)).size,
      0,
    ) <= POLICY.bytes,
  );
  assert.equal(fs.readFileSync(unrelated, "utf8"), "fixture");
  time += 30 * 86400_000;
  store.maintain();
  assert.equal(logs(directory).length, 0);
});

test("symlink/hardlink/control/FIFO/ancestor escapes fail closed, with no outside mutation", async (t) => {
  const root = temporary(t);
  const outside = join(root, "outside");
  fs.mkdirSync(outside, { mode: 0o700 });
  const sentinel = join(outside, "sentinel");
  fs.writeFileSync(sentinel, CANARY, { mode: 0o600 });
  for (const kind of [
    "directory",
    "ancestor",
    "control",
    "hard-control",
    "log",
    "hard-log",
    "malformed",
    "fifo",
    "public-control",
  ]) {
    const base = join(root, kind);
    fs.mkdirSync(base, { mode: 0o700 });
    let directory = join(base, "performance");
    if (kind === "directory") fs.symlinkSync(outside, directory);
    else if (kind === "ancestor") {
      fs.symlinkSync(outside, join(base, "linked"));
      directory = join(base, "linked", "performance");
    } else {
      fs.mkdirSync(directory, { mode: 0o700 });
      const name = kind.includes("log")
        ? `metadata-${Date.now()}-${randomUUID()}.jsonl`
        : "control.json";
      if (kind === "fifo") execFileSync("mkfifo", [join(directory, name)]);
      else if (kind === "public-control")
        fs.writeFileSync(join(directory, name), '{"enabled":true}', {
          mode: 0o644,
        });
      else if (kind.startsWith("hard"))
        fs.linkSync(sentinel, join(directory, name));
      else if (kind === "malformed")
        fs.writeFileSync(
          join(directory, name),
          JSON.stringify({ enabled: true, path: CANARY }),
          { mode: 0o600 },
        );
      else fs.symlinkSync(sentinel, join(directory, name));
    }
    const f = await fixture(t, directory);
    await f.emit({ type: "session_start", reason: "startup" });
    await f.emit(toolEnd("escape"));
    await f.emit({ type: "session_shutdown", reason: "quit" });
    await f.command("off");
    assert.equal(fs.readFileSync(sentinel, "utf8"), CANARY);
    assert.equal(logs(outside).length, 0);
    assert.equal(fs.existsSync(join(outside, "performance")), false);
  }
});

test("filesystem errors, lock contention and hostile metadata never escape handler boundaries", async (t) => {
  const f = await fixture(t);
  await f.emit({ type: "session_start", reason: "startup" });
  fs.writeFileSync(join(f.directory, ".recorder-lock"), "", { mode: 0o600 });
  const before = logs(f.directory).length;
  const hostile = new Proxy(
    {},
    {
      getOwnPropertyDescriptor() {
        throw new Error(CANARY);
      },
    },
  );
  await f.message(hostile);
  await f.emit({
    ...toolEnd("bad", "bg_status", hostile),
    durationMs: Infinity,
  });
  await f.emit({ type: "agent_settled", aborted: false });
  await f.emit({ type: "session_shutdown", reason: "quit" });
  assert.equal(logs(f.directory).length, before);
  assert.equal(createStorage(f.directory).setEnabled(false), false);
  assert.equal(
    fs.readFileSync(join(f.directory, ".recorder-lock"), "utf8"),
    "",
  );
});

test("metadata ignores getters, malformed statuses, inherited fields and content-only outcomes", () => {
  const rows = [];
  const collector = createCollector((row) => rows.push(row));
  const snapshot = { id: CANARY };
  Object.defineProperty(snapshot, "status", {
    get: () => {
      throw new Error(CANARY);
    },
  });
  collector.end("one", "bg_status", undefined, false, -1, {
    details: snapshot,
  });
  collector.end("two", "bg_status", undefined, false, CANARY, {
    details: Object.create({ id: CANARY, status: "done" }),
  });
  collector.end("three", "bg_status", undefined, false, 1e100, {
    content: [{ text: "done" }],
    details: { id: "other", status: CANARY },
  });
  collector.message({
    role: "custom",
    customType: CANARY,
    content: "completed",
    details: { id: CANARY, status: "done" },
  });
  collector.close();
  assert.deepEqual(
    rows.filter((row) => row.kind === "child").map((row) => row.status),
    ["unknown", "unknown"],
  );
  assert.doesNotMatch(JSON.stringify(rows), /CANARY|Users|https:/);
});

test("oversized control and excessive directory entries fail closed with bounded buffers", (t) => {
  const directory = join(temporary(t), "performance");
  const store = createStorage(directory);
  assert.equal(store.active(), true);
  fs.writeFileSync(join(directory, "control.json"), " ".repeat(129), {
    mode: 0o600,
  });
  assert.equal(store.active(), false);
  fs.unlinkSync(join(directory, "control.json"));
  for (let i = 0; i <= POLICY.scanEntries; i++)
    fs.writeFileSync(join(directory, `unrelated-${i}`), "", { mode: 0o600 });
  store.write(lifecycle("started"));
  store.flush();
  assert.equal(logs(directory).length, 0);
  assert.equal(store.status().storageError, true);
  assert.equal(store.status().buffered, 0);
});

test("structured running/done snapshots are transitions, not repeated completed jobs", () => {
  const rows = [];
  const collector = createCollector((row) => rows.push(row));
  collector.end("list-1", "bg_list", undefined, false, 1, {
    details: { terminals: [{ ...poison, id: CANARY, status: "running" }] },
  });
  collector.end("list-2", "bg_list", undefined, false, 1, {
    details: { terminals: [{ ...poison, id: CANARY, status: "done" }] },
  });
  collector.message({
    role: "custom",
    customType: "background-terminal-result",
    content: CANARY,
    details: { ...poison, id: CANARY, status: "done" },
  });
  collector.end("list-3", "bg_list", undefined, false, 1, {
    details: { terminals: [{ ...poison, id: CANARY }] },
  });
  assert.deepEqual(
    rows
      .filter((row) => row.kind === "child")
      .map((row) => [row.job, row.status]),
    [
      [1, "running"],
      [1, "done"],
    ],
  );
  collector.close();
  assert.doesNotMatch(JSON.stringify(rows), /CANARY|\//);
});

test("child snapshots and job identity tables are bounded with an explicit drop marker", () => {
  const rows = [];
  const collector = createCollector((row) => rows.push(row));
  for (let batch = 0; batch < 12; batch++) {
    collector.end(`batch-${batch}`, "subagent_list", undefined, false, 1, {
      details: {
        subagents: Array.from({ length: 140 }, (_, i) => ({
          ...poison,
          id: `job-${batch}-${i}`,
          status: "done",
        })),
      },
    });
  }
  assert.equal(rows.filter((row) => row.kind === "child").length, 1024);
  assert.equal(rows.filter((row) => row.kind === "limit").length, 1);
  collector.close();
  assert.doesNotMatch(JSON.stringify(rows), /CANARY|\//);
});

test("TUI/RPC controls emit only static status notices, never user command text", async (t) => {
  const f = await fixture(t);
  const notices = [];
  f.runner.setUIContext(
    { ...f.runner.getUIContext(), notify: (text) => notices.push(text) },
    "rpc",
  );
  await f.command(CANARY);
  await f.command("off");
  await f.command("status");
  await f.command("on");
  assert.equal(notices.length, 4);
  assert.match(notices[0], /Usage:/);
  assert.match(notices[1], /off/);
  assert.match(notices[2], /off/);
  assert.match(notices[3], /on/);
  assert.doesNotMatch(notices.join("\n"), /CANARY|Users|https:/);
  assert.deepEqual(logs(f.directory), []);
});

test("failed control writes remove temporary files and locks without leaking raw errors", (t) => {
  const directory = join(temporary(t), "performance");
  const store = createStorage(directory);
  const mutableFs = createRequire(import.meta.url)("node:fs");
  const original = mutableFs.fsyncSync;
  try {
    mutableFs.fsyncSync = () => {
      throw new Error(CANARY);
    };
    syncBuiltinESMExports();
    assert.equal(store.setEnabled(false), false);
    assert.deepEqual(fs.readdirSync(directory), []);
  } finally {
    mutableFs.fsyncSync = original;
    syncBuiltinESMExports();
  }
  assert.equal(store.setEnabled(false), true);
  privateOutput(directory);
});

test("reviewed current models remain measurable without allowing arbitrary identifiers", () => {
  const rows = [];
  const collector = createCollector((row) => rows.push(row));
  collector.model("openai-codex-personal", "gpt-6.1-sol");
  collector.model("xai", "grok-4.6");
  collector.model("openai-codex", "gpt-6.2-sol");
  collector.model(CANARY, `gpt-6.1-sol-${CANARY}`);
  assert.deepEqual(
    rows.map(({ provider, model }) => ({ provider, model })),
    [
      { provider: "openai-codex", model: "gpt-6.1-sol" },
      { provider: "xai", model: "grok-4.6" },
      { provider: "openai-codex", model: "gpt-6.2-sol" },
      { provider: "other", model: "other" },
    ],
  );
  assert.ok(!JSON.stringify(rows).includes(CANARY));
});

test("all fixture execution remained offline", () => {
  assert.equal(networkAttempts, 0);
});

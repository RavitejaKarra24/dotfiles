import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, symlink, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import {
  createAssistantMessageEventStream,
  normalizeContext,
  type AssistantMessage,
  type Model,
  type Api,
  type TranscriptContext,
  type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { getBuiltinModel } from "@earendil-works/pi-ai/providers/all";
import {
  createPool,
  errorMessage,
  usageSummary,
  usage,
  type Account,
} from "./pool.ts";
import {
  fromUsage,
  lowCapacity,
  capacityHeaders,
  mergeCapacity,
  CAPACITY_PAUSE,
} from "./capacity.ts";
import {
  activeCheckpoint,
  buildCheckpoint,
  readCheckpoint,
  saveCheckpoint,
  checkpointPaths,
  cleanCheckpointText,
} from "./checkpoint.ts";

const model = getBuiltinModel("openai-codex", "gpt-6.1-sol");
const context = normalizeContext({
  messages: [
    { role: "user", content: "Continue the existing task", timestamp: 1 },
  ],
});
const token = (name: string) =>
  `test.${Buffer.from(JSON.stringify({ sub: name, exp: 2_000_000_000, "https://api.openai.com/auth": { chatgpt_account_id: "synthetic" } })).toString("base64url")}.unsigned`;
const tokens = { personal: token("one"), work: token("two") };
const summary = (left: number) => ({
  exhausted: left === 0,
  resetAt: Date.now() + 3_600_000,
  windows: [
    {
      remaining: left,
      seconds: 18000,
      reset: new Date(Date.now() + 3_600_000).toISOString(),
    },
  ],
});

async function fixture(
  t: TestContext,
  initial: Record<Account, number> = { personal: 100, work: 100 },
) {
  const dir = await mkdtemp(join(tmpdir(), "capacity-fixture-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const remaining = { ...initial };
  const calls: Account[] = [];
  const inspections: Account[] = [];
  const optionsSeen: { maxTokens?: number; reasoning?: string }[] = [];
  let rejectUsage = false;
  let observedHeaders: Record<string, string> = {};
  const statePath = join(dir, "state.json");
  const deps = {
    statePath,
    access: async (name: Account) => tokens[name],
    checkUsage: async (access: string) => {
      const name = access === tokens.personal ? "personal" : "work";
      inspections.push(name);
      if (rejectUsage) throw new Error("PRIVATE-AUTH-ERROR");
      return summary(remaining[name]);
    },
    delegate: (
      _model: Model<Api>,
      _context: TranscriptContext,
      options: SimpleStreamOptions,
    ) => {
      calls.push(options.apiKey === tokens.personal ? "personal" : "work");
      optionsSeen.push(options);
      const stream = createAssistantMessageEventStream();
      void (async () => {
        await options.onResponse?.(
          { status: 200, headers: observedHeaders },
          model,
        );
        const message: AssistantMessage = {
          ...errorMessage(model, ""),
          stopReason: "stop",
          errorMessage: undefined,
          content: [
            {
              type: "text",
              text: "Verified progress; next run the remaining acceptance check.",
            },
          ],
        };
        stream.push({ type: "start", partial: message });
        stream.push({ type: "done", reason: "stop", message });
        stream.end();
      })();
      return stream;
    },
  };
  return {
    dir,
    statePath,
    remaining,
    calls,
    inspections,
    optionsSeen,
    deps,
    pool: createPool(deps),
    rejectUsage: () => {
      rejectUsage = true;
    },
    headers: (value: Record<string, string>) => {
      observedHeaders = value;
    },
  };
}

test("both 5h and weekly windows are checked; numeric strings and unknown values are distinct", () => {
  const reset = Math.floor(Date.now() / 1000) + 3600;
  const parsed = usageSummary({
    rate_limit: {
      primary_window: { used_percent: 10, reset_at: reset },
      secondary_window: { used_percent: "96.5", reset_at: reset + 3600 },
    },
  });
  const value = fromUsage(parsed);
  assert.equal(value.remaining, 3.5);
  assert.equal(value.resetAt, (reset + 3600) * 1000);
  assert.equal(lowCapacity(value), true);
  for (const used of [NaN, Infinity, -1, 101, "", "unknown", null])
    assert.equal(
      usageSummary({
        rate_limit: {
          primary_window: { used_percent: used, reset_at: Infinity },
        },
      }).windows[0].remaining,
      undefined,
    );
  assert.equal(lowCapacity(undefined), false);
  assert.equal(
    lowCapacity({
      checkedAt: Date.now(),
      remaining: 3,
      exhausted: false,
      resetAt: Date.now() - 1,
    }),
    false,
  );
});

test("stale windows recover and partial headers cannot erase a weekly reserve or postpone full checks", () => {
  const now = Date.now();
  const stale = fromUsage(
    {
      exhausted: true,
      windows: [{ remaining: 0, reset: new Date(now - 1000).toISOString() }],
    },
    now,
  );
  assert.equal(lowCapacity(stale, now), false);
  const previous = {
    checkedAt: now - 5000,
    remaining: 2,
    resetAt: now + 7 * 86400_000,
    exhausted: false,
  };
  const primary = capacityHeaders(
    { "x-codex-primary-used-percent": "0" },
    now,
  )!;
  const combined = mergeCapacity(previous, primary);
  assert.equal(combined.remaining, 2);
  assert.equal(combined.checkedAt, previous.checkedAt);
  const both = capacityHeaders(
    {
      "x-codex-primary-used-percent": "0",
      "x-codex-secondary-used-percent": "0",
    },
    now,
  )!;
  assert.equal(lowCapacity(mergeCapacity(previous, both)), false);
});

test("at 5 percent, rotate before a normal request and preserve context/settings", async (t) => {
  const f = await fixture(t, { personal: 5, work: 80 });
  const result = await f.pool
    .stream(model, context, { reasoning: "high" })
    .result();
  assert.equal(result.stopReason, "stop");
  assert.deepEqual(f.calls, ["work"]);
  assert.equal(f.optionsSeen[0].reasoning, "high");
  assert.equal((await f.pool.readState()).preferred, "work");
  await f.pool.stream(model, context).result();
  assert.deepEqual(
    f.inspections,
    ["personal", "work"],
    "cached usage should avoid a request for every tool turn",
  );
  const saved = await readFile(f.statePath, "utf8");
  assert.ok(!saved.includes(tokens.personal) && !saved.includes(tokens.work));
});

test("unknown or unavailable usage does not mean exhausted", async (t) => {
  const f = await fixture(t);
  f.rejectUsage();
  assert.equal(
    (await f.pool.stream(model, context).result()).stopReason,
    "stop",
  );
  assert.deepEqual(f.calls, ["personal"]);
  assert.equal(f.pool.takePause(), undefined);
});

test("both low pause, allow one private checkpoint reserve, then require explicit resume", async (t) => {
  const f = await fixture(t, { personal: 4, work: 2 });
  const paused = await f.pool.stream(model, context).result();
  assert.match(paused.errorMessage!, new RegExp(CAPACITY_PAUSE));
  assert.deepEqual(f.calls, []);
  assert.equal(f.pool.takePause()?.reason, "low-capacity");
  assert.equal(await f.pool.permitCheckpoint(), true);
  assert.equal(
    await createPool(f.deps).permitCheckpoint(),
    false,
    "reservation must be shared across processes/runtimes",
  );
  assert.equal(
    (await f.pool.stream(model, context).result()).stopReason,
    "stop",
  );
  assert.deepEqual(f.calls, ["personal"]);
  assert.equal(f.optionsSeen[0].maxTokens, 1024);
  assert.equal(f.optionsSeen[0].reasoning, "minimal");
  await f.pool.stream(model, context).result();
  assert.deepEqual(
    f.calls,
    ["personal"],
    "automatic follow-up may not resume normal work",
  );
  f.remaining.personal = 100;
  f.remaining.work = 100;
  f.pool.refreshUsage();
  assert.equal(
    (await f.pool.stream(model, context).result()).stopReason,
    "stop",
  );
  assert.equal(f.calls.length, 2);
  assert.equal((await f.pool.readState()).checkpointReservedUntil, undefined);
});

test("usage transport/body errors never expose credentials", async () => {
  for (const fetcher of [
    async () => {
      throw new Error(`Bearer ${tokens.personal}`);
    },
    async () => new Response(`PRIVATE BODY ${tokens.personal}`),
  ]) {
    await assert.rejects(
      usage(tokens.personal, undefined, fetcher),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.equal(
          error.message,
          "Codex usage check unavailable (network, login, or response)",
        );
        return true;
      },
    );
  }
});

test("a checkpoint draft exceeding its text limit aborts without a second reserve attempt", async (t) => {
  const f = await fixture(t, { personal: 4, work: 2 });
  await f.pool.stream(model, context).result();
  assert.equal(await f.pool.permitCheckpoint(), true);
  f.deps.delegate = () => {
    const stream = createAssistantMessageEventStream();
    const partial: AssistantMessage = {
      ...errorMessage(model, ""),
      content: [{ type: "text", text: "x".repeat(6001) }],
    };
    stream.push({ type: "start", partial });
    stream.push({
      type: "text_delta",
      contentIndex: 0,
      delta: "x".repeat(6001),
      partial,
    });
    stream.push({ type: "done", reason: "stop", message: partial });
    stream.end();
    return stream;
  };
  const result = await f.pool.stream(model, context).result();
  assert.equal(result.stopReason, "aborted");
  assert.match(result.errorMessage!, /size limit/);
  assert.equal(await f.pool.permitCheckpoint(), false);
});

test("zero capacity never starts a final model response", async (t) => {
  const f = await fixture(t, { personal: 0, work: 0 });
  await f.pool.stream(model, context).result();
  assert.equal(await f.pool.permitCheckpoint(), false);
  assert.deepEqual(f.calls, []);
});

test("response headers trigger immediate next-request handoff without mid-stream interruption", async (t) => {
  const f = await fixture(t);
  f.headers({
    "x-codex-primary-used-percent": "98",
    "x-codex-primary-reset-at": String(Math.floor(Date.now() / 1000) + 3600),
  });
  assert.equal(
    (await f.pool.stream(model, context).result()).stopReason,
    "stop",
  );
  f.headers({});
  await f.pool.stream(model, context).result();
  assert.deepEqual(f.calls, ["personal", "work"]);
  assert.equal(
    capacityHeaders({
      authorization: "PRIVATE-TOKEN",
      "x-codex-primary-used-percent": "NaN",
    }),
    undefined,
  );
});

test("cancellation does not rotate or schedule checkpoint work", async (t) => {
  const f = await fixture(t);
  const controller = new AbortController();
  controller.abort();
  const message = await f.pool
    .stream(model, context, { signal: controller.signal })
    .result();
  assert.equal(message.stopReason, "aborted");
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.inspections, []);
  assert.equal(f.pool.takePause(), undefined);
});

test("checkpoint excludes secrets/commands/raw outputs/thinking and saves private resumable evidence", async (t) => {
  const f = await fixture(t);
  const secret = "sk-" + "X".repeat(40);
  const info = {
    reason: "low-capacity" as const,
    accounts: [],
    resetAt: Date.now() + 3600_000,
  };
  const entries = [
    {
      message: { role: "user", content: `Fix the renderer. API_KEY=${secret}` },
    },
    {
      message: {
        role: "assistant",
        stopReason: "toolUse",
        content: [
          { type: "thinking", thinking: "PRIVATE-THINKING" },
          { type: "text", text: "Changed renderer; tests pending." },
          {
            type: "toolCall",
            name: "bash",
            arguments: { command: "PRIVATE-COMMAND" },
          },
          {
            type: "toolCall",
            name: "edit",
            arguments: {
              path: "src/renderer.ts",
              edits: ["PRIVATE-FILE-CONTENT"],
            },
          },
        ],
      },
    },
    {
      message: {
        role: "toolResult",
        toolName: "bash",
        isError: false,
        content: [{ type: "text", text: "PRIVATE-OUTPUT" }],
      },
    },
    { message: { role: "user", content: "continue" } },
  ];
  const note = buildCheckpoint(
    entries,
    info,
    "/synthetic/session.jsonl",
    `Done: renderer. Next: tests. ${secret}`,
  );
  const raw = JSON.stringify(note);
  for (const value of [
    secret,
    "PRIVATE-THINKING",
    "PRIVATE-COMMAND",
    "PRIVATE-FILE-CONTENT",
    "PRIVATE-OUTPUT",
  ])
    assert.ok(!raw.includes(value));
  assert.match(note.task, /Fix the renderer/);
  assert.deepEqual(note.touchedFiles, ["src/renderer.ts"]);
  const paths = await saveCheckpoint(f.dir, "synthetic-session", note);
  assert.equal((await stat(paths.directory)).mode & 0o777, 0o700);
  assert.equal((await stat(paths.json)).mode & 0o777, 0o600);
  assert.equal((await stat(paths.markdown)).mode & 0o777, 0o600);
  assert.match(
    (await readCheckpoint(f.dir, "synthetic-session"))!.text,
    /Next: tests/,
  );
  const oldTask = buildCheckpoint(
    [entries[0], ...Array.from({ length: 450 }, () => entries[2]), entries[3]],
    info,
  );
  assert.match(oldTask.task, /Fix the renderer/);
});

test("resume only restores the matching active branch, not already resumed or superseded work", () => {
  const marker = {
    type: "custom",
    customType: "codex-capacity-checkpoint",
    data: { path: "/private/note.md", at: "synthetic-time" },
  };
  const resume = { message: { role: "user", content: "continue" } };
  assert.equal(
    activeCheckpoint([marker, resume], "/private/note.md", "synthetic-time"),
    true,
  );
  assert.equal(
    activeCheckpoint([resume], "/private/note.md", "synthetic-time"),
    false,
  );
  assert.equal(
    activeCheckpoint(
      [marker, resume, { message: { role: "assistant", stopReason: "stop" } }],
      "/private/note.md",
      "synthetic-time",
    ),
    false,
  );
  assert.equal(
    activeCheckpoint(
      [
        marker,
        { message: { role: "user", content: "Start a different task" } },
        resume,
      ],
      "/private/note.md",
      "synthetic-time",
    ),
    false,
  );
});

test("checkpoint handles multibyte bounds and rejects symlink storage/read targets", async (t) => {
  const f = await fixture(t);
  const info = { reason: "unavailable" as const, accounts: [] };
  assert.ok(
    Buffer.byteLength(cleanCheckpointText("漢".repeat(50_000), 2000)) < 2100,
  );
  const target = checkpointPaths(f.dir, "one");
  const outside = join(f.dir, "outside");
  await mkdir(outside);
  await symlink(outside, target.directory);
  await assert.rejects(saveCheckpoint(f.dir, "one", buildCheckpoint([], info)));
  assert.equal(await readCheckpoint(f.dir, "one"), undefined);
});

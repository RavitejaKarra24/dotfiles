import assert from "node:assert/strict";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import {
  createAssistantMessageEventStream,
  normalizeContext,
  type Model,
  type Api,
  type AssistantMessage,
  type AssistantMessageEvent,
  type TranscriptContext,
  type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { getBuiltinModel } from "@earendil-works/pi-ai/providers/all";
import {
  createPool,
  errorMessage,
  portableContext,
  quotaError,
  resetTime,
  sessionKey,
  usageSummary,
  type Account,
} from "./pool.ts";
import { tokenInfo } from "./storage.ts";

const model = getBuiltinModel("openai-codex", "gpt-6.1-sol");
const context = normalizeContext({
  messages: [{ role: "user", content: "Continue the task", timestamp: 1 }],
});
function jwt(name: string) {
  return `test.${Buffer.from(JSON.stringify({ sub: name, exp: 2_000_000_000, "https://api.openai.com/auth": { chatgpt_account_id: "shared-workspace" } })).toString("base64url")}.unsigned`;
}
const tokens = { personal: jwt("alice"), work: jwt("bob") };
function success(): AssistantMessage {
  return {
    ...errorMessage(model, ""),
    stopReason: "stop",
    errorMessage: undefined,
    content: [{ type: "text", text: "OK" }],
  };
}
function stream(events: AssistantMessageEvent[]) {
  const s = createAssistantMessageEventStream();
  for (const event of events) s.push(event);
  s.end();
  return s;
}
async function fixture(
  t: TestContext,
  responder: (
    name: Account,
    ctx: TranscriptContext,
    options: SimpleStreamOptions,
  ) => ReturnType<typeof stream>,
) {
  const dir = await mkdtemp(join(tmpdir(), "codex-pool-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const statePath = join(dir, "state.json");
  const calls: Account[] = [];
  const notices: string[] = [];
  let partialRetries = 0;
  const deps = {
    statePath,
    access: async (name: Account) => tokens[name],
    delegate: (
      _model: Model<Api>,
      ctx: TranscriptContext,
      options: SimpleStreamOptions,
    ) => {
      const name = options.apiKey === tokens.personal ? "personal" : "work";
      calls.push(name);
      return responder(name, ctx, options);
    },
    notify: (text: string) => notices.push(text),
    partialRetry: () => {
      partialRetries++;
    },
    checkUsage: async () => ({
      exhausted: false,
      resetAt: Date.now() + 3_600_000,
      windows: [
        {
          remaining: 100,
          seconds: 18000,
          reset: new Date(Date.now() + 3_600_000).toISOString(),
        },
      ],
    }),
  };
  return {
    deps,
    calls,
    notices,
    statePath,
    get partialRetries() {
      return partialRetries;
    },
    pool: createPool(deps),
  };
}
function done() {
  const message = success();
  return stream([
    { type: "start", partial: message },
    { type: "done", reason: "stop", message },
  ]);
}
async function fail(
  options: SimpleStreamOptions,
  status: number,
  message: string,
) {
  await options.onResponse?.(
    { status, headers: { "retry-after": "120" } },
    model,
  );
  const failure = errorMessage(model, message);
  return stream([
    { type: "start", partial: failure },
    { type: "error", reason: "error", error: failure },
  ]);
}

test("pre-output quota failure switches credentials and retains the exact request", async (t) => {
  const f = await fixture(t, (name, ctx, options) => {
    assert.deepEqual(ctx, context);
    assert.equal(options.transport, "sse");
    assert.equal(options.maxRetries, 0);
    assert.equal(options.reasoning, "high");
    assert.equal(
      options.sessionId,
      sessionKey("session", tokenInfo(tokens[name]).identity),
    );
    if (name === "personal") {
      void options.onResponse?.(
        { status: 429, headers: { "retry-after": "120" } },
        model,
      );
      const error = errorMessage(model, "Usage limit reached");
      return stream([
        { type: "start", partial: error },
        { type: "error", reason: "error", error },
      ]);
    }
    return done();
  });
  const events = [];
  for await (const event of f.pool.stream(model, context, {
    reasoning: "high",
    sessionId: "session",
  }))
    events.push(event);
  assert.deepEqual(f.calls, ["personal", "work"]);
  assert.deepEqual(
    events.map((e) => e.type),
    ["start", "done"],
  );
  assert.equal(f.partialRetries, 0);
  const state = await f.pool.readState();
  assert.equal(state.preferred, "work");
  assert.ok(state.cooldowns.personal! > Date.now() + 3_500_000);
  assert.equal((await stat(f.statePath)).mode & 0o777, 0o600);
  await createPool(f.deps).stream(model, context).result();
  assert.equal(f.calls.at(-1), "work");
});

test("a quota error inside a 200 stream also fails over", async (t) => {
  const f = await fixture(t, (name, _ctx, options) => {
    if (name === "work") return done();
    void options.onResponse?.({ status: 200, headers: {} }, model);
    return stream([
      {
        type: "error",
        reason: "error",
        error: errorMessage(model, "Error Code usage_limit_reached"),
      },
    ]);
  });
  assert.equal(
    (await f.pool.stream(model, context).result()).stopReason,
    "stop",
  );
  assert.deepEqual(f.calls, ["personal", "work"]);
});

test("partial quota errors request a boundary continuation without mixing output", async (t) => {
  const f = await fixture(t, (name) => {
    if (name === "work") return done();
    const partial = {
      ...errorMessage(model, "usage_limit_reached"),
      content: [{ type: "text" as const, text: "Started" }],
    };
    return stream([
      { type: "start", partial },
      { type: "text_delta", contentIndex: 0, delta: "Started", partial },
      { type: "error", reason: "error", error: partial },
    ]);
  });
  const events = [];
  for await (const event of f.pool.stream(model, context)) events.push(event);
  assert.deepEqual(f.calls, ["personal"]);
  assert.deepEqual(
    events.map((e) => e.type),
    ["start", "text_delta", "error"],
  );
  assert.equal(f.partialRetries, 1);
  await f.pool.stream(model, context).result();
  assert.deepEqual(f.calls, ["personal", "work"]);
});

test("both exhausted accounts stop after one attempt each and stay on cooldown", async (t) => {
  const f = await fixture(t, () =>
    stream([
      {
        type: "error",
        reason: "error",
        error: errorMessage(model, "no credits remaining"),
      },
    ]),
  );
  const result = await f.pool.stream(model, context).result();
  assert.match(
    result.errorMessage!,
    /Both Codex subscriptions are unavailable/,
  );
  assert.deepEqual(f.calls, ["personal", "work"]);
  assert.equal(f.partialRetries, 0);
  await f.pool.stream(model, context).result();
  assert.deepEqual(f.calls, ["personal", "work"]);
});

test("non-quota errors preserve the failure without switching accounts", async (t) => {
  const f = await fixture(t, () =>
    stream([
      {
        type: "error",
        reason: "error",
        error: errorMessage(model, "HTTP 500: upstream error"),
      },
    ]),
  );
  assert.match(
    (await f.pool.stream(model, context).result()).errorMessage!,
    /HTTP 500/,
  );
  assert.deepEqual(f.calls, ["personal"]);
  assert.equal(f.partialRetries, 0);
  assert.deepEqual((await f.pool.readState()).cooldowns, {});
});

test("rejected login fails over without waiting for a token refresh", async (t) => {
  const f = await fixture(t, (name, _ctx, options) => {
    if (name === "work") return done();
    void options.onResponse?.({ status: 401, headers: {} }, model);
    return stream([
      {
        type: "error",
        reason: "error",
        error: errorMessage(model, "Token rejected"),
      },
    ]);
  });
  assert.equal(
    (await f.pool.stream(model, context).result()).stopReason,
    "stop",
  );
  assert.deepEqual(f.calls, ["personal", "work"]);
});

test("missing credentials skip to the other account and redact the source error", async (t) => {
  const f = await fixture(t, () => done());
  const pool = createPool({
    ...f.deps,
    access: async (name) => {
      if (name === "personal") throw new Error("secret-refresh-token");
      return tokens.work;
    },
  });
  assert.equal((await pool.stream(model, context).result()).stopReason, "stop");
  assert.deepEqual(f.calls, ["work"]);
  assert.ok(f.notices.every((n) => !n.includes("secret-refresh-token")));
});

test("abort never rotates or queues another model request", async (t) => {
  const f = await fixture(t, () => done());
  const controller = new AbortController();
  controller.abort();
  assert.equal(
    (
      await f.pool
        .stream(model, context, { signal: controller.signal })
        .result()
    ).stopReason,
    "aborted",
  );
  assert.deepEqual(f.calls, []);
  const stopped = createPool({
    ...f.deps,
    delegate: () =>
      stream([
        {
          type: "error",
          reason: "aborted",
          error: errorMessage(model, "Request aborted", true),
        },
      ]),
  });
  assert.equal(
    (await stopped.stream(model, context).result()).stopReason,
    "aborted",
  );
  assert.equal(f.partialRetries, 0);
});

test("manual selection clears its cooldown and expired cooldowns are eligible", async (t) => {
  const f = await fixture(t, () => done());
  await writeFile(
    f.statePath,
    JSON.stringify({
      preferred: "personal",
      cooldowns: { personal: Date.now() + 60_000, work: Date.now() - 1 },
    }),
  );
  await f.pool.stream(model, context).result();
  assert.deepEqual(f.calls, ["work"]);
  await f.pool.select("personal");
  assert.equal((await f.pool.readState()).cooldowns.personal, undefined);
  await f.pool.stream(model, context).result();
  assert.deepEqual(f.calls, ["work", "personal"]);
});

test("portable context retains history and tool pairing while dropping account-bound IDs", () => {
  const oldIdentity = tokenInfo(tokens.personal).identity;
  const newIdentity = tokenInfo(tokens.work).identity;
  const assistant = {
    ...success(),
    codexAccountIdentity: oldIdentity,
    responseId: "resp_old",
    content: [
      {
        type: "thinking" as const,
        thinking: "summary",
        thinkingSignature: '{"id":"rs_old","encrypted_content":"opaque"}',
      },
      {
        type: "text" as const,
        text: "Progress",
        textSignature: '{"v":1,"id":"msg_old","phase":"commentary"}',
      },
      {
        type: "toolCall" as const,
        id: "call_done|fc_old",
        name: "bash",
        arguments: { command: "done" },
      },
    ],
  };
  const history: TranscriptContext = {
    ...context,
    messages: [
      ...context.messages,
      assistant,
      {
        role: "toolResult",
        toolName: "bash",
        toolCallId: "call_done|fc_old",
        content: [{ type: "text", text: "completed" }],
        isError: false,
        timestamp: 2,
      },
    ],
  };
  const portable = portableContext(history, newIdentity);
  const changed = portable.messages[1] as AssistantMessage;
  assert.equal(changed.responseId, undefined);
  assert.deepEqual(changed.content[0], {
    type: "thinking",
    thinking: "summary",
    thinkingSignature: undefined,
  });
  assert.deepEqual(changed.content[1], {
    type: "text",
    text: "Progress",
    textSignature: '{"v":1,"id":"","phase":"commentary"}',
  });
  assert.equal((changed.content[2] as { id: string }).id, "call_done");
  assert.equal(
    (portable.messages[2] as { toolCallId: string }).toolCallId,
    "call_done",
  );
  assert.equal(assistant.responseId, "resp_old");
  assert.equal(
    (portableContext(history, oldIdentity).messages[1] as AssistantMessage)
      .responseId,
    "resp_old",
  );
  assert.notEqual(
    sessionKey("session", oldIdentity),
    sessionKey("session", newIdentity),
  );
});

test("malformed state stops safely without contacting either account", async (t) => {
  const f = await fixture(t, () => done());
  await writeFile(f.statePath, "invalid");
  assert.match(
    (await f.pool.stream(model, context).result()).errorMessage!,
    /pool failed/,
  );
  assert.deepEqual(f.calls, []);
});

test("cooldowns honor retry headers and subscription windows", () => {
  const now = Date.now();
  assert.equal(resetTime({ "retry-after-ms": "1500" }, "", now), now + 1500);
  assert.equal(resetTime({ "retry-after": "30" }, "", now), now + 30_000);
  assert.equal(resetTime({}, "Try again in ~15 min", now), now + 900_000);
  assert.equal(resetTime({}, "unknown", now), now + 300_000);
  const reset = Math.floor(now / 1000) + 1000;
  const summary = usageSummary({
    rate_limit: {
      allowed: false,
      primary_window: {
        used_percent: 100,
        reset_at: reset,
        limit_window_seconds: 18000,
      },
      secondary_window: { used_percent: 20 },
    },
  });
  assert.equal(summary.resetAt, reset * 1000);
  assert.equal(summary.exhausted, true);
  assert.deepEqual(
    summary.windows.map((w) => w.remaining),
    [0, 80],
  );
  assert.equal(quotaError(429, "unknown"), true);
  assert.equal(quotaError(403, "permission denied"), false);
  assert.equal(quotaError(200, "no credits remaining"), true);
});

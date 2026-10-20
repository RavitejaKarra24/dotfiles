// Runs only in the isolated CLI regression-test process. Every request is
// intercepted; synthetic credentials never leave the process.
import assert from "node:assert/strict";
import { appendFileSync, existsSync } from "node:fs";
import { zstdDecompressSync } from "node:zlib";

const scenario = process.env.CODEX_TEST_SCENARIO;
let requestNumber = 0;
const depleted = new Set();
function sse(events) {
  return new Response(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}
function completed(items) {
  return [
    { type: "response.created", response: { id: `resp_${requestNumber}` } },
    ...items.flatMap((item, output_index) => [
      { type: "response.output_item.added", output_index, item },
      { type: "response.output_item.done", output_index, item },
    ]),
    {
      type: "response.completed",
      response: {
        id: `resp_${requestNumber}`,
        status: "completed",
        output: items,
        usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
      },
    },
  ];
}
const mockFetch = async (url, options) => {
  url = String(url);
  const recharged = Boolean(
    process.env.CODEX_TEST_RECHARGE &&
    existsSync(process.env.CODEX_TEST_RECHARGE),
  );
  if (url.endsWith("/wham/usage")) {
    const credential = new Headers(options.headers).get("authorization");
    const who = JSON.parse(
      Buffer.from(credential.slice(7).split(".")[1], "base64url"),
    ).sub;
    const used = recharged
      ? 0
      : ["both-low", "reserve-tools"].includes(scenario)
        ? 97
        : scenario === "both-zero" || depleted.has(who)
          ? 100
          : scenario === "proactive" && who === "personal"
            ? 97
            : 0;
    return Response.json({
      rate_limit: {
        allowed: used < 100,
        limit_reached: used === 100,
        primary_window: {
          used_percent: used,
          limit_window_seconds: 18000,
          reset_at: Math.floor(Date.now() / 1000) + 3600,
        },
      },
    });
  }
  assert.ok(
    url.endsWith("/codex/responses"),
    `Unexpected network request: ${url}`,
  );
  const headers = new Headers(options.headers);
  const body = JSON.parse(
    headers.get("content-encoding") === "zstd"
      ? zstdDecompressSync(options.body).toString("utf8")
      : options.body,
  );
  const claims = JSON.parse(
    Buffer.from(
      headers.get("authorization").slice(7).split(".")[1],
      "base64url",
    ),
  );
  const account = claims.sub;
  requestNumber++;
  appendFileSync(
    process.env.CODEX_TEST_TRACE,
    JSON.stringify({
      requestNumber,
      account,
      body,
      session: headers.get("session_id"),
    }) + "\n",
  );
  assert.equal(body.model, "gpt-6.1-sol");
  if (["both-low", "reserve-tools"].includes(scenario)) {
    if (recharged) {
      assert.ok(
        JSON.stringify(body.input).includes("saved checkpoint as task data"),
        "Continue must restore only the matching active checkpoint",
      );
      return sse(
        completed([
          {
            type: "message",
            id: "msg_resumed",
            role: "assistant",
            phase: "final_answer",
            content: [
              { type: "output_text", text: "RESUMED_OK", annotations: [] },
            ],
          },
        ]),
      );
    }
    assert.ok(
      JSON.stringify(body.input).includes("STOP IMPLEMENTATION"),
      "Only a checkpoint-only reserve response may be requested",
    );
    const items = [
      {
        type: "message",
        id: "msg_checkpoint",
        role: "assistant",
        phase: "final_answer",
        content: [
          {
            type: "output_text",
            text: "RESERVE_CHECKPOINT_OK. Reported progress is saved. Next: inspect partial files and run remaining tests.",
            annotations: [],
          },
        ],
      },
    ];
    if (scenario === "reserve-tools")
      items.push({
        type: "function_call",
        id: "fc_forbidden",
        call_id: "call_forbidden",
        name: "bash",
        arguments: JSON.stringify({
          command: "printf 'WRONG\\n' >> counter.txt",
        }),
      });
    return sse(completed(items));
  }
  if (scenario === "proactive") {
    assert.equal(account, "work");
    assert.equal(requestNumber, 1);
    return sse(
      completed([
        {
          type: "message",
          id: "msg_proactive",
          role: "assistant",
          phase: "final_answer",
          content: [
            { type: "output_text", text: "PROACTIVE_OK", annotations: [] },
          ],
        },
      ]),
    );
  }
  if (
    scenario === "both-exhausted" ||
    (requestNumber === 2 && scenario === "quota")
  ) {
    depleted.add(account);
    return Response.json(
      {
        error: {
          code: "usage_limit_reached",
          message: "Codex usage limit reached",
        },
      },
      { status: 429, headers: { "retry-after": "120" } },
    );
  }
  if (requestNumber === 1) {
    assert.equal(account, "personal");
    const reasoning = {
      type: "reasoning",
      id: "rs_personal",
      summary: [{ type: "summary_text", text: "Run the fixture tool" }],
      encrypted_content: "personal-only",
    };
    const tool = {
      type: "function_call",
      id: "fc_personal",
      call_id: "call_completed",
      name: "bash",
      arguments: JSON.stringify({
        command:
          "printf 'executed\\n' >> counter.txt; printf 'TOOL_COMPLETED\\n'",
      }),
    };
    return sse(completed([reasoning, tool]));
  }
  if (requestNumber === 2 && scenario === "partial") {
    depleted.add(account);
    const message = {
      type: "message",
      id: "msg_interrupted",
      role: "assistant",
      phase: "commentary",
      content: [],
    };
    const tool = {
      type: "function_call",
      id: "fc_unexecuted",
      call_id: "call_unexecuted",
      name: "bash",
      arguments: JSON.stringify({
        command: "printf 'WRONG\\n' >> counter.txt",
      }),
    };
    return sse([
      { type: "response.created", response: { id: "resp_partial" } },
      { type: "response.output_item.added", output_index: 0, item: message },
      {
        type: "response.output_text.delta",
        output_index: 0,
        delta: "I have completed the first action.",
      },
      { type: "response.output_item.added", output_index: 1, item: tool },
      { type: "response.output_item.done", output_index: 1, item: tool },
      {
        type: "error",
        code: "usage_limit_reached",
        message: "Usage limit reached during streaming",
      },
    ]);
  }
  assert.equal(account, "work");
  assert.equal(requestNumber, 3);
  assert.ok(
    body.input.some(
      (item) =>
        item.type === "function_call_output" &&
        item.call_id === "call_completed" &&
        item.output.includes("TOOL_COMPLETED"),
    ),
  );
  assert.ok(
    body.input.some(
      (item) =>
        item.type === "function_call" && item.call_id === "call_completed",
    ),
  );
  assert.ok(
    !body.input.some(
      (item) =>
        item.id === "rs_personal" ||
        item.id === "fc_personal" ||
        item.encrypted_content === "personal-only",
    ),
  );
  assert.ok(!body.input.some((item) => item.call_id === "call_unexecuted"));
  if (scenario === "partial") {
    assert.ok(
      JSON.stringify(body.input).includes("Continue the existing task"),
    );
    assert.ok(
      JSON.stringify(body.input).includes("I have completed the first action"),
    );
  }
  return sse(
    completed([
      {
        type: "message",
        id: "msg_work",
        role: "assistant",
        phase: "final_answer",
        content: [
          { type: "output_text", text: "FAILOVER_OK", annotations: [] },
        ],
      },
    ]),
  );
};
// Pi installs Undici during startup. Keep the test transport in place through
// that initialization without allowing a single real network request.
Object.defineProperty(globalThis, "fetch", {
  configurable: true,
  get: () => mockFetch,
  set: () => {},
});

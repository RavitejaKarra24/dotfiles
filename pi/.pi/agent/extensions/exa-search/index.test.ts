import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  contentsOutcome,
  exaRequest,
  formatOutput,
  readApiKey,
} from "./index.ts";
import { createTransport, retryAfterMs } from "./transport.ts";

const key = "test-exa-key-not-real";

const idleSignal = () => new AbortController().signal;

test("contents requests retain redacted partial/all-failure outcomes without per-URL retries", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      results: [{ url: "ok", text: "page " + key }],
      statuses: [{ id: "bad", status: "error", error: { tag: key } }],
    }),
  );
  const mixed = await exaRequest(
    "contents",
    { urls: ["ok", "bad"] },
    undefined,
    1000,
    key,
  );
  assert.equal(
    fetch.mock.callCount(),
    1,
    "one batch request, not per-URL fanout",
  );
  assert.equal(mixed.results.length, 1);
  assert.doesNotMatch(JSON.stringify(mixed), new RegExp(key));
  assert.match(JSON.stringify(mixed), /REDACTED/);
  const failed = await exaRequest(
    "contents",
    { urls: ["bad", "omitted"] },
    undefined,
    1000,
    key,
  );
  assert.equal(failed.results.length, 0);
  assert.match(JSON.stringify(failed.statuses), /MISSING_RESULT/);
  const single = await exaRequest(
    "contents",
    { urls: ["bad"] },
    undefined,
    1000,
    key,
  );
  assert.equal(single.results.length, 0);
  assert.doesNotMatch(JSON.stringify(single), new RegExp(key));
});

test("contents matches original IDs when result URLs are canonicalized", () => {
  const outcome = contentsOutcome(
    {
      results: [{ id: "original", url: "canonical", text: "page" }],
      statuses: [{ id: "original", status: "success" }],
    },
    ["original"],
  );
  assert.equal(outcome.results[0].url, "canonical");
  assert.equal(outcome.statuses[0].status, "success");
});

test("contents synthetic missing IDs and metadata cannot reintroduce credentials", async () => {
  const request = createTransport({
    fetch: async () =>
      Response.json({
        results: [],
        notices: [
          "Bearer token-secret https://user:pass@host/?token=other-secret",
        ],
      }),
  });
  const result = await exaRequest(
    "contents",
    { urls: ["https://host/?api_key=" + key] },
    undefined,
    1000,
    key,
    request,
  );
  assert.doesNotMatch(
    JSON.stringify(result),
    /test-exa-key|token-secret|user:pass|other-secret/,
  );
  assert.match(JSON.stringify(result), /MISSING_RESULT/);
});

test("retries interrupted response bodies without exposing transport diagnostics", async () => {
  let calls = 0;
  const waits: number[] = [];
  const broken = new Response();
  broken.json = async () => {
    throw new TypeError("response terminated " + key);
  };
  const request = createTransport({
    fetch: async () =>
      ++calls === 1 ? broken : Response.json({ results: [] }),
    sleep: async (ms) => {
      waits.push(ms);
    },
  });
  assert.deepEqual(await request("search", {}, idleSignal(), key), {
    results: [],
  });
  assert.equal(calls, 2);
  assert.deepEqual(waits, [250]);
});

test("default concurrency and pending queue are bounded", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  const request = createTransport({
    fetch: async () => {
      calls++;
      await gate;
      return Response.json({ results: [] });
    },
  });
  const controllers = Array.from({ length: 68 }, () => new AbortController());
  const operations = controllers.map((controller) =>
    request("search", {}, controller.signal, key),
  );
  const settled = Promise.allSettled(operations);
  await assert.rejects(
    request("search", {}, idleSignal(), key),
    /queue is full/,
  );
  assert.equal(calls, 4);
  for (const controller of controllers) controller.abort();
  release();
  const results = await settled;
  assert.equal(
    results.filter((result) => result.status === "rejected").length,
    64,
  );
  assert.equal(calls, 4);
});

test("bounded transient retries respect seconds/date Retry-After and never retry auth/credits", async () => {
  assert.equal(retryAfterMs("2", 0), 2000);
  assert.equal(retryAfterMs("Thu, 01 Jan 1970 00:00:03 GMT", 1000), 2000);
  assert.equal(retryAfterMs("invalid", 0), undefined);
  for (const status of [401, 402, 403, 400, 408, 429, 500, 502, 503, 504]) {
    let calls = 0;
    const waits: number[] = [];
    const request = createTransport({
      fetch: async () => {
        calls++;
        return new Response("secret body " + key, {
          status,
          headers: { "retry-after": "2" },
        });
      },
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    await assert.rejects(
      request("search", {}, idleSignal(), key),
      new RegExp(`HTTP ${status}`),
    );
    const transient = [408, 429, 500, 502, 503, 504].includes(status);
    assert.equal(calls, transient ? 3 : 1);
    assert.deepEqual(waits, transient ? [2000, 2000] : []);
  }
  let calls = 0;
  const request = createTransport({
    fetch: async () => {
      calls++;
      return new Response(null, {
        status: 429,
        headers: { "retry-after": "999" },
      });
    },
    sleep: async () => {
      assert.fail("must not retry before a long Retry-After");
    },
  });
  await assert.rejects(request("search", {}, idleSignal(), key), /HTTP 429/);
  assert.equal(calls, 1);
});

test("retries transport failures, succeeds after backoff, and does not retry invalid JSON", async () => {
  let calls = 0;
  const waits: number[] = [];
  const request = createTransport({
    fetch: async () => {
      if (++calls < 3) throw new TypeError("fetch failed " + key);
      return Response.json({ results: [] });
    },
    sleep: async (ms) => {
      waits.push(ms);
    },
  });
  assert.deepEqual(await request("search", {}, idleSignal(), key), {
    results: [],
  });
  assert.deepEqual(waits, [250, 500]);
  calls = 0;
  const invalid = createTransport({
    fetch: async () => {
      calls++;
      return new Response("invalid " + key);
    },
  });
  await assert.rejects(
    invalid("search", {}, idleSignal(), key),
    /invalid JSON/,
  );
  assert.equal(calls, 1);
});

test("bounds concurrent requests, cancels queued work, and releases slots during backoff", async () => {
  let releaseFirst!: () => void;
  let startedFirst!: () => void;
  const firstStarted = new Promise<void>((resolve) => {
    startedFirst = resolve;
  });
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let active = 0;
  let peak = 0;
  let calls = 0;
  const request = createTransport({
    concurrency: 1,
    fetch: async () => {
      calls++;
      active++;
      peak = Math.max(peak, active);
      if (calls === 1) {
        startedFirst();
        await firstGate;
      }
      active--;
      return Response.json({ results: [] });
    },
  });
  const first = request("search", {}, idleSignal(), key);
  await firstStarted;
  const abort = new AbortController();
  const queued = request("search", {}, abort.signal, key);
  const cancelled = assert.rejects(queued);
  abort.abort();
  await cancelled;
  const second = request("contents", {}, idleSignal(), key);
  releaseFirst();
  await Promise.all([first, second]);
  assert.equal(peak, 1);
  assert.equal(calls, 2);

  let resume!: () => void;
  let sleeping!: () => void;
  const asleep = new Promise<void>((resolve) => {
    sleeping = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    resume = resolve;
  });
  calls = 0;
  const retrying = createTransport({
    concurrency: 1,
    fetch: async () =>
      ++calls === 1
        ? new Response(null, { status: 503 })
        : Response.json({ results: [] }),
    sleep: async () => {
      sleeping();
      await gate;
    },
  });
  const retry = retrying("search", {}, idleSignal(), key);
  await asleep;
  await retrying("contents", {}, idleSignal(), key);
  assert.equal(
    calls,
    2,
    "unrelated request runs during another request's backoff",
  );
  resume();
  await retry;
  assert.equal(calls, 3);
});

test("cancellation during retry wait stops further requests", async () => {
  const abort = new AbortController();
  let calls = 0;
  const request = createTransport({
    fetch: async () => {
      calls++;
      return new Response(null, { status: 503 });
    },
    sleep: async (_ms, signal) => {
      abort.abort();
      signal.throwIfAborted();
    },
  });
  await assert.rejects(
    exaRequest("search", {}, abort.signal, 1000, key, request),
    /cancelled/,
  );
  assert.equal(calls, 1);
});

test("redacts credentials in all payload fields before text, details or structured consumers see them", async () => {
  const unusualKey = 'test-key/"quoted';
  const request = createTransport({
    fetch: async () =>
      Response.json({
        results: [
          {
            url: "https://example.com/" + encodeURIComponent(unusualKey),
            text: unusualKey,
          },
        ],
        notices: [unusualKey],
        authorization: "Bearer unrelated-secret",
        apiKey: "other-secret",
      }),
  });
  const result = await exaRequest(
    "search",
    {},
    undefined,
    1000,
    unusualKey,
    request,
  );
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes(unusualKey));
  assert.ok(!serialized.includes(encodeURIComponent(unusualKey)));
  assert.doesNotMatch(serialized, /unrelated-secret|other-secret/);
  assert.match(serialized, /REDACTED/);
});

test("per-URL outcomes preserve successes, explicit failures, empty text and omitted URLs without fanout", () => {
  const outcome = contentsOutcome(
    {
      results: [
        { url: "ok", text: "page" },
        { url: "bad", text: "stale page" },
        { url: "empty", text: " " },
      ],
      statuses: [
        { id: "bad", status: "error", error: { tag: "CRAWL_NOT_FOUND" } },
      ],
    },
    ["ok", "bad", "empty", "missing"],
  );
  assert.deepEqual(outcome.results, [{ url: "ok", text: "page" }]);
  assert.deepEqual(
    outcome.statuses.map((status) => [
      status.id,
      status.status,
      status.error?.tag,
    ]),
    [
      ["ok", "success", undefined],
      ["bad", "error", "CRAWL_NOT_FOUND"],
      ["empty", "error", "EMPTY_CONTENT"],
      ["missing", "error", "MISSING_RESULT"],
    ],
  );
});

test("prefers the environment over an env file", () => {
  assert.equal(
    readApiKey({ EXA_API_KEY: " test " }, "/does-not-exist"),
    "test",
  );
  assert.equal(readApiKey({}, "/does-not-exist"), undefined);
});

test("reads unquoted, quoted and export-prefixed .env credentials", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pi-exa-test-"));
  try {
    const path = join(dir, ".env");
    for (const line of [
      "EXA_API_KEY=test # comment",
      'export EXA_API_KEY="test" # comment',
      "EXA_API_KEY='test'",
    ]) {
      await writeFile(path, "# example\nOTHER=value\n" + line);
      assert.equal(readApiKey({}, path), "test");
    }
    await writeFile(path, "EXA_API_KEY= # empty");
    assert.equal(readApiKey({}, path), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("posts authenticated search options and retains notices but not warnings", async (t) => {
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    assert.equal(url, "https://api.exa.ai/search");
    assert.equal(init.method, "POST");
    assert.equal(new Headers(init.headers).get("x-api-key"), key);
    assert.deepEqual(JSON.parse(String(init.body)), {
      query: "Exa documentation",
      numResults: 5,
    });
    assert.ok(init.signal);
    assert.equal(init.redirect, "error");
    return Response.json({
      results: [{ url: "https://exa.ai/docs", highlights: ["Docs"] }],
      notices: ["notice"],
      warnings: ["warning"],
      costDollars: { total: 0.01 },
    });
  });
  const result = await exaRequest(
    "search",
    { query: "Exa documentation", numResults: 5 },
    undefined,
    1000,
    key,
  );
  assert.equal(result.results[0].highlights?.[0], "Docs");
  assert.ok("notices" in result);
  assert.ok("costDollars" in result);
  assert.ok(!("warnings" in result));
});

test("contents preserves partial failure statuses", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({
      results: [{ url: "https://example.com", text: "Page text" }],
      statuses: [
        { id: "https://example.com", status: "success" },
        {
          id: "https://example.org",
          status: "error",
          error: { tag: "CRAWL_NOT_FOUND" },
        },
      ],
    }),
  );
  const result = await exaRequest(
    "contents",
    { urls: ["https://example.com", "https://example.org"], text: true },
    undefined,
    1000,
    key,
  );
  assert.equal(result.results[0].text, "Page text");
  assert.equal(result.statuses?.[1].error?.tag, "CRAWL_NOT_FOUND");
});

for (const status of [401, 402, 429, 500]) {
  test(
    "reports HTTP " + status + " without exposing response bodies",
    async (t) => {
      t.mock.method(
        globalThis,
        "fetch",
        async () => new Response(key, { status }),
      );
      await assert.rejects(
        exaRequest(
          "search",
          {},
          undefined,
          1000,
          key,
          createTransport({ sleep: async () => {} }),
        ),
        (error: unknown) => {
          assert.ok(error instanceof Error);
          assert.match(error.message, new RegExp("HTTP " + status));
          assert.ok(!error.message.includes(key));
          return true;
        },
      );
    },
  );
}

test("redacts credentials in underlying errors", async (t) => {
  t.mock.method(globalThis, "fetch", async () => {
    throw new Error("Network failure " + key);
  });
  await assert.rejects(
    exaRequest("search", {}, undefined, 1000, key),
    /Exa search network request failed/,
  );
});

test("rejects missing credentials without making a request", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("must not fetch");
  });
  await assert.rejects(
    exaRequest("search", {}, undefined, 1000, ""),
    /Missing EXA_API_KEY/,
  );
  assert.equal(fetch.mock.callCount(), 0);
});

test("validates successful API response shape", async (t) => {
  t.mock.method(globalThis, "fetch", async () =>
    Response.json({ results: [{ url: 123 }] }),
  );
  await assert.rejects(
    exaRequest("search", {}, undefined, 1000, key),
    /invalid response/,
  );
});

test("aborts in-flight HTTP requests when cancelled", async (t) => {
  const controller = new AbortController();
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: string, init: RequestInit) => {
      assert.ok(init.signal);
      const signal = init.signal;
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
        controller.abort();
      });
    },
  );
  await assert.rejects(
    exaRequest("search", {}, controller.signal, 1000, key),
    /cancelled/,
  );
});

test("does not fetch after cancellation", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json({ results: [] }),
  );
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(exaRequest("search", {}, controller.signal, 1000, key));
  assert.equal(fetch.mock.callCount(), 0);
});

test("times out and aborts the HTTP request", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async (_url: string, init: RequestInit) => {
      assert.ok(init.signal);
      const signal = init.signal;
      return new Promise<Response>((_resolve, reject) => {
        // Hold the event loop open: AbortSignal.timeout timers are unref'd.
        const timer = setTimeout(
          () => reject(new Error("did not abort")),
          1000,
        );
        signal.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            reject(signal.reason);
          },
          { once: true },
        );
      });
    },
  );
  await assert.rejects(
    exaRequest("search", {}, undefined, 10, key),
    /timed out after 10ms/,
  );
});

test("keeps short output intact and saves full oversized output", async () => {
  assert.equal(await formatOutput("hello", "search"), "hello");
  const text = "x".repeat(60_000);
  const output = await formatOutput(text, "contents");
  assert.match(output, /Output truncated/);
  const path = output.match(/Full output saved to: (.+)\]$/)?.[1];
  assert.ok(path);
  try {
    assert.equal(await readFile(path, "utf8"), text);
  } finally {
    await rm(join(path, ".."), { recursive: true, force: true });
  }
});

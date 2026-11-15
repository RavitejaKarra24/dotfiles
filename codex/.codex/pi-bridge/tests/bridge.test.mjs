import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const serverPath = resolve(here, "../server.mjs");
const agentDir =
  process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi/agent");
const require = createRequire(join(agentDir, "package.json"));
const { Client } = await import(
  pathToFileURL(require.resolve("@modelcontextprotocol/sdk/client/index.js"))
);
const { StdioClientTransport } = await import(
  pathToFileURL(require.resolve("@modelcontextprotocol/sdk/client/stdio.js"))
);
const keyOne = "pi-bridge-offline-key-one+slash/";
const keyTwo = "pi-bridge-offline-key-two";

function safeEnv(home, extra = {}) {
  // Deliberately do NOT spread process.env or read real credential values.
  return {
    HOME: home,
    PATH: "/opt/homebrew/bin:/usr/bin:/bin",
    NODE_OPTIONS: "",
    NODE_PATH: "",
    PI_CODING_AGENT_DIR: agentDir,
    EXA_API_KEY: "",
    ...extra,
  };
}

async function fixture(t, extraEnv = {}) {
  const home = await mkdtemp(join(tmpdir(), "pi-bridge-test-"));
  const envDir = join(home, ".pi/agent");
  await mkdir(join(envDir, "extensions"), { recursive: true });
  await writeFile(join(envDir, "package.json"), "{}");
  await symlink(
    join(agentDir, "node_modules"),
    join(envDir, "node_modules"),
    "dir",
  );
  await symlink(
    join(agentDir, "extensions/exa-search"),
    join(envDir, "extensions/exa-search"),
    "dir",
  );
  await writeFile(
    join(envDir, "extensions/poison.ts"),
    'throw new Error("GLOBAL EXTENSION MUST NOT LOAD");',
  );
  // Poison global/project extensions prove discovery isn't performed, even
  // when the child starts from a cwd with Pi extensions present.
  await mkdir(join(home, ".pi/extensions"), { recursive: true });
  await writeFile(
    join(home, ".pi/extensions/poison.ts"),
    'throw new Error("PROJECT EXTENSION MUST NOT LOAD");',
  );
  const linkedDirectory = join(home, "linked-bridge");
  await symlink(dirname(serverPath), linkedDirectory, "dir");
  const client = new Client({ name: "offline-bridge-test", version: "1.0.0" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      "--import",
      join(here, "offline-preload.mjs"),
      join(linkedDirectory, "server.mjs"),
    ],
    env: safeEnv(home, { PI_CODING_AGENT_DIR: envDir, ...extraEnv }),
    cwd: home,
    stderr: "pipe",
  });
  let stderr = "";
  const protocolErrors = [];
  transport.stderr.on("data", (chunk) => (stderr += chunk));
  client.onerror = (error) => protocolErrors.push(error);
  t.after(async () => {
    await client.close();
    assert.equal(stderr, "", "No stderr or credential diagnostics");
    assert.deepEqual(protocolErrors, [], "Only JSON-RPC on stdout");
    const entries = await events(home);
    assert.ok(!entries.some(({ event }) => event.startsWith("forbidden-")));
    await rm(home, { recursive: true, force: true });
  });
  await client.connect(transport, { timeout: 20_000 });
  return { client, transport, home, envPath: join(envDir, ".env") };
}

async function events(home) {
  try {
    return (await readFile(join(home, "events.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

async function waitForEvent(home, event, mode) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (
      (await events(home)).some(
        (entry) => entry.event === event && entry.mode === mode,
      )
    )
      return;
    await delay(10);
  }
  assert.fail(`Missing fixture event: ${event}/${mode}`);
}

const text = (result) => result.content.map((item) => item.text).join("\n");
function assertClean(result) {
  const serialized = JSON.stringify(result);
  for (const secret of [
    keyOne,
    keyTwo,
    encodeURIComponent(keyOne),
    "fake-token",
    "fixture-token",
    "user:password@",
  ])
    assert.ok(!serialized.includes(secret), "Credential must not be exposed");
  assert.deepEqual(Object.keys(result).sort(), ["content", "isError"]);
}

// Every tool call below uses the real MCP client, JSON-RPC stdio transport,
// installed Pi loader, and current allowlisted Exa extension. Only fetch is fake.
test(
  "live Exa tools over MCP stdio (offline)",
  { timeout: 60_000 },
  async (t) => {
    const { client, home, envPath } = await fixture(t);
    const call = (name, args) => client.callTool({ name, arguments: args });

    await t.test(
      "initialize and list exactly three live schemas + guidance",
      async () => {
        assert.equal(client.getServerVersion().name, "pi-exa-bridge");
        assert.deepEqual(client.getServerCapabilities(), { tools: {} });
        assert.match(client.getInstructions(), /No Pi sessions, events, hooks/);
        assert.match(client.getInstructions(), /includeDomains/);
        assert.match(client.getInstructions(), /maxAgeHours: 0/);
        const { tools } = await client.listTools();
        assert.deepEqual(
          tools.map((tool) => tool.name),
          ["search", "scrape", "get_contents"],
        );
        const [search, scrape, contents] = tools;
        for (const tool of tools) {
          assert.equal(tool.inputSchema.type, "object");
          assert.match(tool.description, /Usage guidelines:/);
          assert.equal(tool.annotations.openWorldHint, true);
          assert.equal(tool.outputSchema, undefined);
        }
        assert.deepEqual(search.inputSchema.required, ["query"]);
        assert.equal(search.inputSchema.properties.query.minLength, 1);
        assert.equal(search.inputSchema.properties.limit.maximum, 100);
        assert.equal(search.inputSchema.properties.timeout.maximum, 120_000);
        assert.equal(search.inputSchema.properties.maxAgeHours.minimum, -1);
        assert.ok(
          search.inputSchema.properties.type.enum.includes("deep-reasoning"),
        );
        assert.deepEqual(scrape.inputSchema.required, ["url"]);
        assert.equal(
          scrape.inputSchema.properties.includeMetadata.type,
          "boolean",
        );
        assert.deepEqual(contents.inputSchema.required, ["urls"]);
        assert.equal(contents.inputSchema.properties.urls.minItems, 1);
        assert.equal(contents.inputSchema.properties.urls.maxItems, 100);
        assert.deepEqual(
          await events(home),
          [],
          "Listing never reads credentials/fetches",
        );
      },
    );

    await t.test(
      "reject invalid inputs and unknown tools before fetch",
      async () => {
        const badCalls = [
          ["search", {}],
          ["search", { query: "" }],
          ["search", { query: "q", limit: 101 }],
          ["search", { query: "q", limit: "5" }],
          ["search", { query: "q", limit: 1.5 }],
          ["search", { query: "q", type: "imaginary" }],
          ["search", { query: "q", maxAgeHours: -2 }],
          ["search", { query: "q", timeout: 120_001 }],
          ["scrape", { url: "" }],
          ["scrape", { url: "https://example.test/", includeMetadata: "true" }],
          ["get_contents", { urls: [] }],
          ["get_contents", { urls: [""] }],
          ["get_contents", { urls: Array(101).fill("https://example.test/") }],
          ["unknown-secret-tool", {}],
        ];
        for (const [name, args] of badCalls)
          await assert.rejects(call(name, args), (error) => {
            assert.equal(error.code, -32602);
            assert.ok(!error.message.includes("unknown-secret-tool"));
            return true;
          });
        assert.deepEqual(await events(home), []);
      },
    );

    await t.test(
      "missing credentials fail lazily without network",
      async () => {
        const result = await call("search", { query: "offline" });
        assert.equal(result.isError, true);
        assert.match(text(result), /EXA_API_KEY/);
        assertClean(result);
        assert.deepEqual(await events(home), []);
        await writeFile(envPath, `EXA_API_KEY='${keyOne}'\n`, { mode: 0o600 });
      },
    );

    await t.test(
      "search success reuses live defaults, notices, and redaction",
      async () => {
        const result = await call("search", { query: "offline" });
        assert.equal(result.isError, false);
        assertClean(result);
        const payload = JSON.parse(text(result));
        assert.equal(payload.results[0].title, "Offline search");
        assert.equal(payload.credentialSource, "one");
        assert.equal(payload.request.numResults, 5);
        assert.equal(payload.request.type, "auto");
        assert.deepEqual(payload.request.contents, { highlights: true });
        assert.deepEqual(payload.notices, ["Fixture notice"]);
        assert.equal(payload.warnings, undefined);
        assert.match(payload.sensitive.nested, /\[REDACTED\]/);
      },
    );

    await t.test(
      "live credentials are re-read lazily; search options are forwarded",
      async () => {
        await writeFile(envPath, `export EXA_API_KEY="${keyTwo}"\n`, {
          mode: 0o600,
        });
        const result = await call("search", {
          query: "offline",
          limit: 2,
          type: "fast",
          category: "news",
          includeDomains: ["example.test/docs"],
          scrapeResults: true,
          maxCharacters: 123,
          maxAgeHours: 0,
        });
        assertClean(result);
        const payload = JSON.parse(text(result));
        assert.equal(payload.credentialSource, "two");
        assert.equal(payload.request.numResults, 2);
        assert.equal(payload.request.category, "news");
        assert.deepEqual(payload.request.includeDomains, ["example.test/docs"]);
        assert.deepEqual(payload.request.contents, {
          highlights: true,
          text: { maxCharacters: 123 },
          maxAgeHours: 0,
        });
      },
    );

    await t.test(
      "scrape text/metadata and batch partial outcomes are preserved",
      async () => {
        const page = await call("scrape", { url: "https://example.test/page" });
        assert.equal(page.isError, false);
        assert.match(
          text(page),
          /^Page text \[REDACTED\] Bearer \[REDACTED\]$/,
        );
        assertClean(page);
        const metadata = await call("scrape", {
          url: "https://example.test/page",
          includeMetadata: true,
          maxAgeHours: -1,
        });
        assert.match(text(metadata), /Metadata:/);
        assert.match(text(metadata), /Fixture contents notice/);
        assertClean(metadata);
        const batch = await call("get_contents", {
          urls: ["https://example.test/page", "https://example.test/missing"],
          maxCharacters: 456,
        });
        assert.equal(batch.isError, false);
        assertClean(batch);
        const payload = JSON.parse(text(batch));
        assert.equal(payload.results.length, 1);
        assert.deepEqual(
          payload.statuses.map((entry) => entry.status),
          ["success", "error"],
        );
        assert.equal(payload.statuses[1].error.tag, "MISSING_RESULT");
        assert.deepEqual(payload.request.text, { maxCharacters: 456 });
      },
    );

    await t.test("returned isError and thrown failures are safe", async () => {
      const emptyPage = await call("scrape", {
        url: "https://example.test/empty",
      });
      assert.equal(emptyPage.isError, true);
      assert.match(text(emptyPage), /no page text/);
      assertClean(emptyPage);
      const failedBatch = await call("get_contents", {
        urls: ["https://example.test/all-failed"],
      });
      assert.equal(failedBatch.isError, true);
      assert.match(text(failedBatch), /CRAWL_FAILED/);
      assertClean(failedBatch);
      for (const query of [
        "network-error",
        "http-error",
        "invalid-json",
        "invalid-response",
      ]) {
        const result = await call("search", { query });
        assert.equal(result.isError, true);
        assert.match(text(result), /Exception details are withheld/);
        assert.ok(!text(result).includes("Synthetic transport failure"));
        assertClean(result);
      }
    });

    await t.test(
      "timeout and MCP cancellation abort the original fetch",
      async () => {
        const timedOut = await call("search", {
          query: "hold-timeout",
          timeout: 30,
        });
        assert.equal(timedOut.isError, true);
        await waitForEvent(home, "abort", "hold-timeout");
        const controller = new AbortController();
        const pending = client.callTool(
          { name: "search", arguments: { query: "hold-cancel" } },
          undefined,
          { signal: controller.signal },
        );
        const rejected = assert.rejects(pending);
        await waitForEvent(home, "fetch", "hold-cancel");
        controller.abort();
        await rejected;
        await waitForEvent(home, "abort", "hold-cancel");
        assert.equal(
          (await call("search", { query: "after-cancel" })).isError,
          false,
        );
      },
    );

    await t.test(
      "in-flight work is bounded and cancelled slots recover",
      async () => {
        const controllers = Array.from(
          { length: 16 },
          () => new AbortController(),
        );
        const rejected = controllers.map((controller, index) =>
          assert.rejects(
            client.callTool(
              { name: "search", arguments: { query: `hold-bound-${index}` } },
              undefined,
              { signal: controller.signal },
            ),
          ),
        );
        try {
          // A stdio ordering barrier after all sixteen tools/call messages.
          await client.ping();
          await waitForEvent(home, "fetch", "hold-bound-3");
          const busy = await call("search", { query: "must-not-fetch" });
          assert.equal(busy.isError, true);
          assert.match(text(busy), /16 calls in flight/);
          assert.ok(
            !(await events(home)).some(({ mode }) => mode === "must-not-fetch"),
          );
        } finally {
          for (const controller of controllers) controller.abort();
          await Promise.all(rejected);
        }
        await waitForEvent(home, "abort", "hold-bound-3");
        await client.ping();
        assert.equal(
          (await call("search", { query: "after-bound" })).isError,
          false,
        );
      },
    );

    await t.test(
      "original truncation remains bounded without details bypass",
      async () => {
        const result = await call("search", { query: "large" });
        assertClean(result);
        assert.equal(result.isError, false);
        assert.match(text(result), /Output truncated/);
        const match = text(result).match(/Full output saved to: (.+)]/);
        assert.ok(match);
        const outputPath = match[1];
        try {
          assert.ok(Buffer.byteLength(text(result)) < 52_000);
          assert.ok((await readFile(outputPath, "utf8")).length > 60_000);
        } finally {
          await rm(dirname(outputPath), { recursive: true, force: true });
        }
      },
    );
  },
);

test(
  "environment key takes precedence over fake Pi .env",
  { timeout: 30_000 },
  async (t) => {
    const { client, envPath } = await fixture(t, { EXA_API_KEY: keyOne });
    await writeFile(envPath, `EXA_API_KEY=${keyTwo}\n`, { mode: 0o600 });
    const result = await client.callTool({
      name: "search",
      arguments: { query: "offline" },
    });
    assert.equal(JSON.parse(text(result)).credentialSource, "one");
    assertClean(result);
  },
);

test(
  "stdin EOF aborts active fetch and exits without forced termination",
  { timeout: 30_000 },
  async (t) => {
    const { client, home } = await fixture(t, { EXA_API_KEY: keyOne });
    const rejected = assert.rejects(
      client.callTool({
        name: "search",
        arguments: { query: "hold-eof" },
      }),
    );
    await waitForEvent(home, "fetch", "hold-eof");
    const started = Date.now();
    await client.close();
    assert.ok(
      Date.now() - started < 1500,
      "Exited before SDK's 2s SIGTERM fallback",
    );
    await rejected;
    await waitForEvent(home, "abort", "hold-eof");
  },
);

test(
  "startup prerequisite errors are actionable and stdout stays empty",
  { timeout: 30_000 },
  async (t) => {
    const home = await mkdtemp(join(tmpdir(), "pi-bridge-startup-"));
    t.after(() => rm(home, { recursive: true, force: true }));
    const run = async (agent) => {
      const child = spawn(process.execPath, [serverPath], {
        cwd: home,
        env: safeEnv(home, { PI_CODING_AGENT_DIR: agent }),
        stdio: ["pipe", "pipe", "pipe"],
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => (stdout += chunk));
      child.stderr.on("data", (chunk) => (stderr += chunk));
      child.stdin.end();
      const [code] = await once(child, "close");
      assert.equal(code, 1);
      assert.equal(stdout, "");
      assert.match(stderr, /^pi-exa-bridge:/);
      assert.ok(!stderr.includes(home));
      return stderr;
    };
    assert.match(await run("relative-dir"), /absolute agent directory/);
    assert.match(await run(home), /Missing Pi agent package.json/);
    await writeFile(join(home, "package.json"), "{}");
    assert.match(await run(home), /@modelcontextprotocol\/sdk/);
    await symlink(
      join(agentDir, "node_modules"),
      join(home, "node_modules"),
      "dir",
    );
    assert.match(await run(home), /Missing allowlisted/);
  },
);

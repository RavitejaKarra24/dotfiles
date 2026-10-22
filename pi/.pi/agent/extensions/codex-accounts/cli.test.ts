import assert from "node:assert/strict";
import {
  execFile,
  spawn,
  type ExecFileOptionsWithStringEncoding,
} from "node:child_process";
import { promisify } from "node:util";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test, { type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const execute = promisify(execFile);
const run = (
  file: string,
  args: string[],
  options: ExecFileOptionsWithStringEncoding,
) => {
  const pending = execute(file, args, options);
  // Print mode consumes redirected stdin before using its prompt argument.
  pending.child.stdin?.end();
  return pending;
};
// Resolve before fixture HOME changes; never let npm's PATH pick an old SDK.
// CI supplies an explicitly installed host instead of the managed launcher.
const piCli = process.env.PI_TEST_CLI ?? join(homedir(), ".pi/agent/bin/pi");
const manifest = JSON.parse(
  await readFile(new URL("./package.json", import.meta.url), "utf8"),
);
const hostVersion = await run(piCli, ["--version"], {
  encoding: "utf8",
  timeout: 10_000,
});
assert.equal(
  hostVersion.stdout.trim(),
  manifest.devDependencies["@earendil-works/pi-coding-agent"],
  "CLI fixtures must exercise the pinned SDK version; align dependencies after a Pi upgrade",
);
const extension =
  process.env.PI_TEST_EXTENSION ??
  fileURLToPath(new URL("./index.ts", import.meta.url));
const intercept = fileURLToPath(
  new URL("./tests/cli-fetch.mjs", import.meta.url),
);
function jwt(name: string) {
  return `test.${Buffer.from(JSON.stringify({ sub: name, exp: 2_000_000_000, "https://api.openai.com/auth": { chatgpt_account_id: "shared-workspace" } })).toString("base64url")}.unsigned`;
}
async function fixture(t: TestContext, scenario: string) {
  const dir = await mkdtemp(join(tmpdir(), "codex-cli-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const agent = join(dir, ".pi", "agent");
  await mkdir(agent, { recursive: true });
  await writeFile(
    join(agent, "settings.json"),
    JSON.stringify({
      defaultProvider: "openai-codex",
      defaultModel: "gpt-6.1-sol",
      retry: { enabled: false },
      compaction: { enabled: false },
    }),
  );
  await writeFile(
    join(agent, "auth.json"),
    JSON.stringify({
      "openai-codex": { type: "api_key", key: "codex-account-pool" },
    }),
  );
  for (const name of ["personal", "work"]) {
    const home = join(dir, ".codex-accounts", name);
    await mkdir(home, { recursive: true });
    await writeFile(
      join(home, "auth.json"),
      JSON.stringify({
        tokens: {
          access_token: jwt(name),
          refresh_token: "synthetic-refresh",
          account_id: "shared-workspace",
        },
      }),
    );
  }
  const trace = join(dir, "trace.jsonl");
  const env = {
    ...process.env,
    HOME: dir,
    PI_CODING_AGENT_DIR: agent,
    PI_OFFLINE: "1",
    NODE_OPTIONS: `--import=${intercept}`,
    CODEX_TEST_SCENARIO: scenario,
    CODEX_TEST_TRACE: trace,
    CODEX_TEST_RECHARGE: join(dir, "recharge.flag"),
  };
  return { dir, agent, trace, env };
}
async function pausedRun(
  f: Awaited<ReturnType<typeof fixture>>,
  message = "Answer.",
  expected = /Normal work paused/,
) {
  await assert.rejects(
    run(
      piCli,
      [
        "--no-extensions",
        "-e",
        extension,
        "--no-skills",
        "--no-prompt-templates",
        "--thinking",
        "off",
        "-p",
        "--no-session",
        message,
      ],
      { cwd: f.dir, env: f.env, timeout: 25_000 },
    ),
    (error: unknown) => {
      assert.ok(
        error instanceof Error &&
          "stdout" in error &&
          "stderr" in error &&
          "code" in error,
      );
      assert.equal(
        error.code,
        1,
        "A paused child must not report task success to its parent",
      );
      assert.match(String(error.stdout) + String(error.stderr), expected);
      return true;
    },
  );
}

for (const scenario of ["quota", "partial"]) {
  test(
    `real Pi CLI: ${scenario} failover retains context and executes completed actions once`,
    { timeout: 30_000 },
    async (t) => {
      const f = await fixture(t, scenario);
      const result = await run(
        piCli,
        [
          "--no-extensions",
          "-e",
          extension,
          "--no-skills",
          "--no-prompt-templates",
          "--thinking",
          "off",
          "-p",
          "--no-session",
          "Execute the fixture tool once, then answer.",
        ],
        { cwd: f.dir, env: f.env, timeout: 25_000 },
      );
      assert.match(
        result.stdout,
        /FAILOVER_OK/,
        `CLI stderr: ${result.stderr}`,
      );
      assert.match(result.stderr, /switching to work/);
      assert.equal(
        await readFile(join(f.dir, "counter.txt"), "utf8"),
        "executed\n",
      );
      const requests = (await readFile(f.trace, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      assert.deepEqual(
        requests.map((r) => r.account),
        ["personal", "personal", "work"],
      );
      const state = JSON.parse(
        await readFile(join(f.agent, "codex-accounts-state.json"), "utf8"),
      );
      assert.equal(state.preferred, "work");
      assert.ok(state.cooldowns.personal > Date.now());
    },
  );
}
test(
  "real Pi CLI stops when both subscriptions are exhausted",
  { timeout: 30_000 },
  async (t) => {
    const f = await fixture(t, "both-exhausted");
    await pausedRun(f);
    const checkpoints = await readdir(join(f.agent, "checkpoints"));
    assert.ok(
      checkpoints.some((name) => name.endsWith(".md")),
      "A private no-model fallback must be saved before graceful stop",
    );
    const requests = (await readFile(f.trace, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      requests.map((r) => r.account),
      ["personal", "work"],
    );
  },
);

test(
  "real Pi CLI proactively rotates before sending a request below 5 percent",
  { timeout: 30_000 },
  async (t) => {
    const f = await fixture(t, "proactive");
    const result = await run(
      piCli,
      [
        "--no-extensions",
        "-e",
        extension,
        "--no-skills",
        "--no-prompt-templates",
        "--thinking",
        "off",
        "-p",
        "--no-session",
        "Answer.",
      ],
      { cwd: f.dir, env: f.env, timeout: 25_000 },
    );
    assert.match(result.stdout, /PROACTIVE_OK/);
    const requests = (await readFile(f.trace, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      requests.map((request) => request.account),
      ["work"],
    );
  },
);

test(
  "real Pi CLI writes a no-model checkpoint when both accounts have zero capacity",
  { timeout: 30_000 },
  async (t) => {
    const f = await fixture(t, "both-zero");
    await pausedRun(f, "Implement the remaining acceptance check.");
    await assert.rejects(readFile(f.trace), { code: "ENOENT" });
    const directory = join(f.agent, "checkpoints");
    const file = (await readdir(directory)).find((name) =>
      name.endsWith(".json"),
    )!;
    const checkpoint = JSON.parse(
      await readFile(join(directory, file), "utf8"),
    );
    assert.match(checkpoint.task, /remaining acceptance check/);
    assert.ok(
      checkpoint.nextSteps.some(
        (step: string) =>
          step.includes("do not replay") || step.includes("Do not replay"),
      ),
    );
    assert.equal((await stat(join(directory, file))).mode & 0o777, 0o600);
  },
);

test(
  "real Pi CLI preserves a redacted fallback and nonzero status if checkpoint storage fails",
  { timeout: 30_000 },
  async (t) => {
    const f = await fixture(t, "both-zero");
    await symlink(join(f.dir, "missing-target"), join(f.agent, "checkpoints"));
    await pausedRun(
      f,
      "Finish the remaining tests.",
      /Private checkpoint fallback[\s\S]*Finish the remaining tests/,
    );
    await assert.rejects(readFile(f.trace), { code: "ENOENT" });
  },
);

for (const scenario of ["both-low", "reserve-tools"])
  test(
    `real Pi RPC reserves one handoff response and blocks new tools: ${scenario}`,
    { timeout: 30_000 },
    async (t) => {
      const f = await fixture(t, scenario);
      const child = spawn(
        piCli,
        [
          "--mode",
          "rpc",
          "--no-extensions",
          "-e",
          extension,
          "--no-skills",
          "--no-prompt-templates",
          "--thinking",
          "off",
          "--no-session",
        ],
        { cwd: f.dir, env: f.env, stdio: ["pipe", "pipe", "pipe"] },
      );
      let diagnostics = "";
      child.stdout.on("data", (value: Buffer) => {
        diagnostics = (diagnostics + value.toString()).slice(-8000);
      });
      child.stderr.on("data", (value: Buffer) => {
        diagnostics = (diagnostics + value.toString()).slice(-8000);
      });
      try {
        child.stdin.write(
          JSON.stringify({
            type: "prompt",
            id: "fixture",
            message: "Finish the remaining implementation step.",
          }) + "\n",
        );
        let checkpoint: { plan?: string } | undefined;
        for (let attempt = 0; attempt < 160; attempt++) {
          const directory = join(f.agent, "checkpoints");
          const files = await readdir(directory).catch(() => []);
          const file = files.find((name) => name.endsWith(".json"));
          if (file) {
            checkpoint = JSON.parse(
              await readFile(join(directory, file), "utf8"),
            );
            if (checkpoint?.plan?.includes("RESERVE_CHECKPOINT_OK")) break;
          }
          await delay(50);
        }
        assert.match(checkpoint?.plan ?? diagnostics, /RESERVE_CHECKPOINT_OK/);
        await delay(150);
        const requests = (await readFile(f.trace, "utf8"))
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
        assert.equal(
          requests.length,
          1,
          "Only one reserve response; no automatic work after checkpoint",
        );
        await assert.rejects(readFile(join(f.dir, "counter.txt")), {
          code: "ENOENT",
        });
        if (scenario === "both-low") {
          await writeFile(join(f.dir, "recharge.flag"), "synthetic recharge");
          child.stdin.write(
            JSON.stringify({
              type: "prompt",
              id: "resume",
              message: "continue",
            }) + "\n",
          );
          for (
            let attempt = 0;
            attempt < 100 && !diagnostics.includes("RESUMED_OK");
            attempt++
          )
            await delay(50);
          assert.match(diagnostics, /RESUMED_OK/);
          const resumed = (await readFile(f.trace, "utf8"))
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line));
          assert.equal(resumed.length, 2);
          await assert.rejects(readFile(join(f.dir, "counter.txt")), {
            code: "ENOENT",
          });
        }
      } finally {
        if (child.exitCode === null && child.signalCode === null) {
          const closed = new Promise<void>((resolve) => {
            child.once("close", () => resolve());
          });
          child.kill("SIGTERM");
          await closed;
        }
      }
    },
  );

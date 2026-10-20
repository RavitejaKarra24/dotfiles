import assert from "node:assert/strict";
import {
  mkdtemp,
  open,
  readdir,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import {
  atomicJson,
  locked,
  object,
  readJson,
  sourceAccess,
  sourceTokens,
  tokenInfo,
} from "./storage.ts";

// Deliberately unsigned synthetic JWTs: never read a user's credential files.
function jwt(
  subject = "test-user",
  accountId = "test-account",
  expires = Date.now() + 3_600_000,
) {
  const claims = {
    sub: subject,
    exp: Math.floor(expires / 1000),
    "https://api.openai.com/auth": { chatgpt_account_id: accountId },
  };
  return `test.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.unsigned`;
}

function credentials(
  access = jwt("test-user", "test-account", Date.now() - 60_000),
) {
  return {
    auth_mode: "chatgpt",
    unknown_top_level: { keep: [1, "untouched"] },
    last_refresh: "2000-01-01T00:00:00.000Z",
    tokens: {
      access_token: access,
      refresh_token: "synthetic-refresh-secret",
      id_token: "synthetic-old-id-token",
      account_id: "test-account",
      unknown_token_field: { keep: true },
    },
  };
}

async function fixture(t: TestContext, data = credentials()) {
  const dir = await mkdtemp(join(tmpdir(), "codex-storage-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "auth.json");
  await writeFile(path, JSON.stringify(data), { mode: 0o644 });
  return { dir, path, signal: new AbortController().signal };
}

test("tokenInfo identifies a user within an account, not just the account", () => {
  const first = tokenInfo(jwt("alice", "shared-account"));
  const second = tokenInfo(jwt("bob", "shared-account"));
  assert.equal(first.accountId, second.accountId);
  assert.notEqual(first.identity, second.identity);
  assert.equal(
    first.identity,
    tokenInfo(jwt("alice", "shared-account", Date.now() + 7_200_000)).identity,
  );
  assert.notEqual(
    first.identity,
    tokenInfo(jwt("alice", "different-account")).identity,
  );
  assert.match(first.identity, /^[a-f0-9]{24}$/);
  assert.equal(
    tokenInfo(jwt("alice", "shared-account", 1_800_000_000_000)).expires,
    1_800_000_000_000,
  );
});

test("malformed JWTs and credential shapes are rejected without echoing tokens", () => {
  for (const value of [null, [], "secret", 7])
    assert.throws(() => object(value), /Expected JSON object/);
  for (const claims of [
    {},
    { exp: 123, sub: "alice", "https://api.openai.com/auth": {} },
  ]) {
    const token = `test.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.unsigned`;
    assert.throws(() => tokenInfo(token));
  }
  assert.throws(
    () => sourceTokens({ tokens: { access_token: "synthetic-secret" } }),
    /subscription login is missing/,
  );
});

test("atomicJson replaces an existing file atomically, mode 0600, with no temporary remnants", async (t) => {
  const { path, dir } = await fixture(t);
  const previous = await readFile(path, "utf8");
  const handle = await open(path, "r");
  t.after(() => handle.close());
  const previousInode = (await handle.stat()).ino;
  const next = {
    tokens: { access_token: "synthetic-new-secret" },
    unknown: [1, 2],
  };
  await atomicJson(path, next);
  assert.deepEqual(await readJson(path), next);
  // An open descriptor still sees the complete old file, proving rename rather than truncation.
  assert.equal(await handle.readFile("utf8"), previous);
  assert.notEqual((await stat(path)).ino, previousInode);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.deepEqual(await readdir(dir), ["auth.json"]);
  assert.ok((await readFile(path, "utf8")).endsWith("\n"));
});

test("atomicJson creates private parent directories and cleans up a failed replacement", async (t) => {
  const { dir } = await fixture(t);
  const path = join(dir, "private", "state.json");
  await atomicJson(path, { preferred: "work" });
  assert.equal((await stat(join(dir, "private"))).mode & 0o777, 0o700);
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  await assert.rejects(
    atomicJson(join(dir, "private"), { invalid: "directory target" }),
  );
  assert.deepEqual((await readdir(dir)).sort(), ["auth.json", "private"]);
});

test("valid credentials avoid refresh and do not rewrite the source", async (t) => {
  const current = credentials(jwt());
  const { path, signal } = await fixture(t, current);
  const before = await readFile(path, "utf8");
  const fetcher = t.mock.fn<typeof fetch>(async () => {
    throw new Error("fetch must not be called");
  });
  assert.equal(
    await sourceAccess(path, signal, fetcher),
    current.tokens.access_token,
  );
  assert.equal(fetcher.mock.callCount(), 0);
  assert.equal(await readFile(path, "utf8"), before);
});

test(
  "concurrent expired credential reads share one locked refresh and atomic 0600 replacement",
  { timeout: 10_000 },
  async (t) => {
    const current = credentials();
    const { path, dir, signal } = await fixture(t, current);
    const fresh = jwt();
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const oldHandle = await open(path, "r");
    t.after(() => oldHandle.close());
    t.after(() => release.resolve());
    const oldFile = await readFile(path, "utf8");
    const fetcher = t.mock.fn<typeof fetch>(async (input, init) => {
      assert.equal(input, "https://auth.openai.com/oauth/token");
      assert.equal(init?.method, "POST");
      assert.equal(
        new Headers(init?.headers).get("Content-Type"),
        "application/x-www-form-urlencoded",
      );
      assert.ok(init?.body instanceof URLSearchParams);
      assert.equal(init.body.get("grant_type"), "refresh_token");
      assert.equal(
        init.body.get("refresh_token"),
        current.tokens.refresh_token,
      );
      assert.equal(init.body.get("client_id"), "app_EMoamEEZ73f0CkXaXp7hrann");
      assert.ok(init.signal instanceof AbortSignal);
      entered.resolve();
      await release.promise;
      return Response.json({
        access_token: fresh,
        refresh_token: "synthetic-rotated-refresh",
        id_token: "synthetic-new-id-token",
      });
    });
    const requests = Array.from({ length: 8 }, () =>
      sourceAccess(path, signal, fetcher),
    );
    const all = Promise.all(requests);
    await entered.promise;
    assert.equal(fetcher.mock.callCount(), 1);
    assert.deepEqual(await readJson(path), current);
    release.resolve();
    assert.deepEqual(
      await all,
      Array.from({ length: 8 }, () => fresh),
    );
    assert.equal(
      fetcher.mock.callCount(),
      1,
      "waiters must reread credentials inside the lock",
    );
    const saved = await readJson(path);
    const lastRefresh = saved.last_refresh;
    assert.equal(typeof lastRefresh, "string");
    assert.ok(Number.isFinite(Date.parse(String(lastRefresh))));
    assert.deepEqual(saved, {
      ...current,
      last_refresh: lastRefresh,
      tokens: {
        ...current.tokens,
        access_token: fresh,
        refresh_token: "synthetic-rotated-refresh",
        id_token: "synthetic-new-id-token",
      },
    });
    assert.equal((await stat(path)).mode & 0o777, 0o600);
    assert.equal(await oldHandle.readFile("utf8"), oldFile);
    assert.deepEqual(
      await readdir(dir),
      ["auth.json"],
      "neither lock nor temporary files survive",
    );
  },
);

test("refresh preserves id_token when the response omits a replacement", async (t) => {
  const current = credentials();
  const { path, signal } = await fixture(t, current);
  const fetcher: typeof fetch = async () =>
    Response.json({
      access_token: jwt(),
      refresh_token: "synthetic-next-refresh",
    });
  await sourceAccess(path, signal, fetcher);
  const saved = await readJson(path);
  assert.equal(object(saved.tokens).id_token, current.tokens.id_token);
  assert.deepEqual(saved.unknown_top_level, current.unknown_top_level);
  assert.deepEqual(
    object(saved.tokens).unknown_token_field,
    current.tokens.unknown_token_field,
  );
});

for (const changed of ["access", "refresh", "both"] as const) {
  test(`external login rotation (${changed}) wins over an in-flight refresh, even an HTTP failure`, async (t) => {
    const current = credentials();
    const { path, signal } = await fixture(t, current);
    const latest = {
      ...current,
      external_marker: "preserve newer login",
      tokens: {
        ...current.tokens,
        access_token:
          changed === "refresh"
            ? jwt("test-user", "test-account", Date.now() + 60_000)
            : jwt("new-login-user"),
        refresh_token:
          changed === "access"
            ? current.tokens.refresh_token
            : "synthetic-external-refresh",
      },
    };
    const fetcher: typeof fetch = async () => {
      // Simulate the Codex CLI, which does not participate in Pi's lock.
      await atomicJson(path, latest);
      return new Response("synthetic-server-secret", { status: 400 });
    };
    assert.equal(
      await sourceAccess(path, signal, fetcher),
      latest.tokens.access_token,
    );
    assert.deepEqual(
      await readJson(path),
      latest,
      "must not overwrite a newer login or last_refresh",
    );
  });
}

test("an expired external rotation is not overwritten; caller is asked to retry", async (t) => {
  const current = credentials();
  const { path, signal } = await fixture(t, current);
  const latest = {
    ...current,
    tokens: { ...current.tokens, refresh_token: "synthetic-external-refresh" },
  };
  const fetcher: typeof fetch = async () => {
    await atomicJson(path, latest);
    return Response.json({
      access_token: jwt(),
      refresh_token: "synthetic-stale-refresh-result",
    });
  };
  await assert.rejects(
    sourceAccess(path, signal, fetcher),
    /login changed during refresh; retry/,
  );
  assert.deepEqual(await readJson(path), latest);
});

for (const scenario of [
  "http",
  "missing tokens",
  "changed identity",
] as const) {
  test(`refresh ${scenario} errors are sanitized, do not log secrets, and leave credentials unchanged`, async (t) => {
    const { path, dir, signal } = await fixture(t);
    const before = await readFile(path, "utf8");
    const logs: unknown[][] = [];
    for (const method of ["log", "warn", "error", "info", "debug"] as const) {
      t.mock.method(console, method, (...args: unknown[]) => {
        logs.push(args);
      });
    }
    const secret = "synthetic-server-secret-must-not-appear";
    const fresh = scenario === "changed identity" ? jwt("foreign-user") : jwt();
    const fetcher: typeof fetch = async () =>
      scenario === "http"
        ? new Response(JSON.stringify({ error: secret }), { status: 401 })
        : Response.json(
            scenario === "missing tokens"
              ? { error: secret }
              : { access_token: fresh, refresh_token: secret },
          );
    await assert.rejects(
      sourceAccess(path, signal, fetcher),
      (error: unknown) => {
        assert.ok(error instanceof Error);
        assert.match(
          error.message,
          scenario === "http"
            ? /refresh failed \(HTTP 401\)/
            : scenario === "missing tokens"
              ? /Invalid Codex token refresh response/
              : /unexpectedly changed identity/,
        );
        for (const value of [
          secret,
          fresh,
          "synthetic-refresh-secret",
          "synthetic-old-id-token",
        ]) {
          assert.ok(!error.message.includes(value));
        }
        return true;
      },
    );
    assert.deepEqual(logs, []);
    assert.equal(await readFile(path, "utf8"), before);
    assert.deepEqual(await readdir(dir), ["auth.json"]);
  });
}

test("locked releases after exceptions and refuses an already aborted operation", async (t) => {
  const { path, dir } = await fixture(t);
  await assert.rejects(
    locked(path, async () => {
      throw new Error("test failure");
    }),
    /test failure/,
  );
  assert.equal(
    await locked(path, async () => "next operation"),
    "next operation",
  );
  const controller = new AbortController();
  controller.abort();
  const callback = t.mock.fn(async () => "must not run");
  await assert.rejects(locked(path, callback, controller.signal), {
    name: "AbortError",
  });
  assert.equal(callback.mock.callCount(), 0);
  assert.deepEqual(await readdir(dir), ["auth.json"]);
});

test("aborted expired refresh neither fetches nor rewrites credentials", async (t) => {
  const { path } = await fixture(t);
  const before = await readFile(path, "utf8");
  const controller = new AbortController();
  controller.abort();
  const fetcher = t.mock.fn<typeof fetch>(async () => {
    throw new Error("must not fetch");
  });
  await assert.rejects(sourceAccess(path, controller.signal, fetcher), {
    name: "AbortError",
  });
  assert.equal(fetcher.mock.callCount(), 0);
  assert.equal(await readFile(path, "utf8"), before);
});

// A regression expectation, not a description of an intentionally safe failure:
// fetch rejections are currently propagated verbatim by sourceAccess.
test("transport refresh failures must sanitize credential-bearing fetch errors", async (t) => {
  const { path, signal } = await fixture(t);
  const before = await readFile(path, "utf8");
  const secret = "synthetic-network-refresh-secret";
  const fetcher: typeof fetch = async () => {
    throw new Error(`request refresh_token=${secret} failed`);
  };
  await assert.rejects(
    sourceAccess(path, signal, fetcher),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.ok(
        !error.message.includes(secret),
        "refresh transport errors must not expose secrets to callers",
      );
      return true;
    },
  );
  assert.equal(await readFile(path, "utf8"), before);
});

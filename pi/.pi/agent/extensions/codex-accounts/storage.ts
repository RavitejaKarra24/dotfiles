import { randomUUID, createHash } from "node:crypto";
import { readFile, writeFile, rename, mkdir, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import lockfile from "proper-lockfile";

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Expected JSON object");
  return value as Record<string, unknown>;
}

export async function readJson(path: string) {
  return object(JSON.parse(await readFile(path, "utf8")));
}

export async function atomicJson(path: string, value: unknown) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, {
      mode: 0o600,
      flag: "wx",
    });
    await rename(temporary, path);
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

export async function locked<T>(
  path: string,
  fn: () => Promise<T>,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  const release = await lockfile.lock(path, {
    realpath: false,
    stale: 60_000,
    retries: {
      retries: 100,
      minTimeout: 100,
      maxTimeout: 300,
      randomize: true,
    },
  });
  try {
    signal?.throwIfAborted();
    return await fn();
  } finally {
    await release();
  }
}

export function tokenInfo(access: string) {
  const claims = object(
    JSON.parse(
      Buffer.from(access.split(".")[1] ?? "", "base64url").toString("utf8"),
    ),
  );
  const auth = object(claims["https://api.openai.com/auth"]);
  if (
    typeof claims.exp !== "number" ||
    typeof claims.sub !== "string" ||
    typeof auth.chatgpt_account_id !== "string"
  ) {
    throw new Error("Codex access token is missing identity or expiry");
  }
  return {
    expires: claims.exp * 1000,
    accountId: auth.chatgpt_account_id,
    identity: createHash("sha256")
      .update(`${claims.sub}:${auth.chatgpt_account_id}`)
      .digest("hex")
      .slice(0, 24),
  };
}

export function sourceTokens(data: Record<string, unknown>) {
  const tokens = object(data.tokens);
  if (
    typeof tokens.access_token !== "string" ||
    typeof tokens.refresh_token !== "string"
  ) {
    throw new Error(
      "Codex subscription login is missing; run codex login for this CODEX_HOME",
    );
  }
  return {
    access: tokens.access_token,
    refresh: tokens.refresh_token,
    ...tokenInfo(tokens.access_token),
  };
}

// This lock coordinates Pi processes. The official Codex CLI does not participate
// in it; dedicated /login slots are the only complete cure for that external race.
export async function sourceAccess(
  path: string,
  signal: AbortSignal,
  fetcher = fetch,
) {
  signal.throwIfAborted();
  const current = sourceTokens(await readJson(path));
  if (current.expires > Date.now() + 300_000) return current.access;
  return locked(
    path,
    async () => {
      const data = await readJson(path);
      const before = sourceTokens(data);
      if (before.expires > Date.now() + 300_000) return before.access;
      const response = await fetcher("https://auth.openai.com/oauth/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "refresh_token",
          refresh_token: before.refresh,
          client_id: "app_EMoamEEZ73f0CkXaXp7hrann",
        }),
        signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
      }).catch(() => {
        signal.throwIfAborted();
        // Transport errors can include the submitted body and refresh token.
        throw new Error(
          "Codex token refresh transport failed; check connectivity and retry",
        );
      });
      // Re-read before writing: never overwrite a newer Codex login/refresh.
      const latest = await readJson(path);
      const after = sourceTokens(latest);
      if (after.refresh !== before.refresh || after.access !== before.access) {
        if (after.expires > Date.now() + 30_000) return after.access;
        throw new Error(
          "Codex login changed during refresh; retry the request",
        );
      }
      if (!response.ok) {
        throw new Error(
          `Codex token refresh failed (HTTP ${response.status}); use a dedicated Pi /login slot or log in again in this CODEX_HOME`,
        );
      }
      const next = object(await response.json());
      if (
        typeof next.access_token !== "string" ||
        typeof next.refresh_token !== "string"
      )
        throw new Error("Invalid Codex token refresh response");
      const nextInfo = tokenInfo(next.access_token);
      if (nextInfo.identity !== before.identity)
        throw new Error("Codex refresh unexpectedly changed identity");
      await atomicJson(path, {
        ...latest,
        tokens: {
          ...object(latest.tokens),
          access_token: next.access_token,
          refresh_token: next.refresh_token,
          ...(typeof next.id_token === "string"
            ? { id_token: next.id_token }
            : {}),
        },
        last_refresh: new Date().toISOString(),
      });
      return next.access_token;
    },
    signal,
  );
}

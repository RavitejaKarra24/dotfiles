import { setTimeout as delay } from "node:timers/promises";

const TRANSIENT_HTTP = new Set([408, 429, 500, 502, 503, 504]);
const MAX_ATTEMPTS = 3;
const MAX_RETRY_DELAY_MS = 10_000;
const MAX_PENDING = 64;

export function retryAfterMs(value: string | null, now: number) {
  if (!value) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(value.trim())) return Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : undefined;
}

/** Bound active HTTP requests across all three tools; backoff never holds a slot. */
export function createTransport({
  fetch: fetchRequest = globalThis.fetch,
  sleep = (ms: number, signal: AbortSignal) => delay(ms, undefined, { signal }),
  now = Date.now,
  concurrency = 4,
} = {}) {
  if (!Number.isSafeInteger(concurrency) || concurrency < 1)
    throw new Error("Invalid concurrency limit");
  let active = 0;
  const pending: (() => void)[] = [];

  async function acquire(signal: AbortSignal) {
    signal.throwIfAborted();
    if (active < concurrency) {
      active++;
    } else {
      if (pending.length >= MAX_PENDING)
        throw new Error("Exa request queue is full; try again later.");
      await new Promise<void>((resolve, reject) => {
        const start = () => {
          signal.removeEventListener("abort", abort);
          // The released slot is reserved for this waiter (active stays unchanged).
          resolve();
        };
        const abort = () => {
          const index = pending.indexOf(start);
          if (index !== -1) pending.splice(index, 1);
          reject(signal.reason);
        };
        pending.push(start);
        signal.addEventListener("abort", abort, { once: true });
      });
    }
    return () => {
      const next = pending.shift();
      if (next) next();
      else active--;
    };
  }

  return async function request(
    endpoint: "search" | "contents",
    body: Record<string, unknown>,
    signal: AbortSignal,
    apiKey: string,
  ) {
    // Serialize before sending; programming/validation errors aren't transient.
    const serialized = JSON.stringify(body);
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
      let wait: number | undefined;
      const release = await acquire(signal);
      try {
        signal.throwIfAborted();
        let response: Response | undefined;
        try {
          response = await fetchRequest(`https://api.exa.ai/${endpoint}`, {
            method: "POST",
            headers: {
              "x-api-key": apiKey,
              "Content-Type": "application/json",
            },
            body: serialized,
            signal,
            redirect: "error",
          });
        } catch (error) {
          signal.throwIfAborted();
          // Native fetch transport failures are TypeErrors. Never echo arbitrary
          // transport messages/causes: they can contain URLs, headers or secrets.
          if (error instanceof TypeError && attempt + 1 < MAX_ATTEMPTS) {
            wait = 250 * 2 ** attempt;
          } else {
            throw new Error(`Exa ${endpoint} network request failed.`);
          }
        }
        if (response) {
          if (response.ok) {
            try {
              const payload: unknown = await response.json();
              return payload;
            } catch (error) {
              signal.throwIfAborted();
              if (error instanceof TypeError && attempt + 1 < MAX_ATTEMPTS) {
                wait = 250 * 2 ** attempt;
              } else {
                throw new Error(
                  error instanceof TypeError
                    ? `Exa ${endpoint} response read failed.`
                    : "Exa returned an invalid JSON response.",
                );
              }
            }
          } else {
            const retryAfter = retryAfterMs(
              response.headers.get("retry-after"),
              now(),
            );
            // Dispose response bodies before releasing the slot. No raw error body
            // is read, logged, or persisted in content/details/structuredContent.
            await response.body?.cancel().catch(() => undefined);
            if (
              TRANSIENT_HTTP.has(response.status) &&
              attempt + 1 < MAX_ATTEMPTS &&
              (retryAfter === undefined || retryAfter <= MAX_RETRY_DELAY_MS)
            ) {
              wait = retryAfter ?? 250 * 2 ** attempt;
            } else {
              const hint =
                response.status === 401 || response.status === 403
                  ? " Check EXA_API_KEY."
                  : response.status === 402
                    ? " Check your Exa credit balance."
                    : response.status === 429
                      ? " Exa rate limit reached; try again later."
                      : "";
              throw new Error(
                `Exa ${endpoint} failed (HTTP ${response.status}).${hint}`,
              );
            }
          }
        }
      } finally {
        release();
      }
      // Per-request asynchronous delay, not a process-wide/provider cooldown.
      // A long Retry-After is not truncated: fail instead of retrying too early.
      if (wait !== undefined) await sleep(wait, signal);
    }
    throw new Error("Exa retry limit reached.");
  };
}

// Resolve fetch at call time so offline tests can mock it without live traffic.
export const requestExa = createTransport({
  fetch: (...args) => globalThis.fetch(...args),
});

/** Sanitize every returned surface, including unknown metadata and future structuredContent. */
export function redactPayload(value: unknown, apiKey: string) {
  const serialized = JSON.stringify(value, (name, field: unknown) =>
    /^(?:authorization|proxy-authorization|x-api-key|api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret)$/i.test(
      name,
    )
      ? "[REDACTED]"
      : typeof field === "string"
        ? field
            .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, "Bearer [REDACTED]")
            .replace(
              /([?&](?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|secret|password)=)[^&#\s]*/gi,
              "$1[REDACTED]",
            )
            .replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, "$1[REDACTED]@")
        : field,
  );
  if (serialized === undefined) return undefined;
  // JSON-escape the credential first, to also handle unusual quoted credentials.
  let clean = serialized;
  for (const secret of new Set([apiKey, encodeURIComponent(apiKey)])) {
    if (secret)
      clean = clean.replaceAll(
        JSON.stringify(secret).slice(1, -1),
        "[REDACTED]",
      );
  }
  const result: unknown = JSON.parse(clean);
  return result;
}

import { createHash } from "node:crypto";
import {
  createAssistantMessageEventStream,
  type AssistantMessage,
  type Model,
  type Api,
  type TranscriptContext,
  type SimpleStreamOptions,
  type AssistantMessageEventStream,
} from "@earendil-works/pi-ai";
import { atomicJson, locked, readJson, object, tokenInfo } from "./storage.ts";
import {
  CAPACITY_PAUSE,
  RESERVE_PERCENT,
  USAGE_CACHE_MS,
  capacityHeaders,
  fromUsage,
  lowCapacity,
  mergeCapacity,
  readCapacity,
  type Capacity,
  type PauseInfo,
} from "./capacity.ts";

export const names = ["personal", "work"] as const;
export type Account = (typeof names)[number];
type MarkedMessage = AssistantMessage & { codexAccountIdentity?: string };
export type PoolState = {
  preferred: Account;
  cooldowns: Partial<Record<Account, number>>;
  capacity: Partial<Record<Account, Capacity>>;
  checkpointReservedUntil?: number;
};

export function portableContext(context: TranscriptContext, identity: string) {
  const foreignCalls = new Map<string, string>();
  for (const message of context.messages) {
    if (
      message.role === "assistant" &&
      (message as MarkedMessage).codexAccountIdentity !== identity
    ) {
      for (const block of message.content) {
        if (block.type === "toolCall")
          foreignCalls.set(block.id, block.id.split("|")[0]);
      }
    }
  }
  return {
    ...context,
    messages: context.messages.map((message) => {
      if (
        message.role === "toolResult" &&
        foreignCalls.has(message.toolCallId)
      ) {
        return {
          ...message,
          toolCallId: foreignCalls.get(message.toolCallId)!,
        };
      }
      if (
        message.role !== "assistant" ||
        (message as MarkedMessage).codexAccountIdentity === identity
      )
        return message;
      return {
        ...message,
        responseId: undefined,
        content: message.content.map((block) => {
          if (block.type === "thinking")
            return { ...block, thinkingSignature: undefined };
          if (block.type === "text") {
            // Keep the commentary/final phase, but discard the server item ID.
            let phase: string | undefined;
            try {
              phase = JSON.parse(block.textSignature ?? "{}").phase;
            } catch {
              /* legacy ID */
            }
            return {
              ...block,
              textSignature:
                phase === "commentary" || phase === "final_answer"
                  ? JSON.stringify({ v: 1, id: "", phase })
                  : undefined,
            };
          }
          // The call ID pairs with the tool result. The suffix identifies a
          // server-side item tied to the previous account's reasoning.
          return { ...block, id: block.id.split("|")[0] };
        }),
      };
    }),
  };
}

export function sessionKey(sessionId: string | undefined, identity: string) {
  return sessionId
    ? createHash("sha256")
        .update(`${sessionId}:${identity}`)
        .digest("hex")
        .slice(0, 48)
    : undefined;
}

export function quotaError(status: number | undefined, message: string) {
  return (
    status === 429 ||
    /usage[_ ]limit|rate[_ -]?limit|quota[_ ]exceeded|insufficient_quota|GoUsageLimitError|FreeUsageLimitError|out of budget|no credits remaining|credits? exhausted/i.test(
      message,
    )
  );
}

export function resetTime(
  headers: Record<string, string>,
  message: string,
  now = Date.now(),
) {
  const retry = headers["retry-after"];
  const millis = Number(headers["retry-after-ms"]);
  if (Number.isFinite(millis) && millis > 0) return now + millis;
  if (retry) {
    const seconds = Number(retry);
    if (Number.isFinite(seconds) && seconds > 0) return now + seconds * 1000;
    const date = Date.parse(retry);
    if (Number.isFinite(date) && date > now) return date;
  }
  const minutes = /Try again in ~?(\d+) min/i.exec(message);
  if (minutes) return now + Math.max(60_000, Number(minutes[1]) * 60_000);
  return now + 300_000;
}

export function usageSummary(data: Record<string, unknown>) {
  const limit = object(data.rate_limit);
  const windows = [limit.primary_window, limit.secondary_window]
    .filter(Boolean)
    .map(object);
  const percent = (value: unknown) => {
    const number =
      typeof value === "number"
        ? value
        : typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value.trim())
          ? Number(value)
          : undefined;
    return number !== undefined &&
      Number.isFinite(number) &&
      number >= 0 &&
      number <= 100
      ? number
      : undefined;
  };
  const reset = (value: unknown) =>
    typeof value === "number" &&
    Number.isFinite(value) &&
    value > 0 &&
    value * 1000 < 8.64e15
      ? value * 1000
      : undefined;
  const depleted = windows.filter((w) => percent(w.used_percent) === 100);
  const resets = depleted
    .map((w) => reset(w.reset_at) ?? 0)
    .filter((n) => n > Date.now());
  return {
    exhausted:
      limit.allowed === false ||
      limit.limit_reached === true ||
      depleted.length > 0,
    resetAt: resets.length ? Math.max(...resets) : undefined,
    windows: windows.map((w) => ({
      remaining:
        percent(w.used_percent) === undefined
          ? undefined
          : 100 - percent(w.used_percent)!,
      seconds: w.limit_window_seconds,
      reset:
        reset(w.reset_at) === undefined
          ? undefined
          : new Date(reset(w.reset_at)!).toISOString(),
    })),
  };
}

export async function usage(
  access: string,
  signal?: AbortSignal,
  fetcher = fetch,
) {
  try {
    const response = await fetcher(
      "https://chatgpt.com/backend-api/wham/usage",
      {
        headers: {
          Authorization: `Bearer ${access}`,
          "ChatGPT-Account-Id": tokenInfo(access).accountId,
        },
        signal: AbortSignal.any([
          ...(signal ? [signal] : []),
          AbortSignal.timeout(5_000),
        ]),
      },
    );
    if (!response.ok) throw new Error("Usage response unavailable");
    return usageSummary(object(await response.json()));
  } catch {
    signal?.throwIfAborted();
    throw new Error(
      "Codex usage check unavailable (network, login, or response)",
    );
  }
}

export function errorMessage(
  model: Model<Api>,
  message: string,
  aborted = false,
): AssistantMessage {
  return {
    role: "assistant",
    api: model.api,
    provider: model.provider,
    model: model.id,
    content: [],
    timestamp: Date.now(),
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: aborted ? "aborted" : "error",
    errorMessage: message,
  };
}

type Dependencies = {
  statePath: string;
  access: (name: Account, signal: AbortSignal) => Promise<string>;
  delegate: (
    model: Model<Api>,
    context: TranscriptContext,
    options: SimpleStreamOptions,
  ) => AssistantMessageEventStream;
  notify?: (message: string) => void;
  partialRetry?: () => void;
  checkUsage?: typeof usage;
  pause?: (info: PauseInfo) => void;
};

export function createPool(deps: Dependencies) {
  let selected: Account | undefined;
  let forceUsage = false;
  let checkpointPermit: Account | undefined;
  let lastPause: PauseInfo | undefined;
  let paused = false;
  async function readState(): Promise<PoolState> {
    try {
      const data = await readJson(deps.statePath);
      const cooldowns = object(data.cooldowns);
      return {
        preferred: data.preferred === "work" ? "work" : "personal",
        cooldowns: Object.fromEntries(
          names
            .filter(
              (name) =>
                typeof cooldowns[name] === "number" &&
                Number.isFinite(cooldowns[name]) &&
                Number(cooldowns[name]) > 0 &&
                Number(cooldowns[name]) < 8.64e15,
            )
            .map((name) => [name, cooldowns[name]]),
        ),
        capacity: Object.fromEntries(
          names.flatMap((name) => {
            const values =
              data.capacity && typeof data.capacity === "object"
                ? data.capacity
                : {};
            const value = readCapacity(object(values)[name]);
            return value ? [[name, value]] : [];
          }),
        ),
        checkpointReservedUntil:
          typeof data.checkpointReservedUntil === "number" &&
          Number.isFinite(data.checkpointReservedUntil) &&
          data.checkpointReservedUntil > 0 &&
          data.checkpointReservedUntil < 8.64e15
            ? data.checkpointReservedUntil
            : undefined,
      };
    } catch (error) {
      if (
        error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "ENOENT"
      )
        return { preferred: "personal", cooldowns: {}, capacity: {} };
      throw new Error(
        "Invalid Codex pool state; inspect codex-accounts-state.json",
      );
    }
  }
  async function update(fn: (state: PoolState) => void, signal?: AbortSignal) {
    return locked(
      deps.statePath,
      async () => {
        const state = await readState();
        fn(state);
        await atomicJson(deps.statePath, state);
        return state;
      },
      signal,
    );
  }
  async function select(name: Account, signal?: AbortSignal) {
    await update((s) => {
      s.preferred = name;
      delete s.cooldowns[name];
      delete s.capacity[name];
    }, signal);
    forceUsage = true;
    selected = name;
    deps.notify?.(`Codex account: ${name}`);
  }
  async function saveCapacity(
    name: Account,
    value: Capacity,
    state: PoolState,
    signal: AbortSignal,
    observation?: Capacity & { complete: boolean },
  ) {
    state.capacity[name] = value;
    await update((current) => {
      if (observation)
        current.capacity[name] = mergeCapacity(
          current.capacity[name],
          observation,
        );
      else if ((current.capacity[name]?.checkedAt ?? 0) <= value.checkedAt)
        current.capacity[name] = value;
      state.capacity[name] = current.capacity[name] ?? value;
    }, signal);
  }
  async function inspectCapacity(
    name: Account,
    access: string,
    state: PoolState,
    signal: AbortSignal,
    force: boolean,
  ) {
    const cached = state.capacity[name];
    const now = Date.now();
    if (
      !force &&
      cached &&
      cached.checkedAt <= now &&
      now - cached.checkedAt < USAGE_CACHE_MS &&
      (cached.resetAt === undefined || cached.resetAt > now)
    )
      return cached;
    try {
      const value = fromUsage(await (deps.checkUsage ?? usage)(access, signal));
      await saveCapacity(name, value, state, signal);
      return state.capacity[name] ?? value;
    } catch {
      signal.throwIfAborted();
      // A failed usage endpoint is not zero quota. Keep a known low reserve only
      // until its known reset, otherwise fall back to the existing reactive path.
      return cached &&
        cached.resetAt !== undefined &&
        cached.resetAt > now &&
        lowCapacity(cached)
        ? cached
        : undefined;
    }
  }
  function pauseInfo(state: PoolState): PauseInfo {
    const accounts = names.map((name) => ({
      name,
      remaining: state.capacity[name]?.remaining,
      resetAt: state.capacity[name]?.resetAt ?? state.cooldowns[name],
    }));
    const resets = accounts
      .map((account) => account.resetAt ?? 0)
      .filter((time) => time > Date.now());
    const info = {
      reason: accounts.some(
        (account) =>
          account.remaining !== undefined &&
          account.remaining <= RESERVE_PERCENT,
      )
        ? "low-capacity"
        : "unavailable",
      accounts,
      resetAt: resets.length ? Math.min(...resets) : undefined,
    } satisfies PauseInfo;
    lastPause = info;
    paused = true;
    deps.pause?.(info);
    return info;
  }
  async function permitCheckpoint() {
    const state = await readState();
    const now = Date.now();
    if ((state.checkpointReservedUntil ?? 0) > now) return false;
    const candidate = names
      .filter(
        (name) =>
          (state.cooldowns[name] ?? 0) <= now &&
          lowCapacity(state.capacity[name]) &&
          (state.capacity[name]?.remaining ?? 0) > 0,
      )
      .sort(
        (a, b) =>
          (state.capacity[b]?.remaining ?? 0) -
          (state.capacity[a]?.remaining ?? 0),
      )[0];
    if (!candidate) return false;
    let claimed = false;
    await update((current) => {
      if ((current.checkpointReservedUntil ?? 0) > now) return;
      current.checkpointReservedUntil = Math.max(
        now + 60_000,
        ...names.map(
          (name) =>
            current.capacity[name]?.resetAt ??
            current.cooldowns[name] ??
            now + 300_000,
        ),
      );
      claimed = true;
    });
    if (claimed) checkpointPermit = candidate;
    return claimed;
  }
  function stream(
    model: Model<Api>,
    context: TranscriptContext,
    options: SimpleStreamOptions = {},
  ) {
    const outer = createAssistantMessageEventStream();
    void (async () => {
      const signal = options.signal ?? new AbortController().signal;
      let lastFailure: AssistantMessage | undefined;
      let reserveTimer: ReturnType<typeof setTimeout> | undefined;
      try {
        const state = await readState();
        const reserve = checkpointPermit;
        checkpointPermit = undefined;
        const force = forceUsage;
        forceUsage = false;
        lastPause = undefined;
        if (paused && !reserve) {
          pauseInfo(state);
          outer.push({
            type: "error",
            reason: "error",
            error: errorMessage(
              model,
              `${CAPACITY_PAUSE} Normal work is paused. Continue after capacity resets; saved work is preserved.`,
            ),
          });
          outer.end();
          return;
        }
        const preferred = selected ?? state.preferred;
        const order = reserve
          ? [reserve]
          : [preferred, ...names.filter((name) => name !== preferred)];
        for (const name of order) {
          signal.throwIfAborted();
          if ((state.cooldowns[name] ?? 0) > Date.now()) continue;
          let access: string;
          try {
            access = await deps.access(name, signal);
          } catch {
            signal.throwIfAborted();
            lastFailure = errorMessage(
              model,
              `${name}: authentication unavailable. Run /login openai-codex-${name}.`,
            );
            deps.notify?.(lastFailure.errorMessage!);
            continue;
          }
          if (!reserve) {
            const capacity = await inspectCapacity(
              name,
              access,
              state,
              signal,
              force,
            );
            if (lowCapacity(capacity)) {
              deps.notify?.(
                `${name} has ${capacity?.remaining ?? 0}% capacity left; preserving the ${RESERVE_PERCENT}% checkpoint reserve.`,
              );
              continue;
            }
          }
          const identity = tokenInfo(access).identity;
          let status: number | undefined;
          let headers: Record<string, string> = {};
          let emitted = false;
          // Hold start until there is actual output. Failed setup is invisible to
          // the outer stream and can be retried without mixing assistant messages.
          let pendingStart:
            Parameters<AssistantMessageEventStream["push"]>[0] | undefined;
          let failure: AssistantMessage | undefined;
          const reserveAbort = reserve ? new AbortController() : undefined;
          if (reserveAbort)
            reserveTimer = setTimeout(() => reserveAbort.abort(), 20_000);
          let reserveText = 0;
          const inner = deps.delegate(
            model,
            portableContext(context, identity),
            {
              ...options,
              apiKey: access,
              signal: reserveAbort
                ? AbortSignal.any([signal, reserveAbort.signal])
                : signal,
              transport: "sse",
              maxRetries: 0,
              ...(reserve
                ? {
                    maxTokens: Math.min(options.maxTokens ?? 1024, 1024),
                    reasoning: "minimal" as const,
                  }
                : {}),
              sessionId: sessionKey(options.sessionId, identity),
              onResponse: async (response, responseModel) => {
                status = response.status;
                headers = response.headers;
                const observed = capacityHeaders(headers);
                if (observed)
                  await saveCapacity(
                    name,
                    mergeCapacity(state.capacity[name], observed),
                    state,
                    signal,
                    observed,
                  ).catch(() => {});
                await options.onResponse?.(response, responseModel);
              },
            },
          );
          for await (const event of inner) {
            const message =
              "partial" in event
                ? event.partial
                : event.type === "done"
                  ? event.message
                  : event.type === "error"
                    ? event.error
                    : undefined;
            if (message)
              (message as MarkedMessage).codexAccountIdentity = identity;
            if (event.type === "start") {
              pendingStart = event;
              continue;
            }
            if (event.type === "error") {
              failure = event.error;
              break;
            }
            if (!emitted) {
              if (pendingStart) outer.push(pendingStart);
              emitted = true;
            }
            if (reserve && event.type === "text_delta") {
              reserveText += event.delta.length;
              if (reserveText > 6000) {
                reserveAbort?.abort();
                failure = {
                  ...event.partial,
                  stopReason: "aborted",
                  errorMessage:
                    "Checkpoint draft size limit reached; partial handoff preserved.",
                };
                break;
              }
            }
            if (event.type === "done") {
              selected = name;
              await update((s) => {
                s.preferred = name;
                delete s.cooldowns[name];
                if (!reserve && !lowCapacity(state.capacity[name]))
                  delete s.checkpointReservedUntil;
              }, signal).catch(() => {});
              deps.notify?.(`Codex account: ${name}`);
              // Publish completion only after state writes finish. Callers may
              // start another request or close the process as soon as done lands.
              outer.push(event);
              outer.end();
              return;
            }
            outer.push(event);
          }
          if (!failure)
            failure = errorMessage(
              model,
              "Codex stream ended without a terminal event",
            );
          if (signal.aborted || failure.stopReason === "aborted") {
            outer.push({
              type: "error",
              reason: "aborted",
              error: { ...failure, stopReason: "aborted" },
            });
            outer.end();
            return;
          }
          const exhausted = quotaError(status, failure.errorMessage ?? "");
          const authFailed = status === 401;
          if (!exhausted && !authFailed) {
            if (pendingStart && !emitted) outer.push(pendingStart);
            outer.push({ type: "error", reason: "error", error: failure });
            outer.end();
            return;
          }
          let until = resetTime(headers, failure.errorMessage ?? "");
          if (exhausted) {
            const check = await (deps.checkUsage ?? usage)(
              access,
              signal,
            ).catch(() => undefined);
            until = check?.resetAt ?? until;
            if (check)
              await saveCapacity(name, fromUsage(check), state, signal).catch(
                () => {},
              );
          }
          state.cooldowns[name] = until;
          await update((s) => {
            s.cooldowns[name] = until;
          }, signal);
          const alternate =
            !reserve &&
            order.find(
              (other) =>
                other !== name &&
                (state.cooldowns[other] ?? 0) <= Date.now() &&
                !lowCapacity(state.capacity[other]),
            );
          deps.notify?.(
            `${name} ${exhausted ? "quota exhausted" : "login rejected"}; ${alternate ? `switching to ${alternate}` : "no eligible backup"}. Retry after ${new Date(until).toISOString()}`,
          );
          lastFailure = failure;
          if (emitted) {
            // Tools are not executed from failed assistant messages. Ask Pi to
            // continue at the failed request, not replay the original user prompt.
            if (alternate) {
              selected = alternate;
              deps.partialRetry?.();
            }
            if (!alternate) {
              pauseInfo(state);
              failure = {
                ...failure,
                errorMessage: `${CAPACITY_PAUSE} no usable subscription remains. Work is paused; a local handoff will be saved.`,
              };
            }
            outer.push({ type: "error", reason: "error", error: failure });
            outer.end();
            return;
          }
        }
        pauseInfo(state);
        const details = names
          .map((name) =>
            state.cooldowns[name] && state.cooldowns[name]! > Date.now()
              ? `${name}: reset ${new Date(state.cooldowns[name]!).toISOString()}`
              : `${name}: check login`,
          )
          .join("; ");
        const failure = errorMessage(
          model,
          `${CAPACITY_PAUSE} Both Codex subscriptions are unavailable for normal work (${details}). ${lastFailure?.errorMessage ?? "Both are at or below the 5% reserve."} Continue after capacity resets.`,
        );
        outer.push({ type: "error", reason: "error", error: failure });
        outer.end();
      } catch {
        const failure = errorMessage(
          model,
          signal.aborted
            ? "Request aborted"
            : "Codex account pool failed; check credential files and pool state",
          signal.aborted,
        );
        outer.push({
          type: "error",
          reason: signal.aborted ? "aborted" : "error",
          error: failure,
        });
        outer.end();
      } finally {
        if (reserveTimer) clearTimeout(reserveTimer);
      }
    })();
    return outer;
  }
  return {
    stream,
    readState,
    select,
    permitCheckpoint,
    takePause: () => {
      const value = lastPause;
      lastPause = undefined;
      return value;
    },
    refreshUsage: () => {
      forceUsage = true;
      checkpointPermit = undefined;
      paused = false;
    },
  };
}

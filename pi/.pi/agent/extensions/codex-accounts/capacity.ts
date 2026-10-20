export const RESERVE_PERCENT = 5;
export const USAGE_CACHE_MS = 15_000;
export const CAPACITY_PAUSE = "Codex capacity pause:";

export type Capacity = {
  checkedAt: number;
  remaining?: number;
  resetAt?: number;
  exhausted: boolean;
};
export type PauseInfo = {
  reason: "low-capacity" | "unavailable";
  resetAt?: number;
  accounts: {
    name: "personal" | "work";
    remaining?: number;
    resetAt?: number;
  }[];
};

const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
export function readCapacity(value: unknown) {
  if (
    !value ||
    typeof value !== "object" ||
    !("checkedAt" in value) ||
    !finite(value.checkedAt)
  )
    return undefined;
  const remaining =
    "remaining" in value &&
    finite(value.remaining) &&
    value.remaining >= 0 &&
    value.remaining <= 100
      ? value.remaining
      : undefined;
  const resetAt =
    "resetAt" in value &&
    finite(value.resetAt) &&
    value.resetAt > 0 &&
    value.resetAt < 8.64e15
      ? value.resetAt
      : undefined;
  return {
    checkedAt: value.checkedAt,
    remaining,
    resetAt,
    exhausted: "exhausted" in value && value.exhausted === true,
  } satisfies Capacity;
}

export function fromUsage(
  summary: {
    exhausted: boolean;
    resetAt?: number;
    windows: { remaining?: number; reset?: unknown }[];
  },
  now = Date.now(),
) {
  const windows = summary.windows.filter((window) => {
    const reset =
      typeof window.reset === "string" ? Date.parse(window.reset) : undefined;
    return reset === undefined || !Number.isFinite(reset) || reset > now;
  });
  const known = windows.filter(
    (window) =>
      finite(window.remaining) &&
      window.remaining >= 0 &&
      window.remaining <= 100,
  );
  const remaining = known.length
    ? Math.min(...known.map((window) => window.remaining!))
    : undefined;
  const low = known.filter((window) => window.remaining! <= RESERVE_PERCENT);
  const resets = low
    .map((window) =>
      typeof window.reset === "string" ? Date.parse(window.reset) : 0,
    )
    .filter((value) => finite(value) && value > now);
  // Every depleted/low window must recover, so use the latest limiting reset.
  const resetAt = resets.length
    ? Math.max(...resets)
    : finite(summary.resetAt) && summary.resetAt > now
      ? summary.resetAt
      : undefined;
  const allKnownExpired =
    summary.windows.length > 0 &&
    summary.windows.every(
      (window) =>
        typeof window.reset === "string" &&
        Number.isFinite(Date.parse(window.reset)) &&
        Date.parse(window.reset) <= now,
    );
  return {
    checkedAt: now,
    remaining,
    resetAt,
    exhausted: summary.exhausted && !allKnownExpired,
  } satisfies Capacity;
}

export function lowCapacity(value: Capacity | undefined, now = Date.now()) {
  if (!value || (value.resetAt !== undefined && value.resetAt <= now))
    return false;
  return (
    value.exhausted ||
    (value.remaining !== undefined && value.remaining <= RESERVE_PERCENT)
  );
}

/** Parse only known numeric quota headers; never retain arbitrary headers or IDs. */
export function capacityHeaders(
  headers: Record<string, string>,
  now = Date.now(),
) {
  const windows = ["primary", "secondary"].flatMap((key) => {
    const raw = headers[`x-codex-${key}-used-percent`];
    if (raw === undefined || !raw.trim()) return [];
    const used = Number(raw);
    if (!Number.isFinite(used) || used < 0 || used > 100) return [];
    const seconds = Number(headers[`x-codex-${key}-reset-at`]);
    return [
      {
        remaining: 100 - used,
        reset:
          Number.isFinite(seconds) && seconds > 0 && seconds * 1000 < 8.64e15
            ? new Date(seconds * 1000).toISOString()
            : undefined,
      },
    ];
  });
  return windows.length
    ? {
        ...fromUsage(
          {
            exhausted: windows.some((window) => window.remaining === 0),
            windows,
          },
          now,
        ),
        complete: windows.length === 2,
      }
    : undefined;
}

export function mergeCapacity(
  previous: Capacity | undefined,
  observation: Capacity & { complete: boolean },
) {
  const { complete, ...current } = observation;
  if (complete) return current;
  // A single window must not erase a known weekly/5h reserve or postpone the
  // next full usage check indefinitely during a run of fast tool turns.
  current.checkedAt = previous?.checkedAt ?? 0;
  if (!previous || !lowCapacity(previous)) return current;
  if (!lowCapacity(current)) return { ...previous };
  const known = [previous?.remaining, current.remaining].filter(finite);
  return {
    checkedAt: current.checkedAt,
    remaining: known.length ? Math.min(...known) : undefined,
    exhausted: previous.exhausted || current.exhausted,
    resetAt:
      previous.resetAt !== undefined && current.resetAt !== undefined
        ? Math.max(previous.resetAt, current.resetAt)
        : undefined,
  } satisfies Capacity;
}

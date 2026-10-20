import { createHmac, randomBytes, randomUUID } from "node:crypto";

const TOOLS = [
  "read",
  "bash",
  "powershell",
  "edit",
  "write",
  "grep",
  "find",
  "ls",
  "fd",
  "rg",
  "search",
  "scrape",
  "get_contents",
  "ask_user",
  "codemode",
  "tool_search",
  "bg_start",
  "bg_status",
  "bg_list",
  "bg_kill",
  "subagent_spawn",
  "subagent_wait",
  "subagent_cancel",
  "subagent_check",
  "subagent_list",
  "workflow",
] as const;
const PROVIDERS = [
  "anthropic",
  "openai",
  "openai-codex",
  "google",
  "google-vertex",
  "amazon-bedrock",
  "azure",
  "openrouter",
  "github-copilot",
  "mistral",
  "xai",
  "groq",
  "cerebras",
  "deepseek",
  "radius",
] as const;
const MODELS = [
  // Reviewed public identifiers used in the saved-history audit. Unknown/custom
  // identifiers still map to "other"; never persist arbitrary model strings.
  "gpt-6.1-sol",
  "gpt-6-sol",
  "gpt-6-astra",
  "gpt-5.6-sol",
  "gpt-5.6-terra",
  "claude-opus-4-8",
  "claude-opus-4-7",
  "grok-4.5",
  "grok-4.6",
  "grok-3-mini",
  "gemini-3.1-flash-lite-preview",
  "gemini-3.5-flash",
  "gemini-3.1-pro-preview",
  "openrouter/free",
  "stealth/ox-alpha",
  "stealth/union-alpha",
  "claude-opus-4-6",
  "claude-sonnet-4-6",
  "claude-opus-4-5",
  "claude-sonnet-4-5",
  "claude-haiku-4-5",
  "claude-sonnet-4-20250514",
  "claude-opus-4-20250514",
  "gpt-5",
  "gpt-5.1",
  "gpt-5.2",
  "gpt-5.3-codex",
  "gpt-5.4",
  "gpt-5.4-mini",
  "gpt-5-codex",
  "gpt-5.1-codex",
  "gpt-5.2-codex",
  "gpt-4o",
  "o3",
  "o4-mini",
  "gemini-2.5-pro",
  "gemini-2.5-flash",
  "gemini-3-pro-preview",
  "gemini-3-flash-preview",
] as const;
const STOP_REASONS = [
  "stop",
  "length",
  "toolUse",
  "error",
  "aborted",
  "deferred",
] as const;
const TOKEN_KEYS = [
  "input",
  "output",
  "cacheRead",
  "cacheWrite",
  "cacheWrite1h",
  "reasoning",
  "totalTokens",
] as const;

// Lookup returns the constant, NEVER the untrusted input (including for unknown names).
function allow<T extends string>(values: readonly T[], value: unknown) {
  return values.find((candidate) => candidate === value) ?? "other";
}
export function field(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor && "value" in descriptor ? descriptor.value : undefined;
}
function boundedNumber(value: unknown, maximum: number) {
  return typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= maximum
    ? value
    : undefined;
}
function tokens(value: unknown) {
  const result: Partial<Record<(typeof TOKEN_KEYS)[number], number>> = {};
  for (const key of TOKEN_KEYS) {
    const count = boundedNumber(field(value, key), 1e12);
    if (count !== undefined && Number.isSafeInteger(count)) result[key] = count;
  }
  return result;
}
function modelMetadata(provider: unknown, model: unknown) {
  return {
    provider: allow(
      PROVIDERS,
      provider === "openai-codex-personal" || provider === "openai-codex-work"
        ? "openai-codex"
        : provider,
    ),
    model: allow(MODELS, model),
  };
}
const duration = (value: unknown) => boundedNumber(value, 7 * 86400_000);
type ToolName = (typeof TOOLS)[number] | "other";
type ChildKind = "terminal" | "subagent";
type ChildStatus =
  "unknown" | "running" | "done" | "failed" | "killed" | "error";
type Payload =
  | { kind: "lifecycle"; status: "started" | "settled" | "aborted" | "closed" }
  | { kind: "limit"; status: "metadata_dropped" }
  | ({ kind: "model" } & ReturnType<typeof modelMetadata>)
  | ({
      kind: "assistant";
      status: (typeof STOP_REASONS)[number] | "other";
      tokens: ReturnType<typeof tokens>;
      durationMs?: number;
    } & ReturnType<typeof modelMetadata>)
  | {
      kind: "tool";
      call: number;
      parent?: number;
      tool: ToolName;
      status: "ok" | "error" | "unknown";
      durationMs?: number;
    }
  | { kind: "child"; job: number; childKind: ChildKind; status: ChildStatus };
export type MetadataRecord = Payload & {
  schema: 1;
  run: string;
  sequence: number;
  at: number;
};
export const METADATA_LIMIT = 4096;

export function createCollector(
  emit: (record: MetadataRecord) => void,
  now = Date.now,
) {
  const run = randomUUID();
  const salt = randomBytes(32);
  let sequence = 0;
  let nextCall = 0;
  let nextJob = 0;
  let limited = false;
  const calls = new Map<
    string,
    { number: number; ended: boolean; tool?: ToolName; parent?: number }
  >();
  const jobs = new Map<string, { number: number; status: ChildStatus }>();
  const record = (payload: Payload) =>
    emit({ ...payload, schema: 1, run, sequence: ++sequence, at: now() });
  const limit = () => {
    if (!limited) {
      limited = true;
      record({ kind: "limit", status: "metadata_dropped" });
    }
  };
  const key = (value: unknown) =>
    typeof value === "string" && value.length > 0 && value.length <= 256
      ? createHmac("sha256", salt).update(value).digest("hex")
      : undefined;
  const call = (id: unknown) => {
    const hash = key(id);
    if (!hash) return undefined;
    let state = calls.get(hash);
    if (!state) {
      if (calls.size >= METADATA_LIMIT) {
        limit();
        return undefined;
      }
      state = { number: ++nextCall, ended: false };
      calls.set(hash, state);
    }
    return state;
  };
  const child = (kind: ChildKind, snapshot: unknown) => {
    const hash = key(field(snapshot, "id"));
    if (!hash) return;
    const rawStatus = field(snapshot, "status");
    const allowed: readonly ChildStatus[] =
      kind === "terminal"
        ? ["running", "done", "failed", "killed"]
        : ["running", "done", "error"];
    const status =
      allowed.find((candidate) => candidate === rawStatus) ?? "unknown";
    const jobKey = `${kind}:${hash}`;
    let state = jobs.get(jobKey);
    if (!state) {
      if (jobs.size >= 1024) {
        limit();
        return;
      }
      state = { number: ++nextJob, status };
      jobs.set(jobKey, state);
    } else {
      // Missing metadata never overwrites an observed state; repeated polls are not new jobs.
      if (status === "unknown" || state.status === status) return;
      state.status = status;
    }
    record({ kind: "child", childKind: kind, job: state.number, status });
  };
  const details = (tool: unknown, value: unknown) => {
    if (typeof tool !== "string") return;
    const kind =
      tool === "bg_start" ||
      tool === "bg_status" ||
      tool === "bg_list" ||
      tool === "bg_kill"
        ? "terminal"
        : tool === "subagent_spawn" ||
            tool === "subagent_wait" ||
            tool === "subagent_cancel" ||
            tool === "subagent_check" ||
            tool === "subagent_list"
          ? "subagent"
          : undefined;
    if (!kind) return;
    child(kind, value);
    for (const name of [
      "results",
      kind === "terminal" ? "terminals" : "subagents",
    ]) {
      const items = field(value, name);
      if (Array.isArray(items)) {
        if (items.length > 128) limit();
        for (const item of items.slice(0, 128)) child(kind, item);
      }
    }
  };
  return {
    lifecycle(status: "started" | "settled" | "aborted" | "closed") {
      record({ kind: "lifecycle", status });
    },
    model(provider: unknown, model: unknown) {
      record({ kind: "model", ...modelMetadata(provider, model) });
    },
    start(id: unknown, tool: unknown, parent: unknown) {
      const state = call(id);
      if (!state || state.ended) return;
      state.tool = allow(TOOLS, tool);
      state.parent = parent === undefined ? undefined : call(parent)?.number;
    },
    end(
      id: unknown,
      tool: unknown,
      parent: unknown,
      isError: unknown,
      durationMs: unknown,
      result: unknown,
    ) {
      const state = call(id);
      if (!state || state.ended) return;
      state.ended = true;
      record({
        kind: "tool",
        call: state.number,
        parent: parent === undefined ? state.parent : call(parent)?.number,
        tool: allow(TOOLS, tool),
        status:
          isError === true ? "error" : isError === false ? "ok" : "unknown",
        durationMs: duration(durationMs),
      });
      details(tool, field(result, "details"));
    },
    message(value: unknown) {
      if (field(value, "role") === "assistant") {
        record({
          kind: "assistant",
          ...modelMetadata(field(value, "provider"), field(value, "model")),
          status: allow(STOP_REASONS, field(value, "stopReason")),
          tokens: tokens(field(value, "usage")),
          durationMs: duration(field(value, "durationMs")),
        });
      } else if (field(value, "role") === "custom") {
        const customType = field(value, "customType");
        if (customType === "background-terminal-result")
          child("terminal", field(value, "details"));
        if (customType === "subagent-result")
          child("subagent", field(value, "details"));
      }
      // Intentionally ignore toolResult/nestedCalls: live execution events are the only denominator.
    },
    close() {
      for (const state of calls.values()) {
        if (!state.ended && state.tool) {
          state.ended = true;
          record({
            kind: "tool",
            call: state.number,
            parent: state.parent,
            tool: state.tool,
            status: "unknown",
          });
        }
      }
      record({ kind: "lifecycle", status: "closed" });
      calls.clear();
      jobs.clear();
      salt.fill(0);
    },
  };
}

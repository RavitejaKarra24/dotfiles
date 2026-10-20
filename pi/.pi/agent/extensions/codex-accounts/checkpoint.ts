import { createHash, randomUUID } from "node:crypto";
import {
  mkdir,
  lstat,
  chmod,
  writeFile,
  rename,
  unlink,
  readFile,
} from "node:fs/promises";
import { join } from "node:path";
import type { PauseInfo } from "./capacity.ts";

function field(value: unknown, name: string): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const descriptor = Object.getOwnPropertyDescriptor(value, name);
  return descriptor && "value" in descriptor ? descriptor.value : undefined;
}
export function cleanCheckpointText(value: string, limit = 4000) {
  const clean = value
    .replace(
      /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|$)/g,
      "[REDACTED PRIVATE KEY]",
    )
    .replace(
      /\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[A-Za-z0-9_-]{25,})/g,
      "[REDACTED TOKEN]",
    )
    .replace(
      /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
      "[REDACTED JWT]",
    )
    .replace(/\bBearer\s+[^\s"']+/gi, "Bearer [REDACTED]")
    .replace(
      /((?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|authorization)["']?\s*[:=]\s*)[^\s,;}]+/gi,
      "$1[REDACTED]",
    );
  return Buffer.byteLength(clean, "utf8") > limit
    ? Buffer.from(clean).subarray(0, limit).toString("utf8") +
        "\n[excerpt truncated]"
    : clean;
}
function contentText(value: unknown) {
  if (typeof value === "string") return value;
  return Array.isArray(value)
    ? value
        .filter((part) => field(part, "type") === "text")
        .map((part) => field(part, "text"))
        .filter((text): text is string => typeof text === "string")
        .join("\n")
    : "";
}
const TOOL_NAMES = new Set([
  "read",
  "write",
  "edit",
  "bash",
  "fd",
  "rg",
  "search",
  "scrape",
  "get_contents",
  "bg_start",
  "bg_status",
  "subagent_spawn",
  "subagent_check",
  "subagent_wait",
  "workflow",
]);

export function buildCheckpoint(
  entries: readonly unknown[],
  info: PauseInfo,
  sessionFile?: string,
  plan?: string,
) {
  let task = "Continue the existing task in the saved Pi session.";
  for (let index = entries.length - 1; index >= 0; index--) {
    const message = field(entries[index], "message");
    if (field(message, "role") !== "user") continue;
    const text = contentText(field(message, "content"));
    if (
      text &&
      !/^\s*<skill\b/.test(text) &&
      !/^\s*(?:continue|resume)[.!\s]*$/i.test(text)
    ) {
      task = cleanCheckpointText(text, 2000);
      break;
    }
  }
  const updates: string[] = [];
  const files = new Set<string>();
  const results: { tool: string; status: string }[] = [];
  // Bound copied evidence. Never copy thinking, commands, arguments, or raw tool results.
  for (const entry of entries.slice(-400)) {
    const message = field(entry, "message");
    const role = field(message, "role");
    if (role === "assistant") {
      const content = field(message, "content");
      const text = contentText(content);
      if (
        text &&
        field(message, "stopReason") !== "error" &&
        field(message, "stopReason") !== "aborted"
      )
        updates.push(cleanCheckpointText(text, 2400));
      if (Array.isArray(content))
        for (const block of content) {
          if (
            field(block, "type") !== "toolCall" ||
            !["write", "edit"].includes(String(field(block, "name")))
          )
            continue;
          const path = field(field(block, "arguments"), "path");
          if (
            typeof path === "string" &&
            files.size < 30 &&
            !/(?:^|\/)(?:auth\.json|\.env(?:\.|$)|credentials(?:\.json)?|.*\.pem)$/i.test(
              path,
            )
          )
            files.add(cleanCheckpointText(path, 300));
        }
    }
    if (role === "toolResult") {
      const tool = field(message, "toolName");
      results.push({
        tool: typeof tool === "string" && TOOL_NAMES.has(tool) ? tool : "other",
        status:
          field(message, "isError") === true
            ? "error"
            : "returned; task correctness not established",
      });
    }
  }
  return {
    version: 1,
    createdAt: new Date().toISOString(),
    state: "paused-awaiting-continue",
    reason: info.reason,
    resetAt: info.resetAt
      ? new Date(info.resetAt).toISOString()
      : "unknown; recheck on continue",
    sessionFile: sessionFile
      ? cleanCheckpointText(sessionFile, 1000)
      : undefined,
    task,
    plan: plan ? cleanCheckpointText(plan, 8000) : undefined,
    reportedProgress: updates.slice(-4),
    touchedFiles: [...files],
    recentToolResults: results.slice(-20),
    nextSteps: [
      "After reset, resume this same Pi session and say continue. Capacity will be rechecked; do not switch to a paid API provider.",
      "Review the latest reported progress, existing task plans, and completed tool results before selecting the next unfinished step. Do not replay completed actions.",
      "Inspect partially edited files and pending checks; no automatic commit, rollback, stash, or cleanup was performed.",
      "Inspect existing child agents/background jobs before starting replacements. They may finish a current operation; no arbitrary server/process was killed.",
      "Run remaining acceptance checks and distinguish verified work from untested or blocked work.",
    ],
    caveat:
      "Progress text is recorded assistant reporting, not independent verification. Error messages, tool outputs/commands, thinking and credentials are not deliberately copied. Redaction is best-effort; keep this private.",
  };
}
export type Checkpoint = ReturnType<typeof buildCheckpoint>;
export function activeCheckpoint(
  entries: readonly unknown[],
  path: string,
  savedAt: string | undefined,
) {
  if (!savedAt) return false;
  let marker = -1;
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index];
    if (
      field(entry, "type") === "custom" &&
      field(entry, "customType") === "codex-capacity-checkpoint" &&
      field(field(entry, "data"), "path") === path &&
      field(field(entry, "data"), "at") === savedAt
    )
      marker = index;
  }
  if (marker < 0) return false; // Another branch/session must not supply the next task.
  for (const entry of entries.slice(marker + 1)) {
    const message = field(entry, "message");
    const role = field(message, "role");
    if (
      role === "assistant" &&
      !["error", "aborted"].includes(String(field(message, "stopReason")))
    )
      return false;
    if (
      role === "user" &&
      !/^\s*(?:continue|resume)\b/i.test(contentText(field(message, "content")))
    )
      return false;
  }
  return true;
}
export function checkpointPaths(agentDir: string, sessionId: string) {
  const directory = join(agentDir, "checkpoints");
  const id = createHash("sha256").update(sessionId).digest("hex").slice(0, 24);
  return {
    directory,
    json: join(directory, `codex-${id}.json`),
    markdown: join(directory, `codex-${id}.md`),
  };
}
async function privateDirectory(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const stat = await lstat(path);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    (process.getuid && stat.uid !== process.getuid())
  )
    throw new Error("Checkpoint directory unavailable");
  await chmod(path, 0o700);
}
async function replacePrivate(path: string, text: string) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, text, { mode: 0o600, flag: "wx" });
    await rename(temporary, path);
  } finally {
    await unlink(temporary).catch(() => {});
  }
}
export async function saveCheckpoint(
  agentDir: string,
  sessionId: string,
  checkpoint: Checkpoint,
) {
  const paths = checkpointPaths(agentDir, sessionId);
  await privateDirectory(paths.directory);
  const markdown = `# Codex capacity checkpoint\n\nSaved: ${checkpoint.createdAt}\nReset estimate: ${checkpoint.resetAt}\n\n## Task\n${checkpoint.task}\n\n## Done / current state / next steps\n${checkpoint.plan ?? "No model capacity was required for this fallback. Review the recorded evidence below; exact task-specific next steps may need reconstruction from the existing task plan."}\n\n## Latest reported progress (not independently verified)\n${checkpoint.reportedProgress.join("\n\n") || "No completed assistant progress text in the bounded recent history."}\n\n## Files mentioned in write/edit calls (inspect for partial changes)\n${checkpoint.touchedFiles.map((file) => `- ${file}`).join("\n") || "None observed."}\n\n## Resume checklist\n${checkpoint.nextSteps.map((step) => `- ${step}`).join("\n")}\n\n${checkpoint.sessionFile ? `Session: ${checkpoint.sessionFile}\n\n` : ""}${checkpoint.caveat}\n`;
  await replacePrivate(paths.json, JSON.stringify(checkpoint, null, 2) + "\n");
  await replacePrivate(paths.markdown, markdown);
  return paths;
}
export async function readCheckpoint(agentDir: string, sessionId: string) {
  const paths = checkpointPaths(agentDir, sessionId);
  try {
    const directory = await lstat(paths.directory);
    if (
      !directory.isDirectory() ||
      directory.isSymbolicLink() ||
      (process.getuid && directory.uid !== process.getuid())
    )
      return undefined;
    const stat = await lstat(paths.markdown);
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.size > 64_000 ||
      stat.nlink !== 1 ||
      (stat.mode & 0o077) !== 0 ||
      (process.getuid && stat.uid !== process.getuid())
    )
      return undefined;
    const text = await readFile(paths.markdown, "utf8");
    return {
      path: paths.markdown,
      text,
      savedAt: /^# Codex capacity checkpoint\n\nSaved: ([^\n]+)\n/.exec(
        text,
      )?.[1],
    };
  } catch {
    return undefined;
  }
}

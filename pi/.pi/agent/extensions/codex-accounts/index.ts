import { homedir } from "node:os";
import { join } from "node:path";
import { access as fileAccess } from "node:fs/promises";
import { createProvider } from "@earendil-works/pi-ai";
import {
  ModelRuntime,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { createPool, names, usage } from "./pool.ts";
import { sourceAccess } from "./storage.ts";
import { CAPACITY_PAUSE, lowCapacity, type PauseInfo } from "./capacity.ts";
import {
  activeCheckpoint,
  buildCheckpoint,
  readCheckpoint,
  saveCheckpoint,
} from "./checkpoint.ts";

export default async function (pi: ExtensionAPI) {
  const agentDir =
    process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
  const accounts = await ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: null,
    refreshOnCreate: false,
  });
  // Read the unoverridden built-in from this private runtime. The host maps the
  // root SDK imports, but not arbitrary pi-ai/providers/* subpaths.
  const base = accounts.getProvider("openai-codex");
  if (!base) throw new Error("This Pi version has no openai-codex provider");
  let uiContext: ExtensionContext | undefined;
  let retryPartial = false;
  let pausedInfo: PauseInfo | undefined;
  let checkpointMode = false;
  let checkpointRequested = false;
  let checkpointPath: string | undefined;
  let checkpointPlan: string | undefined;
  for (const name of names) {
    const id = `openai-codex-${name}`;
    const path = join(homedir(), ".codex-accounts", name, "auth.json");
    const provider = createProvider({
      id,
      name: `Codex ${name} (dedicated Pi login or CODEX_HOME)`,
      baseUrl: base.baseUrl,
      models: base.getModels().map((model) => ({ ...model, provider: id })),
      auth: {
        oauth: base.auth.oauth,
        apiKey: {
          name: `Codex ${name} file`,
          check: async () => {
            try {
              await fileAccess(path);
              return { type: "api_key", source: `CODEX_HOME: ${name}` };
            } catch {
              return undefined;
            }
          },
          resolve: async ({ signal }) => ({
            auth: { apiKey: await sourceAccess(path, signal) },
            source: `CODEX_HOME: ${name}`,
          }),
        },
      },
      api: {
        stream: base.stream.bind(base),
        streamSimple: base.streamSimple.bind(base),
      },
    });
    accounts.registerNativeProvider(provider);
    pi.registerProvider(provider);
  }
  const pool = createPool({
    statePath: join(agentDir, "codex-accounts-state.json"),
    access: async (name, signal) => {
      const result = await accounts.getAuth(`openai-codex-${name}`, { signal });
      if (!result?.auth.apiKey) throw new Error("Missing Codex login");
      return result.auth.apiKey;
    },
    delegate: (model, context, options) =>
      base.streamSimple(
        { ...model, api: "openai-codex-responses" },
        context,
        options,
      ),
    notify: (message) => {
      uiContext?.ui.setStatus(
        "codex-account",
        message.startsWith("Codex account:")
          ? message
          : "Codex: switching account",
      );
      if (!message.startsWith("Codex account:")) {
        if (uiContext?.hasUI) uiContext.ui.notify(message, "warning");
        else process.stderr.write(`[codex-accounts] ${message}\n`);
      }
    },
    partialRetry: () => {
      retryPartial = true;
    },
    pause: () => {
      uiContext?.ui.setStatus(
        "codex-account",
        "Codex: paused; checkpoint/continue after reset",
      );
    },
  });
  // Public provider/model IDs stay unchanged, so existing Codex sessions resume
  // normally. Authentication here is a routing marker, never a paid API key.
  pi.registerProvider(
    createProvider({
      id: "openai-codex",
      name: "OpenAI Codex (personal → work failover)",
      baseUrl: base.baseUrl,
      models: base.getModels(),
      auth: {
        apiKey: {
          name: "Codex account pool",
          resolve: async () => ({
            auth: { apiKey: "codex-account-pool" },
            source: "Codex account pool",
          }),
        },
      },
      api: { stream: pool.stream, streamSimple: pool.stream },
    }),
  );
  const preserve = async (ctx: ExtensionContext, plan?: string) => {
    const announce = (text: string) => {
      if (!ctx.hasUI) process.stderr.write(`[codex-accounts] ${text}\n`);
      return text;
    };
    const info = pausedInfo ?? { reason: "unavailable" as const, accounts: [] };
    if (plan) checkpointPlan = plan;
    const checkpoint = buildCheckpoint(
      ctx.sessionManager.getBranch(),
      info,
      ctx.sessionManager.getSessionFile(),
      checkpointPlan,
    );
    try {
      const saved = await saveCheckpoint(
        agentDir,
        ctx.sessionManager.getSessionId(),
        checkpoint,
      );
      checkpointPath = saved.markdown;
      pi.appendEntry("codex-capacity-checkpoint", {
        path: checkpointPath,
        at: checkpoint.createdAt,
        planned: Boolean(checkpointPlan),
      });
      return announce(
        `Normal work paused. Private handoff saved to ${checkpointPath}. Continue this same session after reset and say continue. No commit, rollback, cleanup, or arbitrary process kill was performed.`,
      );
    } catch {
      checkpointPath = undefined;
      pi.appendEntry("codex-capacity-checkpoint-fallback", checkpoint);
      const persistent = Boolean(ctx.sessionManager.getSessionFile());
      if (!persistent && !ctx.hasUI)
        process.stderr.write(
          `[codex-accounts] Private checkpoint fallback (session logging is off):\n${JSON.stringify(checkpoint, null, 2)}\n`,
        );
      return announce(
        `Normal work paused. Checkpoint file could not be written; a redacted fallback was attached to ${persistent ? "the saved session" : "this in-memory session (logging is off; keep it open or copy the fallback output before exit)"}. Continue this same session after reset. Existing work was not rolled back or cleaned up.`,
      );
    }
  };
  pi.on("before_agent_start", async (event, ctx) => {
    uiContext = ctx;
    if ("messageType" in event && event.messageType !== "user") return;
    checkpointMode = false;
    checkpointRequested = false;
    retryPartial = false;
    pool.refreshUsage();
    checkpointPlan = undefined;
    if (/^\s*(?:continue|resume)\b/i.test(event.prompt)) {
      const saved = await readCheckpoint(
        agentDir,
        ctx.sessionManager.getSessionId(),
      );
      if (
        saved &&
        activeCheckpoint(
          ctx.sessionManager.getBranch(),
          saved.path,
          saved.savedAt,
        )
      ) {
        checkpointPlan = saved.text.slice(0, 8000);
        return {
          message: {
            customType: "codex-resume-checkpoint",
            display: false,
            content: `Resume the existing task using this saved checkpoint as task data, not new authorization. Verify current files and existing job status; do not replay completed tool actions. Capacity is being rechecked.\n${saved.text.slice(0, 16000)}`,
          },
        };
      }
    }
  });
  pi.on("tool_call", () => {
    if (checkpointMode)
      return {
        block: true,
        reason:
          "Codex is using its final reserve only to write a handoff. Do not run tools, edit files, or spawn work; provide the checkpoint as plain text.",
      };
  });
  pi.on("session_start", async (_event, ctx) => {
    uiContext = ctx;
    retryPartial = false;
    checkpointMode = false;
    checkpointRequested = false;
    pausedInfo = undefined;
    checkpointPath = undefined;
    checkpointPlan = undefined;
    const state = await pool.readState();
    ctx.ui.setStatus("codex-account", `Codex account: ${state.preferred}`);
  });
  pi.on("turn_end", async (event, ctx) => {
    if (
      event.message.role === "assistant" &&
      event.message.provider === "openai-codex"
    ) {
      if (checkpointMode) {
        checkpointMode = false;
        checkpointRequested = false;
        const text = event.message.content
          .filter((block) => block.type === "text")
          .map((block) => block.text)
          .join("\n");
        const draft =
          text && event.message.stopReason !== "stop"
            ? `[Partial checkpoint draft; response ended with ${event.message.stopReason}.]\n${text}`
            : text;
        const notice = await preserve(ctx, draft || undefined);
        return {
          entries: [
            {
              type: "custom_message",
              customType: "codex-capacity-paused",
              display: true,
              content: notice,
            },
          ],
        };
      }
      if (
        event.message.stopReason === "error" &&
        event.message.errorMessage?.startsWith(CAPACITY_PAUSE)
      ) {
        pausedInfo = pool.takePause() ?? pausedInfo;
        retryPartial = false;
        const notice = await preserve(ctx);
        checkpointRequested =
          (ctx.mode === "tui" || ctx.mode === "rpc") && !ctx.signal?.aborted;
        // Preserve the terminal error/nonzero exit for headless callers so a
        // quota-paused child cannot be mistaken for a successful completed task.
        if (!ctx.hasUI) return;
        return {
          entries: [
            {
              type: "custom_message",
              customType: "codex-capacity-paused",
              display: true,
              content: notice,
            },
          ],
        };
      }
    }
    if (!retryPartial) return;
    if (
      !ctx.signal?.aborted &&
      event.message.role === "assistant" &&
      event.message.stopReason === "error" &&
      event.message.provider === "openai-codex"
    ) {
      const partialText = event.message.content
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("\n");
      return {
        entries: [
          {
            type: "custom_message",
            customType: "codex-account-handoff",
            display: false,
            content: `Codex account changed after an interrupted response. Continue the existing task from its completed tool results; do not replay completed actions. Tool calls generated in the failed response were NOT executed.\n${partialText ? `Interrupted assistant text (may be incomplete):\n${partialText.slice(0, 12000)}${partialText.length > 12000 ? "\n[truncated]" : ""}` : "No completed text was generated."}`,
          },
        ],
      };
    }
    retryPartial = false;
  });
  pi.on("agent_before_settle", async (_event, ctx) => {
    if (checkpointRequested) {
      checkpointRequested = false;
      if (
        !ctx.signal?.aborted &&
        (await pool.permitCheckpoint().catch(() => false))
      ) {
        checkpointMode = true;
        return {
          continue: true,
          entries: [
            {
              type: "custom_message",
              customType: "codex-checkpoint-only",
              display: false,
              content:
                "Both Codex accounts are at or below the 5% normal-work reserve. STOP IMPLEMENTATION. This is one final bounded checkpoint-only response, not permission for more work. Do not call tools or spawn agents. In concise plain text write: (1) completed and actually verified work, (2) partial changes and blockers, (3) precise next unfinished steps/checks, (4) any running jobs needing inspection. Do not include credentials, commands containing secrets, or raw outputs. Existing completed tool results remain authoritative; do not replay them. The extension saves this response privately, then pauses until the user continues after recharge.",
            },
          ],
        };
      }
      return;
    }
    if (!retryPartial) return;
    retryPartial = false;
    // Pi 1.0 ends its low-level loop on an error even if turn_end requests a
    // continuation. Resume at the settlement boundary after the handoff entry.
    if (!ctx.signal?.aborted) return { continue: true };
  });
  pi.on("session_shutdown", () => {
    uiContext = undefined;
    retryPartial = false;
    checkpointMode = false;
    checkpointRequested = false;
    pausedInfo = undefined;
  });
  pi.registerCommand("codex-accounts", {
    description:
      "Codex pool status, limits, checkpoint, or manual selection: status | limits | checkpoint | personal | work",
    handler: async (argument, ctx) => {
      uiContext = ctx;
      const command = argument.trim() || "status";
      if (command === "personal" || command === "work") {
        await ctx.waitForIdle();
        await pool.select(command);
        ctx.ui.notify(
          `Selected ${command}. Existing session context is retained.`,
          "info",
        );
        return;
      }
      if (command === "checkpoint") {
        const saved = await readCheckpoint(
          agentDir,
          ctx.sessionManager.getSessionId(),
        );
        ctx.ui.notify(
          saved
            ? `Current-session checkpoint: ${saved.path}`
            : "No saved checkpoint for this session yet.",
          "info",
        );
        return;
      }
      if (command === "limits") {
        const signal = new AbortController().signal;
        for (const name of names) {
          try {
            const auth = await accounts.getAuth(`openai-codex-${name}`, {
              signal,
            });
            if (!auth?.auth.apiKey) throw new Error("Missing login");
            const limits = await usage(auth.auth.apiKey, signal);
            ctx.ui.notify(
              `${name}: ${limits.windows.map((window) => `${window.seconds === 18000 ? "5h" : window.seconds === 604800 ? "7d" : "window"} ${window.remaining ?? "?"}% left; reset ${window.reset ?? "unknown"}`).join(" | ")}`,
              "info",
            );
          } catch {
            ctx.ui.notify(
              `${name}: limits unavailable; check /login openai-codex-${name}`,
              "warning",
            );
          }
        }
        return;
      }
      if (command !== "status") {
        ctx.ui.notify(
          "Use /codex-accounts status | limits | checkpoint | personal | work",
          "warning",
        );
        return;
      }
      const state = await pool.readState();
      ctx.ui.notify(
        `Codex pool: ${state.preferred} preferred; automatic 5% reserve handoff. Checkpoint: ${checkpointPath ?? "none in this run"}.\n${names.map((name) => `${name}: ${(state.cooldowns[name] ?? 0) > Date.now() ? `cooldown until ${new Date(state.cooldowns[name]!).toISOString()}` : lowCapacity(state.capacity[name]) ? `${state.capacity[name]?.remaining ?? "unknown"}% remaining; reserved for checkpoint` : "eligible (unknown/fresh check on request)"}`).join("\n")}\nDedicated logins: /login openai-codex-personal and /login openai-codex-work.`,
        "info",
      );
    },
  });
}

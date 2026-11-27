import { readFileSync, writeFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";

// OpenAI Fast mode = `service_tier: "priority"` on Codex Responses requests.
// The Codex backend accepts "priority" and rejects other tiers (e.g. "flex").
// Fast is free on ChatGPT Business until 2026-12-31, so by default it is on
// until then and off afterwards; `/fast on|off` overrides that and persists.
const PROMO_END = new Date(2027, 0, 1); // local midnight, Jan 1 2027
const agentDir =
  process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
const choicePath = join(agentDir, "fast-mode.json");

function readJson(path: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
}

function savedChoice(): boolean | undefined {
  const enabled = readJson(choicePath)?.enabled;
  return typeof enabled === "boolean" ? enabled : undefined;
}

function isEnabled() {
  return savedChoice() ?? Date.now() < PROMO_END.getTime();
}

// Both Codex logins ("personal" and "work") are ChatGPT Business accounts, so
// Fast applies to the codex-accounts pool and to each dedicated login.
const CODEX_PROVIDERS = new Set([
  "openai-codex",
  "openai-codex-personal",
  "openai-codex-work",
]);
function isCodex(provider: string | undefined) {
  return provider !== undefined && CODEX_PROVIDERS.has(provider);
}

function describe() {
  const choice = savedChoice();
  const source =
    choice === undefined
      ? `auto: on until ${PROMO_END.toDateString()}`
      : "manual";
  return `Fast mode ${isEnabled() ? "on" : "off"} (${source}); applies to both Codex accounts`;
}

export default function fastMode(pi: ExtensionAPI) {
  const refreshStatus = (ctx: ExtensionContext) => {
    const active = isEnabled() && isCodex(ctx.model?.provider);
    ctx.ui.setStatus("fast-mode", active ? "⚡ fast" : undefined);
  };

  pi.on("session_start", (_event, ctx) => refreshStatus(ctx));
  pi.on("model_select", (_event, ctx) => refreshStatus(ctx));

  pi.on("before_provider_request", (event, ctx) => {
    if (!isEnabled() || !isCodex(ctx.model?.provider)) return;
    const payload = event.payload as Record<string, unknown> | undefined;
    if (!payload || payload.service_tier !== undefined) return;
    return { ...payload, service_tier: "priority" };
  });

  pi.registerCommand("fast", {
    description:
      "OpenAI Fast mode for the Codex accounts: /fast [on|off|auto|status]",
    handler: async (args, ctx) => {
      const arg = String(args ?? "")
        .trim()
        .toLowerCase();
      if (arg === "on" || arg === "off") {
        writeFileSync(
          choicePath,
          JSON.stringify({ enabled: arg === "on" }) + "\n",
        );
      } else if (arg === "auto") {
        rmSync(choicePath, { force: true });
      } else if (arg === "") {
        writeFileSync(
          choicePath,
          JSON.stringify({ enabled: !isEnabled() }) + "\n",
        );
      } else if (arg !== "status") {
        ctx.ui.notify("Usage: /fast [on|off|auto|status]", "warning");
        return;
      }
      refreshStatus(ctx);
      ctx.ui.notify(describe(), "info");
    },
  });
}

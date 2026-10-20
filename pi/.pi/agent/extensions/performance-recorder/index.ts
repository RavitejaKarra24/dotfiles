import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { homedir } from "node:os";
import { join } from "node:path";
import { createCollector, field } from "./metadata.js";
import { createStorage } from "./storage.js";

// Injection is for offline fixtures only. Production has a fixed home-relative destination;
// neither project settings, event data, nor PI_CODING_AGENT_DIR can redirect this recorder.
export function createRecorderExtension(directory: string) {
  return (pi: ExtensionAPI) => {
    const storage = createStorage(directory);
    let started = false;
    let collector: ReturnType<typeof createCollector> | undefined;
    const safely = (action: () => void) => {
      try {
        action();
      } catch {
        storage.clear();
        collector = undefined;
      }
    };
    const current = () => {
      if (!started) return undefined;
      if (!storage.active()) {
        collector = undefined;
        return undefined;
      }
      if (!collector) {
        collector = createCollector(storage.write);
        collector.lifecycle("started");
      }
      return collector;
    };
    pi.on("session_start", (_event, ctx) =>
      safely(() => {
        started = true;
        storage.maintain();
        const active = current();
        active?.model(field(ctx.model, "provider"), field(ctx.model, "id"));
        storage.flush();
      }),
    );
    pi.on("model_select", (event) =>
      safely(() => {
        current()?.model(
          field(event.model, "provider"),
          field(event.model, "id"),
        );
      }),
    );
    pi.on("tool_execution_start", (event) =>
      safely(() => {
        current()?.start(
          event.toolCallId,
          event.toolName,
          event.parentToolCallId,
        );
      }),
    );
    pi.on("tool_execution_end", (event) =>
      safely(() => {
        current()?.end(
          event.toolCallId,
          event.toolName,
          event.parentToolCallId,
          event.isError,
          event.durationMs,
          event.result,
        );
      }),
    );
    pi.on("message_end", (event, ctx) =>
      safely(() => {
        current()?.message(event.message);
        if (ctx.isIdle()) storage.flush();
      }),
    );
    pi.on("agent_settled", (event) =>
      safely(() => {
        current()?.lifecycle(event.aborted ? "aborted" : "settled");
        storage.flush();
        storage.maintain();
      }),
    );
    pi.on("session_shutdown", () =>
      safely(() => {
        if (!started) return;
        // Recheck the switch so another process can disable these buffered writes.
        if (storage.active()) collector?.close();
        else storage.clear();
        collector = undefined;
        started = false;
        storage.flush();
      }),
    );
    pi.registerCommand("performance-recorder", {
      description: "Local metadata recorder: on | off | status (no model turn)",
      handler: async (args, ctx) => {
        let notice = "Usage: /performance-recorder on | off | status";
        safely(() => {
          const command = args.trim();
          if (command === "on" || command === "off") {
            collector = undefined;
            const ok = storage.setEnabled(command === "on");
            notice = ok
              ? `Local metadata recorder ${command}.`
              : "Local metadata recorder control unavailable; no error details logged.";
          } else if (command === "status" || command === "") {
            const status = storage.status();
            notice = `Local metadata recorder ${status.enabled ? "on" : "off"}; storage ${status.storageError ? "unavailable or writes dropped" : "ready"}; retention ${status.days} days, ${status.bytes / 1024 / 1024} MiB, ${status.files} files. Recorded tokens are not billing totals.`;
          }
        });
        if (ctx.hasUI) {
          try {
            ctx.ui.notify(notice, "info");
          } catch {
            /* No UI during teardown. */
          }
        }
      },
    });
  };
}

export default createRecorderExtension(
  join(homedir(), ".pi", "agent", "performance"),
);

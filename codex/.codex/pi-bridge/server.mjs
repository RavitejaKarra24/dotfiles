#!/usr/bin/env node
import { access, readFile, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const TOOL_NAMES = Object.freeze(["search", "scrape", "get_contents"]);
const MAX_IN_FLIGHT = 16;
const FAILURE =
  "Pi Exa tool failed. Check EXA_API_KEY in the launching environment or ~/.pi/agent/.env, request parameters, and Exa availability/credits; then retry. Exception details are withheld to avoid credential disclosure.";

class StartupError extends Error {}

async function prerequisite(message, operation) {
  try {
    return await operation();
  } catch {
    // Never print raw loader/import errors, paths supplied by the environment,
    // or exception causes: they may contain credentials.
    throw new StartupError(message);
  }
}

/** Resolve through the agent's dependency tree, never the bridge's cwd. */
export async function loadDependencies(agentDir) {
  const anchor = join(agentDir, "package.json");
  await prerequisite(
    "Missing Pi agent package.json. Restore ~/.pi/agent/package.json or set PI_CODING_AGENT_DIR to an existing agent directory.",
    () => access(anchor),
  );
  const require = createRequire(anchor);
  const importDependency = (specifier) =>
    import(pathToFileURL(require.resolve(specifier)).href);
  const [server, stdio, types] = await prerequisite(
    "Missing/incompatible @modelcontextprotocol/sdk in Pi's dependency tree. Restore the existing Pi MCP SDK dependency; this bridge never installs packages.",
    () =>
      Promise.all([
        importDependency("@modelcontextprotocol/sdk/server/index.js"),
        importDependency("@modelcontextprotocol/sdk/server/stdio.js"),
        importDependency("@modelcontextprotocol/sdk/types.js"),
      ]),
  );

  // Pi's ESM-only export map deliberately hides package.json and the internal
  // loader. Locate the package using createRequire's anchored search paths,
  // then import ONLY the explicit loader (not the public session SDK barrel).
  const piPackage = await prerequisite(
    "Pi's extension loader is unavailable. Restore @earendil-works/pi-coding-agent 1.4.0 with dist/core/extensions/loader.js in the agent dependency tree.",
    async () => {
      for (const base of require.resolve
        .paths("@earendil-works/pi-coding-agent") ?? []) {
        const path = join(base, "@earendil-works/pi-coding-agent/package.json");
        try {
          await access(path);
        } catch (error) {
          if (error.code === "ENOENT") continue;
          throw error;
        }
        const manifest = JSON.parse(await readFile(path, "utf8"));
        if (manifest.name !== "@earendil-works/pi-coding-agent")
          throw new Error("Unexpected Pi package");
        return realpath(path);
      }
      throw new Error("Pi package missing");
    },
  );
  const piRequire = createRequire(piPackage);
  const [loader, typebox] = await prerequisite(
    "Pi's explicit extension loader or typebox/value is unavailable/incompatible. Restore the existing Pi 1.4.0 dependency tree; no fallback discovery or download is performed.",
    () =>
      Promise.all([
        import(
          pathToFileURL(
            join(dirname(piPackage), "dist/core/extensions/loader.js"),
          ).href
        ),
        import(pathToFileURL(piRequire.resolve("typebox/value")).href),
      ]),
  );
  if (
    typeof loader.loadExtensions !== "function" ||
    typeof typebox.Value?.Check !== "function"
  )
    throw new StartupError("Incompatible Pi extension loader or TypeBox API.");
  return {
    Server: server.Server,
    StdioServerTransport: stdio.StdioServerTransport,
    ListToolsRequestSchema: types.ListToolsRequestSchema,
    CallToolRequestSchema: types.CallToolRequestSchema,
    McpError: types.McpError,
    ErrorCode: types.ErrorCode,
    loadExtensions: loader.loadExtensions,
    Value: typebox.Value,
  };
}

export async function createBridge() {
  const override = process.env.PI_CODING_AGENT_DIR;
  if (override !== undefined && (!override || !isAbsolute(override)))
    throw new StartupError(
      "PI_CODING_AGENT_DIR must be an absolute agent directory containing package.json, node_modules, and extensions/exa-search/index.ts.",
    );
  const agentDir = override ?? join(homedir(), ".pi", "agent");
  const {
    Server,
    StdioServerTransport,
    ListToolsRequestSchema,
    CallToolRequestSchema,
    McpError,
    ErrorCode,
    loadExtensions,
    Value,
  } = await loadDependencies(agentDir);

  // Hardcoded single-entry allowlist. Never discover directories, configured
  // extensions, project resources, or other MCP servers.
  const extensionPath = join(agentDir, "extensions/exa-search/index.ts");
  await prerequisite(
    "Missing allowlisted extensions/exa-search/index.ts in the Pi agent directory. Restore the live Exa extension; arbitrary extension paths are not supported.",
    () => access(extensionPath),
  );
  const loaded = await prerequisite(
    "Pi could not load the allowlisted Exa extension. Check its local imports and compatibility with Pi 1.4.0. Loader exception details are withheld.",
    () => loadExtensions([extensionPath], agentDir),
  );
  if (loaded.errors.length || loaded.extensions.length !== 1)
    throw new StartupError(
      "Pi could not load the allowlisted Exa extension. Check its local imports and Pi 1.4.0 compatibility. No other extensions were requested.",
    );
  const extension = loaded.extensions[0];
  if (
    !(extension.tools instanceof Map) ||
    extension.tools.size !== TOOL_NAMES.length ||
    TOOL_NAMES.some((name) => !extension.tools.has(name)) ||
    extension.handlers.size ||
    loaded.runtime.pendingProviderRegistrations.length ||
    loaded.runtime.pendingNativeProviderRegistrations.length ||
    loaded.runtime.pendingVirtualModelRegistrations.length ||
    loaded.runtime.mcpServers.list().length
  )
    throw new StartupError(
      "Exa extension registrations changed. This bridge supports only search, scrape, get_contents and no Pi event/model/MCP runtime. Review bridge compatibility before proceeding.",
    );
  const tools = new Map(
    TOOL_NAMES.map((name) => [name, extension.tools.get(name).definition]),
  );
  for (const [name, tool] of tools) {
    if (
      tool?.name !== name ||
      typeof tool.execute !== "function" ||
      tool.parameters?.type !== "object" ||
      typeof tool.description !== "string" ||
      !Array.isArray(tool.promptGuidelines) ||
      tool.promptGuidelines.some((line) => typeof line !== "string")
    )
      throw new StartupError(
        "Exa tool definition shape changed. Review bridge compatibility with the installed Pi extension.",
      );
  }

  const instructions = [
    "Bounded adapter for Pi's live Exa tools only. No Pi sessions, events, hooks, models, accounts, UI, or other MCP servers are run. Tool updates and Pi details are not exposed; only final content and isError are returned.",
    ...new Set([...tools.values()].flatMap((tool) => tool.promptGuidelines)),
  ].join("\n");
  const server = new Server(
    { name: "pi-exa-bridge", version: "1.0.0" },
    { capabilities: { tools: {} }, instructions },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [...tools.values()].map((tool) => ({
      name: tool.name,
      title: tool.label,
      description: [
        tool.description,
        "Usage guidelines:",
        ...tool.promptGuidelines,
      ].join("\n"),
      // JSON serialization removes TypeBox's non-JSON schema metadata only.
      inputSchema: JSON.parse(JSON.stringify(tool.parameters)),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    })),
  }));
  let inFlight = 0;
  const errorResult = (text) => ({
    content: [{ type: "text", text }],
    isError: true,
  });
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const tool = tools.get(request.params.name);
    if (!tool)
      throw new McpError(ErrorCode.InvalidParams, "Unknown bridge tool.");
    const args = request.params.arguments ?? {};
    if (!Value.Check(tool.parameters, args))
      throw new McpError(
        ErrorCode.InvalidParams,
        "Invalid tool arguments. See tools/list for the live Pi input schema.",
      );
    if (inFlight >= MAX_IN_FLIGHT)
      return errorResult("Bridge is busy (16 calls in flight); retry later.");
    inFlight++;
    try {
      extra.signal.throwIfAborted();
      // Current Exa tools do not use ctx. No fake Pi session/runtime is supplied.
      const result = await tool.execute(
        `mcp:${extra.requestId}`,
        args,
        extra.signal,
        undefined,
        undefined,
      );
      extra.signal.throwIfAborted();
      // Do not reattach details/structuredContent: they can bypass the live
      // extension's text-output bounds. Preserve returned isError explicitly.
      return { content: result.content, isError: result.isError === true };
    } catch {
      return errorResult(
        extra.signal.aborted ? "Pi Exa request cancelled." : FAILURE,
      );
    } finally {
      inFlight--;
    }
  });
  // No raw errors or client-provided protocol data on stderr.
  server.onerror = () => {};
  return { server, transport: new StdioServerTransport() };
}

export async function main() {
  const { server, transport } = await createBridge();
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    // SDK close aborts in-flight handler signals before releasing the transport.
    await server.close();
  };
  process.stdin.once("end", close);
  process.once("SIGINT", close);
  process.once("SIGTERM", close);
  await server.connect(transport);
}

if (
  process.argv[1] &&
  (await realpath(resolve(process.argv[1])).catch(() => undefined)) ===
    fileURLToPath(import.meta.url)
) {
  // Keep extension console logging away from the JSON-RPC channel and secrets
  // out of diagnostics. The current allowlisted extension does not log.
  for (const method of ["log", "info", "debug", "warn", "error"])
    console[method] = () => {};
  main().catch((error) => {
    process.stderr.write(
      `pi-exa-bridge: ${error instanceof StartupError ? error.message : "Startup failed. Check the existing Pi/MCP dependencies and allowlisted Exa extension; exception details are withheld."}\n`,
    );
    process.exitCode = 1;
  });
}

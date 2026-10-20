import { readFileSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { StringEnum } from "@earendil-works/pi-ai";
import {
  DEFAULT_MAX_BYTES,
  DEFAULT_MAX_LINES,
  formatSize,
  truncateHead,
  type ExtensionAPI,
} from "@earendil-works/pi-coding-agent";
import { Type, type Static } from "typebox";
import { Value } from "typebox/value";
import { redactPayload, requestExa } from "./transport.ts";
import {
  OUTPUT_LIMITS,
  SEARCH_GUIDELINES,
  CONTENTS_GUIDELINES,
} from "./prompt.ts";

// Keep credentials out of source control. Existing Pi .env setups remain supported.
export function readApiKey(
  env = process.env,
  envPath = join(homedir(), ".pi", "agent", ".env"),
) {
  if (env.EXA_API_KEY?.trim()) return env.EXA_API_KEY.trim();
  let contents: string;
  try {
    contents = readFileSync(envPath, "utf8");
  } catch {
    return undefined;
  }
  for (const line of contents.split(/\r?\n/)) {
    const match = line.trim().match(/^(?:export\s+)?EXA_API_KEY\s*=\s*(.*)$/);
    if (!match) continue;
    const value = match[1].trim();
    if (value.startsWith('"') || value.startsWith("'")) {
      const end = value.indexOf(value[0], 1);
      return end > 0 ? value.slice(1, end).trim() || undefined : undefined;
    }
    return value.replace(/(?:^|\s+)#.*$/, "").trim() || undefined;
  }
  return undefined;
}

// Validate the fields we use, while retaining extra API fields (costs, notices, etc.).
const ExaResponse = Type.Object({
  results: Type.Array(
    Type.Object({
      url: Type.String(),
      id: Type.Optional(Type.String()),
      title: Type.Optional(Type.String()),
      text: Type.Optional(Type.String()),
      highlights: Type.Optional(Type.Array(Type.String())),
    }),
  ),
  statuses: Type.Optional(
    Type.Array(
      Type.Object({
        id: Type.String(),
        status: Type.String(),
        error: Type.Optional(
          Type.Object({ tag: Type.Optional(Type.String()) }),
        ),
      }),
    ),
  ),
  warnings: Type.Optional(Type.Unknown()),
});

/** Native fetch ensures cancellation and timeouts actually abort the HTTP request. */
export async function exaRequest(
  endpoint: "search" | "contents",
  body: Record<string, unknown>,
  signal?: AbortSignal,
  timeout = 60_000,
  apiKey = readApiKey(),
  request = requestExa,
) {
  if (signal?.aborted) throw new Error("Exa request cancelled");
  if (!apiKey)
    throw new Error(
      "Missing EXA_API_KEY in the environment or ~/.pi/agent/.env. Restart Pi from a shell that exports EXA_API_KEY.",
    );
  const timeoutSignal = AbortSignal.timeout(timeout);
  const requestSignal = signal
    ? AbortSignal.any([signal, timeoutSignal])
    : timeoutSignal;
  try {
    const payload = redactPayload(
      await request(endpoint, body, requestSignal, apiKey),
      apiKey,
    );
    if (!Value.Check(ExaResponse, payload))
      throw new Error("Exa returned an invalid response.");
    // Exa advises keeping notices in model context, but not request warnings.
    const { warnings: _warnings, ...result } = payload;
    const urls = redactPayload(body.urls, apiKey);
    return endpoint === "contents" && Array.isArray(urls)
      ? contentsOutcome(
          result,
          urls.filter((url): url is string => typeof url === "string"),
        )
      : result;
  } catch (error) {
    if (signal?.aborted) throw new Error("Exa request cancelled");
    if (timeoutSignal.aborted)
      throw new Error(`Exa ${endpoint} timed out after ${timeout}ms`);
    // Redact the key even if an underlying network error includes it.
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(message.replaceAll(apiKey, "[REDACTED]"));
  }
}

/** One bounded API batch, never a per-URL retry/fanout. Failures remain inspectable. */
export function contentsOutcome(
  result: Omit<Static<typeof ExaResponse>, "warnings">,
  urls: string[],
) {
  const statuses = urls.map((url) => {
    const status = result.statuses?.find((entry) => entry.id === url);
    const page = result.results.find(
      (entry) => entry.id === url || entry.url === url,
    );
    if (status && status.status !== "success") return status;
    if (page?.text?.trim()) return status ?? { id: url, status: "success" };
    return {
      id: url,
      status: "error",
      error: { tag: page ? "EMPTY_CONTENT" : "MISSING_RESULT" },
    };
  });
  return {
    ...result,
    results: result.results.filter((page) =>
      statuses.some(
        (status) =>
          (status.id === page.id || status.id === page.url) &&
          status.status === "success",
      ),
    ),
    statuses,
  };
}

export async function formatOutput(value: unknown, operation: string) {
  const output =
    typeof value === "string"
      ? value
      : (JSON.stringify(value, null, 2) ?? "null");
  const truncated = truncateHead(output, {
    maxBytes: DEFAULT_MAX_BYTES,
    maxLines: DEFAULT_MAX_LINES,
  });
  if (!truncated.truncated) return output;
  const directory = await mkdtemp(join(tmpdir(), "pi-exa-"));
  const path = join(directory, `${operation}.txt`);
  await writeFile(path, output, { encoding: "utf8", mode: 0o600 });
  return `${truncated.content}\n\n[Output truncated: ${truncated.outputLines} of ${truncated.totalLines} lines (${formatSize(truncated.outputBytes)} of ${formatSize(truncated.totalBytes)}). Full output saved to: ${path}]`;
}

const contentsParameters = {
  maxCharacters: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: 100_000,
      description: "Maximum extracted characters per page. Defaults to 20000.",
    }),
  ),
  maxAgeHours: Type.Optional(
    Type.Integer({
      minimum: -1,
      maximum: 720,
      description:
        "Maximum cache age in hours. 0 fetches fresh; -1 is cache-only. Omit for Exa's default caching.",
    }),
  ),
  timeout: Type.Optional(
    Type.Integer({
      minimum: 1,
      maximum: 120_000,
      description: "HTTP request timeout in milliseconds. Defaults to 60000.",
    }),
  ),
};

export default function exaTools(pi: ExtensionAPI) {
  pi.registerTool({
    name: "search",
    label: "Search Web (Exa)",
    description: `Search the web with Exa. Returns relevant URLs, titles, and highlights; optionally includes page text. Supports domain/date filters and news. ${OUTPUT_LIMITS}`,
    promptSnippet: "Search the web with Exa for current information.",
    promptGuidelines: SEARCH_GUIDELINES,
    parameters: Type.Object({
      query: Type.String({
        minLength: 1,
        description: "Describe the information or ideal page you want to find.",
      }),
      limit: Type.Optional(
        Type.Integer({
          minimum: 1,
          maximum: 100,
          description: "Maximum results. Defaults to 5.",
        }),
      ),
      type: Type.Optional(
        StringEnum([
          "auto",
          "fast",
          "instant",
          "deep-lite",
          "deep",
          "deep-reasoning",
        ] as const),
      ),
      category: Type.Optional(
        StringEnum([
          "news",
          "company",
          "publication",
          "personal site",
          "financial report",
          "people",
        ] as const),
      ),
      includeDomains: Type.Optional(
        Type.Array(Type.String(), {
          description:
            "Restrict to these domains or domain paths; prefer this to site: query operators.",
        }),
      ),
      excludeDomains: Type.Optional(
        Type.Array(Type.String(), {
          description: "Exclude these domains or domain paths.",
        }),
      ),
      startPublishedDate: Type.Optional(
        Type.String({
          description: "Only pages published after this ISO 8601 date-time.",
        }),
      ),
      endPublishedDate: Type.Optional(
        Type.String({
          description: "Only pages published before this ISO 8601 date-time.",
        }),
      ),
      scrapeResults: Type.Optional(
        Type.Boolean({
          description:
            "Include page text as well as highlights. Defaults to false.",
        }),
      ),
      ...contentsParameters,
    }),
    async execute(_id, params, signal, onUpdate) {
      onUpdate?.({
        content: [{ type: "text", text: "Searching Exa..." }],
        details: undefined,
      });
      const result = await exaRequest(
        "search",
        {
          query: params.query,
          numResults: params.limit ?? 5,
          type: params.type ?? "auto",
          category: params.category,
          includeDomains: params.includeDomains,
          excludeDomains: params.excludeDomains,
          startPublishedDate: params.startPublishedDate,
          endPublishedDate: params.endPublishedDate,
          contents: {
            highlights: true,
            ...(params.scrapeResults
              ? { text: { maxCharacters: params.maxCharacters ?? 20_000 } }
              : {}),
            maxAgeHours: params.maxAgeHours,
          },
        },
        signal,
        params.timeout ?? 60_000,
      );
      return {
        content: [{ type: "text", text: await formatOutput(result, "search") }],
        details: result,
      };
    },
  });

  pi.registerTool({
    name: "scrape",
    label: "Read Page (Exa)",
    description: `Fetch one known URL as clean page text using Exa Contents. Not a browser: no custom JavaScript wait or screenshot support. ${OUTPUT_LIMITS}`,
    promptSnippet: "Read one known URL with Exa Contents.",
    promptGuidelines: CONTENTS_GUIDELINES,
    parameters: Type.Object({
      url: Type.String({ minLength: 1, description: "The URL to read." }),
      includeMetadata: Type.Optional(
        Type.Boolean({
          description:
            "Append response metadata to page text. Defaults to false; metadata is always in tool details.",
        }),
      ),
      ...contentsParameters,
    }),
    async execute(_id, params, signal, onUpdate) {
      onUpdate?.({
        content: [{ type: "text", text: "Reading page with Exa..." }],
        details: undefined,
      });
      const result = await exaRequest(
        "contents",
        {
          urls: [params.url],
          text: { maxCharacters: params.maxCharacters ?? 20_000 },
          maxAgeHours: params.maxAgeHours,
        },
        signal,
        params.timeout ?? 60_000,
      );
      const page = result.results[0];
      if (!page?.text?.trim()) {
        const failure = result.statuses?.find(
          (status) => status.status !== "success",
        );
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Exa returned no page text${failure?.error?.tag ? ` (${failure.error.tag})` : ""}.`,
            },
          ],
          details: result,
        };
      }
      const output = params.includeMetadata
        ? `${page.text}\n\nMetadata:\n${JSON.stringify(result, (key, value: unknown) => (key === "text" ? undefined : value), 2)}`
        : page.text;
      return {
        content: [{ type: "text", text: await formatOutput(output, "scrape") }],
        details: result,
      };
    },
  });

  pi.registerTool({
    name: "get_contents",
    label: "Read Pages (Exa)",
    description: `Read a batch of known URLs with Exa Contents. Returns page text and per-URL statuses, including partial failures. This is not a full-site crawler; use search with includeDomains to discover pages first. ${OUTPUT_LIMITS}`,
    promptSnippet: "Read multiple known URLs using Exa Contents.",
    promptGuidelines: CONTENTS_GUIDELINES,
    parameters: Type.Object({
      urls: Type.Array(Type.String({ minLength: 1 }), {
        minItems: 1,
        maxItems: 100,
        description:
          "URLs to read, up to 100. Keep batches focused to control costs.",
      }),
      ...contentsParameters,
    }),
    async execute(_id, params, signal, onUpdate) {
      onUpdate?.({
        content: [
          {
            type: "text",
            text: `Reading ${params.urls.length} pages with Exa`,
          },
        ],
        details: undefined,
      });
      const result = await exaRequest(
        "contents",
        {
          urls: params.urls,
          text: { maxCharacters: params.maxCharacters ?? 20_000 },
          maxAgeHours: params.maxAgeHours,
        },
        signal,
        params.timeout ?? 60_000,
      );
      return {
        isError: result.results.length === 0,
        content: [
          { type: "text", text: await formatOutput(result, "contents") },
        ],
        details: result,
      };
    },
  });
}

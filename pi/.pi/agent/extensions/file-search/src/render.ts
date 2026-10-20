interface SearchResult {
  content: { type: string; text?: string }[];
  details?: unknown;
}

interface SearchTheme {
  fg(
    color: "error" | "warning" | "dim" | "muted" | "success",
    text: string,
  ): string;
}

const PREVIEW_LINES = 20;

/** isError comes from renderResult's fourth argument, not its options/result. */
export function renderSearchResult(
  tool: "fd" | "rg",
  result: SearchResult,
  options: { expanded: boolean; isPartial: boolean },
  theme: SearchTheme,
  context: { isError: boolean },
) {
  const content = result.content
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n");
  // Errors/cancellations must win over even otherwise valid count metadata.
  if (context.isError) return theme.fg("error", content || "Search failed.");
  if (options.isPartial) {
    return (
      theme.fg("warning", "Searching...") +
      (content ? `\n${theme.fg("dim", content)}` : "")
    );
  }
  const details = result.details;
  const count =
    typeof details === "object" && details !== null
      ? tool === "fd"
        ? "matchCount" in details
          ? details.matchCount
          : undefined
        : "outputLines" in details
          ? details.outputLines
          : undefined
      : undefined;
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) {
    // Old sessions and host-generated failures may omit details or use {}.
    return theme.fg("dim", content || "No search output available.");
  }
  if (count === 0)
    return theme.fg(
      "dim",
      tool === "fd" ? "No files found" : "No matches found",
    );
  let text = theme.fg(
    "success",
    tool === "fd"
      ? `${count} ${count === 1 ? "entry" : "entries"}`
      : `${count} output ${count === 1 ? "line" : "lines"}`,
  );
  if (typeof details === "object" && details !== null) {
    if ("truncated" in details && details.truncated === true)
      text += theme.fg("warning", " (truncated)");
    if (options.expanded) {
      const lines = content ? content.split("\n") : [];
      for (const line of lines.slice(0, PREVIEW_LINES))
        text += `\n${theme.fg("dim", line)}`;
      if (lines.length > PREVIEW_LINES)
        text += `\n${theme.fg("muted", `... ${lines.length - PREVIEW_LINES} more lines`)}`;
      if (
        "fullOutputPath" in details &&
        typeof details.fullOutputPath === "string"
      )
        text += `\n${theme.fg("dim", `Full output: ${details.fullOutputPath}`)}`;
    }
  }
  return text;
}

import type {
  MessageEndEvent,
  ToolExecutionEndEvent,
  ToolExecutionStartEvent,
} from "@earendil-works/pi-coding-agent";

export const CANARY =
  "CANARY_SECRET_/Users/secret-user/private/.env_https://account.invalid/token";
export const poison = {
  prompt: CANARY,
  command: CANARY,
  arguments: { token: CANARY },
  cwd: CANARY,
  path: CANARY,
  filePath: CANARY,
  fullOutputPath: CANARY,
  sessionFilePath: CANARY,
  title: CANARY,
  name: CANARY,
  account: CANARY,
  user: CANARY,
  credentials: CANARY,
  apiKey: CANARY,
  headers: { Authorization: CANARY },
  error: CANARY,
  errorText: CANARY,
  output: CANARY,
  stdout: CANARY,
  stderr: CANARY,
  content: [{ type: "text", text: CANARY }],
};
export function toolStart(
  id: string,
  toolName = "read",
  parentToolCallId?: string,
) {
  return {
    type: "tool_execution_start",
    toolCallId: id,
    toolName,
    args: poison,
    parentToolCallId,
  } satisfies ToolExecutionStartEvent;
}
export function toolEnd(
  id: string,
  toolName = "read",
  details: unknown = poison,
  parentToolCallId?: string,
) {
  return {
    type: "tool_execution_end",
    toolCallId: id,
    toolName,
    result: { ...poison, details },
    isError: false,
    durationMs: 12,
    parentToolCallId,
  } satisfies ToolExecutionEndEvent;
}
export function assistant() {
  return {
    type: "message_end",
    message: {
      role: "assistant",
      content: [
        { type: "text", text: CANARY, textSignature: CANARY },
        { type: "thinking", thinking: CANARY, thinkingSignature: CANARY },
        {
          type: "toolCall",
          id: CANARY,
          name: CANARY,
          arguments: { command: CANARY },
          thoughtSignature: CANARY,
          namespace: CANARY,
        },
      ],
      api: CANARY,
      provider: "openai-codex-work",
      model: "gpt-5.4",
      responseModel: CANARY,
      responseId: CANARY,
      errorMessage: CANARY,
      rawStopReason: CANARY,
      providerThinkingLevel: CANARY,
      deferred: {
        provider: CANARY,
        modelId: CANARY,
        api: CANARY,
        id: CANARY,
        data: poison,
      },
      diagnostics: [
        {
          type: CANARY,
          timestamp: 1,
          error: { message: CANARY, code: CANARY, stack: CANARY },
          details: poison,
        },
      ],
      usage: {
        input: 10,
        output: 20,
        cacheRead: 30,
        cacheWrite: 40,
        reasoning: 5,
        totalTokens: 100,
        cost: {
          input: 123,
          output: 234,
          cacheRead: 345,
          cacheWrite: 456,
          total: 1158,
        },
      },
      stopReason: "aborted",
      timestamp: 1,
      durationMs: 55,
    },
  } satisfies MessageEndEvent;
}

import assert from "node:assert/strict";
import test from "node:test";
import { homedir } from "node:os";
import { stripVTControlCharacters } from "node:util";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { visibleWidth } from "@earendil-works/pi-tui";
import uiCustomization, { footerColumns } from "./index.ts";
import {
  emptyGitInfoState,
  emptyModelInfoState,
  GIT_INFO_CHANNEL,
  MODEL_INFO_CHANNEL,
} from "../shared/dashboard-state.ts";

test("footer aligns location left, account at center, metrics right", () => {
  const account = "Codex account: personal";
  const usage = "26%/500k · $1.19 · 102 tok/s";
  const line = footerColumns("~/jew", account, usage, 120);
  assert.ok(line.startsWith("~/jew"));
  assert.equal(line.indexOf(account), Math.floor((120 - account.length) / 2));
  assert.ok(line.endsWith(usage));
  assert.equal(visibleWidth(line), 120);
});

test("footer fits narrow widths, ANSI styling, hyperlinks, and wide paths", () => {
  const left =
    "\x1b[37m~/项目/👩‍💻/long-directory\x1b[0m · \x1b]8;;https://example.com/pr/1\x07PR #1\x1b]8;;\x07";
  const usage = "\x1b[90m26%/500k · $1.19 · 102 tok/s\x1b[0m";
  for (const middle of [
    "",
    "Codex account: personal",
    "Codex: paused; checkpoint/continue after reset",
  ]) {
    for (let width = 0; width <= 240; width++) {
      const line = footerColumns(left, middle, usage, width);
      assert.ok(visibleWidth(line) <= width, `overflow at width ${width}`);
      assert.doesNotMatch(line, /[\r\n]/);
    }
  }
});

// Partial host surface: no terminal, providers, subprocesses, or session reads.
function footerHarness() {
  type FooterFactory = NonNullable<
    Parameters<ExtensionContext["ui"]["setFooter"]>[0]
  >;
  let footer: ReturnType<FooterFactory> | undefined;
  const handlers = new Map<
    string,
    (event: object, ctx: ExtensionContext) => unknown
  >();
  const bus = new Map<string, (value: unknown) => void>();
  const statuses = new Map([["codex-account", "Codex account: personal"]]);
  let renders = 0;
  const pi = {
    on(
      name: string,
      handler: (event: object, ctx: ExtensionContext) => unknown,
    ) {
      handlers.set(name, handler);
    },
    events: {
      on(name: string, handler: (value: unknown) => void) {
        bus.set(name, handler);
        return () => bus.delete(name);
      },
      emit(name: string, value: unknown) {
        bus.get(name)?.(value);
      },
    },
  } as unknown as ExtensionAPI;
  const ctx = {
    mode: "tui",
    cwd: `${homedir()}/jew`,
    ui: {
      setHeader() {},
      setTitle() {},
      setFooter(factory: FooterFactory | undefined) {
        footer = factory?.(
          {
            requestRender: () => {
              renders++;
            },
          } as Parameters<FooterFactory>[0],
          {
            fg: (_color: string, text: string) => text,
          } as Parameters<FooterFactory>[1],
          {
            getExtensionStatuses: () => statuses,
            getGitBranch: () => null,
            getAvailableProviderCount: () => 1,
            onBranchChange: () => () => {},
          },
        );
      },
    },
  } as unknown as ExtensionContext;
  uiCustomization(pi);
  return {
    statuses,
    emit: (name: string, value: unknown) => pi.events.emit(name, value),
    event: (name: string, mode: ExtensionContext["mode"] = "tui") =>
      handlers.get(name)?.({}, { ...ctx, mode }),
    render(width: number) {
      assert.ok(footer, "footer must be installed");
      return footer.render(width);
    },
    installed: () => Boolean(footer),
    renders: () => renders,
  };
}

test("installed footer has one row and no duplicate model/provider/thinking", () => {
  const h = footerHarness();
  h.event("session_start");
  h.emit(MODEL_INFO_CHANNEL, {
    ...emptyModelInfoState(),
    provider: "openai-codex",
    modelId: "gpt-6.1-sol",
    thinking: "high",
    contextPercent: 26,
    contextWindow: 500_000,
    cost: 1.19,
    tokensPerSecond: 102,
  });
  const lines = h.render(120);
  assert.equal(lines.length, 1);
  assert.equal(
    lines[0],
    footerColumns(
      "~/jew",
      "Codex account: personal",
      "26%/500k · $1.19 · 102 tok/s",
      120,
    ),
  );
  assert.doesNotMatch(lines[0]!, /openai-codex|gpt-6\.1-sol|high/);
  assert.ok(h.renders() > 0);

  h.statuses.set("codex-account", "Codex account: work");
  assert.match(h.render(120)[0]!, /Codex account: work/);
  h.statuses.delete("codex-account");
  assert.doesNotMatch(h.render(120)[0]!, /Codex/);
  h.event("session_shutdown");
  assert.equal(h.installed(), false);
});

test("git, job statuses, and multiline notices stay inline across resize", () => {
  const h = footerHarness();
  h.event("session_start");
  h.emit(GIT_INFO_CHANNEL, {
    ...emptyGitInfoState(),
    isRepository: true,
    branch: "main",
    changedFiles: 2,
  });
  h.statuses.set("subagents", "subagents: 2 running\n1 done");
  h.statuses.set(
    "codex-account",
    "Codex: paused; checkpoint/continue after reset",
  );
  const wide = stripVTControlCharacters(h.render(200)[0]!);
  assert.match(
    wide,
    /^~\/jew · main · 2 files changed · subagents: 2 running · 1 done/,
  );
  assert.match(wide, /Codex: paused; checkpoint\/continue after reset/);
  assert.ok(wide.endsWith("?%/? · $0.00 · — tok/s"));
  for (const width of [0, 1, 4, 20, 40, 60, 80, 120, 200]) {
    const lines = h.render(width);
    assert.equal(lines.length, 1);
    assert.ok(visibleWidth(lines[0]!) <= width);
    assert.doesNotMatch(lines[0]!, /[\r\n]/);
  }
  h.event("session_shutdown");
});

for (const mode of ["print", "json", "rpc"] as const) {
  test(`footer does not install in ${mode} mode`, () => {
    const h = footerHarness();
    h.event("session_start", mode);
    assert.equal(h.installed(), false);
    h.event("session_shutdown", mode);
  });
}

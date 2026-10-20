import assert from "node:assert/strict";
import test from "node:test";
import { Deferred, Effect, Fiber, Layer, ManagedRuntime } from "effect";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import gitInfo from "./index.ts";
import { CommandRunner } from "./src/process.ts";
import { REFRESH_CHANNEL } from "../shared/dashboard-state.ts";
import { makeRefreshCoordinator } from "./src/refresh-coordinator.ts";

test("an explicit refresh waits for an active background refresh", async () => {
  const coordinator = makeRefreshCoordinator();
  let state = 0;

  const result = await Effect.runPromise(
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const release = yield* Deferred.make<void>();
      const background = yield* Effect.forkChild(
        coordinator.run(
          Effect.gen(function* () {
            yield* Deferred.succeed(started, undefined);
            yield* Deferred.await(release);
            state = 1;
          }),
        ),
      );

      yield* Deferred.await(started);
      yield* coordinator.runIfIdle(
        Effect.sync(() => {
          state = 99;
        }),
      );

      const forced = yield* Effect.forkChild(
        coordinator.run(
          Effect.sync(() => {
            state += 1;
            return state;
          }),
        ),
      );

      yield* Deferred.succeed(release, undefined);
      yield* Fiber.join(background);
      return yield* Fiber.join(forced);
    }),
  );

  assert.equal(result, 2);
  assert.equal(state, 2);
});

// Intentionally partial host fixture; only the exercised registration surface is
// implemented. No subprocesses, github calls or actual terminal are used.
function dashboardHarness(repository = false) {
  const handlers = new Map<
    string,
    (event: object, ctx: ExtensionContext) => unknown
  >();
  const commands = new Map<
    string,
    { handler: (args: string, ctx: ExtensionContext) => Promise<void> }
  >();
  const bus = new Map<string, () => void>();
  let calls = 0;
  let runtimes = 0;
  const published: unknown[] = [];
  let onPublish: ((value: unknown) => void) | undefined;
  const pi = {
    on: (
      name: string,
      handler: (event: object, ctx: ExtensionContext) => unknown,
    ) => {
      handlers.set(name, handler);
    },
    registerCommand: (
      name: string,
      command: {
        handler: (args: string, ctx: ExtensionContext) => Promise<void>;
      },
    ) => {
      commands.set(name, command);
    },
    events: {
      on: (name: string, handler: () => void) => {
        bus.set(name, handler);
      },
      emit: (_channel: string, value: unknown) => {
        published.push(value);
        onPublish?.(value);
        onPublish = undefined;
      },
    },
  } as unknown as ExtensionAPI;
  gitInfo(pi, () => {
    runtimes++;
    return ManagedRuntime.make(
      Layer.succeed(
        CommandRunner,
        CommandRunner.of({
          run: (command, args) =>
            Effect.sync(() => {
              calls++;
              if (!repository)
                return { code: 1, stdout: "", stderr: "not a repo" };
              const stdout =
                command === "gh"
                  ? JSON.stringify({
                      number: 123,
                      url: "https://example.com/pr/123",
                      state: "OPEN",
                      isDraft: false,
                    })
                  : args.includes("--is-inside-work-tree")
                    ? "true"
                    : args.includes("--show-current")
                      ? "main"
                      : args.includes("--short")
                        ? "abc123"
                        : " M file.ts\n?? new.ts\n";
              return { code: 0, stdout, stderr: "" };
            }),
        }),
      ),
    );
  });
  const ctx = (mode: ExtensionContext["mode"]) =>
    ({
      mode,
      cwd: "/synthetic",
      ui: { notify: () => {} },
    }) as unknown as ExtensionContext;
  return {
    ctx,
    bus,
    commands,
    published,
    nextPublish: () =>
      new Promise<unknown>((resolve) => {
        onPublish = resolve;
      }),
    event: (name: string, context: ExtensionContext) =>
      handlers.get(name)?.({}, context),
    counts: () => ({ calls, runtimes }),
  };
}

for (const mode of ["print", "json", "rpc"] as const) {
  test(`git dashboard does no automatic work in ${mode}, explicit /pr still works`, async () => {
    const h = dashboardHarness();
    const ctx = h.ctx(mode);
    await h.event("session_start", ctx);
    await h.event("input", ctx);
    await h.event("tool_execution_end", ctx);
    h.bus.get(REFRESH_CHANNEL)?.();
    assert.deepEqual(h.counts(), { calls: 0, runtimes: 0 });
    await h.commands.get("pr")?.handler("", ctx);
    assert.deepEqual(h.counts(), { calls: 1, runtimes: 1 });
    h.bus.get(REFRESH_CHANNEL)?.();
    await h.event("tool_execution_end", ctx);
    assert.equal(h.counts().calls, 1);
    await h.event("session_shutdown", ctx);
    await h.event("session_shutdown", ctx);
  });
}

test("TUI publishes branch/status/PR, caches automatic PR lookups, and preserves explicit refresh", async () => {
  const h = dashboardHarness(true);
  const tui = h.ctx("tui");
  try {
    await h.event("session_start", tui);
    assert.deepEqual(h.counts(), { calls: 5, runtimes: 1 });
    assert.deepEqual(h.published.at(-1), {
      isRepository: true,
      branch: "main",
      changedFiles: 2,
      pullRequest: {
        number: 123,
        url: "https://example.com/pr/123",
        isDraft: false,
      },
    });
    const refreshed = h.nextPublish();
    await h.event("input", tui);
    await refreshed;
    assert.equal(
      h.counts().calls,
      9,
      "automatic refresh reuses branch PR cache",
    );
    await h.commands.get("pr")?.handler("", tui);
    assert.equal(h.counts().calls, 14, "explicit /pr forces a new PR lookup");
  } finally {
    await h.event("session_shutdown", tui);
  }
});

test("TUI startup refresh survives; session replacement and shutdown stop automatic work", async () => {
  const h = dashboardHarness();
  const tui = h.ctx("tui");
  await h.event("session_start", tui);
  assert.deepEqual(h.counts(), { calls: 1, runtimes: 1 });
  h.bus.get(REFRESH_CHANNEL)?.();
  // Let the forked refresh complete deterministically via the explicit queue.
  await h.commands.get("pr")?.handler("", tui);
  assert.ok(h.counts().calls >= 2);
  await h.event("session_start", h.ctx("print"));
  const before = h.counts();
  h.bus.get(REFRESH_CHANNEL)?.();
  await h.event("input", h.ctx("print"));
  assert.deepEqual(h.counts(), before);
  await h.event("session_shutdown", tui);
  await h.event("session_shutdown", tui);
  h.bus.get(REFRESH_CHANNEL)?.();
  assert.deepEqual(h.counts(), before);
});

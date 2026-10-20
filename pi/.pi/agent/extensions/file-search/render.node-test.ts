import assert from "node:assert/strict";
import test from "node:test";
import { renderSearchResult } from "./src/render.ts";

for (const tool of ["fd", "rg"] as const) {
  for (const expanded of [false, true]) {
    test(`${tool} renderer expanded=${expanded}`, () => {
      const theme = {
        fg: (color: string, text: string) => `<${color}>${text}</${color}>`,
      };
      const options = { expanded, isPartial: false };
      const count = tool === "fd" ? { matchCount: 2 } : { outputLines: 2 };
      const zero = tool === "fd" ? { matchCount: 0 } : { outputLines: 0 };
      for (const details of [undefined, {}, count, zero]) {
        for (const text of ["invalid pattern", "search was cancelled."]) {
          const result = { content: [{ type: "text", text }], details };
          assert.equal(
            renderSearchResult(tool, result, options, theme, { isError: true }),
            `<error>${text}</error>`,
          );
          assert.equal(
            renderSearchResult(
              tool,
              result,
              { ...options, isPartial: true },
              theme,
              { isError: true },
            ),
            `<error>${text}</error>`,
          );
        }
      }
      for (const details of [
        undefined,
        {},
        { matchCount: NaN, outputLines: -1 },
      ]) {
        const rendered = renderSearchResult(
          tool,
          { content: [{ type: "text", text: "original diagnostic" }], details },
          options,
          theme,
          { isError: false },
        );
        assert.match(rendered, /original diagnostic/);
        assert.doesNotMatch(rendered, /undefined|No matches/);
      }
      assert.match(
        renderSearchResult(
          tool,
          { content: [], details: zero },
          options,
          theme,
          { isError: false },
        ),
        /<dim>No (files|matches) found/,
      );
      const partial = renderSearchResult(
        tool,
        { content: [{ type: "text", text: "partial hit" }], details: {} },
        { expanded, isPartial: true },
        theme,
        { isError: false },
      );
      assert.match(partial, /Searching\.\.\.[\s\S]*partial hit/);
      const success = renderSearchResult(
        tool,
        {
          content: [{ type: "text", text: "hit1\nhit2" }],
          details: { ...count, truncated: true, fullOutputPath: "/tmp/output" },
        },
        options,
        theme,
        { isError: false },
      );
      assert.match(success, /<success>2/);
      assert.match(success, /\(truncated\)/);
      assert.equal(success.includes("hit1"), expanded);
      assert.equal(success.includes("Full output: /tmp/output"), expanded);
      const long = renderSearchResult(
        tool,
        {
          content: [{ type: "text", text: "line\n".repeat(25) }],
          details: count,
        },
        options,
        theme,
        { isError: false },
      );
      assert.equal(long.includes("more lines"), expanded);
      assert.doesNotMatch(
        renderSearchResult(tool, { content: [] }, options, theme, {
          isError: false,
        }),
        /No matches|undefined/,
      );
    });
  }
}

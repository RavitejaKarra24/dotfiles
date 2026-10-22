import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runGroups } from "./test-unit.mjs";

test("later groups run after a test failure or failed spawn", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "pi-test-groups-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "ran");
  const success = [
    process.execPath,
    "-e",
    "require('node:fs').appendFileSync(process.argv[1], 'ran\\n')",
    file,
  ];
  assert.equal(
    runGroups(
      [
        [process.execPath, "-e", "process.exitCode = 1"],
        [join(directory, "missing-command")],
        success,
      ],
      { stdio: "pipe" },
    ),
    1,
  );
  assert.equal(readFileSync(file, "utf8"), "ran\n");
  assert.equal(runGroups([success], { stdio: "pipe" }), 0);
});

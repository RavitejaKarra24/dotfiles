import { spawnSync } from "node:child_process";
import { globSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Never hide later test groups behind an earlier failure.
export function runGroups(groups, options = {}) {
  let failed = false;
  for (const [command, ...args] of groups) {
    const result = spawnSync(command, args, { stdio: "inherit", ...options });
    if (result.error || result.status !== 0) failed = true;
  }
  return failed ? 1 : 0;
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const npm = process.env.npm_execpath;
  if (!npm) throw new Error("Run through npm run test:unit");
  // Resolve relative to the saved source, even when npm starts at a Stow link.
  const cwd = fileURLToPath(new URL("../.pi/agent/", import.meta.url));
  const files = (pattern) => {
    const matches = globSync(pattern, { cwd }).map((path) =>
      resolve(cwd, path),
    );
    if (matches.length === 0) throw new Error(`No tests found for ${pattern}`);
    return matches;
  };
  process.exitCode = runGroups(
    [
      [process.execPath, "--test", ...files("../../scripts/*.test.mjs")],
      [
        process.execPath,
        "--test",
        "--experimental-strip-types",
        ...files("extensions/*/*.test.ts"),
      ],
      [process.execPath, npm, "--workspace", "file-search", "test"],
    ],
    { cwd },
  );
}

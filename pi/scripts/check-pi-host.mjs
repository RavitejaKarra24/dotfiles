#!/usr/bin/env node
/** Offline checks only: no CLI bootstrap, provider/auth discovery, MCP, or installs. */
import { readFile, mkdtemp, writeFile, rm, realpath } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

export async function resolveHost(
  agentDirectory = process.env.PI_CODING_AGENT_DIR ||
    join(homedir(), ".pi", "agent"),
  explicitRoot = process.env.PI_TEST_HOST,
) {
  // Follow the same version pointer as the managed launcher, not an old release.
  const version = explicitRoot
    ? undefined
    : (
        await readFile(
          join(agentDirectory, "install", "current-version"),
          "utf8",
        )
      ).trim();
  if (
    version !== undefined &&
    (!/^[\w.+-]+$/.test(version) || version === "." || version === "..")
  )
    throw new Error("Invalid managed Pi version pointer");
  const root = await realpath(
    explicitRoot ||
      join(
        agentDirectory,
        "install",
        "releases",
        version,
        "node_modules",
        "@earendil-works",
        "pi-coding-agent",
      ),
  );
  const manifest = JSON.parse(
    await readFile(join(root, "package.json"), "utf8"),
  );
  if (
    manifest.name !== "@earendil-works/pi-coding-agent" ||
    typeof manifest.version !== "string" ||
    (version !== undefined && manifest.version !== version)
  ) {
    throw new Error(
      "Expected a Pi coding-agent host matching the managed version pointer.",
    );
  }
  return {
    root,
    version: manifest.version,
    agentDirectory,
    modules: resolve(root, "../.."),
  };
}

export function hostModule(host, relativePath) {
  if (
    !relativePath.startsWith("dist/") ||
    relativePath.split("/").includes("..")
  )
    throw new Error("Invalid host module path");
  return pathToFileURL(join(host.root, relativePath)).href;
}

export function runOffline(command, args, options = {}) {
  const result = spawnSync(command, args, {
    stdio: "inherit",
    timeout: 120_000,
    ...options,
  });
  if (result.error || result.status !== 0)
    throw new Error("Offline host check failed");
}

export async function checkRecorder(
  host,
  recorder = join(host.agentDirectory, "extensions", "performance-recorder"),
) {
  const work = await mkdtemp(join(tmpdir(), "pi-recorder-host-"));
  try {
    const output = join(work, "compiled");
    const paths = {};
    for (const name of [
      "pi-coding-agent",
      "pi-agent-core",
      "pi-ai",
      "pi-tui",
    ]) {
      paths[`@earendil-works/${name}`] = [
        join(host.modules, "@earendil-works", name, "dist", "index.d.ts"),
      ];
    }
    const config = {
      compilerOptions: {
        strict: true,
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "Bundler",
        noEmitOnError: true,
        skipLibCheck: true,
        noUnusedLocals: true,
        noUnusedParameters: true,
        rootDir: recorder,
        outDir: output,
        types: ["node"],
        typeRoots: [join(host.agentDirectory, "node_modules", "@types")],
        paths,
      },
      include: [join(recorder, "**", "*.ts")],
    };
    const configPath = join(work, "tsconfig.json");
    await writeFile(configPath, JSON.stringify(config, null, 2));
    console.log(
      `Type-checking recorder against installed Pi ${host.version} declarations (external declaration checks skipped).`,
    );
    runOffline(process.execPath, [
      join(host.agentDirectory, "node_modules", "typescript", "bin", "tsc"),
      "--project",
      configPath,
    ]);
    await writeFile(join(output, "package.json"), '{"type":"module"}\n');
    console.log(
      "Running offline privacy/storage/lifecycle fixtures through the installed host loader and ExtensionRunner.",
    );
    runOffline(
      process.execPath,
      ["--test", join(recorder, "tests", "recorder.test.mjs")],
      {
        env: {
          ...process.env,
          PI_RECORDER_TEST_BUILD: output,
          PI_RECORDER_TEST_HOST: host.root,
        },
      },
    );
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

const isMain =
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    if (process.argv.length > 2)
      throw new Error("Usage: node pi/scripts/check-pi-host.mjs");
    await checkRecorder(
      await resolveHost(),
      fileURLToPath(
        new URL(
          "../.pi/agent/extensions/performance-recorder/",
          import.meta.url,
        ),
      ),
    );
    console.log(
      "Installed-host recorder checks passed; no packages/settings changed.",
    );
  } catch {
    // No raw exception can accidentally print metadata or credentials.
    console.error(
      "Pi host checks failed. Review the bounded compiler/test diagnostics above.",
    );
    process.exitCode = 1;
  }
}

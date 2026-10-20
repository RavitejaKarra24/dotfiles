#!/usr/bin/env node

import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import puppeteer from "puppeteer-core";

const args = new Set(process.argv.slice(2));
const useProfile = args.has("--profile");
const allowCopy = args.has("--allow-profile-copy");
const connectExisting = args.has("--connect-existing");
const knownArgs = new Set([
  "--profile",
  "--allow-profile-copy",
  "--connect-existing",
  "--help",
]);

if (args.has("--help") || [...args].some((arg) => !knownArgs.has(arg))) {
  console.log(
    "Usage: browser-start.js [--profile --allow-profile-copy | --connect-existing]",
  );
  console.log(
    "Default: create a new isolated profile (macOS Google Chrome only).",
  );
  console.log(
    "--profile --allow-profile-copy: copy default Chrome authentication after informed permission.",
  );
  console.log(
    "--connect-existing: attach to an existing :9222 browser only after permission.",
  );
  process.exit(args.has("--help") ? 0 : 1);
}

if (useProfile !== allowCopy || (connectExisting && useProfile)) {
  console.error(
    "Profile copying requires both --profile and --allow-profile-copy, with informed user permission; it cannot attach to an existing browser.",
  );
  process.exit(1);
}

const chromePath =
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
if (process.platform !== "darwin" || !existsSync(chromePath)) {
  console.error(
    "This launcher requires macOS Google Chrome at its standard application path. No browser was installed.",
  );
  process.exit(1);
}

// Check if already running on :9222
try {
  const browser = await puppeteer.connect({
    browserURL: "http://localhost:9222",
    defaultViewport: null,
  });
  await browser.disconnect();
  if (!connectExisting) {
    console.error(
      "A browser is already on :9222. Refusing implicit reuse; obtain permission before --connect-existing.",
    );
    process.exit(1);
  }
  console.log("✓ Connected to the approved existing Chrome on :9222");
  process.exit(0);
} catch {}

if (connectExisting) {
  console.error("No browser available on :9222; nothing launched.");
  process.exit(1);
}

// Each launch gets a new directory: never reuse an old authenticated cache by default.
const cacheRoot = join(homedir(), ".cache", "browser-tools");
mkdirSync(cacheRoot, { recursive: true, mode: 0o700 });
const SCRAPING_DIR = mkdtempSync(
  join(cacheRoot, useProfile ? "authenticated-" : "fresh-"),
);

if (useProfile) {
  console.log("Copying the explicitly approved default Chrome profile...");
  try {
    execFileSync(
      "rsync",
      [
        "-a",
        "--exclude=SingletonLock",
        "--exclude=SingletonSocket",
        "--exclude=SingletonCookie",
        "--exclude=*/Sessions/*",
        "--exclude=*/Current Session",
        "--exclude=*/Current Tabs",
        "--exclude=*/Last Session",
        "--exclude=*/Last Tabs",
        `${join(homedir(), "Library", "Application Support", "Google", "Chrome")}/`,
        `${SCRAPING_DIR}/`,
      ],
      { stdio: "ignore" },
    );
  } catch {
    console.error(
      "Profile copy failed. A partial sensitive copy may remain in the launch directory; review cleanup before retrying.",
    );
    process.exit(1);
  }
}
console.log(
  `Profile directory (retained until approved cleanup): ${SCRAPING_DIR}`,
);

// Start Chrome with flags to force new instance
spawn(
  chromePath,
  [
    "--remote-debugging-port=9222",
    `--user-data-dir=${SCRAPING_DIR}`,
    "--no-first-run",
    "--no-default-browser-check",
  ],
  { detached: true, stdio: "ignore" },
).unref();

// Wait for Chrome to be ready
let connected = false;
for (let i = 0; i < 30; i++) {
  try {
    const browser = await puppeteer.connect({
      browserURL: "http://localhost:9222",
      defaultViewport: null,
    });
    await browser.disconnect();
    connected = true;
    break;
  } catch {
    await new Promise((r) => setTimeout(r, 500));
  }
}

if (!connected) {
  console.error("✗ Failed to connect to Chrome");
  process.exit(1);
}

console.log(
  `✓ Chrome started on :9222${useProfile ? " with your profile" : ""}`,
);

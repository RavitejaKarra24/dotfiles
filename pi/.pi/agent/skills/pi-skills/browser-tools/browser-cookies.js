#!/usr/bin/env node

import puppeteer from "puppeteer-core";
import { cookieMetadata } from "./cookie-metadata.js";

const b = await Promise.race([
  puppeteer.connect({
    browserURL: "http://localhost:9222",
    defaultViewport: null,
  }),
  new Promise((_, reject) =>
    setTimeout(() => reject(new Error("timeout")), 5000),
  ),
]).catch(() => {
  console.error(
    "✗ Could not connect to browser (details suppressed to avoid sensitive output).",
  );
  console.error("  Run: browser-start.js");
  process.exit(1);
});

const p = (await b.pages()).at(-1);

if (!p) {
  console.error("✗ No active tab found");
  process.exit(1);
}

try {
  const metadata = cookieMetadata(await p.cookies());
  console.log(
    JSON.stringify({ count: metadata.length, cookies: metadata }, null, 2),
  );
} catch {
  console.error(
    "✗ Could not read cookie metadata (sensitive details suppressed).",
  );
  process.exitCode = 1;
} finally {
  await b.disconnect();
}

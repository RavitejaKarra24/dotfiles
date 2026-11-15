// Test-only preload. Never imported by the production bridge.
import assert from "node:assert/strict";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import { join, resolve } from "node:path";

const home = resolve(process.env.HOME);
const events = join(home, "events.jsonl");
const record = (event, mode = "") =>
  fs.appendFileSync(events, `${JSON.stringify({ event, mode })}\n`);

// Fail before reading any real .env/account/session material, even if a future
// SDK import accidentally tries. Do not include file contents/paths in errors.
function guard(path) {
  const name = String(path);
  const sensitive =
    /(?:^|[/\\])(?:\.env(?:\.[^/\\]+)?|auth\.json|accounts?\.json|credentials?\.json|sessions?)(?:$|[/\\])/i.test(
      name,
    );
  if (sensitive && !resolve(name).startsWith(`${home}/`)) {
    record("forbidden-read");
    throw new Error("Offline fixture blocked a sensitive file read");
  }
}
const readFileSync = fs.readFileSync;
fs.readFileSync = function (path, ...args) {
  guard(path);
  return readFileSync.call(this, path, ...args);
};
const readFile = fs.readFile;
fs.readFile = function (path, ...args) {
  guard(path);
  return readFile.call(this, path, ...args);
};
const readFileAsync = fs.promises.readFile;
fs.promises.readFile = function (path, ...args) {
  guard(path);
  return readFileAsync.call(this, path, ...args);
};
net.Socket.prototype.connect = function () {
  record("forbidden-network");
  throw new Error("Offline fixture blocked a socket connection");
};
syncBuiltinESMExports();

const keys = ["pi-bridge-offline-key-one+slash/", "pi-bridge-offline-key-two"];
globalThis.fetch = async (url, options) => {
  assert.ok(
    url === "https://api.exa.ai/search" ||
      url === "https://api.exa.ai/contents",
  );
  assert.equal(options.method, "POST");
  assert.equal(options.redirect, "error");
  assert.ok(options.signal instanceof AbortSignal);
  const key = options.headers["x-api-key"];
  assert.ok(keys.includes(key), "Only synthetic fixture credentials accepted");
  const body = JSON.parse(options.body);
  const mode = body.query ?? new URL(body.urls[0]).pathname.slice(1);
  record("fetch", mode);
  if (mode.startsWith("hold")) {
    options.signal.throwIfAborted();
    return new Promise((_, reject) => {
      options.signal.addEventListener(
        "abort",
        () => {
          record("abort", mode);
          reject(options.signal.reason);
        },
        { once: true },
      );
    });
  }
  if (mode === "network-error")
    throw new Error(`Synthetic transport failure with ${key}`);
  if (mode === "http-error")
    return new Response(`Unauthorized: ${key}`, { status: 401 });
  if (mode === "invalid-json") return new Response("not json");
  if (mode === "invalid-response") return Response.json({ results: "wrong" });
  if (mode === "empty") return Response.json({ results: [] });
  if (mode === "all-failed")
    return Response.json({
      results: [],
      statuses: body.urls.map((id) => ({
        id,
        status: "error",
        error: { tag: "CRAWL_FAILED" },
      })),
    });
  if (url.endsWith("/search")) {
    return Response.json({
      results: [
        {
          url: "https://example.test/result",
          title: "Offline search",
          text: mode === "large" ? "x".repeat(60_000) : "Search text",
          highlights: ["Offline highlight"],
        },
      ],
      request: body,
      credentialSource: key === keys[0] ? "one" : "two",
      notices: ["Fixture notice"],
      warnings: ["Fixture warning must not be in output"],
      sensitive: {
        "x-api-key": key,
        nested: `raw=${key} encoded=${encodeURIComponent(key)} Bearer fake-token`,
        url: "https://user:password@example.test/?token=fixture-token",
      },
    });
  }
  assert.ok(Array.isArray(body.urls));
  return Response.json({
    results: body.urls
      .filter((entry) => !entry.endsWith("/missing"))
      .map((entry) => ({
        id: entry,
        url: entry,
        title: "Offline page",
        text: `Page text ${key} Bearer fake-token`,
      })),
    request: body,
    notices: ["Fixture contents notice"],
  });
};

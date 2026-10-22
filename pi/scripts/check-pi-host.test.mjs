import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { resolveHost } from "./check-pi-host.mjs";

async function fixture(t) {
  const agent = await mkdtemp(join(tmpdir(), "pi-host-test-"));
  t.after(() => rm(agent, { recursive: true, force: true }));
  const root = join(
    agent,
    "install/releases/1.4.0/node_modules/@earendil-works/pi-coding-agent",
  );
  await mkdir(root, { recursive: true });
  await writeFile(join(agent, "install/current-version"), "1.4.0\n");
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({
      name: "@earendil-works/pi-coding-agent",
      version: "1.4.0",
    }),
  );
  return { agent, root: await realpath(root) };
}

test("host follows the managed launcher's current-version pointer", async (t) => {
  const { agent, root } = await fixture(t);
  const host = await resolveHost(agent, "");
  assert.equal(host.root, root);
  assert.equal(host.version, "1.4.0");
});

test("CI can explicitly select an installed SDK without managed metadata", async (t) => {
  const { root } = await fixture(t);
  const host = await resolveHost("/nonexistent-agent", root);
  assert.equal(host.root, root);
  assert.equal(host.version, "1.4.0");
});

test("host rejects unsafe version pointers and mismatched manifests", async (t) => {
  const { agent, root } = await fixture(t);
  for (const version of ["", ".", "..", "../1.4.0", "/tmp/host"]) {
    await writeFile(join(agent, "install/current-version"), version);
    await assert.rejects(resolveHost(agent, ""), /Invalid managed Pi version/);
  }
  await writeFile(join(agent, "install/current-version"), "1.4.0\n");
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({
      name: "@earendil-works/pi-coding-agent",
      version: "1.3.0",
    }),
  );
  await assert.rejects(resolveHost(agent, ""), /matching the managed version/);
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ name: "not-pi", version: "1.4.0" }),
  );
  await assert.rejects(resolveHost(agent, root), /Expected a Pi/);
});

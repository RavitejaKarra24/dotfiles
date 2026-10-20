import { homedir } from "node:os";
import { join } from "node:path";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import {
  atomicJson,
  locked,
  object,
  readJson,
  tokenInfo,
  sourceTokens,
} from "./storage.ts";

const agent =
  process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
const authPath = join(agent, "auth.json");
const settingsPath = join(agent, "settings.json");
const backup = join(
  agent,
  "codex-accounts-backups",
  new Date().toISOString().replace(/[:.]/g, "-"),
);
await mkdir(backup, { recursive: true, mode: 0o700 });
for (const [name, path] of [
  ["auth.json", authPath],
  ["settings.json", settingsPath],
]) {
  await writeFile(join(backup, name!), await readFile(path!), {
    mode: 0o600,
    flag: "wx",
  });
}
await locked(authPath, async () => {
  const auth = await readJson(authPath);
  const current = auth["openai-codex"];
  if (
    current &&
    object(current).type === "oauth" &&
    !auth["openai-codex-personal"]
  ) {
    const credential = object(current);
    const personal = sourceTokens(
      await readJson(
        join(homedir(), ".codex-accounts", "personal", "auth.json"),
      ),
    );
    if (
      typeof credential.access === "string" &&
      tokenInfo(credential.access).identity === personal.identity &&
      credential.refresh !== personal.refresh
    ) {
      // Move the existing independent Pi login. Do NOT clone CODEX_HOME refresh tokens.
      auth["openai-codex-personal"] = current;
      console.log(
        "Moved existing independent Pi personal login to openai-codex-personal",
      );
    } else {
      console.log(
        "Existing Pi Codex login preserved only in private backup; pool will use CODEX_HOME files",
      );
    }
  }
  auth["openai-codex"] = { type: "api_key", key: "codex-account-pool" };
  await atomicJson(authPath, auth);
});
await locked(settingsPath, async () => {
  const settings = await readJson(settingsPath);
  settings.defaultProvider = "openai-codex";
  settings.defaultModel = "gpt-6.1-sol";
  await atomicJson(settingsPath, settings);
});
console.log(`Private backups: ${backup}`);
console.log(
  "Default: openai-codex/gpt-6.1-sol. Restart Pi or /reload to enable account failover.",
);

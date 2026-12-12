import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  forceKillChild,
  normalizeChildExitCode,
  parseChildTimeout,
  waitForChildLifecycle,
} from "./lib/childLifecycle.mjs";
import { startQaServer } from "./lib/qaServer.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const playwright = fileURLToPath(import.meta.resolve("@playwright/test/cli"));
const botSmoke = fileURLToPath(new URL("./bot-intelligence-smoke.mjs", import.meta.url));

function assertOwnedServer(server) {
  if (server?.owned !== true) throw new Error("[smoke:bots] expected an owned server");
  if (!server.baseUrl || typeof server.baseUrl !== "string") throw new Error("[smoke:bots] missing its base URL");
  if (!server.runToken || typeof server.runToken !== "string") throw new Error("[smoke:bots] missing its run token");
  if (!server.fingerprint || typeof server.fingerprint !== "object") throw new Error("[smoke:bots] missing its source fingerprint");
}

export async function runQa(args, options = {}) {
  const bots = args[0] === "bots";
  const timeoutKey = bots ? "BOT_SMOKE_TIMEOUT_MS" : "PLAYWRIGHT_QA_TIMEOUT_MS";
  const {
    childTimeoutMs = parseChildTimeout(process.env[timeoutKey], (bots ? 15 : 20) * 60_000, timeoutKey),
    killGraceMs = parseChildTimeout(process.env.QA_CHILD_KILL_GRACE_MS, 5_000, "QA_CHILD_KILL_GRACE_MS"),
    spawnImpl = spawn,
    startServer = startQaServer,
    signalEmitter = process,
  } = options;
  const server = await startServer(bots
    ? { root, allowExternal: false, baseUrlOverride: null, profile: "bot-smoke" }
    : { root });
  let child;
  try {
    if (bots) assertOwnedServer(server);
    const env = { ...process.env };
    for (const key of ["ALLOW_EXTERNAL_QA_SERVER", "QA_EXTERNAL_RUN_TOKEN", "BASE_URL", "QA_BASE_URL", "PW_BASE_URL"]) {
      delete env[key];
    }
    env[bots ? "BASE_URL" : "PW_BASE_URL"] = server.baseUrl;
    env.QA_SERVER_RUN_TOKEN = server.runToken ?? "";
    env.QA_SERVER_FINGERPRINT = JSON.stringify(server.fingerprint ?? null);

    // Forward signals directly to the test process, without a shell or package manager.
    child = spawnImpl(process.execPath, bots ? [botSmoke] : [playwright, ...args], {
      cwd: root, stdio: "inherit", env,
    });
    const result = await waitForChildLifecycle(child, { timeoutMs: childTimeoutMs, killGraceMs, signalEmitter });
    if (result.timedOut) {
      console.error(`[qa] ${bots ? "bot smoke" : "Playwright"} timed out after ${childTimeoutMs}ms`);
      return 1;
    }
    return result.forwardedSignal ? 1 : normalizeChildExitCode(result.code, result.signal);
  } finally {
    forceKillChild(child);
    await server.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await runQa(process.argv.slice(2));
}

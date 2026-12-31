import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, writeFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild";
import { WorkerConfigSchema } from "@cloudflare/config";
import {
  cleanBuildOutputDir, getWorkerAssetsDir, getWorkerBundleDir,
  readBuildOutput, writeAssets, writeRootConfig, writeWorkerConfig,
} from "@cloudflare/build-output-utils";
import { playConfig } from "./config.js";
import { assetHeaders } from "./headers.js";
import { verifyAgentPackage } from "./verifyAgentPackage.js";

// Keep both 1440p movies available in Vite. Only their content-addressed
// R2 keys ship with the Worker, so a rollback also restores its video cut.
const root = process.cwd();
const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const demoFiles = ["agent-demo.1440.mp4", "agent-demo.1440.av1.mp4"];
const demos: Record<string, { key: string; size: number }> | undefined = process.env.DEMO_R2 === "1" ? {} : undefined;
if (demos) for (const file of demoFiles) {
  const data = await readFile(join("apps/client/public", file));
  const key = createHash("sha256").update(data).digest("hex") + ".mp4";
  demos["/" + file] = { key, size: data.length };
}
const config = WorkerConfigSchema.parse(playConfig(process.env.HYPERDRIVE_ID ?? "", revision, demos));
await cleanBuildOutputDir(root);
await writeRootConfig({ root, buildContext: { isPreview: false, mode: undefined } });
const sourceDirectory = join(root, "apps/client/dist");
// Vite copies ignored Finder duplicates from public/ too. Avoid shipping those
// from a local checkout or accidentally uploading local configuration.
await writeAssets({
  root, sourceDirectory,
  filter: path => !demoFiles.includes(path) && !path.split("/").some(name => name.startsWith(".") || / \d+(\.|$)/.test(name)),
});
const guide = await readFile(join(getWorkerAssetsDir(root), "skills.md"));
if (!guide.equals(await readFile("apps/client/public/skills.md"))) throw new Error("Stale agent guide");
const publicRoot = getWorkerAssetsDir(root);
await readFile(join(publicRoot, "index.html"));
const practice = await readFile(join(publicRoot, "practice.md"));
if (!practice.equals(await readFile("apps/client/public/practice.md"))) throw new Error("Stale practice guide");
const sdk = await readFile(join(publicRoot, "agent.mjs"));
if (!sdk.equals(await readFile("apps/client/public/agent.mjs"))) throw new Error("Stale ranked SDK");
const expectedHash = createHash("sha256").update(sdk).digest("hex");
let pinned = false;
for (const file of await readdir(join(publicRoot, "build"))) {
  if (!file.endsWith(".js")) continue;
  const source = await readFile(join(publicRoot, "build", file), "utf8");
  if (/PRIVACY_HASH_SECRET|agent_fps_/.test(source)) {
    throw new Error("Server internals found in client JavaScript");
  }
  if (source.includes(expectedHash)) pinned = true;
}
if (!pinned) throw new Error("Ranked launcher and copy prompt are out of sync");
await writeFile(join(getWorkerAssetsDir(root), "_headers"), assetHeaders(revision));
const mainModule = "worker.mjs";
const { metafile } = await build({
  entryPoints: ["scripts/cloudflare/worker.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  target: "es2022",
  conditions: ["workerd", "worker"],
  external: ["cloudflare:*"],
  // pg uses CommonJS to load the Node builtins supported by nodejs_compat.
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
  outfile: join(getWorkerBundleDir(root), mainModule),
  metafile: true,
});
const inputs = Object.keys(metafile.inputs);
if (!inputs.some(file => file.endsWith("pg-cloudflare/dist/index.js"))
  || inputs.some(file => file.includes("@vercel/functions") || file.endsWith("server/store/maintenance.ts"))) {
  throw new Error("Invalid Worker database bundle. Verify the Cloudflare socket driver and server-only imports.");
}
await writeWorkerConfig({
  root, config,
  manifest: { type: "complete", mainModule, modules: { [mainModule]: { type: "esm" } } },
});
await readBuildOutput(root);
await verifyAgentPackage(join(getWorkerBundleDir(root), mainModule), config);
console.log("Packaged %s at %s", config.name, revision);

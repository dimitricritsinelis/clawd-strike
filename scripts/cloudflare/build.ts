import { execFileSync } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild";
import { WorkerConfigSchema } from "@cloudflare/config";
import {
  cleanBuildOutputDir, getWorkerAssetsDir, getWorkerBundleDir,
  readBuildOutput, writeAssets, writeRootConfig, writeWorkerConfig,
} from "@cloudflare/build-output-utils";
import { stagingConfig } from "./config.js";
import { assetHeaders } from "./headers.js";

// Keep Vite's client build byte-for-byte intact. Only the API uses the Worker runtime.
const root = process.cwd();
const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const config = WorkerConfigSchema.parse(stagingConfig(process.env.STAGING_HYPERDRIVE_ID ?? "", revision));
await cleanBuildOutputDir(root);
await writeRootConfig({ root, buildContext: { isPreview: false, mode: undefined } });
const sourceDirectory = join(root, "apps/client/dist");
// Vite copies ignored Finder duplicates from public/ too. Avoid shipping those
// from a local checkout or accidentally uploading local configuration.
await writeAssets({
  root, sourceDirectory,
  filter: path => !path.split("/").some(name => name.startsWith(".") || / \d+(\.|$)/.test(name)),
});
const guide = await readFile(join(getWorkerAssetsDir(root), "skills.md"));
if (!guide.equals(await readFile("apps/client/public/skills.md"))) throw new Error("Stale agent guide");
await readFile(join(getWorkerAssetsDir(root), "index.html"));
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
  throw new Error("Invalid staging database bundle. Verify the Cloudflare socket driver and server-only imports.");
}
await writeWorkerConfig({
  root, config,
  manifest: { type: "complete", mainModule, modules: { [mainModule]: { type: "esm" } } },
});
await readBuildOutput(root);
console.log("Packaged %s at %s", config.name, revision);

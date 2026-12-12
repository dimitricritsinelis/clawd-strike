import path from "node:path";
import { parseArgs } from "node:util";
import { exportAgentSdkRepo } from "./lib/agentSdkExport";

const { values } = parseArgs({
  args: process.argv.slice(process.argv[2] === "--" ? 3 : 2),
  options: {
    "dry-run": { type: "boolean", default: false },
    out: { type: "string" },
    "expect-origin": { type: "string" },
  },
});
const result = await exportAgentSdkRepo({
  dryRun: values["dry-run"],
  ...(values.out && { outDir: values.out }),
  ...(values["expect-origin"] && { expectOrigin: values["expect-origin"] }),
});

console.log(JSON.stringify({
  dryRun: result.dryRun,
  targetRoot: path.relative(process.cwd(), result.targetRoot) || ".",
  manifestPath: result.manifestPath,
  managedFiles: result.managedFiles,
}, null, 2));

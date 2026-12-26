import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { Plugin } from "vite";

export function coplanarPlans(): Plugin {
  let publicDir: string;
  return {
    name: "coplanar-plans",
    apply: "build",
    configResolved(config) {
      publicDir = config.publicDir;
    },
    async load(id) {
      if (!id.endsWith("/src/runtime/map/world/coplanarPlans.ts")) return null;
      const script = fileURLToPath(new URL("./bakeCoplanarSurfaces.mjs", import.meta.url));
      const plans: string[] = [];
      // Keep only one assembled map in memory at a time.
      for (const profile of ["desktop", "mobile"]) {
        const { stdout } = await promisify(execFile)(process.execPath, ["--import", "tsx", script, publicDir, profile], {
          encoding: "buffer",
        });
        const ref = this.emitFile({ type: "asset", name: `coplanar-${profile}.bin`, source: stdout });
        plans.push(`${profile}: import.meta.ROLLUP_FILE_URL_${ref}`);
      }
      return `export const coplanarPlans = { ${plans.join(", ")} };`;
    },
  };
}

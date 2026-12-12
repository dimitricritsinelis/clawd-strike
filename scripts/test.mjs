import { spawnSync } from "node:child_process";
import { globSync } from "node:fs";

const suites = {
  unit: ["apps/client/src/**/*.test.ts", "apps/shared/**/*.test.ts"],
  tools: ["apps/client/scripts/**/*.test.mjs", "scripts/**/*.test.{ts,mjs}"],
  server: ["server/**/*.test.ts"],
};
const [, , suite, ...selectors] = process.argv;
if (selectors[0] === "--") selectors.shift();
const patterns = suite === "all" ? Object.values(suites).flat() : suites[suite];
const files = new Set(globSync(patterns));

// Node exits successfully even when a test glob matches nothing.
const selected = selectors.length ? selectors.flatMap((selector) => {
  const matches = globSync(selector).filter((file) => files.has(file));
  if (!matches.length) throw new Error(`No ${suite} tests match ${selector}`);
  return matches;
}) : [...files];
if (!selected.length) throw new Error(`No ${suite} tests found`);

const result = spawnSync(process.execPath, [
  "--import", "tsx", "--test", "--test-reporter=spec", ...new Set(selected),
], { stdio: "inherit" });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;

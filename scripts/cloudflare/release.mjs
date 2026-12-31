// Run from a clean checkout with authenticated gh and cf CLIs. Check the
// candidate before promotion so a bad build never takes traffic.
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";

const origin = "https://play.clawdstrike.workers.dev";
const repo = "dimitricritsinelis/clawd-strike";
const sha = output("git", "rev-parse", "HEAD");
const tag = sha.slice(0, 12) + "-" + randomUUID().slice(0, 8);

function output(tool, ...args) {
  return execFileSync(tool, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
}

function assertCurrent() {
  if (output("git", "status", "--porcelain")) throw new Error("Release from a clean checkout");
  const main = output("gh", "api", "repos/" + repo + "/commits/main", "--jq", ".sha");
  if (main !== sha) throw new Error("Checkout differs from GitHub main");
}

function liveVersion() {
  const result = JSON.parse(output("cf", "workers", "deployments", "list", "--worker", "play"));
  const versions = (result.deployments ?? result)[0]?.versions;
  if (versions?.length !== 1 || versions[0].percentage !== 100) throw new Error("Unexpected traffic split");
  return versions[0].version_id;
}

async function checkRevision(base) {
  for (const path of ["/", "/api/high-score", "/api/agent/course", "/api/agent", "/agent.mjs"]) {
    // Newly issued routes can briefly return stale headers or lack DNS.
    const deadline = Date.now() + 130_000;
    for (;;) {
      const response = await fetch(base + path, { redirect: "error", signal: AbortSignal.timeout(10000) })
        .catch(() => null);
      if (response?.ok && response.headers.get("x-clawd-revision") === sha) {
        if (path === "/api/agent/course") {
          const course = await response.json();
          if (response.headers.has("set-cookie") || !Number.isSafeInteger(course.seed)
            || course.seed < 1 || course.seed > 0xffffffff || !/^\d{4}-\d{2}-\d{2}$/.test(course.day)) {
            throw new Error("Invalid anonymous training course");
          }
        } else if (path === "/api/agent") {
          const board = await response.json();
          if (!Array.isArray(board.top) || !/^\d{4}-\d{2}-\d{2}$/.test(board.day)) throw new Error("Invalid agent board");
        } else if (path === "/api/high-score") {
          if (!Object.hasOwn(await response.json(), "champion")) throw new Error("Invalid leaderboard");
        } else if (path === "/agent.mjs") {
          const expected = await readFile("apps/client/public/agent.mjs", "utf8");
          if (await response.text() !== expected) throw new Error("Ranked launcher mismatch");
        } else await response.body?.cancel();
        break;
      }
      await response?.body?.cancel();
      if (Date.now() >= deadline) throw new Error("Revision check failed for " + base + path);
      await delay(3000);
    }
  }
  if (!demoR2) return;
  // Verify both R2 objects before promotion without downloading two whole movies.
  for (const file of ["agent-demo.1440.mp4", "agent-demo.1440.av1.mp4"]) {
    const data = await readFile("apps/client/public/" + file);
    const etag = '"' + createHash("sha256").update(data).digest("hex") + '.mp4"';
    const clip = await fetch(base + "/" + file, {
      headers: { range: "bytes=0-31" }, redirect: "error", signal: AbortSignal.timeout(10000),
    });
    if (clip.status !== 206 || clip.headers.get("x-clawd-revision") !== sha ||
        clip.headers.get("content-range") !== "bytes 0-31/" + data.length ||
        clip.headers.get("etag") !== etag || clip.headers.get("content-type") !== "video/mp4" ||
        !Buffer.from(await clip.arrayBuffer()).equals(data.subarray(0, 32))) {
      throw new Error("Check the private R2 upload for " + file);
    }
  }
}

assertCurrent();
const ci = output("gh", "run", "list", "--repo", repo, "--workflow", "ci.yml", "--branch", "main",
  "--event", "push", "--commit", sha, "--json", "conclusion", "--jq", ".[0].conclusion");
if (ci !== "success") throw new Error("Wait for successful main CI before releasing");
const previous = liveVersion();
// Follow the current Worker's binding. Never switch databases based on a label alone.
const active = JSON.parse(output("cf", "workers", "versions", "get", previous, "--worker", "play"));
const media = active.bindings.find(binding => binding.name === "DEMO_MEDIA");
if (media && (media.type !== "r2_bucket" || media.bucket_name !== "clawd-strike-media")) {
  throw new Error("Check the current DEMO_MEDIA binding before releasing");
}
const demoR2 = !!media || process.env.DEMO_R2 === "1";
const scores = active.bindings.find(binding => binding.type === "hyperdrive" && binding.name === "SCORES");
if (!scores?.id) throw new Error("Missing production SCORES binding");
const database = JSON.parse(output("cf", "hyperdrive", "get", scores.id));
if (database.name !== "clawd-strike-production" || database.caching?.disabled !== true
  || database.origin?.database !== "clawdstrike_production" || database.origin.user !== "clawd_production_api") {
  throw new Error("Check the production Hyperdrive name, database, gameplay role and caching");
}
console.log("Current version", previous, "candidate tag", tag);
execFileSync("pnpm", ["cloudflare:build"], {
  stdio: "inherit", env: { ...process.env, HYPERDRIVE_ID: scores.id, DEMO_R2: demoR2 ? "1" : "0" },
});
const upload = ["workers", "versions", "create", "--prebuilt", "--tag", tag];
execFileSync("cf", [...upload, "--dry-run"], { stdio: "inherit" });
execFileSync("cf", upload, { stdio: "inherit" });
const result = JSON.parse(output("cf", "workers", "versions", "list", "--worker", "play"));
const candidate = (result.items ?? result).find(v => v.annotations?.["workers/tag"] === tag);
if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/.test(candidate?.id ?? "")) throw new Error("Uploaded version not found");
const base = "https://" + candidate.id.slice(0, 8) + "-play.clawdstrike.workers.dev";
if (candidate.urls && !candidate.urls.some(url => new URL(url).origin === base)) {
  throw new Error("Check that version URLs are enabled on the play Worker");
}
await checkRevision(base);
const env = { ...process.env, BASE_URL: base, SKILLS_URL: "/skills.md", LOCAL_SKILLS_PATH: "public/skills.md" };
delete env.VERCEL_AUTOMATION_BYPASS_SECRET;
for (const task of ["verify:skills", "smoke:public"]) execFileSync("pnpm", [task], { stdio: "inherit", env });
assertCurrent();
if (liveVersion() !== previous) throw new Error("Traffic changed during verification");
const versions = JSON.stringify([{ version_id: candidate.id, percentage: 100 }]);
execFileSync("cf", ["workers", "deployments", "create", "--worker", "play", "--strategy", "percentage",
  "--versions", versions], { stdio: "inherit" });
try {
  await checkRevision(origin);
} catch (error) {
  console.error("Traffic changed but verification failed. Check the live game and restore version %s if needed.", previous);
  throw error;
}
console.log("Live", origin, sha, candidate.id, "previous version", previous);

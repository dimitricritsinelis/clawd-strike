import assert from "node:assert/strict";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const team = "team_y3bobT6iVgTP4ZUN89nGzzO9";
const sites = {
  game: { id: "prj_hIZDDdIJH3sAKX2ljzf7hNHOVydW", name: "clawd-strike" },
  museum: { id: "prj_5KxxrWnOjIhD0aBi8wK6igro5h4m", name: "clawd-strike-museum" },
};
const day = 86_400_000;

// A branch name, URL, team or project ID from an event must never select a target.
export async function cleanup(site, request, { verifiedId, now = Date.now() } = {}) {
  assert(Object.hasOwn(sites, site), "Unknown site");
  const project = sites[site];
  const domain = project.name + ".vercel.app";
  function check(row, id) {
    assert.match(id, /^dpl_[A-Za-z0-9]+$/);
    assert.equal(row.projectId, project.id);
    assert.equal(row.name, project.name);
    assert.equal(row.ownerId ?? row.team?.id, team);
    assert(Number.isSafeInteger(row.createdAt) && row.createdAt > 0);
  }
  async function live() {
    const current = await request("/v13/deployments/" + domain);
    check(current, current.id);
    assert.equal(current.target, "production");
    assert.equal(current.readyState, "READY");
    assert.equal(current.aliasAssigned, true);
    assert(Array.isArray(current.alias) && current.alias.includes(domain));
    return current;
  }
  const current = await live();
  if (verifiedId !== undefined) assert.equal(current.id, verifiedId, "Live release changed during verification");
  const candidates = [];
  let until;
  let found = false;
  do {
    const page = await request("/v6/deployments?projectId=" + project.id + "&limit=100" + (until ? "&until=" + until : ""));
    for (const row of page.deployments) {
      check(row, row.uid);
      if (row.uid === current.id) {
        found = true;
        continue;
      }
      // A READY production candidate can still be waiting for GitHub checks.
      // In a rollback, also preserve newer production releases for investigation.
      if (row.target !== "production" && row.target !== null && row.target !== "preview") continue;
      if (!["READY", "ERROR", "CANCELED"].includes(row.readyState)) continue;
      if (row.createdAt >= current.createdAt) {
        if (row.target === "production" && row.readyState === "READY") continue;
        if (now - row.createdAt < day) continue;
      }
      candidates.push(row);
    }
    const next = page.pagination.next;
    assert(next === null || (Number.isSafeInteger(next) && next > 0 && (!until || next < until)));
    until = next;
  } while (until);
  assert(found, "Live deployment absent from scoped list");
  assert.equal(new Set(candidates.map(row => row.uid)).size, candidates.length);
  const result = { live: current.id, candidates: candidates.map(row => row.uid) };
  if (verifiedId === undefined) return result;

  for (const row of candidates) {
    const path = "/v13/deployments/" + row.uid;
    const detail = await request(path);
    check(detail, detail.id);
    assert.equal(detail.id, row.uid);
    assert.equal(detail.target, row.target);
    assert.equal(detail.readyState, row.readyState);
    assert.equal(detail.createdAt, row.createdAt);
    // The deployment detail retains historical aliases even after promotion.
    // Check actual assignments instead, then resolve the live domain afresh.
    const active = await request("/v2/deployments/" + row.uid + "/aliases");
    assert(Array.isArray(active.aliases) && !active.pagination?.next);
    assert(!active.aliases.some(entry => entry.alias === domain), "Candidate now serves production");
    assert.equal((await live()).id, verifiedId, "Domain changed during cleanup");
    const deleted = await request(path, "DELETE");
    assert.equal(deleted.uid, row.uid);
    console.log("Removed", site, row.uid);
  }
  return result;
}

async function api(path, method = "GET") {
  const response = await fetch("https://api.vercel.com" + path, {
    method, redirect: "error", signal: AbortSignal.timeout(20_000),
    headers: { Authorization: "Bearer " + process.env.CLEANUP_TOKEN },
  });
  if (!response.ok) throw new Error(method + " " + path + " returned " + response.status);
  return response.json();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [site, mode] = process.argv.slice(2);
  const env = process.env;
  assert(mode === "--plan" || mode === "--apply");
  assert(env.CLEANUP_TOKEN, "Missing project-scoped cleanup token in deployment-cleanup");
  let verifiedId;
  if (mode === "--apply") {
    assert.equal(env.GITHUB_REPOSITORY, "dimitricritsinelis/clawd-strike");
    assert.equal(env.GITHUB_REF, "refs/heads/main");
    assert.equal(env.GITHUB_WORKFLOW_REF, env.GITHUB_REPOSITORY + "/.github/workflows/deployment-cleanup.yml@refs/heads/main");
    assert.match(env.VERIFIED_ID, /^dpl_[A-Za-z0-9]+$/);
    verifiedId = env.VERIFIED_ID;
  }
  const result = await cleanup(site, api, { verifiedId });
  console.log(site, mode, result);
  if (mode === "--plan" && env.GITHUB_OUTPUT && result.candidates.length) {
    appendFileSync(env.GITHUB_OUTPUT, "live=" + result.live + "\n");
  }
}

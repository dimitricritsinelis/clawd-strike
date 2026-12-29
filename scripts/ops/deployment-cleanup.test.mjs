import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { cleanup } from "./deployment-cleanup.mjs";

const now = Date.now();
const yesterday = now - 86_400_000;
const team = "team_y3bobT6iVgTP4ZUN89nGzzO9";
const game = "prj_hIZDDdIJH3sAKX2ljzf7hNHOVydW";
const museum = "prj_5KxxrWnOjIhD0aBi8wK6igro5h4m";
const apply = { verifiedId: "dpl_live", now };

function fixture(projectId = game) {
  const name = projectId === game ? "clawd-strike" : "clawd-strike-museum";
  const domain = name + ".vercel.app";
  const current = { name, ownerId: team, projectId, uid: "dpl_live", target: "production", readyState: "READY", createdAt: yesterday };
  const old = { ...current, uid: "dpl_old", createdAt: yesterday - 1 };
  const rows = [current, old];
  const removed = [];
  const live = { ...current, id: current.uid, aliasAssigned: true, alias: [domain] };
  const request = async (path, method = "GET") => {
    if (path === "/v13/deployments/" + domain) return { ...live };
    if (path === "/v6/deployments?projectId=" + projectId + "&limit=100") {
      return { deployments: [rows[0]], pagination: { next: 123 } };
    }
    if (path === "/v6/deployments?projectId=" + projectId + "&limit=100&until=123") {
      return { deployments: rows.slice(1), pagination: { next: null } };
    }
    if (rows.some(row => path === "/v2/deployments/" + row.uid + "/aliases")) {
      return { aliases: [] };
    }
    const row = rows.find(r => path === "/v13/deployments/" + r.uid);
    assert(row, "Unexpected API request");
    if (method === "DELETE") removed.push(row.uid);
    return { ...row, id: row.uid, alias: [domain], aliasAssigned: true };
  };
  return { live, old, rows, removed, request };
}

test("the fallback game stays pinned when branches change", () => {
  const config = JSON.parse(readFileSync(new URL("../../vercel.json", import.meta.url)));
  assert.equal(config.git.deploymentEnabled, false);
});

test("the cleanup workflow can only target the museum", () => {
  const workflow = readFileSync(new URL("../../.github/workflows/deployment-cleanup.yml", import.meta.url), "utf8");
  assert.doesNotMatch(workflow, /VERCEL_GAME_CLEANUP/);
  const commands = [...workflow.matchAll(/deployment-cleanup\.mjs\s+(.+)/g)].map(match => match[1]);
  assert.deepEqual(commands, ["museum --plan", "museum --apply"]);
});

for (const [site, project] of [["game", game], ["museum", museum]]) {
  test(site + " prunes superseded builds with historical aliases across pages only after verification", async () => {
    const f = fixture(project);
    f.rows.push(
      { ...f.old, uid: "dpl_preview", target: null },
      { ...f.old, uid: "dpl_failed", readyState: "ERROR" },
      { ...f.old, uid: "dpl_cancel", readyState: "CANCELED" },
      { ...f.old, uid: "dpl_new", createdAt: now },
      { ...f.old, uid: "dpl_queued", readyState: "QUEUED" },
      { ...f.old, uid: "dpl_building", readyState: "BUILDING" },
      { ...f.old, uid: "dpl_custom", target: "staging" },
      { ...f.old, uid: "dpl_recent", target: null, createdAt: now },
    );
    const expected = ["dpl_old", "dpl_preview", "dpl_failed", "dpl_cancel"];
    assert.deepEqual((await cleanup(site, f.request, { now })).candidates, expected);
    assert.deepEqual(f.removed, []);
    await cleanup(site, f.request, apply);
    assert.deepEqual(f.removed, expected);
  });
}

test("no input can select an arbitrary project", async () => {
  for (const site of ["*", "clawd-strike", "constructor", "../../other", "__proto__"]) {
    await assert.rejects(cleanup(site, assert.fail, apply), /Unknown site/);
  }
});

test("a foreign or invalid row anywhere in the list prevents every deletion", async () => {
  for (const bad of [{ projectId: museum }, { projectId: "prj_elsewhere" }, { ownerId: "other" },
    { name: "other" }, { uid: "dpl_old?url=other" }, { createdAt: null }]) {
    const f = fixture();
    f.rows.push({ ...f.old, ...bad });
    await assert.rejects(cleanup("game", f.request, apply));
    assert.deepEqual(f.removed, []);
  }
});

test("unverified, missing, moved or unready production always stops cleanup", async () => {
  for (const patch of [{ id: "dpl_changed" }, { alias: [] }, { aliasAssigned: false },
    { target: null }, { readyState: "ERROR" }, { projectId: museum }]) {
    const f = fixture();
    Object.assign(f.live, patch);
    await assert.rejects(cleanup("game", f.request, apply));
    assert.deepEqual(f.removed, []);
  }
  const f = fixture();
  f.rows[0] = f.old;
  await assert.rejects(cleanup("game", f.request, apply), /absent/);
  assert.deepEqual(f.removed, []);
});

test("rechecks both domain and deployment detail immediately before deletion", async () => {
  for (const scenario of ["promotion", "foreign", "alias", "api failure"]) {
    const f = fixture();
    await assert.rejects(cleanup("game", async (path, method) => {
      const data = await f.request(path, method);
      if (path.endsWith("/dpl_old")) {
        if (scenario === "promotion") f.live.id = "dpl_old";
        if (scenario === "foreign") data.projectId = museum;
        if (scenario === "api failure") throw new Error("API unavailable");
      }
      if (scenario === "alias" && path.endsWith("/aliases")) data.aliases = [{ alias: f.live.alias[0] }];
      return data;
    }, apply));
    assert.deepEqual(f.removed, []);
  }
});

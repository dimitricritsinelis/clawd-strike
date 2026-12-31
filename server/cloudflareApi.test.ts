import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import test from "node:test";
import { Pool } from "pg";
import { GAMEPLAY_PROFILE_IDENTITIES } from "../apps/shared/gameplayProfile.js";
import { deriveSharedChampionBoardKey, parseSharedChampionGetResponse, SHARED_CHAMPION_SCORE_RULESET } from "../apps/shared/highScore.js";
import { handleCloudflareApi } from "./cloudflareApi.js";
import { MAX_RUN_BODY_BYTES, MAX_START_BODY_BYTES } from "./highScoreRunApi.js";
import { SELECT_CHAMPION_SQL } from "./store/sql.js";

const origin = "https://preview.example.test";
const db = "postgresql://localhost:1/clawdstrike_test";
const runHeaders = { origin, "content-type": "application/json", "cf-connecting-ip": "192.0.2.10" };
const noPool = () => assert.fail("Must reject before opening a database pool");

test("Cloudflare exposes only public gameplay routes and requires an explicit database and key", async () => {
  const request = new Request(origin + "/api/high-score");
  process.env.PRIVACY_HASH_SECRET = "too short";
  assert.equal((await handleCloudflareApi(request, db, noPool)).status, 503);
  process.env.PRIVACY_HASH_SECRET = randomBytes(32).toString("hex");
  assert.equal((await handleCloudflareApi(request, "", noPool)).status, 503);
  for (const path of ["/api/admin/stats/runs", "/api/unknown"]) {
    assert.equal((await handleCloudflareApi(new Request(origin + path), db, noPool)).status, 404);
  }
  const post = (path: string) => handleCloudflareApi(new Request(origin + path, { method: "POST" }), db, noPool);
  assert.equal((await post("/api/high-score")).status, 405);
  assert.equal((await post("/api/performance")).status, 403);
  assert.equal((await handleCloudflareApi(new Request(origin + "/api/performance"), db, noPool)).status, 405);
});

test("Cloudflare accepts anonymous performance reports only at the play origin, without SQL", async t => {
  const log = t.mock.method(console, "info", () => {});
  const play = "https://play.clawdstrike.workers.dev";
  const post = (host: string, headers: Record<string, string> = {}) => handleCloudflareApi(
    new Request(host + "/api/performance", {
      method: "POST", headers: { origin: host, "content-type": "application/json", ...headers },
      body: '["ready","3-5s","<1s","55-89"]',
    }), "", noPool,
  );
  assert.equal((await post(origin)).status, 403);
  assert.equal((await post(play, { origin })).status, 403);
  assert.equal((await post(play, { "sec-gpc": "1" })).status, 403);
  assert.equal((await post(play, { dnt: "1" })).status, 403);
  const result = await post(play);
  assert.equal(result.status, 204);
  assert.equal(result.headers.get("cache-control"), "no-store");
  assert.deepEqual(log.mock.calls.map(call => call.arguments), [
    ["[play-performance] ready preparation=3-5s submit=<1s fps=55-89"],
  ]);
});

test("Cloudflare rejects foreign origins, missing edge addresses and oversized bodies before SQL", async () => {
  process.env.PRIVACY_HASH_SECRET = randomBytes(32).toString("hex");
  for (const path of ["/api/run/start", "/api/run/finish"]) {
    const post = (headers: Record<string, string>, body = "{}") =>
      handleCloudflareApi(new Request(origin + path, { method: "POST", headers, body }), db, noPool);
    assert.equal((await post({ ...runHeaders, origin: "https://elsewhere.example" })).status, 403);
    assert.equal((await post({ ...runHeaders, "content-type": "text/plain" })).status, 415);
    assert.equal((await post({ origin, "content-type": "application/json", "x-forwarded-for": "192.0.2.12" })).status, 400);
    assert.equal((await post({ ...runHeaders, "content-length": String(MAX_RUN_BODY_BYTES + 1) })).status, 413);
    assert.equal((await post(runHeaders, "x".repeat(MAX_RUN_BODY_BYTES + 1))).status, 413);
    if (path.endsWith("/start")) {
      assert.equal((await post(runHeaders, "x".repeat(MAX_START_BODY_BYTES + 1))).status, 413);
      assert.equal((await post({ ...runHeaders, "content-length": "1" }, "x".repeat(MAX_START_BODY_BYTES + 1))).status, 413);
    }
  }
});

test("each Cloudflare read uses a new pool, reads the v5 board without DDL and closes the pool", async t => {
  process.env.PRIVACY_HASH_SECRET = randomBytes(32).toString("hex");
  const profile = GAMEPLAY_PROFILE_IDENTITIES["desktop-human"];
  const key = deriveSharedChampionBoardKey(profile);
  const pools = new Set<Pool>();
  t.mock.method(Pool.prototype, "query", async function (this: Pool, sql: string, values: unknown[]) {
    pools.add(this);
    assert.equal(sql, SELECT_CHAMPION_SQL);
    assert.deepEqual(values, [key]);
    return { rows: [{
      board_key: key, ruleset: SHARED_CHAMPION_SCORE_RULESET, profile_id: profile.profileId,
      tuning_revision: profile.tuningRevision, balance_season: profile.balanceSeason,
      holder_name: "Keeper", score: 564, holder_mode: "human", updated_at: new Date(),
    }] };
  });
  const closes: Promise<unknown>[] = [];
  for (let i = 0; i < 2; i++) {
    const request = new Request(origin + "/api/high-score?" + new URLSearchParams({ ...profile }));
    const response = await handleCloudflareApi(request, db, promise => closes.push(promise));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const champion = parseSharedChampionGetResponse(await response.json())?.champion;
    assert.ok(champion);
    assert.equal(champion.score, 564);
    assert.equal(champion.boardKey, key);
  }
  await Promise.all(closes);
  assert.equal(closes.length, 2);
  assert.equal(pools.size, 2);
  for (const pool of pools) assert.equal(pool.ended, true);
});

test("a failed Cloudflare query exposes only the database error code to logs", async t => {
  process.env.PRIVACY_HASH_SECRET = randomBytes(32).toString("hex");
  const logs: unknown[][] = [];
  t.mock.method(console, "error", (...parts: unknown[]) => logs.push(parts));
  t.mock.method(Pool.prototype, "query", async () => {
    throw Object.assign(new Error("private connection details"), { code: "42P01" });
  });
  const response = await handleCloudflareApi(new Request(origin + "/api/high-score"), db, () => {});
  assert.equal(response.status, 500);
  assert.doesNotMatch(await response.text(), /private connection details/);
  assert.deepEqual(logs, [["[shared-champion] request failed", "42P01"]]);
});

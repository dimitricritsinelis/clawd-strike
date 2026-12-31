import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes } from "node:crypto";
import { GAMEPLAY_PROFILE_IDENTITIES } from "../apps/shared/gameplayProfile.js";
import { MAX_RUN_SPLITS, type HumanCheckpoint } from "../apps/shared/humanRunEvidence.js";
import {
  handleSharedChampionRunCheckpointRequest, handleSharedChampionRunFinishRequest,
  handleSharedChampionRunStartRequest, MAX_CHECKPOINT_BODY_BYTES,
} from "./highScoreRunApi.js";
import { assessEvidence } from "./highScoreEvidence.js";
import { createInMemorySharedChampionStore } from "./highScoreStoreImpl.js";
import { parseRunStatsFilters } from "./highScoreStats.js";

const origin = "https://game.test";
const profile = GAMEPLAY_PROFILE_IDENTITIES["desktop-human"];
const body = { playerName: "Scout", controlMode: "human", mapId: "bazaar-map", ...profile };
const mark = [10000, 10, 1, 18, 13, 0];
const finish = {
  survivalTimeS: 18, kills: 12, headshots: 1, headshotsPerWave: [1, 0],
  shotsFired: 20, shotsHit: 15, accuracy: 75, finalScore: 69, extraKills: 0,
  splits: [mark, [18000, 12, 1, 20, 15, 0]],
};
function post(path: string, payload: unknown) {
  return new Request(origin + "/api/run/" + path, {
    method: "POST", headers: { origin, "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
}
function fixture() {
  const store = createInMemorySharedChampionStore();
  return {
    store,
    start: async () => {
      const res = await handleSharedChampionRunStartRequest(post("start", body), store);
      assert.equal(res.status, 200);
      return (await res.json() as { runToken: string }).runToken;
    },
    checkpoint: (runToken: string, split = mark) => handleSharedChampionRunCheckpointRequest(
      post("checkpoint", { runToken, split })),
    end: (runToken: string, summary: unknown, checkpoint?: HumanCheckpoint) => handleSharedChampionRunFinishRequest(
      post("finish", { runToken, ...profile, summary, checkpoint }), store),
    runs: async () => (await store.listRuns(parseRunStatsFilters(new URL(origin)))).items,
  };
}

test("stateless checkpoint binds one token, first wave and server observation time", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { start, checkpoint, end, runs, store } = fixture();
  const ticket = await start(), second = await start();
  assert.equal((await checkpoint(ticket)).status, 422, "not enough wall time");
  t.mock.timers.tick(10_000);
  for (const invalid of [mark.slice(1), [10_000, 9, 0, 10, 10, 0], [10000, 10, 9, 2, 2, 0],
    [10000, 10, 0, 1, 0, 0], [10000, 10, 0, 9, 11, 0]]) {
    assert.equal((await checkpoint(ticket, invalid)).status, 422);
  }
  assert.equal((await checkpoint(ticket + "-invalid")).status, 422);
  const res = await checkpoint(ticket);
  assert.equal(res.status, 200);
  const proof = await res.json() as HumanCheckpoint;
  assert.equal(proof.observedAt, Date.now());
  assert.deepEqual(proof.split, mark);
  t.mock.timers.tick(10_000);
  assert.equal((await end(second, finish, proof)).status, 422, "cross-ticket proof");
  const outcomes = await Promise.all(Array.from({ length: 6 }, () => end(ticket, finish, proof)));
  const expected = await outcomes[0]!.json() as { accepted: boolean; updated: boolean };
  assert(expected.accepted && expected.updated);
  for (const response of outcomes.slice(1)) {
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), expected);
  }
  const reordered = Object.fromEntries(Object.entries(finish).reverse());
  assert.deepEqual(await (await end(ticket, reordered, proof)).json(), expected);
  assert.equal((await end(ticket, { ...finish, extraKills: 1 }, proof)).status, 409);
  const history = await runs();
  assert.equal(history.length, 1);
  assert.equal(history[0]!.score, 69);
  assert.deepEqual(history[0]!.headshotsPerWave, [1, 0]);
  assert.deepEqual(history[0]!.scoreEvidence?.checkpoint, { observedAt: proof.observedAt, split: mark });
  assert.equal(JSON.stringify(history).includes(proof.signature), false);
  assert.equal(history[0]!.reviewStatus, null);
  assert.equal(history[0]!.clientIpFingerprint, null);
  assert.equal(history[0]!.userAgentFingerprint, null);
  assert.equal((await store.getChampion(profile))?.score, 69);
  t.mock.timers.tick(6 * 3600_000);
  assert.equal((await checkpoint(ticket)).status, 422);
});

test("a missing checkpoint holds a potential record for review without losing history", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { start, end, runs, store } = fixture();
  const ticket = await start();
  t.mock.timers.tick(20_000);
  const response = await end(ticket, finish);
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.deepEqual(result, { accepted: true, updated: false, reason: "record-review", champion: null });
  assert.deepEqual(await (await end(ticket, finish)).json(), result);
  assert.equal(await store.getChampion(profile), null);
  assert.equal((await runs())[0]?.reviewStatus, "pending");
  assert.equal((await runs())[0]?.reviewReason, "missing-checkpoint");
});

test("conflicting checkpoints and contradictory telemetry cannot enter history or a public record", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { start, checkpoint, end, runs } = fixture();
  const attempts = await Promise.all(Array.from({ length: 5 }, () => start()));
  t.mock.timers.tick(10_000);
  const proofs = await Promise.all(attempts.map(async token => await (await checkpoint(token)).json() as HumanCheckpoint));
  t.mock.timers.tick(10_000);
  const corrupted = { ...proofs[0]!, observedAt: proofs[0]!.observedAt + 1 };
  assert.equal((await end(attempts[0]!, finish, corrupted)).status, 422);
  const bad = [
    { ...finish, splits: [[10_000, 10, 2, 18, 13, 0], finish.splits[1]] },
    { ...finish, splits: [mark, [18000, 11, 1, 20, 15, 0]] },
    { ...finish, splits: [mark, [14_000, 11, 1, 14, 13, 0], finish.splits[1]] },
    { ...finish, splits: [[13_000, 12, 1, 20, 15, 0], [12000, 12, 1, 20, 15, 0], finish.splits[1]] },
  ];
  for (const [i, summary] of bad.entries()) {
    assert.equal((await end(attempts[i + 1]!, summary, proofs[i + 1])).status, 422);
  }
  assert.deepEqual(await runs(), []);
});

test("malformed, noncanonical and disabled traffic never opens a database transaction", async () => {
  const { store } = fixture();
  const refuse = {
    ...store,
    async consumeRateLimit(): Promise<boolean> { return assert.fail("Unexpected SQL"); },
    async getChampion(): Promise<null> { return assert.fail("Unexpected lookup"); },
    async recordAuditEvent(): Promise<void> { return assert.fail("Unexpected audit"); },
  };
  for (const candidate of [{ ...body, mapId: "another-map" }, { ...body, controlMode: "agent" }]) {
    assert.equal((await handleSharedChampionRunStartRequest(post("start", candidate), refuse)).status, 400);
  }
  for (const summary of [{ ...finish, kills: "12" }, { ...finish, shotsHit: 1.1 },
    { ...finish, finalScore: null }, { ...finish, headshotsPerWave: ["1", 0] },
    { ...finish, splits: Array(MAX_RUN_SPLITS + 1).fill(mark) }]) {
    assert.equal((await handleSharedChampionRunFinishRequest(post("finish", {
      ...profile, summary, runToken: "malformed",
    }), refuse)).status, 400);
  }
  const blocked = await handleSharedChampionRunFinishRequest(post("finish", {
    ...profile, summary: finish, runToken: "h1.malformed",
  }), refuse);
  assert.equal(blocked.status, 404);
  const previous = process.env.SHARED_CHAMPION_ENABLE_PUBLIC_RUNS;
  process.env.SHARED_CHAMPION_ENABLE_PUBLIC_RUNS = "false";
  try {
    assert.equal((await handleSharedChampionRunStartRequest(post("start", body), refuse)).status, 503);
    assert.equal((await handleSharedChampionRunFinishRequest(post("finish", {}), refuse)).status, 503);
    assert.equal((await handleSharedChampionRunCheckpointRequest(post("checkpoint", {}))).status, 503);
  } finally {
    if (previous === undefined) delete process.env.SHARED_CHAMPION_ENABLE_PUBLIC_RUNS;
    else process.env.SHARED_CHAMPION_ENABLE_PUBLIC_RUNS = previous;
  }
});

test("checkpoint cap covers chunked bodies and never needs Postgres", async () => {
  const req = post("checkpoint", { runToken: "a".repeat(MAX_CHECKPOINT_BODY_BYTES), split: mark });
  assert.equal(req.headers.has("content-length"), false);
  assert.equal((await handleSharedChampionRunCheckpointRequest(req)).status, 413);
  const first = post("checkpoint", {});
  first.headers.set("origin", "https://other.test");
  assert.equal((await handleSharedChampionRunCheckpointRequest(first)).status, 403);
  const { handleCloudflareApi } = await import("./cloudflareApi.js");
  const { issueHumanTicket } = await import("./highScoreEvidence.js");
  const old = process.env.PRIVACY_HASH_SECRET;
  process.env.PRIVACY_HASH_SECRET = randomBytes(32).toString("hex");
  try {
    const local = post("checkpoint", { runToken: issueHumanTicket(Date.now() - 20_000), split: mark });
    local.headers.set("cf-connecting-ip", "192.0.2.22");
    const response = await handleCloudflareApi(local, "", () => assert.fail("Unexpected database"));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
  } finally {
    if (old === undefined) delete process.env.PRIVACY_HASH_SECRET;
    else process.env.PRIVACY_HASH_SECRET = old;
  }
});

test("a failed in-memory settlement restores eligibility, champion and history", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { start, end, store, checkpoint, runs } = fixture();
  const token = await start();
  t.mock.timers.tick(10_000);
  const proof = await (await checkpoint(token)).json() as HumanCheckpoint;
  t.mock.timers.tick(10_000);
  const audit = store.recordAuditEvent;
  store.recordAuditEvent = async () => { throw Error("fixture rollback"); };
  try {
    assert.equal((await end(token, finish, proof)).status, 500);
    assert.equal(await store.getChampion(profile), null);
    assert.deepEqual(await runs(), []);
  } finally { store.recordAuditEvent = audit; }
  assert.equal((await end(token, finish, proof)).status, 200);
  assert.equal((await store.getChampion(profile))?.score, 69);
});

test("partial evidence and unusual wall timing are review signals, never automatic approval", () => {
  const checkpoint: Pick<HumanCheckpoint, "observedAt" | "split"> = {
    split: [10000, 10, 1, 18, 13, 0], observedAt: 19000,
  };
  const { splits: _ignored, ...clean } = finish;
  assert.equal(assessEvidence(clean, { splits: [], checkpoint }, 0, 20_000), "sparse-splits");
  assert.equal(assessEvidence(clean, { splits: [[18000, 12, 1, 20, 15, 0]], checkpoint }, 0, 20_000), "timing-discrepancy");
});

test("Human play observations are optional, bounded and canonical on retries", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { start, end, runs } = fixture();
  const token = await start();
  const legacy = await start();
  const upper = await start();
  t.mock.timers.tick(20_000);
  const play = { damageTaken: 0, attempt: 1, returning: false, improved: true };
  for (const invalid of [null, [], true, {}, { ...play, hint: "identifier" }, { ...play, damageTaken: "0" },
      { ...play, damageTaken: -1 }, { ...play, damageTaken: 1.5 }, { ...play, damageTaken: 2_147_483_648 },
      { ...play, attempt: 0 }, { ...play, attempt: 65_536 }, { ...play, attempt: 1.5 },
      { ...play, attempt: "2" }, { ...play, improved: 1 }, { ...play, returning: "false" }]) {
    assert.equal((await end(token, { ...finish, play: invalid })).status, 400);
  }
  assert.equal((await end(token, { ...finish, play })).status, 200);
  const reordered = Object.fromEntries(Object.entries(play).reverse());
  assert.equal((await end(token, { ...finish, play: reordered })).status, 200);
  assert.equal((await end(token, { ...finish, play: { ...play, attempt: 2 } })).status, 409);
  assert.equal((await end(legacy, finish)).status, 200);
  const peak = { damageTaken: 2_147_483_647, attempt: 65_535, returning: true, improved: false };
  assert.equal((await end(upper, { ...finish, play: peak })).status, 200);
  const rows = (await runs()).map(r => r.scoreEvidence?.play);
  assert.equal(rows.length, 3);
  assert.equal(rows.filter(p => p === undefined).length, 1);
  assert.deepEqual(rows.find(p => p?.attempt === 1), play);
  assert.deepEqual(rows.find(p => p?.attempt === 65_535), peak);
});

test("request privacy signals suppress optional play evidence and never alter retry identity", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
  const { start, end, runs, store } = fixture();
  const play = { damageTaken: 112, attempt: 2, returning: true, improved: true };
  const summary = { ...finish, play };
  for (const signal of ["dnt", "sec-gpc"]) {
    const runToken = await start();
    t.mock.timers.tick(20_000);
    const req = post("finish", { runToken, ...profile, summary });
    req.headers.set(signal, "1");
    const result = await handleSharedChampionRunFinishRequest(req, store);
    assert.equal(result.status, 200);
    assert.deepEqual(await (await end(runToken, summary)).json(), await result.json());
    assert.equal((await end(runToken, finish)).status, 409);
  }
  const rows = await runs();
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.scoreEvidence?.play, undefined);
    assert.deepEqual(row.scoreEvidence?.splits, finish.splits);
  }
});

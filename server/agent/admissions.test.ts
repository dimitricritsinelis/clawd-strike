import assert from "node:assert/strict";
import test from "node:test";
import { AGENT_DAILY_LIMIT, agentDay, type VerifiedResult } from "../../apps/shared/agentRanked.js";
import { CLAIM_LEASE_MS, STARTS_PER_MINUTE, TTL_MS, createAgentStore, type AgentStorage } from "./store.js";

const midnight = Date.parse("2026-12-31T00:00:00Z");
const day = agentDay(midnight - 1);
const tomorrow = agentDay(midnight);
const start = (i: number) => ({
  day, tokenHash: "ticket" + i, playerId: String(i).padStart(64, "0"), name: "Rook" + i, ipHash: "ip" + i, seed: 738,
});
const clock = (i: number) => ({ tokenHash: start(i).tokenHash, digest: "digest" + i, minimumMs: 120_000 });
const score: VerifiedResult = {
  ticks: 7200, score: 1000, kills: 62, headshots: 10, shotsFired: 170, shotsHit: 86, endReason: "time-up",
};

// Discard and rebuild the store over the same durable data. Track actual
// point and range operations, not estimates based on HTTP requests.
function fixture() {
  const data = new Map<string, unknown>();
  const ops = { point: 0, range: 0, writes: 0, runReads: 0 };
  const storage: AgentStorage = {
    kv: {
      get<T>(key: string) {
        ops.point++;
        if (key.startsWith("run/")) ops.runReads++;
        return structuredClone(data.get(key)) as T | undefined;
      },
      put(key, value) { ops.writes++; data.set(key, structuredClone(value)); },
      delete(key) { ops.writes++; return data.delete(key); },
      *list<T>({ start, end, limit }: { start: string; end: string; limit: number }) {
        const keys = [...data.keys()].filter(key => key >= start && key < end).sort().slice(0, limit);
        for (const key of keys) {
          ops.range++;
          yield [key, structuredClone(data.get(key)) as T] as [string, T];
        }
      },
    },
    transactionSync: fn => fn(),
  };
  return { data, storage, ops };
}

test("cold admission after 5,000 simultaneous reservations reads only index pages and preserves UTC boundaries", async () => {
  let time = midnight - 1;
  const { data, storage, ops } = fixture();
  const open = () => createAgentStore(storage, () => time, "build-a");
  const store = open();
  const requests = Array.from({ length: AGENT_DAILY_LIMIT + 10 }, (_, i) => ({
    ...start(i),
    ...(i < STARTS_PER_MINUTE && { ipHash: "shared" }),
  }));
  const results = await Promise.all(requests.map(r => store.start(r)));
  assert.equal(results.filter(r => r === "started").length, AGENT_DAILY_LIMIT);
  assert.equal(results.filter(r => r === "daily_limit").length, 10);
  assert.equal(ops.writes, 3 * AGENT_DAILY_LIMIT);
  assert.equal([...data.keys()].filter(k => k.startsWith("admit/")).length, 79);
  const cold = open();
  const before = { ...ops };
  assert.equal((await cold.board(day)).rank, null);
  assert.equal(await cold.start(start(9999)), "daily_limit");
  assert.equal(ops.range, before.range, "public reads and closed days must not preload the index");
  time = midnight;
  assert.equal(await cold.start({ ...start(5001), day: tomorrow, ipHash: "shared" }), "limited");
  assert.equal(ops.range - before.range, 79);
  assert.equal(ops.runReads - before.runReads, 1, "only check the submitted ticket for a collision");
  assert.equal(ops.writes, before.writes);
  const replacement = { ...start(5001), playerId: start(1).playerId, day: tomorrow };
  assert.equal(await cold.start(replacement), "started");
  time += 120_001;
  const afterRollover = open();
  assert.equal((await afterRollover.claim(clock(1))).status, "missing");
  const claim = clock(2);
  assert.equal((await afterRollover.claim(claim)).status, "claimed");
  assert.ok(await afterRollover.settle(claim.tokenHash, claim.digest, score));
  assert.equal((await cold.board(day)).record?.score, score.score);
  assert.equal((await cold.board(tomorrow)).top.length, 0);
  assert.equal((await cold.review(day)).starts, 5000);
  assert.equal((await cold.review(tomorrow)).starts, 1);
  time += TTL_MS;
  const expired = open();
  const firstNew = { ...start(6001), day: tomorrow };
  const calls = ops.runReads;
  assert.equal(await expired.start(firstNew), "started");
  assert.equal(ops.runReads - calls, 65, "one collision check plus a single bounded sweep");
  assert.equal(expired.review(day).totals.expired, 64);
  assert.equal(expired.review(day).totals.abandoned, 63);
  assert.equal(expired.review(day).totals.verified, 1);
  assert.equal((await expired.claim(clock(99))).status, "missing");
  assert.equal(await expired.start(start(6002)), "daily_limit");
});

test("private review survives eviction and cleanup with one receipt for each public winner", async () => {
  let time = midnight - TTL_MS * 2;
  const { data, storage } = fixture();
  const db = createAgentStore(storage, () => time, "a1b2c3");
  for (let i = 0; i < 16; i++) assert.equal(await db.start(start(i)), "started");
  time += 120_000;
  const sprint = { ...score, score: 3000, sprintScore: 3000, qualified: true, pace: [0, 50, 80] };
  const overtime = { ...sprint, score: 3975, overtime: 1 };
  for (let i = 0; i < 13; i++) {
    const cmd = clock(i);
    assert.equal((await db.claim(cmd)).status, "claimed");
    assert.ok(await db.settle(cmd.tokenHash, cmd.digest, i === 0 ? sprint : { ...score, score: 100 + i }));
  }
  const extra = { ...clock(0), digest: "second", sprintDigest: clock(0).digest };
  assert.equal((await db.claim(extra)).status, "claimed");
  const invalid = clock(13), interrupted = clock(14);
  await db.claim(invalid);
  await db.settle(invalid.tokenHash, invalid.digest, null);
  await db.claim(interrupted);
  time += CLAIM_LEASE_MS;
  const resumed = createAgentStore(storage, () => time, "d4e5f6");
  assert.equal((await resumed.claim(extra)).status, "claimed");
  assert.ok(await resumed.settle(extra.tokenHash, extra.digest, overtime, extra.sprintDigest, 2));
  assert.equal((await resumed.claim(extra)).status, "cached");
  assert.equal((await resumed.claim({ ...extra, digest: "changed" })).status, "conflict");
  assert.deepEqual(resumed.review(day).top.map(row => row.proof?.digest),
    ["second", ...Array.from({ length: 9 }, (_, i) => "digest" + (12 - i))]);
  assert.equal(resumed.review(day, 0).recent?.verified, 13);
  assert.equal(resumed.review(day, 0).recent?.invalid, 1);
  assert.throws(() => resumed.review(day, 3));
  assert.throws(() => resumed.review("2026-02-30"));
  const publicJson = JSON.stringify(await resumed.board(day));
  assert(!/revision|proof|digest|d4e5f6|ticket|ipHash|playerId|generation|claimedAt|recovered/i.test(publicJson));
  time += TTL_MS;
  await resumed.start(start(16));
  const restored = createAgentStore(storage, () => time, "later");
  const report = restored.review(day);
  assert.equal(report.totals.abandoned, 1);
  assert.equal(report.totals.interrupted, 1);
  assert.equal(report.totals.invalid, 1);
  assert.equal(report.totals.expired, 16);
  assert.equal(report.totals.qualified, 1);
  assert.equal(report.totals.overtime, 1);
  assert.equal(report.totals.verified, 13);
  assert.equal(report.totals.conflict, 1);
  assert.equal(report.totals.cached, 1);
  assert.equal(report.totals.recovered, 1);
  assert.equal(report.sprint?.proof?.revision, "a1b2c3");
  assert.equal(report.sprint?.proof?.digest, clock(0).digest);
  assert.equal(report.overall?.proof?.revision, "d4e5f6");
  assert.equal(report.overall?.proof?.generation, 2);
  assert.equal(report.overall?.proof?.sprintDigest, clock(0).digest);
  assert.equal(report.overall?.proof?.digest, extra.digest);
  assert.equal(report.overall?.entry.score, overtime.score);
  assert(!data.has("run/" + clock(0).tokenHash));
  assert.equal(JSON.stringify(await restored.board(day)), publicJson);
});

test("a rolled back reservation cannot supersede an existing run in the warm index", async () => {
  let time = midnight - 1;
  const { data, storage } = fixture();
  const db = createAgentStore(storage, () => time);
  await db.start(start(1));
  const committed = new Map(data);
  const original = storage.transactionSync;
  storage.transactionSync = callback => {
    callback();
    data.clear();
    for (const [k, v] of committed) data.set(k, v);
    throw new Error("rollback");
  };
  await assert.rejects(db.start({ ...start(1), tokenHash: "replacement" }), /rollback/);
  storage.transactionSync = original;
  time += 120_000;
  assert.equal((await db.claim(clock(1))).status, "claimed");
  assert.equal(db.review(day).starts, 1);
  assert.equal((await db.claim({ ...clock(1), tokenHash: "replacement" })).status, "missing");
});

test("a cold league preserves the last committed token for out-of-order midnight arrivals", async () => {
  const time = midnight;
  const { storage } = fixture();
  const db = createAgentStore(storage, () => time);
  const early = start(1);
  const late = { ...start(2), day: tomorrow, playerId: early.playerId };
  assert.equal(await db.start(late), "started");
  assert.equal(await db.start(early), "started");
  const restored = createAgentStore(storage, () => time + 120_000);
  assert.equal((await restored.claim(clock(2))).status, "missing");
  assert.equal((await restored.claim(clock(1))).status, "claimed");
  assert.equal(restored.review(day).starts, 1);
  assert.equal(restored.review(tomorrow).starts, 1);
});

test("cutover preserves the previous address window, active ticket and numeric daily allowance", async () => {
  let now = midnight - 600_000;
  const { storage, data } = fixture();
  const input = start(5);
  const key = "run/" + input.tokenHash;
  const expiry = "expire/" + String(now).padStart(15, "0") + "/" + input.tokenHash;
  data.set("day/" + day + "/starts", 30);
  data.set("active/" + input.playerId, input.tokenHash);
  data.set("ip/" + input.ipHash, Array(30).fill(now));
  data.set(key, { ...input, started: now, slot: 30, sprint: {}, overtime: {} });
  data.set(expiry, input.tokenHash);
  const db = createAgentStore(storage, () => now);
  assert.equal(await db.start({ ...start(6), ipHash: input.ipHash }), "limited");
  now += 120_000;
  assert.equal((await db.claim(clock(5))).status, "claimed");
  assert.ok(await db.settle(input.tokenHash, clock(5).digest, score));
  now += TTL_MS;
  await db.start({ ...start(6), day: tomorrow });
  assert.equal(db.review(day).starts, 30);
  assert.equal((await db.board(day)).record?.score, score.score);
  for (const old of [expiry, key, "active/" + input.playerId, "ip/" + input.ipHash]) assert(!data.has(old));
});

test("replaced records and full-life aggregates outlive the daily board without player identities", async () => {
  let now = midnight - TTL_MS;
  const { storage, data } = fixture();
  const live = createAgentStore(storage, () => now, "release-1");
  const owners = 32;
  for (let i = 0; i < owners; i++) await live.start(start(i));
  now += 180_000;
  let expectedScore = 0;
  for (let i = 0; i < owners; i++) {
    const cmd = clock(i);
    const value = 3000 + i * 100;
    const sprint = { ...score, score: value, sprintScore: value, qualified: true };
    await live.claim(cmd);
    assert.ok(await live.settle(cmd.tokenHash, cmd.digest, sprint));
    const extra = { ...cmd, digest: "extended-" + i, sprintDigest: cmd.digest };
    const final = i === owners - 1 ? null : { ...sprint, overtime: 1, ticks: 8400, score: value + 50, kills: 70 };
    await live.claim(extra);
    assert.ok(await live.settle(extra.tokenHash, extra.digest, final, cmd.digest));
    expectedScore += final?.score ?? value;
  }
  const before = live.review(day);
  assert.equal(before.historyPages, 4);
  assert.equal(before.top.length, 10);
  assert.equal(before.overall?.entry.score, 6100);
  now += 10 * 86_400_000;
  const nextDay = agentDay(now);
  await live.start({ ...start(100), day: nextDay });
  const cold = createAgentStore(storage, () => now, "release-2");
  assert.deepEqual((await cold.board(day)).top, []);
  assert.equal(data.has("day/" + day + "/starts"), false);
  assert.equal(cold.review(day).starts, owners);
  const report = cold.review(day);
  assert.equal(report.totals.verified, owners);
  assert.equal(report.totals.qualified, owners);
  assert.equal(report.totals.overtime, owners - 1);
  assert.equal(report.totals.invalidOvertime, 1);
  assert.equal(report.totals.worldBests, 2 * owners - 1);
  assert.equal(report.totals.sprintWorldBests, owners);
  assert.equal(report.totals.personalBests, 2 * owners - 1);
  assert.equal(report.totals.dailyBests, 2 * owners - 1);
  assert.equal(report.totals.score, expectedScore);
  assert.equal(report.totals.ticks, 8400 * (owners - 1) + 7200);
  assert.equal(report.totals.kills, 70 * (owners - 1) + 62);
  assert.equal(report.totals.headshots, 10 * owners);
  assert.equal(report.totals.shotsFired, 170 * owners);
  assert.equal(report.totals.shotsHit, 86 * owners);
  const history = Array.from({ length: report.historyPages }, (_, i) => cold.history(i)).flat();
  assert.equal(history.length, 63);
  assert(history.every(r => r.revision === "release-1" && r.day === day && r.overall));
  assert.equal(history.filter(r => r.sprint).length, owners);
  assert.equal(history[1]!.digest, "extended-0");
  assert.equal(history[1]!.sprintDigest, clock(0).digest);
  assert.equal(history.at(-1)!.score, 6100);
  for (const item of [history, data.get("summary/" + day)]) {
    assert(!/playerId|token|ipHash|name|tag|tape|controls|Rook|ticket|slot/.test(JSON.stringify(item)));
  }
  assert.throws(() => cold.history(-1));
  assert.throws(() => cold.history(report.historyPages));
  assert.throws(() => cold.history(0, "wrong/season"));
  const prior = "retired-season";
  data.set("records/" + prior, data.get("records/" + report.season));
  data.set("history/" + prior + "/0", data.get("history/" + report.season + "/0"));
  assert.equal(cold.review(day, undefined, prior).historyPages, report.historyPages);
  assert.deepEqual(cold.history(0, prior), history.slice(0, 16));
  assert.deepEqual(cold.history(3, prior), history.slice(48));
});

import assert from "node:assert/strict";
import test from "node:test";
import { CLAIM_LEASE_MS, createMemoryAgentStore, STARTS_PER_MINUTE, TTL_MS } from "./store.js";
import { AGENT_DAILY_LIMIT, type VerifiedResult } from "../../apps/shared/agentRanked.js";

const day = "2026-12-30";
const playerId = "a".repeat(64);
const other = "b".repeat(64);
const start = { tokenHash: "one", playerId, name: "Kite", day, ipHash: "test", seed: 22 };
const sprint = { tokenHash: start.tokenHash, digest: "sprint", minimumMs: 120_000 };
const overtime = { ...sprint, digest: "full", sprintDigest: sprint.digest, minimumMs: 135_000 };
const bank: VerifiedResult = {
  score: 2600, sprintScore: 2600, qualified: true, pace: [0, 10, 14],
  ticks: 7200, endReason: "time-up", kills: 103, headshots: 74, shotsHit: 131, shotsFired: 181,
};
const finish: VerifiedResult = { ...bank, score: 3130, ticks: 8100, endReason: "death" };

test("only issued tickets spend the global daily allowance, even after expiration or replacement", async t => {
  const notices = t.mock.method(console, "warn", () => {});
  assert.equal(AGENT_DAILY_LIMIT, 5000);
  let now = 0;
  const db = createMemoryAgentStore(() => now);
  const begin = (i: number) => db.start({ ...start, tokenHash: String(i), ipHash: String(Math.floor(i / STARTS_PER_MINUTE)) });
  for (let i = 0; i < AGENT_DAILY_LIMIT - 1; i++) {
    assert.equal(await begin(i), "started");
    if (i === STARTS_PER_MINUTE - 1) {
      assert.equal(await db.start({ ...start, ipHash: "0" }), "limited");
      now += TTL_MS;
    }
  }
  const first = { ...start, playerId: other, ipHash: "another" };
  const race = await Promise.all([db.start(first), begin(AGENT_DAILY_LIMIT), begin(AGENT_DAILY_LIMIT + 1)]);
  assert.deepEqual(race, ["started", "daily_limit", "daily_limit"]);
  assert.equal(await db.start({ ...first, tokenHash: "denied" }), "daily_limit");
  // A denied start must not revoke the last slot. A flight crossing midnight
  // keeps its original day and doesn't charge tomorrow's allowance.
  const tomorrow = "2026-12-31";
  assert.equal(await db.start({ ...start, day: tomorrow, tokenHash: "tomorrow" }), "started");
  now += sprint.minimumMs;
  assert.equal((await db.claim(sprint)).status, "claimed");
  assert.ok(await db.settle(sprint.tokenHash, sprint.digest, bank));
  assert.equal((await db.board(day, other)).rank, 1);
  assert.equal((await db.board(tomorrow, other)).rank, null);
  assert.equal(await begin(AGENT_DAILY_LIMIT + 2), "daily_limit");
  assert.deepEqual(notices.mock.calls.map(call => call.arguments), [3750, 4500, 5000].map(starts => [
    "[ranked-capacity]", { day, starts, limit: 5000 },
  ]));
});

test("the sprint is banked first and its replay prefix can earn one overtime score", async () => {
  let now = 0;
  const db = createMemoryAgentStore(() => now);
  assert.equal(await db.start(start), "started");
  now = 120_000;
  assert.equal((await db.claim({ ...overtime, minimumMs: 0 })).status, "conflict");
  assert.equal((await db.claim(sprint)).status, "claimed");
  assert.equal((await db.claim(overtime)).status, "pending");
  assert.ok(await db.settle(start.tokenHash, sprint.digest, bank));
  assert.equal((await db.claim(overtime)).status, "early");
  const sprintEntry = { score: bank.score, name: start.name, tag: playerId.slice(0, 8) };
  assert.deepEqual(await db.board(day, playerId), {
    day, personalBest: bank.score, dailyBest: bank.score, top: [sprintEntry], rank: 1, record: sprintEntry,
    sprintBest: bank.score, sprintRecord: sprintEntry, personalPace: bank.pace,
  });
  now = 135_000;
  assert.equal((await db.claim({ ...overtime, sprintDigest: "wrong" })).status, "conflict");
  assert.equal((await db.claim(overtime)).status, "claimed");
  assert.equal((await db.claim(overtime)).status, "pending");
  assert.equal((await db.claim({ ...overtime, digest: "new" })).status, "conflict");
  assert.equal(await db.settle(start.tokenHash, overtime.digest, finish, "wrong"), false);
  assert.equal(await db.settle(start.tokenHash, overtime.digest, { ...finish, sprintScore: 2700 }, sprint.digest), false);
  assert.ok(await db.settle(start.tokenHash, overtime.digest, finish, sprint.digest));
  assert.equal(await db.settle(start.tokenHash, overtime.digest, finish, sprint.digest), false);
  const entry = { ...sprintEntry, score: finish.score };
  const board = await db.board(day, playerId);
  assert.deepEqual(board, {
    day, personalBest: finish.score, dailyBest: finish.score, rank: 1, top: [entry], record: entry,
    sprintBest: bank.score, sprintRecord: sprintEntry, personalPace: bank.pace,
  });
  assert.equal((await db.board(day)).personalPace, undefined);
  assert.equal((await db.board(day, other)).personalPace, undefined);
  board.personalPace![1] = 99;
  assert.deepEqual((await db.board(day, playerId)).personalPace, bank.pace);
  assert.equal(await db.start({ ...start, tokenHash: "another" }), "started");
  for (const [claim, result] of [[sprint, bank], [overtime, finish]] as const) {
    assert.deepEqual(await db.claim(claim), {
      status: "cached", seed: start.seed, day, playerId, result,
    });
  }
  now = TTL_MS;
  assert.equal((await db.claim(overtime)).status, "missing");
  assert.equal((await db.claim(sprint)).status, "missing");
  assert.equal((await db.board(day, playerId)).personalBest, finish.score);
});

test("a new life cancels eligibility for unsettled overtime and preserves a valid sprint", async () => {
  for (const claimFirst of [false, true]) {
    let now = 0;
    const db = createMemoryAgentStore(() => now);
    await db.start(start);
    now += 150_000;
    assert.equal((await db.claim(sprint)).status, "claimed");
    assert.ok(await db.settle(start.tokenHash, sprint.digest, bank));
    if (claimFirst) assert.equal((await db.claim(overtime)).status, "claimed");
    await db.start({ ...start, tokenHash: "two" });
    assert.equal((await db.claim(overtime)).status, "missing");
    assert.equal(await db.settle(start.tokenHash, overtime.digest, finish, sprint.digest), false);
    assert.equal((await db.claim(sprint)).status, "cached");
    assert.equal((await db.board(day, playerId)).personalBest, bank.score);
  }
});

test("invalid or unqualified replays cannot continue and a failed extension never erases a sprint", async () => {
  for (const result of [null, { ...bank, qualified: false }, bank]) {
    let now = 0;
    const db = createMemoryAgentStore(() => now);
    await db.start(start);
    now += 150_000;
    assert.equal((await db.claim(sprint)).status, "claimed");
    assert.ok(await db.settle(start.tokenHash, sprint.digest, result));
    if (result?.qualified) {
      assert.equal((await db.claim(overtime)).status, "claimed");
      assert.ok(await db.settle(start.tokenHash, overtime.digest, null, sprint.digest));
      assert.deepEqual(await db.claim(overtime), { status: "cached", seed: start.seed, day, playerId, result: null });
    } else {
      assert.equal((await db.claim(overtime)).status, "conflict");
    }
    const bests = await db.board(day, playerId);
    assert.equal(bests.personalBest, result?.score ?? null);
    assert.equal(bests.sprintBest, result?.score ?? null);
  }
});

test("a later sprint best cannot replace the higher overall run's name, model or pace", async () => {
  let now = 0;
  const db = createMemoryAgentStore(() => now);
  await db.start({ ...start, model: "Gemini 3 Pro" });
  now += 150_000;
  await db.claim(sprint);
  await db.settle(start.tokenHash, sprint.digest, bank);
  await db.claim(overtime);
  await db.settle(start.tokenHash, overtime.digest, finish, sprint.digest);
  const tomorrow = "2026-12-31";
  const newer = { ...bank, score: 3000, sprintScore: 3000, pace: [0, 7] };
  for (const [name, model] of [["Swift", "GPT-5.3 Codex"], ["Falcon", "Claude Sonnet 4.6"]] as const) {
    await db.start({ ...start, name, model, tokenHash: name, day: tomorrow });
    now += 120_000;
    await db.claim({ ...sprint, tokenHash: name });
    assert.ok(await db.settle(name, sprint.digest, newer));
  }
  const board = await db.board(tomorrow, playerId);
  assert.equal(board.record?.name, start.name);
  assert.equal(board.record?.model, "Gemini 3 Pro");
  assert.equal((await db.board(day)).top[0]?.model, "Gemini 3 Pro");
  assert.equal((await db.board(tomorrow)).top[0]?.model, "GPT-5.3 Codex");
  assert.equal(board.dailyBest, 3000);
  assert.equal(board.personalBest, finish.score);
  assert.equal(board.sprintBest, 3000);
  assert.equal(board.sprintRecord?.name, "Swift");
  assert.equal(board.sprintRecord?.model, "GPT-5.3 Codex");
  assert.deepEqual(board.personalPace, bank.pace);
  assert.equal((await db.board(day, playerId)).dailyBest, finish.score);
});

test("pace starts at zero, stays monotonic and cannot exceed the first 120 seconds or sprint score", async () => {
  let now = 0;
  const db = createMemoryAgentStore(() => now);
  await db.start(start);
  now = 120_000;
  await db.claim(sprint);
  for (const pace of [[], [1], [0, 2, 1], [0, NaN], [0, 1.5], [0, bank.score + 1], Array<number>(122).fill(0)]) {
    await assert.rejects(db.settle(start.tokenHash, sprint.digest, { ...bank, pace }), /score history/);
  }
  assert.equal((await db.board(day)).record, null);
  const pace = Array.from({ length: 121 }, (_, second) => 2 * second);
  assert.ok(await db.settle(start.tokenHash, sprint.digest, { ...bank, pace }));
  assert.deepEqual((await db.board(day, playerId)).personalPace, pace);
});

test("daily slots follow installations, not names or tag prefixes, through ties, improvements and retention", async () => {
  let now = Date.parse(day);
  const db = createMemoryAgentStore(() => now);
  const id = (i: number) => "12345678" + String(i).padStart(56, "0");
  let token = 0;
  const earn = async (i: number, score: number, date = day) => {
    const tokenHash = String(++token);
    const request = { ...start, tokenHash, day: date, name: "Rook" + i, ipHash: id(i), playerId: id(i) };
    assert.equal(await db.start(request), "started");
    const digest = "test-" + token;
    assert.equal((await db.claim({ tokenHash, digest, minimumMs: 0 })).status, "claimed");
    assert.ok(await db.settle(tokenHash, digest, { ...bank, qualified: false, score, sprintScore: score, pace: [0, score] }));
  };
  for (let i = 0; i < 20; i++) await earn(i, i * 100);
  await earn(0, 1900);
  await earn(3, 2100);
  await earn(16, 2150);
  await earn(3, 2050);
  const board = await db.board(day, id(0));
  assert.equal(board.dailyBest, 1900);
  assert.equal(board.rank, 4);
  assert.deepEqual(board.top.map(e => e.name),
    [16, 3, 19, 0, 18, 17, 15, 14, 13, 12].map(i => "Rook" + i));
  const view = await db.board(day);
  assert.equal(view.personalBest, null);
  assert.equal(view.personalPace, undefined);
  view.top[0]!.score = 0;
  assert.equal((await db.board(day)).top[0]!.score, 2150);

  for (let i = 1; i <= 8; i++) {
    now += 86_400_000;
    const nextDay = new Date(now).toISOString().slice(0, 10);
    await earn(0, 1, nextDay);
    const today = await db.board(nextDay, id(0));
    assert.equal(today.rank, 1);
    assert.equal(today.dailyBest, 1);
    assert.equal(today.personalBest, 1900);
    assert.equal(today.sprintRecord?.score, 2150);
    assert.equal((await db.board(day, id(0))).rank, i <= 7 ? 4 : null);
  }
});

test("an identical recording can recover once per phase, fencing both old verifiers", async () => {
  let now = 0;
  const db = createMemoryAgentStore(() => now);
  await db.start(start);
  now = overtime.minimumMs;
  for (const [command, outcome] of [[sprint, bank], [overtime, finish]] as const) {
    const initial = await db.claim(command);
    assert.equal(initial.status, "claimed");
    assert.equal(initial.generation, 1);
    now += CLAIM_LEASE_MS - 1;
    assert.deepEqual(await db.claim(command), { status: "pending", reclaimAfter: 2 });
    now++;
    assert.equal((await db.claim({ ...command, digest: "different" })).status, "conflict");
    const race = await Promise.all(Array.from({ length: 12 }, () => db.claim(command)));
    assert.equal(race.filter(r => r.status === "claimed" && r.generation === 2).length, 1);
    assert.equal(race.filter(r => r.status === "pending").length, 11);
    const prefix = "sprintDigest" in command ? command.sprintDigest : undefined;
    assert.equal(await db.settle(command.tokenHash, command.digest, outcome, prefix, initial.generation), false);
    assert.equal(await db.settle(command.tokenHash, command.digest, outcome, prefix, 2), true);
    assert.equal(await db.settle(command.tokenHash, command.digest, outcome, prefix, 2), false);
    assert.equal((await db.claim(command)).status, "cached");
  }
  assert.equal((await db.board(day, playerId)).personalBest, finish.score);
});

test("an abandoned second lease cannot trigger repeated simulations or erase the sprint", async () => {
  let now = 0;
  const db = createMemoryAgentStore(() => now);
  await db.start(start);
  now = overtime.minimumMs;
  await db.claim(sprint);
  assert(await db.settle(sprint.tokenHash, sprint.digest, bank));
  assert.equal((await db.claim(overtime)).status, "claimed");
  now += CLAIM_LEASE_MS;
  assert.equal((await db.claim(overtime)).status, "claimed");
  now += CLAIM_LEASE_MS;
  assert.equal((await db.claim(overtime)).status, "exhausted");
  assert.equal(await db.settle(start.tokenHash, overtime.digest, finish, sprint.digest, 2), false);
  assert.equal((await db.claim({ ...overtime, digest: "other" })).status, "conflict");
  assert.equal((await db.board(day, playerId)).personalBest, bank.score);
  assert.equal((await db.claim(sprint)).status, "cached");
});

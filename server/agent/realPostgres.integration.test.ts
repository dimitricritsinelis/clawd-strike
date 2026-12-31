import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { AGENT_DAILY_LIMIT } from "../../apps/shared/agentRanked.js";
import { createTestDatabase } from "./testDatabase.js";
import { createPostgresAgentStore } from "./postgres.js";
import { STARTS_PER_MINUTE, TTL_MS } from "./store.js";

const explicit = process.env.TEST_POSTGRES_URL;
if (process.env.REQUIRE_TEST_POSTGRES === "1" && !explicit) throw new Error("An isolated TEST_POSTGRES_URL is required.");
const id = () => randomBytes(32).toString("hex");
const result = { score: 110, kills: 11, headshots: 10, ticks: 450, shotsHit: 14, shotsFired: 22, endReason: "death" } as const;

test("Agent rehearsal accepts only a disposable local database", async () => {
  for (const url of ["postgres://db.example/clawdstrike_test", "postgres://localhost/production",
    "postgres://localhost/clawdstrike_test?host=remote"]) await assert.rejects(createTestDatabase(url), /local/);
});

test("PostgreSQL grants the final daily slots once across connections and preserves them across cleanup", {
  skip: explicit ? false : "TEST_POSTGRES_URL is not set", timeout: 60_000,
}, async () => {
  const url = await createTestDatabase(explicit!);
  const pool = new Pool({ connectionString: url.toString(), max: 12 });
  try {
    const migration = await readFile(new URL("./migration.sql", import.meta.url), "utf8");
    await pool.query(migration);
    const db = createPostgresAgentStore(pool);
    const day = new Date().toISOString().slice(0, 10);
    const next = new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10);
    const issue = () => ({ playerId: id(), ipHash: id(), tokenHash: id(), day, seed: 1, name: "Kite" });
    const count = async (d: string) => (await pool.query<{ starts: number }>(
      "SELECT starts FROM agent_fps_days WHERE day = $1", [d])).rows[0]?.starts;
    // A single invalid ticket must roll back both counters and the old ticket.
    const initial = issue();
    assert.equal(await db.start(initial), "started");
    await assert.rejects(db.start({ ...issue(), playerId: initial.playerId, seed: 0 }), { code: "23514" });
    assert.equal(await count(day), 1);
    assert.equal(await db.start({ ...initial, tokenHash: id() }), "started");
    assert.equal(await count(day), 2);
    const busyIp = id();
    const traffic = await Promise.all(Array.from({ length: STARTS_PER_MINUTE + 3 },
      () => db.start({ ...issue(), ipHash: busyIp })));
    assert.equal(traffic.filter(s => s === "limited").length, 3);
    assert.equal(await count(day), STARTS_PER_MINUTE + 2);
    await pool.query("UPDATE agent_fps_days SET starts = $1 WHERE day = $2", [AGENT_DAILY_LIMIT - 3, day]);
    const tickets = Array.from({ length: 48 }, issue);
    const statuses = await Promise.all(tickets.map(ticket => db.start(ticket)));
    const accepted = tickets.filter((_ticket, i) => statuses[i] === "started");
    assert.equal(accepted.length, 3);
    assert.equal(statuses.filter(s => s === "daily_limit").length, 45);
    assert.equal(await count(day), AGENT_DAILY_LIMIT);
    // Exhaustion is read-only and leaves in-flight tickets valid.
    const denied = { ...issue(), playerId: accepted[0]!.playerId };
    assert.equal(await db.start(denied), "daily_limit");
    assert.equal((await pool.query("SELECT 1 FROM agent_fps_starts WHERE ip_hash = $1", [denied.ipHash])).rowCount, 0);
    const claim = { tokenHash: accepted[0]!.tokenHash, digest: id(), minimumMs: 0 };
    assert.equal((await db.claim(claim)).status, "claimed");
    assert.ok(await db.settle(claim.tokenHash, claim.digest, result));
    assert.equal((await db.claim(claim)).status, "cached");
    await pool.query("DELETE FROM agent_fps_runs");
    await pool.query(migration);
    const fresh = createPostgresAgentStore(pool);
    assert.equal(await fresh.start(issue()), "daily_limit");
    assert.equal(await fresh.start({ ...issue(), day: next }), "started");
    assert.equal(await count(next), 1);
    assert.equal(await count(day), AGENT_DAILY_LIMIT);
  } finally { await pool.end(); }
});

test("PostgreSQL seals once, retains strict records, recovers replies and rolls back partial writes", {
  skip: explicit ? false : "TEST_POSTGRES_URL is not set", timeout: 60_000,
}, async () => {
  const url = await createTestDatabase(explicit!);
  const pool = new Pool({ connectionString: url.toString(), max: 12 });
  try {
    const migration = await readFile(new URL("./migration.sql", import.meta.url), "utf8");
    await pool.query(migration);
    await pool.query(migration);
    const db = createPostgresAgentStore(pool);
    const playerId = id(), day = new Date().toISOString().slice(0,10);
    const run = () => ({ playerId, ipHash: id(), tokenHash: id(), name: "Rook", day, seed: 4294967295 });
    const ticket = run();
    assert.equal(await db.start({ ...run(), model: "Superseded" }), "started");
    assert.equal(await db.start(ticket), "started");
    const command = { tokenHash: ticket.tokenHash, digest: id(), minimumMs: 0 };
    assert.equal((await db.claim({ ...command, minimumMs: 90_000 })).status, "early");
    const race = await Promise.all(Array.from({length: 24}, () => db.claim(command)));
    const winner = race.filter(r => r.status === "claimed");
    assert.equal(winner.length, 1);
    assert.ok(race.filter(r => r.status === "pending").length === 23);
    assert.equal((await db.claim({ ...command, digest: id() })).status, "conflict");
    const settle = (score: number) => db.settle(command.tokenHash, command.digest, { ...result, score });
    await assert.rejects(settle(-1), {code:"23514"});
    assert.equal((await db.board(day)).record, null);
    assert.equal((await db.claim(command)).status, "pending");
    assert.equal((await Promise.all([settle(110),settle(110)])).filter(Boolean).length, 1);
    const replay = await db.claim(command);
    assert.equal(replay.status, "cached");
    if (replay.status === "cached") {
      assert.deepEqual(replay.result, result);
      assert.equal(replay.seed, ticket.seed);
    }
    const finish = async (person: string, score: number, name: string) => {
      const candidate = { ...run(), name, playerId: person }, digest = id();
      assert.equal(await db.start(candidate), "started");
      assert.equal((await db.claim({ tokenHash: candidate.tokenHash, digest, minimumMs: 0 })).status, "claimed");
      assert.equal(await db.settle(candidate.tokenHash, digest, { ...result, score }), true);
    };
    const other = id();
    await finish(other, 110, "Falcon");
    await finish(playerId, 90, "Changed");
    assert.equal((await db.board(day, other)).rank, 2);
    assert.equal((await db.board(day, playerId)).record?.name, "Rook");
    assert.deepEqual((await db.board(day)).top[0], { name: "Rook", score: 110, tag: playerId.slice(0, 8) });
    await finish(other, 112, "Falcon");
    assert.equal((await db.board(day, playerId)).rank, 2);
    assert.equal((await db.board(day, other)).personalBest, 112);
    const ipHash = id();
    const statuses = await Promise.all(Array.from({length: 42}, () => db.start({ ...run(), ipHash, playerId: id() })));
    assert.equal(statuses.filter(s => s === "started").length, STARTS_PER_MINUTE);
    const last = run();
    await db.start(last);
    await pool.query("UPDATE agent_fps_runs SET started_at = now() - $2 * interval '1 millisecond' WHERE token_hash = $1",
      [last.tokenHash, TTL_MS + 1]);
    assert.equal((await db.claim({ ...command, tokenHash: last.tokenHash })).status, "missing");
  } finally { await pool.end(); }
});

test("PostgreSQL banks the sprint and grants a single matching overtime settlement", {
  skip: explicit ? false : "TEST_POSTGRES_URL is not set", timeout: 60_000,
}, async () => {
  const url = await createTestDatabase(explicit!);
  const pool = new Pool({ connectionString: url.toString(), max: 12 });
  try {
    const migration = await readFile(new URL("./migration.sql", import.meta.url), "utf8");
    await pool.query(migration);
    const db = createPostgresAgentStore(pool);
    const day = new Date().toISOString().slice(0, 10), playerId = id();
    await pool.query(`INSERT INTO agent_fps_bests (season, day, player_id, name, score, earned_at)
                      VALUES ('bazaar-fps-v2', NULL, $1, 'Veteran', 6000, now())`, [playerId]);
    await pool.query(migration);
    assert.equal((await db.board(day, playerId)).personalBest, null);
    const begin = async (name: string, model?: string) => {
      const tokenHash = id();
      await db.start({ name, ...(model && { model }), tokenHash, day, playerId, ipHash: id(), seed: 12 });
      const sprint = { tokenHash, digest: id(), minimumMs: 0 };
      const overtime = { ...sprint, digest: id(), sprintDigest: sprint.digest };
      assert.equal((await db.claim(sprint)).status, "claimed");
      return { sprint, overtime };
    };
    const { sprint, overtime } = await begin("Kite", "Gemini 3 Pro");
    const pace = [0, 2, 8, 12];
    const bank = { ...result, score: 2600, sprintScore: 2600, qualified: true, pace, ticks: 7200, endReason: "time-up" as const };
    const final = { ...result, score: 3010, sprintScore: 2600, ticks: 7900 };
    assert.equal((await db.claim(overtime)).status, "pending");
    assert.equal(await db.settle(sprint.tokenHash, sprint.digest, bank), true);
    assert.equal((await db.claim({ ...overtime, sprintDigest: id() })).status, "conflict");
    assert.equal((await db.claim({ ...overtime, minimumMs: 130_000 })).status, "early");
    const race = await Promise.all(Array.from({ length: 12 }, () => db.claim(overtime)));
    assert.equal(race.filter(r => r.status === "claimed").length, 1);
    assert.equal(race.filter(r => r.status === "pending").length, 11);
    assert.equal((await db.claim({ ...overtime, digest: id() })).status, "conflict");
    const settle = () => db.settle(sprint.tokenHash, overtime.digest, final, sprint.digest);
    assert.equal(await db.settle(sprint.tokenHash, overtime.digest, final, id()), false);
    assert.equal(await db.settle(sprint.tokenHash, overtime.digest, { ...final, sprintScore: 10 }, sprint.digest), false);
    assert.equal((await Promise.all([settle(), settle()])).filter(Boolean).length, 1);
    const board = await db.board(day, playerId);
    assert.equal(board.personalBest, final.score);
    assert.equal(board.dailyBest, final.score);
    assert.equal(board.record?.score, final.score);
    assert.equal(board.record?.model, "Gemini 3 Pro");
    assert.equal(board.top[0]?.model, "Gemini 3 Pro");
    assert.equal(board.sprintBest, bank.score);
    assert.equal(board.sprintRecord?.score, bank.score);
    assert.deepEqual(board.personalPace, pace);
    assert.equal((await db.board(day, id())).personalPace, undefined);
    assert.equal((await db.board(day)).personalPace, undefined);

    const next = await begin("Rook", "GPT-5.3 Codex");
    for (const [cmd, expected] of [[sprint, bank], [overtime, final]] as const) {
      assert.deepEqual(await db.claim(cmd), { status: "cached", day, seed: 12, playerId, result: expected });
    }
    await db.settle(next.sprint.tokenHash, next.sprint.digest, { ...bank, score: 2900, sprintScore: 2900, pace: [0, 10] });
    const betterSprint = await db.board(day, playerId);
    assert.equal(betterSprint.sprintRecord?.name, "Rook");
    assert.equal(betterSprint.sprintRecord?.model, "GPT-5.3 Codex");
    assert.equal(betterSprint.top[0]?.model, "Gemini 3 Pro");
    assert.equal(betterSprint.sprintBest, 2900);
    assert.equal(betterSprint.record?.name, "Kite");
    assert.deepEqual(betterSprint.personalPace, pace);
    assert.equal((await db.claim(next.overtime)).status, "claimed");
    const failed = await begin("Gale");
    assert.equal((await db.claim(next.overtime)).status, "missing");
    assert.equal(await db.settle(next.sprint.tokenHash, next.overtime.digest,
      { ...final, sprintScore: 2900, score: 4000 }, next.sprint.digest), false);
    await db.settle(failed.sprint.tokenHash, failed.sprint.digest, { ...bank, qualified: false });
    assert.equal((await db.claim(failed.overtime)).status, "conflict");
    assert.deepEqual(await db.board(day, playerId), betterSprint);
    const invalid = await begin("Jet");
    await db.settle(invalid.sprint.tokenHash, invalid.sprint.digest, bank);
    assert.equal((await db.claim(invalid.overtime)).status, "claimed");
    assert.ok(await db.settle(invalid.sprint.tokenHash, invalid.overtime.digest, null, invalid.sprint.digest));
    assert.deepEqual(await db.claim(invalid.overtime), { status: "cached", seed: 12, playerId, day, result: null });
    assert.deepEqual(await db.board(day, playerId), betterSprint);
  } finally { await pool.end(); }
});

test("PostgreSQL reclaims one expired lease per leg and preserves verified evidence across cleanup", {
  skip: explicit ? false : "TEST_POSTGRES_URL is not set", timeout: 60_000,
}, async () => {
  const url = await createTestDatabase(explicit!);
  const pool = new Pool({ connectionString: url.toString(), max: 8 });
  try {
    const migration = await readFile(new URL("./migration.sql", import.meta.url), "utf8");
    await pool.query(migration);
    const db = createPostgresAgentStore(pool, "game-revision");
    const day = new Date().toISOString().slice(0, 10);
    const tokenHash = id(), playerId = id();
    assert.equal(await db.start({ day, tokenHash, playerId, ipHash: id(), seed: 738, name: "Kite" }), "started");
    const sprint = { tokenHash, digest: id(), minimumMs: 0 };
    const overtime = { ...sprint, digest: id(), sprintDigest: sprint.digest };
    const saved = { ...result, score: 2700, sprintScore: 2700, qualified: true };
    const final = { ...saved, score: 3000 };
    for (const [leg, outcome] of [[sprint, saved], [overtime, final]] as const) {
      const extra = "sprintDigest" in leg;
      const prefix = extra ? sprint.digest : undefined;
      const claimed = await db.claim(leg);
      assert.equal(claimed.status, "claimed");
      assert.equal(claimed.generation, 1);
      const waiting = await db.claim(leg);
      assert.equal(waiting.status, "pending");
      assert.ok(waiting.reclaimAfter && waiting.reclaimAfter >= 2 && waiting.reclaimAfter <= 40);
      await pool.query(extra
        ? "UPDATE agent_fps_runs SET overtime_claimed_at=now()-interval '41 seconds' WHERE token_hash=$1"
        : "UPDATE agent_fps_runs SET claimed_at=now()-interval '41 seconds' WHERE token_hash=$1", [tokenHash]);
      assert.equal((await db.claim({ ...leg, digest: id() })).status, "conflict");
      const race = await Promise.all(Array.from({ length: 16 }, () => db.claim(leg)));
      assert.equal(race.filter(r => r.status === "claimed" && r.generation === 2).length, 1);
      assert.equal(race.filter(r => r.status === "pending").length, 15);
      assert.equal(await db.settle(tokenHash, leg.digest, outcome, prefix, claimed.generation), false);
      assert.ok(await db.settle(tokenHash, leg.digest, outcome, prefix, 2));
      assert.equal((await db.claim(leg)).status, "cached");
    }
    await pool.query("DELETE FROM agent_fps_runs WHERE token_hash=$1", [tokenHash]);
    const { rows } = await pool.query("SELECT proof FROM agent_fps_bests WHERE player_id=$1", [playerId]);
    assert.equal(rows.length, 2);
    assert(rows.every(r => r.proof.revision === "game-revision" && r.proof.digest === overtime.digest &&
      r.proof.sprintDigest === sprint.digest && r.proof.generation === 2));
    assert.equal((await pool.query("SELECT proof FROM agent_fps_sprints WHERE player_id=$1", [playerId])).rows[0].proof.digest, sprint.digest);
    const review = (await pool.query("SELECT starts,verified,qualified,overtime_verified,recovered FROM agent_fps_days WHERE day=$1", [day])).rows[0];
    assert.deepEqual(review, { starts: 1, verified: 1, qualified: 1, overtime_verified: 1, recovered: 2 });
    const board = await db.board(day, playerId);
    assert.equal(board.personalBest, final.score);
    assert.equal(JSON.stringify(board).includes(overtime.digest), false);
    const another = { ...sprint, tokenHash: id(), digest: id() };
    await db.start({ ...another, name: "Kite", day, playerId, ipHash: id(), seed: 738 });
    const abandon = async () => {
      assert.equal((await db.claim(another)).status, "claimed");
      await pool.query("UPDATE agent_fps_runs SET claimed_at=now()-interval '41 seconds' WHERE token_hash=$1", [another.tokenHash]);
    };
    await abandon();
    await abandon();
    assert.equal((await db.claim(another)).status, "exhausted");
    assert.equal(await db.settle(another.tokenHash, another.digest, saved, undefined, 2), false);
    assert.deepEqual(await db.board(day, playerId), board);
  } finally { await pool.end(); }
});

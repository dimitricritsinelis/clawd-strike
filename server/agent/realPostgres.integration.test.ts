import assert from "node:assert/strict";
import test from "node:test";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Pool } from "pg";
import { createTestDatabase } from "./testDatabase.js";
import { createPostgresAgentStore } from "./postgres.js";
import { STARTS_PER_MINUTE } from "./store.js";

const explicit = process.env.TEST_POSTGRES_URL;
if (process.env.REQUIRE_TEST_POSTGRES === "1" && !explicit) throw new Error("An isolated TEST_POSTGRES_URL is required.");
const id = () => randomBytes(32).toString("hex");
const result = { score: 110, kills: 11, headshots: 10, ticks: 450, shotsHit: 14, shotsFired: 22, endReason: "death" } as const;

test("Agent rehearsal accepts only a disposable local database", async () => {
  for (const url of ["postgres://db.example/clawdstrike_test", "postgres://localhost/production",
    "postgres://localhost/clawdstrike_test?host=remote"]) await assert.rejects(createTestDatabase(url), /local/);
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
    await finish(other, 112, "Falcon");
    assert.equal((await db.board(day, playerId)).rank, 2);
    assert.equal((await db.board(day, other)).personalBest, 112);
    const ipHash = id();
    const statuses = await Promise.all(Array.from({length: 42}, () => db.start({ ...run(), ipHash, playerId: id() })));
    assert.equal(statuses.filter(s => s === "started").length, STARTS_PER_MINUTE);
    const last = run();
    await db.start(last);
    await pool.query("UPDATE agent_fps_runs SET started_at = now() - interval '6 minutes' WHERE token_hash = $1", [last.tokenHash]);
    assert.equal((await db.claim({ ...command, tokenHash: last.tokenHash })).status, "missing");
  } finally { await pool.end(); }
});

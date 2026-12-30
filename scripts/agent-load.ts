// Rehearse a population of two-minute ranked lives without opening browsers.
// All tickets, inputs, simulations, leaderboards and readbacks are real. Only
// the disposable store pins its seed to the fixture's captured encounter.
import assert from "node:assert/strict";
import { build } from "esbuild";
import { availableParallelism } from "node:os";
import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { Worker, workerData, parentPort } from "node:worker_threads";
import { Pool } from "pg";
import { AGENT_SEASON, type Receipt, type Ticket } from "../apps/shared/agentRanked.js";
import { ASSAULT_DURATION_S } from "../apps/shared/agentAssault.js";
import { handleAgentRequest } from "../server/agent/api.js";
import { createPostgresAgentStore } from "../server/agent/postgres.js";
import { createTestDatabase } from "../server/agent/testDatabase.js";
import tape from "../server/agent/fixtures/seed-738.json" with { type: "json" };

const total = 1000;
const duration = ASSAULT_DURATION_S * 1000;
const span = duration - 4000;
const threads = Math.min(8, availableParallelism());
const origin = "https://local.test";
type Stats = { first: number; last: number; openMs: number; verifyMs: number; lateMs: number };

export async function shard() {
  const { url, index, begin } = workerData as { url: string; index: number; begin: number };
  const pool = new Pool({ connectionString: url, max: 2 });
  const pg = createPostgresAgentStore(pool);
  const store = { ...pg, start: (request: Parameters<typeof pg.start>[0]) => pg.start({ ...request, seed: 738 }) };
  const play = async (i: number): Promise<Stats> => {
    await delay(Math.max(0, begin + i * span / total - Date.now()));
    const ip = "192.0." + (i >> 8) + "." + (i % 256);
    const headers = { "content-type": "application/json", origin, "x-forwarded-for": ip };
    async function send<T>(body: object): Promise<T> {
      const req = new Request(origin + "/api/agent", {
        method: "POST", headers, body: JSON.stringify({ season: AGENT_SEASON, ...body }),
      });
      const response = await handleAgentRequest(req, store);
      assert.equal(response.status, 200, "Agent load request failed");
      return await response.json() as T;
    }
    const opened = Date.now();
    const { token, standing } = await send<Ticket>({
      op: "start", key: randomBytes(32).toString("hex"), name: "Rook" + i,
    });
    assert.equal(standing.personalBest, null);
    const first = Date.now();
    await delay(duration);
    const last = Date.now();
    const proof = await send<Receipt>({ op: "finish", token, tape });
    const verifyMs = Date.now() - last;
    assert.equal(proof.result.score, 1642);
    assert.equal(proof.result.ticks, 7200);
    assert.equal(proof.standing.personalBest, 1642);
    assert.equal(proof.standing.dailyBest, 1642);
    assert.ok(proof.standing.rank && proof.standing.rank <= total);
    return { first, last, openMs: first - opened, verifyMs, lateMs: last - first - duration };
  };
  try {
    const runs = [];
    for (let i = index; i < total; i += threads) runs.push(play(i));
    const results = await Promise.allSettled(runs);
    parentPort!.postMessage(results.flatMap(r => r.status === "fulfilled" ? [r.value] : []));
  } finally { await pool.end(); }
}

async function main() {
  const db = await createTestDatabase(process.env.TEST_POSTGRES_URL ?? "");
  const pool = new Pool({ connectionString: db.toString(), max: 1 });
  try {
    await pool.query(await readFile(new URL("../server/agent/migration.sql", import.meta.url), "utf8"));
    // Bundle each local isolate with the same compiler/target as the Worker.
    // Do not measure the development TypeScript loader or repeated module I/O.
    const bundle = await build({
      stdin: { contents: 'import { shard } from "./scripts/agent-load.ts"; void shard();', resolveDir: process.cwd() },
      bundle: true, write: false, platform: "node", format: "cjs", target: "es2022",
      external: ["pg", "esbuild"], define: { "import.meta.url": JSON.stringify(import.meta.url) },
    });
    const begin = Date.now() + 6000;
    const secret = randomBytes(32).toString("hex");
    const workers = Array.from({ length: threads }, (_, index) => new Worker(
      bundle.outputFiles[0]!.text,
      { eval: true, workerData: { index, begin, url: db.toString() },
        env: { NODE_ENV: "test", PRIVACY_HASH_SECRET: secret } },
    ));
    const results = await Promise.all(workers.map(async worker => (await once(worker, "message"))[0] as Stats[]));
    const all = results.flat();
    const ms = (key: "openMs" | "verifyMs" | "lateMs") => {
      const values = all.map(s => s[key]).sort((a,b) => a - b);
      const at = (p: number) => values[Math.ceil(p * values.length) - 1];
      return { p50: at(.5), p95: at(.95), p99: at(.99), max: at(1) };
    };
    const overlap = Math.min(...all.map(s => s.last)) - Math.max(...all.map(s => s.first));
    const count = (await pool.query("SELECT count(*)::int AS n FROM agent_fps_bests WHERE day IS NULL")).rows[0].n;
    console.log(JSON.stringify({
      scope: "Full 120s input recording, local API and PostgreSQL. No edge traffic or rendering.",
      threads, scheduled: total, finished: all.length, stored: count, overlapMs: overlap,
      openMs: ms("openMs"), verifyMs: ms("verifyMs"), queueDelayMs: ms("lateMs"),
    }, null, 2));
    assert.equal(all.length, total);
    assert.equal(count, total);
    assert.ok(overlap > 0);
  } finally { await pool.end(); }
}

if (!workerData) void main();

import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import { Log, LogLevel, Miniflare } from "miniflare";
import type { WorkerConfigSchema } from "@cloudflare/config";
import {
  AGENT_COURSE_ENDPOINT, AGENT_ENDPOINT, AGENT_HZ, AGENT_SEASON, AGENT_TICKS, SPRINT_ACTIONS,
  type Control, type Receipt, type Standing, type Ticket,
} from "../../apps/shared/agentRanked.js";
import { Game } from "../../apps/client/src/runtime/game/Game.js";
import { LocalRunStats } from "../../apps/client/src/runtime/game/LocalRunStats.js";
import { parseAnchorsSpec, parseBlockoutSpec } from "../../apps/client/src/runtime/map/spec/parseMapSpec.js";
import type { RuntimeColliderAabb } from "../../apps/client/src/runtime/sim/collision/WorldColliders.js";
import { getGameplayTuning } from "../../apps/client/src/runtime/tuning/gameplayTuning.js";
import map from "../../apps/client/public/maps/bazaar-map/map_spec.json" with { type: "json" };
import colliders from "../../server/agent/colliders.json" with { type: "json" };
import extended from "../../server/agent/fixtures/seed-738-overtime.json" with { type: "json" };

// A passive player cannot trigger a hunt, collect drops or earn overtime.
// Determine its exact death tick with the installed game and the issued seed.
// This code lives only in the offline check, never in the deployed module.
function passiveLife(seed: number) {
  const blockout = parseBlockoutSpec(map);
  const tuning = getGameplayTuning("desktop-agent");
  const stats = new LocalRunStats(tuning.identity);
  const game = new Game({
    simulationOnly: true, controlMode: "agent", gameplayTuning: tuning, mapId: blockout.mapId,
    seedOverride: null, createEnvironmentMap: () => null,
  });
  game.setAgentSeed(seed);
  game.installColliders(blockout, parseAnchorsSpec(map), colliders as RuntimeColliderAabb[]);
  game.spawnEnemies();
  const course = game.course!;
  const tape: Control[] = [];
  let ticks = 0;
  while (!game.getIsDead() && ticks < SPRINT_ACTIONS * AGENT_TICKS) {
    if (ticks % AGENT_TICKS === 0) tape.push([0, 0, 0, 0, 0]);
    game.update(1 / (AGENT_HZ * AGENT_TICKS));
    const previous = course.defendedZone;
    course.advance(game.getPlayerPosition(), stats, game.getIsDead());
    if (course.defendedZone !== previous) game.updateHunt();
    ticks++;
  }
  return { tape, ticks };
}

// Run the actual bundle in workerd with empty SQLite storage. No Hyperdrive,
// remote resources, production secret or fixture-only endpoint in the Worker.
export async function verifyAgentPackage(file: string, config: ReturnType<typeof WorkerConfigSchema.parse>) {
  const { compatibilityDate, compatibilityFlags, env } = config;
  const limit = env?.AGENT_LIMIT;
  assert(limit?.type === "rate-limit");
  const mediaBinding = env?.DEMO_MEDIA;
  const paths = ["/agent-demo.1440.mp4", "/agent-demo.1440.av1.mp4"];
  if (process.env.DEMO_R2 === "1") {
    assert(mediaBinding?.type === "r2" && mediaBinding.name === "clawd-strike-media");
    assert(env?.DEMOS?.type === "json");
    assert.deepEqual(Object.keys(env.DEMOS.value ?? {}).sort(), [...paths].sort());
  } else {
    assert(!mediaBinding && !env?.DEMOS);
  }
  assert.deepEqual(config.assets?.runWorkerFirst, ["/api/*", ...(mediaBinding ? paths : [])]);
  const demoFixtures = Object.fromEntries(paths.map(path => [path, { key: path.slice(1), size: 8 }]));
  const sqlite = { type: "durable-object", storage: "sqlite" } as const;
  const exports = { AgentLeague: sqlite, AgentReplay: sqlite };
  assert.deepEqual(config.exports, exports, "The package must include both SQLite Durable Objects");
  const mf = new Miniflare({
    host: "127.0.0.1", port: 0, cf: {}, enableDevRegistry: false, telemetry: { enabled: false },
    log: new Log(LogLevel.ERROR),
    workers: [{
      config: {
        name: "play", compatibilityDate, compatibilityFlags, exports,
        manifest: {
          mainModule: "worker.mjs", modulesRoot: process.cwd(),
          modules: { "worker.mjs": { type: "esm", contents: await readFile(file, "utf8") } },
        },
        env: {
          NODE_ENV: { type: "text", value: "production" },
          PRIVACY_HASH_SECRET: { type: "text", value: randomBytes(32).toString("hex") },
          CLAWD_RELEASE_SHA: { type: "text", value: "offline" },
          AGENT_LIMIT: limit,
          ...(mediaBinding && {
            DEMO_MEDIA: mediaBinding,
            DEMOS: { type: "json", value: demoFixtures },
          }),
          FIXTURE: { type: "durable-object", worker: "play", exportName: "AgentReplay" },
          LEAGUE: { type: "durable-object", worker: "play", exportName: "AgentLeague" },
        },
      },
      dev: { rootPath: process.cwd() },
    }],
  });
  try {
    const origin = "https://play.local.test";
    const media = mediaBinding ? await mf.getR2Bucket("DEMO_MEDIA", "play") : null;
    for (const path of paths) {
      const url = origin + path;
      assert.equal((await mf.dispatchFetch(url)).status, 404);
      if (!media) continue;
      await media.put(path.slice(1), "01234567");
      const head = await mf.dispatchFetch(url, { method: "HEAD" });
      assert.equal(head.headers.get("content-length"), "8");
      assert.equal(head.headers.get("content-type"), "video/mp4");
      assert.equal(head.headers.get("accept-ranges"), "bytes");
      assert.equal(await (await mf.dispatchFetch(url)).text(), "01234567");
      for (const [range, expected] of [["2-4", "234"], ["5-", "567"], ["-2", "67"]] as const) {
        const slice = await mf.dispatchFetch(url, { headers: { range: "bytes=" + range } });
        assert.equal(slice.status, 206);
        assert.equal(await slice.text(), expected);
      }
      const pastEnd = await mf.dispatchFetch(url, { headers: { range: "bytes=8-" } });
      assert.equal(pastEnd.status, 416);
      assert.equal(pastEnd.headers.get("content-range"), "bytes */8");
      assert.equal((await mf.dispatchFetch(url, { method: "PUT" })).status, 405);
    }
    const send = (data: Record<string, unknown>, marked = data.op !== "start") => mf.dispatchFetch(origin + AGENT_ENDPOINT, {
      method: "POST", headers: { origin, "content-type": "application/json", "cf-connecting-ip": "192.0.2.50",
        ...(marked && { "x-clawd-finish": "1" }) },
      body: JSON.stringify({ season: AGENT_SEASON, ...data }),
    });
    const headers = { "cf-connecting-ip": "192.0.2.50" };
    // dispatchFetch supplies a loopback IP at the simulated edge. Invoke
    // the same handler as a binding to exercise a truly missing address.
    const missing = await (await mf.getWorker("play")).fetch(origin + AGENT_ENDPOINT);
    assert.equal(missing.status, 400);
    const course = await mf.dispatchFetch(origin + AGENT_COURSE_ENDPOINT, { headers });
    assert.equal(course.status, 200);
    const info = await course.json() as { seed: number; day: string };
    assert.equal((await send({ op: "start", key: null, name: "Scout" }, true)).status, 400);
    const start = await send({ op: "start", key: null, name: "Scout" });
    assert.equal(start.status, 200);
    const ticket = await start.json() as { token: string; seed: number; day: string };
    if (ticket.day === info.day) assert.equal(ticket.seed, info.seed);
    const incomplete = { op: "finish", token: ticket.token, tape: [[0, 0, 0, 0, 0]] };
    assert.equal((await send(incomplete, false)).status, 422);
    assert.equal((await send(incomplete)).status, 422);
    const board = await mf.dispatchFetch(origin + AGENT_ENDPOINT, { headers });
    assert.equal(board.status, 200);
    assert.deepEqual((await board.json() as { top: unknown[] }).top, []);

    const begin = await send({ op: "start", key: null, name: "Probe", model: "Local Pilot" });
    assert.equal(begin.status, 200);
    const active = await begin.json() as Ticket;
    const opened = Date.now();
    const { tape, ticks } = passiveLife(active.seed);
    const finish = { op: "finish", token: active.token, tape };
    assert.equal((await send(finish)).status, 425);

    // Exercise the full three-minute recorded run over private RPC while
    // the shorter HTTP ticket observes the ordinary server clock.
    const { FIXTURE, LEAGUE } = await mf.getBindings<{
      FIXTURE: DurableObjectNamespace<import("./worker.js").AgentReplay>;
      LEAGUE: DurableObjectNamespace<import("./worker.js").AgentLeague>;
    }>("play");
    const replay = FIXTURE.getByName("offline");
    const started = performance.now();
    const sprint = await replay.verify(738, extended.slice(0, SPRINT_ACTIONS) as Control[]);
    const banked = performance.now();
    assert.equal(sprint?.score, 5626);
    const final = await replay.verify(738, extended as Control[]);
    const continued = performance.now();
    assert.equal(final?.sprintScore, sprint.score);
    assert.equal(final.score, 9924);
    assert.equal(final.ticks, 10800);
    // Simulate eviction between the two receipts. The warm world is an
    // optimization only. Both paths must reproduce every official field.
    const cold = await FIXTURE.getByName("offline-cold").verify(738, extended as Control[]);
    const replayed = performance.now();
    // Miniflare wraps each result in a separate RPC proxy. Compare the
    // actual field values, including every split, across both instances.
    const fields = (result: NonNullable<typeof cold>) => ({
      score: result.score, kills: result.kills, headshots: result.headshots,
      ticks: result.ticks, endReason: result.endReason, shotsFired: result.shotsFired,
      shotsHit: result.shotsHit, sprintScore: result.sprintScore, qualified: result.qualified,
      hunts: result.hunts, overtime: result.overtime, pace: Array.from(result.pace!),
      headshotsPerWave: Array.from(result.headshotsPerWave),
    });
    assert.ok(cold && cold.pace?.length === 121 && cold.headshotsPerWave.length);
    assert.deepEqual(fields(cold), fields(final));
    console.log("Local workerd replay wall time (ms)", {
      sprint: Math.round(banked - started), warmOvertime: Math.round(continued - banked),
      fullCold: Math.round(replayed - continued),
    });
    await wait(Math.max(0, opened + Math.ceil(ticks * 1000 / (AGENT_HZ * AGENT_TICKS)) + 100 - Date.now()));
    const completed = await send(finish);
    assert.equal(completed.status, 200);
    const receipt = await completed.json() as Receipt;
    assert.equal(receipt.result.ticks, ticks);
    assert.equal(receipt.result.score, 0);
    assert.equal(receipt.standing.rank, 1);
    assert.equal(receipt.standing.day, active.day);
    assert.equal(receipt.standing.personalBest, 0);
    assert.equal(receipt.standing.sprintBest, 0);
    const identical = await send(finish);
    assert.equal(identical.status, 200);
    assert.deepEqual(await identical.json(), receipt);
    assert.equal((await send({ ...finish, tape: tape.slice(1) })).status, 409);
    const readback = await mf.dispatchFetch(origin + AGENT_ENDPOINT, { headers });
    assert.equal(readback.status, 200);
    const publicBoard = await readback.json() as Standing;
    assert.equal(publicBoard.personalBest, null);
    assert.equal(publicBoard.personalPace, undefined);
    assert.deepEqual(publicBoard.record, { name: "Probe", model: "Local Pilot", tag: active.tag, score: 0 });
    const league = LEAGUE.getByName("global");
    const audit = await league.review(active.day, 0);
    assert.equal(audit.overall?.proof?.digest, createHash("sha256").update(JSON.stringify(tape)).digest("hex"));
    assert.equal(audit.overall.proof.revision, "offline");
    assert.equal(audit.recent?.verified, 1);
    if (active.day === ticket.day) assert.equal(audit.recent?.invalid, 1);
    assert.equal(audit.historyPages, 1);
    const history = await league.history(0);
    assert.deepEqual(history, [{ ...audit.overall.proof, score: 0, overall: true, sprint: true }]);
    assert(!/playerId|name|model|tag|tokenHash|ipHash|tape/.test(JSON.stringify(history)));
    assert.equal(/proof|digest|revision|tokenHash|playerId|ipHash/.test(JSON.stringify(publicBoard)), false);
    console.log("Agent Worker verified locally: training, timed HTTP replay, SQLite, retry, audit, sprint and overtime.");
  } finally {
    await mf.dispose();
  }
}

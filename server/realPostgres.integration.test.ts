import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { Pool, type QueryResult } from "pg";
import { stampCheckpoint } from "./highScoreEvidence.js";
import type { GameplayProfileIdentity } from "../apps/shared/gameplayProfile.js";

const explicitTestUrl = process.env.TEST_POSTGRES_URL;
if (process.env.REQUIRE_TEST_POSTGRES === "1" && !explicitTestUrl) {
  throw new Error("Set TEST_POSTGRES_URL to an isolated local clawdstrike_test database before running test:postgres.");
}

function isolatedTestUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value); } catch {
    throw new Error("TEST_POSTGRES_URL must be a local PostgreSQL test URL.");
  }
  const keys = [...url.searchParams.keys()];
  const socket = url.searchParams.get("host");
  if (
    !["postgres:", "postgresql:"].includes(url.protocol)
    || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    || !/^clawdstrike_test(?:_[a-z0-9_]+)?$/.test(decodeURIComponent(url.pathname.slice(1)))
    || keys.some((key) => !["host", "port", "sslmode"].includes(key))
    || new Set(keys).size !== keys.length
    || (socket !== null && !socket.startsWith("/"))
  ) throw new Error("TEST_POSTGRES_URL must target a loopback or Unix-socket clawdstrike_test database; remote and unknown targets are refused.");
  return url;
}

test("PostgreSQL integration refuses remote, production, and ambiguous targets", () => {
  for (const value of [
    "postgres://user:fixture@db.example/clawdstrike_test",
    "postgres://user:fixture@localhost/production",
    "postgres://user:fixture@localhost/clawdstrike_test?host=db.example",
    "postgres://user:fixture@localhost/clawdstrike_test?host=/tmp&host=db.example",
    "postgres://user:fixture@localhost/clawdstrike_test?service=production",
  ]) assert.throws(() => isolatedTestUrl(value), /refused/);
  assert.equal(isolatedTestUrl("postgres://user@127.0.0.1/clawdstrike_test").hostname, "127.0.0.1");
  assert.equal(isolatedTestUrl("postgres://user@localhost/clawdstrike_test?host=/tmp").searchParams.get("host"), "/tmp");
});


test("real PostgreSQL store concurrency, constraints, and connection recovery", {
  skip: explicitTestUrl ? false : "TEST_POSTGRES_URL is not set",
  timeout: 60_000,
}, async (t) => {
  const baseUrl = isolatedTestUrl(explicitTestUrl!);
  const database = `clawdstrike_test_${process.pid}_${Date.now()}`;
  const admin = new Pool({ connectionString: baseUrl.toString(), max: 1 });
  try {
    // Each run owns a new database. Keep it for diagnosis until its disposable
    // server is retired; never truncate another run's evidence.
    await admin.query(`CREATE DATABASE ${database}`);
  } finally { await admin.end(); }
  const url = new URL(baseUrl);
  url.pathname = `/${database}`;
  process.env.NODE_ENV = "test";
  process.env.POSTGRES_WRITE_URL = url.toString();
  process.env.POSTGRES_READ_URL = url.toString();
  process.env.PRIVACY_HASH_SECRET = randomBytes(32).toString("hex");
  process.env.STATS_ADMIN_TOKEN = randomBytes(32).toString("hex");

  const { createPostgresSharedChampionStore, validateSharedChampionConstraints } = await import("./highScoreStoreImpl.js");
  const { getPool } = await import("./store/connection.js");
  const { GAMEPLAY_PROFILE_IDENTITIES } = await import("../apps/shared/gameplayProfile.js");
  const { deriveSharedChampionBoardKey, parseSharedChampionGetResponse, parseSharedChampionRunFinishResponse } =
    await import("../apps/shared/highScore.js");
  const { handleSharedChampionRequest } = await import("./highScoreApi.js");
  const { sha256Hex, fingerprintClientIp } = await import("./highScoreSecurity.js");
  const { handleSharedChampionRunStartRequest, handleSharedChampionRunFinishRequest } = await import("./highScoreRunApi.js");
  const store = createPostgresSharedChampionStore();
  const control = new Pool({ connectionString: url.toString(), max: 2 });
  const human = GAMEPLAY_PROFILE_IDENTITIES["desktop-human"];
  const agent = GAMEPLAY_PROFILE_IDENTITIES["desktop-agent"];
  const summary = (kills = 1) => ({
    survivalTimeS: 10, kills, headshots: 0, headshotsPerWave: [0],
    shotsFired: kills, shotsHit: kills, accuracy: 100, finalScore: kills * 5,
    deathCause: "enemy-fire" as const,
  });
  const request = (path: string, body: unknown, ip = "192.0.2.1") => new Request(`http://integration.test${path}`, {
    method: "POST",
    headers: { origin: "http://integration.test", "content-type": "application/json", "x-forwarded-for": ip },
    body: JSON.stringify(body),
  });
  const issue = async (name: string, identity: GameplayProfileIdentity = human, expiresAt = new Date(Date.now() + 60_000)) => {
    const tokenHash = sha256Hex(randomBytes(32).toString("hex"));
    await store.issueRunToken({
      runId: randomUUID(), tokenHash, playerName: name,
      controlMode: identity.profileId === "desktop-agent" ? "agent" : "human",
      mapId: "bazaar-map", profileIdentity: identity, expiresAt,
      clientIpFingerprint: null, userAgentFingerprint: null,
    });
    return tokenHash;
  };
  const claim = (tokenHash: string) => store.consumeRunToken({ tokenHash, clientIpFingerprint: null, userAgentFingerprint: null });
  try {
    await t.test("failed cold-start maintenance rolls back partial schema and releases its lock for retry", async () => {
      // Force a failure after the score table has been created in the disposable database.
      await control.query("CREATE TABLE champion_submissions_log (id integer)");
      try {
        await assert.rejects(store.getChampion(human), { code: "42703" });
        const partial = await control.query("SELECT to_regclass('shared_champion_scores') AS scores");
        assert.equal(partial.rows[0].scores, null);
        const lock = await control.query("SELECT pg_try_advisory_xact_lock(8140512003) AS acquired");
        assert.equal(lock.rows[0].acquired, true);
      } finally {
        await control.query("DROP TABLE champion_submissions_log");
      }
      assert.equal(await store.getChampion(human), null);
    });
    await t.test("schema initializes and token claims have one concurrent winner", async () => {
      assert.equal(await store.getChampion(human), null);
      const tokenHash = await issue("Atomic Claim");
      const claims = await Promise.all(Array.from({ length: 16 }, () => claim(tokenHash)));
      assert.equal(claims.filter((result) => result.status === "consumed").length, 1);
      assert.equal(claims.filter((result) => result.status === "used").length, 15);
      assert.equal((await claim(await issue("Expired", human, new Date(Date.now() - 1000)))).status, "expired");
    });
    await t.test("API rate reservations enforce the final shared slot under concurrency", async () => {
      const ip = "192.0.2.9";
      const body = { playerName: "Rate Probe", controlMode: "human", mapId: "bazaar-map", ...human };
      const key = `run-start:${fingerprintClientIp(request("/api/run/start", body, ip))}`;
      for (let count = 0; count < 29; count++) assert.equal(await store.consumeRateLimit(key, { windowMs: 60_000, maxRequests: 30 }), true);
      const responses = await Promise.all(Array.from({ length: 10 }, () => handleSharedChampionRunStartRequest(request("/api/run/start", body, ip), store)));
      assert.equal(responses.filter((response) => response.status === 200).length, 1);
      assert.equal(responses.filter((response) => response.status === 429).length, 9);
      const reserved = await control.query("SELECT cardinality(attempts) AS used FROM shared_champion_rate_limits WHERE bucket=$1", [key]);
      assert.equal(reserved.rows[0].used, 30);
      await control.query("UPDATE shared_champion_rate_limits SET attempts=array_fill(now()-interval '2 minutes', ARRAY[30]) WHERE bucket=$1", [key]);
      assert.equal(await store.consumeRateLimit(key, { windowMs: 60_000, maxRequests: 30 }), true);
    });
    await t.test("different rate-limit keys are not globally serialized", async () => {
      const blocker = await control.connect();
      await blocker.query("BEGIN");
      await blocker.query("INSERT INTO shared_champion_rate_limits(bucket, attempts) VALUES ('blocked-key', ARRAY[now()-interval '2 minutes'])");
      const blocked = store.consumeRateLimit("blocked-key", { windowMs: 60_000, maxRequests: 1 });
      try {
        assert.equal(await store.consumeRateLimit("independent-key", { windowMs: 60_000, maxRequests: 1 }), true);
      } finally { await blocker.query("COMMIT"); blocker.release(); }
      assert.equal(await blocked, true);
    });
    await t.test("competing first-board writes return the committed winner and retain strict greater-than", async () => {
      const records = await Promise.all(Array.from({ length: 8 }, async (_, index) => (await claim(await issue(`Race ${index}`))).record!));
      const blocker = await control.connect();
      await blocker.query("BEGIN");
      await blocker.query("LOCK TABLE shared_champion_runs IN ACCESS EXCLUSIVE MODE");
      const writes = Promise.all(records.map((record, index) => store.finalizeValidatedRun({
        tokenRecord: record, summary: summary(8 - index), score: (8 - index) * 5, elapsedMs: 10_000,
        clientIpFingerprint: null, userAgentFingerprint: null,
      })));
      try {
        // Keep the winning transaction open while competitors take snapshots.
        await new Promise((resolve) => setTimeout(resolve, 100));
      } finally { await blocker.query("COMMIT"); blocker.release(); }
      const results = await writes;
      assert.ok(results.every((result) => result.champion !== null));
      const champion = await store.getChampion(human);
      assert.equal(champion?.score, 40);
      const equalRecord = (await claim(await issue("Equal Score"))).record!;
      const equal = await store.finalizeValidatedRun({ tokenRecord: equalRecord, summary: summary(8), score: 40, elapsedMs: 10_000, clientIpFingerprint: null, userAgentFingerprint: null });
      assert.equal(equal.updated, false);
      assert.equal(equal.champion?.holderName, champion?.holderName);
      await assert.rejects(store.finalizeValidatedRun({ tokenRecord: equalRecord, summary: summary(9), score: 45, elapsedMs: 10_000, clientIpFingerprint: null, userAgentFingerprint: null }), { code: "23505" });
      assert.equal((await store.getChampion(human))?.score, 40, "failed run insert must roll back its score promotion");
      assert.equal(await store.getChampion(agent), null);
    });
    await t.test("validated API finish persists and replay is rejected", async () => {
      const started = await handleSharedChampionRunStartRequest(request("/api/run/start", { playerName: "API Agent", controlMode: "agent", mapId: "bazaar-map", ...agent }), store);
      assert.equal(started.status, 200);
      const issued = await started.json() as { runToken: string };
      await control.query("UPDATE shared_champion_run_tokens SET issued_at=NOW()-INTERVAL '20 seconds' WHERE token_hash=$1", [sha256Hex(issued.runToken)]);
      const finish = () => handleSharedChampionRunFinishRequest(request("/api/run/finish", { runToken: issued.runToken, summary: summary(), ...agent }), store);
      assert.equal((await finish()).status, 200);
      assert.equal((await finish()).status, 409);
      assert.equal((await store.getChampion(agent))?.score, 5);
      assert.equal((await store.getChampion(human))?.score, 40);
    });
    await t.test("real constraints reject invalid data", async () => {
      const validated = await validateSharedChampionConstraints({ connectionString: url.toString() });
      assert.equal(validated.validatedConstraints.length, 4);
      await assert.rejects(control.query("UPDATE shared_champion_scores SET holder_name='bad/name' WHERE board_key=$1", [deriveSharedChampionBoardKey(human)]), { code: "23514" });
      await assert.rejects(control.query("UPDATE shared_champion_scores SET score=-1 WHERE board_key=$1", [deriveSharedChampionBoardKey(human)]), { code: "23514" });
    });
    await t.test("lost idle connections reconnect without crashing or logging credentials", async () => {
      const warnings: string[] = [];
      const warn = console.warn;
      console.warn = (...args: unknown[]) => warnings.push(args.map(String).join(" "));
      try {
        for (const kind of ["read", "write"] as const) {
          const pool = getPool(kind);
          const client = await pool.connect();
          const pid = (await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
          client.release();
          const countBefore = pool.totalCount;
          await control.query("SELECT pg_terminate_backend($1)", [pid]);
          for (let attempt = 0; attempt < 50 && pool.totalCount >= countBefore; attempt++) await new Promise((resolve) => setTimeout(resolve, 10));
          assert.ok(pool.totalCount < countBefore, "the terminated idle client must be discarded");
          assert.equal((await pool.query("SELECT 1 AS connected")).rows[0].connected, 1);
        }
        assert.equal((await store.getChampion(human))?.score, 40);
        assert.equal(warnings.length, 2);
        assert.ok(warnings.every((warning) => !warning.includes("postgres:") && !warning.includes("postgresql:")));
        if (url.password) assert.ok(warnings.every((warning) => !warning.includes(decodeURIComponent(url.password))));
      } finally { console.warn = warn; }
    });
    await t.test("the new board ignores archived champions and still requires a strictly higher validated score", async () => {
      // Use literal released formats so board-key changes cannot alter the fixtures.
      const revision = "desktop-human-baseline-ae7e6e5c23ae-r8";
      const legacyKey = "profile-v1:wave-score-v4-k5-wi2-hs2x-b10:preseason-2026-08:desktop-human:" + revision;
      const when = "2026-12-24T05:44:43.873Z";
      await control.query(`
        INSERT INTO shared_champion_scores
          (board_key, score, holder_name, holder_mode, ruleset, balance_season, profile_id, tuning_revision, updated_at)
        VALUES ($1, 1020, 'bosy', 'human', 'wave-score-v4-k5-wi2-hs2x-b10', 'preseason-2026-08', 'desktop-human', $2, $3)
      `, [legacyKey, revision, when]);

      const previousKey = "profile-v2:wave-score-v4-k5-wi2-hs2x-b10:preseason-2026-08:desktop-human";
      await control.query(`
        INSERT INTO shared_champion_scores
          (board_key, score, holder_name, holder_mode, ruleset, balance_season, profile_id, tuning_revision)
        VALUES ($1, 1100, 'Keeper', 'human', 'wave-score-v4-k5-wi2-hs2x-b10', 'preseason-2026-08', 'desktop-human', $2)
      `, [previousKey, "desktop-human-baseline-dd4ba7cc7903-r11"]);
      const response = await handleSharedChampionRequest(
        new Request("http://integration.test/api/high-score?" + new URLSearchParams({ ...human })), store,
      );
      assert.equal(response.status, 200);
      const incumbent = parseSharedChampionGetResponse(await response.json())?.champion;
      assert.equal(incumbent?.score, 40);
      assert.equal(incumbent.tuningRevision, human.tuningRevision);
      assert.equal(incumbent.boardKey, deriveSharedChampionBoardKey(human));
      assert.equal(await store.getChampion(GAMEPLAY_PROFILE_IDENTITIES["mobile-human"]), null);
      assert.equal((await store.getChampion(agent))?.score, 5);
      assert.equal(await store.getChampion({ ...human, balanceSeason: "next" }), null);

      const finish = async (playerName: string, kills: number, headshotsPerWave: number[], finalScore: number) => {
        const issued = Date.now() - 300_000;
        const clock = t.mock.method(Date, "now", () => issued);
        const start = await handleSharedChampionRunStartRequest(request("/api/run/start", {
          ...human, playerName, controlMode: "human", mapId: "bazaar-map",
        }), store).finally(() => clock.mock.restore());
        assert.equal(start.status, 200);
        const { runToken } = await start.json() as { runToken: string };
        await control.query("UPDATE shared_champion_run_tokens SET issued_at=NOW()-INTERVAL '5 minutes' WHERE token_hash=$1", [sha256Hex(runToken)]);
        const end = await handleSharedChampionRunFinishRequest(request("/api/run/finish", {
          ...human, runToken,
          ...(kills === 58 && { checkpoint: stampCheckpoint(runToken, [50000, 10, 0, 10, 10, 0], issued + 51_000) }),
          summary: { ...summary(kills), survivalTimeS: 290, headshotsPerWave, finalScore,
            headshots: headshotsPerWave.reduce((n, h) => n + h, 0),
            ...(kills === 58 && { splits: Array.from({ length: 29 }, (_, i) => {
              const k = 2 * (i + 1);
              return [k * 5000, k, Number(k >= 30) + Number(k >= 50), k, k, 0];
            }) }) },
        }), store);
        assert.equal(end.status, 200);
        const result = parseSharedChampionRunFinishResponse(await end.json());
        assert.equal(result?.accepted, true);
        return result;
      };

      const lower = await finish("Lower", 7, [0], 35);
      const tie = await finish("Tied", 8, [0], 40);
      for (const run of [lower, tie]) {
        assert.equal(run.updated, false);
        assert.deepEqual(run.champion, incumbent);
      }
      const higher = await finish("New Leader", 58, [0, 0, 1, 0, 1], 564);
      assert.equal(higher.updated, true);
      assert.equal(higher.champion?.holderName, "New Leader");
      assert.equal(higher.champion.score, 564);
      assert.equal(higher.champion.tuningRevision, human.tuningRevision);
      assert.deepEqual(await store.getChampion({ ...human, tuningRevision: "future" }), higher.champion);
      const old = await control.query("SELECT score, holder_name FROM shared_champion_scores WHERE board_key IN ($1, $2) ORDER BY score", [legacyKey, previousKey]);
      assert.deepEqual(old.rows, [{ score: 1020, holder_name: "bosy" }, { score: 1100, holder_name: "Keeper" }]);
      const history = await control.query("SELECT waves_cleared, wave_reached FROM shared_champion_runs WHERE board_key=$1 AND score=564", [deriveSharedChampionBoardKey(human)]);
      assert.deepEqual(history.rows, [{ waves_cleared: 5, wave_reached: 6 }]);
    });
    await t.test("an archived champion cannot block the first new submission", async () => {
      const mobile = GAMEPLAY_PROFILE_IDENTITIES["mobile-human"];
      const revision = "mobile-human-baseline-ae7e6e5c23ae-r8";
      const oldKey = "profile-v1:wave-score-v4-k5-wi2-hs2x-b10:preseason-2026-08:mobile-human:" + revision;
      await control.query(`
        INSERT INTO shared_champion_scores
          (board_key, score, holder_name, holder_mode, ruleset, balance_season, profile_id, tuning_revision)
        VALUES ($1, 10, 'Keeper', 'human', 'wave-score-v4-k5-wi2-hs2x-b10', 'preseason-2026-08', 'mobile-human', $2)
      `, [oldKey, revision]);
      assert.equal(await store.getChampion(mobile), null);
      const tokenRecord = (await claim(await issue("Runner", mobile))).record!;
      const result = await store.finalizeValidatedRun({
        tokenRecord, summary: summary(), score: 5, elapsedMs: 10_000,
        clientIpFingerprint: null, userAgentFingerprint: null,
      });
      assert.equal(result.updated, true);
      assert.equal(result.run.championUpdated, true);
      assert.equal(result.champion?.holderName, "Runner");
      assert.equal((await store.getChampion(mobile))?.score, 5);
      assert.equal((await control.query("SELECT score FROM shared_champion_scores WHERE board_key=$1",
        [oldKey])).rows[0].score, 10);
    });
    await t.test("Cloudflare API shares v5 state across requests and fingerprints only the edge address", async () => {
      const { handleCloudflareApi } = await import("./cloudflareApi.js");
      const mobile = GAMEPLAY_PROFILE_IDENTITIES["mobile-human"];
      const ip = "192.0.2.88";
      const invoke = async (req: Request) => {
        req.headers.set("cf-connecting-ip", ip);
        const cleanups: Promise<unknown>[] = [];
        const response = await handleCloudflareApi(req, url.toString(), task => cleanups.push(task));
        await Promise.all(cleanups);
        return response;
      };
      const started = await invoke(request("/api/run/start", {
        ...mobile, playerName: "WorkerProbe", controlMode: "human", mapId: "bazaar-map",
      }, "192.0.2.99"));
      assert.equal(started.status, 200);
      const { runToken } = await started.json() as { runToken: string };
      const token = await control.query(`
        UPDATE shared_champion_run_tokens SET issued_at=NOW()-INTERVAL '20 seconds'
        WHERE token_hash=$1 RETURNING created_ip_fingerprint`, [sha256Hex(runToken)]);
      assert.equal(token.rows[0].created_ip_fingerprint, fingerprintClientIp(request("/", {}, ip)));
      const finish = () => invoke(request("/api/run/finish", {
        ...mobile, runToken,
        summary: { ...summary(2), play: { damageTaken: 100, attempt: 1, returning: false, improved: true } },
      }));
      const result = parseSharedChampionRunFinishResponse(await (await finish()).json());
      assert.equal(result?.accepted, true);
      assert.equal(result.updated, true);
      const same = await finish();
      assert.equal(same.status, 200);
      assert.deepEqual(await same.json(), result);
      assert.equal((await invoke(request("/api/run/finish", { ...mobile, runToken, summary: summary(3) }))).status, 409);
      const endpoint = "http://integration.test/api/high-score?" + new URLSearchParams({ ...mobile });
      const champion = parseSharedChampionGetResponse(await (await invoke(new Request(endpoint))).json())?.champion;
      assert.equal(champion?.score, 10);
      assert.equal(champion.boardKey, deriveSharedChampionBoardKey(mobile));
    });
    await t.test("a 30:33 run persists buff usage once in history and retains multi-kills", async () => {
      const { parseRunStatsFilters } = await import("./highScoreStats.js");
      const start = await handleSharedChampionRunStartRequest(request("/api/run/start", {
        ...human, playerName: "Long Run", controlMode: "human", mapId: "bazaar-map",
      }), store);
      assert.equal(start.status, 200);
      const { runToken } = await start.json() as { runToken: string };
      await control.query(`
        UPDATE shared_champion_run_tokens
        SET issued_at=issued_at-INTERVAL '1833 seconds', expires_at=expires_at-INTERVAL '1833 seconds'
        WHERE token_hash=$1`, [sha256Hex(runToken)]);
      const play = { damageTaken: 322, attempt: 3, returning: true, improved: false };
      const buffUsage = {
        maxStack: 2, fivePlusMs: 0, longestFivePlusMs: 0, fivePlusKills: 0, fivePlusBerserkerMs: 0, bonusOrbs: 1,
        byType: {
          berserker: { activations: 1, refreshes: 0, activeMs: 12000, longestMs: 12000, kills: 6 },
          chain_lightning: { activations: 2, refreshes: 1, activeMs: 30000, longestMs: 18000, kills: 8 },
        },
      };
      const finish = await handleSharedChampionRunFinishRequest(request("/api/run/finish", {
        ...human, runToken, summary: {
          survivalTimeS: 1677, kills: 790, extraKills: 4, headshots: 0, headshotsPerWave: Array(51).fill(0),
          shotsFired: 1580, shotsHit: 790, accuracy: 50, finalScore: 44638, buffUsage, play,
        },
      }), store);
      assert.equal(finish.status, 200);
      const history = await store.listRuns(parseRunStatsFilters(new URL("http://integration.test/?playerName=Long+Run")));
      assert.equal(history.items.length, 1);
      const run = history.items[0]!;
      assert.equal(run.elapsedMs, 1677000);
      assert.equal(run.wavesCleared, 51);
      assert.equal(run.waveReached, 52);
      assert.equal(run.extraKills, 4);
      assert.deepEqual(run.buffUsage, buffUsage);
      assert.deepEqual(run.scoreEvidence?.play, play);
      const audit = await control.query(`
        SELECT payload->'summary' AS summary FROM shared_champion_run_audit
        WHERE run_id=$1 AND event_type='run-finish' AND outcome='accepted'`, [run.runId]);
      assert.equal(audit.rows[0].summary.extraKills, 4);
      assert.equal("buffUsage" in audit.rows[0].summary, false);
      assert.equal("play" in audit.rows[0].summary, false);
    });
    const humanRound = async (name: string, kills: number) => {
      const identity = GAMEPLAY_PROFILE_IDENTITIES["mobile-human"];
      const started = await handleSharedChampionRunStartRequest(request("/api/run/start", {
        ...identity, playerName: name, controlMode: "human", mapId: "bazaar-map",
      }), store);
      assert.equal(started.status, 200);
      const { runToken } = await started.json() as { runToken: string };
      const { rows } = await control.query(`
        UPDATE shared_champion_run_tokens SET issued_at=NOW()-INTERVAL '20 seconds'
        WHERE token_hash=$1 RETURNING run_id`, [sha256Hex(runToken)]);
      const runId: string = rows[0].run_id;
      const finish = (n = kills) => handleSharedChampionRunFinishRequest(request("/api/run/finish", {
        ...identity, runToken, summary: summary(n),
      }, "192.0.2.118"), store);
      return { runId, finish, identity };
    };

    await t.test("an audit failure rolls back the Human claim, promotion, receipt and history", async () => {
      const { runId, finish, identity } = await humanRound("Rollback", 4);
      assert.match(runId, /^[a-f0-9-]{36}$/);
      const before = await store.getChampion(identity);
      assert.equal(before?.score, 10);
      await control.query(`ALTER TABLE shared_champion_run_audit ADD CONSTRAINT test_finish_failure
        CHECK (run_id <> '${runId}' OR event_type <> 'run-finish') NOT VALID`);
      try {
        assert.equal((await finish()).status, 500);
        const probe = await control.query(`
          SELECT claimed_at, finish_receipt, finish_digest,
            (SELECT count(*) FROM shared_champion_runs WHERE run_id=$1)::integer AS histories
          FROM shared_champion_run_tokens WHERE run_id=$1`, [runId]);
        assert.deepEqual(probe.rows[0], { claimed_at: null, finish_receipt: null, finish_digest: null, histories: 0 });
        assert.deepEqual(await store.getChampion(identity), before);
      } finally {
        await control.query("ALTER TABLE shared_champion_run_audit DROP CONSTRAINT test_finish_failure");
      }
      const replies = await Promise.all(Array.from({ length: 8 }, async () => {
        const response = await finish();
        assert.equal(response.status, 200);
        return await response.json() as { updated: boolean; champion: { score: number } };
      }));
      assert.ok(replies.every(r => r.updated && r.champion.score === 20));
      for (const reply of replies.slice(1)) assert.deepEqual(reply, replies[0]);
      assert.equal((await finish(5)).status, 409);
      const result = await control.query(`
        SELECT headshots_per_wave, score_evidence, review_status, client_ip_fingerprint, user_agent_fingerprint,
          (SELECT count(*) FROM shared_champion_run_audit WHERE run_id=$1 AND outcome='accepted')::integer AS audits
        FROM shared_champion_runs WHERE run_id=$1`, [runId]);
      assert.deepEqual(result.rows, [{ headshots_per_wave: [0], score_evidence: { splits: [] },
        review_status: null, client_ip_fingerprint: null, user_agent_fingerprint: null, audits: 2 }]);
      const aggregate = await control.query("SELECT total FROM shared_champion_rejections WHERE reason='used'");
      assert.ok(Number(aggregate.rows[0].total) > 0);
      const recent = await control.query("SELECT ip_fingerprint FROM shared_champion_run_audit WHERE run_id=$1", [runId]);
      for (const r of recent.rows) assert.match(r.ip_fingerprint, /^[0-9a-f]{64}$/);
      // Once another player takes the lead an exact retry still has the first receipt.
      const newer = await humanRound("New Record", 5);
      assert.equal((await newer.finish()).status, 200);
      assert.deepEqual(await (await finish()).json(), replies[0]);
      assert.equal((await store.getChampion(identity))?.score, 25);
    });

    await t.test("competing Human summaries for one ticket can never settle two scores", async () => {
      const { runId, finish } = await humanRound("RaceFinish", 6);
      const responses = await Promise.all([finish(6), finish(7)]);
      assert.deepEqual(responses.map(r => r.status).sort(), [200,409]);
      const winning = responses[0]!.status === 200 ? 6 : 7;
      assert.equal((await finish(winning)).status, 200);
      assert.equal((await finish(winning === 6 ? 7 : 6)).status, 409);
      const chosen = await control.query("SELECT score FROM shared_champion_runs WHERE run_id=$1", [runId]);
      assert.deepEqual(chosen.rows, [{ score: winning * 5 }]);
    });

    await t.test("Human reviews require current evidence, explicit decisions and a strict improvement", async () => {
      const { reviewHumanRecord } = await import("./store/review.js");
      const candidate = async (name: string) => {
        const { runId, finish, identity } = await humanRound(name, 10);
        const before = await store.getChampion(identity);
        const response = await finish();
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { accepted: true, updated: false, reason: "record-review", champion: before });
        assert.deepEqual(await store.getChampion(identity), before);
        return runId;
      };
      const held = await candidate("Under Review");
      const inspect = await reviewHumanRecord(control, held, "inspect");
      assert.equal(inspect.status, "pending");
      assert.equal(inspect.reason, "missing-checkpoint");
      assert.equal(inspect.score, 50);
      assert.deepEqual(inspect.dryRun, { consistent: true, wouldPromote: true });
      assert.deepEqual(inspect.headshotsPerWave, [0]);
      const later = await candidate("Other Record");
      await control.query("UPDATE shared_champion_runs SET score=100 WHERE run_id=$1", [later]);
      await assert.rejects(reviewHumanRecord(control, later, "approve"), /evidence/);
      const corrupted = await reviewHumanRecord(control, later, "inspect");
      assert.equal(corrupted.status, "pending");
      assert.deepEqual(corrupted.dryRun, { consistent: false, wouldPromote: false });
      assert.equal((await reviewHumanRecord(control, later, "decline")).status, "declined");
      await assert.rejects(reviewHumanRecord(control, later, "approve"), /pending/);
      const tie = await candidate("Equal Review");
      const approvals = await Promise.allSettled([
        reviewHumanRecord(control, held, "approve"), reviewHumanRecord(control, held, "approve"),
      ]);
      assert.equal(approvals.filter(r => r.status === "fulfilled" && r.value.status === "approved").length, 1);
      assert.equal(approvals.filter(r => r.status === "rejected").length, 1);
      assert.deepEqual((await reviewHumanRecord(control, tie, "inspect")).dryRun, { consistent: true, wouldPromote: false });
      assert.equal((await reviewHumanRecord(control, tie, "approve")).status, "superseded");
      const champion = await store.getChampion(GAMEPLAY_PROFILE_IDENTITIES["mobile-human"]);
      assert.equal(champion?.score, 50);
      assert.equal(champion?.holderName, "Under Review");
      const decision = await control.query(`
        SELECT review_status,champion_updated,reviewed_at IS NOT NULL AS reviewed
          FROM shared_champion_runs WHERE run_id=$1`, [held]);
      assert.deepEqual(decision.rows, [{ review_status: "approved", champion_updated: true, reviewed: true }]);
      const audits = await control.query(`
        SELECT reason FROM shared_champion_run_audit WHERE run_id=$1 AND event_type='record-review'`, [held]);
      assert.deepEqual(audits.rows, [{ reason: "approved" }]);
    });
    await t.test("the additive migration carries live limits and cleanup bounds each batch while retaining history", async () => {
      const { readFile } = await import("node:fs/promises");
      const upgrade = await readFile(new URL("./store/human-run-upgrade.sql", import.meta.url), "utf8");
      const { RETENTION_SWEEP_SQL } = await import("./store/sql.js");
      const board = await store.getChampion(human);
      const before = (await control.query("SELECT count(*) FROM shared_champion_runs")).rows[0].count;
      await control.query(`
        INSERT INTO champion_submissions_log(client_ip_fingerprint,submitted_at)
          SELECT 'run-start:live',now()-interval '10 seconds' FROM generate_series(1,30);
        INSERT INTO champion_submissions_log(client_ip_fingerprint,submitted_at)
          SELECT 'run-start:old',now()-interval '25 hours' FROM generate_series(1,2049);
      `);
      await control.query(upgrade);
      await control.query(upgrade);
      assert.equal(await store.consumeRateLimit("run-start:live", { windowMs: 60_000, maxRequests: 30 }), false);
      assert.equal((await control.query("SELECT count(*)::int AS n FROM shared_champion_rate_limits WHERE bucket='run-start:old'")).rows[0].n, 0);

      await control.query(`
        INSERT INTO shared_champion_rate_limits(bucket,attempts,updated_at)
          VALUES ('idle',ARRAY[now()-interval '25 hours'],now()-interval '25 hours');
        INSERT INTO shared_champion_rejections(day,event_type,reason) VALUES
          ((now() AT TIME ZONE 'UTC')::date-91,'run-finish','old-reason'),
          ((now() AT TIME ZONE 'UTC')::date-90,'run-finish','recent-reason');
        INSERT INTO shared_champion_run_audit(event_type,outcome,created_at) VALUES
          ('expired-test','accepted',now()-interval '31 days'),('recent-test','accepted',now()-interval '29 days');
        INSERT INTO shared_champion_run_tokens(run_id,token_hash,player_name,control_mode,map_id,expires_at)
          VALUES (gen_random_uuid(),'old-token','Old Test','human','bazaar-map',now()-interval '8 days'),
                 (gen_random_uuid(),'recent-token','Recent Test','human','bazaar-map',now()-interval '6 days');
      `);
      await control.query(RETENTION_SWEEP_SQL);
      const retained = await control.query(`
        SELECT
          (SELECT count(*)::int FROM champion_submissions_log WHERE client_ip_fingerprint='run-start:old') AS legacy,
          (SELECT count(*)::int FROM shared_champion_rate_limits WHERE bucket='idle') AS expired,
          (SELECT cardinality(attempts) FROM shared_champion_rate_limits WHERE bucket='run-start:live') AS reservations,
          (SELECT array_agg(reason) FROM shared_champion_rejections WHERE reason LIKE '%-reason') AS reasons,
          (SELECT array_agg(event_type) FROM shared_champion_run_audit WHERE event_type LIKE '%-test') AS audits,
          (SELECT array_agg(token_hash) FROM shared_champion_run_tokens WHERE token_hash LIKE '%-token') AS tokens
      `);
      assert.deepEqual(retained.rows[0], { legacy: 1, expired: 0, reservations: 30,
        reasons: ["recent-reason"], audits: ["recent-test"], tokens: ["recent-token"] });
      await control.query(RETENTION_SWEEP_SQL);
      assert.equal((await control.query("SELECT count(*)::int AS n FROM champion_submissions_log WHERE client_ip_fingerprint='run-start:old'")).rows[0].n, 0);
      assert.equal((await control.query("SELECT count(*) FROM shared_champion_runs")).rows[0].count, before);
      assert.deepEqual(await store.getChampion(human), board);
    });

    await t.test("the read-only Human report counts first attempts and repeats without treating older rows as zero", async () => {
      const { readFile } = await import("node:fs/promises");
      const sql = await readFile(new URL("../scripts/ops/human-play-report.sql", import.meta.url), "utf8");
      const results: unknown = await control.query(sql);
      assert.ok(Array.isArray(results));
      const statements: QueryResult<Record<string, unknown>>[] = results;
      const [finishes, starts, denials, sizes] = statements.filter(r => r.command === "SELECT");
      assert.ok(finishes && starts && denials && sizes);
      const history = sizes.rows.find(r => r.relation === "shared_champion_runs");
      assert.ok(history && Number(history.data_bytes) > 0 && Number(history.index_bytes) > 0);
      assert.equal(Number(history.total_bytes), Number(history.data_bytes) + Number(history.index_bytes));
      assert.ok(sizes.rows.some(r => r.relation === "shared_champion_run_tokens"));
      const byProfile = (id: string) => finishes.rows.find(row =>
        row.profile_id === id && Number(row.reporting_finishes) > 0);
      const desktop = byProfile("desktop-human");
      assert.ok(desktop?.day);
      assert.equal(Number(desktop.reporting_finishes), 1);
      assert.equal(Number(desktop.retry_finishes), 1);
      assert.equal(Number(desktop.first_attempt_finishes), 0);
      assert.equal(Number(desktop.avg_health_lost), 322);
      assert.equal(Number(desktop.prior_tab_best), 1);
      assert.equal(Number(desktop.improved_best), 0);
      const mobile = byProfile("mobile-human");
      assert.ok(mobile?.day);
      assert.equal(Number(mobile.first_attempt_finishes), 1);
      assert.equal(Number(mobile.retry_finishes), 0);
      assert.equal(Number(mobile.improved_best), 1);
      assert.ok(finishes.rows.some(r => Number(r.finishes) > Number(r.reporting_finishes)));
      assert.ok(starts.rows.some(r => r.day && Number(r.receipts) > 0 && Number(r.starts) >= Number(r.receipts)));
      assert.ok(denials.rows.some(r => r.day && r.reason === "used" && Number(r.total) > 0));
    });

    await t.test("a private audit workbook includes Human evidence, decisions and both limiter relations", async () => {
      const { exportPostgresAudit } = await import("../scripts/ops/lib/postgresAuditExport.js");
      const { read, utils } = await import("xlsx");
      const { mkdir, mkdtemp, readFile, rm, stat } = await import("node:fs/promises");
      await mkdir("artifacts", { recursive: true });
      const dir = await mkdtemp("artifacts/test-audit-");
      try {
        const file = await exportPostgresAudit({
          env: { POSTGRES_READ_URL: url.toString() }, outPath: dir + "/audit.xlsx",
        });
        assert.equal((await stat(file.outputPath)).mode & 0o077, 0);
        const workbook = read(await readFile(file.outputPath), { type: "buffer" });
        for (const table of ["shared_champion_rate_limits", "shared_champion_rejections", "shared_champion_runs"]) {
          assert.ok(workbook.Sheets[table]);
        }
        const histories = utils.sheet_to_json<Record<string,string>>(workbook.Sheets.shared_champion_runs!);
        const held = histories.find(r => r.player_name === "Under Review");
        assert.equal(held?.review_reason, "missing-checkpoint");
        assert.equal(held?.review_status, "approved");
        assert.equal(held?.headshots_per_wave, "[0]");
        assert.deepEqual(JSON.parse(held!.score_evidence!), { splits: [] });
        assert.equal(held?.client_ip_fingerprint, "");
        assert.equal(held?.user_agent_fingerprint, "");
        const long = histories.find(r => r.player_name === "Long Run");
        assert.deepEqual(JSON.parse(long!.headshots_per_wave!), Array(51).fill(0));
        assert.equal(JSON.parse(long!.buff_usage!).byType.berserker.kills, 6);
        assert.deepEqual(JSON.parse(long!.score_evidence!).play, { damageTaken: 322, attempt: 3, returning: true, improved: false });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    });
    t.diagnostic(`Retained disposable database: ${database}`);
  } finally { await Promise.all([getPool("read").end(), getPool("write").end(), control.end()]); }
});

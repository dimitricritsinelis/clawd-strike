import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Pool, type PoolClient } from "pg";

import { stampCheckpoint } from "./highScoreEvidence.js";
import { authorizeStatsAdminRequest } from "./highScoreSecurity.js";
import { handleSharedChampionRequest } from "./highScoreApi.js";
import {
  handleSharedChampionRunFinishRequest,
  handleSharedChampionRunStartRequest,
} from "./highScoreRunApi.js";
import {
  LEGACY_FIXED_WAVE_RULESET,
  SHARED_CHAMPION_SCORE_RULESET,
  getWavesCleared,
  calculateSharedChampionScore,
  calculateSharedChampionMaxKills,
  calculateSharedChampionMaxShotsFired,
  createSharedChampion,
  deriveSharedChampionBoardKey,
  parseSharedChampion,
  validateSharedChampionRunSummary,
} from "../apps/shared/highScore.js";
import {
  GAMEPLAY_PROFILE_IDENTITIES,
  type GameplayProfileIdentity,
} from "../apps/shared/gameplayProfile.js";
import {
  deriveRunFields,
  parseStatsFilters,
} from "./highScoreStats.js";
import {
  createInMemorySharedChampionStore,
  planSharedChampionAcceptedRunBackfill,
  normalizePgConnectionString,
  resolvePgConnectionSelection,
  resolvePgConnectionString,
  resolveSharedChampionReconcileConnectionString,
  runSharedChampionSchemaMaintenance,
  type SharedChampionAuditEvent,
  type SharedChampionRunTokenRecord,
  type SharedChampionStore,
  validateSharedChampionConstraints,
} from "./highScoreStoreImpl.js";

function createValidRunFinishSummary() {
  return {
    survivalTimeS: 1,
    kills: 1,
    headshots: 0,
    headshotsPerWave: [0],
    shotsFired: 1,
    shotsHit: 1,
    accuracy: 100,
    finalScore: 5,
    deathCause: "enemy-fire" as const,
  };
}

function createRunFinishRequest(input: {
  runToken?: string;
  checkpoint?: unknown;
  summary?: unknown;
  identity?: GameplayProfileIdentity;
} = {}): Request {
  const identity = input.identity ?? GAMEPLAY_PROFILE_IDENTITIES["desktop-human"];
  return new Request("https://example.test/api/run/finish", {
    method: "POST",
    headers: {
      "content-type": "application/json; charset=utf-8",
      origin: "https://example.test",
      "user-agent": "shared-champion-test-agent",
    },
    body: JSON.stringify({
      runToken: input.runToken ?? "test-run-token",
      ...(input.checkpoint !== undefined && { checkpoint: input.checkpoint }),
      summary: input.summary ?? createValidRunFinishSummary(),
      ...identity,
    }),
  });
}

function createRunTokenRecord(input: {
  runId: string;
  playerName: string;
  controlMode: "human" | "agent";
  identity: GameplayProfileIdentity;
  claimedAt?: string | null;
}): SharedChampionRunTokenRecord {
  return {
    runId: input.runId,
    playerName: input.playerName,
    controlMode: input.controlMode,
    mapId: "bazaar-map",
    ruleset: SHARED_CHAMPION_SCORE_RULESET,
    balanceSeason: input.identity.balanceSeason,
    profileId: input.identity.profileId,
    tuningRevision: input.identity.tuningRevision,
    boardKey: deriveSharedChampionBoardKey(input.identity),
    issuedAt: "2026-03-08T00:00:00.000Z",
    expiresAt: "2026-03-08T00:30:00.000Z",
    claimedAt: input.claimedAt === undefined
      ? "2026-03-08T00:00:01.000Z"
      : input.claimedAt,
  };
}

function createSharedChampionStoreStub(
  overrides: Partial<SharedChampionStore> = {},
): SharedChampionStore {
  return {
    async withRunFinish(task) { return task(this); },
    async getChampion() {
      return null;
    },
    async consumeRateLimit() {
      return true;
    },
    async issueRunToken() {
      throw new Error("unused");
    },
    async consumeRunToken() {
      return {
        status: "missing" as const,
        record: null,
      };
    },
    async finalizeValidatedRun() {
      throw new Error("unused");
    },
    async recordAuditEvent() {},
    async getStatsOverview() {
      throw new Error("unused");
    },
    async listRuns() {
      throw new Error("unused");
    },
    async listNames() {
      throw new Error("unused");
    },
    async listDaily() {
      throw new Error("unused");
    },
    ...overrides,
  };
}

test("shared server modules use explicit .js suffixes for relative imports", () => {
  const sharedDir = fileURLToPath(new URL("../apps/shared/", import.meta.url));
  const sourceFiles = readdirSync(sharedDir)
    .filter((entry) => entry.endsWith(".ts"))
    .sort();
  const missingJsSuffixes: string[] = [];
  const importSpecifierPattern = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["'](\.{1,2}\/[^"']+)["']/g;

  for (const sourceFile of sourceFiles) {
    const sourcePath = path.join(sharedDir, sourceFile);
    const sourceText = readFileSync(sourcePath, "utf8");
    for (const match of sourceText.matchAll(importSpecifierPattern)) {
      const specifier = match[1];
      if (!specifier || specifier.endsWith(".js")) continue;
      missingJsSuffixes.push(`${sourceFile}: ${specifier}`);
    }
  }

  assert.deepEqual(missingJsSuffixes, []);
});

test("prefers explicit write and read overrides when they are configured", () => {
  const env = {
    POSTGRES_WRITE_URL: "postgres://write-explicit",
    POSTGRES_READ_URL: "postgres://read-explicit",
    POSTGRES_URL: "postgres://generic-pooled",
    DATABASE_URL: "postgres://database-url",
  } as NodeJS.ProcessEnv;

  assert.deepEqual(resolvePgConnectionSelection("write", env), {
    connectionString: "postgres://write-explicit",
    envKey: "POSTGRES_WRITE_URL",
  });
  assert.deepEqual(resolvePgConnectionSelection("read", env), {
    connectionString: "postgres://read-explicit",
    envKey: "POSTGRES_READ_URL",
  });
});

test("accepts Vercel generic Postgres aliases for gameplay writes", () => {
  const pooledEnv = {
    NODE_ENV: "production",
    POSTGRES_URL: "postgres://generic-pooled",
  } as NodeJS.ProcessEnv;
  assert.equal(resolvePgConnectionString("write", pooledEnv), "postgres://generic-pooled");

  const databaseUrlEnv = {
    VERCEL: "1",
    DATABASE_URL: "postgres://database-url",
  } as NodeJS.ProcessEnv;
  assert.equal(resolvePgConnectionString("write", databaseUrlEnv), "postgres://database-url");
});

test("normalizes legacy SSL modes to verify-full while preserving local disable semantics", () => {
  assert.deepEqual(
    normalizePgConnectionString("postgres://db.example.com/app?sslmode=require"),
    {
      connectionString: "postgres://db.example.com/app?sslmode=verify-full",
      sslModeBefore: "require",
      sslModeAfter: "verify-full",
    },
  );
  assert.deepEqual(
    normalizePgConnectionString("postgres://db.example.com/app?sslmode=prefer"),
    {
      connectionString: "postgres://db.example.com/app?sslmode=verify-full",
      sslModeBefore: "prefer",
      sslModeAfter: "verify-full",
    },
  );
  assert.deepEqual(
    normalizePgConnectionString("postgres://db.example.com/app?sslmode=verify-ca"),
    {
      connectionString: "postgres://db.example.com/app?sslmode=verify-full",
      sslModeBefore: "verify-ca",
      sslModeAfter: "verify-full",
    },
  );
  assert.deepEqual(
    normalizePgConnectionString("postgres://localhost/app?sslmode=disable"),
    {
      connectionString: "postgres://localhost/app?sslmode=disable",
      sslModeBefore: "disable",
      sslModeAfter: "disable",
    },
  );
});

test("operator and application connections require certificate and hostname verification off loopback", async () => {
  const { resolveSslConfig } = await import("./store/connection.js");
  const valid = "postgresql://db.example/app?channel_binding=require&application_name=review&sslmode=verify-full";
  assert.equal(normalizePgConnectionString(valid).connectionString, valid);
  assert.deepEqual(resolveSslConfig(valid), { rejectUnauthorized: true });
  assert.deepEqual(resolveSslConfig("postgres://db.example/app"), { rejectUnauthorized: true });
  const alias = "postgresql://db.example/app?sslmode=require&uselibpqcompat=true&channel_binding=require";
  const resolved = resolveSharedChampionReconcileConnectionString({ DATABASE_URL_UNPOOLED: alias });
  assert.equal(resolved, alias.replace("sslmode=require", "sslmode=verify-full"));
  assert.deepEqual(resolveSslConfig(resolved), { rejectUnauthorized: true });
  for (const conn of [
    "postgres://127.0.0.1/app?sslmode=disable", "postgres://[::1]/app?sslmode=disable",
    "postgres://localhost/app?host=%2Ftmp%2Fprivate&sslmode=disable",
  ]) {
    assert.equal(normalizePgConnectionString(conn).connectionString, conn);
    assert.equal(resolveSslConfig(conn), undefined);
  }
  for (const conn of [
    "postgres://db.example/app?sslmode=disable",
    "postgres://db.example/app?sslmode=no-verify",
    "postgres://db.example/app?ssl=0",
    "postgres://db.example/app?ssl=false",
    "postgres://db.example/app?ssl=no-verify",
    "postgres://db.example/app?sslmode=verify-full&sslmode=disable",
    "postgres://localhost/app?host=db.example&sslmode=disable",
    "postgres://localhost/app?host=/tmp&host=db.example&sslmode=disable",
    "postgres://db.example/app?sslmode=unknown",
    "postgres:///app?sslmode=disable",
    "invalid target",
  ]) {
    assert.throws(() => normalizePgConnectionString(conn), /PostgreSQL/);
    assert.throws(() => resolveSslConfig(conn), /PostgreSQL/);
    assert.throws(() => resolvePgConnectionString("write", { POSTGRES_WRITE_URL: conn }), /PostgreSQL/);
    assert.throws(() => resolveSharedChampionReconcileConnectionString({ DATABASE_URL_UNPOOLED: conn }), /PostgreSQL/);
  }
});

test("accepts non-pooling aliases and write fallback when read-specific config is absent", () => {
  const nonPoolingEnv = {
    POSTGRES_URL_NON_POOLING: "postgres://non-pooling",
  } as NodeJS.ProcessEnv;
  assert.equal(resolvePgConnectionString("write", nonPoolingEnv), "postgres://non-pooling");

  const readFallbackEnv = {
    POSTGRES_WRITE_URL: "postgres://write-fallback",
  } as NodeJS.ProcessEnv;
  assert.equal(resolvePgConnectionString("read", readFallbackEnv), "postgres://write-fallback");
});

test("prefers unpooled URLs for explicit reconcile runs", () => {
  const env = {
    POSTGRES_URL_NON_POOLING: "postgres://non-pooling-primary",
    DATABASE_URL_UNPOOLED: "postgres://database-unpooled",
    POSTGRES_WRITE_URL: "postgres://write-pooled",
  } as NodeJS.ProcessEnv;
  assert.equal(
    resolveSharedChampionReconcileConnectionString(env),
    "postgres://non-pooling-primary",
  );
});

test("missing config errors enumerate the supported aliases", () => {
  assert.throws(
    () => resolvePgConnectionString("write", {} as NodeJS.ProcessEnv),
    /POSTGRES_WRITE_URL, POSTGRES_URL, POSTGRES_URL_NON_POOLING, DATABASE_URL, NEON_DATABASE_URL/,
  );
  assert.throws(
    () => resolvePgConnectionString("read", {} as NodeJS.ProcessEnv),
    /POSTGRES_READ_URL, POSTGRES_WRITE_URL, POSTGRES_URL, POSTGRES_URL_NON_POOLING, DATABASE_URL, NEON_DATABASE_URL/,
  );
  assert.throws(
    () => resolveSharedChampionReconcileConnectionString({} as NodeJS.ProcessEnv),
    /POSTGRES_URL_NON_POOLING, DATABASE_URL_UNPOOLED, POSTGRES_WRITE_URL, POSTGRES_URL, DATABASE_URL, NEON_DATABASE_URL/,
  );
});

test("production admin stats auth fails closed when token is missing", () => {
  const request = new Request("https://example.com/api/admin/stats/overview", {
    headers: {
      authorization: "Bearer any-token",
    },
  });

  assert.deepEqual(
    authorizeStatsAdminRequest(request, {
      NODE_ENV: "production",
    } as NodeJS.ProcessEnv),
    {
      ok: false,
      status: 503,
      error: "Admin stats are unavailable. Configure STATS_ADMIN_TOKEN.",
    },
  );
});

test("schema maintenance includes shared_champion_runs and rollup views", async () => {
  const statements: string[] = [];
  const mockClient = {
    async query<T extends Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: T[] }> {
      statements.push(text);
      if (text.includes("information_schema.columns")) {
        const tableName = values?.[0];
        const columnName = values?.[1];
        if (tableName === "shared_champion_scores" && columnName === "score") {
          return { rows: [{ exists: false } as unknown as T] };
        }
        if (tableName === "shared_champion_scores" && columnName === "score_half_points") {
          return { rows: [{ exists: true } as unknown as T] };
        }
        if (tableName === "shared_champion_runs" && columnName === "score") {
          return { rows: [{ exists: false } as unknown as T] };
        }
        if (tableName === "shared_champion_runs" && columnName === "score_half_points") {
          return { rows: [{ exists: true } as unknown as T] };
        }
        return { rows: [{ exists: false } as unknown as T] };
      }
      return { rows: [] };
    },
  };

  await runSharedChampionSchemaMaintenance(mockClient);

  assert(statements.some((statement) => statement.includes("ALTER TABLE shared_champion_scores") && statement.includes("ADD COLUMN score INTEGER")));
  assert(statements.some((statement) => statement.includes("UPDATE shared_champion_scores") && statement.includes("score_half_points / 2.0")));
  assert(statements.some((statement) => statement.includes("DROP COLUMN IF EXISTS score_half_points")));
  assert(statements.some((statement) => statement.includes("ALTER TABLE shared_champion_scores") && statement.includes("ADD COLUMN IF NOT EXISTS profile_id TEXT")));
  assert(statements.some((statement) => statement.includes("idx_shared_champion_scores_profile_identity")));
  assert(statements.some((statement) => statement.includes("ALTER TABLE shared_champion_run_tokens") && statement.includes("ADD COLUMN IF NOT EXISTS board_key TEXT")));
  assert(statements.some((statement) => statement.includes("idx_shared_champion_run_tokens_profile_board")));
  assert(statements.some((statement) => statement.includes("DROP VIEW IF EXISTS shared_champion_daily_rollups_v1")));
  assert(statements.some((statement) => statement.includes("ALTER TABLE shared_champion_runs") && statement.includes("ADD COLUMN score INTEGER")));
  assert(statements.some((statement) => statement.includes("UPDATE shared_champion_runs") && statement.includes("score_half_points / 2.0")));
  assert(statements.some((statement) => statement.includes("CREATE TABLE IF NOT EXISTS shared_champion_runs")));
  assert(statements.some((statement) => statement.includes("ALTER TABLE shared_champion_runs") && statement.includes("ADD COLUMN IF NOT EXISTS balance_season TEXT")));
  assert(statements.some((statement) => statement.includes("ALTER TABLE shared_champion_runs")
    && statement.includes("ADD COLUMN IF NOT EXISTS buff_usage JSONB")
    && statement.includes("ADD COLUMN IF NOT EXISTS extra_kills INTEGER")));
  assert(statements.some((statement) => statement.includes("idx_shared_champion_runs_profile_board")));
  assert(statements.some((statement) => statement.includes("CREATE OR REPLACE VIEW shared_champion_daily_rollups_v1")));
  assert(statements.some((statement) => statement.includes("CREATE OR REPLACE VIEW shared_champion_name_rollups_v1")));
  assert(statements.some((statement) => statement.includes("shared_champion_scores_holder_name_contract_v1")));
  assert(statements.some((statement) => statement.includes("shared_champion_run_tokens_player_name_contract_v1")));
  assert(statements.some((statement) => statement.includes("shared_champion_runs_player_name_contract_v1")));
  assert(statements.some((statement) => statement.includes("shared_champion_runs_player_name_key_contract_v1")));
});

test("constraint validation runs schema maintenance first and validates each name constraint", async () => {
  const statements: string[] = [];
  const originalConnect = Pool.prototype.connect;
  const originalEnd = Pool.prototype.end;

  const mockClient = {
    async query<T extends Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: T[] }> {
      statements.push(text);
      if (text.includes("information_schema.columns")) {
        const tableName = values?.[0];
        const columnName = values?.[1];
        if (tableName === "shared_champion_scores" && columnName === "score") {
          return { rows: [{ exists: true } as unknown as T] };
        }
        if (tableName === "shared_champion_scores" && columnName === "score_half_points") {
          return { rows: [{ exists: false } as unknown as T] };
        }
        if (tableName === "shared_champion_runs" && columnName === "score") {
          return { rows: [{ exists: true } as unknown as T] };
        }
        if (tableName === "shared_champion_runs" && columnName === "score_half_points") {
          return { rows: [{ exists: false } as unknown as T] };
        }
        return { rows: [{ exists: false } as unknown as T] };
      }
      if (text.includes("FROM pg_constraint")) {
        return { rows: [{ exists: true } as unknown as T] };
      }
      return { rows: [] };
    },
    release() {},
  };

  Pool.prototype.connect = async function connect() {
    return mockClient as unknown as PoolClient;
  };
  Pool.prototype.end = async function end() {
    return undefined as void;
  };

  try {
    const report = await validateSharedChampionConstraints({
      env: {
        POSTGRES_URL_NON_POOLING: "postgres://db.example.com/app?sslmode=require",
      } as NodeJS.ProcessEnv,
    });

    assert.deepEqual(report.validatedConstraints, [
      "shared_champion_scores_holder_name_contract_v1",
      "shared_champion_run_tokens_player_name_contract_v1",
      "shared_champion_runs_player_name_contract_v1",
      "shared_champion_runs_player_name_key_contract_v1",
    ]);
    assert.deepEqual(report.alreadyPresentConstraints, report.validatedConstraints);
    assert.equal(report.connectionEnvKey, "POSTGRES_URL_NON_POOLING");
    assert.equal(report.connectionSslModeBefore, "require");
    assert.equal(report.connectionSslModeAfter, "verify-full");
    assert(statements.some((statement) => statement.includes("CREATE TABLE IF NOT EXISTS shared_champion_runs")));
    assert(statements.some((statement) => statement.includes("VALIDATE CONSTRAINT shared_champion_scores_holder_name_contract_v1")));
    assert(statements.some((statement) => statement.includes("VALIDATE CONSTRAINT shared_champion_run_tokens_player_name_contract_v1")));
    assert(statements.some((statement) => statement.includes("VALIDATE CONSTRAINT shared_champion_runs_player_name_contract_v1")));
    assert(statements.some((statement) => statement.includes("VALIDATE CONSTRAINT shared_champion_runs_player_name_key_contract_v1")));
  } finally {
    Pool.prototype.connect = originalConnect;
    Pool.prototype.end = originalEnd;
  }
});

test("invalid admin stats playerName filters fail instead of mapping to Unknown", () => {
  assert.throws(
    () => parseStatsFilters(new URL("https://example.test/api/admin/stats/overview?playerName=Bad%3CName")),
    /playerName is invalid/,
  );
});

test("admin stats filters can isolate a profile, revision, and balance season", () => {
  const identity = GAMEPLAY_PROFILE_IDENTITIES["desktop-human"];
  const url = new URL("https://example.test/api/admin/stats/overview");
  url.searchParams.set("profileId", identity.profileId);
  url.searchParams.set("tuningRevision", identity.tuningRevision);
  url.searchParams.set("balanceSeason", identity.balanceSeason);
  const filters = parseStatsFilters(url);
  assert.equal(filters.profileId, identity.profileId);
  assert.equal(filters.tuningRevision, identity.tuningRevision);
  assert.equal(filters.balanceSeason, identity.balanceSeason);
  assert.throws(
    () => parseStatsFilters(new URL("https://example.test/api/admin/stats/overview?profileId=mobile-agent")),
    /profileId is invalid/,
  );
});

test("shared champion parsing rejects malformed stored names instead of coercing to Unknown", () => {
  assert.throws(
    () => createSharedChampion({
      holderName: "Bad<Name",
      score: 10,
      controlMode: "agent",
      updatedAt: "2026-03-08T00:00:00.000Z",
    }),
    /validated player name/i,
  );

  assert.equal(
    parseSharedChampion({
      holderName: "Bad<Name",
      score: 10,
      controlMode: "agent",
      updatedAt: "2026-03-08T00:00:00.000Z",
      scope: "sitewide",
    }),
    null,
  );
});

test("deriveRunFields rejects malformed stored player names", () => {
  assert.throws(
    () => deriveRunFields({
      playerName: "Bad<Name",
      mapId: "bazaar-map",
      summary: {
        survivalTimeS: 1,
        kills: 1,
        headshots: 0,
        headshotsPerWave: [0],
        shotsFired: 1,
        shotsHit: 1,
        accuracy: 100,
        finalScore: 5,
        deathCause: "enemy-fire",
      },
      score: 5,
      elapsedMs: 1000,
    }),
    /Invalid stored player name/,
  );
});

test("the new ruleset keeps kill values and isolates every profile", () => {
  assert.equal(calculateSharedChampionScore(11, [2, 1]), 74);
  const boardKeys = Object.values(GAMEPLAY_PROFILE_IDENTITIES).map(deriveSharedChampionBoardKey);
  assert.equal(new Set(boardKeys).size, boardKeys.length);
  for (const boardKey of boardKeys) {
    assert.match(boardKey, /wave-score-v5-k5-wi2-hs2x-b10-12-14/);
    assert.notEqual(boardKey, "default");
  }
});

test("active combat time permits pauses and excluded wave intermissions", () => {
  const summary = {
    survivalTimeS: 1,
    kills: 11,
    headshots: 0,
    headshotsPerWave: [0, 0],
    shotsFired: 11,
    shotsHit: 11,
    accuracy: 100,
    finalScore: 57,
    deathCause: "enemy-fire" as const,
  };
  const validation = validateSharedChampionRunSummary(summary, 60_000);
  assert.equal(validation.ok, true);
  assert.equal(validation.elapsedMs, 1_000, "persisted elapsed time is active combat time");
  assert.equal(validation.maxKills, calculateSharedChampionMaxKills(1_000));
  assert.equal(validation.maxShotsFired, calculateSharedChampionMaxShotsFired(1_000));
});

test("wall-clock pauses cannot inflate active-time kill or shot feasibility caps", () => {
  const maxKills = calculateSharedChampionMaxKills(1_000);
  const inflatedKills = maxKills + 1;
  const inflatedKillWaves = getWavesCleared(inflatedKills - 1) + 1;
  const killInflation = validateSharedChampionRunSummary({
    survivalTimeS: 1,
    kills: inflatedKills,
    headshots: 0,
    headshotsPerWave: Array.from({ length: inflatedKillWaves }, () => 0),
    shotsFired: inflatedKills,
    shotsHit: inflatedKills,
    accuracy: 100,
    finalScore: calculateSharedChampionScore(
      inflatedKills,
      Array.from({ length: inflatedKillWaves }, () => 0),
    ),
    deathCause: "enemy-fire",
  }, 60_000);
  assert.equal(killInflation.ok, false);
  assert.equal(killInflation.ok ? null : killInflation.reason, "kills-exceed-cap");
  assert.equal(killInflation.maxKills, calculateSharedChampionMaxKills(1_000));

  const maxShotsFired = calculateSharedChampionMaxShotsFired(1_000);
  const shotInflation = validateSharedChampionRunSummary({
    survivalTimeS: 1,
    kills: 1,
    headshots: 0,
    headshotsPerWave: [0],
    shotsFired: maxShotsFired + 1,
    shotsHit: 1,
    accuracy: Math.round((100 / (maxShotsFired + 1)) * 10) / 10,
    finalScore: 5,
    deathCause: "enemy-fire",
  }, 60_000);
  assert.equal(shotInflation.ok, false);
  assert.equal(shotInflation.ok ? null : shotInflation.reason, "shots-fired-exceed-cap");
  assert.equal(shotInflation.maxShotsFired, calculateSharedChampionMaxShotsFired(1_000));
});

test("active time must be positive and cannot exceed token wall time by more than five seconds", () => {
  const baseSummary = createValidRunFinishSummary();
  for (const survivalTimeS of [0, -1, Number.POSITIVE_INFINITY]) {
    const invalid = validateSharedChampionRunSummary({ ...baseSummary, survivalTimeS }, 10_000);
    assert.equal(invalid.ok, false);
    assert.equal(invalid.ok ? null : invalid.reason, "survival-time-invalid");
  }

  const toleranceBoundary = validateSharedChampionRunSummary(
    { ...baseSummary, survivalTimeS: 10 },
    5_000,
  );
  assert.equal(toleranceBoundary.ok, true);
  const overTolerance = validateSharedChampionRunSummary(
    { ...baseSummary, survivalTimeS: 10.1 },
    5_000,
  );
  assert.equal(overTolerance.ok, false);
  assert.equal(overTolerance.ok ? null : overTolerance.reason, "survival-time-out-of-range");
});

test("champion reads select an explicit current profile board while legacy GET remains default", async () => {
  const reads: Array<GameplayProfileIdentity | null | undefined> = [];
  const store = createSharedChampionStoreStub({
    async getChampion(identity) {
      reads.push(identity);
      return null;
    },
  });
  const identity = GAMEPLAY_PROFILE_IDENTITIES["mobile-human"];
  const explicitUrl = new URL("https://example.test/api/high-score");
  explicitUrl.searchParams.set("profileId", identity.profileId);
  explicitUrl.searchParams.set("tuningRevision", identity.tuningRevision);
  explicitUrl.searchParams.set("balanceSeason", identity.balanceSeason);

  const explicitResponse = await handleSharedChampionRequest(new Request(explicitUrl), store);
  assert.equal(explicitResponse.status, 200);
  assert.deepEqual(reads[0], identity);

  const legacyResponse = await handleSharedChampionRequest(
    new Request("https://example.test/api/high-score"),
    store,
  );
  assert.equal(legacyResponse.status, 200);
  assert.equal(reads[1], null);

  const partialResponse = await handleSharedChampionRequest(
    new Request("https://example.test/api/high-score?profileId=mobile-human"),
    store,
  );
  assert.equal(partialResponse.status, 400);
  assert.equal(reads.length, 2);
});

test("run start requires and persists the complete current profile identity", async () => {
  const identity = GAMEPLAY_PROFILE_IDENTITIES["desktop-agent"];
  const issueInputs: Array<Parameters<SharedChampionStore["issueRunToken"]>[0]> = [];
  const store = createSharedChampionStoreStub({
    async issueRunToken(input) {
      issueInputs.push(input);
      return createRunTokenRecord({
        runId: input.runId,
        playerName: input.playerName,
        controlMode: input.controlMode,
        identity: input.profileIdentity,
        claimedAt: null,
      });
    },
  });
  const request = new Request("https://example.test/api/run/start", {
    method: "POST",
    headers: {
      "content-type": "application/json; charset=utf-8",
      origin: "https://example.test",
    },
    body: JSON.stringify({
      playerName: "Agent Ace",
      controlMode: "agent",
      mapId: "bazaar-map",
      ...identity,
    }),
  });

  const response = await handleSharedChampionRunStartRequest(request, store);
  assert.equal(response.status, 200);
  const body = await response.json() as Record<string, unknown>;
  assert.equal(body.profileId, identity.profileId);
  assert.equal(body.tuningRevision, identity.tuningRevision);
  assert.equal(body.balanceSeason, identity.balanceSeason);
  assert.equal(body.boardKey, deriveSharedChampionBoardKey(identity));
  assert.equal(body.ruleset, SHARED_CHAMPION_SCORE_RULESET);
  assert.deepEqual(issueInputs[0]?.profileIdentity, identity);

  const staleResponse = await handleSharedChampionRunStartRequest(
    new Request("https://example.test/api/run/start", {
      method: "POST",
      headers: {
        "content-type": "application/json; charset=utf-8",
        origin: "https://example.test",
      },
      body: JSON.stringify({
        playerName: "Agent Ace",
        controlMode: "agent",
        mapId: "bazaar-map",
        ...identity,
        tuningRevision: `${identity.tuningRevision}-stale`,
      }),
    }),
    store,
  );
  assert.equal(staleResponse.status, 400);
  assert.equal(issueInputs.length, 1);
});

test("human runs survive wave breaks and long pauses while tokens stay single-use and expire", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const store = createInMemorySharedChampionStore();
  const start = async (profile: "desktop-human" | "mobile-human" | "desktop-agent") => {
    const identity = GAMEPLAY_PROFILE_IDENTITIES[profile];
    const response = await handleSharedChampionRunStartRequest(new Request("https://example.test/api/run/start", {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://example.test" },
      body: JSON.stringify({
        playerName: "Runner", mapId: "bazaar-map",
        controlMode: profile === "desktop-agent" ? "agent" : "human", ...identity,
      }),
    }), store);
    assert.equal(response.status, 200);
    const { runToken, expiresAt } = await response.json() as { runToken: string; expiresAt: string };
    return {
      runToken,
      expiresAt: Date.parse(expiresAt),
      finish: (summary: unknown = createValidRunFinishSummary(), checkpoint?: unknown) =>
        handleSharedChampionRunFinishRequest(createRunFinishRequest({ identity, runToken, summary, checkpoint }), store),
    };
  };

  const desktop = await start("desktop-human");
  const mobile = await start("mobile-human");
  const abandoned = await start("desktop-human");
  const agent = await start("desktop-agent");
  assert.equal(agent.expiresAt, Date.now() + 30 * 60_000);
  assert.equal(desktop.expiresAt, Date.now() + 6 * 3_600_000);
  assert.equal(mobile.expiresAt, desktop.expiresAt);

  // 27:57 of play, 51 full three-second intermissions and three seconds of overhead.
  t.mock.timers.tick(22_000);
  const checkpoint = stampCheckpoint(desktop.runToken, [21_228, 10, 0, 20, 10, 0]);
  assert(checkpoint);
  t.mock.timers.tick(1_811_000);
  const result = await desktop.finish({
    survivalTimeS: 1677, kills: 790, headshots: 0, headshotsPerWave: Array(51).fill(0),
    shotsFired: 1580, shotsHit: 790, accuracy: 50, finalScore: 44638,
    splits: Array.from({ length: 84 }, (_, i) => {
      const ms = Math.min((i + 1) * 20_000, 1_677_000);
      const k = Math.floor(790 * ms / 1_677_000);
      return [ms, k, 0, k * 2, k, 0];
    }),
  }, checkpoint);
  assert.equal(result.status, 200);
  assert.equal((await store.getChampion(GAMEPLAY_PROFILE_IDENTITIES["desktop-human"]))?.score, 44638);
  assert.equal((await desktop.finish()).status, 409);
  assert.equal((await agent.finish()).status, 410);

  t.mock.timers.setTime(mobile.expiresAt - 1);
  assert.equal((await mobile.finish({ ...createValidRunFinishSummary(), survivalTimeS: 7200 })).status, 200);
  t.mock.timers.tick(1);
  assert.equal((await abandoned.finish()).status, 410);
});

test("in-memory competitive champions and losing run records stay isolated by profile", async () => {
  const store = createInMemorySharedChampionStore();
  const desktopIdentity = GAMEPLAY_PROFILE_IDENTITIES["desktop-human"];
  const mobileIdentity = GAMEPLAY_PROFILE_IDENTITIES["mobile-human"];
  const baseInput = {
    summary: createValidRunFinishSummary(),
    elapsedMs: 1000,
    clientIpFingerprint: null,
    userAgentFingerprint: null,
  };

  const desktopWinner = await store.finalizeValidatedRun({
    ...baseInput,
    tokenRecord: createRunTokenRecord({
      runId: "desktop-winner",
      playerName: "Desktop Ace",
      controlMode: "human",
      identity: desktopIdentity,
    }),
    score: 50,
  });
  const buffUsage = {
    maxStack: 1, fivePlusMs: 0, longestFivePlusMs: 0, fivePlusKills: 0, fivePlusBerserkerMs: 0, bonusOrbs: 0,
    byType: { rapid_fire: { activations: 1, refreshes: 0, activeMs: 200, longestMs: 200, kills: 0 } },
  };
  const desktopLoser = await store.finalizeValidatedRun({
    ...baseInput,
    summary: { ...baseInput.summary, buffUsage },
    tokenRecord: createRunTokenRecord({
      runId: "desktop-loser",
      playerName: "Desktop Two",
      controlMode: "human",
      identity: desktopIdentity,
    }),
    score: 5,
  });
  const mobileWinner = await store.finalizeValidatedRun({
    ...baseInput,
    tokenRecord: createRunTokenRecord({
      runId: "mobile-winner",
      playerName: "Mobile Ace",
      controlMode: "human",
      identity: mobileIdentity,
    }),
    score: 10,
  });

  assert.equal(desktopWinner.updated, true);
  assert.equal(desktopLoser.updated, false);
  assert.equal(desktopLoser.champion?.holderName, "Desktop Ace");
  assert.equal(desktopLoser.run.championUpdated, false);
  assert.deepEqual(desktopLoser.run.buffUsage, buffUsage);
  assert.equal(desktopLoser.run.extraKills, 0);
  assert.equal(desktopWinner.run.buffUsage, null);
  assert.equal(desktopWinner.run.extraKills, null);
  assert.equal(mobileWinner.updated, true);
  assert.equal((await store.getChampion(desktopIdentity))?.score, 50);
  assert.equal((await store.getChampion(mobileIdentity))?.score, 10);
  assert.equal(await store.getChampion(), null, "legacy combined board must remain read-only");
});

test("revisions share a champion but keep strict run identity and season boundaries", async () => {
  const current = GAMEPLAY_PROFILE_IDENTITIES["desktop-human"];
  const earlier = { ...current, tuningRevision: "previous-release" };
  const nextSeason = { ...current, balanceSeason: "next-season" };
  assert.equal(deriveSharedChampionBoardKey(current), deriveSharedChampionBoardKey(earlier));
  assert.notEqual(deriveSharedChampionBoardKey(current), deriveSharedChampionBoardKey(nextSeason));

  const store = createInMemorySharedChampionStore();
  const previous = createRunTokenRecord({
    runId: "incumbent", playerName: "Keeper", controlMode: "human", identity: earlier,
  });
  await store.finalizeValidatedRun({
    tokenRecord: previous, score: 5, elapsedMs: 1_000, summary: createValidRunFinishSummary(),
    clientIpFingerprint: null, userAgentFingerprint: null,
  });
  const champion = await store.getChampion(current);
  assert.equal(champion?.holderName, "Keeper");
  assert.equal(champion.tuningRevision, earlier.tuningRevision);
  assert.equal(await store.getChampion(nextSeason), null);

  const mismatched = createSharedChampionStoreStub({
    async consumeRunToken() { return { status: "consumed", record: previous }; },
    async finalizeValidatedRun() { throw new Error("must reject a mismatched revision before scoring"); },
  });
  const response = await handleSharedChampionRunFinishRequest(
    createRunFinishRequest({ identity: current }), mismatched,
  );
  assert.equal(response.status, 409);
  assert.equal((await response.json() as { reason: string }).reason, "profile-identity-mismatch");
});

test("timed agent records stay separate from wave runs, including finishes during rollout", async () => {
  const current = GAMEPLAY_PROFILE_IDENTITIES["desktop-agent"];
  const previous = {
    ...current, tuningRevision: "desktop-agent-baseline-9083f7b44dfa-r17", balanceSeason: "preseason-2026-08",
  };
  const store = createInMemorySharedChampionStore();
  const finish = (identity: GameplayProfileIdentity, runId: string, summary: unknown) =>
    handleSharedChampionRunFinishRequest(createRunFinishRequest({ identity, summary }), {
      ...store,
      async consumeRunToken() {
        return {
          status: "consumed", record: createRunTokenRecord({
            identity, runId, playerName: "Scout", controlMode: "agent", claimedAt: "2026-03-08T00:05:00.000Z",
          }),
        };
      },
    });

  const waves = { ...createValidRunFinishSummary(), survivalTimeS: 280 };
  assert.equal((await finish(previous, "previous", waves)).status, 200);
  assert.equal((await store.getChampion(previous))?.score, 5);
  assert.equal(await store.getChampion(current), null);

  const overTime = await finish(current, "too-long", { ...waves, survivalTimeS: 120.1 });
  assert.equal(overTime.status, 422);
  assert.deepEqual(await overTime.json(), {
    accepted: false, updated: false, champion: null, reason: "survival-time-out-of-range",
  });
  assert.equal(await store.getChampion(current), null);

  const assault = {
    survivalTimeS: 120, kills: 11, headshots: 2, headshotsPerWave: [2, 0],
    shotsHit: 2, shotsFired: 2, extraKills: 9, accuracy: 100, finalScore: 67, deathCause: "unknown",
  };
  assert.equal((await finish(current, "survived", assault)).status, 200);
  assert.equal((await store.getChampion(current))?.score, 67);
  assert.equal((await store.getChampion(previous))?.score, 5);
  assert.equal((await finish(previous, "cross-wave", assault)).status, 422);
  assert.equal(await store.getChampion(GAMEPLAY_PROFILE_IDENTITIES["desktop-human"]), null);
});

test("previous rules and mixed board keys cannot submit to a current board", async () => {
  const identity = GAMEPLAY_PROFILE_IDENTITIES["desktop-human"];
  const token = createRunTokenRecord({
    runId: "during-rollout", playerName: "Runner", controlMode: "human", identity,
  });
  const oldKey = "profile-v2:wave-score-v4-k5-wi2-hs2x-b10:preseason-2026-08:desktop-human";
  const store = createInMemorySharedChampionStore();
  for (const tokenRecord of [
    { ...token, ruleset: LEGACY_FIXED_WAVE_RULESET, boardKey: oldKey },
    { ...token, ruleset: LEGACY_FIXED_WAVE_RULESET },
    { ...token, boardKey: oldKey },
    { ...token, boardKey: ["profile-v1", SHARED_CHAMPION_SCORE_RULESET,
      identity.balanceSeason, identity.profileId, identity.tuningRevision].join(":") },
  ] as const) {
    const response = await handleSharedChampionRunFinishRequest(createRunFinishRequest({ identity }), {
      ...store, async consumeRunToken() { return { status: "consumed", record: tokenRecord }; },
    });
    assert.equal(response.status, 409);
    if (tokenRecord.ruleset === LEGACY_FIXED_WAVE_RULESET) {
      assert.deepEqual(await response.json(), {
        accepted: false, updated: false, champion: null, reason: "run-token-ruleset-mismatch",
      });
    }
    await assert.rejects(store.finalizeValidatedRun({
      tokenRecord, summary: createValidRunFinishSummary(), elapsedMs: 1_000,
      score: 5, clientIpFingerprint: null, userAgentFingerprint: null,
    }), /profile identity/);
    assert.equal(await store.getChampion(identity), null);
  }
});

test("accepted audits retain their original rules, board, revision, score and wave progress", () => {
  const revision = "desktop-human-baseline-ae7e6e5c23ae-r8";
  const identity = GAMEPLAY_PROFILE_IDENTITIES["desktop-human"];
  const legacy = "wave-score-v4-k5-wi2-hs2x-b10:preseason-2026-08:desktop-human";
  const current = deriveSharedChampionBoardKey(identity);
  const issued = new Date("2026-03-08T00:00:00.000Z");
  const claimed = new Date(issued.getTime() + 10_000);
  const rows = [
    ["original", LEGACY_FIXED_WAVE_RULESET, "profile-v1:" + legacy + ":" + revision, revision],
    ["previous", LEGACY_FIXED_WAVE_RULESET, "profile-v2:" + legacy, "previous-release"],
    ["current", SHARED_CHAMPION_SCORE_RULESET, current, identity.tuningRevision],
    ["wrong-key", SHARED_CHAMPION_SCORE_RULESET, "profile-v2:" + legacy, identity.tuningRevision],
    ["wrong-revision", LEGACY_FIXED_WAVE_RULESET, "profile-v1:" + legacy + ":" + revision, "wrong"],
    ["wrong-audit", LEGACY_FIXED_WAVE_RULESET, "profile-v2:" + legacy, revision],
  ] as const;
  const plan = planSharedChampionAcceptedRunBackfill({
    acceptedAudits: rows.map(([run_id, ruleset]) => ({
      id: run_id, run_id, created_at: claimed,
      payload: { elapsedMs: 10_000, ruleset: run_id === "wrong-audit" ? SHARED_CHAMPION_SCORE_RULESET : ruleset, summary: {
        ...createValidRunFinishSummary(),
        survivalTimeS: 10, kills: 31, shotsFired: 31, shotsHit: 31,
        headshotsPerWave: ruleset === LEGACY_FIXED_WAVE_RULESET ? [0, 0, 0, 0] : [0, 0, 0],
        finalScore: ruleset === LEGACY_FIXED_WAVE_RULESET ? 221 : 219,
      } },
    })),
    runTokensByRunId: new Map(rows.map(([run_id, ruleset, board_key, tuning_revision]) => [run_id, {
      run_id, ruleset, board_key, tuning_revision,
      profile_id: identity.profileId, balance_season: identity.balanceSeason,
      issued_at: issued, claimed_at: claimed, expires_at: new Date(issued.getTime() + 1_800_000),
      player_name: "Runner", control_mode: "human", map_id: "bazaar-map",
      claim_ip_fingerprint: null, claim_user_agent_fingerprint: null,
      created_ip_fingerprint: null, created_user_agent_fingerprint: null,
    }])),
    existingRunIds: new Set(),
  });
  assert.deepEqual(plan.malformedRunIds, ["wrong-key", "wrong-revision", "wrong-audit"]);
  assert.deepEqual(plan.inserts.map(r => [r.runId, r.ruleset, r.boardKey, r.tuningRevision]),
    rows.slice(0, 3));
  assert.deepEqual(plan.inserts.map(r => [r.score, r.wavesCleared, r.waveReached]),
    [[221, 3, 4], [221, 3, 4], [219, 2, 3]]);
  assert.ok(plan.inserts.every(r => r.buffUsage === null && r.extraKills === null));
});

test("audit backfill scores the same human board under each token's original wave sizes", () => {
  const current = GAMEPLAY_PROFILE_IDENTITIES["desktop-human"];
  const previous = { ...current, tuningRevision: "desktop-human-baseline-20b39e4fb1b7-r18" };
  const boardKey = deriveSharedChampionBoardKey(current);
  assert.equal(deriveSharedChampionBoardKey(previous), boardKey);
  const start = new Date("2026-03-08T00:00:00.000Z");
  const finish = new Date(start.getTime() + 60_000);
  const rows = [
    ["before", previous, 9, 1277], ["after", current, 8, 1275],
    ["stale", current, 9, 1277], ["future", previous, 8, 1275],
  ] as const;
  const report = planSharedChampionAcceptedRunBackfill({
    acceptedAudits: rows.map(([run_id, , count, finalScore]) => ({
      id: run_id, run_id, created_at: finish, payload: { wallElapsedMs: 60_000, summary: {
        survivalTimeS: 60, kills: 101, shotsFired: 101, shotsHit: 101, accuracy: 100,
        headshots: 0, headshotsPerWave: Array(count).fill(0), finalScore,
      } },
    })),
    runTokensByRunId: new Map(rows.map(([run_id, identity]) => [run_id, {
      run_id, ruleset: SHARED_CHAMPION_SCORE_RULESET, board_key: boardKey,
      tuning_revision: identity.tuningRevision, profile_id: identity.profileId, balance_season: identity.balanceSeason,
      issued_at: start, claimed_at: finish, expires_at: new Date(start.getTime() + 1_800_000),
      player_name: "Runner", control_mode: "human", map_id: "bazaar-map",
      claim_ip_fingerprint: null, claim_user_agent_fingerprint: null,
      created_ip_fingerprint: null, created_user_agent_fingerprint: null,
    }])),
    existingRunIds: new Set(),
  });
  assert.deepEqual(report.inserts.map(run => [run.runId, run.score, run.wavesCleared, run.waveReached]), [
    ["before", 1277, 8, 9], ["after", 1275, 7, 8],
  ]);
  assert.deepEqual(report.malformedRunIds, ["stale", "future"]);
});

test("audit backfill checks assault time and multi-kills against the issued season", () => {
  const current = GAMEPLAY_PROFILE_IDENTITIES["desktop-agent"];
  const previous = {
    ...current, tuningRevision: "desktop-agent-baseline-9083f7b44dfa-r17", balanceSeason: "preseason-2026-08",
  };
  const start = new Date("2026-03-08T00:00:00.000Z");
  const finish = new Date(start.getTime() + 300_000);
  const assault = {
    survivalTimeS: 120, kills: 11, headshots: 2, headshotsPerWave: [2, 0],
    shotsHit: 2, shotsFired: 2, extraKills: 9, accuracy: 100, finalScore: 67, deathCause: "unknown",
  };
  const waves = { ...createValidRunFinishSummary(), survivalTimeS: 280 };
  const rows = [
    ["waves", previous, waves], ["assault", current, assault],
    ["too-long", current, waves], ["cross-wave", previous, assault],
  ] as const;
  const report = planSharedChampionAcceptedRunBackfill({
    acceptedAudits: rows.map(([run_id, , summary]) => ({
      id: run_id, run_id, created_at: finish, payload: { wallElapsedMs: 300_000, summary },
    })),
    runTokensByRunId: new Map(rows.map(([run_id, identity]) => [run_id, {
      run_id, ruleset: SHARED_CHAMPION_SCORE_RULESET, board_key: deriveSharedChampionBoardKey(identity),
      tuning_revision: identity.tuningRevision, profile_id: identity.profileId, balance_season: identity.balanceSeason,
      issued_at: start, claimed_at: finish, expires_at: new Date(start.getTime() + 1_800_000),
      player_name: "Scout", control_mode: "agent", map_id: "bazaar-map",
      claim_ip_fingerprint: null, claim_user_agent_fingerprint: null,
      created_ip_fingerprint: null, created_user_agent_fingerprint: null,
    }])),
    existingRunIds: new Set(),
  });
  assert.deepEqual(report.inserts.map(run => [run.runId, run.score, run.balanceSeason]), [
    ["waves", 5, previous.balanceSeason], ["assault", 67, current.balanceSeason],
  ]);
  assert.deepEqual(report.malformedRunIds, ["too-long", "cross-wave"]);
});

test("run finish consumes but cannot switch a token to another profile board", async () => {
  const tokenIdentity = GAMEPLAY_PROFILE_IDENTITIES["desktop-human"];
  const requestedIdentity = GAMEPLAY_PROFILE_IDENTITIES["mobile-human"];
  const auditEvents: SharedChampionAuditEvent[] = [];
  let finalizeCalls = 0;
  const store = createSharedChampionStoreStub({
    async consumeRunToken() {
      return {
        status: "consumed" as const,
        record: createRunTokenRecord({
          runId: "profile-tamper",
          playerName: "Honest Name",
          controlMode: "human",
          identity: tokenIdentity,
        }),
      };
    },
    async finalizeValidatedRun() {
      finalizeCalls += 1;
      throw new Error("identity mismatch must not finalize");
    },
    async recordAuditEvent(event) {
      auditEvents.push(event);
    },
  });

  const response = await handleSharedChampionRunFinishRequest(
    createRunFinishRequest({ identity: requestedIdentity }),
    store,
  );
  assert.equal(response.status, 409);
  assert.equal((await response.json() as { reason: string }).reason, "profile-identity-mismatch");
  assert.equal(finalizeCalls, 0);
  assert.equal(auditEvents[0]?.reason, "profile-identity-mismatch");
});

test("run finish rejects malformed token names instead of returning 500", async () => {
  const identity = GAMEPLAY_PROFILE_IDENTITIES["desktop-human"];
  const champion = createSharedChampion({
    holderName: "Clean Champ",
    score: 77,
    controlMode: "human",
    updatedAt: "2026-03-08T12:00:00.000Z",
    identity,
  });
  const auditEvents: SharedChampionAuditEvent[] = [];
  let finalizeCalls = 0;
  const store = createSharedChampionStoreStub({
    async getChampion() {
      return champion;
    },
    async consumeRunToken() {
      return {
        status: "consumed" as const,
        record: createRunTokenRecord({
          runId: "legacy-run",
          playerName: "Bad<Name",
          controlMode: "human" as const,
          identity,
        }),
      };
    },
    async finalizeValidatedRun() {
      finalizeCalls += 1;
      throw new Error("finalizeValidatedRun should not be called for malformed legacy names");
    },
    async recordAuditEvent(event) {
      auditEvents.push(event);
    },
  });

  const response = await handleSharedChampionRunFinishRequest(createRunFinishRequest(), store);
  assert.equal(response.status, 422);
  assert.deepEqual(await response.json(), {
    accepted: false,
    updated: false,
    champion,
    reason: "invalid-run-token-player-name",
  });
  assert.equal(finalizeCalls, 0);
  assert.equal(auditEvents.length, 1);
  assert.equal(auditEvents[0]?.eventType, "run-finish");
  assert.equal(auditEvents[0]?.outcome, "rejected");
  assert.equal(auditEvents[0]?.runId, "legacy-run");
  assert.equal(auditEvents[0]?.reason, "invalid-run-token-player-name");
  assert.deepEqual(auditEvents[0]?.payload, {
    mapId: "bazaar-map",
    playerName: "Bad<Name",
    controlMode: "human",
    profileId: identity.profileId,
    tuningRevision: identity.tuningRevision,
    balanceSeason: identity.balanceSeason,
    boardKey: deriveSharedChampionBoardKey(identity),
  });
  assert.match(auditEvents[0]?.ipFingerprint ?? "", /^[0-9a-f]{64}$/);
  assert.match(auditEvents[0]?.userAgentFingerprint ?? "", /^[0-9a-f]{64}$/);
});

test("run finish normalizes token names and persists active elapsed across pauses", async () => {
  const identity = GAMEPLAY_PROFILE_IDENTITIES["desktop-agent"];
  const finalizeStore = createInMemorySharedChampionStore();
  const auditEvents: SharedChampionAuditEvent[] = [];
  const finalizeInputs: Array<Parameters<SharedChampionStore["finalizeValidatedRun"]>[0]> = [];
  const store = createSharedChampionStoreStub({
    async consumeRunToken() {
      return {
        status: "consumed" as const,
        record: createRunTokenRecord({
          runId: "normalized-run",
          playerName: "  Legacy   Name  ",
          controlMode: "agent" as const,
          identity,
          claimedAt: "2026-03-08T00:00:20.000Z",
        }),
      };
    },
    async finalizeValidatedRun(input) {
      finalizeInputs.push(input);
      return finalizeStore.finalizeValidatedRun(input);
    },
    async recordAuditEvent(event) {
      auditEvents.push(event);
    },
  });

  const response = await handleSharedChampionRunFinishRequest(
    createRunFinishRequest({ identity }),
    store,
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    accepted: true,
    updated: true,
    champion: createSharedChampion({
      holderName: "Legacy Name",
      score: 5,
      controlMode: "agent",
      updatedAt: "2026-03-08T00:00:20.000Z",
      identity,
    }),
    reason: null,
  });
  assert.equal(finalizeInputs.length, 1);
  assert.equal(finalizeInputs[0]?.tokenRecord.playerName, "Legacy Name");
  assert.equal(finalizeInputs[0]?.elapsedMs, 1000);
  assert.equal(auditEvents.length, 1);
  assert.equal(auditEvents[0]?.outcome, "accepted");
  assert.deepEqual(auditEvents[0]?.payload, {
    playerName: "Legacy Name",
    controlMode: "agent",
    mapId: "bazaar-map",
    profileId: identity.profileId,
    tuningRevision: identity.tuningRevision,
    balanceSeason: identity.balanceSeason,
    boardKey: deriveSharedChampionBoardKey(identity),
    ruleset: SHARED_CHAMPION_SCORE_RULESET,
    elapsedMs: 1000,
    wallElapsedMs: 20_000,
    score: 5,
    updated: true,
    runId: "normalized-run",
    summary: createValidRunFinishSummary(),
  });
});

test("backfill planning is conservative and idempotent", () => {
  const issuedAt = new Date("2026-03-07T20:13:59.000Z");
  const claimedAt = new Date("2026-03-07T20:14:23.829Z");
  const acceptedAudits = [
    {
      id: "53",
      run_id: "b312c727-6912-4dc4-87a6-9a5cdb92cc26",
      created_at: claimedAt,
      payload: {
        updated: true,
        elapsedMs: 6437,
        summary: {
          kills: 10,
          accuracy: 100,
          shotsHit: 10,
          headshots: 0,
          headshotsPerWave: [0],
          deathCause: "enemy-fire",
          finalScore: 50,
          shotsFired: 10,
          survivalTimeS: 6,
        },
      },
    },
    {
      id: "58",
      run_id: "already-present",
      created_at: new Date("2026-03-07T20:17:39.756Z"),
      payload: {
        updated: true,
        elapsedMs: 43998,
        summary: {
          kills: 9,
          accuracy: 31.4,
          shotsHit: 16,
          headshots: 9,
          deathCause: "enemy-fire",
          finalScore: 112.5,
          shotsFired: 51,
          survivalTimeS: 43.7,
        },
      },
    },
    {
      id: "65",
      run_id: "missing-token",
      created_at: new Date("2026-03-08T02:07:33.481Z"),
      payload: {
        updated: true,
        elapsedMs: 207267,
        summary: {
          kills: 46,
          accuracy: 38.2,
          shotsHit: 92,
          headshots: 45,
          deathCause: "enemy-fire",
          finalScore: 572.5,
          shotsFired: 241,
          survivalTimeS: 207,
        },
      },
    },
    {
      id: "66",
      run_id: "bad-payload",
      created_at: new Date("2026-03-08T02:08:00.000Z"),
      payload: {
        updated: true,
        elapsedMs: 1000,
        summary: {
          kills: 4,
        },
      },
    },
  ];

  const runTokensByRunId = new Map([
    [
      "b312c727-6912-4dc4-87a6-9a5cdb92cc26",
      {
        run_id: "b312c727-6912-4dc4-87a6-9a5cdb92cc26",
        player_name: "Dimitri",
        control_mode: "human" as const,
        map_id: "bazaar-map",
        ruleset: null,
        balance_season: null,
        profile_id: null,
        tuning_revision: null,
        board_key: null,
        issued_at: issuedAt,
        expires_at: new Date("2026-03-07T20:43:59.000Z"),
        claimed_at: claimedAt,
        created_ip_fingerprint: "created-ip",
        created_user_agent_fingerprint: "created-ua",
        claim_ip_fingerprint: "claim-ip",
        claim_user_agent_fingerprint: "claim-ua",
      },
    ],
    [
      "bad-payload",
      {
        run_id: "bad-payload",
        player_name: "Broken",
        control_mode: "human" as const,
        map_id: "bazaar-map",
        ruleset: null,
        balance_season: null,
        profile_id: null,
        tuning_revision: null,
        board_key: null,
        issued_at: new Date("2026-03-08T02:07:50.000Z"),
        expires_at: new Date("2026-03-08T02:37:50.000Z"),
        claimed_at: new Date("2026-03-08T02:08:00.000Z"),
        created_ip_fingerprint: "created-ip",
        created_user_agent_fingerprint: "created-ua",
        claim_ip_fingerprint: "claim-ip",
        claim_user_agent_fingerprint: "claim-ua",
      },
    ],
    [
      "bad-name",
      {
        run_id: "bad-name",
        player_name: "Bad<Name",
        control_mode: "human" as const,
        map_id: "bazaar-map",
        ruleset: null,
        balance_season: null,
        profile_id: null,
        tuning_revision: null,
        board_key: null,
        issued_at: new Date("2026-03-08T02:08:10.000Z"),
        expires_at: new Date("2026-03-08T02:38:10.000Z"),
        claimed_at: new Date("2026-03-08T02:08:20.000Z"),
        created_ip_fingerprint: "created-ip",
        created_user_agent_fingerprint: "created-ua",
        claim_ip_fingerprint: "claim-ip",
        claim_user_agent_fingerprint: "claim-ua",
      },
    ],
  ]);

  acceptedAudits.push({
    id: "67",
    run_id: "bad-name",
    created_at: new Date("2026-03-08T02:08:20.000Z"),
    payload: {
      updated: true,
      elapsedMs: 1000,
      summary: {
        kills: 1,
        accuracy: 100,
        shotsHit: 1,
        headshots: 0,
        headshotsPerWave: [0],
        deathCause: "enemy-fire",
        finalScore: 5,
        shotsFired: 1,
        survivalTimeS: 1,
      },
    },
  });

  const report = planSharedChampionAcceptedRunBackfill({
    acceptedAudits,
    runTokensByRunId,
    existingRunIds: new Set(["already-present"]),
  });

  assert.equal(report.insertedRuns, 1);
  assert.equal(report.skippedExistingRuns, 1);
  assert.equal(report.orphanedAcceptedFinishes, 1);
  assert.equal(report.malformedAcceptedFinishes, 2);
  assert.deepEqual(report.insertedRunIds, ["b312c727-6912-4dc4-87a6-9a5cdb92cc26"]);
  assert.deepEqual(report.skippedRunIds, ["already-present"]);
  assert.deepEqual(report.orphanedRunIds, ["missing-token"]);
  assert.deepEqual(report.malformedRunIds, ["bad-payload", "bad-name"]);
  assert.equal(report.inserts.length, 1);
  assert.equal(report.inserts[0]?.buildId, null);
  assert.equal(report.inserts[0]?.createdAt, claimedAt.toISOString());
  assert.equal(report.inserts[0]?.playerName, "Dimitri");
  assert.equal(report.inserts[0]?.score, 50);
  assert.equal(report.inserts[0]?.elapsedMs, 6000);
  assert.equal(report.inserts[0]?.ruleset, LEGACY_FIXED_WAVE_RULESET);
  assert.equal(report.inserts[0]?.profileId, null);
  assert.equal(report.inserts[0]?.tuningRevision, null);
  assert.equal(report.inserts[0]?.balanceSeason, null);
  assert.equal(report.inserts[0]?.boardKey, null);
  assert.equal(report.inserts[0]?.clientIpFingerprint, "claim-ip");
  assert.equal(report.inserts[0]?.userAgentFingerprint, "claim-ua");
});

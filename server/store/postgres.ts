import type { Pool, PoolClient } from "pg";
import { withTransaction } from "./transaction.js";
import {
  type ResolvedSharedChampionStatsFilters,
  resolveBuildId,
  createRunCursor,
} from "../highScoreStats.js";
import {
  type SharedChampionStore,
  type ChampionRow,
  type RunTokenRow,
  type ChampionMutationRow,
  type OverviewRow,
  type RunRow,
  type NameRollupRow,
  type DailyRollupRow,
} from "./types.js";
import {
  deriveSharedChampionBoardKey,
  SITEWIDE_CHAMPION_BOARD_KEY,
  SHARED_CHAMPION_SCORE_RULESET,
  normalizeScore,
} from "../../apps/shared/highScore.js";
import {
  SELECT_CHAMPION_SQL,
  RUN_COLUMNS_SQL,
  RESERVE_RATE_LIMIT_SQL,
  SAVE_FINISH_RECEIPT_SQL,
  AGGREGATE_REJECTION_SQL,
  RETENTION_SWEEP_SQL,
  INSERT_RUN_TOKEN_SQL,
  CLAIM_RUN_TOKEN_SQL,
  SELECT_RUN_TOKEN_SQL,
  UPSERT_CHAMPION_SQL,
  INSERT_AUDIT_EVENT_SQL,
} from "./sql.js";
import {
  mapRowToChampion,
  normalizeRunTokenInput,
  mapRunTokenRow,
  getSharedChampionRunTokenProfileIdentity,
  requireSharedChampionName,
  normalizeRunRecord,
  insertRunRecord,
  mapOverviewRow,
  mapRunRow,
  mapNameRollupRow,
  mapDailyRollupRow,
} from "./records.js";

/**
 * Retention DELETEs used to run inline on every single write, so each request
 * paid for a scan of the whole retention window. They only need to keep up with
 * the insert rate, not run per-insert — sampling keeps the amortised cost
 * negligible while still bounding table growth.
 */
const RETENTION_SWEEP_PROBABILITY = 1 / 500;

function shouldRunRetentionSweep(): boolean {
  return Math.random() < RETENTION_SWEEP_PROBABILITY;
}

function applyRunFiltersSql(
  filters: ResolvedSharedChampionStatsFilters,
  values: unknown[],
  alias = "runs",
): string {
  const clauses: string[] = [];
  const push = (value: unknown): string => {
    values.push(value);
    return `$${values.length}`;
  };

  if (filters.fromDate) {
    clauses.push(`${alias}.ended_at >= ${push(filters.fromDate.toISOString())}`);
  }
  if (filters.toDate) {
    clauses.push(`${alias}.ended_at <= ${push(filters.toDate.toISOString())}`);
  }
  if (filters.controlMode) {
    clauses.push(`${alias}.control_mode = ${push(filters.controlMode)}`);
  }
  if (filters.mapId) {
    clauses.push(`${alias}.map_id = ${push(filters.mapId)}`);
  }
  if (filters.playerNameKey) {
    clauses.push(`${alias}.player_name_key = ${push(filters.playerNameKey)}`);
  }
  if (filters.profileId) {
    clauses.push(`${alias}.profile_id = ${push(filters.profileId)}`);
  }
  if (filters.tuningRevision) {
    clauses.push(`${alias}.tuning_revision = ${push(filters.tuningRevision)}`);
  }
  if (filters.balanceSeason) {
    clauses.push(`${alias}.balance_season = ${push(filters.balanceSeason)}`);
  }

  return clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
}

// Runtime-specific pooling and schema setup stay outside the shared SQL implementation.
export function createPostgresStore(
  getPool: (kind: "read" | "write") => Pool,
  ensureSchemaReady: () => Promise<void>,
  transaction?: PoolClient,
): SharedChampionStore {
  const write = () => transaction ?? getPool("write");
  return {
    async withRunFinish(task) {
      await ensureSchemaReady();
      return withTransaction(getPool("write"), async client =>
        task(createPostgresStore(getPool, async () => {}, client)));
    },
    async getChampion(identity = null) {
      await ensureSchemaReady();
      const boardKey = identity
        ? deriveSharedChampionBoardKey(identity)
        : SITEWIDE_CHAMPION_BOARD_KEY;
      const result = await write().query<ChampionRow>(SELECT_CHAMPION_SQL, [boardKey]);
      const row = result.rows[0];
      return row ? mapRowToChampion(row, `shared_champion_scores:${boardKey}`) : null;
    },
    async consumeRateLimit(key, limit) {
      await ensureSchemaReady();
      const result = await write().query(RESERVE_RATE_LIMIT_SQL, [key, limit.windowMs, limit.maxRequests]);
      const accepted = result.rowCount === 1;
      if (accepted && shouldRunRetentionSweep()) {
        // One request owns the Worker pool. Drain the sampled query before
        // the next command or pool shutdown so cleanup cannot be abandoned.
        await write().query(RETENTION_SWEEP_SQL).catch(() => {
          console.warn("[shared-champion] delayed retention sweep.");
        });
      }
      return accepted;
    },
    async issueRunToken(input) {
      await ensureSchemaReady();
      const normalized = normalizeRunTokenInput(input);
      const result = await write().query<RunTokenRow>(INSERT_RUN_TOKEN_SQL, [
        normalized.runId,
        normalized.tokenHash,
        normalized.playerName,
        normalized.controlMode,
        normalized.mapId,
        normalized.ruleset,
        normalized.balanceSeason,
        normalized.profileId,
        normalized.tuningRevision,
        normalized.boardKey,
        normalized.expiresAt,
        normalized.clientIpFingerprint,
        normalized.userAgentFingerprint,
      ]);
      const row = result.rows[0];
      if (!row) {
        throw new Error("Failed to issue shared champion run token.");
      }
      return mapRunTokenRow(row);
    },
    async consumeRunToken(input) {
      await ensureSchemaReady();
      const normalizedTokenHash = input.tokenHash.trim();
      const result = await write().query<RunTokenRow>(CLAIM_RUN_TOKEN_SQL, [
        normalizedTokenHash,
        input.clientIpFingerprint?.trim() || null,
        input.userAgentFingerprint?.trim() || null,
      ]);
      const consumed = result.rows[0];
      if (consumed) {
        return {
          status: "consumed" as const,
          record: mapRunTokenRow(consumed),
        };
      }

      const lookup = await write().query<RunTokenRow>(SELECT_RUN_TOKEN_SQL, [normalizedTokenHash]);
      const row = lookup.rows[0] ?? null;
      if (!row) {
        return {
          status: "missing" as const,
          record: null,
        };
      }

      if (row.claimed_at !== null) {
        const replay = input.digest && row.finish_digest === input.digest && row.finish_receipt;
        return {
          status: "used" as const,
          ...(replay && { receipt: replay }),
          record: mapRunTokenRow(row),
        };
      }

      if (row.expires_at.getTime() <= Date.now()) {
        return {
          status: "expired" as const,
          record: mapRunTokenRow(row),
        };
      }

      return {
        status: "used" as const,
        record: mapRunTokenRow(row),
      };
    },
    async finalizeValidatedRun(input) {
      await ensureSchemaReady();
      const identity = getSharedChampionRunTokenProfileIdentity(input.tokenRecord);
      if (!identity) {
        throw new Error("Competitive runs require a token-bound gameplay profile identity.");
      }
      const boardKey = deriveSharedChampionBoardKey(identity);
      const finalize = async (client: PoolClient) => {
        // An eligible but uncorroborated record is history only. It must never
        // take the public lead until an owner disposes of the review.
        const championResult = input.reviewReason ? null :
          await client.query<ChampionMutationRow>(UPSERT_CHAMPION_SQL, [
          boardKey,
          SHARED_CHAMPION_SCORE_RULESET,
          identity.balanceSeason,
          identity.profileId,
          identity.tuningRevision,
          normalizeScore(input.score),
          requireSharedChampionName(input.tokenRecord.playerName),
          input.tokenRecord.controlMode,
        ]);
        const updated = championResult?.rows[0]?.updated === true;
        // A losing concurrent first insert can see no row in its original
        // statement snapshot. A separate SELECT sees the committed winner.
        const championRow = championResult?.rows[0]
          ?? (await client.query<ChampionRow>(SELECT_CHAMPION_SQL, [boardKey])).rows[0]
          ?? null;
        const normalizedRun = normalizeRunRecord({
          ...input,
          championUpdated: updated,
          reviewReason: input.reviewReason && (!championRow || input.score > championRow.score)
            ? input.reviewReason : null,
          createdAt: input.tokenRecord.claimedAt ? new Date(input.tokenRecord.claimedAt) : new Date(),
          buildId: input.buildId ?? resolveBuildId(),
        });
        const run = await insertRunRecord(client, normalizedRun);
        if (!run) {
          throw new Error("Failed to persist shared champion run.");
        }
        return {
          updated,
          champion: championRow ? mapRowToChampion(championRow, `shared_champion_scores:${boardKey}`) : null,
          run,
        };
      };
      if (transaction) return finalize(transaction);
      return withTransaction(getPool("write"), finalize);
    },
    async recordAuditEvent(event) {
      await ensureSchemaReady();
      if (event.outcome === "rejected") {
        await write().query(AGGREGATE_REJECTION_SQL, [event.eventType, event.reason ?? "unknown"]);
        return;
      }
      const args = [
        event.eventType,
        event.outcome,
        event.runId ?? null,
        event.ipFingerprint ?? null,
        event.userAgentFingerprint ?? null,
        event.reason ?? null,
        JSON.stringify(event.payload ?? null),
      ];
      if (event.receipt) {
        const sealed = await write().query(SAVE_FINISH_RECEIPT_SQL,
          [...args, event.receipt.digest, JSON.stringify(event.receipt.response), event.receipt.tokenHash]);
        if (sealed.rowCount !== 1) throw new Error("Run receipt could not be saved.");
      } else await write().query(INSERT_AUDIT_EVENT_SQL, args);
    },
    async getStatsOverview(filters) {
      await ensureSchemaReady();
      const values: unknown[] = [];
      const where = applyRunFiltersSql(filters, values);
      const query = `
        SELECT
          COUNT(*)::BIGINT AS total_runs,
          COALESCE(SUM(CASE WHEN runs.champion_updated THEN 1 ELSE 0 END), 0)::BIGINT AS champion_updates,
          COUNT(DISTINCT runs.player_name_key)::BIGINT AS unique_player_names,
          COALESCE(SUM(CASE WHEN runs.control_mode = 'human' THEN 1 ELSE 0 END), 0)::BIGINT AS human_runs,
          COALESCE(SUM(CASE WHEN runs.control_mode = 'agent' THEN 1 ELSE 0 END), 0)::BIGINT AS agent_runs,
          MAX(runs.score)::INTEGER AS best_score,
          AVG(runs.score)::DOUBLE PRECISION AS average_score,
          AVG(runs.accuracy_pct)::DOUBLE PRECISION AS average_accuracy_pct,
          MAX(runs.created_at) AS latest_run_at,
          MAX(CASE WHEN runs.champion_updated THEN runs.created_at ELSE NULL END) AS latest_champion_at
        FROM shared_champion_runs runs
        ${where};
      `;
      const result = await getPool("read").query<OverviewRow>(query, values);
      return mapOverviewRow(result.rows[0]);
    },
    async listRuns(filters) {
      await ensureSchemaReady();
      const values: unknown[] = [];
      const push = (value: unknown): string => {
        values.push(value);
        return `$${values.length}`;
      };
      const whereClauses: string[] = [];
      const baseWhere = applyRunFiltersSql(filters, values);
      if (baseWhere.length > 0) {
        whereClauses.push(baseWhere.replace(/^WHERE /, ""));
      }
      if (filters.championUpdated !== null) {
        whereClauses.push(`runs.champion_updated = ${push(filters.championUpdated)}`);
      }
      if (filters.cursor) {
        const createdAtParam = push(filters.cursor.createdAt);
        const runIdParam = push(filters.cursor.runId);
        whereClauses.push(`(runs.created_at, runs.run_id) < (${createdAtParam}, ${runIdParam})`);
      }
      const where = whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : "";
      const limitParam = push(filters.limit + 1);
      const query = `
        SELECT ${RUN_COLUMNS_SQL}
        FROM shared_champion_runs runs
        ${where}
        ORDER BY runs.created_at DESC, runs.run_id DESC
        LIMIT ${limitParam};
      `;
      const result = await getPool("read").query<RunRow>(query, values);
      const rows = result.rows.map(mapRunRow);
      const items = rows.slice(0, filters.limit);
      const next = rows.length > filters.limit ? items[items.length - 1] ?? null : null;
      return {
        items,
        nextCursor: next ? createRunCursor({ createdAt: next.createdAt, runId: next.runId }) : null,
      };
    },
    async listNames(filters, limit) {
      await ensureSchemaReady();
      const values: unknown[] = [];
      const where = applyRunFiltersSql(filters, values);
      values.push(limit);
      const query = `
        SELECT
          runs.player_name_key,
          MIN(runs.player_name) AS player_name,
          COUNT(*)::BIGINT AS total_runs,
          COALESCE(SUM(CASE WHEN runs.champion_updated THEN 1 ELSE 0 END), 0)::BIGINT AS champion_updates,
          COALESCE(SUM(CASE WHEN runs.control_mode = 'human' THEN 1 ELSE 0 END), 0)::BIGINT AS human_runs,
          COALESCE(SUM(CASE WHEN runs.control_mode = 'agent' THEN 1 ELSE 0 END), 0)::BIGINT AS agent_runs,
          MAX(runs.score)::INTEGER AS best_score,
          AVG(runs.score)::DOUBLE PRECISION AS average_score,
          AVG(runs.accuracy_pct)::DOUBLE PRECISION AS average_accuracy_pct,
          MAX(runs.created_at) AS latest_run_at
        FROM shared_champion_runs runs
        ${where}
        GROUP BY runs.player_name_key
        ORDER BY best_score DESC, latest_run_at DESC, runs.player_name_key ASC
        LIMIT $${values.length};
      `;
      const result = await getPool("read").query<NameRollupRow>(query, values);
      return result.rows.map(mapNameRollupRow);
    },
    async listDaily(filters, limit) {
      await ensureSchemaReady();
      const values: unknown[] = [];
      const where = applyRunFiltersSql(filters, values);
      values.push(limit);
      const query = `
        SELECT
          TO_CHAR(DATE_TRUNC('day', runs.ended_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
          COUNT(*)::BIGINT AS total_runs,
          COALESCE(SUM(CASE WHEN runs.champion_updated THEN 1 ELSE 0 END), 0)::BIGINT AS champion_updates,
          COUNT(DISTINCT runs.player_name_key)::BIGINT AS unique_player_names,
          COALESCE(SUM(CASE WHEN runs.control_mode = 'human' THEN 1 ELSE 0 END), 0)::BIGINT AS human_runs,
          COALESCE(SUM(CASE WHEN runs.control_mode = 'agent' THEN 1 ELSE 0 END), 0)::BIGINT AS agent_runs,
          MAX(runs.score)::INTEGER AS best_score,
          AVG(runs.score)::DOUBLE PRECISION AS average_score,
          AVG(runs.accuracy_pct)::DOUBLE PRECISION AS average_accuracy_pct
        FROM shared_champion_runs runs
        ${where}
        GROUP BY 1
        ORDER BY day DESC
        LIMIT $${values.length};
      `;
      const result = await getPool("read").query<DailyRollupRow>(query, values);
      return result.rows.map(mapDailyRollupRow);
    },
  };
}

import type { Pool } from "pg";
import { AGENT_SEASON as SEASON, type Standing, type VerifiedResult } from "../../apps/shared/agentRanked.js";
import { RETAIN_PAST_DAYS, TTL_MS, STARTS_PER_MINUTE, type AgentStore } from "./store.js";

// Only contend on a single IP or player. Retain the last 30 starts.
// ON CONFLICT tests the row after locking it.
const START = `
  WITH permit AS (
    INSERT INTO agent_fps_starts AS s (ip_hash, attempts)
    VALUES ($1, ARRAY[clock_timestamp()])
    ON CONFLICT (ip_hash) DO UPDATE SET
      attempts = array_append(s.attempts[greatest(1, cardinality(s.attempts) - ${STARTS_PER_MINUTE - 2}):], clock_timestamp()),
      updated_at = clock_timestamp()
    WHERE cardinality(s.attempts) < ${STARTS_PER_MINUTE}
       OR s.attempts[1] <= clock_timestamp() - interval '1 minute'
    RETURNING 1
  ), opened AS (
    INSERT INTO agent_fps_runs AS r (token_hash, season, day, player_id, name, seed)
    SELECT $2, $3, $4::date, $5, $6, $7 FROM permit
    ON CONFLICT (season, player_id) WHERE digest IS NULL DO UPDATE SET
      token_hash = EXCLUDED.token_hash, day = EXCLUDED.day, name = EXCLUDED.name, seed = EXCLUDED.seed,
      started_at = clock_timestamp()
    RETURNING 1
  )
  SELECT CASE WHEN EXISTS (SELECT FROM opened) THEN 'started' ELSE 'limited' END AS status
`;

// Seal the ticket before replaying. An identical retry may read the original
// outcome, but neither a race nor a replay may pay for a second simulation.
const CLAIM = `
  UPDATE agent_fps_runs SET digest = $3
   WHERE season = $1 AND token_hash = $2 AND digest IS NULL
     AND started_at > statement_timestamp() - interval '${TTL_MS} milliseconds'
     AND started_at <= statement_timestamp() - $4 * interval '1 millisecond'
  RETURNING seed, day::text, player_id
`;
const LOOKUP = `
  SELECT seed, day::text, player_id, digest, result, finished_at
    FROM agent_fps_runs
   WHERE season = $1 AND token_hash = $2
     AND started_at > statement_timestamp() - interval '${TTL_MS} milliseconds'
`;
const BANK = `
  WITH won AS (
    UPDATE agent_fps_runs SET result = $4::jsonb, finished_at = statement_timestamp()
     WHERE season = $1 AND token_hash = $2 AND digest = $3 AND finished_at IS NULL
    RETURNING season, day, player_id, name, finished_at
  ), promoted AS (
    INSERT INTO agent_fps_bests AS b (season, day, player_id, name, score, earned_at)
    SELECT w.season, d.day, w.player_id, w.name, $5, w.finished_at
      FROM won w CROSS JOIN LATERAL (VALUES (w.day), (NULL::date)) d(day)
     WHERE $5::integer IS NOT NULL
    ON CONFLICT (season, day, player_id) DO UPDATE
      SET score = EXCLUDED.score, name = EXCLUDED.name, earned_at = EXCLUDED.earned_at
    WHERE b.score < EXCLUDED.score
  )
  SELECT 1 FROM won
`;

// One snapshot. The index serves both leader reads. Only count the rows
// ahead of the requesting player when that player has a daily record.
const BOARD = `
  WITH today AS (
    SELECT name, left(player_id, 8) AS tag, score, earned_at, player_id
      FROM agent_fps_bests WHERE season = $1 AND day = $2
     ORDER BY score DESC, earned_at, player_id LIMIT 10
  ), personal AS (
    SELECT day, score, earned_at, player_id FROM agent_fps_bests
     WHERE season = $1 AND player_id = $3 AND (day = $2 OR day IS NULL)
  )
  SELECT
    coalesce((SELECT jsonb_agg(jsonb_build_object('name', name, 'tag', tag, 'score', score)
                   ORDER BY score DESC, earned_at, player_id) FROM today), '[]') AS top,
    (SELECT jsonb_build_object('name', name, 'tag', left(player_id, 8), 'score', score)
       FROM agent_fps_bests WHERE season = $1 AND day IS NULL
      ORDER BY score DESC, earned_at, player_id LIMIT 1) AS record,
    (SELECT score FROM personal WHERE day IS NULL) AS "personalBest",
    (SELECT score FROM personal WHERE day = $2) AS "dailyBest",
    (SELECT 1 + (SELECT count(*) FROM agent_fps_bests
                  WHERE season = $1 AND day = $2 AND score > p.score)
              + (SELECT count(*) FROM agent_fps_bests
                  WHERE season = $1 AND day = $2 AND score = p.score
                    AND (earned_at, player_id) < (p.earned_at, p.player_id))
       FROM personal p WHERE day = $2)::integer AS rank
`;

// A bounded, indexed sweep amortizes expiry across starts. Requests reject
// expired runs even before any cleanup. Season personal bests have a NULL day.
const CLEANUP = `
  WITH runs AS (
    DELETE FROM agent_fps_runs WHERE token_hash IN (
      SELECT token_hash FROM agent_fps_runs
       WHERE started_at <= statement_timestamp() - interval '${TTL_MS} milliseconds'
       ORDER BY started_at LIMIT 256 FOR UPDATE SKIP LOCKED
    )
  ), limits AS (
    DELETE FROM agent_fps_starts WHERE ip_hash IN (
      SELECT ip_hash FROM agent_fps_starts WHERE updated_at < statement_timestamp() - interval '2 minutes'
       ORDER BY updated_at LIMIT 256 FOR UPDATE SKIP LOCKED
    )
  )
  DELETE FROM agent_fps_bests WHERE (season, day, player_id) IN (
    SELECT season, day, player_id FROM agent_fps_bests
     WHERE day < (statement_timestamp() AT TIME ZONE 'UTC')::date - ${RETAIN_PAST_DAYS}
     ORDER BY day LIMIT 256 FOR UPDATE SKIP LOCKED
  )
`;

export function createPostgresAgentStore(pool: Pool): AgentStore {
  type Snapshot = { seed: string; day: string; player_id: string; digest: string | null;
    result: VerifiedResult | null; finished_at: Date | null };
  return {
    async start({ ipHash, tokenHash, day, playerId, name, seed }) {
      const { rows } = await pool.query<{ status: "started" | "limited" }>(
        START, [ipHash, tokenHash, SEASON, day, playerId, name, seed],
      );
      if (Math.random() < 1 / 64) {
        await pool.query(CLEANUP).catch(() => console.warn("[agent] expiry cleanup failed"));
      }
      return rows[0]!.status;
    },
    async claim({ tokenHash, digest, minimumMs }) {
      const row = (await pool.query<Snapshot>(CLAIM, [SEASON, tokenHash, digest, minimumMs])).rows[0];
      if (row) return { status: "claimed", seed: Number(row.seed), playerId: row.player_id, day: row.day, result: null };
      const prev = (await pool.query<Snapshot>(LOOKUP, [SEASON, tokenHash])).rows[0];
      if (!prev) return { status: "missing" };
      if (!prev.digest) return { status: "early" };
      if (prev.digest !== digest) return { status: "conflict" };
      if (!prev.finished_at) return { status: "pending" };
      return { status: "cached", seed: Number(prev.seed), playerId: prev.player_id, day: prev.day, result: prev.result };
    },
    async settle(tokenHash, digest, result) {
      const reply = await pool.query(BANK, [SEASON, tokenHash, digest, result ? JSON.stringify(result) : null, result?.score ?? null]);
      return reply.rowCount === 1;
    },
    async board(day, playerId) {
      const { rows } = await pool.query<Omit<Standing, "day">>(BOARD, [SEASON, day, playerId ?? null]);
      return { day, ...rows[0]! };
    },
  };
}

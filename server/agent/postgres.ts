import type { Pool } from "pg";
import { AGENT_DAILY_LIMIT, AGENT_SEASON as SEASON, type Standing, type VerifiedResult } from "../../apps/shared/agentRanked.js";
import { checkPace, CLAIM_LEASE_MS, RETAIN_PAST_DAYS, TTL_MS, STARTS_PER_MINUTE, type AgentStore, type StartStatus } from "./store.js";

// Skip IP writes once the day is full. The guarded upsert rechecks after
// locking the UTC day, so concurrent servers cannot spend the same slot.
// Admission and ticket issuance commit together in this one statement.
const START = `
  WITH available AS (
    SELECT 1 WHERE NOT EXISTS (
      SELECT 1 FROM agent_fps_days WHERE day = $4::date AND starts >= ${AGENT_DAILY_LIMIT}
    )
  ), permit AS (
    INSERT INTO agent_fps_starts AS s (ip_hash, attempts)
    SELECT $1, ARRAY[clock_timestamp()] FROM available
    ON CONFLICT (ip_hash) DO UPDATE SET
      attempts = array_append(s.attempts[greatest(1, cardinality(s.attempts) - ${STARTS_PER_MINUTE - 2}):], clock_timestamp()),
      updated_at = clock_timestamp()
    WHERE cardinality(s.attempts) < ${STARTS_PER_MINUTE}
       OR s.attempts[1] <= clock_timestamp() - interval '1 minute'
    RETURNING 1
  ), admitted AS (
    INSERT INTO agent_fps_days AS d (day, starts)
    SELECT $4::date, 1 FROM permit
    ON CONFLICT (day) DO UPDATE SET starts = d.starts + 1
    WHERE d.starts < ${AGENT_DAILY_LIMIT}
    RETURNING 1
  ), opened AS (
    INSERT INTO agent_fps_runs AS r (token_hash, season, day, player_id, name, seed, model)
    SELECT $2, $3, $4::date, $5, $6, $7, $8 FROM admitted
    ON CONFLICT (season, player_id) WHERE digest IS NULL DO UPDATE SET
      token_hash = EXCLUDED.token_hash, day = EXCLUDED.day, name = EXCLUDED.name, seed = EXCLUDED.seed,
      model = EXCLUDED.model, started_at = clock_timestamp()
    RETURNING 1
  )
  SELECT CASE WHEN EXISTS (SELECT FROM opened) THEN 'started'
              WHEN EXISTS (SELECT FROM available) AND NOT EXISTS (SELECT FROM permit) THEN 'limited'
              ELSE 'daily_limit' END AS status
`;

// A new start revokes outstanding overtime, even if verification was already
// in flight. Completed receipts for both phases remain readable until expiry.
const CURRENT = `NOT EXISTS (
  SELECT 1 FROM agent_fps_runs newer
   WHERE newer.season = r.season AND newer.player_id = r.player_id
     AND newer.started_at >= r.started_at AND newer.token_hash <> r.token_hash
)`;
const LIVE = `r.season = $1 AND r.token_hash = $2
  AND r.started_at > statement_timestamp() - interval '${TTL_MS} milliseconds'`;

// PostgreSQL checks these predicates again under its row lock. A stalled
// claim can be replaced exactly once and only for the original digest.
const LEASE = `interval '${CLAIM_LEASE_MS} milliseconds'`;
const CLAIM = `
  UPDATE agent_fps_runs r SET digest = $3, claimed_at = clock_timestamp(),
         claim_generation = CASE WHEN r.digest IS NULL THEN 1 ELSE 2 END
   WHERE ${LIVE} AND r.finished_at IS NULL
     AND (r.digest IS NULL OR (r.digest = $3 AND COALESCE(r.claim_generation, 1) = 1
       AND COALESCE(r.claimed_at, r.started_at) <= statement_timestamp() - ${LEASE}))
     AND r.started_at <= statement_timestamp() - $4 * interval '1 millisecond'
  RETURNING seed, day::text, player_id, claim_generation AS generation
`;
const CLAIM_OVERTIME = `
  UPDATE agent_fps_runs r SET overtime_digest = $3, overtime_claimed_at = clock_timestamp(),
         overtime_claim_generation = CASE WHEN r.overtime_digest IS NULL THEN 1 ELSE 2 END
   WHERE ${LIVE} AND r.digest = $5 AND r.finished_at IS NOT NULL
     AND r.result @> '{"qualified":true}' AND r.overtime_finished_at IS NULL
     AND (r.overtime_digest IS NULL OR (r.overtime_digest = $3 AND COALESCE(r.overtime_claim_generation, 1) = 1
       AND COALESCE(r.overtime_claimed_at, r.started_at) <= statement_timestamp() - ${LEASE}))
     AND r.started_at <= statement_timestamp() - $4 * interval '1 millisecond'
     AND ${CURRENT}
  RETURNING seed, day::text, player_id, overtime_claim_generation AS generation
`;
const LOOKUP = `
  SELECT seed, day::text, player_id, digest, result, finished_at,
         overtime_digest, overtime_result, overtime_finished_at, ${CURRENT} AS latest,
         CASE WHEN $3 THEN overtime_claim_generation ELSE claim_generation END AS generation,
         ceil(extract(epoch FROM (COALESCE(CASE WHEN $3 THEN overtime_claimed_at ELSE claimed_at END, started_at)
                                  + ${LEASE} - statement_timestamp())))::int AS remaining
    FROM agent_fps_runs r WHERE ${LIVE}
`;

// Update both overall boards from the same winning row. The pace is always
// copied from the banked sprint, never supplied by an overtime request.
const PROMOTE = `
    INSERT INTO agent_fps_bests AS b (season, day, player_id, name, model, score, earned_at, pace, proof)
    SELECT w.season, d.day, w.player_id, w.name, w.model, $5, w.earned_at,
           CASE WHEN d.day IS NULL AND w.sprint ? 'pace'
                THEN ARRAY(SELECT jsonb_array_elements_text(w.sprint->'pace')::integer) END, $7::jsonb
      FROM won w CROSS JOIN LATERAL (VALUES (w.day), (NULL::date)) d(day)
     WHERE $5::integer IS NOT NULL
    ON CONFLICT (season, day, player_id) DO UPDATE
      SET score = EXCLUDED.score, name = EXCLUDED.name, model = EXCLUDED.model,
          earned_at = EXCLUDED.earned_at, pace = EXCLUDED.pace, proof = EXCLUDED.proof
    WHERE b.score < EXCLUDED.score
`;
const BANK = `
  WITH won AS (
    UPDATE agent_fps_runs r SET result = $4::jsonb, finished_at = statement_timestamp()
     WHERE ${LIVE} AND r.digest = $3 AND r.finished_at IS NULL
       AND COALESCE(r.claim_generation, 1) = $6::smallint
       AND (r.claimed_at IS NULL OR r.claimed_at > statement_timestamp() - ${LEASE})
    RETURNING season, day, player_id, name, model, finished_at AS earned_at, result AS sprint
  ), counted AS (
    UPDATE agent_fps_days d
       SET verified = d.verified + ($5::integer IS NOT NULL)::int,
           invalid = d.invalid + ($5::integer IS NULL)::int,
           qualified = d.qualified + COALESCE((w.sprint @> '{"qualified":true}')::int, 0),
           recovered = d.recovered + ($6::smallint = 2)::int
      FROM won w WHERE d.day = w.day
  ), sprint_best AS (
    INSERT INTO agent_fps_sprints AS s (season, player_id, name, model, score, earned_at, proof)
    SELECT season, player_id, name, model, $5, earned_at, $7::jsonb FROM won WHERE $5::integer IS NOT NULL
    ON CONFLICT (season, player_id) DO UPDATE
      SET score = EXCLUDED.score, name = EXCLUDED.name, model = EXCLUDED.model,
          earned_at = EXCLUDED.earned_at, proof = EXCLUDED.proof
    WHERE s.score < EXCLUDED.score
  ), promoted AS (${PROMOTE})
  SELECT 1 FROM won
`;
const BANK_OVERTIME = `
  WITH won AS (
    UPDATE agent_fps_runs r SET overtime_result = $4::jsonb, overtime_finished_at = statement_timestamp()
     WHERE ${LIVE} AND r.digest = $8 AND r.overtime_digest = $3 AND r.overtime_finished_at IS NULL
       AND COALESCE(r.overtime_claim_generation, 1) = $6::smallint
       AND (r.overtime_claimed_at IS NULL OR r.overtime_claimed_at > statement_timestamp() - ${LEASE})
       AND ${CURRENT} AND ($4::jsonb IS NULL OR (
         ($4::jsonb->>'sprintScore')::integer = (r.result->>'score')::integer
         AND $5::integer >= (r.result->>'score')::integer
       ))
    RETURNING season, day, player_id, name, model, overtime_finished_at AS earned_at, result AS sprint
  ), counted AS (
    UPDATE agent_fps_days d
       SET overtime_verified = d.overtime_verified + ($5::integer IS NOT NULL)::int,
           overtime_invalid = d.overtime_invalid + ($5::integer IS NULL)::int,
           recovered = d.recovered + ($6::smallint = 2)::int
      FROM won w WHERE d.day = w.day
  ), promoted AS (${PROMOTE})
  SELECT 1 FROM won
`;

// One snapshot. The index serves both leader reads. Only count the rows
// ahead of the requesting player when that player has a daily record.
const BOARD = `
  WITH today AS (
    SELECT name, model, left(player_id, 8) AS tag, score, earned_at, player_id
      FROM agent_fps_bests WHERE season = $1 AND day = $2
     ORDER BY score DESC, earned_at, player_id LIMIT 10
  ), personal AS (
    SELECT day, score, earned_at, player_id, pace FROM agent_fps_bests
     WHERE season = $1 AND player_id = $3 AND (day = $2 OR day IS NULL)
  )
  SELECT
    coalesce((SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('name', name, 'model', model, 'tag', tag, 'score', score))
                   ORDER BY score DESC, earned_at, player_id) FROM today), '[]') AS top,
    (SELECT jsonb_strip_nulls(jsonb_build_object('name', name, 'model', model, 'tag', left(player_id, 8), 'score', score))
       FROM agent_fps_bests WHERE season = $1 AND day IS NULL
      ORDER BY score DESC, earned_at, player_id LIMIT 1) AS record,
    (SELECT score FROM personal WHERE day IS NULL) AS "personalBest",
    (SELECT pace FROM personal WHERE day IS NULL) AS "personalPace",
    (SELECT score FROM agent_fps_sprints WHERE season = $1 AND player_id = $3) AS "sprintBest",
    (SELECT jsonb_strip_nulls(jsonb_build_object('name', name, 'model', model, 'tag', left(player_id, 8), 'score', score))
       FROM agent_fps_sprints WHERE season = $1
      ORDER BY score DESC, earned_at, player_id LIMIT 1) AS "sprintRecord",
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

export function createPostgresAgentStore(pool: Pool, revision = "local-postgres"): AgentStore {
  type Snapshot = { generation: number; remaining: number; seed: string; day: string; player_id: string; digest: string | null;
    result: VerifiedResult | null; finished_at: Date | null; latest: boolean;
    overtime_digest: string | null; overtime_result: VerifiedResult | null; overtime_finished_at: Date | null };
  return {
    async start({ ipHash, tokenHash, day, playerId, name, seed, model }) {
      const { rows } = await pool.query<{ status: StartStatus }>(
        START, [ipHash, tokenHash, SEASON, day, playerId, name, seed, model ?? null],
      );
      if (rows[0]!.status === "started" && Math.random() < 1 / 64) {
        await pool.query(CLEANUP).catch(() => console.warn("[agent] expiry cleanup failed"));
      }
      return rows[0]!.status;
    },
    async claim({ tokenHash, digest, minimumMs, sprintDigest }) {
      const overtime = sprintDigest !== undefined;
      const args = [SEASON, tokenHash, digest, minimumMs];
      if (overtime) args.push(sprintDigest);
      const row = (await pool.query<Snapshot>(overtime ? CLAIM_OVERTIME : CLAIM, args)).rows[0];
      if (row) return { status: "claimed", generation: row.generation, seed: Number(row.seed), playerId: row.player_id, day: row.day, result: null };
      const prev = (await pool.query<Snapshot>(LOOKUP, [SEASON, tokenHash, overtime])).rows[0];
      if (!prev) return { status: "missing" };
      if (overtime) {
        if (prev.digest !== sprintDigest) return { status: "conflict" };
        if (!prev.finished_at) return { status: "pending" };
        if (!prev.result?.qualified) return { status: "conflict" };
        if (!prev.latest && !prev.overtime_finished_at) return { status: "missing" };
      }
      const sealed = overtime ? prev.overtime_digest : prev.digest;
      if (!sealed) return { status: "early" };
      if (sealed !== digest) return { status: "conflict" };
      if (!(overtime ? prev.overtime_finished_at : prev.finished_at)) {
        if (prev.remaining <= 0 && prev.generation === 2) return { status: "exhausted" };
        return { status: "pending", reclaimAfter: Math.max(2, Math.min(CLAIM_LEASE_MS / 1000, prev.remaining)) };
      }
      return { status: "cached", seed: Number(prev.seed), playerId: prev.player_id, day: prev.day,
        result: overtime ? prev.overtime_result : prev.result };
    },
    async settle(tokenHash, digest, result, sprintDigest, generation = 1) {
      checkPace(result);
      const proof = result && {
        revision, digest, sprintDigest, generation, ticks: result.ticks, kills: result.kills,
        headshots: result.headshots, shotsFired: result.shotsFired, shotsHit: result.shotsHit,
        hunts: result.hunts ?? 0, overtime: result.overtime ?? 0,
      };
      const args = [SEASON, tokenHash, digest, result ? JSON.stringify(result) : null, result?.score ?? null,
        generation, proof ? JSON.stringify(proof) : null];
      if (sprintDigest !== undefined) args.push(sprintDigest);
      const reply = await pool.query(sprintDigest !== undefined ? BANK_OVERTIME : BANK, args);
      return reply.rowCount === 1;
    },
    async board(day, playerId) {
      const { rows } = await pool.query<Omit<Standing, "day" | "personalPace"> & { personalPace: number[] | null }>(
        BOARD, [SEASON, day, playerId ?? null],
      );
      const { personalPace, ...standing } = rows[0]!;
      return { day, ...standing, ...(personalPace && { personalPace }) };
    },
  };
}

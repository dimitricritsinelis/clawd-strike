-- PostgreSQL 16. Apply as schema owner before enabling ranked play.
-- Isolated from the historical client-reported assault and human scores.
BEGIN;

-- Counts every issued ticket, including revoked and abandoned lives. One row
-- per UTC day across seasons, independent of ticket or leaderboard retention.
CREATE TABLE IF NOT EXISTS agent_fps_days (
  day date PRIMARY KEY,
  starts integer NOT NULL CHECK (starts BETWEEN 1 AND 5000)
);
-- Lifetime counters live with each day's reservation count. Once all tickets
-- have expired, starts - verified - invalid is the unconfirmed population.
ALTER TABLE agent_fps_days
  ADD COLUMN IF NOT EXISTS verified integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS invalid integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS qualified integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS overtime_verified integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS overtime_invalid integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS recovered integer NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS agent_fps_starts (
  ip_hash text PRIMARY KEY CHECK (ip_hash ~ '^[0-9a-f]{64}$'),
  attempts timestamptz[] NOT NULL CHECK (cardinality(attempts) BETWEEN 1 AND 30),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS agent_fps_starts_updated ON agent_fps_starts (updated_at);

CREATE TABLE IF NOT EXISTS agent_fps_runs (
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  season text NOT NULL,
  day date NOT NULL,
  player_id text NOT NULL CHECK (player_id ~ '^[0-9a-f]{64}$'),
  name varchar(15) NOT NULL CHECK (length(name) > 0),
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  seed bigint NOT NULL CHECK (seed BETWEEN 1 AND 4294967295),
  digest text CHECK (digest ~ '^[0-9a-f]{64}$'),
  result jsonb,
  finished_at timestamptz,
  CHECK (finished_at IS NULL OR (digest IS NOT NULL AND finished_at >= started_at)),
  CHECK (result IS NULL OR finished_at IS NOT NULL)
) WITH (fillfactor = 85);
CREATE UNIQUE INDEX IF NOT EXISTS agent_fps_active ON agent_fps_runs (season, player_id)
  WHERE digest IS NULL;
CREATE INDEX IF NOT EXISTS agent_fps_runs_started ON agent_fps_runs (started_at);
-- A second seal keeps the sprint receipt replayable after overtime. These
-- columns are nullable so existing tickets and previous seasons stay intact.
ALTER TABLE agent_fps_runs
  ADD COLUMN IF NOT EXISTS claimed_at timestamptz,
  ADD COLUMN IF NOT EXISTS claim_generation smallint CHECK (claim_generation BETWEEN 1 AND 2),
  ADD COLUMN IF NOT EXISTS overtime_claimed_at timestamptz,
  ADD COLUMN IF NOT EXISTS overtime_claim_generation smallint CHECK (overtime_claim_generation BETWEEN 1 AND 2),
  ADD COLUMN IF NOT EXISTS overtime_digest text CHECK (overtime_digest IS NULL OR (
    overtime_digest ~ '^[0-9a-f]{64}$' AND finished_at IS NOT NULL AND result IS NOT NULL
    AND result @> '{"qualified":true}'
  )),
  ADD COLUMN IF NOT EXISTS overtime_finished_at timestamptz CHECK (overtime_finished_at IS NULL OR (
    overtime_digest IS NOT NULL AND overtime_finished_at >= finished_at
  )),
  ADD COLUMN IF NOT EXISTS overtime_result jsonb CHECK (overtime_result IS NULL OR overtime_finished_at IS NOT NULL);
CREATE INDEX IF NOT EXISTS agent_fps_latest_run ON agent_fps_runs (season, player_id, started_at DESC);

-- A NULL day holds the season best. Only that row stores the replay's
-- first two minutes of pace, including the score at the start.
CREATE TABLE IF NOT EXISTS agent_fps_bests (
  season text NOT NULL,
  day date,
  player_id text NOT NULL CHECK (player_id ~ '^[0-9a-f]{64}$'),
  name varchar(15) NOT NULL CHECK (length(name) > 0),
  score integer NOT NULL CHECK (score >= 0),
  earned_at timestamptz NOT NULL,
  UNIQUE NULLS NOT DISTINCT (season, day, player_id)
);
ALTER TABLE agent_fps_bests ADD COLUMN IF NOT EXISTS pace integer[] CHECK (pace IS NULL OR (
  day IS NULL AND array_ndims(pace) = 1 AND cardinality(pace) BETWEEN 1 AND 121
  AND array_lower(pace, 1) = 1 AND pace[1] = 0 AND array_position(pace, NULL) IS NULL
  AND 0 <= ALL(pace) AND score >= ALL(pace)
));
ALTER TABLE agent_fps_bests ADD COLUMN IF NOT EXISTS proof jsonb;
-- Split these indexes so PostgreSQL can satisfy both LIMITs in index order.
-- A combined index starting with (season, day) can sort the entire season
-- for the day IS NULL lookup.
CREATE INDEX IF NOT EXISTS agent_fps_daily_leaders ON agent_fps_bests
  (season, day, score DESC, earned_at, player_id) INCLUDE (name) WHERE day IS NOT NULL;
CREATE INDEX IF NOT EXISTS agent_fps_season_leaders ON agent_fps_bests
  (season, score DESC, earned_at, player_id) INCLUDE (name) WHERE day IS NULL;
-- Compact index for the daily rank count and old-day cleanup.
CREATE INDEX IF NOT EXISTS agent_fps_score_counts ON agent_fps_bests
  (day, season, score) WHERE day IS NOT NULL;

-- A better sprint can have a lower final score than an older overtime
-- attempt. Keep independent names and tie timestamps for these records.
CREATE TABLE IF NOT EXISTS agent_fps_sprints (
  season text NOT NULL,
  player_id text NOT NULL CHECK (player_id ~ '^[0-9a-f]{64}$'),
  name varchar(15) NOT NULL CHECK (length(name) > 0),
  score integer NOT NULL CHECK (score >= 0),
  earned_at timestamptz NOT NULL,
  PRIMARY KEY (season, player_id)
);
CREATE INDEX IF NOT EXISTS agent_fps_sprint_leaders ON agent_fps_sprints
  (season, score DESC, earned_at, player_id) INCLUDE (name);
ALTER TABLE agent_fps_sprints ADD COLUMN IF NOT EXISTS proof jsonb;

-- A model belongs to the run that earned each record. Older entries have
-- no attribution, and replacing a ticket must not reuse its previous label.
ALTER TABLE agent_fps_runs ADD COLUMN IF NOT EXISTS model varchar(40);
ALTER TABLE agent_fps_bests ADD COLUMN IF NOT EXISTS model varchar(40);
ALTER TABLE agent_fps_sprints ADD COLUMN IF NOT EXISTS model varchar(40);

COMMIT;

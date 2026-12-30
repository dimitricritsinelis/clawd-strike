-- PostgreSQL 16. Apply as schema owner before enabling ranked play.
-- Isolated from the historical client-reported assault and human scores.
BEGIN;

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

-- A NULL day holds one season best per player. Daily and season records
-- update with the final reply in one database statement.
CREATE TABLE IF NOT EXISTS agent_fps_bests (
  season text NOT NULL,
  day date,
  player_id text NOT NULL CHECK (player_id ~ '^[0-9a-f]{64}$'),
  name varchar(15) NOT NULL CHECK (length(name) > 0),
  score integer NOT NULL CHECK (score >= 0),
  earned_at timestamptz NOT NULL,
  UNIQUE NULLS NOT DISTINCT (season, day, player_id)
);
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

COMMIT;

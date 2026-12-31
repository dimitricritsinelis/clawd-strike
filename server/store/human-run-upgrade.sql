-- PostgreSQL 16. Apply as schema owner before serving the new Human handlers.
-- Existing records, boards and active tickets remain intact.
ALTER TABLE shared_champion_run_tokens
  ADD COLUMN IF NOT EXISTS finish_digest TEXT CHECK (finish_digest ~ '^[0-9a-f]{64}$'),
  ADD COLUMN IF NOT EXISTS finish_receipt JSONB;

ALTER TABLE shared_champion_runs
  ADD COLUMN IF NOT EXISTS headshots_per_wave SMALLINT[] CHECK (cardinality(headshots_per_wave) <= 20000),
  ADD COLUMN IF NOT EXISTS score_evidence JSONB,
  ADD COLUMN IF NOT EXISTS review_reason TEXT CHECK (review_reason IN ('missing-checkpoint','sparse-splits','timing-discrepancy')),
  ADD COLUMN IF NOT EXISTS review_status TEXT CHECK (review_status IN ('pending','approved','declined','superseded')),
  ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_shared_champion_runs_ended_at
  ON shared_champion_runs(ended_at DESC);
CREATE INDEX IF NOT EXISTS idx_shared_champion_runs_pending
  ON shared_champion_runs(ended_at DESC, run_id)
  WHERE review_status = 'pending';

CREATE TABLE IF NOT EXISTS shared_champion_rate_limits (
  bucket TEXT PRIMARY KEY,
  attempts TIMESTAMPTZ[] NOT NULL CHECK (cardinality(attempts) BETWEEN 1 AND 120),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_shared_champion_rate_limits_updated
  ON shared_champion_rate_limits(updated_at);

-- Live reservations already made by the previous release still count.
CREATE INDEX IF NOT EXISTS idx_champion_submissions_log_time ON champion_submissions_log(submitted_at);
INSERT INTO shared_champion_rate_limits (bucket, attempts)
  SELECT client_ip_fingerprint, array_agg(submitted_at ORDER BY submitted_at)
  FROM (
    SELECT client_ip_fingerprint, submitted_at,
           row_number() OVER (PARTITION BY client_ip_fingerprint ORDER BY submitted_at DESC) AS recency
    FROM champion_submissions_log
    WHERE submitted_at > now() - interval '1 minute' AND client_ip_fingerprint IS NOT NULL
  ) recent
  WHERE recency <= 30
  GROUP BY client_ip_fingerprint
  ON CONFLICT (bucket) DO NOTHING;

CREATE TABLE IF NOT EXISTS shared_champion_rejections (
  day DATE NOT NULL,
  event_type TEXT NOT NULL,
  reason TEXT NOT NULL,
  total BIGINT NOT NULL DEFAULT 1 CHECK (total > 0),
  PRIMARY KEY(day,event_type,reason)
);

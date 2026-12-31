-- Operator-only aggregate report. Run on demand using a read-only role.
-- Keep six complete UTC days plus today inside the ticket retention window.
BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '15s';
SET LOCAL TIME ZONE 'UTC';

-- Group by completion day. A missing play field is unknown, never zero.
WITH recent AS (
  SELECT ended_at::date AS day, profile_id, tuning_revision, balance_season,
         elapsed_ms, score, kills, shots_hit, shots_fired, headshots,
         waves_cleared, buff_usage, death_cause, champion_updated, review_status,
         score_evidence->'play' AS play
    FROM shared_champion_runs
   WHERE ended_at >= CURRENT_DATE - 6 AND control_mode = 'human'
)
SELECT day, profile_id, tuning_revision, balance_season, count(*) AS finishes,
       round(avg(score)) AS avg_score, max(score) AS best_score,
       round(percentile_cont(0.5) WITHIN GROUP (ORDER BY elapsed_ms) / 1000) AS median_seconds,
       round(avg(kills), 1) AS avg_kills, round(avg(waves_cleared), 1) AS avg_waves,
       round(100.0 * sum(shots_hit) / nullif(sum(shots_fired), 0), 1) AS accuracy_pct,
       round(100.0 * sum(headshots) / nullif(sum(kills), 0), 1) AS headshot_pct,
       count(*) FILTER (WHERE death_cause = 'enemy-fire') AS enemy_deaths,
       count(*) FILTER (WHERE buff_usage->'byType' ? 'berserker') AS berserker_runs,
       count(*) FILTER (WHERE champion_updated) AS promotions,
       count(*) FILTER (WHERE review_status = 'pending') AS pending,
       count(play) AS reporting_finishes,
       round(avg((play->>'damageTaken')::integer), 1) AS avg_health_lost,
       count(*) FILTER (WHERE play->>'attempt' = '1') AS first_attempt_finishes,
       count(*) FILTER (WHERE (play->>'attempt')::integer > 1) AS retry_finishes,
       count(*) FILTER (WHERE play->>'returning' = 'true') AS prior_tab_best,
       count(*) FILTER (WHERE play->>'improved' = 'true') AS improved_best
  FROM recent
 GROUP BY 1,2,3,4 ORDER BY 1 DESC,2,3,4;

-- Group by issue day. Only expired, unclaimed tickets suggest abandonment.
-- Active tickets, late receipts and refused finishes must stay separate.
SELECT issued_at::date AS day, profile_id, tuning_revision, balance_season,
       count(*) AS starts,
       count(*) FILTER (WHERE claimed_at IS NULL AND expires_at > now()) AS open,
       count(*) FILTER (WHERE claimed_at IS NULL AND expires_at <= now()) AS expired_unclaimed,
       count(*) FILTER (WHERE claimed_at IS NOT NULL) AS claimed,
       count(*) FILTER (WHERE finish_receipt IS NOT NULL) AS receipts
  FROM shared_champion_run_tokens
 WHERE issued_at >= CURRENT_DATE - 6 AND control_mode = 'human'
 GROUP BY 1,2,3,4 ORDER BY 1 DESC,2,3,4;

SELECT day, event_type, reason, total
  FROM shared_champion_rejections
 WHERE day >= CURRENT_DATE - 6
 ORDER BY 1 DESC,4 DESC;

-- Separate permanent score history from temporary receipts and audits.
-- Relation sizes include space available for reuse after normal cleanup.
SELECT relname AS relation, pg_table_size(oid) AS data_bytes,
       pg_indexes_size(oid) AS index_bytes, pg_total_relation_size(oid) AS total_bytes
  FROM pg_catalog.pg_class
 WHERE relkind = 'r' AND relnamespace = current_schema()::regnamespace
   AND relname IN ('shared_champion_runs', 'shared_champion_run_tokens',
                   'shared_champion_run_audit', 'shared_champion_scores',
                   'shared_champion_rejections', 'shared_champion_rate_limits',
                   'champion_submissions_log')
 ORDER BY total_bytes DESC, relation;
COMMIT;

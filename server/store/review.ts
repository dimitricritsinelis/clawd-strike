import type { Pool } from "pg";
import { GAMEPLAY_BALANCE_SEASON } from "../../apps/shared/gameplayProfile.js";
import {
  deriveSharedChampionBoardKey, parseStoredGameplayProfileIdentity, SHARED_CHAMPION_SCORE_RULESET,
  validateSharedChampionRunSummary, type SharedChampionRunSummary,
} from "../../apps/shared/highScore.js";
import { assessEvidence } from "../highScoreEvidence.js";
import { mapRunRow, requireSharedChampionName } from "./records.js";
import { RUN_COLUMNS_SQL, SELECT_CHAMPION_SQL, UPSERT_CHAMPION_SQL } from "./sql.js";
import type { ChampionRow, RunRow } from "./types.js";
import { withTransaction } from "./transaction.js";

type Decision = "inspect" | "approve" | "decline";

// Offline operator path only. Neither the game Worker nor Vite exposes a
// route that can promote, change or erase a player's score.
export async function reviewHumanRecord(pool: Pool, runId: string, decision: Decision) {
  if (decision !== "inspect" && decision !== "approve" && decision !== "decline") throw Error("Unknown decision.");
  return withTransaction(pool, async client => {
    const inspect = decision === "inspect";
    if (inspect) await client.query("SET TRANSACTION READ ONLY");
    const { rows } = await client.query<RunRow>(`
      SELECT ${RUN_COLUMNS_SQL} FROM shared_champion_runs
      WHERE run_id=$1 ${inspect ? "" : "FOR UPDATE"}`, [runId]);
    if (!rows[0]) throw Error("No matching run.");
    const run = mapRunRow(rows[0]);
    const identity = parseStoredGameplayProfileIdentity(run);
    if (run.controlMode !== "human" || !identity || identity.profileId === "desktop-agent"
        || run.ruleset !== SHARED_CHAMPION_SCORE_RULESET || run.mapId !== "bazaar-map"
        || run.boardKey !== deriveSharedChampionBoardKey(identity) || identity.balanceSeason !== GAMEPLAY_BALANCE_SEASON) {
      throw Error("Not a current Human board.");
    }
    const holder = (await client.query<ChampionRow>(SELECT_CHAMPION_SQL, [run.boardKey])).rows[0];
    const details = {
      runId, boardKey: run.boardKey, revision: run.tuningRevision,
      playerName: run.playerName, score: run.score, currentRecord: holder?.score ?? null,
      startedAt: run.startedAt, endedAt: run.endedAt, activeMs: run.elapsedMs, build: run.buildId,
      kills: run.kills, headshots: run.headshots, headshotsPerWave: run.headshotsPerWave,
      shotsFired: run.shotsFired, shotsHit: run.shotsHit, extraKills: run.extraKills,
      buffUsage: run.buffUsage, deathCause: run.deathCause, wavesCleared: run.wavesCleared,
      evidence: run.scoreEvidence, reason: run.reviewReason, status: run.reviewStatus,
    };
    const pending = run.reviewStatus === "pending" && !run.championUpdated && !run.reviewedAt && !!run.reviewReason;
    let consistent = false;
    if (pending && run.headshotsPerWave && run.scoreEvidence) {
      const summary: SharedChampionRunSummary = {
        survivalTimeS: run.elapsedMs / 1000, kills: run.kills, extraKills: run.extraKills ?? 0,
        shotsFired: run.shotsFired, shotsHit: run.shotsHit, accuracy: run.accuracyPct, finalScore: run.score,
        headshots: run.headshots, headshotsPerWave: run.headshotsPerWave,
      };
      const start = Date.parse(run.startedAt);
      const end = Date.parse(run.endedAt);
      const checked = validateSharedChampionRunSummary(summary, end - start, run.ruleset, identity);
      const issue = checked.ok ? assessEvidence(summary, run.scoreEvidence, start, end) : "invalid-evidence";
      consistent = checked.ok && checked.computedScore === run.score && issue !== "invalid-evidence" && issue === run.reviewReason;
    }
    if (inspect) return { ...details, dryRun: pending ? {
      consistent, wouldPromote: consistent && (!holder || run.score > holder.score),
    } : null };
    if (!pending) throw Error("This run has no pending decision.");
    let status: "approved" | "declined" | "superseded" = "declined";
    if (decision === "approve") {
      if (!consistent) throw Error("Stored evidence does not support this record.");
      const result = await client.query(UPSERT_CHAMPION_SQL, [
        run.boardKey, run.ruleset, identity.balanceSeason, identity.profileId, identity.tuningRevision,
        run.score, requireSharedChampionName(run.playerName), "human",
      ]);
      status = result.rowCount === 1 ? "approved" : "superseded";
      details.currentRecord = status === "approved" ? run.score
        : (await client.query<ChampionRow>(SELECT_CHAMPION_SQL, [run.boardKey])).rows[0]?.score ?? null;
    }
    const changed = await client.query(`
      UPDATE shared_champion_runs SET review_status=$2, reviewed_at=clock_timestamp(), champion_updated=$3
      WHERE run_id=$1 AND review_status='pending' AND reviewed_at IS NULL`, [runId, status, status === "approved"]);
    if (changed.rowCount !== 1) throw Error("Review changed concurrently.");
    await client.query(`
      INSERT INTO shared_champion_run_audit(event_type,outcome,run_id,reason,payload)
      VALUES ('record-review','accepted',$1,$2,jsonb_build_object('reviewer',current_user))`, [runId, status]);
    return { ...details, status, dryRun: null };
  });
}

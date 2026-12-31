import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  calculateSharedChampionMaxKills,
  calculateSharedChampionMaxShotsFired,
  getWaveEnemyCount,
  SHARED_CHAMPION_FIRE_INTERVAL_S,
  SHARED_CHAMPION_RUN_TOKEN_TTL_MS,
  type SharedChampionRunSummary,
} from "../apps/shared/highScore.js";
import { CHECKPOINT_KILLS, isHumanRunSplit, MAX_RUN_SPLITS, SPLIT_INTERVAL_MS,
  type HumanCheckpoint, type HumanRunSplit } from "../apps/shared/humanRunEvidence.js";
import { fingerprintValue, sha256Hex } from "./highScoreSecurity.js";

const CLOCK_SLACK_MS = 5000;
const WINDOW_MS = SHARED_CHAMPION_RUN_TOKEN_TTL_MS.human;

// The opaque token permits a stateless first-wave checkpoint without waking the database. Its full hash still identifies a
// single authoritative token row, with profile and expiry checked at finish.
export function issueHumanTicket(now = Date.now()): string {
  const first = "h1." + now + "." + randomBytes(32).toString("base64url");
  return first + "." + fingerprintValue("human-issue-v1", first);
}

function matches(actual: string, expected: string): boolean {
  return /^[a-f0-9]{64}$/.test(actual) && timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
}

export function humanTicketTime(token: string): number | null {
  const parts = /^h1\.(\d{13})\.[A-Za-z0-9_-]{43}\.([a-f0-9]{64})$/.exec(token);
  if (!parts || !matches(parts[2]!, fingerprintValue("human-issue-v1", token.slice(0, -65)))) return null;
  return Number(parts[1]);
}

function signature(hash: string, at: number, split: HumanRunSplit): string {
  return fingerprintValue("human-checkpoint-v1", JSON.stringify([hash, at, split]));
}

const zero: HumanRunSplit = [0, 0, 0, 0, 0, 0];

function consistent(from: HumanRunSplit, to: HumanRunSplit): boolean {
  const [ms, kills, heads, fired, hit, extras] = to;
  if (ms > WINDOW_MS + CLOCK_SLACK_MS || to.some((n, i) => n < from[i]!)) return false;
  const killingShots = kills - from[1] - (extras - from[5]);
  return fired <= calculateSharedChampionMaxShotsFired(ms)
    && kills <= calculateSharedChampionMaxKills(ms)
    && hit - from[4] <= fired - from[3]
    && killingShots >= Math.max(heads - from[2], Math.ceil((kills - from[1]) / 10))
    && killingShots <= hit - from[4]
    && fired - from[3] <= 3 + Math.ceil((ms - from[0]) / (1000 * SHARED_CHAMPION_FIRE_INTERVAL_S));
}

export function stampCheckpoint(token: string, split: unknown, observedAt = Date.now()): HumanCheckpoint | null {
  const issuedAt = humanTicketTime(token);
  if (issuedAt === null || observedAt < issuedAt || observedAt >= issuedAt + WINDOW_MS ||
      !isHumanRunSplit(split) || split[1] !== CHECKPOINT_KILLS || !consistent(zero, split) ||
      split[0] > observedAt - issuedAt + CLOCK_SLACK_MS) return null;
  return { observedAt, split, signature: signature(sha256Hex(token), observedAt, split) };
}

export type HumanEvidence = {
  splits: HumanRunSplit[];
  play?: SharedChampionRunSummary["play"];
  checkpoint?: Pick<HumanCheckpoint, "split" | "observedAt">;
};
export type ReviewReason = "missing-checkpoint" | "sparse-splits" | "timing-discrepancy";

export function checkCheckpointSignature(hash: string, proof: HumanCheckpoint): boolean {
  return matches(proof.signature, signature(hash, proof.observedAt, proof.split));
}

// A stamped split proves when the server saw the counters. The counters are
// still observations from an untrusted client, not a server replay.
export function assessEvidence(summary: SharedChampionRunSummary, evidence: HumanEvidence, started: number, ended: number):
    ReviewReason | "invalid-evidence" | null {
  const { checkpoint, splits } = evidence;
  const activeMs = Math.round(summary.survivalTimeS * 1000);
  if (!Number.isFinite(activeMs) || activeMs < 0 || !Number.isFinite(started) || !Number.isFinite(ended) || ended < started || !Array.isArray(splits) || splits.length > MAX_RUN_SPLITS || !splits.every(isHumanRunSplit)) return "invalid-evidence";
  if (checkpoint && (!isHumanRunSplit(checkpoint.split) || checkpoint.split[1] !== CHECKPOINT_KILLS ||
      !Number.isSafeInteger(checkpoint.observedAt) || checkpoint.observedAt < started - CLOCK_SLACK_MS ||
      checkpoint.observedAt > ended + CLOCK_SLACK_MS)) return "invalid-evidence";

  let previous = zero;
  let interval = SPLIT_INTERVAL_MS;
  while (activeMs >= interval * MAX_RUN_SPLITS) interval *= 2;
  let sparse = false;
  let wave = 1, cleared = 0, priorHeads = 0;
  const sequence = [...splits];
  if (checkpoint) {
    const at = sequence.findIndex(s => s[0] >= checkpoint.split[0]);
    sequence.splice(at < 0 ? sequence.length : at, 0, checkpoint.split);
  }
  for (const split of sequence) {
    if (!consistent(previous, split) || split[1] > summary.kills) return "invalid-evidence";
    if (split[0] - previous[0] > interval + 250) sparse = true;
    // Match the exact headshot history at every completed wave and bound
    // the headshots still possible in the remainder of a partial wave.
    while (cleared + getWaveEnemyCount(wave) <= split[1]) {
      priorHeads += summary.headshotsPerWave[wave - 1] ?? 0;
      cleared += getWaveEnemyCount(wave++);
    }
    const within = split[1] - cleared;
    const total = summary.headshotsPerWave[wave - 1] ?? 0;
    const left = Math.min(getWaveEnemyCount(wave), summary.kills - cleared) - within;
    if (split[2] < priorHeads || split[2] > priorHeads + Math.min(within, total)
        || split[2] + left < priorHeads + total) return "invalid-evidence";
    previous = split;
  }
  if (splits.length) {
    const last = splits.at(-1)!;
    if (previous !== last || Math.abs(Math.max(100, last[0]) - activeMs) > 51) return "invalid-evidence";
    if (previous[1] !== summary.kills || previous[2] !== summary.headshots || previous[3] !== summary.shotsFired ||
        previous[4] !== summary.shotsHit || previous[5] !== (summary.extraKills ?? 0)) return "invalid-evidence";
  } else if (checkpoint && !consistent(checkpoint.split, [
    activeMs + 51, summary.kills, summary.headshots, summary.shotsFired, summary.shotsHit, summary.extraKills ?? 0,
  ])) return "invalid-evidence";
  if (summary.kills < CHECKPOINT_KILLS) return null;
  if (!checkpoint) return "missing-checkpoint";
  if (sparse || !splits.length) return "sparse-splits";
  // Human intermissions are skippable after one second. Never reject
  // ordinary packet delay or clock skew outright on a timing signal alone.
  const breaksMs = (summary.headshotsPerWave.length - 1) * 1000;
  if (activeMs + breaksMs > ended - started + CLOCK_SLACK_MS ||
      activeMs - checkpoint.split[0] > ended - checkpoint.observedAt + CLOCK_SLACK_MS) return "timing-discrepancy";
  return null;
}

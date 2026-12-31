import {
  normalizeValidatedPlayerName,
  parseStoredPlayerName,
} from "./playerName.js";
import {
  AGENT_ASSAULT_SEASON,
  getGameplayProfileIdentity,
  isGameplayProfileId,
  type GameplayProfileIdentity,
  type GameplayProfileId,
} from "./gameplayProfile.js";
import { ASSAULT_DURATION_S } from "./agentAssault.js";
import {
  isHumanRunSplit, MAX_RUN_SPLITS, parseHumanRunPlay,
  type HumanCheckpoint, type HumanRunPlay, type HumanRunSplit,
} from "./humanRunEvidence.js";
import { parseBuffUsage, type BuffUsageSummary } from "./buffUsage.js";

export const HIGH_SCORE_MAP_ID_MAX_LENGTH = 64;
const SITEWIDE_CHAMPION_SCOPE = "sitewide";
export const SITEWIDE_CHAMPION_BOARD_KEY = "default";
export const LEGACY_FIXED_WAVE_RULESET = "wave-score-v4-k5-wi2-hs2x-b10";
export const SHARED_CHAMPION_SCORE_RULESET = "wave-score-v5-k5-wi2-hs2x-b10-12-14";
export type SharedChampionScoreRuleset = typeof SHARED_CHAMPION_SCORE_RULESET | typeof LEGACY_FIXED_WAVE_RULESET;
const SHARED_CHAMPION_PROFILE_BOARD_KEY_VERSION = "profile-v2";
/** Simultaneous enemies. Later waves refill empty slots. */
export const SHARED_CHAMPION_WAVE_ENEMY_COUNT = 10;
const FIXED_WAVES = { opening: [], later: 10 } as const;
const ORIGINAL_WAVES = { opening: [10, 10, 12, 12], later: 14 } as const;
const HUMAN_WAVES = { opening: [...ORIGINAL_WAVES.opening, 14, 14, 14], later: 16 } as const;
// Bloodlust reaches 1200 RPM after three kills. Keep the server ceiling
// tied to the fastest legal profile, including the ramp.
export const SHARED_CHAMPION_FIRE_INTERVAL_S = 60 / 1200;
const SHARED_CHAMPION_KILL_SCORE = 5;
const SHARED_CHAMPION_WAVE_SCORE_INCREMENT = 2;
// Human runs have unlimited waves. Their wall clock also includes every
// intermission and pause. Keep the shorter deadline for timed agent play.
export const SHARED_CHAMPION_RUN_TOKEN_TTL_MS = {
  human: 6 * 60 * 60 * 1000,
  agent: 30 * 60 * 1000,
} as const;
export const SHARED_CHAMPION_SCORE_WRITE_ENDPOINT = "/api/high-score";
export const SHARED_CHAMPION_RUN_START_ENDPOINT = "/api/run/start";
export const SHARED_CHAMPION_RUN_CHECKPOINT_ENDPOINT = "/api/run/checkpoint";
export const SHARED_CHAMPION_RUN_FINISH_ENDPOINT = "/api/run/finish";

const SHARED_CHAMPION_MAX_STARTING_KILLS = SHARED_CHAMPION_WAVE_ENEMY_COUNT;
const SHARED_CHAMPION_MAX_STARTING_SHOTS = 30;
const SHARED_CHAMPION_ACCURACY_TOLERANCE = 0.2;
const SHARED_CHAMPION_ACTIVE_TIME_TOLERANCE_MS = 5_000;

export type SharedChampionControlMode = "human" | "agent";
export type SharedChampionRunDeathCause = "enemy-fire" | "unknown";

export type SharedChampionBoardIdentity = GameplayProfileIdentity & {
  boardKey: string;
  ruleset: typeof SHARED_CHAMPION_SCORE_RULESET;
};

export type SharedChampion = {
  holderName: string;
  score: number;
  controlMode: SharedChampionControlMode;
  scope: typeof SITEWIDE_CHAMPION_SCOPE;
  updatedAt: string;
  boardKey: string;
  ruleset: typeof SHARED_CHAMPION_SCORE_RULESET | null;
  profileId: GameplayProfileId | null;
  tuningRevision: string | null;
  balanceSeason: string | null;
};

export type SharedChampionSnapshotStatus = "idle" | "loading" | "ready" | "unavailable";

export type SharedChampionSnapshot = {
  status: SharedChampionSnapshotStatus;
  champion: SharedChampion | null;
};

export type SharedChampionGetResponse = {
  champion: SharedChampion | null;
};

export type SharedChampionRunStartRequest = GameplayProfileIdentity & {
  playerName: string;
  controlMode: SharedChampionControlMode;
  mapId: string;
};

export type SharedChampionRunStartResponse = SharedChampionBoardIdentity & {
  runToken: string;
  issuedAt: string;
  expiresAt: string;
};

export type SharedChampionRunSummary = {
  survivalTimeS: number;
  kills: number;
  /** Deaths beyond the first on each multi-kill bullet. */
  extraKills?: number;
  buffUsage?: BuffUsageSummary;
  splits?: HumanRunSplit[];
  play?: HumanRunPlay;
  headshots: number;
  headshotsPerWave: number[];
  shotsFired: number;
  shotsHit: number;
  accuracy: number;
  finalScore: number;
  deathCause?: SharedChampionRunDeathCause;
};

export type SharedChampionRunFinishRequest = GameplayProfileIdentity & {
  runToken: string;
  summary: SharedChampionRunSummary;
  checkpoint?: HumanCheckpoint;
};

export type SharedChampionRunFinishResponse = {
  accepted: boolean;
  updated: boolean;
  champion: SharedChampion | null;
  reason: string | null;
};

export type SharedChampionRunValidation =
  | {
      ok: true;
      computedScore: number;
      elapsedMs: number;
      maxKills: number;
      maxShotsFired: number;
    }
  | {
      ok: false;
      reason: string;
      computedScore: number;
      elapsedMs: number;
      maxKills: number;
      maxShotsFired: number;
    };

export function isSharedChampionControlMode(value: unknown): value is SharedChampionControlMode {
  return value === "human" || value === "agent";
}

function isSharedChampionRunDeathCause(value: unknown): value is SharedChampionRunDeathCause {
  return value === "enemy-fire" || value === "unknown";
}

function isNonEmptyIdentityPart(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128;
}

/**
 * Parses a persisted profile identity without requiring it to still be the
 * registry's current revision. This keeps historical rows readable after a
 * future tuning or season rollover.
 */
export function parseStoredGameplayProfileIdentity(value: unknown): GameplayProfileIdentity | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (!isGameplayProfileId(record.profileId)) return null;
  if (!isNonEmptyIdentityPart(record.tuningRevision)) return null;
  if (!isNonEmptyIdentityPart(record.balanceSeason)) return null;
  return Object.freeze({
    profileId: record.profileId,
    tuningRevision: record.tuningRevision,
    balanceSeason: record.balanceSeason,
  });
}

export function areGameplayProfileIdentitiesEqual(
  left: GameplayProfileIdentity,
  right: GameplayProfileIdentity,
): boolean {
  return left.profileId === right.profileId
    && left.tuningRevision === right.tuningRevision
    && left.balanceSeason === right.balanceSeason;
}

/** Accept only the current immutable registry tuple for competitive traffic. */
export function parseCurrentGameplayProfileIdentity(value: unknown): GameplayProfileIdentity | null {
  const parsed = parseStoredGameplayProfileIdentity(value);
  if (!parsed) return null;
  const current = getGameplayProfileIdentity(parsed.profileId);
  return areGameplayProfileIdentitiesEqual(parsed, current) ? current : null;
}

export function isGameplayProfileCompatibleWithControlMode(
  identity: GameplayProfileIdentity,
  controlMode: SharedChampionControlMode,
): boolean {
  return identity.profileId === "desktop-agent"
    ? controlMode === "agent"
    : controlMode === "human";
}

/** A tuning revision identifies how a run was played, not a new competition. */
export function deriveSharedChampionBoardKey(identity: GameplayProfileIdentity): string {
  return deriveStoredBoardKey(identity, SHARED_CHAMPION_SCORE_RULESET);
}

export function deriveStoredBoardKey(
  identity: GameplayProfileIdentity,
  ruleset: SharedChampionScoreRuleset,
): string {
  return [
    SHARED_CHAMPION_PROFILE_BOARD_KEY_VERSION,
    ruleset,
    identity.balanceSeason,
    identity.profileId,
  ].map((part) => encodeURIComponent(part)).join(":");
}

export function createSharedChampionBoardIdentity(
  identity: GameplayProfileIdentity,
): SharedChampionBoardIdentity {
  return {
    ...identity,
    boardKey: deriveSharedChampionBoardKey(identity),
    ruleset: SHARED_CHAMPION_SCORE_RULESET,
  };
}

export function sanitizeSharedChampionMapId(value: unknown): string {
  if (typeof value !== "string") return "unknown-map";
  const normalized = value.trim().slice(0, HIGH_SCORE_MAP_ID_MAX_LENGTH);
  return normalized.length > 0 ? normalized : "unknown-map";
}

export function normalizeScore(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, Math.round(parsed));
}

function normalizeRunCount(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, Math.floor(parsed));
}

function normalizeTenths(value: unknown): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, Math.round(parsed * 10) / 10);
}

function normalizeRunSeconds(value: unknown): number {
  return normalizeTenths(value);
}

function normalizeAccuracyPercent(value: unknown): number {
  return normalizeTenths(value);
}

export function computeAccuracyPercent(shotsHit: number, shotsFired: number): number {
  if (shotsFired <= 0) return 0;
  return normalizeAccuracyPercent((shotsHit / shotsFired) * 100);
}

/** Total kills required to clear this 1-indexed wave, including reinforcements. */
export function getWaveEnemyCount(wave: number): number {
  return HUMAN_WAVES.opening[Math.max(1, Math.floor(wave)) - 1] ?? HUMAN_WAVES.later;
}

// Keep the v5 board and point formula. Only r19+ human runs add a third
// reinforcement pair. Older tokens and audits keep their issued wave sizes.
function scoreWaves(ruleset: SharedChampionScoreRuleset, identity: GameplayProfileIdentity | null) {
  if (ruleset === LEGACY_FIXED_WAVE_RULESET) return FIXED_WAVES;
  if (!identity) return HUMAN_WAVES;
  if (identity.profileId === "desktop-agent") return ORIGINAL_WAVES;
  const match = /^(desktop-human|mobile-human)-baseline-[a-f0-9]{12}-r([1-9]\d*)$/.exec(identity.tuningRevision);
  return match?.[1] === identity.profileId && Number(match[2]) >= 19 ? HUMAN_WAVES : ORIGINAL_WAVES;
}

/** Bounded even for untrusted kill totals. The fixed-size tail needs no iteration. */
export function getWavesCleared(
  kills: number,
  ruleset: SharedChampionScoreRuleset = SHARED_CHAMPION_SCORE_RULESET,
  identity: GameplayProfileIdentity | null = null,
): number {
  let remaining = normalizeRunCount(kills);
  const waves = scoreWaves(ruleset, identity);
  let cleared = 0;
  for (const size of waves.opening) {
    if (remaining < size) return cleared;
    remaining -= size;
    cleared++;
  }
  return cleared + Math.floor(remaining / waves.later);
}

/** Base kill value for a 1-indexed wave number. */
export function getWaveKillValue(wave: number): number {
  return SHARED_CHAMPION_KILL_SCORE + (Math.max(1, wave) - 1) * SHARED_CHAMPION_WAVE_SCORE_INCREMENT;
}

/** Each kill is worth its wave's points, doubled for a headshot. */
export function calculateSharedChampionScore(
  kills: number,
  headshotsPerWave: readonly number[],
  ruleset: SharedChampionScoreRuleset = SHARED_CHAMPION_SCORE_RULESET,
  identity: GameplayProfileIdentity | null = null,
): number {
  const waves = scoreWaves(ruleset, identity);
  let remaining = normalizeRunCount(kills);
  let score = 0;
  for (let w = 1; remaining > 0; w++) {
    if (w > MAX_HEADSHOTS_PER_WAVE_ENTRIES) throw new RangeError("Too many waves to score");
    const killsInWave = Math.min(remaining, waves.opening[w - 1] ?? waves.later);
    remaining -= killsInWave;
    const hsInWave = normalizeRunCount(headshotsPerWave[w - 1] ?? 0);
    const kv = getWaveKillValue(w);
    score += killsInWave * kv + hsInWave * kv;
  }
  return score;
}

export function createSharedChampion(input: {
  holderName: string;
  score: number;
  controlMode: SharedChampionControlMode;
  updatedAt: Date | string;
  identity?: GameplayProfileIdentity | null;
}): SharedChampion {
  const updatedAt = input.updatedAt instanceof Date
    ? input.updatedAt.toISOString()
    : new Date(input.updatedAt).toISOString();

  return {
    holderName: normalizeValidatedPlayerName(input.holderName),
    score: normalizeScore(input.score),
    controlMode: input.controlMode,
    scope: SITEWIDE_CHAMPION_SCOPE,
    updatedAt,
    boardKey: input.identity
      ? deriveSharedChampionBoardKey(input.identity)
      : SITEWIDE_CHAMPION_BOARD_KEY,
    ruleset: input.identity ? SHARED_CHAMPION_SCORE_RULESET : null,
    profileId: input.identity?.profileId ?? null,
    tuningRevision: input.identity?.tuningRevision ?? null,
    balanceSeason: input.identity?.balanceSeason ?? null,
  };
}

function hasChampionBoardMetadata(record: Record<string, unknown>): boolean {
  return record.profileId != null
    || record.tuningRevision != null
    || record.balanceSeason != null
    || (record.boardKey != null && record.boardKey !== SITEWIDE_CHAMPION_BOARD_KEY)
    || record.ruleset != null;
}

export function parseSharedChampion(value: unknown): SharedChampion | null {
  if (!value || typeof value !== "object") return null;

  const record = value as Record<string, unknown>;
  if (!isSharedChampionControlMode(record.controlMode)) return null;
  if (typeof record.holderName !== "string") return null;
  if (typeof record.updatedAt !== "string") return null;
  const holderName = parseStoredPlayerName(record.holderName);
  if (holderName === null) return null;

  const updatedAt = new Date(record.updatedAt);
  if (Number.isNaN(updatedAt.getTime())) return null;

  const hasAnyIdentityMetadata = hasChampionBoardMetadata(record);
  const identity = hasAnyIdentityMetadata
    ? parseStoredGameplayProfileIdentity(record)
    : null;
  if (hasAnyIdentityMetadata && identity === null) return null;
  if (identity) {
    if (record.ruleset !== SHARED_CHAMPION_SCORE_RULESET) return null;
    if (record.boardKey !== deriveSharedChampionBoardKey(identity)) return null;
  } else {
    if (record.boardKey != null && record.boardKey !== SITEWIDE_CHAMPION_BOARD_KEY) return null;
    if (record.ruleset != null) return null;
  }

  return createSharedChampion({
    holderName,
    score: normalizeScore(record.score),
    controlMode: record.controlMode,
    updatedAt,
    identity,
  });
}

export function parseSharedChampionGetResponse(value: unknown): SharedChampionGetResponse | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const candidate = record.champion;
  if (candidate === null) return { champion: null };
  const champion = parseSharedChampion(candidate);
  // A response for a different competition must never clear this board.
  // Keep the old empty-state behavior for an invalid, unscoped display name.
  if (champion) return { champion };
  if (!candidate || typeof candidate !== "object" || !("holderName" in candidate)) return null;
  return hasChampionBoardMetadata(candidate) ? null : { champion: null };
}

/**
 * Absolute ceiling on per-wave entries. This sits far above any run the score
 * cap can accept — over-cap-but-plausible runs must still reach the semantic
 * validator so they are rejected as `kills-exceed-cap` rather than as a
 * malformed body. It exists only to stop a client posting a multi-megabyte
 * array that would be stored verbatim as JSONB.
 */
export const MAX_HEADSHOTS_PER_WAVE_ENTRIES = 20_000;

function normalizeHeadshotsPerWave(value: unknown): number[] | null {
  if (!Array.isArray(value)) return [];
  if (value.length > MAX_HEADSHOTS_PER_WAVE_ENTRIES) return null;
  const result: number[] = [];
  for (const item of value) {
    result.push(normalizeRunCount(item));
  }
  return result;
}

export function normalizeSharedChampionRunSummary(value: unknown): SharedChampionRunSummary | null {
  if (!value || typeof value !== "object") return null;

  const record = value as Record<string, unknown>;
  const play = parseHumanRunPlay(record.play);
  if (record.play !== undefined && !play) return null;
  const splits = record.splits;
  if (splits !== undefined && (!Array.isArray(splits) || splits.length < 1 ||
      splits.length > MAX_RUN_SPLITS || !splits.every(isHumanRunSplit))) return null;
  const rawDeathCause = record.deathCause;
  if (rawDeathCause !== undefined && !isSharedChampionRunDeathCause(rawDeathCause)) {
    return null;
  }
  const deathCause = rawDeathCause as SharedChampionRunDeathCause | undefined;

  const headshotsPerWave = normalizeHeadshotsPerWave(record.headshotsPerWave);
  if (headshotsPerWave === null) return null;
  const extraKills = record.extraKills;
  if (extraKills !== undefined
    && (typeof extraKills !== "number" || !Number.isSafeInteger(extraKills) || extraKills < 0)) return null;

  const survivalTimeS = normalizeRunSeconds(record.survivalTimeS);
  const kills = normalizeRunCount(record.kills);
  // The competitive clock rounds to tenths, whereas buff intervals use milliseconds.
  const buffUsage = parseBuffUsage(record.buffUsage, Math.round(survivalTimeS * 1000) + 50, kills);
  return {
    survivalTimeS,
    kills,
    ...(buffUsage ? { buffUsage } : {}),
    ...(splits ? { splits } : {}),
    ...(play ? { play } : {}),
    ...(typeof extraKills === "number" ? { extraKills } : {}),
    headshots: normalizeRunCount(record.headshots),
    headshotsPerWave,
    shotsFired: normalizeRunCount(record.shotsFired),
    shotsHit: normalizeRunCount(record.shotsHit),
    accuracy: normalizeAccuracyPercent(record.accuracy),
    finalScore: normalizeScore(record.finalScore),
    ...(deathCause !== undefined ? { deathCause } : {}),
  };
}

export function parseSharedChampionRunStartResponse(value: unknown): SharedChampionRunStartResponse | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (typeof record.runToken !== "string") return null;
  if (typeof record.issuedAt !== "string") return null;
  if (typeof record.expiresAt !== "string") return null;
  if (record.ruleset !== SHARED_CHAMPION_SCORE_RULESET) return null;
  const identity = parseCurrentGameplayProfileIdentity(record);
  if (!identity) return null;
  const boardKey = deriveSharedChampionBoardKey(identity);
  if (record.boardKey !== boardKey) return null;

  const issuedAt = new Date(record.issuedAt);
  const expiresAt = new Date(record.expiresAt);
  if (Number.isNaN(issuedAt.getTime()) || Number.isNaN(expiresAt.getTime())) {
    return null;
  }

  return {
    runToken: record.runToken,
    issuedAt: issuedAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
    ruleset: SHARED_CHAMPION_SCORE_RULESET,
    boardKey,
    ...identity,
  };
}

export function parseSharedChampionRunFinishResponse(value: unknown): SharedChampionRunFinishResponse | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (typeof record.accepted !== "boolean") return null;
  if (typeof record.updated !== "boolean") return null;
  const reason = record.reason;
  if (!(typeof reason === "string" || reason === null)) return null;
  const normalizedReason: string | null = typeof reason === "string" ? reason : null;
  const parsed = parseSharedChampionGetResponse(record);
  if (!parsed) return null;
  return {
    accepted: record.accepted,
    updated: record.updated,
    champion: parsed.champion,
    reason: normalizedReason,
  };
}

/**
 * Active-combat kill ceiling. Wave intermissions are intentionally excluded
 * from active time, so they cannot be used as a minimum-duration signal. The
 * first wave is available immediately; additional kills are bounded by the
 * fastest legal weapon fire cadence once active simulation time advances.
 */
export function calculateSharedChampionMaxKills(activeElapsedMs: number): number {
  const normalizedActiveElapsedMs = Number.isFinite(activeElapsedMs)
    ? Math.max(0, Math.round(activeElapsedMs))
    : 0;
  const extraKills = Math.ceil(
    normalizedActiveElapsedMs / (SHARED_CHAMPION_FIRE_INTERVAL_S * 1000),
  );
  return SHARED_CHAMPION_MAX_STARTING_KILLS + extraKills;
}

export function calculateSharedChampionMaxShotsFired(activeElapsedMs: number): number {
  const normalizedActiveElapsedMs = Number.isFinite(activeElapsedMs)
    ? Math.max(0, Math.round(activeElapsedMs))
    : 0;
  const extraShots = Math.ceil(
    normalizedActiveElapsedMs / (SHARED_CHAMPION_FIRE_INTERVAL_S * 1000),
  );
  return SHARED_CHAMPION_MAX_STARTING_SHOTS + extraShots;
}

/**
 * Validates a completed run against token wall time without equating the two
 * clocks. `summary.survivalTimeS` is active simulation/combat time and is the
 * returned `elapsedMs`; `wallElapsedMs` is only a one-sided upper bound (plus
 * request/startup tolerance) and the token TTL remains enforced by claiming.
 */
export function validateSharedChampionRunSummary(
  summary: SharedChampionRunSummary,
  wallElapsedMs: number,
  ruleset: SharedChampionScoreRuleset = SHARED_CHAMPION_SCORE_RULESET,
  identity: GameplayProfileIdentity | null = null,
): SharedChampionRunValidation {
  // The server supplies the issued token identity, including for a finish
  // received after a deployment. Never select the rules from client stats.
  const assault = ruleset === SHARED_CHAMPION_SCORE_RULESET
    && identity?.profileId === "desktop-agent"
    && identity.balanceSeason === AGENT_ASSAULT_SEASON;
  const normalizedWallElapsedMs = Number.isFinite(wallElapsedMs)
    ? Math.max(0, Math.round(wallElapsedMs))
    : 0;
  const hasValidActiveTime = Number.isFinite(summary.survivalTimeS)
    && summary.survivalTimeS > 0;
  const activeElapsedMs = hasValidActiveTime
    ? Math.max(1, Math.round(summary.survivalTimeS * 1000))
    : 0;
  const maxKills = calculateSharedChampionMaxKills(activeElapsedMs);
  const maxShotsFired = calculateSharedChampionMaxShotsFired(activeElapsedMs);

  if (!hasValidActiveTime) {
    return {
      ok: false,
      reason: "survival-time-invalid",
      computedScore: 0,
      elapsedMs: activeElapsedMs,
      maxKills,
      maxShotsFired,
    };
  }

  if ((assault && summary.survivalTimeS > ASSAULT_DURATION_S)
    || activeElapsedMs > normalizedWallElapsedMs + SHARED_CHAMPION_ACTIVE_TIME_TOLERANCE_MS) {
    return {
      ok: false,
      reason: "survival-time-out-of-range",
      computedScore: 0,
      elapsedMs: activeElapsedMs,
      maxKills,
      maxShotsFired,
    };
  }

  if (!Number.isSafeInteger(summary.kills) || summary.kills < 0 || summary.kills > maxKills) {
    return {
      ok: false,
      reason: "kills-exceed-cap",
      computedScore: 0,
      elapsedMs: activeElapsedMs,
      maxKills,
      maxShotsFired,
    };
  }

  // ── Per-wave headshot validation ──────────────────────────────────────────
  const expectedWaveCount = summary.kills > 0
    ? getWavesCleared(summary.kills - 1, ruleset, identity) + 1
    : 0;

  if (expectedWaveCount > MAX_HEADSHOTS_PER_WAVE_ENTRIES || summary.headshotsPerWave.length !== expectedWaveCount) {
    return {
      ok: false,
      reason: "headshots-per-wave-length-mismatch",
      computedScore: 0,
      elapsedMs: activeElapsedMs,
      maxKills,
      maxShotsFired,
    };
  }

  let headshotsPerWaveSum = 0;
  let minimumKillingShots = 0;
  let remaining = summary.kills;
  const waves = scoreWaves(ruleset, identity);
  for (let w = 0; w < summary.headshotsPerWave.length; w++) {
    const hsInWave = summary.headshotsPerWave[w]!;
    const killsInWave = Math.min(remaining, waves.opening[w] ?? waves.later);
    remaining -= killsInWave;
    if (!Number.isSafeInteger(hsInWave) || hsInWave < 0 || hsInWave > killsInWave) {
      return {
        ok: false,
        reason: "headshots-per-wave-out-of-range",
        computedScore: 0,
        elapsedMs: activeElapsedMs,
        maxKills,
        maxShotsFired,
      };
    }
    headshotsPerWaveSum += hsInWave;
    if (!assault) {
      minimumKillingShots += Math.max(Math.ceil(killsInWave / SHARED_CHAMPION_WAVE_ENEMY_COUNT), hsInWave);
    }
  }

  if (headshotsPerWaveSum !== summary.headshots) {
    return {
      ok: false,
      reason: "headshots-per-wave-sum-mismatch",
      computedScore: 0,
      elapsedMs: activeElapsedMs,
      maxKills,
      maxShotsFired,
    };
  }

  // ── Score computation using wave-scaled formula ───────────────────────────
  const computedScore = calculateSharedChampionScore(summary.kills, summary.headshotsPerWave, ruleset, identity);
  const expectedAccuracy = computeAccuracyPercent(summary.shotsHit, summary.shotsFired);
  const reportedScore = normalizeScore(summary.finalScore);

  if (summary.headshots > summary.kills) {
    return {
      ok: false,
      reason: "headshots-exceed-kills",
      computedScore,
      elapsedMs: activeElapsedMs,
      maxKills,
      maxShotsFired,
    };
  }

  if (summary.shotsHit > summary.shotsFired) {
    return {
      ok: false,
      reason: "shots-hit-exceed-shots-fired",
      computedScore,
      elapsedMs: activeElapsedMs,
      maxKills,
      maxShotsFired,
    };
  }

  // Only real wave breaks separate shots. An assault bullet can straddle a
  // scoring bracket, but still kills at most ten and earns at most one headshot.
  if (assault) {
    minimumKillingShots = Math.max(Math.ceil(summary.kills / SHARED_CHAMPION_WAVE_ENEMY_COUNT), summary.headshots);
  }
  const extraKills = summary.extraKills ?? 0;
  const killingShots = summary.kills - extraKills;
  if (!Number.isSafeInteger(extraKills) || extraKills < 0
    || killingShots < minimumKillingShots) {
    return {
      ok: false,
      reason: "extra-kills-out-of-range",
      computedScore,
      elapsedMs: activeElapsedMs,
      maxKills,
      maxShotsFired,
    };
  }

  if (killingShots > summary.shotsHit) {
    return {
      ok: false,
      reason: "kills-exceed-shots-hit",
      computedScore,
      elapsedMs: activeElapsedMs,
      maxKills,
      maxShotsFired,
    };
  }

  if (summary.shotsFired > maxShotsFired) {
    return {
      ok: false,
      reason: "shots-fired-exceed-cap",
      computedScore,
      elapsedMs: activeElapsedMs,
      maxKills,
      maxShotsFired,
    };
  }

  // With hours of play, the per-shot ceiling alone no longer ensures the
  // wave-scaled score fits the INTEGER columns in both runs and champions.
  if (computedScore > 2_147_483_647) {
    return {
      ok: false,
      reason: "score-out-of-range",
      computedScore,
      elapsedMs: activeElapsedMs,
      maxKills,
      maxShotsFired,
    };
  }

  if (reportedScore !== computedScore) {
    return {
      ok: false,
      reason: "score-does-not-match-stats",
      computedScore,
      elapsedMs: activeElapsedMs,
      maxKills,
      maxShotsFired,
    };
  }

  if (Math.abs(summary.accuracy - expectedAccuracy) > SHARED_CHAMPION_ACCURACY_TOLERANCE) {
    return {
      ok: false,
      reason: "accuracy-does-not-match-stats",
      computedScore,
      elapsedMs: activeElapsedMs,
      maxKills,
      maxShotsFired,
    };
  }

  return {
    ok: true,
    computedScore,
    elapsedMs: activeElapsedMs,
    maxKills,
    maxShotsFired,
  };
}

export function formatSharedChampionScore(value: number): string {
  return normalizeScore(value).toLocaleString("en-US");
}

export function formatSharedChampionMode(mode: SharedChampionControlMode): string {
  return mode === "agent" ? "AGENT" : "HUMAN";
}

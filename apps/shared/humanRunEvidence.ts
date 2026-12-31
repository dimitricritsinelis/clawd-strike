// Cumulative active-combat counters. No input stream, positions or device data.
export type HumanRunSplit = [
  activeMs: number, kills: number, headshots: number,
  shotsFired: number, shotsHit: number, extraKills: number,
];

export type HumanCheckpoint = { observedAt: number; split: HumanRunSplit; signature: string };

// Optional coarse gameplay observations. They do not determine eligibility,
// progress, verification or score and carry no persistent player identifier.
export type HumanRunPlay = {
  damageTaken: number;
  attempt: number;
  returning: boolean;
  improved: boolean;
};

export function parseHumanRunPlay(value: unknown): HumanRunPlay | null {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).length !== 4) return null;
  const { damageTaken, attempt, returning, improved } = value as Partial<HumanRunPlay>;
  if (typeof damageTaken !== "number" || !Number.isSafeInteger(damageTaken) || damageTaken < 0 || damageTaken > 2_147_483_647
      || typeof attempt !== "number" || !Number.isSafeInteger(attempt) || attempt < 1 || attempt > 65_535
      || typeof returning !== "boolean" || typeof improved !== "boolean") return null;
  return { damageTaken, attempt, returning, improved };
}

export const CHECKPOINT_KILLS = 10;
export const SPLIT_INTERVAL_MS = 10_000;
export const MAX_RUN_SPLITS = 128;

export function isHumanRunSplit(value: unknown): value is HumanRunSplit {
  return Array.isArray(value) && value.length === 6
    && value.every(n => Number.isSafeInteger(n) && n >= 0 && n <= 2_147_483_647);
}

export function parseCheckpoint(value: unknown): HumanCheckpoint | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { observedAt, split, signature } = value as Partial<HumanCheckpoint>;
  if (typeof observedAt !== "number" || !Number.isSafeInteger(observedAt) || observedAt <= 0
    || !isHumanRunSplit(split) || typeof signature !== "string" || !/^[a-f0-9]{64}$/.test(signature)) return null;
  return { observedAt, split, signature };
}

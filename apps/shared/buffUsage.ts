/** The drop pool and the order used for buff captions and the guide. */
export const BUFF_TYPES = [
  "speed_boost", "rapid_fire", "unlimited_ammo", "health_boost",
  "vampire", "one_tap", "god_mode",
  "chain_lightning", "explosive_rounds", "bullet_time", "aimbot", "berserker",
] as const;

export type BuffType = (typeof BUFF_TYPES)[number];

type BuffTotals = {
  activations: number;
  refreshes: number;
  activeMs: number;
  longestMs: number;
  kills: number;
};

export type BuffUsageSummary = {
  maxStack: number;
  fivePlusMs: number;
  longestFivePlusMs: number;
  fivePlusKills: number;
  fivePlusBerserkerMs: number;
  bonusOrbs: number;
  byType: Partial<Record<BuffType, BuffTotals>>;
};

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function count(value: unknown, max = 2_147_483_647): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max;
}

/** Rebuild only known, bounded counters. Optional analytics never decide a score. */
export function parseBuffUsage(
  value: unknown,
  maxMs?: number,
  maxKills?: number,
): BuffUsageSummary | null {
  if (!object(value) || !object(value.byType)) return null;
  const { maxStack, fivePlusMs, longestFivePlusMs, fivePlusKills, fivePlusBerserkerMs, bonusOrbs } = value;
  if (!count(maxStack, BUFF_TYPES.length)
    || !count(fivePlusMs, maxMs) || !count(longestFivePlusMs, fivePlusMs)
    || !count(fivePlusBerserkerMs, fivePlusMs)
    || !count(fivePlusKills, maxKills) || !count(bonusOrbs)
    || (maxStack < 5 && (fivePlusMs || fivePlusKills))) return null;

  const byType: BuffUsageSummary["byType"] = {};
  let pickups = 0;
  for (const type of BUFF_TYPES) {
    if (!Object.hasOwn(value.byType, type)) continue;
    const totals = value.byType[type];
    if (!object(totals)) return null;
    const { activations, refreshes, activeMs, longestMs, kills } = totals;
    if (!count(activations) || !count(refreshes) || !count(activeMs, maxMs)
      || !count(longestMs, activeMs) || !count(kills, maxKills)) return null;
    byType[type] = { activations, refreshes, activeMs, longestMs, kills };
    pickups += activations + refreshes;
  }
  const types = Object.keys(byType).length;
  if (types !== Object.keys(value.byType).length || maxStack > types
    || fivePlusBerserkerMs > (byType.berserker?.activeMs ?? 0)
    || (maxStack === 0 && types > 0) || bonusOrbs > pickups) return null;
  return { maxStack, fivePlusMs, longestFivePlusMs, fivePlusKills, fivePlusBerserkerMs, bonusOrbs, byType };
}

/** Agent pressure advances on either milestone. Managed play also rewards kills inside the hunt district. */
export const ASSAULT_DURATION_S = 120;
export const ASSAULT_CALL_S = 1.25;

export function getAssaultStage(kills: number, elapsedS: number): number {
  if (kills >= 44 || elapsedS >= 105) return 5;
  if (kills >= 32 || elapsedS >= 85) return 4;
  if (kills >= 20 || elapsedS >= 60) return 3;
  if (kills >= 10 || elapsedS >= 30) return 2;
  return 1;
}

const SECTORS = ["front", "front-right", "right", "back-right", "back", "back-left", "left", "front-left"] as const;
export type HitDirection = typeof SECTORS[number];

/** Quantize the screen-relative hit vignette at impact. No continuing aim cue. */
export function getHitDirection(angleRad: number): HitDirection {
  const index = Math.round(angleRad * 4 / Math.PI);
  return SECTORS[((index % 8) + 8) % 8]!;
}

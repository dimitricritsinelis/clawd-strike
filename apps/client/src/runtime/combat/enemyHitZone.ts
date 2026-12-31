import { ENEMY_HEIGHT_M } from "../enemies/enemyDimensions";
const ENEMY_LEG_THRESHOLD_RATIO = 0.25;
/**
 * Head zone starts here, as a fraction of ENEMY_HEIGHT_M.
 *
 * 0.78 put the boundary at 1.404 m — below the enemy's own 1.5 m eye line — so
 * shoulder and upper-chest hits paid headshot damage and killed
 * outright. 0.86 puts it at 1.548 m, just above the eye line, which is where a
 * head actually begins on a 1.8 m figure.
 */
const ENEMY_HEAD_THRESHOLD_RATIO = 0.86;
export const ENEMY_HEAD_CENTER_M = ENEMY_HEIGHT_M * (1 + ENEMY_HEAD_THRESHOLD_RATIO) / 2;

export function isEnemyHeadHeight(hitY: number, feetY: number, crouchDropM = 0): boolean {
  return hitY - feetY > ENEMY_HEIGHT_M * ENEMY_HEAD_THRESHOLD_RATIO - crouchDropM;
}

type EnemyHitZone = "legs" | "body" | "head";

export type EnemyHitDamage = {
  zone: EnemyHitZone;
  damage: number;
  isHeadshot: boolean;
};

export function resolveEnemyHitDamage(
  hitY: number,
  feetY: number,
  baseDamage = 25,
  crouchDropM = 0,
): EnemyHitDamage {
  if (isEnemyHeadHeight(hitY, feetY, crouchDropM)) {
    return { zone: "head", damage: 100, isHeadshot: true };
  }
  if (hitY - feetY < (ENEMY_HEIGHT_M - crouchDropM) * ENEMY_LEG_THRESHOLD_RATIO) {
    return { zone: "legs", damage: Math.round(baseDamage * 0.5), isHeadshot: false };
  }
  return { zone: "body", damage: baseDamage, isHeadshot: false };
}

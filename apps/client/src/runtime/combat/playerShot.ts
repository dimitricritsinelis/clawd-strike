import { WEAPONS } from "./CombatKit";
import type { EnemyController } from "../enemies/EnemyController";
import type { EnemyRayHit } from "../enemies/EnemyManager";
import { createLineOfSightScratch, hasLineOfSight } from "../enemies/enemyLineOfSight";
import { RAIDER_CROUCH_DROP_M } from "../enemies/enemyDimensions";
import type { WorldColliders } from "../sim/collision/WorldColliders";
import type { GameplayTuning } from "../tuning/gameplayTuning";
import type { Ak47ShotEvent } from "../weapons/Ak47FireController";
import { resolveEnemyHitDamage } from "./enemyHitZone";

type Point = { x: number; y: number; z: number };
export type ShotBuffs = {
  oneTap: boolean;
  explosive: boolean;
  lightning: boolean;
};

type DamageEvent = {
  worldPos: Point;
  damage: number;
  isHeadshot: boolean;
  enemyId: string;
};

function chest(enemy: EnemyController): Point {
  const { x, y, z } = enemy.getPosition();
  return { x, y: y + enemy.getHeightM() * .6, z };
}

/** Resolve all damage before AI movement and the single end-of-frame death pass. */
export function resolvePlayerShot(
  enemies: readonly EnemyController[], world: WorldColliders,
  shot: Ak47ShotEvent, entries: readonly EnemyRayHit[], buffs: ShotBuffs, tuning: GameplayTuning,
) {
  const rail: Point[] | undefined = buffs.oneTap ? [] : undefined;
  const hits: DamageEvent[] = [];
  const arcs: { from: Point; to: Point }[] = [];
  let direct: EnemyController | undefined;
  let shock: Point | undefined;
  const chainOrigins: Point[] = [];
  let kills = 0;
  let explosion: Point | undefined;
  let blastHeight: number | undefined;

  function damageEnemy(enemy: EnemyController, worldPos: Point, damage: number, isHeadshot: boolean, bullet = false) {
    if (bullet) {
      enemy.applyDamage(damage, isHeadshot, {
        hitX: worldPos.x, hitY: worldPos.y, hitZ: worldPos.z,
        dirX: shot.direction.x || 0, dirY: shot.direction.y || 0, dirZ: shot.direction.z || 0,
        ...(buffs.oneTap && { oneTap: true }),
      });
      rail?.push(worldPos);
    } else {
      enemy.applyDamage(damage, isHeadshot);
    }
    // A round can hit the same raider with both splash and lightning. Show one readable total.
    const previous = hits.find(event => event.enemyId === enemy.id);
    if (previous) previous.damage += damage;
    else hits.push({ enemyId: enemy.id, worldPos, damage, isHeadshot });
    if (enemy.isDead()) {
      kills++;
      if (buffs.lightning) chainOrigins.push(chest(enemy));
    }
  }

  // Resolve the whole line before any splash or chain pulse. Only the first
  // contact can score a headshot or detonate the round.
  for (const hit of entries) {
    const enemy = enemies.find(candidate => candidate.id === hit.enemyId);
    if (!enemy || enemy.isDead()) continue;
    const { damage, isHeadshot } = resolveEnemyHitDamage(hit.hitY, hit.feetY, WEAPONS[shot.weapon ?? "ak47"].damage,
      enemy.getCrouchProgress() * RAIDER_CROUCH_DROP_M);
    const worldPos = { x: hit.hitX, y: hit.hitY, z: hit.hitZ };
    if (!direct) {
      direct = enemy;
      if (buffs.lightning) shock = chest(enemy);
      if (buffs.explosive) {
        explosion = worldPos;
        if (enemy.isGrounded()) blastHeight = Math.max(0, hit.hitY - hit.feetY);
      }
    }
    // One combined impact preserves the bullet's hit zone and fall direction.
    const bullet = buffs.oneTap ? tuning.enemy.combat.maxHealth : damage;
    const bonus = shock && bullet < enemy.getHealth() ? tuning.buffs.shockDamage : 0;
    damageEnemy(enemy, worldPos, bullet + bonus, enemy === direct && isHeadshot, true);
  }
  if (!direct && buffs.explosive && shot.hit && shot.hitPoint && shot.hitNormal) {
    // Start just outside the struck surface so the wall shields only its far side.
    const { hitPoint, hitNormal } = shot;
    explosion = {
      x: hitPoint.x + hitNormal.x * .02,
      y: hitPoint.y + hitNormal.y * .02,
      z: hitPoint.z + hitNormal.z * .02,
    };
  }

  if (explosion || chainOrigins.length) {
    const scratch = createLineOfSightScratch();
    const { splashRadiusM, splashDamage, chainRadiusM, chainDamage } = tuning.buffs;
    function pulse(origin: Point, radius: number, damage: number, lightning: boolean) {
      for (const enemy of enemies) {
        if (enemy.isDead() || (!lightning && enemy === direct)) continue;
        const target = chest(enemy);
        if (Math.hypot(target.x - origin.x, target.y - origin.y, target.z - origin.z) > radius) continue;
        if (!hasLineOfSight(origin, 0, target, 0, world, [], scratch)) continue;
        if (lightning) arcs.push({ from: origin, to: target });
        damageEnemy(enemy, target, damage, false);
      }
    }
    if (explosion) pulse(explosion, splashRadiusM, splashDamage, false);
    // Each newly killed enemy appends one pulse. Dead enemies cannot be hit again.
    for (const origin of chainOrigins) pulse(origin, chainRadiusM, chainDamage, true);
  }
  const aimPoint = shot.aimLocked && direct && hits[0]?.isHeadshot ? hits[0].worldPos : undefined;
  return { directHit: Boolean(direct), hits, kills, explosion, blastHeight, shock, arcs, aimPoint, rail };
}

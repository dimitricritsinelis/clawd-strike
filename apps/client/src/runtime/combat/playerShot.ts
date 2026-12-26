import { type PerspectiveCamera, Vector3 } from "three";
import type { EnemyController } from "../enemies/EnemyController";
import type { EnemyHitResult } from "../enemies/EnemyManager";
import { createLineOfSightScratch, hasLineOfSight } from "../enemies/enemyLineOfSight";
import { ENEMY_HEIGHT_M } from "../enemies/enemyDimensions";
import type { WorldColliders } from "../sim/collision/WorldColliders";
import type { GameplayTuning } from "../tuning/gameplayTuning";
import type { Ak47ShotEvent } from "../weapons/Ak47FireController";
import { resolveEnemyHitDamage } from "./enemyHitZone";

type Point = { x: number; y: number; z: number };
export type ShotBuffs = {
  aimbot: boolean;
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

// Use the combat bounds and world colliders, never the through-wall labels.
// A different target may be alive for each round of a catch-up burst.
function visibleHead(camera: PerspectiveCamera, enemies: readonly EnemyController[], world: WorldColliders): EnemyHitResult {
  camera.updateMatrixWorld();
  const blockers = enemies.filter(enemy => !enemy.isDead()).map(enemy => enemy.getAabb());
  const scratch = createLineOfSightScratch();
  const projected = new Vector3();
  const head = new Vector3();
  let best: EnemyHitResult = { hit: false };
  let closest = Infinity;
  for (const bounds of blockers) {
    head.set((bounds.minX + bounds.maxX) / 2, bounds.minY + ENEMY_HEIGHT_M * .93, (bounds.minZ + bounds.maxZ) / 2);
    projected.copy(head).project(camera);
    if (Math.abs(projected.x) > 1 || Math.abs(projected.y) > 1 || Math.abs(projected.z) > 1) continue;
    const offset = (projected.x * camera.aspect) ** 2 + projected.y ** 2;
    if (offset >= closest || !hasLineOfSight(camera.position, 0, head, 0, world, blockers, scratch, bounds.id)) continue;
    closest = offset;
    best = {
      hit: true, enemyId: bounds.id, distance: camera.position.distanceTo(head),
      hitX: head.x, hitY: head.y, hitZ: head.z, feetY: bounds.minY,
    };
  }
  return best;
}

function chest(enemy: EnemyController): Point {
  const { x, y, z } = enemy.getPosition();
  return { x, y: y + ENEMY_HEIGHT_M * .6, z };
}

/** Resolve all damage before AI movement and the single end-of-frame death pass. */
export function resolvePlayerShot(
  camera: PerspectiveCamera, enemies: readonly EnemyController[], world: WorldColliders,
  shot: Ak47ShotEvent, rayHit: EnemyHitResult, buffs: ShotBuffs, tuning: GameplayTuning,
) {
  const aim = buffs.aimbot ? visibleHead(camera, enemies, world) : null;
  const hit = aim?.hit ? aim : rayHit;
  const direct = hit.hit ? enemies.find(enemy => enemy.id === hit.enemyId) : undefined;
  const hits: DamageEvent[] = [];
  const arcs: { from: Point; to: Point }[] = [];
  const shocks: Point[] = [];
  let kills = 0;
  let explosion: Point | undefined;

  function damageEnemy(enemy: EnemyController, worldPos: Point, damage: number, isHeadshot: boolean) {
    // Only direct hits have a bullet entry point. Aimbot can redirect the ray.
    if (enemy === direct && hit.hit) {
      const distance = Math.max(hit.distance, .001);
      enemy.applyDamage(damage, isHeadshot, {
        hitX: hit.hitX, hitY: hit.hitY, hitZ: hit.hitZ,
        dirX: (hit.hitX - camera.position.x) / distance,
        dirY: (hit.hitY - camera.position.y) / distance,
        dirZ: (hit.hitZ - camera.position.z) / distance,
      });
    } else {
      enemy.applyDamage(damage, isHeadshot);
    }
    // A round can hit the same raider with both splash and lightning. Show one readable total.
    const previous = hits.find(event => event.enemyId === enemy.id);
    if (previous) previous.damage += damage;
    else hits.push({ enemyId: enemy.id, worldPos, damage, isHeadshot });
    if (enemy.isDead()) {
      kills++;
      if (buffs.lightning) shocks.push(chest(enemy));
    }
  }

  if (hit.hit && direct) {
    const { damage, isHeadshot } = resolveEnemyHitDamage(hit.hitY, hit.feetY);
    const worldPos = { x: hit.hitX, y: hit.hitY, z: hit.hitZ };
    damageEnemy(direct, worldPos, buffs.oneTap ? tuning.enemy.combat.maxHealth : damage, isHeadshot);
    if (buffs.explosive) explosion = worldPos;
  } else if (buffs.explosive && shot.hit && shot.hitPoint && shot.hitNormal) {
    // Start just outside the struck surface so the wall shields only its far side.
    const { hitPoint, hitNormal } = shot;
    explosion = {
      x: hitPoint.x + hitNormal.x * .02,
      y: hitPoint.y + hitNormal.y * .02,
      z: hitPoint.z + hitNormal.z * .02,
    };
  }

  if (explosion || shocks.length) {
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
    for (const origin of shocks) pulse(origin, chainRadiusM, chainDamage, true);
  }
  // The reticle can be well clear of a redirected hit. Keep its visual cue
  // at the resolved head, never a splash victim or the fallback weapon ray.
  const aimPoint = aim?.hit && direct ? hits[0]?.worldPos : undefined;
  return { directHit: Boolean(direct), hits, kills, explosion, arcs, aimPoint };
}

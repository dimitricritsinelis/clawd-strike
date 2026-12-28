import type { Vector3 } from "three";
import type { MutableAabb } from "../sim/collision/Aabb";
import type { GameplayTuning } from "../tuning/gameplayTuning";
import type { EnemyController } from "./EnemyController";

type Ray = NonNullable<ReturnType<EnemyController["firedShot"]>>;
type Round = {
  position: Vector3;
  direction: Vector3;
  remaining: number;
  travelled: number;
};

// Intersect the time intervals when the round is inside each moving face.
// The top face can move independently of the feet during a stance change.
function sweptHit(round: Round, distance: number, from: MutableAabb, to: MutableAabb): boolean {
  const { position: p, direction: d, remaining } = round;
  let enter = 0;
  let leave = Math.min(1, remaining / distance);
  function clip(start: number, end: number) {
    if (start < 0) {
      if (end < 0) return false;
      enter = Math.max(enter, start / (start - end));
    } else if (end < 0) leave = Math.min(leave, start / (start - end));
    return enter <= leave;
  }
  const x = p.x + d.x * distance, y = p.y + d.y * distance, z = p.z + d.z * distance;
  return clip(p.x - from.minX, x - to.minX) && clip(from.maxX - p.x, to.maxX - x)
    && clip(p.y - from.minY, y - to.minY) && clip(from.maxY - p.y, to.maxY - y)
    && clip(p.z - from.minZ, z - to.minZ) && clip(from.maxZ - p.z, to.maxZ - z);
}

/** Bullet Time rounds travel along the original ray up to its first solid obstruction. */
export class EnemyProjectiles {
  readonly active: Round[] = [];

  constructor(
    private readonly tuning: GameplayTuning,
    private readonly hitPlayer: (bearing: number) => void,
  ) {}

  launch(ray: Ray): void {
    this.active.push({
      position: ray.origin.clone(), direction: ray.direction.clone(),
      remaining: ray.rangeM, travelled: 0,
    });
  }

  update(dt: number, from: MutableAabb, to: MutableAabb, slow: boolean): void {
    if (dt <= 0) return;
    const { enemyTimeScale, slowBulletSpeedMps } = this.tuning.buffs;
    // Expiry speeds up rounds already in the air without teleporting them.
    const step = dt * slowBulletSpeedMps / (slow ? 1 : enemyTimeScale);
    let kept = 0;
    for (const round of this.active) {
      const { direction } = round;
      if (sweptHit(round, step, from, to)) {
        this.hitPlayer(Math.atan2(-direction.x, direction.z));
        continue;
      }
      if (round.remaining <= step) continue;
      round.position.addScaledVector(direction, step);
      round.remaining -= step;
      round.travelled += step;
      this.active[kept++] = round;
    }
    this.active.length = kept;
  }

  clear(): void {
    this.active.length = 0;
  }
}

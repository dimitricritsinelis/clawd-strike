import { MathUtils, Vector3 } from "three";
import type { FallGround } from "./RaiderRagdoll";
import type { WorldColliderEntry } from "../sim/collision/WorldColliders";

const { clamp, smoothstep } = MathUtils;
const UP = new Vector3(0, 1, 0);

type Face = { inward: Vector3; distance: number; top: number; fraction: number; box: WorldColliderEntry };

/** Sweep the expected trunk travel once, then solve contact on the actual
 * surface. Only the velocity into a blocking face is arrested. */
export class RaiderImpact {
  readonly tangent: Vector3;
  readonly seated: boolean;
  readonly fullWall: boolean;
  readonly over: boolean;
  readonly carry: number;
  readonly lip: number;
  readonly drape: number;
  readonly speed: number;
  readonly time: number;
  private readonly delta = new Vector3();

  static find(ground: FallGround, origin: Vector3, forward: Vector3, direction: Vector3,
    velocity: Vector3, side: number, travel: number): RaiderImpact | null {
    if (!ground.solids.length) return null;
    // Sweep only as far as this clip and the inherited stride can take
    // the head. A distant face must not turn a vertical collapse sideways.
    const path = direction.clone().multiplyScalar(travel + .62).addScaledVector(velocity, .44);
    const faces: Face[] = [];
    for (const b of ground.solids) {
      const top = b.maxY - origin.y;
      if (top < .34 || b.minY > origin.y + 1.35) continue;
      for (const x of [true, false]) {
        const along = x ? path.x : path.z;
        if (Math.abs(along) < .035) continue;
        const sign = Math.sign(along);
        const edge = x ? (sign > 0 ? b.minX : b.maxX) : (sign > 0 ? b.minZ : b.maxZ);
        const distance = sign * (edge - (x ? origin.x : origin.z));
        if (distance < .05 || distance > Math.abs(along) + .2) continue;
        const fraction = Math.max(0, distance - .31) / Math.abs(along);
        const across = x ? origin.z + path.z * fraction : origin.x + path.x * fraction;
        if (across < (x ? b.minZ : b.minX) - .1 || across > (x ? b.maxZ : b.maxX) + .1) continue;
        faces.push({ inward: new Vector3(x ? sign : 0, 0, x ? 0 : sign), distance, top, fraction, box: b });
      }
    }
    faces.sort((a, b) => a.fraction - b.fraction);
    const face = faces[0];
    if (!face) return null;
    const corner = faces.find(f => f.inward.dot(face.inward) === 0 && f.distance < .95 && f.fraction < face.fraction + .32);
    if (corner && corner.inward.dot(forward) < face.inward.dot(forward)) {
      return new RaiderImpact(corner, face, forward, path, velocity, side);
    }
    return new RaiderImpact(face, corner, forward, path, velocity, side);
  }

  private constructor(readonly face: Face, readonly corner: Face | undefined,
    forward: Vector3, path: Vector3, velocity: Vector3, side: number) {
    const { inward, distance, top } = face;
    this.speed = Math.max(0, velocity.dot(inward));
    this.time = clamp((distance - .38) / (1.05 + this.speed), .10, .39);
    const facing = forward.dot(inward);
    // Only the part of the stride closing on the lip can carry the trunk
    // over it. A late contact arrives after the stance has already given.
    const reach = .94 + .30 * this.speed;
    this.carry = smoothstep(this.speed, .65, 3) * (1 - smoothstep(top, .66, 1.04))
      * (1 - smoothstep(distance, .58 * reach, reach));
    this.lip = 1 - smoothstep(top, .93, 1.2);
    this.drape = smoothstep(top, .58, .75) * this.lip * smoothstep(this.speed, .65, 2.7);
    this.over = !corner && distance < reach && facing > .6;
    this.seated = (facing < -.6 || !!corner) && distance < 1.04 + .26 * this.speed;
    this.fullWall = this.seated && !corner && top >= 1.35;
    this.tangent = UP.clone().cross(inward);
    const drift = this.tangent.dot(path);
    this.tangent.multiplyScalar(corner ? -this.tangent.dot(corner.inward) : Math.abs(drift) > .065 ? Math.sign(drift) : side);
  }

  /** Direction for the falling skeleton and legs after contact. */
  landing(direction: Vector3): void {
    if (this.seated || this.over) {
      direction.copy(this.face.inward);
      if (this.corner) direction.addScaledVector(this.corner.inward, .4).normalize();
    } else {
      direction.copy(this.tangent);
    }
  }

  weight(t: number): number {
    return smoothstep(t, this.time * .4, this.time + .195);
  }

  // Roll off the broad side of the hip onto the seat of the trousers
  // only after the initial slide down the wall has finished.
  settle(t: number): number {
    return smoothstep(t, .6, .84);
  }

  /** The pack slides down the face. In a frontal hit the vest catches
   * the lip while the pelvis sinks toward a bent knee on the near side. */
  hips(goal: Vector3, start: Vector3, t: number): void {
    const { inward, distance, top } = this.face;
    const curve = this.weight(t);
    const travel = this.delta.subVectors(goal, start);
    const slide = travel.dot(this.tangent);
    const enter = smoothstep(t, 0, this.time + (this.over ? .075 : .05));
    const drop = smoothstep(t, this.time, this.time + .41);
    const rebound = Math.sin(Math.PI * smoothstep(t, this.time, this.time + .21));
    const slip = this.seated ? smoothstep(t, this.time + .11, this.time + .51) : 0;
    if (this.fullWall) {
      // The pack stops the backward motion, not the descent. Keep the
      // downward velocity until the seat actually reaches the floor.
      const fall = Math.max(0, t - .06);
      goal.y = Math.max(start.y - .78, start.y - .5 * 9.81 * fall * fall);
    } else if (this.over) {
      const sag = smoothstep(t, this.time + .15, this.time + .67);
      // The folded shin and boot under the pelvis set the lower limit.
      // Driving below it forces an impossible ankle bend on a shallow lip.
      const support = Math.max(.39, MathUtils.lerp(.39, top - .36 + .18 * this.carry, this.lip));
      const height = Math.min(start.y, start.y - 1.01 + support + (.18 + .18 * this.carry) * (1 - sag));
      goal.y = Math.max(goal.y, height);
    } else if (this.seated) {
      // As the pack catches the rim, let friction slow the slide before
      // the weighted hips come to rest under the shoulder.
      const seat = start.y - .74 + .155 * (1 - slip);
      // Round off the stop over the last fraction of the slide. A hard
      // height floor lets a fast descent overshoot, then spring back up.
      const blend = Math.max(0, .24 - Math.abs(goal.y - seat));
      goal.y = Math.max(goal.y, seat) + blend * blend / .96 - .04 * this.settle(t);
    }
    const clearance = this.fullWall ? .56 + .13 * drop : this.over ? .352 - .034 * this.carry + .064 * drop + .18 * (1 - this.lip)
      + .14 * (1 - this.carry) * this.drape * smoothstep(t, this.time + .19, this.time + .51)
      // The pack protrudes half a metre behind the rib cage. A short
      // obstacle still catches its bottom edge as the pelvis descends.
      : this.seated ? .55 + .062 * drop - .087 * this.carry * drop - (this.corner ? .045 * drop : 0)
      : .50 + .034 * drop;
    const hit = (distance - clearance) * enter - Math.min(.035, .012 * this.speed) * rebound;
    const along = this.fullWall ? clamp(slide, -.075, .36) * .55 - .075 * drop : this.seated || this.over
      ? clamp(slide, this.corner ? 0 : -.075, .36) + (this.corner ? .094 : .058) * drop + .064 * slip
      : slide * (.60 + .40 * curve);
    goal.x = start.x + inward.x * hit + this.tangent.x * along;
    goal.z = start.z + inward.z * hit + this.tangent.z * along;
  }
}

import { MathUtils, Vector3 } from "three";
import type { FallGround } from "./RaiderRagdoll";

const { clamp, smoothstep } = MathUtils;
const UP = new Vector3(0, 1, 0);

type Face = { inward: Vector3; distance: number; top: number; fraction: number };

/** Sweep the expected trunk travel once, then solve contact on the actual
 * surface. Only the velocity into a blocking face is arrested. */
export class RaiderImpact {
  readonly tangent: Vector3;
  readonly seated: boolean;
  readonly over: boolean;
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
        faces.push({ inward: new Vector3(x ? sign : 0, 0, x ? 0 : sign), distance, top, fraction });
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
    this.over = !corner && top <= 1.06 && distance < .94 + .3 * this.speed;
    this.seated = !this.over && (forward.dot(inward) < -.6 || !!corner) && distance < 1.04 + .26 * this.speed;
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

  /** The pack slides down a tall face. A low edge takes the hips and
   * leaves the chest free to pitch over the far side. */
  hips(goal: Vector3, start: Vector3, t: number): void {
    const { inward, distance, top } = this.face;
    const curve = this.weight(t);
    const travel = this.delta.subVectors(goal, start);
    const slide = travel.dot(this.tangent);
    const enter = smoothstep(t, 0, this.time + (this.over ? .104 : .05));
    const drop = smoothstep(t, this.time, this.time + .41);
    const rebound = Math.sin(Math.PI * smoothstep(t, this.time, this.time + .21));
    if (this.over) {
      goal.y = Math.max(goal.y, start.y - 1.01 + top + .185);
    }
    const clearance = this.over ? .25 + .055 * Math.min(1, this.speed * .4) * smoothstep(t, .43, .73)
      : this.seated ? .50 + .046 * drop : .413 + .121 * drop;
    const hit = (distance - clearance) * enter - Math.min(.06, .023 * this.speed) * rebound;
    const along = this.seated || this.over
      ? clamp(slide, this.corner ? 0 : -.075, .36) + (this.corner ? .094 : .058) * drop
      : slide * (.18 + .82 * curve);
    goal.x = start.x + inward.x * hit + this.tangent.x * along;
    goal.z = start.z + inward.z * hit + this.tangent.z * along;
  }
}

import { MathUtils, Quaternion, Vector3 } from "three";
import type { RaiderFall } from "./RaiderFall";
import { STEP } from "./RaiderRagdoll";

const { smoothstep } = MathUtils;
const UP = new Vector3(0, 1, 0);

/** A rolling ground contact. Track the same point on the sole across a
 * physics step, then choose the next support point from both boot meshes. */
export class RaiderFootContact {
  readonly position = new Vector3();
  readonly rotation = new Quaternion();
  private readonly pivot = new Vector3();
  private readonly from = new Vector3();
  private readonly to = new Vector3();
  private readonly normal = new Vector3();
  private readonly delta = new Quaternion();
  private readonly desired = new Quaternion();
  private readonly thigh: Vector3;
  private readonly shin: Vector3;
  private readonly reach: number;
  private readonly inverse: Quaternion;
  private readonly last = new Vector3();
  private readonly initialKnee: Vector3;
  private readonly hull: Vector3[] = [];
  readonly knee = new Vector3();
  lift = 0;

  constructor(private readonly fall: RaiderFall, private readonly side: number, private readonly sole: Vector3[],
    hip: Vector3, knee: Vector3, private readonly start: Vector3, private readonly facing: Quaternion,
    pelvis: Quaternion, private readonly initialLift: number) {
    this.reach = hip.distanceTo(knee) + knee.distanceTo(start) - .002;
    this.thigh = knee.clone().sub(hip).normalize();
    this.shin = start.clone().sub(knee).normalize();
    this.inverse = pelvis.clone().invert();
    if (fall.ground.hasSteps) {
      // Flat floors need only the current pivot. On stairs either end
      // of the sole can catch another tread, even when lying on its side.
      for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) {
        if (!(x || y || z)) continue;
        this.from.set(x, y, z);
        let best = -Infinity, selected = sole[0]!;
        for (const p of sole) {
          const h = p.dot(this.from);
          if (h > best) { best = h; selected = p; }
        }
        if (!this.hull.includes(selected)) this.hull.push(selected);
      }
    }
    this.initialKnee = knee.clone();
    this.reset();
  }

  private reset(): void {
    this.knee.copy(this.initialKnee);
    this.position.copy(this.start);
    this.rotation.copy(this.facing);
    this.lift = this.initialLift;
    const height = this.support();
    if (this.hull.length) this.clearSteps(height, this.lift);
  }

  private clearSteps(height: number, lift: number): void {
    const { position, rotation, from, to, fall } = this;
    const ground = fall.ground;
    position.y = ground.floor(position) + height + lift;
    for (const p of this.hull) {
      from.copy(p).applyQuaternion(rotation);
      to.copy(position).add(from);
      position.y = Math.max(position.y, ground.support(to, .062) - .062 - from.y + lift);
    }
  }

  private support(): number {
    this.fall.ground.normalAt(this.position, this.normal);
    this.from.copy(this.normal).applyQuaternion(this.delta.copy(this.rotation).invert());
    let height = -Infinity;
    for (const p of this.sole) {
      const h = -p.dot(this.from);
      if (h > height) {
        height = h;
        this.pivot.copy(p);
      }
    }
    return height / this.normal.y;
  }

  step(t: number, hip: Vector3, knee: Vector3, ankle: Vector3): void {
    if (t <= STEP) this.reset();
    const { fall, side, position, rotation, desired, from, to, delta } = this;
    // On a blocked stride the pole can swing across the ankle in a
    // single step. Limit the knee guide in physics time, including on replay.
    if (fall.blockedStride) this.knee.add(from.subVectors(knee, this.knee).clampLength(0, 6 * STEP));
    else this.knee.copy(knee);
    const ground = fall.ground;
    const release = fall.bootRelease(t, side);
    const lift = this.initialLift * (1 - smoothstep(t, .025, .26)) + fall.lift(t, side);
    // Transport the boot through both joint rotations, preserving the twist
    // of the leg at impact. This stays independent of the render cadence.
    desired.multiplyQuaternions(fall.hipRotation, this.inverse);
    from.copy(this.thigh).applyQuaternion(desired);
    to.subVectors(knee, hip).normalize();
    desired.premultiply(delta.setFromUnitVectors(from, to));
    from.copy(this.shin).applyQuaternion(desired);
    to.subVectors(ankle, knee).normalize();
    desired.premultiply(delta.setFromUnitVectors(from, to)).multiply(this.facing);
    const seated = fall.wallLean(t);
    const over = fall.overCover ? smoothstep(t, .08, .45) : 0;
    desired.slerp(this.facing, 1 - release * (1 - (side > 0 ? .63 : .90) * seated - .66 * over));
    if (!fall.overCover && Math.abs(fall.roll) > 2 && t > .35) {
      from.copy(UP).applyQuaternion(desired);
      to.copy(fall.lateral).multiplyScalar(-side).addScaledVector(fall.direction, -.32)
        .projectOnPlane(ground.normal).normalize();
      desired.slerp(delta.setFromUnitVectors(from, to).multiply(desired), smoothstep(t, .35, .74));
    }

    // Pivot about the loaded heel or toe before allowing a friction-limited slide.
    const previousY = position.y;
    this.last.copy(this.pivot).applyQuaternion(rotation).add(position);
    rotation.rotateTowards(desired, 10 * STEP);
    from.copy(this.pivot).applyQuaternion(rotation);
    position.subVectors(this.last, from);
    const airborne = smoothstep(Math.max(lift, this.lift), .003, .035);
    const slide = (.69 + .88 * seated) * release * (1 - smoothstep(t, .46 + .23 * seated, .83 + .21 * seated));
    to.copy(ankle);
    if (over > 0) {
      // The pelvis pitches over cover but the boots remain on the near
      // side. Keep each boot in its hip lane rather than crossing ankles.
      const lane = Math.abs(fall.roll) > 2 ? -side : side;
      from.copy(hip).addScaledVector(fall.direction, (side > 0 ? -.17 : -.29) - lift)
        .addScaledVector(fall.lateral, lane * (.105 + .06 * smoothstep(t, .34, .74)));
      to.lerp(from, over);
    }
    to.sub(position).setY(0).clampLength(0, STEP * (4 * airborne + slide + 1.3 * over));
    position.add(to);
    const height = this.support();
    position.y = ground.floor(position) + height + lift;
    // Once the hips carry the leg out of reach, the heel must give.
    if (fall.overCover) {
      // When the edge takes the weight, the hanging shin can lift the
      // boot instead of forcing its heel across the floor under the hip.
      from.subVectors(position, hip).clampLength(0, this.reach);
      position.copy(hip).add(from);
    } else {
      const span = Math.sqrt(Math.max(.002, this.reach ** 2 - (hip.y - position.y) ** 2));
      from.subVectors(position, hip).setY(0).clampLength(0, span);
      position.x = hip.x + from.x;
      position.z = hip.z + from.z;
      position.y = ground.floor(position) + height + lift;
    }
    if (this.hull.length) {
      this.clearSteps(height, lift);
      // A tread can end within a single substep. Bound the descent until
      // the next rigid contact so the knee cannot drop a stair in one frame.
      position.y = Math.max(position.y, previousY - 2.4 * STEP);
    }
    this.lift = fall.overCover ? Math.max(lift, position.y - ground.floor(position) - height) : lift;

    // The ankle particle alone cannot clear the toe of a sideways boot.
    for (let i = -1; i <= 1; i++) {
      from.set(0, .07 + .12 * i, -.025).applyQuaternion(rotation);
      to.copy(position).add(from);
      if (ground.constrainSolid(to, .11)) position.subVectors(to, from);
    }
  }
}

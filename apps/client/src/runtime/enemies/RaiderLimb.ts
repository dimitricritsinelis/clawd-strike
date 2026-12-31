import { MathUtils, Matrix4, Quaternion, Vector3, type Bone } from "three";

const DEG = Math.PI / 180;
const MIN_BEND = 4 * DEG;
const MAX_KNEE = 140 * DEG;
const MAX_ELBOW = 145 * DEG;
const FREE_ANKLE_SOFT_STOP = 14 * DEG;
const FREE_ANKLE_SINE = Math.sin(FREE_ANKLE_SOFT_STOP);

/** Limit residual swing in the fitted grip frame. Handle the hemisphere
 * change at q = -q without flipping the thumb on radio reaches. */
export function limitRaiderWrist(hand: Quaternion, bindInverse: Quaternion, relative: Quaternion, swing: Vector3): void {
  relative.multiplyQuaternions(bindInverse, hand);
  const sign = relative.w < 0 ? -1 : 1;
  // The swing vector scales these components by at most 2.11 when
  // |w| > .85. Skip conversion when even that bound fits both limits.
  if (Math.abs(relative.x) < .45 && Math.abs(relative.z) < .15 && Math.abs(relative.w) > .85) return;
  const angle = 2 * Math.acos(Math.min(1, Math.abs(relative.w)));
  swing.set(relative.x, relative.y, relative.z).setLength(sign * angle);
  const flex = MathUtils.clamp(swing.x, -60 * DEG, 60 * DEG);
  const deviation = MathUtils.clamp(swing.z, -20 * DEG, 30 * DEG);
  if (flex === swing.x && deviation === swing.z) return;
  swing.set(flex, swing.y, deviation);
  const length = swing.length();
  hand.copy(bindInverse).invert().multiply(relative.setFromAxisAngle(swing.normalize(), length));
}

/**
 * A knee or elbow flexes on one axis. Fit the upper bone to the whole
 * bend plane, including its roll, before flexing the lower bone. Pointing
 * each bone at its target independently lets the joint bend sideways.
 */
export class RaiderLimb {
  readonly hinge: Vector3;
  private readonly upperLength: number;
  private readonly lowerLength: number;
  private readonly maxReach: number;
  private readonly minReach: number;
  private readonly upperFrame = new Quaternion();
  private readonly straight = new Quaternion();
  private readonly bendAxis: Vector3;
  private readonly tipAxis: Vector3;
  private readonly tipRestInverse: Quaternion;
  private readonly origin = new Vector3();
  private readonly ray = new Vector3();
  private readonly pole = new Vector3();
  private readonly direction = new Vector3();
  private readonly plane = new Vector3();
  private readonly cross = new Vector3();
  private readonly matrix = new Matrix4();
  private readonly rotation = new Quaternion();
  private readonly inverse = new Quaternion();

  constructor(private readonly upper: Bone, private readonly joint: Bone, private readonly tip: Bone) {
    this.upperLength = joint.position.length();
    this.lowerLength = tip.position.length();
    // Bound the distance before fitting the hinge. Clamping the resulting
    // angle alone leaves the endpoint and its orientation inconsistent.
    const a = this.upperLength, b = this.lowerLength;
    const reach = (angle: number) => Math.sqrt(a * a + b * b + 2 * a * b * Math.cos(angle));
    this.maxReach = reach(MIN_BEND);
    this.minReach = reach(tip.name.startsWith("Foot") ? MAX_KNEE : MAX_ELBOW);
    const first = joint.position.clone().normalize();
    const second = tip.position.clone().normalize().applyQuaternion(joint.quaternion);
    this.hinge = second.clone().cross(first).normalize();
    // A straight bind has no measured hinge. Keep that information for
    // the fall, and choose a perpendicular axis for the live pose.
    this.bendAxis = this.hinge.lengthSq() ? this.hinge
      : (Math.abs(first.z) < .9 ? new Vector3(0, 0, 1) : new Vector3(1, 0, 0)).projectOnPlane(first).normalize();
    this.upperFrame.setFromRotationMatrix(this.matrix.makeBasis(this.bendAxis, first,
      this.cross.crossVectors(this.bendAxis, first))).invert();
    this.straight.setFromAxisAngle(this.bendAxis, first.angleTo(second)).multiply(joint.quaternion);
    this.tipRestInverse = tip.quaternion.clone().invert();
    this.tipAxis = this.bendAxis.clone().applyQuaternion(this.inverse.copy(joint.quaternion).invert())
      .applyQuaternion(this.tipRestInverse);
  }

  /** Keep the authored opening of the hip. As the planted boot turns
   * away from it, share the twist with the hip instead of winding up the ankle. */
  solveLeg(target: Vector3, rotation: Quaternion, forward: Vector3, clearance = 0): void {
    this.upper.getWorldPosition(this.origin);
    this.bendPlane(target);
    if (this.pole.lengthSq() < 1e-6) this.pole.copy(forward).projectOnPlane(this.ray);
    this.pole.normalize();
    if (this.hinge.lengthSq()) {
      const foot = this.direction.copy(this.tipAxis).applyQuaternion(rotation).cross(this.ray).normalize();
      const turn = Math.atan2(this.cross.crossVectors(foot, this.pole).dot(this.ray), foot.dot(this.pole));
      this.pole.copy(foot).applyAxisAngle(this.ray, .26 * Math.tanh(turn / .4));
    }
    this.fitBoot(target, rotation, clearance);
  }

  /** Carry the sampled knee plane to a new heel height. Feeding the
   * solved knee back through bendPlane would apply its turnout twice. */
  liftHeel(target: Vector3, rotation: Quaternion, clearance: number): void {
    this.direction.copy(this.ray);
    this.ray.subVectors(target, this.origin).normalize();
    this.pole.applyQuaternion(this.rotation.setFromUnitVectors(this.direction, this.ray));
    this.fitBoot(target, rotation, clearance);
  }

  private fitBoot(target: Vector3, rotation: Quaternion, clearance: number): void {
    this.solve(target, rotation);
    // As the knee folds the toe must follow the shin. Local +Y runs
    // down the shin and along the sole in the respective bone frames.
    // Leave planted rolls alone and ease off the correction near contact.
    if (clearance > .015) {
      const toe = this.direction.set(0, 1, 0).applyQuaternion(this.tip.quaternion);
      if (toe.y < -FREE_ANKLE_SINE) {
        const excess = Math.asin(Math.min(1, -toe.y)) - FREE_ANKLE_SOFT_STOP;
        const tilt = (excess - .12 * Math.tanh(excess / .12)) * MathUtils.smoothstep(clearance, .015, .13);
        this.cross.set(-toe.z, 0, toe.x).normalize();
        this.tip.quaternion.premultiply(this.rotation.setFromAxisAngle(this.cross, tilt));
      }
    }
    this.upper.updateWorldMatrix(false, true);
  }

  solveArm(target: Vector3, rotation: Quaternion, swivel: number): void {
    this.upper.getWorldPosition(this.origin);
    // At the edge of the sight arc the support shoulder has to reach
    // forward. Use the collarbone's arc before the elbow straightens.
    const reach = this.upperLength + this.lowerLength - .024;
    const excess = this.origin.distanceTo(target) - reach;
    if (excess > 0) {
      const shoulder = this.upper.parent!;
      const wrist = shoulder.worldToLocal(this.direction.copy(target));
      const collar = this.upper.position;
      const r = collar.length(), d = wrist.length();
      const length = reach + .014 * Math.tanh(excess / .014);
      const angle = Math.acos(MathUtils.clamp((d * d + r * r - length * length) / (2 * d * r), -1, 1));
      this.cross.crossVectors(collar, wrist).normalize();
      shoulder.rotateOnAxis(this.cross, collar.angleTo(wrist) - angle);
      this.upper.getWorldPosition(this.origin);
    }
    this.bendPlane(target);
    this.pole.normalize().applyAxisAngle(this.ray, swivel);
    this.solve(target, rotation);

    // Turn the forearm along its length to meet the grip. This leaves
    // wrist flexion independent and does not move the hand or the elbow.
    const delta = this.rotation.copy(this.tip.quaternion).multiply(this.tipRestInverse);
    const axis = this.direction.copy(this.tip.position).normalize();
    const twist = delta.x * axis.x + delta.y * axis.y + delta.z * axis.z;
    const roll = delta.set(axis.x * twist, axis.y * twist, axis.z * twist, delta.w).normalize();
    this.joint.quaternion.multiply(roll);
    this.tip.quaternion.premultiply(roll.invert());
    limitRaiderWrist(this.tip.quaternion, this.tipRestInverse, this.rotation, this.direction);
    this.upper.updateWorldMatrix(false, true);
  }

  // Swing the clip's entire bend plane onto the new reach. Projecting
  // the old elbow straight onto the new ray can flip the sleeve as the
  // support hand crosses the body on the way down to a running carry.
  private bendPlane(target: Vector3): void {
    this.tip.getWorldPosition(this.direction).sub(this.origin).normalize();
    this.ray.subVectors(target, this.origin).normalize();
    this.rotation.setFromUnitVectors(this.direction, this.ray);
    this.joint.getWorldPosition(this.pole).sub(this.origin).projectOnPlane(this.direction).applyQuaternion(this.rotation);
  }

  private solve(target: Vector3, rotation: Quaternion): void {
    const a = this.upperLength, b = this.lowerLength;
    const d = MathUtils.clamp(this.origin.distanceTo(target), this.minReach, this.maxReach);
    const along = (a * a - b * b + d * d) / (2 * d);
    const radius = Math.sqrt(Math.max(0, a * a - along * along));
    this.direction.copy(this.ray).multiplyScalar(along).addScaledVector(this.pole, radius).normalize();
    this.plane.crossVectors(this.ray, this.pole).normalize();
    this.rotation.setFromRotationMatrix(this.matrix.makeBasis(this.plane, this.direction,
      this.cross.crossVectors(this.plane, this.direction))).multiply(this.upperFrame);
    this.upper.parent!.getWorldQuaternion(this.inverse).invert();
    this.upper.quaternion.multiplyQuaternions(this.inverse, this.rotation).normalize();
    const flex = Math.acos((d * d - a * a - b * b) / (2 * a * b));
    this.joint.quaternion.setFromAxisAngle(this.bendAxis, -flex).multiply(this.straight).normalize();
    this.inverse.copy(this.rotation).multiply(this.joint.quaternion).invert();
    this.tip.quaternion.multiplyQuaternions(this.inverse, rotation).normalize();
  }
}

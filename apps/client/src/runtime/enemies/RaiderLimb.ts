import { MathUtils, Matrix4, Quaternion, Vector3, type Bone } from "three";

/**
 * A knee or elbow flexes on one axis. Fit the upper bone to the whole
 * bend plane, including its roll, before flexing the lower bone. Pointing
 * each bone at its target independently lets the joint bend sideways.
 */
export class RaiderLimb {
  readonly hinge: Vector3;
  private readonly upperLength: number;
  private readonly lowerLength: number;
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
  solveLeg(target: Vector3, rotation: Quaternion, forward: Vector3): void {
    this.upper.getWorldPosition(this.origin);
    this.bendPlane(target);
    if (this.pole.lengthSq() < 1e-6) this.pole.copy(forward).projectOnPlane(this.ray);
    this.pole.normalize();
    if (this.hinge.lengthSq()) {
      const foot = this.direction.copy(this.tipAxis).applyQuaternion(rotation).cross(this.ray).normalize();
      const turn = Math.atan2(this.cross.crossVectors(foot, this.pole).dot(this.ray), foot.dot(this.pole));
      this.pole.copy(foot).applyAxisAngle(this.ray, .26 * Math.tanh(turn / .4));
    }
    this.solve(target, rotation);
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
    const d = MathUtils.clamp(this.origin.distanceTo(target), Math.abs(a - b) + .0001, a + b - .0001);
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

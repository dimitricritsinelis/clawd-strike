import { MathUtils, Quaternion, Vector3, type Object3D } from "three";
import type { Ak47Motion } from "./Ak47Motion";

const Y = new Vector3(0, 1, 0);
const DEG = Math.PI / 180;

// Enter the last six degrees gently. A hard stop leaves a corner in the
// path even when the sampled wrist position and velocity are continuous.
function limit(angle: number, min: number, max: number) {
  const width = 6 * DEG;
  const start = MathUtils.clamp(angle, min * DEG + width, max * DEG - width);
  return angle === start ? angle : start + width * Math.tanh((angle - start) / width);
}

/**
 * A magazine or grip dictates both the position and orientation of the hand.
 * Moving the whole armature there also moves the shoulder by up to 44 cm.
 * Fit the elbow to a relaxed shoulder, then allow the clavicle to yield
 * where a fixed shoulder would force the wrist past its range.
 */
export class ViewModelArm {
  private readonly shoulder: Vector3;
  private readonly pole: Vector3;
  private readonly rig: Object3D;
  private readonly arm: Object3D;
  private readonly hand: Object3D;
  private readonly elbow: Object3D;
  private readonly upper: Object3D;
  private readonly chain: Object3D[];
  private readonly upperLength: number;
  private readonly lowerLength: number;
  private readonly bends;
  private readonly samples;
  private applied = false;
  private readonly start = new Vector3();
  private readonly base = new Vector3();
  private readonly socket = new Vector3();
  private readonly goal = new Vector3();
  private readonly ray = new Vector3();
  private readonly direction = new Vector3();
  private readonly temp = new Vector3();
  private readonly armTurn = new Quaternion();
  private readonly upperTurn = new Quaternion();
  private readonly handTurn = new Quaternion();
  private readonly rotation = new Quaternion();
  private readonly inverse = new Quaternion();
  private readonly delta = new Quaternion();

  constructor(root: Object3D, private readonly support: boolean) {
    // Camera-relative in the exported axes (+X forward, +Z right). Poles
    // point from the elbow toward the reach line, keeping the cuffs apart.
    this.shoulder = support ? new Vector3(-.347, -.336, -.256) : new Vector3(-.58, -.074, .155);
    this.pole = support ? new Vector3(.49, .37, 1) : new Vector3(.90, .96, .12);
    this.hand = root.getObjectByName(support ? "SupportHand" : "GripHand")!;
    this.elbow = this.hand.parent!.parent!;
    this.upper = this.elbow.parent!.parent!;
    this.arm = this.upper.parent!;
    this.rig = this.arm.parent!;
    this.chain = [this.elbow.parent!, this.elbow, this.hand.parent!, this.hand];
    this.upperLength = this.elbow.parent!.position.y + this.elbow.position.y;
    this.lowerLength = this.hand.parent!.position.y + this.hand.position.y;
    // Same ring distances as arm_tailoring.py. Share the elbow correction
    // across the sleeve and its topstitch without shifting the fitted cuff.
    this.bends = [225, 243, 252, 261, 270, 288].map((mm, i) => ({
      bone: root.getObjectByName((support ? "L" : "R") + "_sleeve_bend_" + (i + 1))!,
      weight: (306 - mm) / (306 - 211),
    }));
    this.samples = [this.upper, this.elbow, this.hand, ...this.bends.map(b => b.bone)]
      .map(bone => ({ bone, turn: bone.quaternion.clone() }));
    this.start.copy(this.upper.position);
  }

  // AnimationMixer skips identical values, including during pause.
  restore(): void {
    if (!this.applied) return;
    this.applied = false;
    this.upper.position.copy(this.start);
    for (const { bone, turn } of this.samples) bone.quaternion.copy(turn);
  }

  apply(pose: Ak47Motion["armPose"]): void {
    const { upper, elbow, hand, rig, arm, base, goal, socket, ray, direction, temp,
      armTurn, upperTurn, handTurn, rotation, inverse } = this;
    this.start.copy(upper.position);
    for (const { bone, turn } of this.samples) turn.copy(bone.quaternion);
    this.applied = true;

    // Sample only the rigid chain. Updating both full skeletons here would
    // walk the finger and cloth bones twice before the normal render pass.
    base.copy(arm.position).applyQuaternion(rig.quaternion).add(rig.position);
    armTurn.multiplyQuaternions(rig.quaternion, arm.quaternion);
    upperTurn.multiplyQuaternions(armTurn, upper.quaternion);
    goal.copy(upper.position).applyQuaternion(armTurn).add(base);
    handTurn.copy(upperTurn);
    for (const bone of this.chain) {
      goal.add(temp.copy(bone.position).applyQuaternion(handTurn));
      handTurn.multiply(bone.quaternion);
    }
    handTurn.normalize();

    // Brace the shoulder against the stock. Actual trigger impulses and
    // gait drive elbow flexion while the two grips stay in rifle space.
    socket.copy(this.shoulder);
    socket.x += pose.z + socket.y * pose.pitch;
    socket.y -= pose.y + socket.x * pose.pitch;
    socket.z += socket.x * pose.yaw - pose.x;
    const a = this.upperLength, b = this.lowerLength;
    const reach = ray.subVectors(goal, socket).length();
    ray.normalize();
    const d = Math.max(Math.abs(a - b) + .001, reach < a + b - .02 ? reach
      : a + b - .02 + .016 * Math.tanh((reach - a - b + .02) / .016));
    const along = (d * d + b * b - a * a) / (2 * d * b);
    direction.copy(this.pole).projectOnPlane(ray);
    direction.multiplyScalar(Math.sqrt((1 - along * along) / (direction.lengthSq() + .02)))
      .addScaledVector(ray, along).normalize();

    // Remove axial twist at the wrist. Its rotation vector now consists
    // only of flexion (X) and signed radial/ulnar deviation (Z).
    direction.applyQuaternion(inverse.copy(handTurn).invert());
    rotation.setFromUnitVectors(direction, Y);
    direction.set(rotation.x, 0, rotation.z).setLength(2 * Math.acos(Math.min(1, rotation.w)));
    direction.x = limit(direction.x, -40, 40);
    direction.z = this.support ? limit(direction.z, -30, 20) : limit(direction.z, -20, 30);
    const bend = direction.length();
    hand.quaternion.setFromAxisAngle(direction.normalize(), bend);
    handTurn.multiply(inverse.copy(hand.quaternion).invert());

    // Reconstruct backward from the exact hand frame. Keep the authored
    // axial roll of the forearm and swing the upper arm about the elbow.
    direction.copy(Y).applyQuaternion(handTurn);
    goal.addScaledVector(direction, -b);
    ray.subVectors(goal, socket).normalize();
    const flex = Math.acos(MathUtils.clamp(ray.dot(direction), -1, 1));
    if (flex > 130 * DEG) ray.applyAxisAngle(temp.crossVectors(direction, ray).normalize(), 130 * DEG - flex);
    upper.position.copy(goal).addScaledVector(ray, -a).sub(base).applyQuaternion(armTurn.invert());
    rotation.setFromUnitVectors(temp.copy(Y).applyQuaternion(upperTurn), ray);
    upperTurn.premultiply(rotation);
    upper.quaternion.multiplyQuaternions(armTurn, upperTurn).normalize();
    this.delta.copy(elbow.quaternion).invert();
    elbow.quaternion.copy(upperTurn).multiply(elbow.parent!.quaternion).invert()
      .multiply(handTurn).multiply(inverse.copy(hand.parent!.quaternion).invert()).normalize();
    this.delta.premultiply(elbow.quaternion);
    for (const { bone, weight } of this.bends) bone.quaternion.premultiply(rotation.identity().slerp(this.delta, weight));
  }
}

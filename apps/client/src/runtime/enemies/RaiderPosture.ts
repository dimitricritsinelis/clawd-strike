import { Bone, MathUtils, Quaternion, Vector3, type Object3D } from "three";

/** Angles are relative to the controller, in radians, positive left and up. */
export type RaiderPose = {
  engaged: boolean;
  distance: number;
  aimPitch: number;
  aimYaw: number;
};

const UP = new Vector3(0, 1, 0);
const IDENTITY = new Quaternion();
const { clamp } = MathUtils;

// Fast barrel impulse, followed by slower shoulder absorption. Evaluate both
// from the shot clock so their peaks don't depend on the render rate.
function impulse(age: number, peak: number): number {
  const t = age / peak;
  return t * Math.exp(1 - t);
}

/** The rifle and both wrists reference the same rest frame. The clavicles
 * absorb the stock movement and the elbows can change angle independently. */
export class RaiderPosture {
  readonly bones: Bone[] = [];
  private readonly barrel: Object3D | undefined;
  private readonly pack: Bone | undefined;
  private readonly mounts: { node: Object3D; position: Vector3; rotation: Quaternion }[] = [];
  private readonly arms: {
    shoulder: Bone; upper: Bone; elbow: Bone; hand: Bone; side: number;
    position: Vector3; rotation: Quaternion;
  }[] = [];
  private readonly pivot = new Vector3();
  private readonly offset = new Vector3();
  private readonly aim = new Vector3();
  private readonly direction = new Vector3();
  private readonly lateral = new Vector3();
  private readonly rotation = new Quaternion();
  private readonly inverse = new Quaternion();
  private readonly correction = new Quaternion();
  private readonly weaponTurn = new Quaternion();
  private readonly wrist = new Vector3();
  private readonly pole = new Vector3();
  private readonly desiredElbow = new Vector3();
  private ready = 1;
  private yaw = 0;
  private pitch = 0;
  private inverseRange = 0;
  private previousYaw: number | undefined;
  private turnRate = 0;
  private breath = 0;
  private packLag = 0;

  constructor(model: Object3D, private readonly chest: Bone, private readonly head: Bone | null) {
    this.barrel = model.getObjectByName("MuzzleSocket");
    this.pack = model.getObjectByName("Pack") as Bone | undefined;
    if (this.pack) this.bones.push(this.pack);
    if (!this.barrel) return;
    for (const node of [this.barrel, model.getObjectByName("Raider_Rifle")]) {
      if (node) this.mounts.push({ node, position: node.position.clone(), rotation: node.quaternion.clone() });
    }
    this.chest.getWorldQuaternion(this.inverse).invert();
    for (const side of [-1, 1]) {
      const hand = model.getObjectByName(side === 1 ? "Hand_L" : "Hand_R");
      const elbow = hand?.parent, upper = elbow?.parent, shoulder = upper?.parent;
      if (!(hand instanceof Bone && elbow instanceof Bone && upper instanceof Bone && shoulder instanceof Bone)) continue;
      this.bones.push(shoulder, upper, elbow, hand);
      this.arms.push({
        shoulder, upper, elbow, hand, side,
        position: this.chest.worldToLocal(hand.getWorldPosition(new Vector3())),
        rotation: hand.getWorldQuaternion(new Quaternion()).premultiply(this.inverse),
      });
    }
  }

  private restoreWeapon(): void {
    for (const { node, position, rotation } of this.mounts) {
      node.position.copy(position);
      node.quaternion.copy(rotation);
    }
  }

  reset(): void {
    this.ready = 1;
    this.yaw = this.pitch = this.inverseRange = this.turnRate = this.packLag = 0;
    this.previousYaw = undefined;
    this.restoreWeapon();
  }

  apply(pose: RaiderPose | undefined, position: Vector3, heading: number, dt: number, run: number, brake: number,
    shotAge: number, brace: number): void {
    if (!this.barrel) return;
    this.restoreWeapon();
    if (!pose && shotAge >= .6) return;
    if (this.previousYaw === undefined) {
      // Offset each spawn's breathing without using the simulation RNG.
      this.breath = position.x * 1.37 + position.z * .83;
    }
    const turn = heading - (this.previousYaw ?? heading);
    this.previousYaw = heading;
    const rate = clamp(Math.atan2(Math.sin(turn), Math.cos(turn)) / dt, -3, 3);
    this.turnRate += (rate - this.turnRate) * (1 - Math.exp(-dt * 13));
    this.packLag += (this.turnRate - this.packLag) * (1 - Math.exp(-dt * 7));
    this.breath += dt * (1.84 + run * .94);
    const inhale = Math.sin(this.breath) * (1 - .65 * run);
    const kick = shotAge < .6 ? impulse(shotAge, .032) : 0;
    const absorb = shotAge < .6 ? impulse(shotAge, .055) : 0;

    // Sight determines the ready pose. An ammo timer never releases a grip.
    const tracking = pose?.engaged;
    const response = pose ? 1 - Math.exp(-dt * (tracking ? 24 : 7)) : 0;
    this.ready += (Number(!!tracking) - this.ready) * response;
    this.yaw += ((tracking ? clamp(pose.aimYaw, -.49, .49) : 0) - this.yaw) * response;
    this.pitch += ((tracking ? clamp(pose.aimPitch, -.36, .35) : 0) - this.pitch) * response;
    this.inverseRange += ((tracking ? 1 / Math.max(1.8, pose.distance) : 0) - this.inverseRange) * response;

    const yaw = heading + this.yaw;
    this.direction.set(-Math.sin(yaw), 0, -Math.cos(yaw));
    this.lateral.set(Math.cos(yaw), 0, -Math.sin(yaw));
    this.chest.getWorldPosition(this.pivot);
    // Rotate about the chest, not the root. Solve for the point on the
    // barrel ray whose radius matches the target's distance to the chest.
    this.barrel.getWorldPosition(this.offset).sub(this.pivot);
    this.barrel.getWorldQuaternion(this.rotation);
    this.aim.set(1, 0, 0).applyQuaternion(this.rotation);
    const along = this.aim.dot(this.offset);
    const range = 1 / Math.max(.001, this.inverseRange);
    this.direction.multiplyScalar(range);
    this.direction.y = range * Math.tan(this.pitch) + 1.5;
    this.direction.add(position).sub(this.pivot);
    const ray = Math.sqrt(this.direction.lengthSq() - this.offset.lengthSq() + along * along) - along;
    this.offset.addScaledVector(this.aim, ray).normalize();
    this.correction.setFromUnitVectors(this.offset, this.direction.normalize());
    this.correction.slerp(IDENTITY, pose ? 1 - .98 * this.ready : 1);
    // Walk at low ready. Tuck the stock closer and lower the muzzle
    // further when running, releasing the carry as sight is acquired.
    const carry = (1 - this.ready) * (.2 + .28 * run);
    // Let the shoulders finish the turn. Keep the chest and head upright
    // when the arms lower the muzzle into a running carry.
    this.weaponTurn.identity().slerp(this.correction, .23);
    this.correction.slerp(IDENTITY, .23);
    this.correction.premultiply(this.rotation.setFromAxisAngle(this.lateral,
      -.46 * carry - .034 * brake + .011 * absorb + .007 * inhale));
    this.correction.premultiply(this.rotation.setFromAxisAngle(UP, -.021 * this.turnRate));
    this.rotateWorld(this.chest, this.correction);
    if (this.head) {
      this.correction.setFromAxisAngle(this.lateral, .38 * carry + .026 * brake - .009 * absorb - .005 * inhale);
      this.correction.premultiply(this.rotation.setFromAxisAngle(UP, .033 * this.turnRate));
      this.rotateWorld(this.head, this.correction);
    }
    if (this.pack) {
      this.correction.setFromAxisAngle(this.lateral, .25 * carry + .052 * brake - .014 * absorb);
      this.correction.premultiply(this.rotation.setFromAxisAngle(UP, -.029 * this.packLag));
      this.rotateWorld(this.pack, this.correction);
    }

    // Express the independent aim and recoil in chest space. Apply that
    // same transform to both gun nodes and the two fixed grip targets.
    this.weaponTurn.premultiply(this.rotation.setFromAxisAngle(UP, .021 * this.turnRate));
    this.weaponTurn.premultiply(this.rotation.setFromAxisAngle(this.lateral,
      -.54 * carry + .037 * kick - .011 * absorb - .005 * inhale));
    this.chest.getWorldQuaternion(this.rotation);
    this.inverse.copy(this.rotation).invert();
    this.weaponTurn.premultiply(this.inverse).multiply(this.rotation);
    const tuck = .032 * run * (1 - this.ready) + .012 * brace;
    this.offset.copy(this.direction).multiplyScalar(-.018 * kick - tuck).applyQuaternion(this.inverse);
    for (const { node, position: rest, rotation } of this.mounts) {
      node.position.copy(rest).applyQuaternion(this.weaponTurn).add(this.offset);
      node.quaternion.multiplyQuaternions(this.weaponTurn, rotation);
    }
    for (const arm of this.arms) {
      this.wrist.copy(arm.position).applyQuaternion(this.weaponTurn).add(this.offset).applyMatrix4(this.chest.matrixWorld);
      this.correction.setFromAxisAngle(this.lateral, arm.side * (.018 * inhale - .042 * absorb));
      this.rotateWorld(arm.shoulder, this.correction);
      this.solveArm(arm.upper, arm.elbow, arm.hand, arm.side * (.10 * run + .055 * absorb + .045 * brake + .07 * brace));
      arm.elbow.getWorldQuaternion(this.inverse).invert();
      arm.hand.quaternion.copy(this.inverse).multiply(this.chest.getWorldQuaternion(this.rotation))
        .multiply(this.weaponTurn).multiply(arm.rotation).normalize();
    }
  }

  private rotateWorld(bone: Bone, delta: Quaternion): void {
    bone.getWorldQuaternion(this.rotation);
    bone.parent!.getWorldQuaternion(this.inverse).invert();
    bone.quaternion.copy(this.inverse).multiply(delta).multiply(this.rotation).normalize();
    bone.updateWorldMatrix(false, true);
  }

  private solveArm(upper: Bone, elbow: Bone, hand: Bone, swivel: number): void {
    upper.getWorldPosition(this.pivot);
    elbow.getWorldPosition(this.pole).sub(this.pivot);
    this.direction.subVectors(this.wrist, this.pivot);
    const a = this.pole.length(), b = hand.position.length();
    const length = clamp(this.direction.length(), Math.abs(a - b) + .0001, a + b - .0001);
    this.direction.normalize();
    const along = (a * a - b * b + length * length) / (2 * length);
    this.aim.copy(this.pole).addScaledVector(this.direction, -this.direction.dot(this.pole)).normalize()
      .applyAxisAngle(this.direction, swivel);
    this.desiredElbow.copy(this.direction).multiplyScalar(along)
      .addScaledVector(this.aim, Math.sqrt(Math.max(0, a * a - along * along)));
    this.correction.setFromUnitVectors(this.pole.normalize(), this.desiredElbow.normalize());
    this.rotateWorld(upper, this.correction);
    elbow.getWorldPosition(this.pivot);
    hand.getWorldPosition(this.aim).sub(this.pivot).normalize();
    this.direction.subVectors(this.wrist, this.pivot).normalize();
    this.correction.setFromUnitVectors(this.aim, this.direction);
    this.rotateWorld(elbow, this.correction);
  }
}

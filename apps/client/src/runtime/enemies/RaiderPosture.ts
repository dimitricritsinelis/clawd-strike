import { Bone, MathUtils, Quaternion, Vector3, type Object3D } from "three";
import { RaiderLimb } from "./RaiderLimb";

/** Angles are relative to the controller, in radians, positive left and up. */
export type RaiderPose = {
  engaged: boolean;
  distance: number;
  aimPitch: number;
  aimYaw: number;
  /** Committed world-space destination during the defensive hesitation only. */
  dashTarget?: { x: number; z: number } | null;
  /** Progress through an assault radio call, on the same clock as its marker. */
  radioPhase?: number;
};

const UP = new Vector3(0, 1, 0);
const IDENTITY = new Quaternion();
// Head-local fit on the installed rig. The curled fingertips meet the hood
// above the left ear, even as the caller turns or loses sight.
const RADIO_WRIST = new Vector3(.144, -.014, -.252);
const RADIO_ROTATION = new Quaternion(.175, -.22, .236, .925).normalize();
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
    shoulder: Bone; limb: RaiderLimb; side: number;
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
  private ready = 1;
  private yaw = 0;
  private pitch = 0;
  private inverseRange = 0;
  private breath: number | undefined;
  private waistTurn = 0;
  private counterTurn = 0;
  private absorbStep = 0;
  private lean = 0;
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
        shoulder, limb: new RaiderLimb(upper, elbow, hand), side,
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
    this.yaw = this.pitch = this.inverseRange = this.packLag = 0;
    this.breath = undefined;
    this.waistTurn = this.counterTurn = this.absorbStep = this.lean = 0;
    this.restoreWeapon();
  }

  /** Distribute the hip turn up the spine. The authored spine cancels
   * all hip rotation, so restore part of it and counterbalance the load.
   * Keep the rib cage free to track the target from its new position. */
  balance(spine: Bone, forward: Vector3, right: Vector3, hipTurn: number, hips: Vector3,
    shift: Vector3, lean: number, dt: number): void {
    this.waistTurn += (hipTurn - this.waistTurn) * (1 - Math.exp(-dt * 14));
    this.counterTurn = clamp((this.waistTurn - hipTurn) * .82, -.062, .062);
    this.absorbStep = clamp((1.01 - hips.y) * 1.1, -.025, .048);
    this.lean = clamp(lean, -.115, .115);
    const bank = clamp(-1.05 * hips.dot(right), -.08, .08);
    const pitch = clamp(4.5 * shift.dot(forward) + .48 * this.absorbStep, -.13, .12);
    this.correction.setFromAxisAngle(UP, .33 * this.waistTurn)
      .premultiply(this.rotation.setFromAxisAngle(forward, bank))
      .premultiply(this.rotation.setFromAxisAngle(right, pitch));
    spine.getWorldQuaternion(this.rotation);
    this.inverse.copy(this.rotation).invert();
    this.correction.premultiply(this.inverse).multiply(this.rotation);
    // The chest follows the sustained lean, but absorbs the alternating
    // hip roll so the sights stay steady over the passing foot.
    this.direction.copy(forward).applyQuaternion(this.inverse);
    spine.quaternion.multiply(this.rotation.setFromAxisAngle(this.direction, this.lean)).multiply(this.correction);
    this.chest.quaternion.premultiply(this.correction.invert());
    spine.updateWorldMatrix(false, true);
  }

  apply(pose: RaiderPose | undefined, position: Vector3, heading: number, dt: number, run: number, brake: number,
    shotAge: number, brace: number, turnRate: number, moving: number): void {
    if (!this.barrel) return;
    this.restoreWeapon();
    if (!pose && shotAge >= .6) return;
    if (this.breath === undefined) {
      // Offset each spawn's breathing without using the simulation RNG.
      this.breath = position.x * 1.37 + position.z * .83;
    }
    turnRate = clamp(turnRate, -3, 3);
    this.packLag += (turnRate - this.packLag) * (1 - Math.exp(-dt * 7));
    this.breath += dt * (1.84 + run * .94);
    const inhale = Math.sin(this.breath) * (1 - .65 * run);
    const kick = shotAge < .6 ? impulse(shotAge, .032) : 0;
    const absorb = shotAge < .6 ? impulse(shotAge, .055) : 0;

    // Lower the muzzle slightly while the support hand signals. Ease back
    // to a full grip by the time the caller can resume firing.
    const phase = pose?.radioPhase ?? 0;
    const radio = MathUtils.smoothstep(Math.min(phase / .28, (1 - phase) / .25), 0, 1);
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
    const walk = (1 - this.ready) * (moving - run);
    const carry = (1 - this.ready) * (.2 + .28 * run) + .062 * walk + .16 * radio;
    // Let the shoulders finish the turn. Keep the chest and head upright
    // when the arms lower the muzzle into a running carry.
    // On the move let the arms carry the rifle across the chest. Keep
    // the gaze up, and seat the stock again as the sights come up.
    const jog = (1 - this.ready) * run;
    const shoulderTurn = this.counterTurn * (1 + .6 * jog) - .021 * turnRate + .065 * jog;
    const shoulderPitch = -.46 * carry + .085 * jog + .10 * walk + this.absorbStep;
    this.weaponTurn.identity().slerp(this.correction, .23);
    this.correction.slerp(IDENTITY, .23);
    this.correction.premultiply(this.rotation.setFromAxisAngle(this.lateral,
      shoulderPitch - .034 * brake + .011 * absorb + .007 * inhale));
    this.correction.premultiply(this.rotation.setFromAxisAngle(UP, shoulderTurn));
    this.rotateWorld(this.chest, this.correction);
    if (this.head) {
      this.correction.setFromAxisAngle(this.lateral,
        -.8 * shoulderPitch + .026 * brake - .009 * absorb - .005 * inhale);
      this.correction.premultiply(this.rotation.setFromAxisAngle(UP, .012 * turnRate - shoulderTurn));
      this.correction.premultiply(this.rotation.setFromAxisAngle(this.direction, -.68 * this.lean));
      this.rotateWorld(this.head, this.correction);
    }
    if (this.pack) {
      this.correction.setFromAxisAngle(this.lateral, .25 * carry + .052 * brake - .014 * absorb);
      this.correction.premultiply(this.rotation.setFromAxisAngle(UP, -.029 * this.packLag));
      this.rotateWorld(this.pack, this.correction);
    }

    // Express the independent aim and recoil in chest space. Apply that
    // same transform to both gun nodes and the two fixed grip targets.
    this.weaponTurn.premultiply(this.rotation.setFromAxisAngle(UP,
      -shoulderTurn + jog * (.17 + .55 * this.counterTurn) + .13 * walk));
    this.weaponTurn.premultiply(this.rotation.setFromAxisAngle(this.lateral,
      -carry - shoulderPitch + .037 * kick - .011 * absorb - .005 * inhale));
    this.chest.getWorldQuaternion(this.rotation);
    this.inverse.copy(this.rotation).invert();
    this.weaponTurn.premultiply(this.inverse).multiply(this.rotation);
    const tuck = .032 * jog + .012 * brace;
    this.offset.copy(this.direction).multiplyScalar(-.018 * kick - tuck)
      .addScaledVector(UP, -.055 * jog - .067 * walk).applyQuaternion(this.inverse);
    for (const { node, position: rest, rotation } of this.mounts) {
      node.position.copy(rest).applyQuaternion(this.weaponTurn).add(this.offset);
      node.quaternion.multiplyQuaternions(this.weaponTurn, rotation);
    }
    for (const arm of this.arms) {
      this.wrist.copy(arm.position).applyQuaternion(this.weaponTurn).add(this.offset).applyMatrix4(this.chest.matrixWorld);
      this.correction.setFromAxisAngle(this.lateral, arm.side * (.018 * inhale - .042 * absorb));
      this.rotateWorld(arm.shoulder, this.correction);
      this.chest.getWorldQuaternion(this.rotation).multiply(this.weaponTurn).multiply(arm.rotation);
      let swivel = arm.side * (.10 * run + .055 * absorb + .045 * brake + .07 * brace);
      if (radio && arm.side === 1 && this.head) {
        // Clear the handguard before lifting. Carry the elbow out on the
        // existing hinge and blend the same path in reverse on return.
        const arc = 4 * radio * (1 - radio);
        this.wrist.lerp(this.aim.copy(RADIO_WRIST).applyMatrix4(this.head.matrixWorld), radio)
          .addScaledVector(this.lateral, -.165 * arc).addScaledVector(UP, -.044 * arc);
        this.rotation.slerp(this.head.getWorldQuaternion(this.correction).multiply(RADIO_ROTATION), radio);
        swivel += .59 * radio;
      }
      arm.limb.solveArm(this.wrist, this.rotation, swivel);
    }
  }

  private rotateWorld(bone: Bone, delta: Quaternion): void {
    bone.getWorldQuaternion(this.rotation);
    bone.parent!.getWorldQuaternion(this.inverse).invert();
    bone.quaternion.copy(this.inverse).multiply(delta).multiply(this.rotation).normalize();
    bone.updateWorldMatrix(false, true);
  }
}

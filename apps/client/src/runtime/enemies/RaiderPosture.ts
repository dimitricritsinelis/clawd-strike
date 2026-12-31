import { Bone, Euler, MathUtils, Quaternion, Vector3, type Object3D } from "three";
import { RaiderLimb } from "./RaiderLimb";
import { hashString32 } from "../utils/Rng";
import type { SquadId } from "../combat/CombatKit";
import { ENEMY_EYE_HEIGHT_M, RAIDER_CROUCH_DROP_M } from "./enemyDimensions";

/** Angles are relative to the controller, in radians, positive left and up. */
export type RaiderPose = {
  engaged: boolean;
  distance: number;
  aimPitch: number;
  aimYaw: number;
  /** Physical stance, shared with collision and the gun origin. */
  crouch?: number | undefined;
  /** Takeoff to landing from the controller's actual vertical velocity. */
  jump?: number;
  /** Committed world-space destination during the defensive hesitation only. */
  dashTarget?: { x: number; z: number } | null;
  /** Progress through an assault radio call, on the same clock as its marker. */
  radioPhase?: number;
  /** Normalized controller timer, absent when the magazine is ready. */
  reloadPhase?: number | undefined;
};

const UP = new Vector3(0, 1, 0);
const IDENTITY = new Quaternion();
// Head-local fit on the installed rig. The curled fingertips meet the hood
// above the left ear, even as the caller turns or loses sight.
const RADIO_WRIST = new Vector3(.144, -.014, -.252);
const RADIO_ROTATION = new Quaternion(.175, -.22, .236, .925).normalize();
const { clamp, smoothstep } = MathUtils;

// Fast barrel impulse, followed by slower shoulder absorption. Evaluate both
// from the shot clock so their peaks don't depend on the render rate.
function impulse(age: number, peak: number): number {
  const t = age / peak;
  return t * Math.exp(1 - t);
}

/** The rifle and both wrists reference the same rest frame. The clavicles
 * absorb the stock movement and the elbows can change angle independently. */
export class RaiderPosture {
  squad: SquadId = "raiders";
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
  private readonly cant = new Euler();
  private readonly wrist = new Vector3();
  private reload = 0;
  private reach = 0;
  private draw = 0;
  private pocket = 0;
  private release = 0;
  private seat = 0;
  private radio = 0;
  private ready = 1;
  private yaw = 0;
  private pitch = 0;
  private inverseRange = 0;
  private breath: number | undefined;
  private waistTurn = 0;
  private counterTurn = 0;
  private armSwing = 0;
  private gripSwing = 0;
  private sprint = 0;
  private absorbStep = 0;
  private lean = 0;
  private drivePitch = 0;
  private packLag = 0;
  private packPitch = 0;
  private packRoll = 0;
  private packLoad = 0;
  private strapPull = 0;
  private carryBias = 0;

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

  // A call takes the glove away from the magazine. Never carry a spare
  // to the ear or attach one to a hand still approaching the rifle.
  get magazineDraw(): number { return this.reach >= .999 && !this.radio ? this.draw : 0; }

  private restoreWeapon(): void {
    for (const { node, position, rotation } of this.mounts) {
      node.position.copy(position);
      node.quaternion.copy(rotation);
    }
  }

  reset(callsign?: string): void {
    this.carryBias = callsign ? hashString32(callsign) / 0x80000000 - 1 : 0;
    this.ready = 1;
    this.reload = this.reach = this.draw = this.release = this.pocket = this.seat = this.radio = 0;
    this.yaw = this.pitch = this.inverseRange = this.packLag = this.packPitch = 0;
    this.breath = undefined;
    this.packRoll = this.packLoad = this.strapPull = 0;
    this.waistTurn = this.counterTurn = this.armSwing = this.absorbStep = this.lean = 0;
    this.gripSwing = this.sprint = this.drivePitch = 0;
    this.restoreWeapon();
  }

  /** Distribute the hip turn up the spine. The authored spine cancels
   * all hip rotation, so restore part of it and counterbalance the load.
   * Keep the rib cage free to track the target from its new position. */
  balance(spine: Bone, forward: Vector3, right: Vector3, hipTurn: number, hips: Vector3,
    shift: Vector3, lean: number, drivePitch: number, dt: number, sprint: number): void {
    this.sprint = sprint;
    this.waistTurn += (hipTurn - this.waistTurn) * (1 - Math.exp(-dt * 14));
    // A pair of 33 ms followers. Integrate the mean input over the frame
    // so even a 30 Hz update retains the delay between elbow and grip.
    const shoulder = this.counterTurn, elbow = this.armSwing;
    const follow = 1 - Math.exp(-dt * 30);
    this.counterTurn = clamp((this.waistTurn - hipTurn) * .82, -.062, .062);
    this.armSwing += (.5 * (shoulder + this.counterTurn) - this.armSwing) * follow;
    this.gripSwing += (.5 * (elbow + this.armSwing) - this.gripSwing) * follow;
    this.absorbStep = clamp((1.01 - hips.y) * 1.1, -.025, .048);
    this.lean = clamp(lean, -.155, .155);
    this.drivePitch = drivePitch;
    const bank = clamp(-1.05 * hips.dot(right), -.08, .08);
    const pitch = clamp(4.5 * shift.dot(forward) + .48 * this.absorbStep - .105 * sprint, -.18, .12);
    this.correction.setFromAxisAngle(UP, .33 * this.waistTurn)
      .premultiply(this.rotation.setFromAxisAngle(forward, bank))
      .premultiply(this.rotation.setFromAxisAngle(right, pitch));
    spine.getWorldQuaternion(this.rotation);
    this.inverse.copy(this.rotation).invert();
    this.correction.premultiply(this.inverse).multiply(this.rotation);
    // The chest follows the sustained lean, but absorbs the alternating
    // hip roll so the sights stay steady over the passing foot.
    this.direction.copy(forward).applyQuaternion(this.inverse);
    spine.quaternion.multiply(this.rotation.setFromAxisAngle(this.direction, this.lean));
    this.direction.copy(right).applyQuaternion(this.inverse);
    spine.quaternion.multiply(this.rotation.setFromAxisAngle(this.direction, drivePitch)).multiply(this.correction);
    this.chest.quaternion.premultiply(this.correction.invert());
    spine.updateWorldMatrix(false, true);
  }

  apply(pose: RaiderPose | undefined, position: Vector3, heading: number, dt: number, run: number, brake: number,
    shotAge: number, brace: number, turnRate: number, moving: number, twist: number): void {
    if (!this.barrel) return;
    this.restoreWeapon();
    if (!pose && shotAge >= .6 && twist === 0 && this.strapPull === 0 && !this.reload && !this.reach && !this.radio) return;
    if (this.breath === undefined) {
      // Offset each spawn's breathing without using the simulation RNG.
      this.breath = position.x * 1.37 + position.z * .83;
    }
    const regular = this.squad === "british", scout = this.squad === "brazilian";
    // The struck shoulder recoils first. The sling and loaded pack
    // stretch, then tug back through centre after the muscle response.
    this.strapPull += (twist - this.strapPull) * (1 - Math.exp(-dt * (regular ? 17 : scout ? 10 : 13)));
    if (!twist && Math.abs(this.strapPull) < .0001) this.strapPull = 0;
    const stretch = this.strapPull - twist;
    turnRate = clamp(turnRate, -3, 3);
    this.packLag += (turnRate - this.packLag) * (1 - Math.exp(-dt * (regular ? 12 : scout ? 5 : 7)));
    this.breath += dt * (1.84 + run * .94);
    const inhale = Math.sin(this.breath) * (1 - .65 * run);
    const kick = shotAge < .6 ? impulse(shotAge, .032) : 0;
    const absorb = shotAge < .6 ? impulse(shotAge, .055) : 0;

    // Lower the muzzle slightly while the support hand signals. Ease back
    // to a full grip by the time the caller can resume firing.
    const phase = pose?.radioPhase ?? 0;
    const call = smoothstep(Math.min(phase / .28, (1 - phase) / .25), 0, 1);
    const radioRate = (call === 0 || call === 1 ? 3.2 : 5.4) * dt;
    this.radio += clamp(call - this.radio, -radioRate, radioRate);
    const radio = this.radio;
    // Sample the existing reload clock. The rate limit only intervenes on
    // a cut, an interrupted action or a rig entering view mid-gesture.
    const progress = pose?.reloadPhase ?? 1;
    if (pose?.reloadPhase !== undefined || this.reload || this.reach || this.draw || this.pocket || this.seat) {
      const rate = (pose?.reloadPhase === undefined ? 3.8 : 5.4) * dt;
      const tuck = smoothstep(progress, .025, .205) * (1 - smoothstep(progress, .72, .965));
      const reach = smoothstep(progress, .105, .29) * (1 - smoothstep(progress, .69, .885));
      const draw = smoothstep(progress, .31, .49) * (1 - smoothstep(progress, .51, .65));
      this.reload += clamp(tuck * (1 - radio) - this.reload, -rate, rate);
      this.reach += clamp(reach - this.reach, -rate, rate);
      this.draw += clamp(draw - this.draw, -7 * dt, 7 * dt);
      // Keep the outward flick on withdrawal only. Let it ease off on
      // interruption without replaying it when a new reload starts.
      const release = progress < .49 ? smoothstep(draw, .19, .52) * (1 - smoothstep(draw, .52, .91)) : 0;
      this.release += clamp(release - this.release, -20 * dt, 24 * dt);
      const pocket = smoothstep(progress, .411, .463) * (1 - smoothstep(progress, .463, .52));
      const speed = (pocket ? 18 : 6) * dt;
      this.pocket += clamp(pocket - this.pocket, -speed, speed);
      const press = smoothstep(progress, .602, .655) * (1 - smoothstep(progress, .655, .733));
      this.seat += clamp(press - this.seat, -18 * dt, 18 * dt);
    }
    const reload = this.reload, pull = this.draw * reload, seat = this.seat * reload;
    const tracking = pose?.engaged;
    const response = pose ? 1 - Math.exp(-dt * (tracking ? 24 : 7)) : 0;
    // The collar starts to seat the stock, then the elbows guide the fore-end
    // through its arc. Both wrists always move with the rifle. Reverse along
    // the same curve if sight breaks rather than restarting the lift.
    if (pose) this.ready = clamp(this.ready + dt * (tracking ? 5 : -3.2), 0, 1);
    const shoulder = MathUtils.smoothstep(this.ready, 0, .73);
    const elbow = MathUtils.smoothstep(this.ready, .09, .85);
    // The regular brings the stock up early. The scout swings from
    // a lower carry. Both curves end with zero speed on the same frame.
    const grip = MathUtils.smoothstep(this.ready, regular ? .065 : .16, 1);
    const lift = shoulder - grip;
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
    this.direction.y = range * Math.tan(this.pitch) + ENEMY_EYE_HEIGHT_M - (pose?.crouch ?? 0) * RAIDER_CROUCH_DROP_M;
    this.direction.add(position).sub(this.pivot);
    const ray = Math.sqrt(this.direction.lengthSq() - this.offset.lengthSq() + along * along) - along;
    this.offset.addScaledVector(this.aim, ray).normalize();
    this.correction.setFromUnitVectors(this.offset, this.direction.normalize());
    this.correction.slerp(IDENTITY, pose ? 1 - .98 * grip : 1);
    // Walk at low ready. Tuck the stock closer and lower the muzzle
    // further when running, releasing the carry as sight is acquired.
    const low = 1 - grip;
    const walk = low * (moving - run);
    // Personal sling length and scanning phase read at patrol distance.
    // Fade out before the stock seats or the support hand goes to the ear.
    const sling = this.carryBias * low * (1 - radio) * (regular ? .043 : scout ? .109 : .083);
    const carry = MathUtils.lerp(low * (regular ? .13 + .20 * run : scout ? .29 + .23 * run : .2 + .28 * run)
      + .062 * walk + .16 * radio + sling, .14, reload);
    // On patrol the elbows lag the shoulder turn. The stock stays near
    // the firing shoulder and settles in as the sights come up.
    const jog = low * run;
    // Let the head check the lane before the sights follow. Shift load
    // between the shoulders while waiting, quieting both motions on aim.
    const idle = low * (1-moving) * (1-radio);
    const look = idle * (regular ? .055 : scout ? .18 : .106)
      * Math.sin(this.breath*.67 + .52*Math.sin(this.breath*1.24) + Math.PI*this.carryBias);
    const load = idle * (regular ? .012 : scout ? .041 : .028) * Math.sin(this.breath*.44);
    const drive = regular ? .55 : scout ? 1.34 : 1;
    const swing = this.gripSwing * (regular ? .60 : scout ? 1.54 : 1.24) * (walk + jog);
    const pivot = low * (turnRate - this.packLag);
    const shoulderTurn = this.counterTurn * (1 + .96 * jog + .74 * walk) - .021 * turnRate + .065 * jog
      + (scout ? .23 : .08) * lift + .33 * look + .075 * reload
      + low * ((drive-1)*this.counterTurn - .036*drive*pivot);
    const roll = (scout ? -.22 : regular ? -.046 : -.10) * lift + load + .132 * twist + .43 * sling
      + low * drive * (.5*this.armSwing - .019*turnRate);
    const shoulderPitch = -.46 * carry + .085 * jog + .10 * walk + this.absorbStep + .105 * lift - .081 * this.sprint * low
      - .056 * reload + .024 * seat + low * ((regular ? -.017 : scout ? .028 : -.070) * jog
      - (regular ? .021 : scout ? .043 : .079)*brake + .015*drive*inhale);
    this.weaponTurn.identity().slerp(this.correction, .23);
    this.correction.slerp(IDENTITY, .23);
    this.correction.premultiply(this.rotation.setFromAxisAngle(this.lateral,
      shoulderPitch - .034 * brake + .011 * absorb + .007 * inhale));
    this.correction.premultiply(this.rotation.setFromAxisAngle(UP, shoulderTurn));
    this.correction.premultiply(this.rotation.setFromAxisAngle(this.direction, roll));
    this.rotateWorld(this.chest, this.correction);
    if (this.head) {
      this.correction.setFromAxisAngle(this.lateral,
        -.8 * shoulderPitch - .82 * this.drivePitch + .026 * brake - .009 * absorb - .005 * inhale
        - (scout ? .127 : regular ? .060 : 0) * grip * (1-radio) - .11 * reload - .056 * pull);
      this.correction.premultiply(this.rotation.setFromAxisAngle(UP, (.012 + .032 * low * drive) * turnRate - shoulderTurn + look));
      this.correction.premultiply(this.rotation.setFromAxisAngle(this.direction, -.68 * this.lean - roll + (scout ? .082 : regular ? .044 : 0)*grip*(1-radio)));
      this.rotateWorld(this.head, this.correction);
    }
    if (this.pack) {
      // Resolve strap tension in two stages. The tightly strapped carrier
      // tracks the shoulders. The lower roll swings past centre on a cut,
      // then settles as the supporting foot takes the weight.
      const compliance = regular ? .34 : scout ? 1.38 : .88;
      const follow = 1 - Math.exp(-dt * (regular ? 18 : scout ? 8 : 11));
      this.packPitch += (shoulderPitch - this.packPitch) * follow;
      this.packLoad += (this.absorbStep + .074*brake - this.packLoad) * follow;
      this.packRoll += (this.lean + roll + this.counterTurn - this.packRoll) * follow;
      this.correction.setFromAxisAngle(this.lateral, .25 * carry + .052 * brake - .014 * absorb
        + compliance * (.59 * (this.packPitch - shoulderPitch)
        + .62 * (this.packLoad - this.absorbStep - .074*brake)));
      this.correction.premultiply(this.rotation.setFromAxisAngle(UP, compliance * (.145 * stretch - .031 * this.packLag)));
      this.correction.premultiply(this.rotation.setFromAxisAngle(this.direction,
        compliance * (.85 * (this.packRoll - this.lean - roll) - .017 * (turnRate - this.packLag))));
      this.rotateWorld(this.pack, this.correction);
    }

    // Express the independent aim and recoil in chest space. Apply that
    // same transform to both gun nodes and the two fixed grip targets.
    this.weaponTurn.premultiply(this.rotation.setFromAxisAngle(this.direction, -roll + swing + .19 * this.strapPull + sling));
    this.weaponTurn.premultiply(this.rotation.setFromAxisAngle(UP,
      -shoulderTurn + .20 * jog + .17 * walk + 1.7 * swing + .45*look - .036*drive*pivot
      + low * (scout ? .14 : regular ? -.055 : 0) + .090 * stretch));
    this.weaponTurn.premultiply(this.rotation.setFromAxisAngle(this.lateral,
      -carry - shoulderPitch + .012*inhale*idle*drive - .035*low*brake*drive + .037 * kick
      - .011 * absorb - .005 * inhale - .158 * Math.abs(this.strapPull)));
    this.chest.getWorldQuaternion(this.rotation);
    this.inverse.copy(this.rotation).invert();
    this.weaponTurn.premultiply(this.inverse).multiply(this.rotation);
    const tuck = .032 * jog + .012 * brace + (regular ? .043 * low : 0) + .03 * lift;
    this.offset.copy(this.direction).multiplyScalar(-.018 * kick - tuck + .28 * swing)
      .addScaledVector(UP, -.055 * jog - .067 * walk).applyQuaternion(this.inverse);
    if (reload && this.arms.length) {
      // Pivot both mounts around the firing wrist. Turn the magazine
      // toward the free hand, with a small upward response as it seats.
      const trigger = this.arms[0]!.position;
      const bore = this.mounts[0]!.rotation;
      this.cant.set((regular ? .40 : scout ? .55 : .48) * reload + .075 * pull - .03 * seat,
        (regular ? .21 : .29) * reload + .04 * pull, -.08 * reload - .055 * pull + .043 * seat, "YZX");
      this.correction.setFromEuler(this.cant).premultiply(bore).multiply(this.rotation.copy(bore).invert());
      this.offset.add(this.aim.copy(trigger).applyQuaternion(this.weaponTurn));
      this.weaponTurn.multiply(this.correction);
      this.offset.sub(this.aim.copy(trigger).applyQuaternion(this.weaponTurn));
      this.offset.x -= .046 * reload;
      this.offset.y += -.064 * reload - .018 * pull + .014 * seat;
      this.offset.z -= .032 * reload;
    }
    for (const { node, position: rest, rotation } of this.mounts) {
      node.position.copy(rest).applyQuaternion(this.weaponTurn).add(this.offset);
      node.quaternion.multiplyQuaternions(this.weaponTurn, rotation);
    }
    // The lead clavicle takes the final planted step, then releases
    // against the sling. Resolve the grips after this compression so
    // the aim line and the frame on which the stock seats stay fixed.
    const compression = (regular ? .043 : scout ? .080 : .12) * brake
      + (scout ? .46 : .18) * (this.packLoad - this.absorbStep);
    for (const arm of this.arms) {
      this.wrist.copy(arm.position).applyQuaternion(this.weaponTurn).add(this.offset).applyMatrix4(this.chest.matrixWorld);
      this.correction.setFromAxisAngle(this.lateral, arm.side * (.018 * inhale - .042 * absorb - .14 * lift - compression));
      const struck = Math.max(0, arm.side * twist);
      if (struck) this.correction.premultiply(this.rotation.setFromAxisAngle(UP, arm.side * .18 * struck));
      this.rotateWorld(arm.shoulder, this.correction);
      this.chest.getWorldQuaternion(this.rotation).multiply(this.weaponTurn).multiply(arm.rotation);
      let swivel = arm.side * (.10 * run + .055 * absorb + .045 * brake + .07 * brace
        + .27 * (elbow - grip) + .56*compression + .27 * struck - (regular ? .23 : scout ? .073 : .13) * low
        + this.armSwing * drive * (walk + jog) + load);
      if (this.reach && arm.side === 1) {
        // Pull straight down for the first 55 mm. Keep that same
        // clearance for the final approach with the fresh magazine.
        const draw = this.draw, arc = 1 - this.reach;
        const drop = draw * (.134 + .24 * (1 - draw) ** 2);
        const sweep = smoothstep(draw, .19, 1);
        // Guide the spent magazine forward and out before the empty
        // hand folds toward the vest. Return on the shorter inside arc.
        this.barrel.updateWorldMatrix(false, false);
        this.aim.set((regular ? -.599 : -.537) - .067 * sweep + .068 * this.release,
          -.355 - drop - .012 * this.release - (.24 + .38 * this.reach * this.reach) * arc + .004 * seat,
          -.111 - .12 * sweep + .021 * this.release - .39 * arc);
        this.wrist.lerp(this.aim.applyMatrix4(this.barrel.matrixWorld), this.reach);
        // Meet the heel of the spare at the vest before rolling it upright.
        if (this.pocket) this.wrist.addScaledVector(this.aim.set(regular ? -.048 : -.067, -.012, .044)
          .applyQuaternion(this.chest.getWorldQuaternion(this.correction)), this.pocket * this.reach);
        if (sweep) this.rotation.multiply(this.correction.setFromAxisAngle(UP, -.53 * sweep));
        swivel += .28 * this.reach + .12 * sweep;
      }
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

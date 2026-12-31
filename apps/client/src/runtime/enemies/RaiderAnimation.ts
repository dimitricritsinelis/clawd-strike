import {
  AnimationMixer, Bone, CanvasTexture, MathUtils, Mesh, MeshBasicMaterial, PlaneGeometry, Quaternion, SkinnedMesh, Vector3,
  type AnimationAction, type AnimationClip, type Object3D,
} from "three";
import type { EnemyHitDamage } from "../combat/enemyHitZone";
import type { SquadId } from "../combat/CombatKit";
import type { TraversalSurfaceResolver } from "../sim/TraversalSurfaceResolver";
import type { WorldColliders } from "../sim/collision/WorldColliders";
import { RaiderLimb } from "./RaiderLimb";
import { RaiderFootContact } from "./RaiderFootContact";
import { RaiderFall } from "./RaiderFall";
import { STEP } from "./RaiderRagdoll";
import { RaiderPosture, type RaiderPose } from "./RaiderPosture";
import { RAIDER_CROUCH_DROP_M } from "./enemyDimensions";

const UP = new Vector3(0, 1, 0);
const FOOT_HEIGHT_M = .13;
const WALK_STRIDE_M = 1.35;
const BACKWARD_WALK_STRIDE_M = 1.1;
const RUN_STRIDE_M = 2;
const SPRINT_STRIDE_M = 2.25;
const STRAFE_WALK_STRIDE_M = .72;
const STRAFE_RUN_STRIDE_M = 1.2;
const TRANSFER_S = .12;
const BRAKE_DECELERATION_MPS2 = 14;
const SETTLE_STEP_S = .18;
const SETTLE_STEP_HEIGHT_M = .038;

const DEG = Math.PI / 180;
const HEEL_RISE = 28 * DEG;
const HEEL_RISE_SINE = Math.sin(HEEL_RISE);

// Hit flinch: an additive chest rotation (rig) or root tilt (non-rigged
// fallback), driven by an underdamped spring so it snaps and settles in ~0.1 s.
const FLINCH_OMEGA = 30;
const FLINCH_ZETA = .5;
/** Lean along the bullet's travel direction (the chest pitches away from the shooter). */
export const FLINCH_PITCH_RAD = 6 * DEG;
/** Twist about the vertical axis, turning the chest away from the shooter. */
export const FLINCH_YAW_RAD = 4 * DEG;
export { HEADSHOT_HEAD_SNAP_RAD } from "./RaiderFall";
const FLINCH_MAX = 1.5;

const FLINCH_DAMPED_OMEGA = FLINCH_OMEGA * Math.sqrt(1 - FLINCH_ZETA * FLINCH_ZETA);
/** Time of the first peak after a velocity kick from rest. */
export const FLINCH_PEAK_S = Math.atan2(FLINCH_DAMPED_OMEGA, FLINCH_ZETA * FLINCH_OMEGA) / FLINCH_DAMPED_OMEGA;
// Kick velocity that makes the first peak exactly 1 (full pitch/yaw amplitude).
const FLINCH_KICK_VELOCITY = FLINCH_DAMPED_OMEGA
  / (Math.exp(-FLINCH_ZETA * FLINCH_OMEGA * FLINCH_PEAK_S) * Math.sin(FLINCH_DAMPED_OMEGA * FLINCH_PEAK_S));

/**
 * Normalized flinch amount (1 = full 6 deg lean / 4 deg twist at the first
 * peak). Stepped analytically, so it is exact and stable at any frame rate.
 */
export class FlinchSpring {
  value = 0;
  velocity = 0;

  kick(strength = 1): void {
    this.velocity += strength * FLINCH_KICK_VELOCITY;
  }

  step(deltaSeconds: number): void {
    if (!Number.isFinite(deltaSeconds) || deltaSeconds <= 0) return;
    if (this.value === 0 && this.velocity === 0) return;
    const w = FLINCH_OMEGA;
    const zw = FLINCH_ZETA * w;
    const wd = FLINCH_DAMPED_OMEGA;
    const decay = Math.exp(-zw * deltaSeconds);
    const c = Math.cos(wd * deltaSeconds);
    const s = Math.sin(wd * deltaSeconds);
    const x = this.value;
    const v = this.velocity;
    this.value = decay * (x * c + ((v + zw * x) / wd) * s);
    this.velocity = decay * (v * c - ((zw * v + w * w * x) / wd) * s);
    if (Math.abs(this.value) < 1e-5 && Math.abs(this.velocity) < 1e-3) this.value = this.velocity = 0;
  }

  /** Clamped so rapid follow-up kicks cannot fold the torso. */
  amount(): number {
    return Math.max(-FLINCH_MAX, Math.min(FLINCH_MAX, this.value));
  }

  reset(): void {
    this.value = this.velocity = 0;
  }
}

/**
 * World-space reaction frame for a bullet travelling along (dirX, dirZ) into a
 * character facing `yaw` (forward = (-sin yaw, 0, -cos yaw)). The lean axis
 * is up x dir, so a positive rotation tips the body along the shot, away from
 * the shooter. The twist sign turns the chest away from the shooter; a
 * head-on shot uses the entry point's lateral offset, else `fallbackTwist`.
 * Returns null when the direction has no horizontal component.
 */
export function resolveHitReactionFrame(
  yaw: number, dirX: number, dirZ: number, fallbackTwist: 1 | -1,
  hitOffsetX = 0, hitOffsetZ = 0,
): { leanAxisX: number; leanAxisZ: number; twistSign: 1 | -1 } | null {
  const length = Math.hypot(dirX, dirZ);
  if (!(length > 1e-6)) return null;
  const dx = dirX / length;
  const dz = dirZ / length;
  const forwardX = -Math.sin(yaw);
  const forwardZ = -Math.cos(yaw);
  const turn = forwardZ * dx - forwardX * dz;
  const torque = hitOffsetZ * dx - hitOffsetX * dz;
  const twistSign: 1 | -1 = Math.abs(turn) > .1 ? (turn > 0 ? 1 : -1)
    : Math.abs(torque) > 1e-4 ? (torque > 0 ? 1 : -1) : fallbackTwist;
  return { leanAxisX: dz, leanAxisZ: -dx, twistSign };
}

/** Movement is measured after collision and overlap resolution, in metres. */
export class RaiderMotion {
  phase = 0;
  idleTime = 0;
  moveWeight = 0;
  runWeight = 0;
  sprintWeight = 0;
  forward = 1;
  right = 0;
  forwardWeight = 1;
  sideWeight = 0;
  moving = false;
  continuous = false;
  stepped = false;
  braking = 0;
  speed = 0;
  turnSpeed = 0;
  /** Signed, filtered yaw rate for the pose. Cadence uses the instantaneous turn speed. */
  turnRate = 0;
  stride = WALK_STRIDE_M;
  private previous: Vector3 | null = null;
  private previousYaw = 0;

  reset(): void {
    this.phase = this.idleTime = this.moveWeight = this.runWeight = this.sprintWeight = 0;
    this.forward = 1;
    this.right = 0;
    this.forwardWeight = 1;
    this.sideWeight = 0;
    this.previousYaw = 0;
    this.speed = this.braking = this.turnSpeed = this.turnRate = 0;
    this.stride = WALK_STRIDE_M;
    this.moving = this.continuous = this.stepped = false;
    this.previous = null;
  }

  update(position: Vector3, yaw: number, deltaSeconds: number, grounded: boolean): boolean {
    if (!Number.isFinite(deltaSeconds) || deltaSeconds <= 0) return false;
    const dt = Math.min(deltaSeconds, .1);
    const dx = this.previous ? position.x - this.previous.x : 0;
    const dz = this.previous ? position.z - this.previous.z : 0;
    const turn = yaw - this.previousYaw;
    this.previousYaw = yaw;
    const distance = Math.hypot(dx, dz);
    this.continuous = !!this.previous && distance < 1 && Math.abs(position.y - this.previous.y) < .5;
    this.turnSpeed = this.continuous ? Math.abs(2 * Math.sin(turn / 2)) / dt : 0;
    const rate = Math.atan2(Math.sin(turn), Math.cos(turn)) / dt;
    if (!this.continuous) this.turnRate = 0;
    else this.turnRate += (MathUtils.clamp(rate, -4.3, 4.3) - this.turnRate) * (1 - Math.exp(-dt * 13));
    this.stepped = false;
    if (!this.previous) this.previous = new Vector3();
    this.previous.copy(position);
    this.idleTime += dt;
    this.moving = grounded && distance > .0001 && distance < 1;
    const speed = this.moving ? distance / dt : 0;
    // Load the legs as the body slows, before a reversal is known. Release
    // gradually into the new stride, including a complete stop mid-step.
    const load = this.continuous && grounded ? MathUtils.clamp((this.speed - speed) / (dt * BRAKE_DECELERATION_MPS2), 0, 1) : 0;
    this.braking += (load - this.braking) * (1 - Math.exp(-dt * (load > this.braking ? 28 : 15)));
    this.sprintWeight = MathUtils.clamp((speed - 3.15) / .6, 0, 1);
    // The root can spend one sample at rest on a strafe reversal. Ease
    // into idle when coasting through zero so that frame doesn't yank the
    // support elbow. A sudden stop at speed needs the full braking response.
    const response = this.moving ? 17 : 24 - 17 * this.moveWeight * (1 - MathUtils.smoothstep(this.speed, .1, .7));
    this.speed = speed;
    this.moveWeight += (Number(this.moving) - this.moveWeight) * (1 - Math.exp(-dt * response));
    if (this.moving) {
      this.forward = -(Math.sin(yaw) * dx + Math.cos(yaw) * dz) / distance;
      this.right = (Math.cos(yaw) * dx - Math.sin(yaw) * dz) / distance;
      this.runWeight = Math.max(0, Math.min(1, (speed - 1.1) / 1.9));
      const walkStride = this.forward >= 0 ? WALK_STRIDE_M : BACKWARD_WALK_STRIDE_M;
      const forwardStride = walkStride + (RUN_STRIDE_M - walkStride) * this.runWeight
        + (this.forward > 0 ? (SPRINT_STRIDE_M - RUN_STRIDE_M) * this.sprintWeight : 0);
      // A short peek needs the trailing foot back under the hip before
      // firing. Keep the walking rhythm near three landings a second
      // by taking a shorter step at low speed.
      const sideStride = this.runWeight > 0
        ? STRAFE_WALK_STRIDE_M + (STRAFE_RUN_STRIDE_M - STRAFE_WALK_STRIDE_M) * this.runWeight
        : MathUtils.clamp(speed * 2 / 3, .6, STRAFE_WALK_STRIDE_M);
      // Measure travel on a stride ellipse. Adding the two axes would make
      // a diagonal cycle faster than even a pure sidestep at the same speed.
      const forwardCycles = Math.abs(this.forward) / forwardStride;
      const sideCycles = Math.abs(this.right) / sideStride;
      const cycles = Math.hypot(forwardCycles, sideCycles);
      this.stride = 1 / cycles;
      this.forwardWeight = forwardCycles / cycles;
      this.sideWeight = sideCycles / cycles;
      // Allow a transfer for every ~56 degrees of turning travel. Turning
      // more than a quarter circle on one boot can put it past the other hip.
      const next = this.phase + Math.hypot(distance * cycles, this.turnSpeed * dt * 1.6 / Math.PI);
      this.stepped = Math.floor(next * 2) !== Math.floor(this.phase * 2);
      this.phase = next % 1;
    }
    return true;
  }
}

type Leg = {
  thigh: Bone; shin: Bone; foot: Bone; target: Vector3; normal: Vector3;
  releasingEarly: boolean; releaseOffset: Vector3; transferLift: number; planted: boolean; shift: number; solePoints: Vector3[]; contactHeight: number;
  plantPivot: Vector3; plantPosition: Vector3; plantRotation: Quaternion; rollingPlant: boolean; locked: boolean;
  idlePosition: Vector3; idleRotation: Quaternion; targetRotation: Quaternion;
  grip: RaiderFootContact | null; groundY: number; limb: RaiderLimb; ankleBind: Quaternion;
  swing: number;
};

/** Lowest rigid boot point along a surface normal expressed in foot space. */
function bootHeight(leg: Leg, localNormal: Vector3): number {
  let height = -Infinity;
  for (const point of leg.solePoints) {
    const projection = -point.dot(localNormal);
    if (projection > height) {
      height = projection;
      leg.plantPivot.copy(point);
    }
  }
  return height;
}

function contactShadow(name: string): Mesh<PlaneGeometry, MeshBasicMaterial> {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext("2d")!;
  // Merge soft ambient falloff and the two narrower pressure points into
  // the existing single draw per foot. The longer axis follows the boot.
  for (const [x, radius, opacity] of [[32, 32, .51], [24, 13, .68], [40, 15, .64]] as const) {
    const gradient = ctx.createRadialGradient(x, 32, 2, x, 32, radius);
    gradient.addColorStop(0, `rgba(0,0,0,${opacity})`);
    gradient.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 64, 64);
  }
  const mesh = new Mesh(new PlaneGeometry(.64, .38), new MeshBasicMaterial({
    map:new CanvasTexture(canvas), transparent:true, depthWrite:false,
    polygonOffset:true, polygonOffsetFactor:-1, polygonOffsetUnits:-1,
  }));
  mesh.name = name;
  mesh.position.y = .006;
  mesh.rotation.x = -Math.PI / 2;
  return mesh;
}

/** Blender-authored clips, with render-only foot locking and terrain correction. */
export class RaiderAnimation {
  readonly motion = new RaiderMotion();
  stepped = false;
  private readonly mixer: AnimationMixer;
  private readonly actions = new Map<string, AnimationAction>();
  private readonly legs: Leg[];
  private readonly chest: Bone;
  private readonly pelvis: Bone;
  private readonly head: Bone | null;
  private readonly spine: Bone | null;
  private readonly flinch = new FlinchSpring();
  private readonly twist = new FlinchSpring();
  private headFollow = 0;
  private hitZone: EnemyHitDamage["zone"] = "body";
  private brace = 0;
  private readonly flinchLeanAxis = new Vector3(1, 0, 0);
  /** Stop the live mixer at death. The fall starts from that exact pose. */
  private fall: RaiderFall | null = null;
  private readonly momentum = new Map<Object3D, Vector3>();
  private readonly lastPose: { bone: Bone; position: Vector3; velocity: Vector3 }[];
  private groundedLastFrame = false;
  private stepping: Leg | null = null;
  private readonly stepStart = new Vector3();
  private readonly stepRotation = new Quaternion();
  private stepTime = 0;
  private stepLift = 0;
  private stopAge = 0;
  private brakingFoot: Leg | null = null;
  private readonly pushOff = new Vector3();
  private readonly brakeStart = new Vector3();
  private readonly brakePlant = new Vector3();
  private brakeTime = 0;
  private brakeDuration = 0;
  private readonly sampledPelvisPosition = new Vector3();
  private recoveryDrop = 0;
  private readonly lastHips = new Vector3();
  private transferAge = TRANSFER_S;
  private readonly filteredVelocity = new Vector3();
  private readonly weightShift = new Vector3();
  private readonly drive = new Vector3();
  private readonly directionWeights = { Forward: 1, Backward: 0, Left: 0, Right: 0 };
  private runBlend = 0;
  private sprintBlend = 0;
  private patrolBlend = 0;
  private readonly high: Object3D;
  private readonly low: Object3D;
  private readonly sampledRotations: { bone: Bone; rotation: Quaternion; before: Quaternion }[];
  private readonly shadows = [contactShadow("Raider_ContactShadow"), contactShadow("Raider_ContactShadow_L")];
  private readonly posture: RaiderPosture;
  private shotAge = 1;
  private readonly hip = new Vector3();
  private readonly knee = new Vector3();
  private readonly ankle = new Vector3();
  private readonly target = new Vector3();
  private readonly axis = new Vector3();
  private readonly from = new Vector3();
  private readonly to = new Vector3();
  private readonly forward = new Vector3();
  private readonly normal = new Vector3();
  private readonly worldRotation = new Quaternion();
  private readonly deltaRotation = new Quaternion();
  private readonly footRotation = new Quaternion();

  constructor(private readonly model: Object3D, clips: readonly AnimationClip[], callsign?: string) {
    this.mixer = new AnimationMixer(model);
    for (const clip of clips) {
      const action = this.mixer.clipAction(clip);
      action.play();
      action.paused = true;
      action.setEffectiveWeight(0);
      this.actions.set(clip.name, action);
    }
    for (const name of ["Idle", "PatrolForward", ...["Walk", "Run"].flatMap((gait) =>
      ["Forward", "Backward", "Left", "Right"].map((direction) => gait + direction))]) {
      if (!this.actions.has(name)) throw new Error(`Raider asset missing animation ${name}`);
    }
    const bone = (name: string): Bone => {
      const result = model.getObjectByName(name);
      if (!(result instanceof Bone)) throw new Error(`Raider asset missing bone ${name}`);
      return result;
    };
    this.chest = bone("Chest");
    this.pelvis = bone("Pelvis");
    const head = model.getObjectByName("Head");
    this.head = head instanceof Bone ? head : null;
    this.posture = new RaiderPosture(model, this.chest, this.head);
    this.sampledPelvisPosition.copy(this.pelvis.position);
    this.high = model.getObjectByName("Raider_High")!;
    this.low = model.getObjectByName("Raider_Low")!;
    this.high.visible = true;
    this.low.visible = false;
    this.legs = ["R", "L"].map((side, i) => {
      const foot = bone(`Foot_${side}`);
      const shin = bone(`Shin_${side}`);
      const thigh = bone(`Thigh_${side}`);
      const solePoints: Vector3[] = [];
      for (const mesh of [this.high, this.low]) {
        if (!(mesh instanceof SkinnedMesh)) continue;
        const index = mesh.skeleton.bones.indexOf(foot);
        const positions = mesh.geometry.getAttribute("position");
        const indices = mesh.geometry.getAttribute("skinIndex");
        const weights = mesh.geometry.getAttribute("skinWeight");
        for (let vertex = 0; vertex < positions.count; vertex++) {
          let weight = 0;
          for (let component = 0; component < 4; component++) {
            if (indices.getComponent(vertex, component) === index) weight += weights.getComponent(vertex, component);
          }
          if (weight > .999) solePoints.push(new Vector3().fromBufferAttribute(positions, vertex)
            .applyMatrix4(mesh.bindMatrix).applyMatrix4(mesh.skeleton.boneInverses[index]!));
        }
      }
      if (!solePoints.length) throw new Error(`Raider asset missing rigid boot vertices ${side}`);
      return {
        thigh, shin, foot, limb: new RaiderLimb(thigh, shin, foot), ankleBind: foot.quaternion.clone(),
        target: new Vector3(), normal: UP.clone(),
        releasingEarly: false, releaseOffset: new Vector3(), transferLift: 0, planted: false, shift: i * .5,
        solePoints, contactHeight: FOOT_HEIGHT_M,
        plantPivot: new Vector3(), plantPosition: new Vector3(), plantRotation: new Quaternion(), rollingPlant: false, locked: false,
        idlePosition: new Vector3(), idleRotation: new Quaternion(), targetRotation: new Quaternion(),
        grip: null, groundY: 0, swing: 0,
      };
    });
    const spine = model.getObjectByName("Spine");
    this.spine = spine instanceof Bone ? spine : null;
    this.sampledRotations = [this.pelvis, ...(this.spine ? [this.spine] : []),
      this.chest, ...(this.head ? [this.head] : []), ...this.posture.bones,
      ...this.legs.flatMap(({ thigh, shin, foot }) => [thigh, shin, foot])]
      .map((bone) => ({ bone, rotation: bone.quaternion.clone(), before: new Quaternion() }));
    this.lastPose = this.sampledRotations.filter(({ bone }) =>
      /^(Pelvis|Chest|Head|Foot_[LR]|Hand_[LR]|Forearm_[LR])$/.test(bone.name)).map(({ bone }) => {
        const velocity = new Vector3();
        this.momentum.set(bone, velocity);
        return { bone, position: new Vector3(), velocity };
      });
    // The bind-pose box cannot cull a posed limb or its shadow correctly.
    model.traverse((child) => {
      if (child instanceof SkinnedMesh) child.frustumCulled = false;
      if (child instanceof Mesh) child.receiveShadow = true;
    });
    // The sun map stays cached. Each foot has its own soft contact on slopes.
    model.add(...this.shadows);
    this.reset(callsign);
    // Neutral foot lanes in model space. Use the actual bind and facing fixup.
    model.getWorldQuaternion(this.worldRotation).invert();
    for (const leg of this.legs) {
      model.worldToLocal(leg.foot.getWorldPosition(leg.idlePosition));
      leg.foot.getWorldQuaternion(leg.idleRotation).premultiply(this.worldRotation);
    }
  }

  get magazineDraw(): number { return this.posture.magazineDraw; }

  setSquad(id: SquadId): void { this.posture.squad = id; }

  reset(callsign?: string): void {
    this.fall = null;
    this.pushOff.setScalar(0);
    for (const sample of this.lastPose) sample.velocity.setScalar(0);
    for (const mesh of [this.high, this.low]) {
      if (mesh instanceof SkinnedMesh) mesh.morphTargetInfluences?.fill(0);
    }
    for (const shadow of this.shadows) {
      shadow.visible = true;
      shadow.scale.setScalar(1);
      shadow.material.opacity = 1;
    }
    this.posture.reset(callsign);
    this.flinch.reset();
    this.twist.reset();
    this.headFollow = this.brace = 0;
    this.hitZone = "body";
    this.stepping = null;
    this.brakingFoot = null;
    this.stopAge = 0;
    this.transferAge = TRANSFER_S;
    this.patrolBlend = 0;
    this.sprintBlend = 0;
    this.filteredVelocity.set(0, 0, 0);
    this.weightShift.set(0, 0, 0);
    this.drive.setScalar(0);
    this.recoveryDrop = 0;
    this.stepped = this.groundedLastFrame = false;
    this.motion.reset();
    this.shotAge = 1;
    for (const leg of this.legs) { leg.grip = null; leg.planted = leg.rollingPlant = false; leg.releaseOffset.set(0, 0, 0); }
    this.sampleClips();
  }

  shoot(): void { this.shotAge = 0; }

  /** Flinch along a world lean axis (see resolveHitReactionFrame). */
  hit(leanAxisX: number, leanAxisZ: number, twistSign: 1 | -1, zone: EnemyHitDamage["zone"] = "body"): void {
    if (this.fall) return;
    this.flinchLeanAxis.set(leanAxisX, 0, leanAxisZ);
    if (this.flinchLeanAxis.lengthSq() < 1e-12) return;
    this.flinchLeanAxis.normalize();
    this.hitZone = zone;
    this.flinch.kick();
    // Carry angular momentum between rounds, including a hit on the
    // other shoulder while the first is still recoiling.
    this.twist.kick(twistSign * (zone === "legs" ? .28 : zone === "head" ? .5 : 1));
  }

  /** Keep live actions paused. Stopping them would restore the bind pose. */
  die(leanAxisX: number, leanAxisZ: number, headshot: boolean, twistSign: 1 | -1 = 1,
    height = 1.2, world?: WorldColliders, entrySide = 0, oneTap = false): void {
    if (this.fall) return;
    for (const shadow of this.shadows) shadow.visible = false;
    this.axis.set(leanAxisX, 0, leanAxisZ);
    if (this.axis.lengthSq() < 1e-12) this.axis.set(1, 0, 0);
    this.normal.addVectors(this.legs[0]!.normal, this.legs[1]!.normal);
    this.fall = new RaiderFall(this.model, this.pelvis, this.chest, this.head,
      this.sampledRotations.map(({ bone }) => bone), this.filteredVelocity, this.normal,
      this.axis.clone().normalize(), headshot, twistSign, height, this.momentum, entrySide, world, oneTap);
    this.fall.update(0);
    for (const leg of this.legs) {
      leg.foot.getWorldPosition(leg.target);
      leg.foot.getWorldQuaternion(leg.plantRotation);
      // A recovering toe follows the shin after IK. Hand the actual sole
      // clearance to the fall, including that last free rotation.
      if (!leg.planted) {
        this.axis.copy(leg.normal).applyQuaternion(this.footRotation.copy(leg.plantRotation).invert());
        leg.contactHeight = bootHeight(leg, this.axis) / leg.normal.y;
      }
      const lift = Math.max(0, leg.target.y - leg.groundY - leg.contactHeight);
      leg.grip = new RaiderFootContact(this.fall, leg.shift === 0 ? 1 : -1, leg.solePoints,
        leg.thigh, leg.shin, leg.foot, leg.limb.hinge, this.forward, leg.target, leg.plantRotation, lift);
    }
    this.fall.onLegLoad = (t, side, hip, hips) => {
      this.legs[side > 0 ? 0 : 1]!.grip!.load(t, hip, hips);
    };
    this.fall.onLegStep = (t, side, hip, knee, ankle, resolvedFoot) => {
      const index = side > 0 ? 0 : 1;
      this.legs[index]!.grip!.step(t, hip, ankle, knee, resolvedFoot, this.legs[1 - index]!.grip!);
    };
    if (this.fall.ground.hasSteps) this.poseContacts(0, this.fall);
  }

  isFrozen(): boolean { return this.fall !== null; }

  fadeContactShadows(opacity: number): void {
    for (const shadow of this.shadows) shadow.material.opacity = .83 * opacity;
  }

  updateFall(elapsed: number): void {
    if (!this.fall || elapsed < 0) return;
    this.fall.update(elapsed);
    this.fall.fingers(this.high, elapsed);
    this.fall.fingers(this.low, elapsed);
    // A seek to frame zero skips the first physics step that resets the grips.
    if (elapsed < STEP / 2) for (const leg of this.legs) leg.grip!.reset();
    if (elapsed === 0) {
      for (const shadow of this.shadows) shadow.visible = false;
      if (this.fall.ground.hasSteps) this.poseContacts(0, this.fall);
      return;
    }
    this.poseContacts(elapsed, this.fall);
    for (let i = 0; i < this.legs.length; i++) {
      const shadow = this.shadows[i]!;
      const leg = this.legs[i]!;
      leg.foot.getWorldPosition(this.ankle);
      shadow.material.opacity = this.fall.shadow(shadow, i === 0, elapsed, this.ankle, leg.grip!.lift);
    }
  }

  private poseContacts(elapsed: number, fall: RaiderFall): void {
    this.poseBoots(elapsed);
    // A torso correction on a step or against cover can unseat the heel.
    // Solve from the same grip without stepping physics a second time.
    if (fall.finishContact()) {
      this.poseBoots(elapsed);
      fall.finishContact(true);
    }
  }

  private poseBoots(elapsed: number): void {
    for (const leg of this.legs) {
      leg.grip!.pose(elapsed, leg.ankleBind);
    }
  }

  update(position: Vector3, yaw: number, dt: number, grounded: boolean,
    surfaces?: TraversalSurfaceResolver, viewerDistanceM = 0, pose?: RaiderPose): void {
    if (this.fall) return;
    const wasIdle = this.motion.moveWeight < .01;
    const wasMoving = this.motion.moving;
    const oldSpeed = this.motion.speed;
    const oldForward = this.motion.forward;
    const oldRight = this.motion.right;
    this.stepped = false;
    if (!this.motion.update(position, yaw, dt, grounded)) return;
    // Hysteresis avoids silhouette flicker while crossing the 12 m LOD boundary.
    if (viewerDistanceM < 11) this.high.visible = true;
    if (viewerDistanceM > 13) this.high.visible = false;
    this.low.visible = !this.high.visible;
    // Near zero speed a sidestep of a few millimetres can split a reversal
    // into two quarter turns. Compare with the blended gait as well as the
    // previous frame, crossing the threshold once as the load transfers.
    const heading = this.directionWeights.Forward - this.directionWeights.Backward;
    const side = this.directionWeights.Right - this.directionWeights.Left;
    const reversed = oldForward * this.motion.forward + oldRight * this.motion.right < -.5 ||
      (this.motion.speed < .5 && oldForward * heading + oldRight * side >= -.32 &&
        this.motion.forward * heading + this.motion.right * side < -.32);
    const starting = this.motion.moving && (!wasMoving || wasIdle || reversed);
    if (starting) {
      // The foot on the side of travel needs to be free to open the stance.
      const right = this.legs[0]!, left = this.legs[1]!;
      this.forward.set(-Math.sin(yaw), 0, -Math.cos(yaw));
      if (Math.abs(this.motion.right) > Math.abs(this.motion.forward)) {
        const support = this.motion.right > 0 ? left : right;
        const span = this.from.subVectors(support.plantPosition, position).cross(this.forward).y;
        // With a wide brace, start further through contact so the trailing
        // boot can lift before the hip has to reach for it.
        const extra = Math.max(0, Math.abs(span) - .16) / STRAFE_WALK_STRIDE_M;
        this.motion.phase = support.shift + Math.min(.32, .12 - .05 * this.motion.runWeight + extra * .86);
      } else {
        const stagger = this.from.subVectors(left.plantPosition, right.plantPosition).dot(this.forward);
        // On a reversal push back from the foot ahead of the old
        // direction. The other boot is already free to step away.
        const pushingOff = reversed && !wasIdle;
        // On the first forward patrol step either boot can take the load.
        // Desynchronise partners without consuming a simulation random draw.
        const neutral = wasIdle && pose?.engaged === false && Math.abs(stagger) < .025;
        const leftSupports = neutral ? Math.sin(position.x * 7 + position.z * 3) > 0
          : pushingOff ? stagger * this.motion.forward < 0 : stagger * this.motion.forward > .01;
        this.motion.phase = (leftSupports ? left.shift : right.shift) + (pushingOff ? .36 : .25);
      }
    }
    // Changing which boot supports a reversal can skip half a clip.
    // Blend the whole raw pose through the transfer, before planting,
    // so the ankle and knee do not snap while the pelvis is still loaded.
    if (!this.motion.continuous || wasIdle) this.transferAge = TRANSFER_S;
    else if (starting) {
      this.transferAge = 0;
      this.lastHips.copy(this.sampledPelvisPosition);
      for (const sample of this.sampledRotations) sample.before.copy(sample.rotation);
      for (const leg of this.legs) leg.transferLift = Math.max(0, leg.plantPosition.y - leg.groundY - leg.contactHeight);
    }
    // Change carriage over the same foot phase. Acquiring a target
    // should neither pick up the loaded boot nor restart the stride.
    const patrol = pose?.engaged === false;
    this.patrolBlend += (Number(patrol) - this.patrolBlend) * (1 - Math.exp(-dt * (patrol ? 7 : 15)));
    this.sampleClips(wasIdle ? Infinity : Math.min(dt, .1));
    this.transferAge += dt;
    const transfer = 1 - MathUtils.smoothstep(this.transferAge, 0, TRANSFER_S);
    if (transfer > 0) {
      this.pelvis.position.lerp(this.lastHips, transfer);
      for (const { bone, before } of this.sampledRotations) bone.quaternion.slerp(before, transfer);
    }
    this.shotAge += Math.min(dt, .1);
    // Load the knees through a burst. Recover more slowly than the
    // barrel so the entire body doesn't bob with each round.
    const firing = this.shotAge < .2;
    this.brace += (Number(firing) - this.brace) * (1 - Math.exp(-dt * (firing ? 22 : 8)));
    this.model.updateWorldMatrix(true, true);
    this.flinch.step(Math.min(dt, .1));
    this.twist.step(Math.min(dt, .1));
    const flinch = this.flinch.amount();
    this.headFollow += (flinch - this.headFollow) * (1 - Math.exp(-Math.min(dt, .1) * 20));
    const legHit = this.hitZone === "legs";
    const headHit = this.hitZone === "head";
    this.model.getWorldQuaternion(this.worldRotation);
    this.forward.set(1, 0, 0).applyQuaternion(this.worldRotation);
    // The pelvis carries momentum through a brake, lateral cut or pivot.
    // Infer it from resolved ground travel in world space so a turn of
    // aim alone cannot generate a sideways impulse.
    this.axis.set(-this.forward.z, 0, this.forward.x).multiplyScalar(this.motion.right)
      .addScaledVector(this.forward, this.motion.forward).multiplyScalar(this.motion.speed);
    if (!this.groundedLastFrame || !grounded || !this.motion.continuous) {
      this.filteredVelocity.copy(this.axis);
      this.weightShift.set(0, 0, 0);
      this.drive.setScalar(0);
    }
    // The change in the filtered ground velocity gives a bounded load
    // in units of gravity. A curved run loads the outside leg even at
    // constant speed. A stationary change of aim produces no such load.
    const response = 1 - Math.exp(-dt * 10);
    this.to.subVectors(this.axis, this.filteredVelocity).multiplyScalar(response / (dt * 9.81)).clampLength(0, 1);
    this.drive.lerp(this.to, 1 - Math.exp(-dt * 16));
    this.filteredVelocity.lerp(this.axis, response);
    this.from.subVectors(this.filteredVelocity, this.axis).multiplyScalar(.018).clampLength(0, .026);
    const continuous = this.groundedLastFrame && this.motion.continuous;
    // Keep the load over the outside boot through the first part of a cut.
    // Measure the old approach in world space, including a brief stop, then
    // let the ankle drive the pelvis back through centre on the new stride.
    if (!continuous) this.pushOff.setScalar(0);
    if (starting && continuous && !wasIdle && reversed) {
      this.pushOff.copy(this.filteredVelocity).multiplyScalar(.044).clampLength(0, .045);
    }
    this.from.add(this.pushOff);
    this.pushOff.multiplyScalar(Math.exp(-dt * 9));
    const gather = this.motion.braking * (1 - MathUtils.smoothstep(this.motion.speed, .4, 2.3));
    if (!continuous || starting || !this.motion.moving || gather < .03 || this.motion.speed > oldSpeed + .01) {
      this.brakingFoot = null;
    } else if (!this.brakingFoot && this.motion.braking > .32 && this.motion.speed < oldSpeed) {
      this.planBrake(position, dt);
    }
    if (this.brakingFoot) {
      const support = this.brakingFoot === this.legs[0] ? this.legs[1]! : this.legs[0]!;
      this.to.subVectors(support.plantPosition, position).setY(0).clampLength(0, .24);
      this.from.addScaledVector(this.to, .19 * gather);
    }
    if (flinch > 0) {
      // Transfer the impulse into the hips while IK holds the boots.
      const shift = legHit ? .055 : headHit ? .009 : .037;
      this.from.addScaledVector(this.to.crossVectors(this.flinchLeanAxis, UP), shift * flinch);
      // Catch the weight over the boot already carrying the stride.
      // Keep the sampled foot targets, cadence and controller untouched.
      if (continuous && this.motion.moving) {
        for (const leg of this.legs) {
          if (!leg.planted) continue;
          this.to.subVectors(leg.plantPosition, position).setY(0).clampLength(0, .23);
          this.from.addScaledVector(this.to, .14 * flinch);
        }
      }
    }
    // Once the boots stop, fold the knees and tip toward the committed
    // exit. Let the same filter unload the hips as the first step begins.
    const dash = pose?.dashTarget;
    if (dash && grounded && !this.motion.moving) {
      this.to.set(dash.x - position.x, 0, dash.z - position.z).normalize();
      this.from.addScaledVector(this.to, .027);
      this.from.y -= .036;
    }
    this.weightShift.lerp(this.from, 1 - Math.exp(-dt * 16));
    for (const shadow of this.shadows) shadow.visible = grounded;
    const pivot = MathUtils.smoothstep(Math.abs(this.motion.turnRate), .4, 3.5);
    this.stopAge = continuous && !this.motion.moving ? this.stopAge + dt : 0;
    if (grounded && !this.motion.moving) {
      this.settleFeet(position, Math.min(dt, .1), pivot, surfaces, pose?.crouch ?? 0);
    } else {
      this.stepping = null;
    }
    const advance = this.directionWeights.Forward ** 2 * this.motion.moveWeight;
    const straight = advance / (1 + this.motion.turnRate ** 2);
    this.sprintBlend += (this.motion.sprintWeight * straight - this.sprintBlend) * (1 - Math.exp(-dt * 14));
    for (const leg of this.legs) {
      leg.swing = 0;
      leg.locked = false;
      if (!grounded) { leg.planted = leg.rollingPlant = false; leg.releaseOffset.set(0, 0, 0); continue; }
      if (!this.motion.moving) continue;
      // The full skeleton was composed after sampling. Read those frames
      // directly until the next pelvis update.
      this.target.setFromMatrixPosition(leg.foot.matrixWorld);
      this.hip.setFromMatrixPosition(leg.thigh.matrixWorld).add(this.weightShift);
      leg.foot.getWorldQuaternion(leg.targetRotation);
      const phase = (this.motion.phase + leg.shift) % 1;
      const sideBlend = this.directionWeights.Left + this.directionWeights.Right;
      const trailing = leg.shift === 0 ? this.directionWeights.Left : this.directionWeights.Right;
      const walkContact = .56 - .01 * sideBlend - .035 * trailing;
      const runContact = (.32 - .04 * this.sprintBlend) * this.directionWeights.Forward
        + .35 * this.directionWeights.Backward + .27 * sideBlend - .03 * trailing;
      // At a jog the hips have already passed the walking contact
      // when the running knee starts through. Unload the toe earlier
      // so the two cuffs still have separate lanes at the crossover.
      const passing = this.runBlend * (1 - this.runBlend);
      const stanceEnd = walkContact + (runContact - walkContact) * this.runBlend
        - passing * (.26 * sideBlend - .1 * trailing);
      // Extend the driving leg over the ball of the foot before the
      // heel folds up. Rolling too far too early crouches the runner.
      this.axis.set(-this.forward.z, 0, this.forward.x);
      const push = 1 - MathUtils.smoothstep(Math.abs(phase - stanceEnd + .055), 0, .118);
      this.deltaRotation.setFromAxisAngle(this.axis, (.066 + .042 * this.runBlend - .19 * this.sprintBlend) * push * advance);
      leg.targetRotation.premultiply(this.deltaRotation);
      // Roll across the planted boot to absorb part of the lateral travel.
      // This lets the leading leg land closer without the cuffs crossing.
      const bank = (this.directionWeights.Left - this.directionWeights.Right) * this.motion.moveWeight;
      this.deltaRotation.setFromAxisAngle(this.forward, bank * .15 * Math.cos(phase * Math.PI * 2));
      leg.targetRotation.premultiply(this.deltaRotation);
      // Keep the trailing toe open during a shuffle. A forward pointing
      // boot draws the loaded knee across the lane of the passing cuff.
      const collecting = (1 - this.runBlend) * Math.max(0, Math.cos(phase * Math.PI * 2));
      const turnout = (.12 + .075 * collecting) * trailing * this.motion.moveWeight * (leg.shift === 0 ? -1 : 1);
      leg.targetRotation.premultiply(this.deltaRotation.setFromAxisAngle(UP, turnout));
      if (continuous) {
        // A direction change should not flatten a raised heel in one frame.
        this.footRotation.setFromUnitVectors(leg.normal, UP).multiply(leg.plantRotation);
        const ahead = this.from.subVectors(leg.plantPosition, position).dot(this.forward) * this.motion.forward;
        // When backing away from a toe plant, keep the heel up until the
        // ankle is in reach. Flattening it too early forces the hips down.
        const holdToe = leg.planted && this.motion.forward < 0 ? MathUtils.smoothstep(ahead, .15, .32) : 0;
        const rollRate = (7 + 10 * this.runBlend) * (1 - .72 * gather);
        leg.targetRotation.copy(this.footRotation.rotateTowards(leg.targetRotation, (1 - holdToe) * dt * rollRate));
      }
      this.axis.copy(UP).applyQuaternion(this.footRotation.copy(leg.targetRotation).invert());
      const footHeight = bootHeight(leg, this.axis);
      // Run under the hips and land closer to the body. Keep the wider
      // lanes for a lateral cut so the trailing boot can pass the other.
      this.axis.set(-this.forward.z, 0, this.forward.x);
      this.target.addScaledVector(this.axis, (leg.shift === 0 ? -1 : 1) * straight * (.013 + .022 * this.runBlend));
      this.target.addScaledVector(this.forward, -.05 * this.runBlend * advance);
      // Recover the heel first, then drive the knee through and unfold
      // the shin. Both offsets ease to zero before the sole takes weight.
      if (phase > stanceEnd) {
        const s = (phase - stanceEnd) / (1 - stanceEnd);
        const recovery = 16 * s * s * (1 - s) * (1 - s) * this.motion.moveWeight * this.directionWeights.Forward;
        this.target.y += (.013 + .11 * this.runBlend) * recovery;
        this.target.addScaledVector(this.forward, (.076 + .317 * this.runBlend) * (s - .31) * recovery);
      }
      // The walking clip already includes the stagger. Open the lead
      // lane further during the shorter, airborne running contact.
      const lead = sideBlend - trailing;
      if (lead > 0) {
        const inward = (leg.shift === 0 ? -1 : 1) * lead * lead * this.motion.moveWeight;
        this.target.addScaledVector(this.axis, -inward * .013 * this.runBlend);
      }
      // Unwind the lock relative to this adjusted foot path on release.
      this.ankle.copy(this.target);
      // Prepare a wider landing in the swing. A diagonal gait needs room
      // for the hip to pass over the planted boot without crossing legs.
      if (continuous && !leg.planted && !starting) {
        const side = leg.shift === 0 ? 1 : -1;
        const sideTravel = this.motion.stride * stanceEnd * this.motion.right * side;
        this.axis.set(-this.forward.z, 0, this.forward.x).multiplyScalar(side);
        const span = this.from.subVectors(this.target, position).dot(this.axis);
        const open = Math.min(1, Math.max(0, (phase < .25 ? 1 : phase - stanceEnd) / (1 - stanceEnd)));
        const widen = Math.min(.13, Math.max(0, .095 + sideTravel - span));
        const diagonal = Math.min(1, 3 * Math.abs(this.motion.forward));
        this.target.addScaledVector(this.axis, widen * open * open * diagonal);
      }
      // Pin a blended swing that touches down just before the phase wraps.
      const touching = this.target.y - position.y - footHeight < .002;
      // Banking the leading boot lowers its edge in mid-transfer. Keep
      // it free until the ankle has cleared the trailing knee.
      // Keep pressure through the last toe pivot. Starting the free
      // stride a fraction of a frame past the boundary used to move a
      // loaded toe sideways before it had even a millimetre of lift.
      const toeOff = leg.planted && continuous ? stanceEnd + .01 * (1 - stanceEnd) : stanceEnd;
      let stance = phase < toeOff || (phase > .94 + .055 * lead && (touching || leg.rollingPlant));
      let lift = 0;
      if (!stance || !continuous || starting) leg.releasingEarly = false;
      if (stance) {
        // Contact belongs to the foot, even while the clips crossfade through
        // a reversal. Pivot around the same sole point in both resolved poses.
        // As the runner brakes, the longer walk contact can catch up with
        // a boot that just lifted. Reuse its position on this late contact.
        if (continuous && (leg.planted || leg.releasingEarly || starting || (phase > .25 && phase < .6))) {
          leg.locked = true;
          this.footRotation.copy(leg.targetRotation).premultiply(this.deltaRotation.setFromUnitVectors(UP, leg.normal));
          this.from.copy(leg.plantPivot).applyQuaternion(leg.plantRotation).add(leg.plantPosition);
          this.to.copy(leg.plantPivot).applyQuaternion(this.footRotation);
          this.target.x = this.from.x - this.to.x;
          this.target.z = this.from.z - this.to.z;
        }
        leg.releaseOffset.subVectors(this.target, this.ankle);
        leg.releaseOffset.y = 0;
      } else {
        // Let the toe leave the floor before unwinding the plant correction.
        // The offset must be gone at touchdown, even on a short running step.
        const swing = (phase - stanceEnd) / (1 - stanceEnd);
        leg.swing = swing;
        const residual = 1 - swing * swing * (3 - 2 * swing);
        const clearance = this.target.y - position.y - footHeight;
        if (!continuous) leg.releaseOffset.set(0, 0, 0);
        else if (starting && residual > .1) {
          leg.releaseOffset.subVectors(leg.plantPosition, this.target).multiplyScalar(1 / residual);
          leg.releaseOffset.y = (leg.plantPosition.y - leg.groundY - leg.contactHeight - clearance) / residual;
        }
        this.target.addScaledVector(leg.releaseOffset, residual);
        // Blending opposite thigh rotations can lower a swinging boot all
        // the way to the floor. Preserve clearance between the two contacts.
        // A blended clip can already be airborne when its contact ends.
        // Start from the sole instead of inheriting that jump in height.
        const travel = straight + this.directionWeights.Backward ** 2 * this.motion.moveWeight;
        const unload = 1 - travel * (1 - MathUtils.smoothstep(swing, 0, .13 - .06 * this.sprintBlend)) * (1 - transfer);
        lift = Math.max(.10 * swing * (1 - swing) * this.motion.moveWeight, (clearance + leg.releaseOffset.y * residual) * unload);
        lift *= 1 - gather * gather;
        // Retain the actual sole clearance across a restart. A mixed
        // ankle rotation can otherwise create a second lift at toe-off.
        if (transfer > 0) lift += (leg.transferLift - lift) * transfer;
        if (leg === this.brakingFoot) {
          // Travel fastest away from the ground. Start from the last
          // solved ankle and ease to a stop before the new plant.
          this.brakeTime += dt;
          const t = Math.min(1, this.brakeTime / this.brakeDuration);
          const blend = t * t * (3 - 2 * t);
          const land = MathUtils.smoothstep(gather, .03, .6);
          this.from.lerpVectors(this.brakeStart, this.brakePlant, blend);
          this.target.x += (this.from.x - this.target.x) * land;
          this.target.z += (this.from.z - this.target.z) * land;
          const clearance = this.brakeStart.y * (1 - blend)
            + Math.max(0, .038 - this.brakeStart.y * .5) * Math.sin(Math.PI * t);
          lift += (clearance - lift) * land;
        }
      }
      // A pivot can leave the outgoing boot behind the hip too long.
      // Release the toe before locking the knee and pulling the whole
      // torso down. A slow, braced stop can absorb more compression.
      // As a pivot accelerates, unload the toe sooner. Otherwise the
      // supporting leg pulls the hips down even when travel slows to a walk.
      const braceLoad = Math.max(0, 1 - this.motion.speed * .45 - this.motion.turnSpeed * .32);
      const compression = .030 + .08 * braceLoad;
      const vertical = this.hip.y - position.y - footHeight - compression;
      const reach = leg.shin.position.length() + leg.foot.position.length() - .005;
      const available = Math.sqrt(Math.max(.1, reach * reach - vertical * vertical));
      this.axis.subVectors(this.target, this.hip).setY(0);
      const extension = this.axis.length() - available;
      if (extension > 0) {
        // Stay relative to the last ankle on a premature release. Jumping
        // straight back to the sampled pose causes a one-frame kick.
        leg.releasingEarly = stance;
        lift = Math.max(lift, Math.min(.065, .30 * extension + .002));
        this.target.addScaledVector(this.axis.normalize(), -extension);
        stance = false;
      } else leg.releasingEarly = false;
      if (!stance) lift = Math.max(lift, .003 * (1 - straight));
      if (stance && !leg.planted) this.stepped = true;
      leg.planted = stance;
      leg.rollingPlant = stance;
      const ground = surfaces?.sample(this.target.x, this.target.z, position.y);
      const groundY = ground?.elevationM ?? position.y;
      leg.contactHeight = footHeight / (ground?.normal.y ?? 1);
      leg.groundY = position.y + Math.max(-.35, Math.min(.35, groundY - position.y));
      this.target.y = leg.groundY + leg.contactHeight + lift;
      leg.target.copy(this.target);
      leg.normal.set(ground?.normal.x ?? 0, ground?.normal.y ?? 1, ground?.normal.z ?? 0);
      leg.targetRotation.premultiply(this.deltaRotation.setFromUnitVectors(UP, leg.normal));
    }
    this.groundedLastFrame = grounded;
    if (!grounded) {
      if (pose?.jump) this.tuckJump(pose.jump);
      this.applyUpperBody(position, yaw, dt, pose);
      return;
    }

    // The eyes can lead a pivot while the hips wait for the supporting
    // boot. Keep the sampled targets and let the hip sockets move over them.
    const lateral = this.drive.dot(this.axis.set(-this.forward.z, 0, this.forward.x));
    if (this.spine && (Math.abs(this.motion.turnRate) > .001 || Math.abs(lateral) > .001)) {
      this.pelvis.getWorldQuaternion(this.worldRotation).invert();
      this.axis.copy(UP).applyQuaternion(this.worldRotation);
      const lag = this.motion.turnRate * (.075 - .039 * this.motion.moveWeight);
      this.deltaRotation.setFromAxisAngle(this.axis, -lag);
      // Lower the outside hip as the loaded knee yields. The chest
      // banks into the turn independently of this pelvic obliquity.
      this.axis.copy(this.forward).applyQuaternion(this.worldRotation);
      this.deltaRotation.multiply(this.footRotation.setFromAxisAngle(this.axis, -.034 * lateral));
      this.pelvis.quaternion.multiply(this.deltaRotation);
      this.spine.quaternion.premultiply(this.deltaRotation.invert());
      this.pelvis.updateWorldMatrix(false, true);
    }
    // Flex into the loaded part of each step, before the pelvis rises over it.
    const load = .5 + .5 * Math.cos(4 * Math.PI * (this.motion.phase - .08));
    const compression = legHit ? .10 : headHit ? .012 : .045;
    const carriedDrop = continuous ? this.recoveryDrop * Math.exp(-dt * 15) : 0;
    let pelvisDrop = compression * Math.max(0, this.headFollow) + .03 * this.brace + .036 * this.motion.braking
      + Math.abs(lateral) * (.012 + .008 * load)
      + .008 * load * this.motion.moveWeight * this.directionWeights.Forward + .037 * pivot * (1 - this.motion.moveWeight);
    for (const leg of this.legs) {
      this.target.copy(leg.target);
      this.hip.setFromMatrixPosition(leg.thigh.matrixWorld);
      this.knee.setFromMatrixPosition(leg.shin.matrixWorld);
      this.ankle.setFromMatrixPosition(leg.foot.matrixWorld);
      // Leave some knee flexion instead of reaching the straight-leg singularity.
      const reach = this.hip.distanceTo(this.knee) + this.knee.distanceTo(this.ankle) - .005;
      this.hip.add(this.weightShift);
      const horizontalSq = (this.hip.x - this.target.x) ** 2 + (this.hip.z - this.target.z) ** 2;
      const drop = this.hip.y - this.target.y - Math.sqrt(Math.max(0, reach * reach - horizontalSq));
      // A free leg cannot pull the pelvis down. Fold the trailing knee
      // instead. Smooth the last centimetre before the leg reaches its limit.
      if (leg.swing > 0 && leg.swing < .5 && straight > 0) {
        const release = straight * MathUtils.smoothstep(leg.swing, 0, .045) * (1 - MathUtils.smoothstep(leg.swing, .25, .5));
        const excess = drop - carriedDrop;
        leg.target.y += release * .5 * (excess + Math.sqrt(excess * excess + .00025));
        pelvisDrop = Math.max(pelvisDrop, drop - release * excess);
      } else {
        // Meet the reach limit progressively. An abrupt max can stop a
        // rapidly extending knee in a single frame on the outside plant
        // of a cut. Use less travel during a walk to preserve the rise
        // over the standing leg. At speed allow up to 6 mm of give.
        const travel = .009 + .015 * this.runBlend;
        const join = Math.max(0, travel - Math.abs(pelvisDrop - drop));
        pelvisDrop = Math.max(pelvisDrop, drop) + join * join / (4 * travel);
      }
    }
    // Drop immediately to reach a downhill plant. Recover over several
    // frames so a released boot cannot snap the hips back up.
    this.target.setFromMatrixPosition(this.pelvis.matrixWorld).add(this.weightShift);
    this.recoveryDrop = Math.max(Math.min(.18, pelvisDrop), carriedDrop);
    // Load the hips just behind the boots. The planted targets above stay
    // fixed while the existing knee and ankle solvers take up the drop.
    const crouch = pose?.crouch ?? 0;
    this.target.y -= this.recoveryDrop * (1 - .7 * crouch) + RAIDER_CROUCH_DROP_M * crouch;
    if (crouch) this.target.addScaledVector(this.forward, -.075 * crouch);
    this.pelvis.position.copy(this.pelvis.parent!.worldToLocal(this.target));
    this.pelvis.updateWorldMatrix(false, true);
    for (const leg of this.legs) {
      if (leg.swing > 0 && straight > 0) {
        this.recoverLeg(leg, straight * (1 - transfer) * (1 - this.motion.braking));
      }
      const clearance = leg.planted ? 0 : leg.target.y - leg.groundY - leg.contactHeight;
      leg.limb.solveLeg(leg.target, leg.targetRotation, this.forward, clearance);
      // A hard stop or a wide lateral plant can carry the shin over the
      // toe even with both segments in reach. Let the heel rise around
      // the loaded sole, then fit the knee to the raised ankle.
      const bend = -this.axis.copy(UP).applyQuaternion(leg.foot.quaternion).y;
      if (bend > HEEL_RISE_SINE) this.unloadHeel(leg, bend, clearance);
      leg.plantPosition.setFromMatrixPosition(leg.foot.matrixWorld);
      // Keep the requested orientation. Repeated matrix decomposition drifts
      // under a stationary parent, eventually triggering a false turn step.
      leg.plantRotation.copy(leg.targetRotation).normalize();
    }
    this.applyUpperBody(position, yaw, dt, pose);
    // Use the resolved (post-IK) pose so the planted foot and the swing
    // foot can enter the very same hit with different velocities.
    for (const sample of this.lastPose) {
      this.target.setFromMatrixPosition(sample.bone.matrixWorld);
      if (continuous) sample.velocity.subVectors(this.target, sample.position).multiplyScalar(1 / dt).clampLength(0, 6);
      else sample.velocity.setScalar(0);
      sample.position.copy(this.target);
    }
    this.model.getWorldQuaternion(this.worldRotation).invert();
    for (let i = 0; i < this.legs.length; i++) {
      const leg = this.legs[i]!, shadow = this.shadows[i]!;
      const lift = Math.max(0, leg.plantPosition.y - leg.groundY - leg.contactHeight);
      shadow.position.copy(leg.plantPosition).addScaledVector(this.forward, .04);
      shadow.position.y = leg.groundY + .006
        - .04 * this.forward.dot(leg.normal) / leg.normal.y;
      this.model.worldToLocal(shadow.position);
      this.normal.copy(leg.normal).applyQuaternion(this.worldRotation);
      shadow.quaternion.setFromUnitVectors(this.axis.set(0,0,1), this.normal);
      // Project the ankle-to-toe axis onto the tangent plane, including
      // heel lift and independent toe-out during a planted turn.
      this.footRotation.copy(shadow.quaternion).invert().multiply(this.worldRotation).multiply(leg.plantRotation);
      this.axis.set(0, 1, 0).applyQuaternion(this.footRotation);
      shadow.rotateZ(Math.atan2(this.axis.y, this.axis.x));
      const fade = Math.min(1, lift / .17);
      shadow.material.opacity = .98 - .87 * Math.sqrt(fade);
      shadow.scale.setScalar(1 + .55 * fade);
    }
  }

  private tuckJump(progress: number): void {
    // One knee leads while the other boot trails. Unfold before the root
    // reaches the floor, with no extra root height or airborne contacts.
    const tuck = MathUtils.smoothstep(progress, 0, .38) * (1 - MathUtils.smoothstep(progress, .54, .97));
    for (const leg of this.legs) {
      const lead = (leg.shift === 0) === (this.motion.right >= 0);
      leg.foot.getWorldPosition(this.target);
      leg.foot.getWorldQuaternion(leg.targetRotation);
      this.target.addScaledVector(this.forward, (lead ? .13 : -.11) * tuck);
      const lift = (lead ? .19 : .13) * tuck;
      this.target.y += lift;
      leg.limb.solveLeg(this.target, leg.targetRotation, this.forward, lift);
    }
  }

  private unloadHeel(leg: Leg, bend: number, clearance: number): void {
    const tilt = Math.min(.22, Math.asin(Math.min(1, bend)) - HEEL_RISE);
    this.axis.copy(UP).applyQuaternion(leg.targetRotation).cross(leg.normal).normalize();
    this.footRotation.copy(leg.targetRotation);
    leg.targetRotation.premultiply(this.deltaRotation.setFromAxisAngle(this.axis, -tilt));
    this.axis.copy(leg.normal).applyQuaternion(this.deltaRotation.copy(leg.targetRotation).invert());
    leg.contactHeight = bootHeight(leg, this.axis) / leg.normal.y;
    // Use the same material point in both frames as contact rolls
    // forward. The ankle moves but the toe cannot slide.
    this.from.copy(leg.plantPivot).applyQuaternion(leg.locked && leg.planted ? leg.plantRotation : this.footRotation);
    if (leg.locked && leg.planted) this.from.add(leg.plantPosition).sub(leg.target);
    this.to.copy(leg.plantPivot).applyQuaternion(leg.targetRotation);
    this.from.sub(this.to).setY(0);
    leg.target.add(this.from);
    if (leg.planted) leg.releaseOffset.add(this.from);
    // The pivot also moves the ankle along the slope. Keep the new
    // ankle projection on the support plane sampled at this contact.
    leg.groundY -= this.from.dot(leg.normal) / leg.normal.y;
    leg.target.y = leg.groundY + leg.contactHeight + clearance;
    leg.limb.liftHeel(leg.target, leg.targetRotation, clearance);
  }

  /** Lead with the thigh while the knee folds, then brake the thigh and
   * let the shin pass through. FK supplies the free ankle in the sagittal
   * plane. Keep the clip's lateral lane and blend back to terrain IK before
   * contact, so neither a change of direction nor a step can bury the toe. */
  private recoverLeg(leg: Leg, weight: number): void {
    const s = leg.swing;
    const { smoothstep, lerp } = MathUtils;
    const blend = weight * smoothstep(s, 0, .28) * (1 - smoothstep(s, .65, .95));
    if (blend <= 0) return;
    const run = this.runBlend, sprint = this.sprintBlend;
    const drive = smoothstep(s, .07, .65);
    const reach = smoothstep(s, .65, 1);
    const thigh = DEG * (lerp(-4, -18, run) + (lerp(34, 66, run) + 9 * sprint) * drive
      - (lerp(3, 21, run) + 9 * sprint) * reach);
    const knee = DEG * (lerp(46, 23, run) + (lerp(20, 80, run) + 12 * sprint) * smoothstep(s, 0, .45)
      - (lerp(51, 77, run) + 12 * sprint) * smoothstep(s, .45, .96));
    const shin = thigh - knee;
    const upper = leg.shin.position.length(), lower = leg.foot.position.length();
    this.hip.setFromMatrixPosition(leg.thigh.matrixWorld);
    const depth = upper * Math.sin(thigh) + lower * Math.sin(shin);
    const height = this.hip.y - upper * Math.cos(thigh) - lower * Math.cos(shin);
    this.from.subVectors(leg.target, this.hip);
    leg.target.addScaledVector(this.forward, blend * (depth - this.from.dot(this.forward)));
    leg.target.y = lerp(leg.target.y, Math.max(height, leg.groundY + leg.contactHeight + .015), blend);
  }

  /** Place the recovering boot across the expected stopping point
   * from the loaded one. Choose once while slowing, so passing over
   * the supporting ankle cannot flip the landing from front to back. */
  private planBrake(position: Vector3, dt: number): void {
    const right = this.legs[0]!, left = this.legs[1]!;
    if (right.planted === left.planted) return;
    const support = right.planted ? right : left;
    const free = right.planted ? left : right;
    this.brakingFoot = free;
    const speed = this.motion.speed;
    // Constant deceleration gives a remaining travel time of v/a,
    // with average speed v/2. The estimate only drives the visual pose.
    const remaining = speed / BRAKE_DECELERATION_MPS2;
    this.brakeDuration = dt + remaining;
    this.brakeTime = 0;
    this.brakePlant.copy(position).addScaledVector(this.axis, remaining * .5);
    const depth = this.to.subVectors(support.plantPosition, this.brakePlant).dot(this.forward);
    const side = support === right ? -1 : 1;
    this.to.set(-this.forward.z, 0, this.forward.x);
    this.brakePlant.addScaledVector(this.to, side * (.165 + .068 * Math.abs(this.motion.right)))
      .addScaledVector(this.forward, depth > 0 ? -.13 : .15);
    this.brakeStart.copy(free.plantPosition).setY(0);
    this.brakePlant.setY(0).sub(this.brakeStart).clampLength(0, 3.3 * this.brakeDuration).add(this.brakeStart);
    this.brakeStart.y = Math.max(0, free.plantPosition.y - free.groundY - free.contactHeight);
  }

  private applyUpperBody(position: Vector3, yaw: number, dt: number, pose: RaiderPose | undefined): void {
    if (this.spine) {
      this.from.setFromMatrixPosition(this.legs[0]!.thigh.matrixWorld);
      this.to.setFromMatrixPosition(this.legs[1]!.thigh.matrixWorld);
      this.axis.set(-this.forward.z, 0, this.forward.x);
      this.from.sub(this.to);
      const hipTurn = Math.atan2(this.from.dot(this.forward), this.from.dot(this.axis));
      this.to.setFromMatrixPosition(this.pelvis.matrixWorld).sub(position);
      // Lean into a cut while the hips lag acceleration. At a steady
      // pace the clip already supplies the lean. During a planted turn
      // the torso follows the weight across to the supporting leg.
      const lean = (2.8 - 8 * this.motion.moveWeight) * this.weightShift.dot(this.axis) + .085 * this.drive.dot(this.axis);
      const pitch = -.087 * this.drive.dot(this.forward) - .14 * (pose?.crouch ?? 0);
      this.posture.balance(this.spine, this.forward, this.axis, hipTurn, this.to, this.weightShift, lean, pitch, dt, this.sprintBlend);
    }
    const flinch = this.flinch.amount();
    const twist = this.twist.amount();
    const legHit = this.hitZone === "legs";
    const headHit = this.hitZone === "head";
    this.posture.apply(pose, position, yaw, Math.min(dt, .1), this.runBlend * this.motion.moveWeight,
      this.motion.braking, this.shotAge, this.brace, this.motion.turnRate, this.motion.moveWeight, twist);
    // Hit flinch, additive on top of the sampled clip and recoil.
    if (flinch !== 0 || twist !== 0) {
      const torso = flinch * (legHit ? .28 : headHit ? .5 : 1);
      this.chest.getWorldQuaternion(this.worldRotation).invert();
      this.axis.copy(this.flinchLeanAxis).applyQuaternion(this.worldRotation);
      this.chest.rotateOnAxis(this.axis, torso * FLINCH_PITCH_RAD);
      this.axis.copy(UP).applyQuaternion(this.worldRotation);
      this.chest.rotateOnAxis(this.axis, twist * FLINCH_YAW_RAD * 2.55);
    }
    this.chest.updateWorldMatrix(false, true);
    // The head follows a chest hit, but leads when struck directly.
    const neck = headHit ? flinch * 11 : (this.headFollow - flinch) * (legHit ? 2 : 5);
    if (this.head && Math.abs(neck) > .005) {
      this.head.getWorldQuaternion(this.worldRotation).invert();
      this.axis.copy(this.flinchLeanAxis).applyQuaternion(this.worldRotation);
      this.head.rotateOnAxis(this.axis, neck * DEG);
      this.head.updateWorldMatrix(false, true);
    }
  }

  /** A stationary root can still be turning. Keep one boot in world space and
   * step the other to its neutral lane instead of dragging both through idle. */
  private settleFeet(position: Vector3, dt: number, pivot: number, surfaces?: TraversalSurfaceResolver, crouch = 0): void {
    const keep = this.groundedLastFrame && this.motion.continuous;
    if (!keep) this.stepping = null;
    let next: Leg | null = null;
    let largest = 0;
    this.model.getWorldQuaternion(this.worldRotation);
    for (const leg of this.legs) {
      leg.target.copy(leg.idlePosition).applyMatrix4(this.model.matrixWorld);
      leg.targetRotation.multiplyQuaternions(this.worldRotation, leg.idleRotation);
      const ground = surfaces?.sample(leg.target.x, leg.target.z, position.y);
      leg.normal.set(ground?.normal.x ?? 0, ground?.normal.y ?? 1, ground?.normal.z ?? 0);
      leg.targetRotation.premultiply(this.deltaRotation.setFromUnitVectors(UP, leg.normal));
      // Brief zero-speed frames between orders are still part of the
      // open step. Let the heel settle before starting a correction.
      if (!keep || this.stepping || (this.stopAge < .055 && pivot === 0)) continue;
      const gap = Math.hypot(leg.target.x - leg.plantPosition.x, leg.target.z - leg.plantPosition.z);
      const rotation = leg.plantRotation.angleTo(leg.targetRotation);
      // A staggered stance is useful on a quick restart. Replant only an
      // airborne foot, an overextended leg or a boot turned away from aim.
      // A heel rolling onto a planted toe is not a turn. Keep the contact
      // through the squat instead of taking repeated corrective footsteps.
      if (leg.planted && gap < .25 && rotation < .3 + .5 * crouch) continue;
      // Finish the outgoing swing before picking up the weight-bearing leg.
      // Open the stance with the foot on the inside of a turn.
      const inside = (leg.shift === 0 ? -1 : 1) * this.motion.turnRate > 0;
      const priority = gap + rotation * .1 + (leg.planted ? 0 : 1) + (inside ? .025 : 0);
      if (priority > largest) { largest = priority; next = leg; }
    }
    if (next) {
      this.stepping = next;
      this.stepStart.copy(next.plantPosition);
      this.stepRotation.copy(next.plantRotation);
      this.stepLift = Math.max(0, next.plantPosition.y - next.groundY - next.contactHeight);
      this.stepTime = 0;
    }
    this.stepTime += dt;
    const t = Math.min(1, this.stepTime / SETTLE_STEP_S);
    const blend = t * t * (3 - 2 * t);
    const stepHeight = SETTLE_STEP_HEIGHT_M + .03 * pivot;
    for (const leg of this.legs) {
      const shifting = this.stepping === leg;
      const plantedCrouch = crouch && leg.planted && !pivot;
      if (shifting) {
        const support = this.legs[0] === leg ? this.legs[1]! : this.legs[0]!;
        const stagger = this.from.subVectors(position, support.plantPosition).dot(this.forward);
        // Land a little ahead of the turn so the other boot has time to follow.
        const lead = .052 * this.motion.turnRate;
        leg.target.sub(position).setY(0).multiplyScalar(1 + .18 * pivot).applyAxisAngle(UP, lead).add(position);
        leg.targetRotation.premultiply(this.deltaRotation.setFromAxisAngle(leg.normal, lead));
        leg.target.addScaledVector(this.forward, Math.max(-.13, Math.min(.13, stagger)));
        leg.target.lerp(this.stepStart, 1 - blend);
        leg.targetRotation.slerp(this.stepRotation, 1 - blend);
      } else if (keep) {
        leg.target.copy(leg.plantPosition);
        if (plantedCrouch) {
          // Let the heel return as the knees extend, pivoting about the
          // same toe. The ankle solver below handles any remaining flex.
          this.from.copy(leg.plantPivot).applyQuaternion(leg.plantRotation);
          this.to.copy(leg.plantPivot).applyQuaternion(leg.targetRotation);
          leg.target.add(this.from.sub(this.to).setY(0));
        } else leg.targetRotation.copy(leg.plantRotation);
      }
      const ground = surfaces?.sample(leg.target.x, leg.target.z, position.y);
      leg.normal.set(ground?.normal.x ?? 0, ground?.normal.y ?? 1, ground?.normal.z ?? 0);
      this.axis.copy(leg.normal).applyQuaternion(this.footRotation.copy(leg.targetRotation).invert());
      leg.contactHeight = bootHeight(leg, this.axis) / leg.normal.y;
      leg.groundY = position.y + Math.max(-.35, Math.min(.35, (ground?.elevationM ?? position.y) - position.y));
      const landing = leg.groundY + leg.contactHeight;
      // An airborne boot only needs to come down. Adding another full arc
      // here made the foot kick upward a second time just before idle.
      leg.target.y = shifting
        ? landing + Math.max(0, stepHeight - this.stepLift) * Math.sin(Math.PI * t) + this.stepLift * (1 - t * t)
        : keep && !plantedCrouch ? Math.max(landing, leg.plantPosition.y - dt * 1.6) : landing;
      leg.planted = (!shifting || t === 1) && leg.target.y - landing < .003;
      leg.rollingPlant = false;
      leg.releaseOffset.set(0, 0, 0);
    }
    if (this.stepping) {
      const support = this.stepping === this.legs[0] ? this.legs[1]! : this.legs[0]!;
      const load = Math.sin(Math.PI * t) ** 2;
      this.from.subVectors(support.target, position).setY(0).clampLength(0, .17);
      this.weightShift.addScaledVector(this.from, (.22 + .15 * pivot) * load * (1 - Math.exp(-dt * 16)));
    }
    if (this.stepping && t === 1) {
      this.stepped = true;
      this.stepping = null;
    }
  }

  private sampleClips(dt = Infinity): void {
    // PropertyMixer skips writes when sampled values are unchanged. Restore
    // the last raw sample so procedural recoil/IK cannot compound frame to frame.
    for (const { bone, rotation } of this.sampledRotations) bone.quaternion.copy(rotation);
    this.pelvis.position.copy(this.sampledPelvisPosition);
    const motion = this.motion;
    for (const action of this.actions.values()) action.setEffectiveWeight(0);
    const idle = this.actions.get("Idle")!;
    idle.time = motion.idleTime % idle.getClip().duration;
    idle.setEffectiveWeight(1 - motion.moveWeight);
    const transition = 1 - Math.exp(-dt * 12);
    this.runBlend += (motion.runWeight - this.runBlend) * transition;
    const total = motion.forwardWeight + motion.sideWeight;
    for (const direction of ["Forward", "Backward", "Left", "Right"] as const) {
      const desired = direction === (motion.forward >= 0 ? "Forward" : "Backward") ? motion.forwardWeight
        : direction === (motion.right >= 0 ? "Right" : "Left") ? motion.sideWeight : 0;
      this.directionWeights[direction] += (desired / total - this.directionWeights[direction]) * transition;
      for (const [gait, blend] of [["Walk", 1 - this.runBlend], ["Run", this.runBlend]] as const) {
        const action = this.actions.get(gait + direction)!;
        action.time = motion.phase * action.getClip().duration;
        const weight = motion.moveWeight * this.directionWeights[direction] * blend;
        if (gait === "Walk" && direction === "Forward") {
          const patrol = this.actions.get("PatrolForward")!;
          patrol.time = motion.phase * patrol.getClip().duration;
          patrol.setEffectiveWeight(weight * this.patrolBlend);
          action.setEffectiveWeight(weight * (1 - this.patrolBlend));
        } else action.setEffectiveWeight(weight);
      }
    }
    this.mixer.update(0);
    for (const { bone, rotation } of this.sampledRotations) rotation.copy(bone.quaternion);
    this.sampledPelvisPosition.copy(this.pelvis.position);
  }

  dispose(): void {
    this.mixer.stopAllAction();
    this.mixer.uncacheRoot(this.model);
    const skeletons = new Set<SkinnedMesh["skeleton"]>();
    this.model.traverse((child) => { if (child instanceof SkinnedMesh) skeletons.add(child.skeleton); });
    for (const skeleton of skeletons) skeleton.dispose();
    for (const shadow of this.shadows) {
      shadow.removeFromParent();
      shadow.geometry.dispose();
      shadow.material.map!.dispose();
      shadow.material.dispose();
    }
  }
}

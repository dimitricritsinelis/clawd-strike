import {
  AnimationMixer, Bone, MathUtils, CanvasTexture, Mesh, MeshBasicMaterial, PlaneGeometry, Quaternion, SkinnedMesh, Vector3,
  type AnimationAction, type AnimationClip, type Object3D,
} from "three";
import type { EnemyHitDamage } from "../combat/enemyHitZone";
import type { TraversalSurfaceResolver } from "../sim/TraversalSurfaceResolver";
import type { WorldColliders } from "../sim/collision/WorldColliders";
import { RaiderFootContact } from "./RaiderFootContact";
import { RaiderFall } from "./RaiderFall";
import { RaiderPosture, type RaiderPose } from "./RaiderPosture";

const UP = new Vector3(0, 1, 0);
const FOOT_HEIGHT_M = .13;
const WALK_STRIDE_M = 1.35;
const BACKWARD_WALK_STRIDE_M = 1.1;
const RUN_STRIDE_M = 2;
const STRAFE_WALK_STRIDE_M = .6;
const STRAFE_RUN_STRIDE_M = 1.2;
const SETTLE_STEP_S = .18;
const SETTLE_STEP_HEIGHT_M = .038;

const DEG = Math.PI / 180;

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

  kick(): void {
    this.velocity += FLINCH_KICK_VELOCITY;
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
  stride = WALK_STRIDE_M;
  private previous: Vector3 | null = null;
  private previousYaw = 0;

  reset(): void {
    this.phase = this.idleTime = this.moveWeight = this.runWeight = 0;
    this.forward = 1;
    this.right = 0;
    this.forwardWeight = 1;
    this.sideWeight = 0;
    this.previousYaw = 0;
    this.speed = this.braking = this.turnSpeed = 0;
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
    this.stepped = false;
    if (!this.previous) this.previous = new Vector3();
    this.previous.copy(position);
    this.idleTime += dt;
    this.moving = grounded && distance > .0001 && distance < 1;
    const speed = this.moving ? distance / dt : 0;
    // Load the legs as the body slows, before a reversal is known. Release
    // gradually into the new stride, including a complete stop mid-step.
    const load = this.continuous && grounded ? Math.min(1, Math.max(0, (this.speed - speed) / (dt * 14))) : 0;
    this.braking += (load - this.braking) * (1 - Math.exp(-dt * (load > this.braking ? 28 : 15)));
    this.speed = speed;
    this.moveWeight += (Number(this.moving) - this.moveWeight) * (1 - Math.exp(-dt * (this.moving ? 17 : 24)));
    if (this.moving) {
      this.forward = -(Math.sin(yaw) * dx + Math.cos(yaw) * dz) / distance;
      this.right = (Math.cos(yaw) * dx - Math.sin(yaw) * dz) / distance;
      this.runWeight = Math.max(0, Math.min(1, (speed - 1.1) / 1.9));
      const walkStride = this.forward >= 0 ? WALK_STRIDE_M : BACKWARD_WALK_STRIDE_M;
      const forwardStride = walkStride + (RUN_STRIDE_M - walkStride) * this.runWeight;
      const sideStride = STRAFE_WALK_STRIDE_M + (STRAFE_RUN_STRIDE_M - STRAFE_WALK_STRIDE_M) * this.runWeight;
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
  releasingEarly: boolean; releaseOffset: Vector3; planted: boolean; shift: number; solePoints: Vector3[]; contactHeight: number;
  plantPivot: Vector3; plantPosition: Vector3; plantRotation: Quaternion; rollingPlant: boolean;
  idlePosition: Vector3; idleRotation: Quaternion; targetRotation: Quaternion;
  grip: RaiderFootContact | null; fallAxis: Vector3; fallPole: Vector3; swivel: number; groundY: number; fallLift: number;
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
  private readonly flinch = new FlinchSpring();
  private headFollow = 0;
  private hitZone: EnemyHitDamage["zone"] = "body";
  private brace = 0;
  private readonly flinchLeanAxis = new Vector3(1, 0, 0);
  private flinchTwistSign: 1 | -1 = 1;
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
  private readonly sampledPelvisPosition = new Vector3();
  private recoveryDrop = 0;
  private readonly hipOffset = new Vector3();
  private readonly filteredVelocity = new Vector3();
  private readonly weightShift = new Vector3();
  private readonly directionWeights = { Forward: 1, Backward: 0, Left: 0, Right: 0 };
  private runBlend = 0;
  private readonly high: Object3D;
  private readonly low: Object3D;
  private readonly sampledRotations: { bone: Bone; rotation: Quaternion }[];
  private readonly shadows = [contactShadow("Raider_ContactShadow"), contactShadow("Raider_ContactShadow_L")];
  private readonly posture: RaiderPosture;
  private shotAge = 1;
  private readonly hip = new Vector3();
  private readonly knee = new Vector3();
  private readonly ankle = new Vector3();
  private readonly target = new Vector3();
  private readonly axis = new Vector3();
  private readonly bend = new Vector3();
  private readonly desiredKnee = new Vector3();
  private readonly from = new Vector3();
  private readonly to = new Vector3();
  private readonly forward = new Vector3();
  private readonly normal = new Vector3();
  private readonly worldRotation = new Quaternion();
  private readonly parentRotation = new Quaternion();
  private readonly deltaRotation = new Quaternion();
  private readonly footRotation = new Quaternion();

  constructor(private readonly model: Object3D, clips: readonly AnimationClip[]) {
    this.mixer = new AnimationMixer(model);
    for (const clip of clips) {
      const action = this.mixer.clipAction(clip);
      action.play();
      action.paused = true;
      action.setEffectiveWeight(0);
      this.actions.set(clip.name, action);
    }
    for (const name of ["Idle", ...["Walk", "Run"].flatMap((gait) =>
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
        thigh: bone(`Thigh_${side}`), shin: bone(`Shin_${side}`), foot,
        target: new Vector3(), normal: UP.clone(),
        releasingEarly: false, releaseOffset: new Vector3(), planted: false, shift: i * .5,
        solePoints, contactHeight: FOOT_HEIGHT_M,
        plantPivot: new Vector3(), plantPosition: new Vector3(), plantRotation: new Quaternion(), rollingPlant: false,
        idlePosition: new Vector3(), idleRotation: new Quaternion(), targetRotation: new Quaternion(),
        grip: null, fallAxis: new Vector3(), fallPole: new Vector3(), swivel: 0, groundY: 0, fallLift: 0,
      };
    });
    const spine = model.getObjectByName("Spine");
    this.sampledRotations = [this.pelvis, ...(spine instanceof Bone ? [spine] : []),
      this.chest, ...(this.head ? [this.head] : []), ...this.posture.bones,
      ...this.legs.flatMap(({ thigh, shin, foot }) => [thigh, shin, foot])]
      .map((bone) => ({ bone, rotation: bone.quaternion.clone() }));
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
    this.reset();
    // Neutral foot lanes in model space. Use the actual bind and facing fixup.
    model.getWorldQuaternion(this.worldRotation).invert();
    for (const leg of this.legs) {
      model.worldToLocal(leg.foot.getWorldPosition(leg.idlePosition));
      leg.foot.getWorldQuaternion(leg.idleRotation).premultiply(this.worldRotation);
    }
  }

  reset(): void {
    this.fall = null;
    for (const sample of this.lastPose) sample.velocity.setScalar(0);
    for (const mesh of [this.high, this.low]) {
      if (mesh instanceof SkinnedMesh) mesh.morphTargetInfluences?.fill(0);
    }
    for (const shadow of this.shadows) {
      shadow.visible = true;
      shadow.scale.setScalar(1);
      shadow.material.opacity = 1;
    }
    this.posture.reset();
    this.flinch.reset();
    this.headFollow = this.brace = 0;
    this.hitZone = "body";
    this.stepping = null;
    this.hipOffset.set(0, 0, 0);
    this.filteredVelocity.set(0, 0, 0);
    this.weightShift.set(0, 0, 0);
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
    this.flinchTwistSign = twistSign;
    this.flinch.kick();
  }

  /** Keep live actions paused. Stopping them would restore the bind pose. */
  die(leanAxisX: number, leanAxisZ: number, headshot: boolean, twistSign: 1 | -1 = 1,
    height = 1.2, world?: WorldColliders, entrySide = 0): void {
    if (this.fall) return;
    for (const shadow of this.shadows) shadow.visible = false;
    this.axis.set(leanAxisX, 0, leanAxisZ);
    if (this.axis.lengthSq() < 1e-12) this.axis.set(1, 0, 0);
    this.normal.addVectors(this.legs[0]!.normal, this.legs[1]!.normal);
    this.fall = new RaiderFall(this.model, this.pelvis, this.chest, this.head,
      this.sampledRotations.map(({ bone }) => bone), this.filteredVelocity, this.normal,
      this.axis.clone().normalize(), headshot, twistSign, height, this.momentum, entrySide, world);
    this.fall.update(0);
    for (const leg of this.legs) {
      leg.foot.getWorldPosition(leg.target);
      leg.foot.getWorldQuaternion(leg.plantRotation);
      leg.fallLift = Math.max(0, leg.target.y - leg.groundY - leg.contactHeight);
      leg.thigh.getWorldPosition(this.hip);
      leg.fallAxis.subVectors(leg.target, this.hip).normalize();
      leg.shin.getWorldPosition(leg.fallPole).sub(this.hip);
      leg.fallPole.addScaledVector(leg.fallAxis, -leg.fallAxis.dot(leg.fallPole));
      if (leg.fallPole.lengthSq() < 1e-6) leg.fallPole.copy(this.forward);
      leg.fallPole.normalize();
      const side = leg.shift === 0 ? 1 : -1;
      leg.swivel = this.fall.swivel(leg.fallAxis, leg.fallPole, side);
      leg.grip = new RaiderFootContact(this.fall, side, leg.solePoints, this.hip, leg.shin.getWorldPosition(this.knee),
        leg.target, leg.plantRotation, this.pelvis.getWorldQuaternion(this.worldRotation), leg.fallLift);
    }
    this.fall.onLegStep = (t, side, hip, knee, ankle) => {
      this.legs[side > 0 ? 0 : 1]!.grip!.step(t, hip, knee, ankle);
    };
    if (this.fall.ground.hasSteps) this.poseContacts(0, this.fall);
  }

  isFrozen(): boolean { return this.fall !== null; }

  fadeContactShadows(opacity: number): void {
    for (const shadow of this.shadows) shadow.material.opacity = .83 * opacity;
  }

  updateFall(elapsed: number): void {
    if (!this.fall || elapsed <= 0) return;
    this.fall.update(elapsed);
    this.fall.fingers(this.high, elapsed);
    this.fall.fingers(this.low, elapsed);
    this.poseContacts(elapsed, this.fall);
    for (let i = 0; i < this.legs.length; i++) {
      const shadow = this.shadows[i]!;
      const leg = this.legs[i]!;
      leg.foot.getWorldPosition(this.ankle);
      shadow.material.opacity = this.fall.shadow(shadow, i === 0, elapsed, this.ankle, leg.grip!.lift);
    }
  }

  private poseContacts(elapsed: number, fall: RaiderFall): void {
    this.poseBoots(elapsed, fall);
    // A torso correction on a step or against cover can unseat the heel.
    // Solve from the same grip without stepping physics a second time.
    if (fall.finishContact()) {
      this.poseBoots(elapsed, fall);
      fall.finishContact(true);
    }
  }

  private poseBoots(elapsed: number, fall: RaiderFall): void {
    for (const leg of this.legs) {
      const side = leg.shift === 0 ? 1 : -1;
      const release = fall.kneeRelease(elapsed, side);
      const grip = leg.grip!;
      this.target.copy(grip.position);
      this.solveLeg(leg, release);
      leg.foot.parent!.getWorldQuaternion(this.parentRotation).invert();
      this.footRotation.copy(this.parentRotation).multiply(grip.rotation).normalize();
      const relax = MathUtils.smoothstep(grip.lift, .008, .05)
        * (1 - MathUtils.smoothstep(leg.foot.quaternion.angleTo(this.footRotation), .13, .46));
      leg.foot.quaternion.slerp(this.footRotation, 1 - relax);
      leg.foot.updateWorldMatrix(false, true);
    }
  }

  update(position: Vector3, yaw: number, dt: number, grounded: boolean,
    surfaces?: TraversalSurfaceResolver, viewerDistanceM = 0, pose?: RaiderPose): void {
    if (this.fall) return;
    const wasIdle = this.motion.moveWeight < .01;
    const wasMoving = this.motion.moving;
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
    const starting = this.motion.moving && (wasIdle || reversed);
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
        this.motion.phase = support.shift + Math.min(.32, .07 + extra * .86);
      } else {
        const stagger = this.from.subVectors(left.plantPosition, right.plantPosition).dot(this.forward);
        const support = stagger * this.motion.forward > .01 ? left : right;
        this.motion.phase = support.shift + .25;
      }
    }
    // Rephasing can change which hip is high. Ease just that discontinuity
    // out of the sampled pose, leaving travel, aim and recoil responsive.
    if (starting) this.hipOffset.add(this.sampledPelvisPosition);
    this.sampleClips(wasIdle ? Infinity : Math.min(dt, .1));
    if (starting) this.hipOffset.sub(this.sampledPelvisPosition);
    this.hipOffset.multiplyScalar(Math.exp(-dt * 24));
    this.pelvis.position.add(this.hipOffset);
    this.shotAge += Math.min(dt, .1);
    // Load the knees through a burst. Recover more slowly than the
    // barrel so the entire body doesn't bob with each round.
    const firing = this.shotAge < .2;
    this.brace += (Number(firing) - this.brace) * (1 - Math.exp(-dt * (firing ? 22 : 8)));
    this.model.updateWorldMatrix(true, true);
    this.posture.apply(pose, position, yaw, Math.min(dt, .1), this.runBlend * this.motion.moveWeight,
      this.motion.braking, this.shotAge, this.brace);
    // Hit flinch, additive on top of the sampled clip and recoil.
    this.flinch.step(Math.min(dt, .1));
    const flinch = this.flinch.amount();
    this.headFollow += (flinch - this.headFollow) * (1 - Math.exp(-Math.min(dt, .1) * 20));
    const legHit = this.hitZone === "legs";
    const headHit = this.hitZone === "head";
    if (flinch !== 0) {
      const torso = flinch * (legHit ? .28 : headHit ? .5 : 1);
      this.chest.getWorldQuaternion(this.worldRotation).invert();
      this.axis.copy(this.flinchLeanAxis).applyQuaternion(this.worldRotation);
      this.chest.rotateOnAxis(this.axis, torso * FLINCH_PITCH_RAD);
      this.axis.copy(UP).applyQuaternion(this.worldRotation);
      this.chest.rotateOnAxis(this.axis, torso * FLINCH_YAW_RAD * this.flinchTwistSign * 1.25);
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
    }
    this.filteredVelocity.lerp(this.axis, 1 - Math.exp(-dt * 10));
    this.from.subVectors(this.filteredVelocity, this.axis).multiplyScalar(.018).clampLength(0, .026);
    if (flinch > 0) {
      // Transfer the impulse into the hips while IK holds the boots.
      const shift = legHit ? .048 : headHit ? .009 : .02;
      this.from.addScaledVector(this.to.crossVectors(this.flinchLeanAxis, UP), shift * flinch);
    }
    this.weightShift.lerp(this.from, 1 - Math.exp(-dt * 16));
    for (const shadow of this.shadows) shadow.visible = grounded;
    if (grounded && !this.motion.moving) {
      this.settleFeet(position, Math.min(dt, .1), surfaces);
    } else {
      this.stepping = null;
    }
    const continuous = this.groundedLastFrame && this.motion.continuous;
    for (const leg of this.legs) {
      if (!grounded) { leg.planted = leg.rollingPlant = false; leg.releaseOffset.set(0, 0, 0); continue; }
      if (!this.motion.moving) continue;
      leg.foot.getWorldPosition(this.target);
      leg.thigh.getWorldPosition(this.hip).add(this.weightShift);
      leg.foot.getWorldQuaternion(leg.targetRotation);
      const phase = (this.motion.phase + leg.shift) % 1;
      const sideBlend = this.directionWeights.Left + this.directionWeights.Right;
      // Roll across the planted boot to absorb part of the lateral travel.
      // This lets the leading leg land closer without the cuffs crossing.
      const bank = (this.directionWeights.Left - this.directionWeights.Right) * this.motion.moveWeight;
      this.deltaRotation.setFromAxisAngle(this.forward, bank * .15 * Math.cos(phase * Math.PI * 2));
      leg.targetRotation.premultiply(this.deltaRotation);
      if (continuous) {
        // A direction change should not flatten a raised heel in one frame.
        this.footRotation.setFromUnitVectors(leg.normal, UP).multiply(leg.plantRotation);
        const ahead = this.from.subVectors(leg.plantPosition, position).dot(this.forward) * this.motion.forward;
        // When backing away from a toe plant, keep the heel up until the
        // ankle is in reach. Flattening it too early forces the hips down.
        const holdToe = leg.planted && this.motion.forward < 0 && ahead > .28;
        leg.targetRotation.copy(this.footRotation.rotateTowards(leg.targetRotation, holdToe ? 0 : dt * (7 + 10 * this.runBlend)));
      }
      this.axis.copy(UP).applyQuaternion(this.footRotation.copy(leg.targetRotation).invert());
      const footHeight = bootHeight(leg, this.axis);
      // Match the authored contact intervals: fast steps spend less of each
      // cycle planted, covering more ground without forcing a crouched split.
      const trailing = leg.shift === 0 ? this.directionWeights.Left : this.directionWeights.Right;
      const walkContact = .56 - .06 * sideBlend;
      const runContact = .32 * this.directionWeights.Forward + .35 * this.directionWeights.Backward + .27 * sideBlend - .03 * trailing;
      const stanceEnd = walkContact + (runContact - walkContact) * this.runBlend;
      // Tuck the heel after push-off and let the shin unfold into contact.
      // The correction vanishes at both ends, preserving the locked sole.
      if (phase > stanceEnd) {
        const s = (phase - stanceEnd) / (1 - stanceEnd);
        const recovery = 16 * s * s * (1 - s) * (1 - s) * this.motion.moveWeight;
        this.target.y += (.014 + .025 * this.runBlend) * recovery * this.directionWeights.Forward;
        this.target.addScaledVector(this.forward, -.043 * recovery * this.directionWeights.Forward);
      }
      // Shorten the lead step in a lateral shuffle. The trailing leg needs
      // its original lane to pass the planted ankle without clipping a cuff.
      const lead = sideBlend - trailing;
      if (lead > 0) {
        const inward = (leg.shift === 0 ? -1 : 1) * lead * lead * this.motion.moveWeight;
        this.axis.set(-this.forward.z, 0, this.forward.x);
        this.target.addScaledVector(this.axis, inward * (.047 - .043 * this.runBlend));
      }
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
      // If the leading boot is recovering when a peek brakes, land it
      // beside the hip before reversing. The other foot is free to push off.
      const catching = sideBlend > .65 && trailing < .25 && this.motion.braking > .25;
      const brace = catching && this.motion.speed < .8;
      let stance = brace || phase < stanceEnd || (phase > .94 && (touching || leg.rollingPlant));
      let lift = 0;
      if (!stance || !continuous || starting) leg.releasingEarly = false;
      if (stance) {
        // Contact belongs to the foot, even while the clips crossfade through
        // a reversal. Pivot around the same sole point in both resolved poses.
        // As the runner brakes, the longer walk contact can catch up with
        // a boot that just lifted. Reuse its position on this late contact.
        if (continuous && (leg.planted || leg.releasingEarly || brace || starting || !wasMoving || (phase > .25 && phase < .6))) {
          this.footRotation.copy(leg.targetRotation).premultiply(this.deltaRotation.setFromUnitVectors(UP, leg.normal));
          this.from.copy(leg.plantPivot).applyQuaternion(leg.plantRotation).add(leg.plantPosition);
          this.to.copy(leg.plantPivot).applyQuaternion(this.footRotation);
          this.target.x = this.from.x - this.to.x;
          this.target.z = this.from.z - this.to.z;
        }
        leg.foot.getWorldPosition(leg.releaseOffset);
        leg.releaseOffset.subVectors(this.target, leg.releaseOffset);
        leg.releaseOffset.y = 0;
      } else {
        // Let the toe leave the floor before unwinding the plant correction.
        // The offset must be gone at touchdown, even on a short running step.
        const swing = (phase - stanceEnd) / (1 - stanceEnd);
        const residual = 1 - swing * swing * (3 - 2 * swing);
        const clearance = this.target.y - position.y - footHeight;
        if (!continuous) leg.releaseOffset.set(0, 0, 0);
        else if ((starting || !wasMoving) && residual > .1) {
          leg.releaseOffset.subVectors(leg.plantPosition, this.target).multiplyScalar(1 / residual);
          leg.releaseOffset.y = (leg.plantPosition.y - leg.groundY - leg.contactHeight - clearance) / residual;
        }
        this.target.addScaledVector(leg.releaseOffset, residual);
        // Blending opposite thigh rotations can lower a swinging boot all
        // the way to the floor. Preserve clearance between the two contacts.
        lift = Math.max(.10 * swing * (1 - swing) * this.motion.moveWeight, clearance + leg.releaseOffset.y * residual);
        if (catching) {
          this.axis.set(-this.forward.z, 0, this.forward.x).multiplyScalar(leg.shift === 0 ? 1 : -1);
          const span = this.from.subVectors(this.target, position).dot(this.axis);
          this.target.addScaledVector(this.axis, Math.max(0, .19 - span) * this.motion.braking ** 2);
          lift *= Math.min(1, (this.motion.speed - .8) / .7);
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
      if (!stance) lift = Math.max(lift, .003);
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
    if (!grounded) return;

    // Flex into the loaded part of each step, before the pelvis rises over it.
    const load = .5 + .5 * Math.cos(4 * Math.PI * (this.motion.phase - .08));
    const compression = legHit ? .085 : headHit ? .012 : .023;
    let pelvisDrop = compression * Math.max(0, this.headFollow) + .03 * this.brace + .026 * this.motion.braking
      + .008 * load * this.motion.moveWeight * this.directionWeights.Forward;
    for (const leg of this.legs) {
      this.target.copy(leg.target);
      leg.thigh.getWorldPosition(this.hip);
      leg.shin.getWorldPosition(this.knee);
      leg.foot.getWorldPosition(this.ankle);
      // Leave some knee flexion instead of reaching the straight-leg singularity.
      const reach = this.hip.distanceTo(this.knee) + this.knee.distanceTo(this.ankle) - .005;
      this.hip.add(this.weightShift);
      const horizontalSq = (this.hip.x - this.target.x) ** 2 + (this.hip.z - this.target.z) ** 2;
      pelvisDrop = Math.max(pelvisDrop, this.hip.y - this.target.y - Math.sqrt(Math.max(0, reach * reach - horizontalSq)));
    }
    // Drop immediately to reach a downhill plant. Recover over several
    // frames so a released boot cannot snap the hips back up.
    this.pelvis.getWorldPosition(this.target).add(this.weightShift);
    this.recoveryDrop = Math.max(Math.min(.18, pelvisDrop), continuous ? this.recoveryDrop * Math.exp(-dt * 15) : 0);
    this.target.y -= this.recoveryDrop;
    this.pelvis.position.copy(this.pelvis.parent!.worldToLocal(this.target));
    this.pelvis.updateWorldMatrix(false, true);
    for (const leg of this.legs) {
      this.target.copy(leg.target);
      this.solveLeg(leg);
      leg.foot.getWorldPosition(leg.plantPosition);
      // Keep the requested orientation. Repeated matrix decomposition drifts
      // under a stationary parent, eventually triggering a false turn step.
      leg.plantRotation.copy(leg.targetRotation).normalize();
    }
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

  /** A stationary root can still be turning. Keep one boot in world space and
   * step the other to its neutral lane instead of dragging both through idle. */
  private settleFeet(position: Vector3, dt: number, surfaces?: TraversalSurfaceResolver): void {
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
      if (!keep || this.stepping) continue;
      const gap = Math.hypot(leg.target.x - leg.plantPosition.x, leg.target.z - leg.plantPosition.z);
      const rotation = leg.plantRotation.angleTo(leg.targetRotation);
      // A staggered stance is useful on a quick restart. Replant only an
      // airborne foot, an overextended leg or a boot turned away from aim.
      if (leg.planted && gap < .22 && rotation < .3) continue;
      // Finish the outgoing swing before picking up the weight-bearing leg.
      const priority = gap + rotation * .1 + (leg.planted ? 0 : 1);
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
    for (const leg of this.legs) {
      const shifting = this.stepping === leg;
      if (shifting) {
        const support = this.legs[0] === leg ? this.legs[1]! : this.legs[0]!;
        const stagger = this.from.subVectors(position, support.plantPosition).dot(this.forward);
        leg.target.addScaledVector(this.forward, Math.max(-.13, Math.min(.13, stagger)));
        leg.target.lerp(this.stepStart, 1 - blend);
        leg.targetRotation.slerp(this.stepRotation, 1 - blend);
      } else if (keep) {
        leg.target.copy(leg.plantPosition);
        leg.targetRotation.copy(leg.plantRotation);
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
        ? landing + Math.max(0, SETTLE_STEP_HEIGHT_M - this.stepLift) * Math.sin(Math.PI * t) + this.stepLift * (1 - t * t)
        : keep ? Math.max(landing, leg.plantPosition.y - dt * 1.6) : landing;
      leg.planted = (!shifting || t === 1) && leg.target.y - landing < .003;
      leg.rollingPlant = false;
      leg.releaseOffset.set(0, 0, 0);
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
        action.setEffectiveWeight(motion.moveWeight * this.directionWeights[direction] * blend);
      }
    }
    this.mixer.update(0);
    for (const { bone, rotation } of this.sampledRotations) rotation.copy(bone.quaternion);
    this.sampledPelvisPosition.copy(this.pelvis.position);
  }

  private rotateBone(bone: Bone, from: Vector3, to: Vector3): void {
    this.deltaRotation.setFromUnitVectors(from.normalize(), to.normalize());
    bone.getWorldQuaternion(this.worldRotation);
    bone.parent!.getWorldQuaternion(this.parentRotation).invert();
    bone.quaternion.copy(this.parentRotation).multiply(this.deltaRotation).multiply(this.worldRotation);
    bone.updateWorldMatrix(false, true);
  }

  private solveLeg(leg: Leg, release = 0): void {
    leg.thigh.getWorldPosition(this.hip);
    leg.shin.getWorldPosition(this.knee);
    leg.foot.getWorldPosition(this.ankle);
    const upper = this.hip.distanceTo(this.knee);
    const lower = this.knee.distanceTo(this.ankle);
    this.axis.subVectors(this.target, this.hip);
    const distance = Math.max(Math.abs(upper - lower) + .0001, Math.min(this.axis.length(), upper + lower - .0001));
    this.axis.normalize();
    const along = (upper * upper - lower * lower + distance * distance) / (2 * distance);
    // Preserve the authored knee pole, including the strafe hip turn. Forcing
    // every knee toward aim erases lower-body direction during foot correction.
    if (this.fall) {
      // Transport the impact pose as the hip moves past the planted ankle.
      // Projecting a rotating thigh here flips the knee near full extension.
      this.deltaRotation.setFromUnitVectors(leg.fallAxis, this.axis);
      this.bend.copy(leg.fallPole).applyQuaternion(this.deltaRotation);
      this.bend.applyAxisAngle(this.axis, leg.swivel * release);
      const guide = this.from.subVectors(leg.grip!.knee, this.hip).projectOnPlane(this.axis);
      if (guide.lengthSq() > .001) this.bend.lerp(guide.normalize(), 1 - MathUtils.smoothstep(distance, .30, .61));
    } else {
      // Recover the pole relative to the *authored* ankle first. Projecting
      // the thigh directly onto a far-away foot anchor can reverse the knee
      // as the mixer fades into a straight standing pose.
      this.from.subVectors(this.ankle, this.hip).normalize();
      this.bend.subVectors(this.knee, this.hip);
      this.bend.addScaledVector(this.from, -this.bend.dot(this.from));
    }
    this.bend.addScaledVector(this.axis, -this.bend.dot(this.axis));
    if (this.bend.lengthSq() < .000001) {
      this.bend.copy(this.forward).addScaledVector(this.axis, -this.forward.dot(this.axis));
    }
    this.bend.normalize();
    const radius = Math.sqrt(Math.max(0, upper * upper - along * along));
    this.desiredKnee.copy(this.hip).addScaledVector(this.axis, along).addScaledVector(this.bend, radius);
    this.fall?.kneeContact(this.desiredKnee, this.hip, this.target, upper, lower, leg.shift === 0 ? 1 : -1);
    if (this.fall) {
      // At deep flexion the criterion is proximity to the physical knee.
      // Release the foot instead of pulling the knee through a singularity.
      const simulated = leg.grip!.knee;
      this.from.subVectors(this.desiredKnee, simulated);
      // A wall can stop the hip while the heel is still sliding. Keep
      // the knee on its simulated path rather than pivoting across the shin.
      const travel = this.fall.blockedStride ? .07 : .32;
      const tolerance = .028 + travel * MathUtils.smoothstep(distance, .13, .41);
      if (this.from.lengthSq() > tolerance * tolerance) {
        this.desiredKnee.copy(simulated).add(this.from.setLength(tolerance));
        this.from.subVectors(this.desiredKnee, this.hip).setLength(upper);
        this.desiredKnee.copy(this.hip).add(this.from);
        this.from.subVectors(this.target, this.desiredKnee);
        const height = MathUtils.clamp(this.from.y, -.98 * lower, .98 * lower);
        this.from.setY(0).setLength(Math.sqrt(lower*lower - height*height)).y = height;
        this.target.copy(this.desiredKnee).add(this.from);
      }
    }
    this.rotateBone(leg.thigh, this.from.subVectors(this.knee, this.hip), this.to.subVectors(this.desiredKnee, this.hip));
    leg.shin.getWorldPosition(this.knee);
    leg.foot.getWorldPosition(this.ankle);
    this.rotateBone(leg.shin, this.from.subVectors(this.ankle, this.knee), this.to.subVectors(this.target, this.knee));
    // The foot follows the shin once the stance releases. Keeping a world-space
    // sole orientation through the fall folds the ankle back over the trouser cuff.
    if (this.fall) return;
    leg.foot.parent!.getWorldQuaternion(this.parentRotation).invert();
    leg.foot.quaternion.copy(this.parentRotation).multiply(leg.targetRotation).normalize();
    leg.foot.updateWorldMatrix(false, true);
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

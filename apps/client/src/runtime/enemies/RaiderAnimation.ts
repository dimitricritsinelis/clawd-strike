import {
  AnimationMixer, Bone, CanvasTexture, Mesh, MeshBasicMaterial, PlaneGeometry, Quaternion, SkinnedMesh, Vector3,
  type AnimationAction, type AnimationClip, type Object3D,
} from "three";
import type { TraversalSurfaceResolver } from "../sim/TraversalSurfaceResolver";

const UP = new Vector3(0, 1, 0);
const FOOT_HEIGHT_M = .13;
const WALK_STRIDE_M = 1.35;
const BACKWARD_WALK_STRIDE_M = 1.1;
const RUN_STRIDE_M = 2;
const STRAFE_WALK_STRIDE_M = .6;
const STRAFE_RUN_STRIDE_M = 1.2;
const SETTLE_STEP_S = .18;
const SETTLE_STEP_HEIGHT_M = .065;

const DEG = Math.PI / 180;

// Hit flinch: an additive chest rotation (rig) or root tilt (non-rigged
// fallback), driven by an underdamped spring so it snaps and settles in ~0.1 s.
const FLINCH_OMEGA = 30;
const FLINCH_ZETA = .5;
/** Lean along the bullet's travel direction (the chest pitches away from the shooter). */
export const FLINCH_PITCH_RAD = 6 * DEG;
/** Twist about the vertical axis, turning the chest away from the shooter. */
export const FLINCH_YAW_RAD = 4 * DEG;
/** Head thrown back along the shot on a killing headshot. */
export const HEADSHOT_HEAD_SNAP_RAD = 15 * DEG;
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
  private previous: Vector3 | null = null;

  reset(): void {
    this.phase = this.idleTime = this.moveWeight = this.runWeight = 0;
    this.forward = 1;
    this.right = 0;
    this.forwardWeight = 1;
    this.sideWeight = 0;
    this.moving = this.continuous = this.stepped = false;
    this.previous = null;
  }

  update(position: Vector3, yaw: number, deltaSeconds: number, grounded: boolean): boolean {
    if (!Number.isFinite(deltaSeconds) || deltaSeconds <= 0) return false;
    const dt = Math.min(deltaSeconds, .1);
    const dx = this.previous ? position.x - this.previous.x : 0;
    const dz = this.previous ? position.z - this.previous.z : 0;
    const distance = Math.hypot(dx, dz);
    this.continuous = !!this.previous && distance < 1 && Math.abs(position.y - this.previous.y) < .5;
    this.stepped = false;
    if (!this.previous) this.previous = new Vector3();
    this.previous.copy(position);
    this.idleTime += dt;
    this.moving = grounded && distance > .0001 && distance < 1;
    this.moveWeight += ((this.moving ? 1 : 0) - this.moveWeight) * (1 - Math.exp(-dt * 24));
    if (this.moving) {
      this.forward = -(Math.sin(yaw) * dx + Math.cos(yaw) * dz) / distance;
      this.right = (Math.cos(yaw) * dx - Math.sin(yaw) * dz) / distance;
      this.runWeight = Math.max(0, Math.min(1, (distance / dt - 1.1) / 1.9));
      const walkStride = this.forward >= 0 ? WALK_STRIDE_M : BACKWARD_WALK_STRIDE_M;
      const forwardStride = walkStride + (RUN_STRIDE_M - walkStride) * this.runWeight;
      const sideStride = STRAFE_WALK_STRIDE_M + (STRAFE_RUN_STRIDE_M - STRAFE_WALK_STRIDE_M) * this.runWeight;
      // Side steps have shorter travel. Weight by cycles/metre so diagonal
      // blends still match displacement on both axes without sliding.
      const forwardCycles = Math.abs(this.forward) / forwardStride;
      const sideCycles = Math.abs(this.right) / sideStride;
      const cycles = forwardCycles + sideCycles;
      this.forwardWeight = forwardCycles / cycles;
      this.sideWeight = sideCycles / cycles;
      const next = this.phase + distance * cycles;
      this.stepped = Math.floor(next * 2) !== Math.floor(this.phase * 2);
      this.phase = next % 1;
    }
    return true;
  }
}

type Leg = {
  thigh: Bone; shin: Bone; foot: Bone; anchor: Vector3; target: Vector3; normal: Vector3;
  releaseOffset: Vector3; planted: boolean; shift: number; solePoints: Vector3[]; contactHeight: number;
  plantPivot: Vector3; plantPosition: Vector3; plantRotation: Quaternion; rollingPlant: boolean;
  idlePosition: Vector3; idleRotation: Quaternion; targetRotation: Quaternion;
  fallAxis: Vector3; fallPole: Vector3; groundY: number; fallLift: number;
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

function contactShadow(): Mesh<PlaneGeometry, MeshBasicMaterial> {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext("2d")!;
  const gradient = ctx.createRadialGradient(32,32,3,32,32,32);
  gradient.addColorStop(0,"rgba(0,0,0,.48)");
  gradient.addColorStop(.4,"rgba(0,0,0,.28)");
  gradient.addColorStop(1,"rgba(0,0,0,0)");
  ctx.fillStyle = gradient;
  ctx.fillRect(0,0,64,64);
  const mesh = new Mesh(new PlaneGeometry(.7,.65), new MeshBasicMaterial({
    map:new CanvasTexture(canvas), transparent:true, depthWrite:false,
    polygonOffset:true, polygonOffsetFactor:-1, polygonOffsetUnits:-1,
  }));
  mesh.name = "Raider_ContactShadow";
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
  private readonly flinchLeanAxis = new Vector3(1, 0, 0);
  private flinchTwistSign: 1 | -1 = 1;
  /** Stop the live mixer at death. The fall starts from that exact pose. */
  private frozen = false;
  private readonly fallPose: { bone: Bone; rotation: Quaternion }[];
  private readonly fallPelvis = new Vector3();
  private readonly fallDown = new Vector3();
  private readonly fallBend = new Vector3();
  private readonly fallTwist = new Vector3();
  private fallForward = 0;
  private groundedLastFrame = false;
  private stepping: Leg | null = null;
  private readonly stepStart = new Vector3();
  private readonly stepRotation = new Quaternion();
  private stepTime = 0;
  private readonly sampledPelvisPosition = new Vector3();
  private readonly directionWeights = { Forward: 1, Backward: 0, Left: 0, Right: 0 };
  private runBlend = 0;
  private readonly high: Object3D;
  private readonly low: Object3D;
  private readonly sampledRotations: { bone: Bone; rotation: Quaternion }[];
  private readonly shadow = contactShadow();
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
        anchor: new Vector3(), target: new Vector3(), normal: UP.clone(),
        releaseOffset: new Vector3(), planted: false, shift: i * .5,
        solePoints, contactHeight: FOOT_HEIGHT_M,
        plantPivot: new Vector3(), plantPosition: new Vector3(), plantRotation: new Quaternion(), rollingPlant: false,
        idlePosition: new Vector3(), idleRotation: new Quaternion(), targetRotation: new Quaternion(),
        fallAxis: new Vector3(), fallPole: new Vector3(), groundY: 0, fallLift: 0,
      };
    });
    this.sampledRotations = [this.chest, ...(this.head ? [this.head] : []), ...this.legs.flatMap(({ thigh, shin, foot }) => [thigh, shin, foot])]
      .map((bone) => ({ bone, rotation: bone.quaternion.clone() }));
    this.fallPose = this.sampledRotations.map(({ bone }) => ({ bone, rotation: new Quaternion() }));
    // The bind-pose box cannot cull a posed limb or its shadow correctly.
    model.traverse((child) => {
      if (child instanceof SkinnedMesh) child.frustumCulled = false;
      if (child instanceof Mesh) child.receiveShadow = true;
    });
    // ponytail: contact shadows ground moving raiders while the sun shadow map
    // stays cached; use a dynamic character shadow pass for long cast shadows.
    model.add(this.shadow);
    this.reset();
    // Neutral foot lanes in model space. Use the actual bind and facing fixup.
    model.getWorldQuaternion(this.worldRotation).invert();
    for (const leg of this.legs) {
      model.worldToLocal(leg.foot.getWorldPosition(leg.idlePosition));
      leg.foot.getWorldQuaternion(leg.idleRotation).premultiply(this.worldRotation);
    }
  }

  reset(): void {
    this.frozen = false;
    this.shadow.visible = true;
    this.flinch.reset();
    this.headFollow = 0;
    this.stepping = null;
    this.stepped = this.groundedLastFrame = false;
    this.motion.reset();
    this.shotAge = 1;
    for (const leg of this.legs) { leg.planted = leg.rollingPlant = false; leg.releaseOffset.set(0, 0, 0); }
    this.sampleClips();
  }

  shoot(): void { this.shotAge = 0; }

  /** Flinch along a world lean axis (see resolveHitReactionFrame). */
  hit(leanAxisX: number, leanAxisZ: number, twistSign: 1 | -1): void {
    if (this.frozen) return;
    this.flinchLeanAxis.set(leanAxisX, 0, leanAxisZ);
    if (this.flinchLeanAxis.lengthSq() < 1e-12) return;
    this.flinchLeanAxis.normalize();
    this.flinchTwistSign = twistSign;
    this.flinch.kick();
  }

  /** Keep live actions paused. Stopping them would restore the bind pose. */
  die(leanAxisX: number, leanAxisZ: number, headshot: boolean, twistSign: 1 | -1 = 1): void {
    if (this.frozen) return;
    this.frozen = true;
    // The contact shadow is a child of the model, so the root fall would tip
    // it on edge at the feet; update() no longer runs to re-ground it.
    this.shadow.visible = false;
    this.axis.set(leanAxisX, 0, leanAxisZ);
    if (this.axis.lengthSq() < 1e-12) this.axis.set(1, 0, 0);
    this.axis.normalize();
    this.flinchTwistSign = twistSign;
    this.fallForward = Math.max(0, this.forward.dot(this.to.crossVectors(this.axis, UP)));
    this.chest.getWorldQuaternion(this.worldRotation).invert();
    this.fallBend.copy(this.axis).applyQuaternion(this.worldRotation);
    this.fallTwist.copy(UP).applyQuaternion(this.worldRotation);
    if (headshot && this.head) {
      this.head.getWorldQuaternion(this.worldRotation).invert();
      this.head.rotateOnAxis(this.axis.applyQuaternion(this.worldRotation), HEADSHOT_HEAD_SNAP_RAD);
      this.head.updateWorldMatrix(false, true);
    }
    for (const { bone, rotation } of this.fallPose) rotation.copy(bone.quaternion);
    this.fallPelvis.copy(this.pelvis.position);
    this.pelvis.parent!.getWorldQuaternion(this.worldRotation).invert();
    this.fallDown.copy(UP).negate().applyQuaternion(this.worldRotation);
    for (const leg of this.legs) {
      leg.foot.getWorldPosition(leg.target);
      leg.fallLift = Math.max(0, leg.target.y - leg.groundY - leg.contactHeight);
      leg.thigh.getWorldPosition(this.hip);
      leg.fallAxis.subVectors(leg.target, this.hip).normalize();
      leg.shin.getWorldPosition(leg.fallPole).sub(this.hip);
      leg.fallPole.addScaledVector(leg.fallAxis, -leg.fallAxis.dot(leg.fallPole));
      if (leg.fallPole.lengthSq() < 1e-6) leg.fallPole.copy(this.forward);
      leg.fallPole.normalize();
    }
  }

  isFrozen(): boolean { return this.frozen; }

  /** Lower the hips before the shoulders land. Feet stay behind as the root tips. */
  updateFall(elapsed: number): void {
    if (!this.frozen || elapsed <= 0) return;
    for (const { bone, rotation } of this.fallPose) bone.quaternion.copy(rotation);
    const t = Math.min(1, elapsed / .3);
    const buckle = t * t * (3 - 2 * t);
    const impact = Math.sin(Math.min(1, elapsed / .19) * Math.PI);
    this.pelvis.position.copy(this.fallPelvis).addScaledVector(this.fallDown, .21 * buckle);
    this.chest.rotateOnAxis(this.fallBend, (9 * impact - 11 * buckle) * DEG);
    this.chest.rotateOnAxis(this.fallTwist, 13 * DEG * buckle * this.flinchTwistSign);
    this.model.updateWorldMatrix(true, true);
    for (const leg of this.legs) {
      this.target.copy(leg.target);
      // When falling forward, let the knees open as they approach the floor.
      const turnOut = this.fallForward * buckle * (leg.shift === 0 ? 1 : -1);
      this.solveLeg(leg, turnOut * 83 * DEG);
      // Let a raised boot come down. As the toes turn up, ground the new heel
      // contact instead of burying it at the old flat-sole height.
      leg.foot.getWorldQuaternion(this.footRotation).invert();
      this.axis.copy(leg.normal).applyQuaternion(this.footRotation);
      this.target.y = leg.groundY + bootHeight(leg, this.axis) / leg.normal.y + leg.fallLift * (1 - buckle);
      this.solveLeg(leg, turnOut * 83 * DEG);
    }
  }

  update(position: Vector3, yaw: number, dt: number, grounded: boolean,
    surfaces?: TraversalSurfaceResolver, viewerDistanceM = 0): void {
    if (this.frozen) return;
    const wasIdle = this.motion.moveWeight < .01;
    this.stepped = false;
    if (!this.motion.update(position, yaw, dt, grounded)) return;
    // Hysteresis avoids silhouette flicker while crossing the 12 m LOD boundary.
    if (viewerDistanceM < 11) this.high.visible = true;
    if (viewerDistanceM > 13) this.high.visible = false;
    this.low.visible = !this.high.visible;
    // Starting a strafe needs its landing lanes immediately; only crossfade
    // directions when there is an outgoing gait to transition from.
    this.sampleClips(wasIdle ? Infinity : Math.min(dt, .1));
    this.shotAge += Math.min(dt, .1);
    const recoil = Math.exp(-this.shotAge * 28) * .025;
    this.model.updateWorldMatrix(true, true);
    // Bone roll is arbitrary. Pitch around the character's lateral axis,
    // expressed in chest space, rather than twisting around a local bone axis.
    this.model.getWorldQuaternion(this.worldRotation);
    this.axis.set(0, 0, 1).applyQuaternion(this.worldRotation);
    this.chest.getWorldQuaternion(this.worldRotation).invert();
    this.axis.applyQuaternion(this.worldRotation);
    this.chest.rotateOnAxis(this.axis, recoil);
    // Hit flinch, additive on top of the sampled clip and recoil.
    this.flinch.step(Math.min(dt, .1));
    const flinch = this.flinch.amount();
    this.headFollow += (flinch - this.headFollow) * (1 - Math.exp(-Math.min(dt, .1) * 20));
    if (flinch !== 0) {
      this.chest.getWorldQuaternion(this.worldRotation).invert();
      this.axis.copy(this.flinchLeanAxis).applyQuaternion(this.worldRotation);
      this.chest.rotateOnAxis(this.axis, flinch * FLINCH_PITCH_RAD);
      this.axis.copy(UP).applyQuaternion(this.worldRotation);
      this.chest.rotateOnAxis(this.axis, flinch * FLINCH_YAW_RAD * this.flinchTwistSign);
    }
    this.chest.updateWorldMatrix(false, true);
    if (this.head && Math.abs(this.headFollow - flinch) > .001) {
      // The head initially lags the chest, then follows through as it recovers.
      this.head.getWorldQuaternion(this.worldRotation).invert();
      this.axis.copy(this.flinchLeanAxis).applyQuaternion(this.worldRotation);
      this.head.rotateOnAxis(this.axis, (this.headFollow - flinch) * 5 * DEG);
      this.head.updateWorldMatrix(false, true);
    }
    this.model.getWorldQuaternion(this.worldRotation);
    this.forward.set(1, 0, 0).applyQuaternion(this.worldRotation);
    this.shadow.visible = grounded;
    const rootGround = surfaces?.sample(position.x, position.z, position.y);
    this.normal.set(rootGround?.normal.x ?? 0, rootGround?.normal.y ?? 1, rootGround?.normal.z ?? 0);
    this.normal.applyQuaternion(this.worldRotation.invert());
    this.shadow.quaternion.setFromUnitVectors(this.axis.set(0,0,1),this.normal);
    if (grounded && !this.motion.moving) {
      this.settleFeet(position, Math.min(dt, .1), surfaces);
    } else {
      this.stepping = null;
    }
    this.groundedLastFrame = grounded;
    for (const leg of this.legs) {
      if (!grounded) { leg.planted = leg.rollingPlant = false; leg.releaseOffset.set(0, 0, 0); continue; }
      if (!this.motion.moving) continue;
      leg.foot.getWorldPosition(this.target);
      let footHeight = FOOT_HEIGHT_M;
      if (this.directionWeights.Forward > .001) {
        // Forward heel/toe roll changes ankle clearance. Ground the rigid boot
        // surface, rather than forcing the rolling ankle back to a fixed height.
        leg.foot.getWorldQuaternion(this.footRotation).invert();
        this.axis.copy(UP).applyQuaternion(this.footRotation);
        footHeight = bootHeight(leg, this.axis);
      }
      const phase = (this.motion.phase + leg.shift) % 1;
      // A reversal must finish transferring weight before taking a new plant;
      // an anchor from the outgoing stride is soon beyond the new leg's reach.
      const directionWeight = this.directionWeights[this.motion.forward >= 0 ? "Forward" : "Backward"]
        + this.directionWeights[this.motion.right >= 0 ? "Right" : "Left"];
      // Match the authored contact intervals: fast steps spend less of each
      // cycle planted, covering more ground without forcing a crouched split.
      const sideBlend = this.directionWeights.Left + this.directionWeights.Right;
      const trailing = leg.shift === 0 ? this.directionWeights.Left : this.directionWeights.Right;
      const walkContact = .5 - .15 * trailing;
      const runContact = .32 * this.directionWeights.Forward + .35 * this.directionWeights.Backward + .27 * sideBlend - .03 * trailing;
      const stanceEnd = walkContact + (runContact - walkContact) * this.runBlend;
      const stance = this.motion.moveWeight > .9 && directionWeight > .9 && phase <= stanceEnd
        && (this.directionWeights.Forward < .001 || this.target.y - position.y - footHeight < .003);
      const rollingPlant = stance && this.directionWeights.Forward > .001;
      if (stance) {
        if (rollingPlant) {
          // Keep the supporting surface point still, not the ankle. Switching
          // from heel to forefoot rebases on the previous resolved pose, so the
          // ankle can roll continuously without snapping to a new anchor.
          if (leg.planted && leg.rollingPlant && leg.plantPosition.distanceTo(this.target) < .6) {
            const ground = surfaces?.sample(this.target.x, this.target.z, position.y);
            this.normal.set(ground?.normal.x ?? 0, ground?.normal.y ?? 1, ground?.normal.z ?? 0);
            leg.foot.getWorldQuaternion(this.footRotation);
            this.deltaRotation.setFromUnitVectors(UP, this.normal);
            this.footRotation.premultiply(this.deltaRotation);
            leg.anchor.copy(leg.plantPivot).applyQuaternion(leg.plantRotation).add(leg.plantPosition);
            this.to.copy(leg.plantPivot).applyQuaternion(this.footRotation);
            this.target.x = leg.anchor.x - this.to.x;
            this.target.z = leg.anchor.z - this.to.z;
          }
        } else {
          if (!leg.planted || leg.rollingPlant || leg.anchor.distanceTo(this.target) > .6) leg.anchor.copy(this.target);
          this.target.x = leg.anchor.x;
          this.target.z = leg.anchor.z;
        }
        leg.foot.getWorldPosition(leg.releaseOffset);
        leg.releaseOffset.subVectors(this.target, leg.releaseOffset);
        leg.releaseOffset.y = 0;
      } else {
        // Carry the planting correction into swing, then release it
        // continuously instead of snapping back to the sampled clip.
        leg.releaseOffset.multiplyScalar(Math.exp(-Math.min(dt, .1) * 12));
        this.target.add(leg.releaseOffset);
      }
      if (stance && !leg.planted) this.stepped = true;
      leg.planted = stance;
      leg.rollingPlant = rollingPlant;
      const ground = surfaces?.sample(this.target.x, this.target.z, position.y);
      const groundY = ground?.elevationM ?? position.y;
      const lift = stance ? 0 : Math.max(0, this.target.y - position.y - footHeight);
      leg.contactHeight = footHeight / (this.directionWeights.Forward > .001 ? ground?.normal.y ?? 1 : 1);
      leg.groundY = position.y + Math.max(-.35, Math.min(.35, groundY - position.y));
      this.target.y = leg.groundY + leg.contactHeight + lift;
      leg.target.copy(this.target);
      leg.normal.set(ground?.normal.x ?? 0, ground?.normal.y ?? 1, ground?.normal.z ?? 0);
      leg.foot.getWorldQuaternion(leg.targetRotation).premultiply(this.deltaRotation.setFromUnitVectors(UP, leg.normal));
    }
    if (!grounded) return;
    let pelvisDrop = .023 * Math.max(0, this.headFollow);
    for (const leg of this.legs) {
      this.target.copy(leg.target);
      leg.thigh.getWorldPosition(this.hip);
      leg.shin.getWorldPosition(this.knee);
      leg.foot.getWorldPosition(this.ankle);
      // Leave some knee flexion instead of reaching the straight-leg singularity.
      const reach = this.hip.distanceTo(this.knee) + this.knee.distanceTo(this.ankle) - .005;
      const horizontalSq = (this.hip.x - this.target.x) ** 2 + (this.hip.z - this.target.z) ** 2;
      pelvisDrop = Math.max(pelvisDrop, this.hip.y - this.target.y - Math.sqrt(Math.max(0, reach * reach - horizontalSq)));
    }
    // Lower the render rig to reach a downhill plant. Preserve swing height.
    this.pelvis.getWorldPosition(this.target);
    this.target.y -= Math.min(.18, pelvisDrop);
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
      if (gap < .045 && rotation < .3) continue;
      // Finish the outgoing swing before picking up the weight-bearing leg.
      const priority = gap + rotation * .1 + (leg.planted ? 0 : 1);
      if (priority > largest) { largest = priority; next = leg; }
    }
    if (next) {
      this.stepping = next;
      this.stepStart.copy(next.plantPosition);
      this.stepRotation.copy(next.plantRotation);
      this.stepTime = 0;
    }
    this.stepTime += dt;
    const t = Math.min(1, this.stepTime / SETTLE_STEP_S);
    const blend = t * t * (3 - 2 * t);
    for (const leg of this.legs) {
      const shifting = this.stepping === leg;
      if (shifting) {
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
      leg.target.y = shifting
        ? landing + SETTLE_STEP_HEIGHT_M * Math.sin(Math.PI * t) + Math.max(0, this.stepStart.y - landing) * (1 - blend)
        : keep ? Math.max(landing, leg.plantPosition.y - dt * 1.6) : landing;
      leg.planted = (!shifting || t === 1) && leg.target.y - landing < .003;
      leg.rollingPlant = false;
      leg.anchor.copy(leg.target);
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
    const transition = 1 - Math.exp(-dt * 8);
    this.runBlend += (motion.runWeight - this.runBlend) * transition;
    for (const direction of ["Forward", "Backward", "Left", "Right"] as const) {
      const desired = direction === (motion.forward >= 0 ? "Forward" : "Backward") ? motion.forwardWeight
        : direction === (motion.right >= 0 ? "Right" : "Left") ? motion.sideWeight : 0;
      this.directionWeights[direction] += (desired - this.directionWeights[direction]) * transition;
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

  private solveLeg(leg: Leg, turnOut = 0): void {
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
    if (this.frozen) {
      // Transport the impact pose as the hip moves past the planted ankle.
      // Projecting a rotating thigh here flips the knee near full extension.
      this.deltaRotation.setFromUnitVectors(leg.fallAxis, this.axis);
      this.bend.copy(leg.fallPole).applyQuaternion(this.deltaRotation).applyAxisAngle(this.axis, turnOut);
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
    this.desiredKnee.copy(this.hip).addScaledVector(this.axis, along)
      .addScaledVector(this.bend, Math.sqrt(Math.max(0, upper * upper - along * along)));
    this.rotateBone(leg.thigh, this.from.subVectors(this.knee, this.hip), this.to.subVectors(this.desiredKnee, this.hip));
    leg.shin.getWorldPosition(this.knee);
    leg.foot.getWorldPosition(this.ankle);
    this.rotateBone(leg.shin, this.from.subVectors(this.ankle, this.knee), this.to.subVectors(this.target, this.knee));
    // The foot follows the shin once the stance releases. Keeping a world-space
    // sole orientation through the fall folds the ankle back over the trouser cuff.
    if (this.frozen) return;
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
    this.shadow.removeFromParent();
    this.shadow.geometry.dispose();
    this.shadow.material.map!.dispose();
    this.shadow.material.dispose();
  }
}

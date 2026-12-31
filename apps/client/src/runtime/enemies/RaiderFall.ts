import { MathUtils, Quaternion, SkinnedMesh, Vector3, type Bone, type Mesh, type Object3D } from "three";
import type { WorldColliders } from "../sim/collision/WorldColliders";
import { RaiderSupport } from "./RaiderSupport";
import { RaiderImpact } from "./RaiderImpact";
import { FallGround, Joint, link, STEP } from "./RaiderRagdoll";
import { RaiderRifleDrop, SUPPORT_RELEASE_LEAD_S, type RifleBody } from "./RaiderRifleDrop";
import { RaiderFallArm } from "./RaiderFallArm";
import actions from "./raiderFalls.json";

const UP = new Vector3(0, 1, 0);
const FORWARD = new Vector3(1, 0, 0);
const RIGHT = new Vector3(0, 0, 1);
const SNAP_PEAK = 4 * STEP;
const PACK_DEPTH_M = .505;
const { clamp, smoothstep } = MathUtils;
export const HEADSHOT_HEAD_SNAP_RAD = 6 * Math.PI / 180;
export const FALL_SETTLED_S = 1.25;
const position = (bone: Object3D) => bone.getWorldPosition(new Vector3());
const orientation = (bone: Object3D) => bone.getWorldQuaternion(new Quaternion());

export function selectFall(headshot: boolean, height: number, speed: number, facing: number): keyof typeof actions {
  if (headshot) return "snap";
  if (height < .72) return "knees";
  if (speed > 2.15) return "stumble";
  if (Math.abs(facing) < .54) return "side";
  return facing > 0 ? "fold" : "back";
}

/** An active ragdoll. Blender controls the loss of balance, then the joint
 * constraints, gravity and nearby surfaces decide where each segment stops. */
export class RaiderFall {
  readonly motion: keyof typeof actions;
  readonly ground: FallGround;
  onLegLoad?: (t: number, side: number, hip: Vector3, hips: Vector3) => void;
  onLegStep?: (t: number, side: number, hip: Vector3, knee: Vector3, ankle: Vector3, resolvedFoot: Vector3) => void;
  private readonly hips: Joint;
  private readonly torso: Joint;
  private readonly strikeHeight: number;
  private readonly chestRadius: number;
  private readonly travelScale: number;
  private readonly skull: Joint;
  private readonly spine;
  private readonly bones;
  private readonly arms;
  private readonly feet;
  private readonly rifle;
  private readonly body: RifleBody;
  readonly lead: number;
  readonly running: boolean;
  readonly crossing: boolean;
  readonly backstep: number;
  private readonly impact: RaiderImpact | null;
  private readonly packOverlap: number;
  private readonly support: RaiderSupport;
  private readonly forwardYaw: number;
  private readonly bias: number;
  private readonly pack;
  private packLag = 0;
  private packSpeed = 0;
  private lastRise = 0;
  readonly direction = new Vector3();
  readonly lateral = new Vector3();
  private readonly velocity: Vector3;
  readonly roll: number;
  private readonly yaw: number;
  private readonly release: number;
  private readonly modelInverse: Quaternion;
  private readonly origin: Vector3;
  private readonly segments;
  private readonly waistBend: Quaternion;
  private readonly chestBend: Quaternion;
  private readonly neckFrame: Quaternion;
  private neckRoll = 0;
  private neckSpeed = 0;
  private nod = 0;
  readonly hipRotation = new Quaternion();
  private readonly spineRotation = new Quaternion();
  private readonly chestRotation = new Quaternion();
  private readonly axis = new Vector3();
  private readonly point = new Vector3();
  private readonly rotationPoint = new Vector3();
  private readonly surfaceNormal = new Vector3();
  private readonly offset = new Vector3();
  private readonly turn = new Quaternion();
  private readonly rotation = new Quaternion();
  private readonly inverse = new Quaternion();
  private frame = 0;
  private neck = 0;
  private transfer = 0;
  private palmLoad = 0;
  private supported = 0;

  constructor(model: Object3D, private readonly pelvis: Bone, private readonly chest: Bone,
    private readonly head: Bone | null, bones: Bone[], velocity: Vector3, normal: Vector3,
    private readonly shot: Vector3, private readonly headshot: boolean, private readonly side: number,
    height: number, momentum: ReadonlyMap<Object3D, Vector3>, entrySide: number, world?: WorldColliders, oneTap = false) {
    this.bones = bones.map(bone => ({ bone, rotation: bone.quaternion.clone() }));
    this.spine = model.getObjectByName("Spine");
    this.origin = position(model);
    this.ground = new FallGround(this.origin, normal.clone().normalize(), world);
    const basis = orientation(model);
    const forward = new Vector3(1, 0, 0).applyQuaternion(basis);
    this.modelInverse = basis.invert();
    this.velocity = velocity.clone().clampLength(0, 4);
    this.direction.crossVectors(shot, UP);
    // A rail hit breaks the stance. Feed the impulse into the stride before
    // the cover sweep so the feet, rifle and torso share one bounded fall.
    if (oneTap) this.velocity.multiplyScalar(.2).addScaledVector(this.direction, 4.6).clampLength(0, 4.8);
    const speed = this.velocity.length();
    this.pack = model.getObjectByName("Pack");
    this.running = speed > 2.15;
    const right = model.getObjectByName("Foot_R")!, left = model.getObjectByName("Foot_L")!;
    const step = position(right).sub(position(left));
    const stride = step.dot(this.velocity);
    const lead = this.running ? (Math.abs(stride) > .1 ? Math.sign(stride) : step.y > 0 ? -1 : 1)
      : Math.abs(entrySide) > .05 ? Math.sign(entrySide) : side;
    this.bias = clamp(entrySide * 3 - step.dot(forward) * .44, -.84, .84);
    this.motion = selectFall(headshot, height, speed, forward.dot(this.direction));
    // An unsupported runner carries through the shot. The hit impulse affects
    // the upper body independently, so the planted leg cannot reverse a sprint.
    if (this.motion === "knees") this.direction.copy(forward);
    const moving = smoothstep(speed, 1.22, 2.15);
    this.direction.addScaledVector(this.velocity, .17).normalize();
    if (moving > 0) {
      const course = this.velocity.clone().normalize();
      const turn = Math.atan2(this.axis.crossVectors(this.direction, course).y, this.direction.dot(course));
      this.direction.applyAxisAngle(UP, turn * moving);
    }
    const yawOffset = this.running ? lead * (headshot ? .365 : .20) : headshot ? side * .42
      : this.motion === "knees" ? lead * .42 : this.motion === "fold" ? -.22 * lead : .18 * side;
    this.direction.applyAxisAngle(UP, yawOffset + .16 * this.bias).normalize();
    // A raised tread meets the jacket sooner, shortening the unpowered
    // part of the fall. Keep inherited velocity separate from that reach.
    const reach = actions[this.motion].at(-1)![0]!;
    const landing = this.point.copy(this.origin).addScaledVector(this.direction, reach + .35);
    const rise = this.ground.hasSteps ? this.ground.floor(landing) - this.origin.y : 0;
    const strideScale = this.motion === "fold" ? .68 + .32 * smoothstep(this.velocity.dot(this.direction), 0, 2.15) : 1;
    this.travelScale = strideScale * (1 - clamp(rise / .74, 0, .42));
    const travel = reach * this.travelScale;
    this.impact = RaiderImpact.find(this.ground, this.origin, forward, this.direction, this.velocity, side, travel);
    // A standing lateral hit loads the boot under the falling shoulder.
    // The shot may have entered on the opposite side. Keep the stagger
    // for a runner, a straight backward drop or a landing against cover.
    const span = step.dot(this.direction);
    this.crossing = !this.running && !this.impact && Math.abs(span) > .025
      && (this.motion === "side" || (headshot && forward.dot(this.direction) > -.8));
    this.lead = this.crossing ? Math.sign(span) : lead;
    // If the pack will stop the stride over the leading heel, let that
    // foot recover before the other leg gives way.
    this.backstep = this.running && this.impact?.seated
      ? smoothstep(position(this.lead > 0 ? right : left).sub(this.origin).dot(this.impact.face.inward)
          + .55 - this.impact.face.distance, -.35, .18) : 0;
    this.support = new RaiderSupport(model, this.ground, !!this.impact || this.ground.hasSteps);
    this.impact?.landing(this.direction);
    this.forwardYaw = Math.atan2(-forward.z, forward.x);
    this.lateral.crossVectors(UP, this.direction);
    this.yaw = Math.atan2(this.direction.x, this.direction.z) + Math.PI / 2;
    const facing = Math.atan2(-forward.dot(this.lateral), -forward.dot(this.direction));
    // The two shoulders are staggered on this rig. Turn a prone fall enough
    // to clear the cheek, and a backward fall enough to clear the pack.
    this.roll = this.impact?.seated ? facing : this.impact?.over
      ? facing + .24
      : Math.abs(facing) > 2.2 ? Math.sign(facing) * (this.motion === "knees" ? 2.19 : this.running ? (headshot ? 2.02 : 2.49) : 2.83)
      : facing > .38 || (facing >= -.38 && side > 0) ? clamp(1.42 + facing * .19, 1.38, 1.87)
      : clamp(-.87 + facing * .28, -1.55, -.82);
    const prone = Math.abs(this.roll) > 2;
    this.hips = new Joint(position(pelvis), prone ? (Math.abs(this.roll) < 2.25 ? .326 : .305) : .326 + .014 * this.roll, momentum.get(pelvis));
    this.torso = new Joint(position(chest), prone ? (Math.abs(this.roll) < 2.25 ? .323 : .307) : this.roll > 0 ? .374 : .356, momentum.get(chest));
    // Measure against the live rib cage. Low strikes load the waist,
    // high ones carry the shoulders. Leave the central vest response
    // and the distinct head, knee and rail reactions intact.
    const heightAtRibs = this.origin.y + height - this.torso.start.y;
    this.strikeHeight = headshot || this.motion === "knees" || oneTap ? 0
      : smoothstep(heightAtRibs, -.05, .17) - smoothstep(-heightAtRibs, .14, .45);
    // The live controller is narrower than the pack. At a tight wall
    // inherit just the overlap that is already in the killing pose.
    this.packOverlap = this.impact?.fullWall ? Math.max(0, PACK_DEPTH_M - this.impact.face.distance
      + this.offset.subVectors(this.torso.start, this.origin).dot(this.impact.face.inward)) : 0;
    this.chestRadius = this.torso.radius;
    this.skull = new Joint(head ? position(head) : this.torso.start.clone().addScaledVector(UP, .32), this.running && this.headshot ? .231 : .216, head ? momentum.get(head) : undefined);
    const hipRoll = prone ? this.roll + Math.sign(this.roll) * .28 : this.roll * .69;
    const turn = this.yaw + hipRoll - this.forwardYaw;
    this.segments = {
      hip: orientation(pelvis), spine: orientation(this.spine ?? pelvis), chest: orientation(chest),
      upright: new Quaternion().setFromAxisAngle(UP, this.forwardYaw),
      turn: Math.atan2(Math.sin(turn), Math.cos(turn)), shoulder: this.roll - hipRoll,
      bend: chest.quaternion.clone(),
      pelvisLength: this.spine?.position.length() ?? 0, spineLength: chest.position.length(),
      neck: head?.position.clone() ?? new Vector3(0, .32, 0),
    };
    this.waistBend = this.segments.hip.clone().invert().multiply(this.segments.spine);
    this.chestBend = this.segments.bend.clone();
    this.neckFrame = this.segments.chest.clone();
    this.release = (headshot ? 8 : this.motion === "knees" ? 18 : this.motion === "fold" ? 12 : this.running ? 14 : 15) * STEP;
    this.rifle = new RaiderRifleDrop(model, this.velocity, this.direction, this.ground, this.release);
    this.feet = [right, left].map((foot, i) => {
      const shin = foot.parent!, thigh = shin.parent!;
      const hip = position(thigh), knee = position(shin);
      const ankle = new Joint(position(foot), .115, momentum.get(foot));
      const socket = pelvis.worldToLocal(hip.clone());
      // A boot still under the hip can take a longer catch step than
      // one that has already reached out ahead of the runner.
      const leadDistance = this.offset.subVectors(ankle.start, hip).dot(this.velocity) / Math.max(1, speed);
      const catchTime = clamp((.64 - leadDistance) / Math.max(1, speed), .055, .16);
      return { sign: i === 0 ? 1 : -1, hip, knee, ankle, socket, catchTime, resolvedFoot: ankle.start.clone(),
        reach: shin.position.length() + foot.position.length() - .008 };
    });
    const skin = model.getObjectByName("Raider_High");
    this.arms = [-1, 1].flatMap(sign => {
      const hand = model.getObjectByName(sign > 0 ? "Hand_R" : "Hand_L");
      return hand ? [new RaiderFallArm(chest, hand, sign, this.release - (sign < 0 ? SUPPORT_RELEASE_LEAD_S : 0),
        this.ground, momentum, skin instanceof SkinnedMesh ? skin.skeleton : undefined)] : [];
    });
    this.body = {
      hips: this.hips.p, chest: new Vector3(), head: new Vector3(),
      legs: this.feet.map(leg => ({ hip: leg.hip, knee: leg.knee, foot: leg.resolvedFoot })),
      arms: this.arms.map(arm => ({ shoulder: arm.shoulder, elbow: arm.forearm.p, hand: arm.wrist.p })),
    };
  }

  private lean(out: Quaternion, pitch: number, roll: number, blend: number): void {
    this.rotation.setFromAxisAngle(UP, this.yaw + roll);
    this.rotation.premultiply(this.turn.setFromAxisAngle(this.lateral, pitch));
    this.rotation.premultiply(this.turn.setFromUnitVectors(UP, this.ground.normal));
    out.slerp(this.rotation, blend);
  }

  // Unwind the live stance separately from rolling onto a shoulder. The
  // whole trunk follows one signed turn, even with the rifle aimed across it.
  private yieldPose(out: Quaternion, initial: Quaternion, pitch: number, yaw: number, give: number): void {
    out.copy(initial).slerp(this.segments.upright, give);
    out.premultiply(this.turn.setFromAxisAngle(UP, yaw));
    out.premultiply(this.turn.setFromAxisAngle(this.lateral, pitch * give));
    if (this.ground.normal.y < 1) {
      out.premultiply(this.turn.setFromUnitVectors(UP, this.ground.normal).slerp(this.rotation.identity(), 1 - give));
    }
  }

  private packCompression(): number {
    if (!this.packOverlap) return 0;
    return this.packOverlap * (1 - smoothstep(this.frame * STEP, 0, .10));
  }

  // Joint spheres do not fully describe the vest, pack or the sole. Resolve
  // residual penetration at the visible pose, keeping the rifle independent.
  finishContact(recheck = false): boolean {
    const moved = this.support.fit(this.pelvis, this.origin, recheck, this.impact?.face.box, this.packCompression());
    if (moved && !this.overCover && !this.impact?.seated && !this.ground.hasSteps) {
      const lift = this.pelvis.getWorldPosition(this.point).y - this.hips.p.y;
      if (lift > 0) {
        const load = smoothstep(this.frame * STEP, .42, .62);
        if (load) for (const arm of this.arms) arm.settlePalm(lift * load);
      }
    }
    // The held rifle follows the chest. Reapplying its pose here would
    // feed a render-only correction into the next tick's release velocity.
    if (moved > 0 && this.frame * STEP > this.release) this.rifle.update(this.frame * STEP);
    // A larger cutoff made a nearly settled knee jump when the vest
    // correction crossed it and suddenly triggered the second boot solve.
    return moved > .002 * .002;
  }

  get blockedStride(): boolean { return this.running && !!this.impact; }

  get overCover(): boolean { return this.impact?.over ?? false; }

  get cornered(): boolean { return !!this.impact?.corner; }

  get wallSide(): number { return this.impact?.fullWall ? this.impact.tangent.dot(this.lateral) : 0; }

  wallLean(t: number): number {
    return this.impact?.seated ? this.impact.weight(t) : 0;
  }

  private drive(t: number): void {
    const clip = actions[this.motion];
    const f = Math.min(clip.length - 1, t * 30);
    const a = clip[Math.floor(f)]!, b = clip[Math.ceil(f)]!;
    const key = (i: number) => a[i]! + (b[i]! - a[i]!) * (f % 1);
    const twist = smoothstep(t, .055, this.motion === "knees" ? .61 : .485);
    const impact = this.impact;
    const support = impact?.weight(t) ?? 0;
    const runningRoll = this.running && Math.abs(this.roll) > 2
      ? Math.sign(this.roll) * (this.headshot ? .64 : .41) * (1 - smoothstep(t, .29, .62)) : 0;
    const s = this.segments;
    const yaw = s.turn * twist;
    const shoulder = yaw + (s.shoulder + runningRoll) * twist;
    const fold = this.motion === "fold";
    const load = this.headshot ? (this.running ? .146 : .12) : this.motion === "knees" ? .263
      : this.running ? .35 : fold ? .285 : .21;
    this.yieldPose(this.hipRotation, s.hip, key(2), yaw, smoothstep(t, 0, load));
    // A knee dropping under the vest leaves the upper body free to trail.
    // Let the shoulder take the weight before pitching the hood through it.
    const tuck = fold ? Math.sin(Math.PI * smoothstep(t, .19, .62)) : 0;
    const sideLag = this.motion === "side" ? .16 * Math.sin(Math.PI * smoothstep(t, .07, .46)) : 0;
    this.yieldPose(this.spineRotation, s.spine, key(3) - .25 * tuck - sideLag, shoulder, smoothstep(t, .028, load + .055));
    this.yieldPose(this.chestRotation, s.chest, key(4) - .39 * tuck - sideLag, shoulder, smoothstep(t, .05, load + .095));
    const hit = smoothstep(t, 0, .065) * (1 - smoothstep(t, .065, .22));
    const strike = this.strikeHeight * (1 - support);
    const recoil = hit * (this.motion === "knees" ? .025 : this.headshot ? .035 : fold ? .155 : .12);
    // Let the impulse travel down from the ribs to the belt while the
    // planted foot still bears the weight. Cover takes over on contact.
    const chestHit = strike * smoothstep(t, .013, .09) * (1 - smoothstep(t, .114, .325));
    const waistHit = strike * smoothstep(t, .052, .155) * (1 - smoothstep(t, .165, .39));
    this.chestRotation.premultiply(this.turn.setFromAxisAngle(this.shot, recoil + .16 * chestHit));
    if (waistHit) this.spineRotation.premultiply(this.turn.setFromAxisAngle(this.shot, .13 * waistHit));
    this.chestRotation.premultiply(this.turn.setFromAxisAngle(UP, this.side * .07 * hit));
    // The struck shoulder recoils first. At a head hit, the upper body
    // loses tone over the failing leg instead of remaining on the sights.
    const give = Math.sin(Math.PI * smoothstep(t, .042, .435));
    this.chestRotation.premultiply(this.turn.setFromAxisAngle(this.direction,
      this.lead * give * (this.headshot ? .19 : this.motion === "knees" ? .15 : this.motion === "back" || fold ? .16 : .075)));
    // The weight on the firing shoulder pulls the sights down before the
    // trunk has pitched over. Use the rig axes even on a lateral hit.
    const forwardFall = fold || this.motion === "stumble";
    const dip = smoothstep(t, .04, this.headshot ? .135 : .17) * (1 - smoothstep(t, .18, forwardFall ? .32 : .405));
    this.chestRotation.multiply(this.turn.setFromAxisAngle(RIGHT, -dip * (forwardFall ? .16 : .21) + .08 * waistHit));
    this.chestRotation.multiply(this.turn.setFromAxisAngle(FORWARD, (this.headshot ? .09 : .14) * dip));
    const tip = this.running && this.headshot ? .28 * smoothstep(t, .24, .54) : 0;
    const lag = smoothstep(t, this.headshot ? SNAP_PEAK : 0, .135);
    this.neck += .19 * (lag * clamp(key(5) - key(4) - tip, -.32, .23) - this.neck);
    const carry = this.running ? .82 * (1 - Math.exp(-t / .82)) : .22 * (1 - Math.exp(-t / .22));
    const p = this.hips.goal.copy(this.hips.start).addScaledVector(this.direction, key(0) * this.travelScale + (this.headshot ? .056 * twist : 0))
      .addScaledVector(this.velocity, carry)
      .addScaledVector(this.lateral, (this.bias * .085 + this.lead * (this.headshot ? .09 : .055)) * twist);
    // A loaded leg checks the initial descent. Let it give under gravity,
    // then follow the clip into the landing. A head hit bypasses the catch.
    let descent = 1.01 - key(1);
    if (!this.headshot) {
      const brace = this.running ? .064 : .035;
      const fall = .5 * 9.81 * Math.max(0, t - brace) ** 2;
      const catchWeight = this.motion === "knees" ? .55 : .87;
      descent = MathUtils.lerp(descent, fall, catchWeight * (1 - smoothstep(t, .16, .34)));
    }
    if (fold) {
      const buckle = Math.sin(Math.PI * smoothstep(t, .085, .57));
      this.hipRotation.multiply(this.turn.setFromAxisAngle(FORWARD, -.18 * this.lead * buckle));
      this.hipRotation.multiply(this.turn.setFromAxisAngle(UP, -.24 * this.lead * smoothstep(t, .44, .61)));
      descent += .145 * buckle;
    }
    if (this.motion === "knees") {
      // Let the planted shin carry the torso through the sideways spill.
      p.y -= .048 * Math.sin(Math.PI * smoothstep(t, 0, .80));
      p.y -= .058 * Math.sin(Math.PI * smoothstep(t, .35, .658));
    }
    // The moving pelvis follows a continuous slope. A tread only takes
    // weight at contact, never as a height jump in the driven pose.
    p.y -= descent + .052 * Math.max(0, -waistHit);
    if (!this.ground.hasSteps) p.y += (this.ground.floor(p) - this.origin.y) * twist;
    if (impact) {
      impact.hips(p, this.hips.start, t);
      const drop = smoothstep(t, impact.time, impact.time + .39);
      if (impact.fullWall) {
        const roll = this.forwardYaw - this.yaw;
        const side = impact.tangent.dot(this.lateral);
        const slip = smoothstep(t, impact.time, impact.time + .30);
        this.lean(this.hipRotation, .18 + .69 * slip, roll, support);
        this.hipRotation.multiply(this.turn.setFromAxisAngle(FORWARD, .20 * side * slip));
        this.lean(this.spineRotation, .21, roll, support);
        this.spineRotation.premultiply(this.turn.setFromAxisAngle(this.direction, -.26 * side * slip));
        this.lean(this.chestRotation, .14 - .23 * slip, roll + .13 * side * slip, support);
        this.chestRotation.premultiply(this.turn.setFromAxisAngle(this.direction, (.21 - .36 * side) * slip));
        this.neck = MathUtils.lerp(this.neck, -.33, support);
      } else if (impact.seated) {
        // Keep a little flex at the waist as the pack takes the load.
        const side = impact.tangent.dot(this.lateral);
        const slump = side * (.07 + (.28 + .18 * impact.carry) * drop);
        const rock = impact.carry * (1 - drop);
        const roll = this.forwardYaw - this.yaw;
        this.lean(this.hipRotation, .15 + (impact.corner ? .93 : .73) * drop, roll, support);
        this.hipRotation.multiply(this.turn.setFromAxisAngle(FORWARD, side * (.21 + .07 * impact.carry) * drop));
        this.lean(this.spineRotation, .19 + .24 * rock, roll, support);
        this.spineRotation.premultiply(this.turn.setFromAxisAngle(this.direction, -.46 * slump * support));
        this.lean(this.chestRotation, -.12 - .37 * drop + .46 * rock, roll + slump, support);
        this.chestRotation.premultiply(this.turn.setFromAxisAngle(this.direction, -slump * support));
        if (this.backstep && !impact.corner) {
          const slip = this.backstep * smoothstep(t, impact.time + .13, impact.time + .42);
          this.spineRotation.premultiply(this.turn.setFromAxisAngle(impact.face.inward, -side * .34 * slip));
          this.chestRotation.premultiply(this.turn.setFromAxisAngle(impact.face.inward, -side * .55 * slip));
        } else if (impact.corner) {
          // The trapped shoulder slides farther than the pelvis. Rolling
          // them equally props the seated body on one trouser leg.
          this.hipRotation.premultiply(this.turn.setFromAxisAngle(impact.face.inward, -side * .22 * drop));
          this.turn.setFromAxisAngle(impact.face.inward, -side * .48 * drop);
          this.spineRotation.premultiply(this.turn);
          this.chestRotation.premultiply(this.turn);
        }
        this.neck = MathUtils.lerp(this.neck, -.33 + .21 * rock, support);
      } else if (impact.over) {
        const { carry, lip, drape } = impact;
        const fold = smoothstep(t, impact.time - .035, impact.time + .34);
        const pitch = .43 + .27 * lip + .35 * carry;
        this.lean(this.hipRotation, (pitch - .53) * fold, this.roll, support);
        const sink = smoothstep(t, impact.time + .18, impact.time + .61);
        this.hipRotation.premultiply(this.turn.setFromAxisAngle(this.direction, this.lead * .32 * sink));
        this.lean(this.spineRotation, pitch * fold, this.roll, support);
        const turn = this.lead * (.84 - 1.26 * carry) * sink * drape;
        this.lean(this.chestRotation, (pitch + .52) * fold, this.roll + turn, support);
        this.neck = MathUtils.lerp(this.neck, .28 + .32 * sink * drape, fold);
      } else {
        // The nearer shoulder meets the wall first. Release into a turn
        // along the wall as the outside hip and elbow take the weight.
        const strike = smoothstep(t, .02, impact.time) * (1 - smoothstep(t, impact.time, impact.time + .22))
          * (1 - .5 * smoothstep(impact.speed, 0, 2));
        this.axis.crossVectors(UP, impact.face.inward);
        this.chestRotation.premultiply(this.turn.setFromAxisAngle(this.axis, .48 * strike));
        this.spineRotation.premultiply(this.turn.setFromAxisAngle(this.axis, .29 * strike));
      }
    }
    this.projectTrunk(p, this.torso.goal, this.skull.goal);
  }

  private projectTrunk(hip: Vector3, chest: Vector3, head: Vector3): void {
    const s = this.segments;
    chest.copy(hip)
      .addScaledVector(this.axis.copy(UP).applyQuaternion(this.hipRotation), s.pelvisLength)
      .addScaledVector(this.axis.copy(UP).applyQuaternion(this.spineRotation), s.spineLength);
    head.copy(s.neck).applyQuaternion(this.chestRotation).add(chest);
  }

  private advance(t: number): void {
    const release = this.running ? .526 : this.motion === "knees" ? .666 : this.headshot ? .455 : .506;
    // A planted hand or knee interrupts the active fall. Ease out the
    // remaining drive over several steps so the trunk carries through it.
    const free = MathUtils.lerp(smoothstep(t, .16, release), 1, .58 * this.transfer);
    const braced = this.impact?.seated || this.overCover;
    const releaseCover = this.overCover ? .68 : .52;
    const drive = .39 * (1 - free) + (braced ? free * .102 * (1 - smoothstep(t, releaseCover - .16, releaseCover)) : 0);
    const { hips, torso, skull } = this;
    // The vest is attached to the resolved ribs. The animation can keep
    // turning after a shoulder hits the floor. Using that unchecked turn
    // for clearance levers the spine and hood back up during impact.
    const chest = this.frame === 1 ? this.segments.chest : this.chestRotation;
    this.axis.copy(this.ground.normal).applyQuaternion(this.inverse.copy(chest).invert());
    const { x, y, z } = this.axis;
    torso.radius = Math.max(this.chestRadius, .213*x + .10*y + .39*z, -.155*x + .06*y + .31*z,
      -.31*x - .385*y - .154*z);
    // Once the last support gives way, transport the current rotations
    // with the particles. There is no remaining pull toward a clip pose.
    const guiding = braced ? drive > 0 : t <= actions[this.motion].length / 30;
    if (guiding) this.drive(t);
    else {
      hips.goal.copy(hips.p);
      torso.goal.copy(torso.p);
      skull.goal.copy(skull.p);
    }
    if (this.impact?.fullWall) {
      hips.radius = .246 - .014 * this.wallSide;
    } else if (this.impact?.seated) {
      const seated = this.impact.settle(t);
      const tuck = this.impact.corner ? 0 : this.backstep;
      hips.radius = .29 - .032 * smoothstep(t, .27, .55) - (.026 + .023 * tuck) * seated;
      if (this.impact.corner) hips.radius += .033 * (1 - seated);
    }
    if (this.motion === "knees" && !this.impact) hips.radius = .326 - .023 * smoothstep(t, .65, .84);
    // The support hand briefly checks the ribs while the pelvis travels
    // past it. Yield at the elbow, leaving the head to follow the chest.
    const brace = this.motion === "fold" ? this.palmLoad * (1 - smoothstep(t, .45, .565))
      : this.motion === "side" ? .65 * this.palmLoad * (1 - smoothstep(t, .405, .515)) : 0;
    if (brace > 0) {
      torso.velocity.y -= Math.min(0, torso.velocity.y) * brace * .23;
      skull.velocity.y -= Math.min(0, skull.velocity.y) * brace * .24;
    }
    hips.step(drive, this.supported);
    const upperDrive = drive * (1 - .8 * brace);
    torso.step(upperDrive, this.supported);
    skull.step(upperDrive * .81, this.supported);
    // The head and chest can settle farther into a side roll after the
    // initial impact on the shoulder and gear.
    const settle = smoothstep(t, .52, .78);
    const prone = Math.abs(this.roll) > 2;
    const onSide = this.running && this.headshot && prone;
    const compression = this.motion === "stumble" ? .024 : this.motion === "fold" ? .011 : 0;
    if (onSide) {
      torso.radius = Math.max(this.chestRadius, torso.radius - .046 * settle);
      // The lower shoulder compresses before the whole vest settles.
      // Waiting for both holds the cheek above the floor during the skid.
      const shoulder = 1 - smoothstep(torso.p.y - this.ground.support(torso.p, torso.radius), 0, .06);
      skull.radius = .231 - .044 * Math.max(settle, .45 * shoulder);
    } else skull.radius = .216 - (.012 + compression) * settle;
    if (!braced && this.ground.hasSteps) {
      // Do not project the full pack radius onto the next tread. Let
      // each of the three contacts find its own supporting edge.
      hips.radius = hips.startRadius - .03;
      torso.radius = this.chestRadius + .013;
      skull.radius = .216;
    } else if (!braced) {
      if (this.motion !== "knees") hips.radius = hips.startRadius - (prone ? .035 : .016) * settle;
      torso.radius += (prone ? -.016 - compression : .008) * settle;
      if (prone && this.motion === "stumble" && !this.impact) {
        // The vest and belt spring back after the skid. Let the hood
        // settle into the shoulder as the fabric takes the load.
        const recover = .02 * smoothstep(t, .70, .94);
        hips.radius += recover;
        torso.radius += recover;
        skull.radius -= .5 * recover;
      }
    }
    if (this.impact?.over) {
      hips.radius = .267;
      torso.radius = .215;
      // Catch the hood before the rigid skull reaches the top. Waiting for
      // the mesh pass alone can jolt the hips up when the cheek lands.
      const drape = smoothstep(t, .38, .76) * this.impact.drape;
      skull.radius = .205 + .028 * (1 - smoothstep(t, .39, .59)) - drape * (.062 - .037 * this.impact.carry);
    }
    // An extended left thigh can take the runner's weight before the
    // vest does. Let the hip roll off it as the shoulder comes down.
    const leftDrop = -this.offset.copy(this.feet[1]!.socket).applyQuaternion(this.hipRotation).dot(this.ground.normal);
    const thighLoad = this.running && prone && !this.impact ? smoothstep(leftDrop, .05, .09) : 0;
    hips.radius += .018 * thighLoad;
    // Let the pack take up the initial pressure over the first tenth
    // of a second instead of shoving the spine straight on frame one.
    const packDepth = PACK_DEPTH_M - this.packCompression();
    if (this.packOverlap) torso.radius = Math.min(torso.radius, packDepth);
    const length = this.segments.spineLength + this.segments.pelvisLength;
    for (let i = 0; i < 3; i++) {
      link(hips.p, torso.p, length, .25);
      link(torso.p, skull.p, this.segments.neck.length(), .18);
      if (this.impact?.fullWall) {
        const { inward, distance } = this.impact.face;
        const depth = this.offset.subVectors(torso.p, this.origin).dot(inward) + packDepth - distance;
        if (depth > 0) torso.p.addScaledVector(inward, -depth);
      }
      if (i < 2) {
        for (const leg of this.feet) {
          leg.hip.copy(leg.socket).applyQuaternion(this.hipRotation).add(hips.p);
          this.onLegLoad?.(t, leg.sign, leg.hip, hips.p);
        }
        this.ground.constrain(hips.p, hips.radius);
        this.ground.constrain(torso.p, torso.radius);
        this.ground.constrain(skull.p, skull.radius);
      }
    }
    // A runner skids on the leading shoulder before the pack and hips
    // take up the remaining momentum. Friction rises as the slide slows.
    const glide = this.running && !this.impact ? 1 - smoothstep(t, .66, .82) : Math.min(.6, 1.8 * brace);
    hips.finish(this.ground, .58 + .412 * glide);
    torso.finish(this.ground, .54 + .423 * glide);
    skull.finish(this.ground, .50 + .37 * glide);
    if (braced) {
      const load = this.overCover ? smoothstep(t, releaseCover - .17, releaseCover + .16)
        : 1 - smoothstep(hips.p.y - hips.radius - this.ground.floor(hips.p), 0, .075);
      const friction = 1 - .82 * load;
      hips.velocity.multiplyScalar(friction);
      // A pack resting on a tall face can still roll. The seat takes the
      // load first, then the spine folds and the hood follows it.
      const drag = this.impact?.fullWall ? .12 + .88 * smoothstep(t, .62, .89) : 1;
      torso.velocity.multiplyScalar(1 - .82 * load * drag);
      skull.velocity.multiplyScalar(1 - .82 * load * drag * drag);
      // Once the pack or vest and legs share a stable load, the reaction
      // force balances gravity. A still torso should not creep down a wall.
      const speedSq = hips.velocity.lengthSq() + torso.velocity.lengthSq() + skull.velocity.lengthSq();
      const balanced = load * (1 - smoothstep(speedSq, .002, .048)) * smoothstep(t, .82, 1.03);
      this.supported += .15 * (balanced - this.supported);
    }
    if (this.pack) {
      const tug = this.lastRise - torso.velocity.y;
      this.lastRise = torso.velocity.y;
      this.packSpeed += tug * .98 - (this.packLag * 285 + this.packSpeed * 21) * STEP;
      this.packLag = clamp(this.packLag + this.packSpeed * STEP, -.085, .085);
    }
    // Fit the two authored spine segments to the constrained trunk.
    if (!this.impact?.fullWall) this.align(this.hipRotation, hips, torso);
    this.align(this.spineRotation, hips, torso);
    this.align(this.chestRotation, torso, skull);
    // Limit motion relative to the lower back. On shoulder impact, the
    // pelvis can keep rolling without snapping the rib cage over the pack.
    if (!braced) {
      if (guiding) this.spineRotation.slerp(this.chestRotation, .22 * settle);
      else {
        // The chest limit can leave the hood suspended after an impact.
        // Share the remaining drop through the two vertebral joints.
        this.projectTrunk(hips.p, this.body.chest, this.body.head);
        const drop = this.offset.subVectors(this.body.head, skull.p).dot(this.ground.normal);
        this.axis.crossVectors(this.ground.normal, this.offset.subVectors(this.body.head, hips.p)).normalize();
        // On steps the vest may already be supported below the hood.
        // Split the bend using both errors to keep that contact in place.
        const bend = this.ground.hasSteps ? .5 * (this.body.chest.y - torso.p.y) + .12 * drop : .24 * drop;
        this.spineRotation.premultiply(this.turn.setFromAxisAngle(this.axis, clamp(bend, -.03, .03)));
        this.chestRotation.premultiply(this.turn.setFromAxisAngle(this.axis, clamp(.24 * drop, -.03, .03)));
        // Let the pack roll toward the loaded shoulder. The pelvis
        // turns less as the legs take the remaining weight.
        const load = 1 - smoothstep(torso.p.y - this.ground.support(torso.p, torso.radius), .01, .085);
        const roll = Math.sign(this.roll) * Math.cos(this.roll) * STEP * load * (1 - smoothstep(t, .62, .91));
        this.hipRotation.multiply(this.turn.setFromAxisAngle(UP, (.7 - 3.2 * thighLoad) * roll));
        this.spineRotation.multiply(this.turn.setFromAxisAngle(UP, roll));
        this.chestRotation.multiply(this.turn.setFromAxisAngle(UP, 1.25 * roll));
      }
    }
    this.inverse.copy(this.hipRotation).invert().multiply(this.spineRotation);
    this.rotation.identity().rotateTowards(this.inverse, .58);
    this.waistBend.rotateTowards(this.rotation, 7 * STEP);
    this.spineRotation.multiplyQuaternions(this.hipRotation, this.waistBend).normalize();
    this.inverse.copy(this.spineRotation).invert().multiply(this.chestRotation);
    const limit = .54 + (this.ground.hasSteps ? .39 : .04) * settle;
    this.rotation.identity().rotateTowards(this.inverse, limit);
    this.chestBend.rotateTowards(this.rotation, 8.5 * STEP);
    this.chestRotation.multiplyQuaternions(this.spineRotation, this.chestBend).normalize();
    // The neck trails the actual shoulder turn and yields toward the lower
    // shoulder. Carry both through contact in physics time.
    this.neckFrame.slerp(this.chestRotation, .19);
    this.axis.copy(this.ground.normal).applyQuaternion(this.inverse.copy(this.chestRotation).invert());
    this.neckRoll += .095 * (-this.axis.z - this.neckRoll);
    // The hood tips under its own weight, then meets the lower shoulder.
    // Integrate the lag here so drawing a frame twice cannot advance it.
    const hanging = 1 - smoothstep(this.skull.p.y - this.ground.floor(this.skull.p), .22, .41);
    const sag = this.motion === "back" && !this.impact ? (this.ground.hasSteps ? .59 : .29) : this.motion === "fold" ? .12 : 0;
    const pitch = this.neck + sag * hanging;
    this.neckSpeed += STEP * (365 * (pitch - this.nod) - (22 + 10 * hanging) * this.neckSpeed);
    this.nod += this.neckSpeed * STEP;
    // The shoulder sockets follow the corrected spine, which can bend
    // away from the straight line through the collision particles.
    this.projectTrunk(hips.p, this.body.chest, this.body.head);
    let gap = Math.min(hips.p.y - this.ground.floor(hips.p) - hips.radius,
      torso.p.y - this.ground.floor(torso.p) - torso.radius);
    const openSide = this.impact?.corner ? Math.sign(this.impact.tangent.dot(this.lateral)) : 0;
    for (const leg of this.feet) {
      const { sign, ankle } = leg;
      const bent = sign === this.lead;
      const kneel = this.motion === "knees";
      const lane = prone ? -sign : sign;
      // The catch foot tries to finish its step. The other boot trails
      // behind with the lift and direction it had on the killing frame.
      // Release a trailing foot early as the pack arrests a backward run.
      // Otherwise the pelvis can fold right over the ankle at wall contact.
      const delay = this.impact?.seated && this.running ? .078
        : this.running ? (bent ? .275 : .14) : this.motion === "fold" ? (bent ? .19 : .135) : kneel ? (bent ? .285 : .365)
        : this.motion === "side" ? (bent ? .235 : .30) : (bent ? .25 : .17);
      const end = delay + (bent ? .33 : .28);
      const length = this.running ? (bent ? .655 : .855) : this.motion === "fold" ? (bent ? .62 : .65)
        : this.headshot ? (bent ? .49 : .675) : kneel ? (bent ? .725 : .58) : bent ? .61 : .805;
      const opening = this.motion === "side" ? .165 : this.headshot ? (bent ? .384 : .135)
        : kneel ? .29 : bent ? .28 : .20;
      ankle.goal.copy(hips.p).addScaledVector(this.direction, -length + sign * this.bias * .055)
        .addScaledVector(this.lateral, lane * opening);
      if (this.impact?.seated || this.impact?.over) {
        const free = sign === openSide;
        const reach = this.impact.over ? (bent ? .31 : .565) : free ? .82 : bent ? .53 : .794;
        ankle.goal.copy(hips.p).addScaledVector(this.direction, -reach)
          .addScaledVector(this.lateral, lane * (free ? .45 : bent ? .34 : .218));
      }
      ankle.goal.y = this.ground.floor(ankle.goal) + ankle.radius;
      const u = smoothstep(t, delay, end);
      ankle.goal.lerp(ankle.start, 1 - u);
      if (this.running && !this.impact) {
        const catchStep = (bent ? leg.catchTime : .015) * (1 - Math.exp(-t / .075)) * (1 - u);
        ankle.goal.addScaledVector(this.velocity, catchStep);
      }
      ankle.step(.16 * (1 - smoothstep(t, delay + .12, end + .09)));
      leg.hip.copy(leg.socket).applyQuaternion(this.hipRotation).add(hips.p);
      // A sliding hip can otherwise leave a fully extended leg hanging
      // above its floor target. Drag the boot only once it is out of reach.
      this.offset.subVectors(ankle.p, leg.hip);
      const reach = leg.reach;
      if (t > .46 && this.offset.lengthSq() > reach * reach) {
        const span = Math.sqrt(Math.max(.005, reach * reach - this.offset.y ** 2));
        this.offset.setY(0).clampLength(0, span);
        const drag = smoothstep(t, .46, .7);
        ankle.p.x += (leg.hip.x + this.offset.x - ankle.p.x) * drag;
        ankle.p.z += (leg.hip.z + this.offset.z - ankle.p.z) * drag;
      }
      ankle.finish(this.ground, .38);
      // Rifle collisions follow the planted leg, including any heel slide.
      this.onLegStep?.(t, sign, leg.hip, leg.knee, ankle.p, leg.resolvedFoot);
      gap = Math.min(gap, leg.knee.y - this.ground.floor(leg.knee) - .124);
    }
    const support = 1 - smoothstep(gap, .004, .055);
    let palm = 0;
    const box = this.impact?.over ? this.impact.face.box : undefined;
    for (const arm of this.arms) {
      const wide = arm.sign === this.lead;
      // A wall can turn a rear hit sideways. Reaching along the new
      // tangent then drives the support wrist across the vest.
      const forward = this.motion === "fold" && (!this.impact || prone);
      const reach = (this.running || forward) && !wide && !this.headshot;
      arm.step(t, this.body.chest, this.chestRotation, this.lateral, this.direction, Math.abs(this.roll) > 2,
        wide, reach, this.motion, box, this.wallLean(t), this.body, arm.sign === openSide, !this.impact, this.wallSide);
      palm = Math.max(palm, arm.support(box));
    }
    if (!this.impact) {
      this.palmLoad += .24 * (palm - this.palmLoad);
      this.transfer += .17 * Math.max(0, Math.max(palm, support) - this.transfer);
    }
    this.rifle.step(t, this.body);
  }

  private align(q: Quaternion, a: Joint, b: Joint): void {
    this.axis.subVectors(b.goal, a.goal).normalize();
    this.offset.subVectors(b.p, a.p).normalize();
    q.premultiply(this.turn.setFromUnitVectors(this.axis, this.offset));
  }

  private setRotation(bone: Object3D, q: Quaternion): void {
    bone.parent!.getWorldQuaternion(this.inverse).invert();
    bone.quaternion.multiplyQuaternions(this.inverse, q).normalize();
  }

  private pose(t: number): void {
    for (const { bone, rotation } of this.bones) bone.quaternion.copy(rotation);
    this.pelvis.position.copy(this.pelvis.parent!.worldToLocal(this.point.copy(this.hips.p)));
    if (t > 0) {
      this.setRotation(this.pelvis, this.hipRotation);
      if (this.spine) this.setRotation(this.spine, this.spineRotation);
      this.setRotation(this.chest, this.chestRotation);
    }
    if (this.head && t > 0) {
      const loose = smoothstep(t, this.headshot ? SNAP_PEAK : 0, .105);
      this.inverse.copy(this.chestRotation).invert().multiply(this.neckFrame);
      this.head.quaternion.premultiply(this.rotation.identity().rotateTowards(this.inverse, .20 * loose));
      this.head.getWorldQuaternion(this.inverse).invert();
      const impulse = this.headshot ? HEADSHOT_HEAD_SNAP_RAD * smoothstep(t, 0, SNAP_PEAK) * (1 - smoothstep(t, SNAP_PEAK, .16)) : 0;
      this.head.rotateOnAxis(this.axis.copy(this.shot).applyQuaternion(this.inverse), impulse);
      const settle = smoothstep(t, .48, .80);
      this.head.rotateOnAxis(this.axis.copy(this.lateral).applyQuaternion(this.inverse), this.nod * loose);
      // A supported back leaves the chin hanging. In a forward fall the
      // cheek instead takes the weight, arresting the sideways roll.
      const wall = this.wallLean(t);
      const slump = smoothstep(t, this.headshot ? SNAP_PEAK : .065, this.headshot ? .16 : .215) * (1 - smoothstep(t, .33, .56));
      const prone = Math.abs(this.roll) > 2;
      this.head.rotateZ(-.25 * MathUtils.lerp(slump, .75 * smoothstep(t, .15, .66), wall));
      this.head.rotateX(this.neckRoll * loose * (.31 - (prone ? .31 : .20) * settle + .33 * wall));
      if (prone) {
        this.head.rotateY(Math.sign(this.roll) * (this.headshot ? .42 : .27) * smoothstep(t, .22, .49));
      }
    }
    if (this.pack) this.pack.rotateX(this.packLag);
    for (const arm of this.arms) arm.apply(t);
    this.rifle.update(t);
  }

  update(t: number): void {
    const target = Math.round(Math.min(t, FALL_SETTLED_S) / STEP);
    if (target < this.frame) {
      this.frame = this.neck = this.packSpeed = this.packLag = this.lastRise = this.transfer = this.palmLoad = this.supported = 0;
      this.waistBend.copy(this.segments.hip).invert().multiply(this.segments.spine);
      this.nod = this.neckSpeed = 0;
      this.chestBend.copy(this.segments.bend);
      this.neckFrame.copy(this.segments.chest);
      this.neckRoll = 0;
      for (const joint of [this.hips, this.torso, this.skull]) joint.reset();
      for (const foot of this.feet) foot.ankle.reset();
      for (const arm of this.arms) arm.reset();
    }
    while (this.frame < target) {
      const time = ++this.frame * STEP;
      this.advance(time);
      const drop = Math.round(this.release / STEP);
      if (this.frame === drop - 1 || this.frame === drop) this.pose(time);
    }
    this.pose(target * STEP);
  }

  fingers(mesh: Object3D, elapsed: number): void {
    const { morphTargetDictionary: keys, morphTargetInfluences: weights } = mesh as Mesh;
    if (!keys || !weights) return;
    const curl = smoothstep(elapsed, .43, .77);
    const trigger = smoothstep(elapsed, .50, .84);
    if (keys.Release_L !== undefined) weights[keys.Release_L] = smoothstep(elapsed, Math.max(0, this.release - .10), this.release + .045) * (1 - .12 * curl);
    if (keys.Release_R !== undefined) weights[keys.Release_R] = smoothstep(elapsed, this.release - STEP, this.release + .135) * (1 - .18 * trigger);
  }

  /** Keep pressure under a supported boot until the body takes the load.
   * In a seated slump the tucked boot shares its shadow with the thigh. */
  shadow(mesh: Mesh, back: boolean, t: number, foot: Vector3, lift: number): number {
    const seat = this.impact?.seated && (back ? 1 : -1) === this.lead;
    const transfer = this.impact?.seated ? (seat ? this.impact.settle(t) : 0)
      : this.overCover ? 0 : smoothstep(t, back ? .29 : .23, back ? .5 : .435);
    const opacity = (1 - transfer) * (1 - smoothstep(lift, 0, .12)) + .83 * transfer;
    mesh.visible = opacity > 0;
    if (!mesh.visible) return 0;
    (back && !seat ? this.chest : this.pelvis).getWorldPosition(this.point);
    if (seat) this.point.lerp(foot, 1 - .9 * transfer);
    else this.point.addScaledVector(this.direction, back ? .14 : -.15).lerp(foot, 1 - transfer);
    this.point.y = this.ground.floor(this.point) + .006;
    this.ground.normalAt(this.point, this.surfaceNormal);
    mesh.position.copy(this.point.sub(this.origin).applyQuaternion(this.modelInverse));
    mesh.quaternion.setFromUnitVectors(this.axis.set(0, 0, 1), this.surfaceNormal);
    this.axis.copy(this.direction).applyQuaternion(this.inverse.copy(mesh.quaternion).invert());
    mesh.rotateZ(Math.atan2(this.axis.y, this.axis.x));
    mesh.quaternion.premultiply(this.modelInverse);
    mesh.scale.set(1 + (seat ? .45 : .98) * transfer, 1 + (seat ? 1.2 : 1.5) * transfer, 1);
    return opacity;
  }

  kneeRelease(t: number, side: number): number {
    const first = side === this.lead;
    if (this.impact?.seated) return (this.impact.corner ? .90 : .65) * smoothstep(t, .14, .58);
    if (this.motion === "knees") return first ? smoothstep(t, .14, .565) : smoothstep(t, .126, .606);
    // A head hit loses the leg brace before the hips land. Finish the
    // swivel while the knee still has clearance on a crossing hit.
    if (this.headshot && !this.running) return smoothstep(t, first ? .032 : .054, first ? .34 : .389);
    if (Math.abs(this.roll) > 2) return first ? smoothstep(t, .16, .55) : smoothstep(t, .085, .43);
    if (this.headshot) return smoothstep(t, first ? .045 : .12, first ? .38 : .47);
    return smoothstep(t, first ? .09 : .15, first ? .48 : .62);
  }

  bootRelease(t: number, side: number): number {
    const first = side === this.lead;
    if (this.running && this.impact?.seated) return smoothstep(t, .02, .21);
    if (this.motion === "side") return smoothstep(t, first ? .19 : .255, first ? .49 : .57);
    if (this.motion === "knees") return smoothstep(t, first ? .16 : .20, first ? .41 : .43);
    if (this.motion === "fold") return smoothstep(t, first ? .18 : .125, first ? .44 : .34);
    if (this.running) return smoothstep(t, first ? .20 : .065, first ? .44 : .31);
    return smoothstep(t, first ? .16 : .095, .395);
  }

  lift(t: number, side: number): number {
    const first = side === this.lead;
    if (this.impact?.seated || this.impact?.over) {
      const { seated, carry, time } = this.impact;
      if (first && seated) return .078 * this.backstep * smoothstep(t, 0, .095) * (1 - smoothstep(t, .135, .235));
      // Lift only as the leg actually shortens under the falling hips.
      const drop = this.hips.start.y - this.hips.p.y;
      // A pack impact frees one heel briefly. Land it before the hips
      // reach the floor, while the other foot is still taking weight.
      if (seated) {
        const heel = (.035 + .012 * carry) * smoothstep(drop, .04, .18)
          * (1 - smoothstep(t, time + .10, time + .32));
        // Wait for the catch foot before the other leg opens out.
        const swing = this.cornered ? heel * smoothstep(t, .19, .235)
          : .065 * smoothstep(t, .21, .265) * (1 - smoothstep(t, .34, .437));
        return MathUtils.lerp(heel, swing, this.backstep);
      }
      const height = first ? .019 : .16 * carry;
      const unload = smoothstep(drop, first ? .2 : .04, first ? .31 : .18);
      return height * unload * (1 - smoothstep(t, time + .24, time + .5));
    }
    // Leave a support point until a knee, hand or hip actually takes over.
    if (this.motion === "fold") {
      if (!first) return .028 * Math.sin(Math.PI * smoothstep(t, .14, .39));
      const knee = this.feet[side > 0 ? 1 : 0]!.knee;
      const transfer = 1 - smoothstep(knee.y - this.ground.floor(knee), .13, .29);
      return .026 * transfer * Math.sin(Math.PI * smoothstep(t, .24, .485));
    }
    if (first && !this.running) return 0;
    // A fast runner reaches the end of the catch stride sooner. Unload
    // the toe before the hip pulls a fully extended leg across the floor.
    const catchTime = .399 - (this.headshot ? .085 * smoothstep(this.velocity.length(), 3, 3.75) : 0);
    const start = this.running && first ? catchTime : this.motion === "knees" ? .24 : .18;
    const duration = first ? .37 : this.motion === "knees" ? .41 : this.running && this.headshot ? .385 : .33;
    const u = clamp((t - start) / duration, 0, 1);
    const height = this.running ? (first ? .067 : .118) : this.motion === "knees" ? .067
      : this.motion === "side" ? (first ? .06 : .13) : first ? .045 : .105;
    return height * Math.sin(Math.PI * u) ** 2;
  }

  /** When the kneecap takes weight, let the boot move instead of forcing
   * the knee to jump between the two possible hip-to-ankle bends. */
  kneeContact(knee: Vector3, hip: Vector3, ankle: Vector3, upper: number, lower: number, side: number): void {
    if (this.ground.solids.length && this.ground.constrainSolid(knee, .141)) {
      // Preserve the two link lengths without letting the kneecap enter
      // a second wall at the corner.
      const ray = this.rotationPoint;
      for (let pass = 0; pass < 3; pass++) {
        ray.subVectors(knee, hip).setLength(upper);
        knee.copy(hip).add(ray);
        this.ground.constrainSolid(knee, .141);
      }
      ray.subVectors(ankle, knee);
      if (this.overCover) {
        const rise = clamp(ray.y, -.999 * lower, .999 * lower);
        ray.setY(0).setLength(Math.sqrt(lower * lower - rise * rise)).y = rise;
      } else ray.setLength(lower);
      ankle.copy(knee).add(ray);
      this.ground.constrainSolid(ankle, .118);
    }
    const depth = this.ground.support(knee, .124) - knee.y;
    if (depth <= 0) return;
    const normal = this.ground.normalAt(knee, this.surfaceNormal);
    const tangent = this.point.subVectors(knee, hip);
    const height = clamp(tangent.dot(normal) + depth * normal.y, -upper, upper);
    tangent.projectOnPlane(normal);
    const radius = Math.sqrt(upper * upper - height * height);
    // A nearly vertical thigh has no reliable azimuth. Open it toward the
    // outside of the stance as the supporting shin folds under the hip.
    const lane = Math.abs(this.roll) > 2 ? -side : side;
    tangent.addScaledVector(this.lateral, lane * depth * (1 - smoothstep(tangent.length(), .04, .26)));
    knee.copy(hip).addScaledVector(normal, height).add(tangent.setLength(radius));
    tangent.subVectors(ankle, knee);
    const rise = clamp(tangent.dot(normal), -lower, lower);
    tangent.projectOnPlane(normal).setLength(Math.sqrt(lower * lower - rise * rise));
    ankle.copy(knee).addScaledVector(normal, rise).add(tangent);
  }

}

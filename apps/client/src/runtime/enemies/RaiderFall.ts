import { MathUtils, Quaternion, Vector3, type Bone, type Mesh, type Object3D } from "three";
import type { WorldColliders } from "../sim/collision/WorldColliders";
import { RaiderSupport } from "./RaiderSupport";
import { RaiderImpact } from "./RaiderImpact";
import { FallGround, Joint, link, STEP } from "./RaiderRagdoll";
import { RaiderRifleDrop, type RifleBody } from "./RaiderRifleDrop";
import { RaiderFallArm } from "./RaiderFallArm";
import actions from "./raiderFalls.json";

const UP = new Vector3(0, 1, 0);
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
  onLegStep?: (t: number, side: number, hip: Vector3, knee: Vector3, ankle: Vector3) => void;
  private readonly hips: Joint;
  private readonly torso: Joint;
  private readonly chestRadius: number;
  private readonly skull: Joint;
  private readonly spine;
  private readonly bones;
  private readonly arms;
  private readonly feet;
  private readonly rifle;
  private readonly body: RifleBody;
  private readonly lead: number;
  private readonly running: boolean;
  private readonly impact: RaiderImpact | null;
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

  constructor(model: Object3D, private readonly pelvis: Bone, private readonly chest: Bone,
    private readonly head: Bone | null, bones: Bone[], velocity: Vector3, normal: Vector3,
    private readonly shot: Vector3, private readonly headshot: boolean, private readonly side: number,
    height: number, momentum: ReadonlyMap<Object3D, Vector3>, entrySide: number, world?: WorldColliders) {
    this.bones = bones.map(bone => ({ bone, rotation: bone.quaternion.clone() }));
    this.spine = model.getObjectByName("Spine");
    this.origin = position(model);
    this.ground = new FallGround(this.origin, normal.clone().normalize(), world);
    const basis = orientation(model);
    const forward = new Vector3(1, 0, 0).applyQuaternion(basis);
    this.modelInverse = basis.invert();
    this.velocity = velocity.clone().clampLength(0, 4);
    this.direction.crossVectors(shot, UP);
    const speed = this.velocity.length();
    this.pack = model.getObjectByName("Pack");
    this.running = speed > 2.15;
    const right = model.getObjectByName("Foot_R")!, left = model.getObjectByName("Foot_L")!;
    const step = position(right).sub(position(left));
    const stride = step.dot(this.velocity);
    this.lead = this.running ? (Math.abs(stride) > .1 ? Math.sign(stride) : step.y > 0 ? -1 : 1)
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
    const yawOffset = this.running ? this.lead * (headshot ? .365 : .20) : headshot ? side * .42
      : this.motion === "knees" ? this.lead * .42 : this.motion === "fold" ? -.22 * this.lead : .18 * side;
    this.direction.applyAxisAngle(UP, yawOffset + .16 * this.bias).normalize();
    const travel = actions[this.motion].at(-1)![0]!;
    this.impact = RaiderImpact.find(this.ground, this.origin, forward, this.direction, this.velocity, side, travel);
    this.support = new RaiderSupport(model, this.ground, this.overCover);
    this.impact?.landing(this.direction);
    this.forwardYaw = Math.atan2(-forward.z, forward.x);
    this.lateral.crossVectors(UP, this.direction);
    this.yaw = Math.atan2(this.direction.x, this.direction.z) + Math.PI / 2;
    const facing = Math.atan2(-forward.dot(this.lateral), -forward.dot(this.direction));
    // The two shoulders are staggered on this rig. Turn a prone fall enough
    // to clear the cheek, and a backward fall enough to clear the pack.
    this.roll = this.impact?.seated ? facing : Math.abs(facing) > 2.2 ? Math.sign(facing) * (this.motion === "knees" ? 2.19 : this.running ? (headshot ? 2.02 : 2.49) : 2.83)
      : facing > .38 || (facing >= -.38 && side > 0) ? clamp(1.42 + facing * .19, 1.38, 1.87)
      : clamp(-.87 + facing * .28, -1.55, -.82);
    const prone = Math.abs(this.roll) > 2;
    this.hips = new Joint(position(pelvis), prone ? (Math.abs(this.roll) < 2.25 ? .326 : .305) : .326 + .014 * this.roll, momentum.get(pelvis));
    this.torso = new Joint(position(chest), prone ? (Math.abs(this.roll) < 2.25 ? .323 : .307) : this.roll > 0 ? .374 : .356, momentum.get(chest));
    this.chestRadius = this.torso.radius;
    this.skull = new Joint(head ? position(head) : this.torso.start.clone().addScaledVector(UP, .32), this.running && this.headshot ? .231 : .216, head ? momentum.get(head) : undefined);
    this.segments = {
      hip: orientation(pelvis), spine: orientation(this.spine ?? pelvis), chest: orientation(chest),
      pelvisLength: this.spine?.position.length() ?? 0, spineLength: chest.position.length(),
      neck: head?.position.clone() ?? new Vector3(0, .32, 0),
    };
    this.release = (headshot ? 8 : this.motion === "knees" ? 18 : this.running ? 14 : 15) * STEP;
    this.rifle = new RaiderRifleDrop(model, this.velocity, this.direction, this.ground, this.release);
    this.feet = [right, left].map((foot, i) => {
      const shin = foot.parent!, thigh = shin.parent!;
      const hip = position(thigh), knee = position(shin);
      const ankle = new Joint(position(foot), .115, momentum.get(foot));
      const socket = pelvis.worldToLocal(hip.clone());
      return { sign: i === 0 ? 1 : -1, hip, knee, ankle, socket, upper: shin.position.length(),
        lower: foot.position.length(), axis: ankle.start.clone().sub(hip).normalize(), pole: knee.clone().sub(hip), swivel: 0 };
    });
    for (const foot of this.feet) {
      foot.pole.projectOnPlane(foot.axis).normalize();
      foot.swivel = this.swivel(foot.axis, foot.pole, foot.sign);
    }
    this.arms = [-1, 1].flatMap(sign => {
      const hand = model.getObjectByName(sign > 0 ? "Hand_R" : "Hand_L");
      return hand ? [new RaiderFallArm(chest, hand, sign, this.release - (sign < 0 ? 7 * STEP : 0),
        this.ground, momentum)] : [];
    });
    this.body = {
      hips: this.hips.p, chest: this.torso.p, head: this.skull.p,
      legs: this.feet.map(leg => ({ hip: leg.hip, knee: leg.knee, foot: leg.ankle.p })),
      arms: this.arms.map(arm => ({ shoulder: arm.shoulder, elbow: arm.forearm.p, hand: arm.wrist.p })),
    };
  }

  private lean(out: Quaternion, initial: Quaternion, pitch: number, roll: number, blend: number): void {
    this.rotation.setFromAxisAngle(UP, this.yaw + roll);
    this.rotation.premultiply(this.turn.setFromAxisAngle(this.lateral, pitch));
    this.rotation.premultiply(this.turn.setFromUnitVectors(UP, this.ground.normal));
    out.copy(initial).slerp(this.rotation, blend);
  }

  // Joint spheres do not fully describe the vest, pack or the sole. Resolve
  // residual penetration at the visible pose, keeping the rifle independent.
  finishContact(recheck = false): boolean {
    const moved = this.support.fit(this.pelvis, this.origin, recheck);
    if (moved > 0) this.rifle.update(this.frame * STEP);
    return moved > .008 * .008;
  }

  get blockedStride(): boolean { return this.running && !!this.impact; }

  get overCover(): boolean { return this.impact?.over ?? false; }

  wallLean(t: number): number {
    return this.impact?.seated ? this.impact.weight(t) : 0;
  }

  private drive(t: number): void {
    const clip = actions[this.motion];
    const f = Math.min(clip.length - 1, t * 30);
    const a = clip[Math.floor(f)]!, b = clip[Math.ceil(f)]!;
    const key = (i: number) => a[i]! + (b[i]! - a[i]!) * (f % 1);
    const blend = smoothstep(t, 0, this.headshot ? .115 : .19);
    const twist = smoothstep(t, .055, this.motion === "knees" ? .61 : .485);
    const impact = this.impact;
    const support = impact?.weight(t) ?? 0;
    const runningRoll = this.running && Math.abs(this.roll) > 2
      ? Math.sign(this.roll) * (this.headshot ? .64 : .41) * (1 - smoothstep(t, .29, .62)) : 0;
    const s = this.segments;
    const hipRoll = Math.abs(this.roll) > 2 ? this.roll + Math.sign(this.roll) * .28 : this.roll * .69;
    this.lean(this.hipRotation, s.hip, key(2), hipRoll, blend * .3 + twist * .7);
    this.lean(this.spineRotation, s.spine, key(3), this.roll + runningRoll, blend * .4 + twist * .6);
    const hit = Math.sin(Math.min(1, t / .16) * Math.PI);
    this.lean(this.chestRotation, s.chest, key(4), this.roll + runningRoll, blend * .5 + twist * .5);
    this.chestRotation.premultiply(this.turn.setFromAxisAngle(this.shot, hit * (this.motion === "knees" ? .035 : this.headshot ? .05 : .11)));
    this.chestRotation.premultiply(this.turn.setFromAxisAngle(UP, this.side * .16 * hit));
    // The struck shoulder recoils first. At a head hit, the upper body
    // loses tone over the failing leg instead of remaining on the sights.
    const give = Math.sin(Math.PI * Math.min(t / .44, 1));
    this.chestRotation.premultiply(this.turn.setFromAxisAngle(this.direction,
      this.lead * give * (this.headshot ? .29 : this.motion === "knees" ? .21 : this.motion === "back" ? .245 : .085)));
    const tip = this.running && this.headshot ? .28 * smoothstep(t, .24, .54) : 0;
    this.neck = clamp(key(5) - key(4) - tip, -.36, .23);
    const carry = this.running ? .82 * (1 - Math.exp(-t / .82)) : .22 * (1 - Math.exp(-t / .22));
    const p = this.hips.goal.copy(this.hips.start).addScaledVector(this.direction, key(0) + (this.headshot ? .056 * twist : 0))
      .addScaledVector(this.velocity, carry)
      .addScaledVector(this.lateral, (this.bias * .085 + this.lead * (this.headshot ? .09 : .055)) * twist);
    // Load the leading knee before the shoulders land. A leg hit takes
    // longer to buckle than a forward fold. Both keep their resting height.
    if (this.motion === "knees") {
      p.y -= .048 * Math.sin(Math.PI * Math.min(t / .80, 1));
      // Let the planted shin carry the torso through the sideways spill.
      p.y -= .058 * Math.sin(Math.PI * smoothstep(t, .35, .658));
    }
    if (this.motion === "back") p.y -= .061 * Math.sin(Math.PI * Math.min(t / .43, 1));
    if (this.motion === "fold") p.y -= .016 * Math.sin(Math.PI * Math.min(t / .40, 1));
    p.y += key(1) - 1.01 + (this.ground.floor(p) - this.origin.y) * twist;
    if (impact) {
      impact.hips(p, this.hips.start, t);
      const drop = smoothstep(t, impact.time, impact.time + .39);
      if (impact.seated) {
        // Keep a little flex at the waist as the pack takes the load.
        const slump = impact.tangent.dot(this.lateral) * (.07 + .27 * drop);
        const roll = this.forwardYaw - this.yaw;
        this.lean(this.hipRotation, this.hipRotation, .15 + .37 * drop, roll, support);
        this.lean(this.spineRotation, this.spineRotation, .19 - .10 * drop, roll, support);
        this.lean(this.chestRotation, this.chestRotation, -.12 - .37 * drop, roll + slump, support);
        this.chestRotation.premultiply(this.turn.setFromAxisAngle(this.direction, -slump * support));
        this.neck = MathUtils.lerp(this.neck, -.43, support);
      } else if (impact.over) {
        const fold = smoothstep(t, impact.time + .015, impact.time + .43);
        this.lean(this.hipRotation, this.hipRotation, 1.19 * fold, this.roll, support);
        this.lean(this.spineRotation, this.spineRotation, 1.38 * fold, this.roll, support);
        const sag = this.running ? .33 * smoothstep(t, .42, .76) : 0;
        this.lean(this.chestRotation, this.chestRotation, 1.74 * fold + sag, this.roll, support);
        this.neck = MathUtils.lerp(this.neck, this.running ? .40 : .24, fold);
      } else {
        // The nearer shoulder meets the wall first. Release into a turn
        // along the wall as the outside hip and elbow take the weight.
        const strike = smoothstep(t, .02, impact.time) * (1 - smoothstep(t, impact.time, impact.time + .22));
        this.axis.crossVectors(UP, impact.face.inward);
        this.chestRotation.premultiply(this.turn.setFromAxisAngle(this.axis, .48 * strike));
        this.spineRotation.premultiply(this.turn.setFromAxisAngle(this.axis, .29 * strike));
      }
    }
    this.torso.goal.copy(p)
      .addScaledVector(this.axis.copy(UP).applyQuaternion(this.hipRotation), s.pelvisLength)
      .addScaledVector(this.axis.copy(UP).applyQuaternion(this.spineRotation), s.spineLength);
    this.skull.goal.copy(s.neck).applyQuaternion(this.chestRotation).add(this.torso.goal);
  }

  private advance(t: number): void {
    this.drive(t);
    const release = this.running ? .526 : this.motion === "knees" ? .666 : this.headshot ? .455 : .506;
    const free = smoothstep(t, .16, release);
    const drive = .39 * (1 - free) + (this.impact?.seated || this.impact?.over ? free * .102 : 0);
    const { hips, torso, skull } = this;
    if (this.impact?.seated) hips.radius = .29 - .025 * smoothstep(t, .27, .55);
    if (this.motion === "knees" && !this.impact) hips.radius = .326 + .034 * smoothstep(t, .5, .7);
    hips.step(drive);
    torso.step(drive);
    skull.step(drive * .81);
    // Clearance changes as the load rolls across the vest, shoulder
    // pouch and backpack. Project those points onto the support normal.
    this.axis.copy(this.ground.normal).applyQuaternion(this.inverse.copy(this.chestRotation).invert());
    const { x, y, z } = this.axis;
    torso.radius = Math.max(this.chestRadius, .213*x + .10*y + .39*z, -.155*x + .06*y + .31*z,
      -.31*x - .385*y - .154*z);
    // The head and chest can settle farther into a side roll after the
    // initial impact on the shoulder and gear.
    const settle = smoothstep(t, .52, .78);
    const onSide = this.running && this.headshot && Math.abs(this.roll) > 2;
    if (onSide) torso.radius = Math.max(this.chestRadius, torso.radius - .046 * settle);
    skull.radius = .216 + (onSide ? .015 - .044 * settle : Math.abs(this.roll) > 2 ? 0 : -.012 * settle);
    if (this.impact?.over) {
      // Rest the middle of the vest on the edge instead of balancing
      // upright on the soles after a forward or backward run.
      torso.radius = this.roll > 0 ? .38 - .036 * settle : .314;
      skull.radius = .205;
    }
    const length = this.segments.spineLength + this.segments.pelvisLength;
    for (let i = 0; i < 3; i++) {
      link(hips.p, torso.p, length, .25);
      link(torso.p, skull.p, this.segments.neck.length(), .18);
      if (i < 2) {
        this.ground.constrain(hips.p, hips.radius);
        this.ground.constrain(torso.p, torso.radius);
        this.ground.constrain(skull.p, skull.radius);
      }
    }
    // A runner skids on the leading shoulder before the pack and hips
    // take up the remaining momentum. Friction rises as the slide slows.
    const glide = this.running && !this.impact ? 1 - smoothstep(t, .59, .77) : 0;
    hips.finish(this.ground, .58 + .412 * glide);
    torso.finish(this.ground, .54 + .423 * glide);
    skull.finish(this.ground, .50 + .37 * glide);
    if (this.pack) {
      const tug = this.lastRise - torso.velocity.y;
      this.lastRise = torso.velocity.y;
      this.packSpeed += tug * .98 - (this.packLag * 285 + this.packSpeed * 21) * STEP;
      this.packLag = clamp(this.packLag + this.packSpeed * STEP, -.085, .085);
    }
    // Fit the two authored spine segments to the constrained trunk.
    this.align(this.hipRotation, hips, torso);
    this.align(this.spineRotation, hips, torso);
    this.align(this.chestRotation, torso, skull);
    // A backpack contact should turn the shoulder, not fold the thorax.
    const bend = this.chestRotation.angleTo(this.spineRotation);
    const limit = .79 + (this.ground.hasSteps ? .16 : .035) * settle;
    if (bend > limit) this.chestRotation.slerp(this.spineRotation, 1 - limit / bend);
    for (const leg of this.feet) {
      const { sign, ankle } = leg;
      const bent = sign === this.lead;
      const kneel = this.motion === "knees";
      const prone = Math.abs(this.roll) > 2;
      const lane = prone ? -sign : sign;
      // The catch foot tries to finish its step. The other boot trails
      // behind with the lift and direction it had on the killing frame.
      // Release a trailing foot early as the pack arrests a backward run.
      // Otherwise the pelvis can fold right over the ankle at wall contact.
      const delay = this.impact?.seated && this.running ? .078
        : this.running ? (bent ? .275 : .14) : kneel ? (bent ? .285 : .365)
        : this.motion === "side" ? (bent ? .235 : .30) : (bent ? .25 : .17);
      const end = delay + (bent ? .33 : .28);
      const length = this.running || this.motion === "fold" ? (bent ? .655 : .855)
        : this.headshot ? (bent ? .49 : .675) : kneel ? (bent ? .725 : .58) : bent ? .61 : .805;
      const opening = this.motion === "side" ? .165 : this.headshot ? (bent ? .384 : .135)
        : kneel ? .29 : bent ? .28 : .20;
      ankle.goal.copy(hips.p).addScaledVector(this.direction, -length + sign * this.bias * .055)
        .addScaledVector(this.lateral, lane * opening);
      if (this.impact?.seated || this.impact?.over) {
        const reach = this.impact.over ? (bent ? .26 : .43) : bent ? .53 : .794;
        ankle.goal.copy(hips.p).addScaledVector(this.direction, -reach)
          .addScaledVector(this.lateral, sign * (bent ? .34 : .218));
      }
      ankle.goal.y = this.ground.floor(ankle.goal) + ankle.radius;
      const u = smoothstep(t, delay, end);
      ankle.goal.lerp(ankle.start, 1 - u);
      if (this.running && !this.impact) {
        const catchStep = (bent ? .103 : .015) * (1 - Math.exp(-t / .075)) * (1 - u);
        ankle.goal.addScaledVector(this.velocity, catchStep);
      }
      ankle.step(.16 * (1 - smoothstep(t, delay + .12, end + .09)));
      leg.hip.copy(leg.socket).applyQuaternion(this.hipRotation).add(hips.p);
      // A sliding hip can otherwise leave a fully extended leg hanging
      // above its floor target. Drag the boot only once it is out of reach.
      this.offset.subVectors(ankle.p, leg.hip);
      const reach = leg.upper + leg.lower - .008;
      if (t > .46 && this.offset.lengthSq() > reach * reach) {
        const span = Math.sqrt(Math.max(.005, reach * reach - this.offset.y ** 2));
        this.offset.setY(0).clampLength(0, span);
        const drag = smoothstep(t, .46, .7);
        ankle.p.x += (leg.hip.x + this.offset.x - ankle.p.x) * drag;
        ankle.p.z += (leg.hip.z + this.offset.z - ankle.p.z) * drag;
      }
      ankle.finish(this.ground, .38);
      this.axis.subVectors(ankle.p, leg.hip);
      const d = clamp(this.axis.length(), .1, leg.upper + leg.lower - .001);
      const along = (leg.upper ** 2 - leg.lower ** 2 + d*d) / (2*d);
      this.axis.normalize();
      this.offset.copy(leg.pole).applyQuaternion(this.turn.setFromUnitVectors(leg.axis, this.axis))
        .applyAxisAngle(this.axis, leg.swivel * this.kneeRelease(t, sign));
      const radius = Math.sqrt(Math.max(0, leg.upper ** 2 - along ** 2));
      leg.knee.copy(leg.hip).addScaledVector(this.axis, along).addScaledVector(this.offset, radius);
      this.kneeContact(leg.knee, leg.hip, this.offset.copy(ankle.p), leg.upper, leg.lower, sign);
      this.onLegStep?.(t, sign, leg.hip, leg.knee, ankle.p);
    }
    for (const arm of this.arms) {
      const wide = arm.sign === this.lead;
      const reach = (this.running || this.motion === "fold") && !wide && !this.headshot;
      arm.step(t, torso.p, this.chestRotation, this.lateral, this.direction, Math.abs(this.roll) > 2,
        wide, reach, this.headshot || this.motion === "side" || !wide, this.overCover, this.wallLean(t));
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
    if (this.head) {
      this.head.getWorldQuaternion(this.inverse).invert();
      const impulse = this.headshot ? HEADSHOT_HEAD_SNAP_RAD * (1 - smoothstep(t, .035, .18)) : 0;
      this.head.rotateOnAxis(this.axis.copy(this.shot).applyQuaternion(this.inverse), impulse);
      const settle = smoothstep(t, .48, .80);
      const sag = this.motion === "back" && !this.impact ? .29 : this.motion === "fold" ? .12 : 0;
      this.head.rotateOnAxis(this.axis.copy(this.lateral).applyQuaternion(this.inverse), this.neck + settle * sag);
      if (Math.abs(this.roll) > 2) {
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
      this.frame = this.neck = this.packSpeed = this.packLag = this.lastRise = 0;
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
    if (keys.Release_L !== undefined) weights[keys.Release_L] = smoothstep(elapsed, this.release - .09, this.release + .02);
    if (keys.Release_R !== undefined) weights[keys.Release_R] = smoothstep(elapsed, this.release - .025, this.release + .09);
  }

  /** Keep pressure under a supported boot until the body takes the load.
   * For an upright slump the two shadows remain beneath the heels. */
  shadow(mesh: Mesh, back: boolean, t: number, foot: Vector3, lift: number): number {
    const upright = this.impact?.seated || this.overCover;
    const transfer = upright ? 0 : smoothstep(t, back ? .29 : .23, back ? .5 : .435);
    const opacity = (1 - transfer) * (1 - smoothstep(lift, 0, .12)) + .83 * transfer;
    mesh.visible = opacity > 0;
    if (!mesh.visible) return 0;
    (back ? this.chest : this.pelvis).getWorldPosition(this.point);
    this.point.addScaledVector(this.direction, back ? .14 : -.15).lerp(foot, 1 - transfer);
    this.point.y = this.ground.floor(this.point) + .006;
    this.ground.normalAt(this.point, this.surfaceNormal);
    mesh.position.copy(this.point.sub(this.origin).applyQuaternion(this.modelInverse));
    mesh.quaternion.setFromUnitVectors(this.axis.set(0, 0, 1), this.surfaceNormal);
    this.axis.copy(this.direction).applyQuaternion(this.inverse.copy(mesh.quaternion).invert());
    mesh.rotateZ(Math.atan2(this.axis.y, this.axis.x));
    mesh.quaternion.premultiply(this.modelInverse);
    mesh.scale.set(1 + .98 * transfer, 1 + 1.5 * transfer, 1);
    return opacity;
  }

  // Compute one signed swivel for the whole fall. Re-evaluating the
  // shortest arc each frame swaps branches as a knee passes behind the hip.
  swivel(axis: Vector3, pole: Vector3, side: number): number {
    const prone = Math.abs(this.roll) > 2;
    const lane = (prone ? -1 : 1) * side;
    const end = this.direction.clone().negate().addScaledVector(this.lateral, .17 * lane).setY(-.24).normalize();
    const from = pole.clone().applyQuaternion(this.turn.setFromUnitVectors(axis, end));
    const out = this.lateral.clone().multiplyScalar(lane);
    const to = out.addScaledVector(UP, prone ? -.215 : this.headshot ? -.165 : .22).projectOnPlane(end).normalize();
    return Math.atan2(this.axis.crossVectors(from, to).dot(end), from.dot(to));
  }

  kneeRelease(t: number, side: number): number {
    const first = side === this.lead;
    if (this.impact?.seated) return .65 * smoothstep(t, .14, .58);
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
    if (this.running || this.motion === "fold") return smoothstep(t, first ? .20 : .065, first ? .44 : .31);
    return smoothstep(t, first ? .16 : .095, .395);
  }

  lift(t: number, side: number): number {
    const first = side === this.lead;
    if (this.impact?.over && this.running && !first) {
      // Momentum lifts the trailing boot as the edge catches the vest.
      return .23 * Math.sin(Math.PI * smoothstep(t, this.impact.time, this.impact.time + .57));
    }
    if (this.impact?.seated || this.impact?.over) return 0;
    // Leave a support point until a knee, hand or hip actually takes over.
    if (first && !this.running) return 0;
    const start = this.running && first ? .399 : this.motion === "knees" ? .255 : .18;
    const duration = first ? .37 : this.motion === "knees" ? .41 : .33;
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
      ray.subVectors(ankle, knee).setLength(lower);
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

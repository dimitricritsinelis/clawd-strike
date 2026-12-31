import { MathUtils, Quaternion, Vector3, type Object3D, type Skeleton } from "three";
import { limitRaiderWrist } from "./RaiderLimb";
import type { RifleBody } from "./RaiderRifleDrop";
import type { RaiderFall } from "./RaiderFall";
import type { WorldColliderEntry } from "../sim/collision/WorldColliders";
import { FallGround, Joint, link, STEP } from "./RaiderRagdoll";

const { clamp, smoothstep } = MathUtils;
const UP = new Vector3(0, 1, 0);
const NEUTRAL = new Quaternion();
// Continuous resistance over the final third of the joint's travel.
function resist(value: number, limit: number): number {
  const excess = Math.abs(value) / limit - 2 / 3;
  return excess <= 0 ? value : Math.sign(value) * limit * (2 + Math.tanh(3 * excess)) / 3;
}

const point = (bone: Object3D) => bone.getWorldPosition(new Vector3());

export class RaiderFallArm {
  readonly shoulder = new Vector3();
  readonly forearm: Joint;
  readonly wrist: Joint;
  private readonly collar: Vector3;
  private readonly clavicle: Vector3;
  private readonly shrug = new Quaternion();
  private readonly bend: Vector3;
  private readonly grip: Vector3;
  private readonly upperRest: Quaternion;
  private readonly lowerRest: Quaternion;
  private readonly hinge = new Vector3();
  private readonly initialFlex: number;
  private flex: number;
  private readonly upper = new Quaternion();
  private readonly lower = new Quaternion();
  private readonly plane = new Vector3();
  private readonly swing = new Quaternion();
  private readonly ray = new Vector3();
  private readonly pole = new Vector3();
  private readonly handRest: Quaternion;
  private readonly handBindInverse = new Quaternion();
  private readonly handRotation = new Quaternion();
  private readonly rotation = new Quaternion();
  private readonly upperLength: number;
  private readonly lowerLength: number;
  private readonly axis = new Vector3();
  private readonly offset = new Vector3();
  private readonly palmOffset = new Vector3();
  private readonly target = new Vector3();
  private readonly vest = new Vector3();
  private readonly belt = new Vector3();
  private readonly pack = new Vector3();
  private readonly packBase = new Vector3();
  private readonly scarf = new Vector3();
  private readonly hood = new Vector3();
  private readonly probe = new Vector3();
  private readonly correction = new Vector3();

  constructor(chest: Object3D, private readonly hand: Object3D, readonly sign: number,
    private readonly release: number, private readonly ground: FallGround,
    momentum: ReadonlyMap<Object3D, Vector3>, skeleton?: Skeleton) {
    const elbow = hand.parent!, upper = elbow.parent!;
    const inverse = chest.getWorldQuaternion(new Quaternion()).invert();
    this.upperRest = upper.getWorldQuaternion(new Quaternion()).premultiply(inverse);
    this.lowerRest = elbow.quaternion.clone();
    // Both bones point along local +Y. Keep the flexion axis from the
    // actual grip, which differs between the support and trigger arms.
    this.axis.copy(UP).applyQuaternion(this.lowerRest);
    this.flex = this.initialFlex = UP.angleTo(this.axis);
    this.hinge.crossVectors(UP, this.axis).normalize();
    this.handRest = hand.quaternion.clone();
    // The killing pose may already have the wrist bent for a turn or
    // radio call. Measure travel from the same bind as the living grip.
    const handBind = skeleton?.boneInverses[skeleton.bones.findIndex(bone => bone === hand)];
    const elbowBind = skeleton?.boneInverses[skeleton.bones.findIndex(bone => bone === elbow)];
    if (handBind && elbowBind) {
      this.handBindInverse.setFromRotationMatrix(handBind)
        .multiply(this.rotation.setFromRotationMatrix(elbowBind).invert()).normalize();
    } else this.handBindInverse.copy(this.handRest).invert();
    this.upperLength = elbow.position.length();
    this.lowerLength = hand.position.length();
    this.forearm = new Joint(point(elbow), .106, momentum.get(elbow));
    this.wrist = new Joint(point(hand), .108, momentum.get(hand));
    this.collar = chest.worldToLocal(point(upper.parent!));
    this.clavicle = chest.worldToLocal(point(upper)).sub(this.collar);
    this.bend = chest.worldToLocal(point(elbow));
    this.grip = chest.worldToLocal(point(hand));
  }

  reset(): void {
    this.shrug.identity();
    this.flex = this.initialFlex;
    this.forearm.radius = .106;
    this.wrist.radius = .108;
    this.forearm.reset();
    this.wrist.reset();
    this.handRotation.copy(this.handRest);
  }

  // The sleeve and hand can be on opposite sides of the same edge.
  private gap(p: Vector3, box?: WorldColliderEntry): number {
    if (box && p.y > box.maxY - .04 && p.x > box.minX - .045 && p.x < box.maxX + .045 &&
      p.z > box.minZ - .045 && p.z < box.maxZ + .045) return p.y - box.maxY;
    return p.y - this.ground.floor(p);
  }

  support(box?: WorldColliderEntry): number {
    const { wrist, forearm } = this;
    const gap = Math.min(this.gap(wrist.p, box) - wrist.radius, this.gap(forearm.p, box) - forearm.radius);
    return 1 - smoothstep(gap, .004, .055);
  }

  step(t: number, chest: Vector3, rotation: Quaternion, lateral: Vector3, direction: Vector3,
    prone: boolean, wide: boolean, reach: boolean, motion: RaiderFall["motion"], overCover: WorldColliderEntry | undefined, seated: number,
    body: RifleBody, free: boolean, unobstructed: boolean, wallSide: number): void {
    const { shoulder, forearm, wrist, sign } = this;
    const hangingArm = wallSide && sign !== wallSide;
    const age = t - this.release;
    const space = overCover ? 0 : 1 - seated;
    // When a side impact turns the fall along a wall, let the outside
    // support arm drop away from the vest instead of sweeping over it.
    const graze = motion === "side" && !unobstructed && !prone && wide && sign < 0;
    const sweep = space * smoothstep(-sign * this.axis.set(1, 0, 0).applyQuaternion(rotation).dot(lateral), .09, .62)
      * (prone ? smoothstep(age, .155, .31) : smoothstep(age, 0, .125)) * (graze ? .10 : 1);
    // In a backward fall with space behind the trigger shoulder, the hand
    // drops away from the face before the shoulder carries it past the pack.
    const outside = sign > 0 && !prone && unobstructed && (motion === "back" || motion === "snap");
    const roll = outside ? smoothstep(t, .235, .515) : 0;
    // A hanging arm depresses the collarbone. A trapped elbow lifts it.
    // Solve the socket with the same pivot used to skin the shoulder.
    if (age > 1e-7) {
      this.offset.subVectors(forearm.p, shoulder).normalize().applyQuaternion(this.swing.copy(rotation).invert());
      const lift = this.support(overCover);
      this.axis.copy(this.clavicle).normalize();
      this.target.copy(this.axis).addScaledVector(this.offset, .19);
      // A grounded shoulder rolls forward over the sleeve.
      const compression = this.ground.hasSteps ? 0 : 1 - smoothstep(this.gap(shoulder, overCover), .06, .135);
      this.target.x += .07 * seated + .32 * compression + (outside ? -.55 : 1.04) * sweep;
      if (hangingArm) this.target.x += .25 * seated;
      this.target.y += .19 * lift - .055 - (outside ? .12 - .46 * roll : sign > 0 ? .26 : 0) * sweep;
      if (compression > 0) {
        this.ground.normalAt(shoulder, this.offset).applyQuaternion(this.swing);
        this.target.addScaledVector(this.offset, .26 * compression);
      }
      this.shrug.slerp(this.swing.setFromUnitVectors(this.axis, this.target.normalize()), .12);
    }
    shoulder.copy(this.clavicle).applyQuaternion(this.shrug).add(this.collar).applyQuaternion(rotation).add(chest);
    forearm.goal.copy(this.bend).applyQuaternion(rotation).add(chest);
    wrist.goal.copy(this.grip).applyQuaternion(rotation).add(chest);
    if (age <= 1e-7) {
      this.upper.multiplyQuaternions(rotation, this.upperRest);
      this.lower.multiplyQuaternions(this.upper, this.lowerRest);
      this.plane.copy(this.hinge).applyQuaternion(this.upper);
      this.handRotation.copy(this.handRest);
      forearm.step(1);
      wrist.step(1);
      forearm.finish(this.ground);
      wrist.finish(this.ground);
      return;
    }

    const lane = prone ? -sign : sign;
    const slack = motion === "snap" || motion === "side" || !wide;
    const fold = motion === "fold";
    const drape = overCover && overCover.maxY - this.ground.floor(shoulder) < 1.1;
    const travel = drape && sign > 0 ? .213 : motion === "snap" ? .23 : fold ? (reach ? .235 : .218) : reach ? .30 : slack ? .29 : .382;
    // Let the elbow clear the thigh before the hand drops. The edge of
    // a crate catches the sleeve farther out than a seated slump.
    const kneel = motion === "knees" ? space : 0;
    const spread = motion === "side" || motion === "back" || motion === "snap";
    const opening = drape ? (sign < 0 ? .035 : .008) : .08 + (spread ? .056 : -.02) * space + .072 * kneel;
    this.target.copy(shoulder).addScaledVector(lateral, lane * ((wide ? .235 : .16) + opening))
      .addScaledVector(direction, drape ? (sign < 0 ? .29 : -.21) : reach ? .10 : -.145 + .07 * space + .055 * kneel);
    this.target.y = Math.max(this.ground.floor(this.target) + .11, shoulder.y - .24 - .065 * space);
    const thigh = body.legs[sign > 0 ? 0 : 1]!;
    if (seated) {
      this.offset.copy(shoulder).addScaledVector(lateral, sign * (free ? .235 : wide ? .135 : .16))
        .addScaledVector(direction, free ? .045 : wide ? -.085 : -.18);
      if (hangingArm) {
        this.offset.copy(shoulder).addScaledVector(lateral, .22 * sign).addScaledVector(direction, -.1);
      }
      this.offset.y -= .28;
      this.target.lerp(this.offset, seated);
    }
    const yieldArm = space * (slack ? .041 : .024);
    forearm.goal.lerp(this.target, smoothstep(age, 0, travel - yieldArm));
    this.target.addScaledVector(lateral, lane * (drape ? (sign < 0 ? .015 : .04) : (wide && !fold ? .16 : .055) + .10 * space))
      .addScaledVector(direction, drape ? (sign < 0 ? .30 : -.16) : reach ? .17 : fold ? -.19 : -.185 + .14 * space + .06 * kneel);
    this.target.y = Math.max(this.ground.floor(this.target) + .113, this.target.y - (reach ? .27 : .215 - .10 * space - .06 * kneel));
    if (seated) {
      // The near hand falls outside the knee. The other folds beside the lap.
      if (hangingArm) {
        this.offset.copy(shoulder).addScaledVector(lateral, .35 * sign).addScaledVector(direction, -.23);
        this.offset.y -= .54;
      } else if (wallSide) {
        this.offset.copy(shoulder).addScaledVector(direction, -.31).addScaledVector(lateral, .33 * sign).addScaledVector(UP, -.46);
      } else if (free) {
        this.offset.copy(shoulder).addScaledVector(lateral, .32 * sign).addScaledVector(UP, -.42);
      } else if (wide) {
        this.offset.copy(shoulder).addScaledVector(direction, motion === "snap" ? -.42 : -.35)
          .addScaledVector(lateral, .25 * sign).addScaledVector(UP, -.44);
      } else {
        this.offset.set(.38, -.27, sign * .235).applyQuaternion(rotation).add(shoulder);
      }
      this.target.lerp(this.offset, seated);
    }
    if (drape && sign < 0) {
      // The fingertips reach the lip before the wrist sphere. Let the
      // hand slide on the top instead of catching under the edge.
      const gap = Math.max(overCover.minX - this.target.x, this.target.x - overCover.maxX,
        overCover.minZ - this.target.z, this.target.z - overCover.maxZ);
      this.target.y = Math.max(this.target.y, overCover.maxY + .16 - Math.max(0, gap - .18));
    }
    wrist.goal.lerp(this.target, smoothstep(age, .026 - .022 * kneel, travel + .043 - .04 * kneel));
    // As the shoulder rolls over, a lateral swing would drive the sleeve
    // straight back into the pack. Carry it around the outside instead.
    if (outside && sweep) {
      this.offset.set(-.06 - .14 * roll, -.16 + .25 * roll, .22 - .145 * roll).applyQuaternion(rotation).add(shoulder);
      forearm.goal.lerp(this.offset, sweep);
      this.offset.set(.035 - .475 * roll, -.26 + .44 * roll, .34 - .47 * roll).applyQuaternion(rotation).add(shoulder);
      wrist.goal.lerp(this.offset, sweep);
    } else if (sweep) {
      this.offset.set(.25, sign > 0 ? -.15 : .05, sign * .06).applyQuaternion(rotation).add(shoulder);
      forearm.goal.lerp(this.offset, sweep);
      this.offset.set(.44, sign > 0 && !prone ? (wide ? -.015 : .13) : .225, -sign * .33).applyQuaternion(rotation).add(shoulder);
      wrist.goal.lerp(this.offset, sweep);
    }
    const sideCatch = motion === "side" && wide && unobstructed && !this.ground.hasSteps;
    if (sideCatch) {
      // Reach just outside the loaded knee before the hip comes down.
      // The elbow opens first, then yields as the sleeve meets the floor.
      const brace = smoothstep(age, .026, .19) * (1 - smoothstep(t, .373, .487));
      this.offset.copy(shoulder).addScaledVector(lateral, lane * .138).addScaledVector(direction, .088);
      this.offset.y -= .234;
      forearm.goal.lerp(this.offset, brace);
      this.offset.addScaledVector(lateral, lane * .124).addScaledVector(direction, .101);
      this.offset.y -= .263;
      wrist.goal.lerp(this.offset, brace);
    }
    // When the hand reaches the floor the weight shifts to the elbow.
    // Reduce the reach drive rather than keeping the arm braced.
    const release = (hangingArm ? .69 : reach ? .425 : .51) - yieldArm + .26 * sweep;
    const clearance = this.gap(wrist.p, overCover);
    const contact = 1 - smoothstep(clearance, wrist.radius, wrist.radius + .125);
    const drive = (.11 + .028 * seated) * (1 - smoothstep(age, .095, release)) * (1 - .76 * contact);
    const damping = .934 + .058 * smoothstep(age, .23, .49) - .44 * smoothstep(t, .90, 1.17)
      - .19 * seated * smoothstep(t, .50, .76)
      - .18 * (1 - smoothstep(clearance, .16, .38));
    forearm.velocity.multiplyScalar(damping);
    wrist.velocity.multiplyScalar(damping);
    // Compression through the wrist or elbow gradually takes over
    // from gravity. Damping alone leaves the free hand creeping.
    const balance = smoothstep(t, .95, 1.18) * Math.max(contact, this.support(overCover));
    forearm.step(drive, balance);
    if (!overCover) {
      const hanging = smoothstep(age, .27, .52) * (1 - smoothstep(t, .74, .98));
      wrist.velocity.y -= .31 * hanging * (1 - contact);
    }
    wrist.step(drive * (1 - .28 * smoothstep(age, .085, .26)), balance * contact);

    const a = this.upperLength, b = this.lowerLength;
    // The arm pulled out by the fall opens farther. Keep a softer bend on
    // the trailing side, which stopped carrying the rifle separately.
    const loaded = this.ground.hasSteps ? 0 : 1 - smoothstep(this.gap(shoulder, overCover), .06, .135);
    const resting = !prone && unobstructed && !this.ground.hasSteps
      ? smoothstep(age, .31, .49) * (1 - smoothstep(this.gap(shoulder), .12, .17))
        * smoothstep(clearance - wrist.radius, .001, .04) : 0;
    if (resting) wrist.p.y -= resting * Math.min(.012, (clearance - wrist.radius) * .3);
    const softness = .18 * space * (1 - smoothstep(age, .21, .52));
    const releaseRate = 5 + 8 * smoothstep(this.flex, .18, .8);
    const minFlex = Math.max(MathUtils.lerp(hangingArm || wide ? .38 : .74, .27, loaded) + (outside ? 0 : .33) * sweep + softness, this.flex - releaseRate * STEP);
    const maxFlex = Math.min(145 * Math.PI / 180, this.flex + 13 * STEP);
    const minReach = Math.sqrt(a*a + b*b + 2*a*b * Math.cos(maxFlex));
    const maxReach = Math.sqrt(a*a + b*b + 2*a*b * Math.cos(minFlex));
    // A palm contacting the floor must take some weight before the wrist.
    const elbowDrop = (forearm.p.y - wrist.p.y) / b;
    this.rotation.multiplyQuaternions(this.lower, this.handRotation).invert();
    this.ground.normalAt(wrist.p, this.offset).applyQuaternion(this.rotation);
    const pad = .05 * this.offset.x - .15 * this.offset.y + sign * .118 * this.offset.z;
    // Heel of the hand, thumb and fingertips have different clearance.
    // Once the falling palm stops turning, let the unloaded wrist settle.
    const relax = sideCatch ? smoothstep(t, .368, .534)
      : smoothstep(age, overCover || fold ? .23 : .395, overCover || fold ? .56 : .71);
    const { x, y, z } = this.offset;
    const fingers = sign < 0 ? -.034*x - .221*y - .062*z + .016 : -.195*y + .014*z + .018;
    const thumb = sign < 0 ? .035*x - .16*y + .015*z + .014 : .042*x - .14*y + .052*z + .021;
    // The fingertips can hang beyond the far edge. Only the portion over
    // the top face carries the weight of the forearm.
    const heel = drape ? smoothstep(Math.max(overCover.minX - wrist.p.x, wrist.p.x - overCover.maxX,
      overCover.minZ - wrist.p.z, wrist.p.z - overCover.maxZ), -.23, -.045) * contact : 0;
    const palm = Math.max(.045, (1 - .56 * heel) * Math.max(pad * .77, fingers, thumb));
    wrist.radius = MathUtils.lerp(Math.max(.112 + .062 * smoothstep(elbowDrop, .65, .99),
      Math.min(.197, pad + .007)), Math.min(.215, palm), relax);
    // On a side catch either glove can land fingertips first. The
    // trigger fingers are still curling back as the palm rolls down.
    if (sign < 0 && !overCover) wrist.radius = Math.max(wrist.radius, Math.min(.235, fingers));
    else if (sideCatch) wrist.radius = Math.max(wrist.radius, fingers - .016);
    // Under a loaded shoulder the sleeve flattens. Slide the hand out
    // along the floor instead of lifting the trunk on a trapped elbow.
    forearm.radius = .106 - .022 * loaded;
    this.rotation.multiplyQuaternions(rotation, this.upperRest);
    this.axis.set(.40, -1, sign * .72).normalize().applyQuaternion(rotation);
    // On a forward headshot the stock needs time to drop between the arms.
    const contactWeight = prone && motion === "snap" ? smoothstep(age, .095, .18) : smoothstep(age, .012, .105);
    const palmOffset = this.palmOffset.set(sign < 0 ? .03 : -.02, .17, sign < 0 ? .06 : -.015)
      .applyQuaternion(this.handRotation).applyQuaternion(this.lower);

    // The pack sits behind and left of the spine on the installed rig.
    // Move both volumes with the chest, including during the shoulder roll.
    this.vest.set(0, .12, -.045).applyQuaternion(rotation).add(chest);
    this.belt.set(0, -.225, -.055).applyQuaternion(rotation).add(chest);
    this.pack.set(-.28, .065, -.083).applyQuaternion(rotation).add(chest);
    this.packBase.set(-.28, -.10, -.083).applyQuaternion(rotation).add(chest);
    this.scarf.set(.13, .28, .092).applyQuaternion(rotation).add(chest);
    this.hood.set(.095, .43, .074).applyQuaternion(rotation).add(chest);
    const grounded = smoothstep(age, .27, .5) * (1 - smoothstep(this.gap(shoulder), .125, .23)) * (1 - .5 * contact);
    // The left arm releases first. Its current pose guides the trailing hand.
    const other = sign > 0 && body.arms.length === 2 ? body.arms[0] : undefined;
    for (let i = 0; i < 4; i++) {
      // Let the wrist drop under gravity without pushing the settled
      // elbow sideways. The final two-link solve still enforces reach.
      if (i === 3 && resting && t > .84) wrist.resistSlide(smoothstep(t, .84, 1.14));
      this.offset.subVectors(forearm.p, shoulder);
      const across = this.offset.dot(this.axis);
      const limit = -(.52 + .40 * roll) * a;
      if (across < limit) forearm.p.addScaledVector(this.axis, limit - across);
      link(shoulder, forearm.p, a);
      link(forearm.p, wrist.p, b, .40);
      link(shoulder, wrist.p, clamp(wrist.p.distanceTo(shoulder), minReach, maxReach));
      this.articulate(i === 3, age, grounded, resting);
      if (i < 3) {
        this.clear(forearm.p, body.chest, body.head, .221, contactWeight);
        this.clearBody(0, hangingArm ? .19 : sign < 0 ? .137 : .113 + .027 * seated, contactWeight);
        this.clearBody(.5, .096, contactWeight);
        this.clearBody(1, .082, contactWeight);
        this.clearBody(1, .062, contactWeight, palmOffset);
        if (other) {
          this.clear(wrist.p, other.shoulder, other.elbow, .191, contactWeight);
          this.clear(wrist.p, other.elbow, other.hand, .179, contactWeight);
          this.ray.copy(wrist.p).add(palmOffset);
          this.clear(this.ray, other.elbow, other.hand, .168, contactWeight, wrist.p);
          this.ray.copy(wrist.p).add(palmOffset);
          this.clear(this.ray, other.shoulder, other.elbow, .192, contactWeight, wrist.p);
          this.ray.copy(wrist.p).add(palmOffset);
          this.clear(this.ray, body.legs[1]!.hip, body.legs[1]!.knee, .20, contactWeight, wrist.p);
        }
        this.clear(forearm.p, thigh.hip, thigh.knee, hangingArm ? .265 : .248, contactWeight);
        this.clear(wrist.p, thigh.hip, thigh.knee, .227, contactWeight);
        this.ray.copy(wrist.p).add(palmOffset);
        this.clear(this.ray, thigh.hip, thigh.knee, hangingArm ? .224 : .202, contactWeight, wrist.p);
        if (hangingArm) this.clear(this.ray, body.hips, thigh.hip, .26, contactWeight, wrist.p);
        this.ray.lerpVectors(forearm.p, wrist.p, .42);
        this.clear(this.ray, thigh.hip, thigh.knee, hangingArm ? .27 : .242, contactWeight, wrist.p);
        const depth = this.ground.support(forearm.p, forearm.radius) - forearm.p.y;
        if (depth > 0) {
          wrist.p.y += depth * .15;
          this.offset.subVectors(wrist.p, forearm.p).setY(0).normalize();
          wrist.p.addScaledVector(this.offset, depth * .4);
          forearm.p.y += depth;
        }
        this.ground.constrainSolid(forearm.p, forearm.radius);
        this.ground.constrain(wrist.p, wrist.radius);
        if (drape && sign > 0) {
          // The trigger hand curls back past the near lip. The wrist can
          // clear it while the fingers are still above the top. Resolve
          // that contact here before it can lift the entire torso.
          this.target.copy(wrist.p).add(palmOffset);
          this.offset.copy(this.target);
          if (this.ground.constrainSolid(this.target, .052)) {
            wrist.p.add(this.offset.subVectors(this.target, this.offset));
          }
        }
        if (this.ground.hasSteps) {
          // The elbow can clear a tread while the sleeve intersects its lip.
          this.target.lerpVectors(shoulder, forearm.p, .7);
          const lift = this.ground.support(this.target, .125) - this.target.y;
          if (lift > 0) forearm.p.y += lift;
          for (let k = 1; k <= 3; k++) {
            this.target.lerpVectors(forearm.p, wrist.p, k / 4);
            const depth = this.ground.support(this.target, .093) - this.target.y;
            if (depth > 0) {
              forearm.p.y += depth;
              wrist.p.y += depth;
            }
          }
        }
        // An edge may lie between both endpoints of the forearm.
        if (this.ground.solids.length) {
          for (let k = 1; k <= (overCover ? 3 : 1); k++) {
            this.target.lerpVectors(shoulder, forearm.p, overCover ? k / 4 : .62);
            this.offset.copy(this.target);
            const sleeve = .085 + k * .016 - (drape ? .055 * loaded : 0);
            if (this.ground.constrainSolid(this.target, overCover ? sleeve : .121)) {
              forearm.p.addScaledVector(this.offset.subVectors(this.target, this.offset), 1.35);
              // Carry the first impact through the arm, then let the
              // forearm drape over the edge with the elbow supported.
              wrist.p.addScaledVector(this.offset, .94 - .83 * smoothstep(t, .46, .61));
            }
          }
          this.target.lerpVectors(forearm.p, wrist.p, .46);
          this.offset.copy(this.target);
          if (this.ground.constrainSolid(this.target, drape ? .087 : .105)) {
            this.offset.subVectors(this.target, this.offset);
            forearm.p.add(this.offset);
            wrist.p.add(this.offset);
          }
        }
      }
    }
    forearm.finish(this.ground, .43);
    wrist.finish(this.ground, .38);

    // Open the grip with a loose wrist. Approach the tangent only on contact,
    // limiting flexion even when the forearm is almost vertical.
    const loose = smoothstep(age, .018, motion === "snap" || fold ? .17 : sign < 0 ? .23 : .29);
    this.rotation.copy(this.handRest).slerp(NEUTRAL, .90 * loose);
    this.axis.copy(UP).applyQuaternion(this.rotation).applyQuaternion(this.lower);
    const normal = this.ground.normalAt(wrist.p, this.target);
    this.offset.crossVectors(this.axis, normal);
    if (this.offset.lengthSq() > .001) {
      const angle = Math.asin(clamp(this.axis.dot(normal), -1, 1));
      const sag = -(.48 + .09 * Math.sin(Math.PI * loose)) * loose * this.offset.length();
      const tilt = drape ? .41 : .27 + .29 * loaded;
      const bend = MathUtils.lerp(sag, -angle - tilt, contact);
      this.offset.normalize().applyQuaternion(this.swing.copy(this.lower).invert());
      // Resist the ground correction. Axial roll belongs to the forearm.
      this.offset.set(resist(this.offset.x * bend, .43), 0, resist(this.offset.z * bend, .72));
      const angleRad = this.offset.length();
      this.rotation.premultiply(this.swing.setFromAxisAngle(this.offset.normalize(), angleRad));
    }
    this.handRotation.rotateTowards(this.rotation, (10 - 7 * relax) * (1 - smoothstep(t, .92, 1.2)) * STEP);
    limitRaiderWrist(this.handRotation, this.handBindInverse, this.swing, this.axis);
  }

  private clearBody(along: number, radius: number, weight: number, palm?: Vector3): void {
    const { probe, correction, forearm, wrist } = this;
    probe.lerpVectors(forearm.p, wrist.p, along);
    if (palm) probe.add(palm);
    correction.copy(probe);
    this.clear(probe, this.belt, this.vest, .30 + radius, weight);
    this.clear(probe, this.packBase, this.pack, .25 + radius, weight);
    this.clear(probe, this.scarf, this.hood, .18 + radius, weight);
    correction.subVectors(probe, correction).clampLength(0, .025);
    forearm.p.addScaledVector(correction, 1 - along);
    wrist.p.addScaledVector(correction, along);
  }

  private clear(point: Vector3, start: Vector3, end: Vector3, radius: number, weight: number, joint = point): void {
    this.offset.subVectors(end, start);
    const along = clamp(this.target.subVectors(point, start).dot(this.offset) / this.offset.lengthSq(), 0, 1);
    this.target.addScaledVector(this.offset, -along);
    const distance = this.target.length();
    if (distance < radius) joint.addScaledVector(this.target, weight * (radius - distance) / Math.max(distance, .001));
  }

  /** Carry the last bend plane through extension. Solve the two bones
   * together, allowing the elbow to swivel but never bend backward. */
  private articulate(commit: boolean, age: number, grounded: number, resting: number): void {
    const { shoulder, forearm, wrist, ray, pole, plane, swing, offset, target } = this;
    const a = this.upperLength, b = this.lowerLength;
    ray.subVectors(wrist.p, shoulder);
    const d = Math.max(.001, ray.length());
    ray.divideScalar(d);
    pole.crossVectors(ray, plane).normalize();
    target.subVectors(forearm.p, shoulder).projectOnPlane(ray);
    const turn = Math.atan2(offset.crossVectors(pole, target).dot(ray), pole.dot(target));
    // Limit rotation about the upper arm as the chest rolls underneath it.
    target.copy(UP).applyQuaternion(this.rotation);
    // A nearly reversed arm has no stable shortest twist back to aim.
    // Keep its existing bend plane as the shoulder settles.
    const correction = smoothstep(target.dot(ray), -.95, -.65);
    swing.setFromUnitVectors(target, ray);
    target.copy(this.hinge).applyQuaternion(this.rotation).applyQuaternion(swing);
    offset.crossVectors(ray, target);
    const twist = Math.atan2(-target.dot(pole), offset.dot(pole));
    // Resistance builds before the stop. A folded arm loses rotation.
    const range = 1.88 - .38 * smoothstep(this.flex, .86, 2.4);
    // When the shoulder is down, let the elbow swivel toward the floor
    // instead of supporting an upright forearm on the tip of the elbow.
    const free = 1 - .76 * smoothstep(Math.abs(twist), range - .48, range);
    let swivel = MathUtils.lerp(turn, clamp(twist + turn * free, -range, range) - twist, correction);
    if (grounded) {
      // The sleeve is thicker than the glove. Roll the bend plane a
      // little past horizontal so both can rest, instead of levering
      // the wrist up as the elbow compresses beneath the shoulder.
      const flat = Math.atan2(offset.y * Math.sign(target.y), Math.abs(target.y));
      const angle = clamp(flat - .24 * Math.sign(target.y), -range, range);
      swivel += clamp(flat - twist, -1, 1) * grounded * .075;
      swivel = MathUtils.lerp(swivel, clamp(angle - twist, -1, 1) * .15, resting);
    }
    const limit = 11 * STEP * (1 - smoothstep(age, .65, .96));
    pole.applyAxisAngle(ray, clamp(swivel, -limit, limit));
    const along = (a*a - b*b + d*d) / (2*d);
    const height = Math.sqrt(Math.max(a*a - along*along, 0));
    forearm.p.copy(shoulder).addScaledVector(ray, along).addScaledVector(pole, height);
    if (!commit) return;
    plane.crossVectors(pole, ray).normalize();
    target.subVectors(forearm.p, shoulder).normalize();
    offset.copy(UP).applyQuaternion(this.upper);
    this.upper.premultiply(swing.setFromUnitVectors(offset, target));
    offset.copy(this.hinge).applyQuaternion(this.upper);
    this.upper.premultiply(swing.setFromUnitVectors(offset, plane)).normalize();
    this.flex = Math.acos(clamp((d*d - a*a - b*b) / (2*a*b), -1, 1));
    this.lower.copy(this.upper).multiply(swing.setFromAxisAngle(this.hinge, this.flex - this.initialFlex))
      .multiply(this.lowerRest).multiply(swing.setFromAxisAngle(UP, this.sign * .45 * smoothstep(age, .04, .41)));
  }

  // A boot or sleeve can raise the entire skin after the last physics pass.
  // Pivot the free arm back onto its original support without changing the
  // elbow or wrist angles, or feeding a render correction into the next tick.
  settlePalm(lift: number): void {
    const { wrist, forearm, shoulder, offset, axis } = this;
    const socket = this.gap(shoulder);
    const free = smoothstep(socket, .15, .28);
    const clearance = this.gap(wrist.p) - wrist.radius;
    const contact = free * (1 - smoothstep(clearance, .004, .03));
    const flat = smoothstep(socket, .05, .095) * (1 - free) * (1 - smoothstep(clearance, .033, .08));
    if (!contact && !flat) return;
    offset.subVectors(wrist.p, shoulder);
    axis.crossVectors(UP, offset);
    const lever = axis.length();
    // The outside knuckles can sit lower than the pad when the palm rolls.
    this.rotation.multiplyQuaternions(this.lower, this.handRotation).invert();
    const { x, y, z } = this.ground.normalAt(wrist.p, this.target).applyQuaternion(this.rotation);
    const knuckles = this.sign < 0 ? .057*x - .15*y - .095*z : .053*x - .14*y - .042*z + .012;
    const room = this.gap(wrist.p) - Math.max(wrist.radius, knuckles);
    const elbow = this.gap(forearm.p) - forearm.radius;
    // Even a compressed sleeve is clear once the thigh lifts the skin.
    // Share that correction with the glove until the elbow bears weight.
    const drop = contact * (lift + Math.min(0, room, elbow))
      + flat * Math.min(lift + room, 1.45 * (lift + elbow), 1.6 * lift);
    const angle = clamp(drop / (lever + .115), 0, .20);
    const upper = this.hand.parent!.parent!;
    upper.parent!.getWorldQuaternion(this.rotation).invert();
    this.swing.setFromAxisAngle(axis.normalize(), angle);
    upper.quaternion.copy(this.rotation).multiply(this.swing).multiply(this.upper);
  }

  apply(t: number): void {
    if (t <= this.release) return;
    const elbow = this.hand.parent!, upper = elbow.parent!;
    upper.parent!.quaternion.premultiply(this.shrug);
    upper.parent!.getWorldQuaternion(this.rotation).invert();
    upper.quaternion.multiplyQuaternions(this.rotation, this.upper);
    elbow.quaternion.copy(this.upper).invert().multiply(this.lower);
    this.hand.quaternion.copy(this.handRotation);
  }
}

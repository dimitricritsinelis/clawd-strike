import { Euler, MathUtils, Matrix4, Quaternion, Vector3, type Bone } from "three";
import type { RaiderFall } from "./RaiderFall";
import { STEP } from "./RaiderRagdoll";

const { smoothstep } = MathUtils;
const TOE = new Vector3(0, 1, 0);
const DOWN = new Vector3(0, -1, 0);
const RIGHT = new Vector3(1, 0, 0);
const MAX_ANKLE_TURN = MathUtils.degToRad(63);
const MAX_KNEE_STEP = 6 * STEP;

function nearestTurn(angle: number): number {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

/** A rolling ground contact. Track the same point on the sole across a
 * physics step, then choose the next support point from both boot meshes. */
export class RaiderFootContact {
  readonly position = new Vector3();
  readonly rotation = new Quaternion();
  private readonly pivot = new Vector3();
  private readonly from = new Vector3();
  private readonly to = new Vector3();
  private readonly normal = new Vector3();
  private readonly delta = new Quaternion();
  private readonly desired = new Quaternion();
  private readonly upper: number;
  private readonly lower: number;
  private readonly reach: number;
  private readonly maxFlex: number;
  private readonly compressed: number;
  private readonly overToes: boolean;
  private readonly last = new Vector3();
  private readonly hull: Vector3[] = [];
  private readonly axis = new Vector3();
  private readonly pole = new Vector3();
  private readonly hip = new Vector3();
  private readonly knee = new Vector3();
  private readonly ankle = new Vector3();
  private readonly hinge = new Vector3();
  private readonly matrix = new Matrix4();
  private readonly restAxis: Vector3;
  private readonly restPole: Vector3;
  private readonly upperFrame = new Quaternion();
  private readonly lowerFrame = new Quaternion();
  private readonly frame = new Quaternion();
  private readonly parent = new Quaternion();
  private readonly neutral = new Quaternion();
  private readonly pitch = new Quaternion();
  private readonly angles = new Euler();
  private readonly ankleStart = new Quaternion();
  private readonly ankleRotation = new Quaternion();
  private swivel = 0;
  private readonly kneeStart: Vector3;
  private readonly otherThigh = new Vector3();
  private readonly otherKnee = new Vector3();
  private readonly currentKnee = new Vector3();
  private readonly previousKnee = new Vector3();
  private readonly lastHinge = new Vector3();
  private readonly previousHinge = new Vector3();
  private readonly fixedAnkle: Quaternion | null;
  private span = 0;
  private near = 0;
  private far = 0;
  lift = 0;

  constructor(private readonly fall: RaiderFall, private readonly side: number, private readonly sole: Vector3[],
    private readonly thigh: Bone, private readonly shin: Bone, private readonly foot: Bone, hinge: Vector3, forward: Vector3,
    private readonly start: Vector3, private readonly facing: Quaternion, private readonly initialLift: number) {
    const hip = thigh.getWorldPosition(this.hip);
    const knee = shin.getWorldPosition(this.knee);
    this.kneeStart = knee.clone();
    this.upper = hip.distanceTo(knee);
    this.lower = knee.distanceTo(start);
    this.overToes = fall.direction.dot(forward) > 0;
    // A straight bind chain supplies no ankle frame. Keep the authored
    // foot relative to its shin in that case.
    this.fixedAnkle = hinge.lengthSq() < 1e-6 ? foot.quaternion.clone() : null;
    // Sweeping the installed cuffs through flexion puts the right cuff
    // against the thigh sooner than the left. Leave a small margin for
    // roll. At cover, allow a deeper tuck to keep the boot on its side
    // of the obstacle when the torso can no longer move away.
    const cuffLimit = side > 0 ? 116 : 126;
    const blocked = fall.overCover || fall.wallLean(1);
    this.maxFlex = MathUtils.degToRad(this.fixedAnkle ? 150 : blocked ? 140 : cuffLimit);
    this.compressed = Math.sqrt(this.upper ** 2 + this.lower ** 2 + 2 * this.upper * this.lower * Math.cos(this.maxFlex));
    this.reach = this.upper + this.lower - .002;
    const inverse = thigh.parent!.getWorldQuaternion(this.delta).invert();
    this.restAxis = start.clone().sub(hip).normalize();
    this.restPole = knee.clone().sub(hip).projectOnPlane(this.restAxis);
    if (this.restPole.lengthSq() < 1e-6) {
      this.restPole.copy(hinge).applyQuaternion(thigh.getWorldQuaternion(this.frame)).cross(this.restAxis);
      if (this.restPole.lengthSq() < 1e-6) this.restPole.copy(forward).projectOnPlane(this.restAxis);
    }
    this.restPole.normalize();
    this.hinge.crossVectors(this.restAxis, this.restPole);
    this.restAxis.applyQuaternion(inverse);
    this.restPole.applyQuaternion(inverse);
    // The exported thigh and shin have different bone rolls. Measure each
    // from the same knee plane so the loaded pose survives the hand-off.
    this.upperFrame.copy(this.segment(hip, knee)).invert().multiply(thigh.getWorldQuaternion(this.frame));
    this.lowerFrame.copy(this.segment(knee, start)).invert().multiply(shin.getWorldQuaternion(this.frame));
    this.ankleStart.setFromAxisAngle(RIGHT, -Math.PI / 2).multiply(this.lowerFrame).multiply(foot.quaternion);
    if (fall.ground.hasSteps) {
      // A tread can catch the side of a rolled boot between heel and toe.
      // Include the outer points of each section along its local Y axis.
      const sections = new Map<number, Vector3>();
      for (let x = -1; x <= 1; x++) for (let y = -1; y <= 1; y++) for (let z = -1; z <= 1; z++) {
        if (!(x || y || z)) continue;
        this.from.set(x, y, z);
        sections.clear();
        for (const p of sole) {
          const section = Math.floor(p.y / .03);
          const current = sections.get(section);
          if (!current || p.dot(this.from) > current.dot(this.from)) sections.set(section, p);
        }
        for (const p of sections.values()) if (!this.hull.includes(p)) this.hull.push(p);
      }
    }
    this.reset();
    if (this.hull.length) {
      // A raised tread changes the initial knee. Start the velocity
      // limit at that corrected pose, including when the fall is replayed.
      this.solve(0, hip, thigh.parent!.getWorldQuaternion(this.parent));
      this.kneeStart.copy(this.knee);
      this.currentKnee.copy(this.knee);
    }
  }

  reset(): void {
    this.swivel = this.span = 0;
    this.near = this.compressed;
    this.far = this.reach;
    this.lastHinge.setScalar(0);
    this.previousHinge.setScalar(0);
    this.currentKnee.copy(this.kneeStart);
    this.previousKnee.copy(this.kneeStart);
    this.position.copy(this.start);
    this.rotation.copy(this.facing);
    this.ankleRotation.copy(this.ankleStart);
    this.lift = this.initialLift;
    const height = this.support();
    if (this.hull.length) this.clearSteps(height, this.lift);
  }

  private clearSteps(height: number, lift: number): void {
    const { position, rotation, from, to, fall } = this;
    const ground = fall.ground;
    position.y = ground.floor(position) + height + lift;
    for (const p of this.hull) {
      from.copy(p).applyQuaternion(rotation);
      to.copy(position).add(from);
      position.y = Math.max(position.y, ground.support(to, .062) - .062 - from.y + lift);
    }
  }

  private support(): number {
    this.fall.ground.normalAt(this.position, this.normal);
    this.from.copy(this.normal).applyQuaternion(this.delta.copy(this.rotation).invert());
    let height = -Infinity;
    for (const p of this.sole) {
      const h = -p.dot(this.from);
      if (h > height) {
        height = h;
        this.pivot.copy(p);
      }
    }
    return height / this.normal.y;
  }

  private segment(a: Vector3, b: Vector3): Quaternion {
    this.from.subVectors(b, a).normalize();
    this.to.crossVectors(this.hinge, this.from);
    return this.frame.setFromRotationMatrix(this.matrix.makeBasis(this.hinge, this.from, this.to));
  }

  // A backward hit loads the near heel. The other knee gives first,
  // even if a wall catches the pack before the hips reach the ground.
  private unload(t: number): number {
    const { fall, side } = this;
    if (fall.overCover || side === fall.lead) return 0;
    return (fall.motion === "back" ? 1 : fall.wallLean(t)) * smoothstep(t, .06, .255);
  }

  // Only a heel trapped directly under the pelvis can push it aside.
  // Using the larger cuff clearance here launches the torso backwards.
  // A fall over the toes releases the leg instead. Pushing the pelvis in
  // that case can accelerate it sideways as the thigh passes vertical.
  load(t: number, hip: Vector3, hips: Vector3): void {
    const { fall, side, from } = this;
    if (t <= STEP || t > .46 || this.overToes || fall.running || fall.overCover || side !== fall.lead || this.lift > .01) return;
    from.subVectors(hip, this.position);
    const depth = .26 - from.length();
    if (depth <= 0) return;
    from.y *= .35;
    hips.add(from.setLength(Math.min(.01, depth * .61 * (1 - smoothstep(t, .42, .46)))));
  }

  // Measure hip swing and twist about the thigh, decoupled from the
  // rolling pelvis. The legs can open further when flexed at the hip.
  private hipStrain(along: number, radius: number, angle: number): number {
    const bend = this.normal.copy(this.from).applyAxisAngle(this.to, angle);
    const hinge = this.hinge.crossVectors(this.to, bend);
    bend.multiplyScalar(radius).addScaledVector(this.to, along).divideScalar(this.upper);
    hinge.applyQuaternion(this.frame.setFromUnitVectors(bend, DOWN));
    const extended = smoothstep(-bend.y, 0, 1);
    const turn = Math.max(0, Math.abs(Math.atan2(hinge.x, hinge.z)) - .84 - .18 * extended);
    const spread = Math.max(0, bend.z * this.side - .78 + .20 * extended, -bend.z * this.side - .42);
    const swing = Math.max(0, bend.y - .47, -bend.x - .47);
    const overlap = Math.max(0, .24 - this.otherKnee.distanceTo(bend.multiplyScalar(this.upper)));
    return turn * turn + 2 * spread * spread + swing * swing + 24 * overlap * overlap;
  }

  private treadRise(hip: Vector3): number {
    const { ground } = this.fall;
    return ground.hasSteps ? Math.max(0, ground.floor(hip) - ground.floor(this.position)) : 0;
  }

  private advanceSwivel(t: number, hip: Vector3, along: number, radius: number): void {
    const { fall, side, axis, pole } = this;
    const turn = fall.motion === "fold" && side === fall.lead ? .025 : 0;
    const release = fall.kneeRelease(t + turn, side);
    // A heel on a lower tread still bears some weight. Let the loaded
    // knee settle partway instead of rolling the leg over its toes.
    const brace = side === fall.lead && this.hull.length
      ? .5 * smoothstep(fall.ground.support(hip, .20) - .20 - fall.ground.floor(this.position), 0, .12) : 0;
    const settle = smoothstep(t, .34, .72) * (1 - fall.wallLean(t)) * (1 - brace);
    // Let a forward fall open at the hips before the torso passes over
    // the toes. Waiting for ground contact can trap one heel under a hip.
    const opening = this.fixedAnkle ? Math.PI / 2 : fall.motion === "fold" ? 1.05 : .53;
    const spread = side * (opening * release + this.unload(t) * (.51 - .23 * release));
    const gravity = axis.x * pole.z - axis.z * pole.x;
    const lean = MathUtils.clamp(gravity * 1.85 + .22 * side, -1.04, 1.04);
    let goal = MathUtils.lerp(spread, lean, settle);
    // When the pack catches, let the free thigh roll onto its outside
    // edge while the tucked leg still bears weight.
    if (side !== fall.lead && !fall.running) goal += side * .6 * fall.wallLean(t) * smoothstep(t, .25, .55);
    if (!this.fixedAnkle) {
      const inverse = this.delta.copy(fall.hipRotation).invert();
      this.to.copy(axis).applyQuaternion(inverse);
      this.from.copy(pole).applyQuaternion(inverse);
      // Descend the strain gradient along the knee circle. Swivelling
      // around the hip-to-ankle axis keeps a loaded heel stationary.
      for (let i = 0; i < 3; i++) {
        const cw = this.hipStrain(along, radius, goal + .085);
        const ccw = this.hipStrain(along, radius, goal - .085);
        if (cw === ccw) break;
        goal += MathUtils.clamp((ccw - cw) * 2, -.25, .25);
      }
    }
    if (fall.wallSide && side !== fall.lead) {
      goal += side * .76 * smoothstep(t, .31, .68);
    }
    let floor = fall.ground.floor(hip) + .128;
    if (this.hull.length) {
      // Once the pack takes the weight, let the tucked leg roll and the
      // long shin descend onto its own tread without dragging the heel.
      const drape = smoothstep(t, .53, .85);
      goal = MathUtils.lerp(goal, lean, .4 * brace * drape);
      if (fall.ground.floor(this.currentKnee) === fall.ground.floor(this.position)) {
        floor -= Math.min(.035, this.treadRise(hip)) * drape;
      }
    }
    // When the upper leg drapes across the lower one, rotate around
    // the planted heel until the calf is clear of the opposite thigh.
    if (!this.fixedAnkle && side === fall.lead && !fall.overCover && !fall.wallLean(t) &&
        (fall.motion === "back" || fall.motion === "side")) {
      const bend = this.normal.copy(this.from).applyAxisAngle(this.to, goal);
      bend.multiplyScalar(radius).addScaledVector(this.to, along);
      const calf = this.hinge.copy(bend).multiplyScalar(.72).addScaledVector(this.to, this.span * .28);
      const gap = Math.min(bend.distanceTo(this.otherThigh), calf.distanceTo(this.otherThigh),
        calf.distanceTo(this.otherKnee));
      goal += side * .68 * (1 - smoothstep(gap, .24, .35)) * smoothstep(t, .4, .68);
    }
    const horizontal = Math.hypot(axis.x, axis.z);
    const minRise = floor - hip.y - axis.y * along;
    const theta = Math.atan2(gravity, pole.y);
    if (fall.overCover && side === fall.lead) {
      goal += nearestTurn(Math.PI - theta - this.swivel) * .23 * smoothstep(t, .45, .62);
    }
    if (horizontal * radius > 1e-6 && horizontal * radius * Math.cos(theta + goal) < minRise) {
      const arc = Math.acos(MathUtils.clamp(minRise / (horizontal * radius), -1, 1));
      // Pick the closer of the two floor intersections on the knee arc.
      const cw = nearestTurn(arc - theta - this.swivel);
      const ccw = nearestTurn(-arc - theta - this.swivel);
      goal = this.swivel + (Math.abs(cw) < Math.abs(ccw) ? cw : ccw);
    }
    // Once loaded, rotating the thigh also rolls the planted heel and
    // changes the target on the next tick. Dampen that feedback as the
    // body settles, or the leg can alternate between two valid poses.
    const rest = smoothstep(t, .56, .88);
    const limit = 7 * STEP * (1 - smoothstep(t, .77, 1.05));
    this.swivel += MathUtils.clamp((goal - this.swivel) * (1 - .9 * rest), -limit, limit);
  }

  private solve(t: number, hip: Vector3, pelvis: Quaternion, advance = false): void {
    const { fall, side, upper, lower, axis, pole, knee, ankle } = this;
    ankle.copy(this.position);
    axis.subVectors(ankle, hip);
    const length = MathUtils.clamp(axis.length(), this.near, this.far);
    axis.normalize();
    if (!this.fixedAnkle && (length === this.near || length === this.far)) ankle.copy(hip).addScaledVector(axis, length);
    const along = (upper * upper - lower * lower + length * length) / (2 * length);
    // Let the whole hip socket carry the knee around as the pelvis turns.
    // Only the unloaded leg opens out. The shin never swivels on its own.
    this.from.copy(this.restAxis).applyQuaternion(pelvis);
    pole.copy(this.restPole).applyQuaternion(pelvis).applyQuaternion(this.delta.setFromUnitVectors(this.from, axis));
    const radius = Math.sqrt(Math.max(0, upper * upper - along * along));
    if (advance) this.advanceSwivel(t, hip, along, radius);
    pole.applyAxisAngle(axis, this.swivel);
    knee.copy(hip).addScaledVector(axis, along).addScaledVector(pole, radius);
    // If a wall blocks the kneecap, swing it around the hip-to-heel
    // line before asking a planted boot to move.
    if (fall.ground.solids.length && fall.ground.constrainSolid(this.to.copy(knee), .141)) {
      this.normal.subVectors(this.to, knee).normalize();
      this.from.subVectors(this.to, hip).addScaledVector(axis, -along);
      const plane = this.from.dot(this.normal);
      this.normal.projectOnPlane(axis);
      const extent = radius * this.normal.length();
      if (extent > 1e-6) {
        const arc = Math.acos(MathUtils.clamp(plane / extent, -1, 1));
        const angle = Math.atan2(this.to.crossVectors(pole, this.normal).dot(axis), this.normal.dot(pole));
        pole.applyAxisAngle(axis, angle - Math.sign(angle) * arc);
        knee.copy(hip).addScaledVector(axis, along).addScaledVector(pole, radius);
      }
    }
    fall.kneeContact(knee, hip, ankle, upper, lower, side);
    // Near a vertical thigh the floor projection can move from one
    // side of the hip to the other. Keep the previous contact in reach,
    // allowing the heel to follow rather than reversing the knee.
    this.from.subVectors(knee, this.previousKnee);
    if (t > 0 && this.from.lengthSq() > MAX_KNEE_STEP * MAX_KNEE_STEP) {
      knee.copy(this.previousKnee).add(this.from.setLength(MAX_KNEE_STEP));
      this.from.subVectors(knee, hip).setLength(upper);
      knee.copy(hip).add(this.from);
      this.from.subVectors(this.position, knee);
      const height = MathUtils.clamp(this.from.y, -.999 * lower, .999 * lower);
      this.from.setY(0).setLength(Math.sqrt(lower * lower - height * height)).y = height;
      ankle.copy(knee).add(this.from);
      fall.kneeContact(knee, hip, ankle, upper, lower, side);
    }
    this.from.subVectors(knee, hip);
    this.to.subVectors(ankle, knee).normalize();
    this.hinge.crossVectors(this.to, this.from).normalize();
    // Near full extension and at a deep fold, the segment cross product
    // can change direction faster than the thigh can turn. Transport the
    // previous hinge onto this thigh before letting it turn toward the pole.
    const flex = this.from.angleTo(this.to);
    if (this.previousHinge.lengthSq() > .5) {
      const previous = this.normal.copy(this.previousHinge).projectOnPlane(this.from).normalize();
      this.from.normalize();
      const turn = Math.atan2(this.axis.crossVectors(previous, this.hinge).dot(this.from), previous.dot(this.hinge));
      const limit = 11 * STEP;
      this.hinge.copy(previous).applyAxisAngle(this.from, MathUtils.clamp(turn, -limit, limit));
      this.to.copy(this.from).applyAxisAngle(this.hinge, -Math.min(flex, this.maxFlex));
      ankle.copy(knee).addScaledVector(this.to, lower);
    }
    if (this.fixedAnkle) {
      this.desired.copy(this.segment(knee, ankle)).multiply(this.lowerFrame).multiply(this.fixedAnkle);
      return;
    }
    // In the boot's axes X runs across the instep, Y along the toe,
    // Z up the leg. Give up a flat sole before folding over the ankle.
    this.from.crossVectors(this.hinge, this.to);
    this.neutral.setFromRotationMatrix(this.matrix.makeBasis(this.hinge, this.from, this.to.negate()));
    if (advance) this.advanceAnkle(t);
    this.desired.copy(this.neutral).multiply(this.ankleRotation);
  }

  private advanceAnkle(t: number): void {
    const { fall, side } = this;
    const release = fall.bootRelease(t, side);
    const seated = fall.wallLean(t);
    const free = smoothstep(this.lift, .005, .07);
    const relax = smoothstep(t, .38, .84) * (1 - seated);
    // In the ankle's frame, seat the heel while it can still carry the
    // trunk. The trailing toe goes loose in the air. Let a grounded boot
    // tip onto the outside edge once the torso takes the load.
    this.delta.copy(this.neutral).invert();
    this.from.copy(fall.ground.normal).applyQuaternion(this.delta);
    const flexion = Math.atan2(-this.from.y, this.from.z);
    const press = this.overToes && !fall.overCover && !seated && side === fall.lead && fall.motion !== "fold"
      ? (1 - smoothstep(t, .35, .445)) : 0;
    const unsupported = Math.max(free, 1 - smoothstep(this.from.z, .02, .58)) * (1 - press);
    const prone = Math.min(0, this.from.y) * (fall.running ? 1 : smoothstep(t, .6, .94));
    const sag = -.18 - .18 * free + .16 * this.from.y + .29 * relax * prone;
    const bend = MathUtils.lerp(MathUtils.clamp(flexion, -.46, .5 + .4 * press), sag, unsupported);
    const edge = MathUtils.clamp(Math.atan2(this.from.x, this.from.z), -.21, .21);
    this.pitch.setFromAxisAngle(RIGHT, bend);
    this.pitch.multiply(this.frame.setFromAxisAngle(TOE,
      MathUtils.lerp(edge, side * .19 - this.from.x * .12, relax * unsupported)));
    this.delta.multiply(this.facing);
    this.pitch.rotateTowards(this.delta, .21 * (1 - release) + .05 * seated);
    this.ankleRotation.rotateTowards(this.pitch, 6 * STEP);
  }

  // Blocking the knee or limiting hinge speed can carry a heel through
  // the floor. Swing both segments about the socket without changing
  // their lengths, the flexion angle or the loaded sole orientation.
  private seatBoot(): void {
    const { ankle, knee, hip, normal, from, to, hinge, delta } = this;
    this.fall.ground.normalAt(ankle, normal);
    const depth = from.subVectors(this.position, ankle).dot(normal);
    // A released foot may still be rising when the hips reach full stride.
    if (Math.abs(depth) < .001 || (depth < 0 && this.lift > .001)) return;
    from.subVectors(ankle, hip);
    const span = from.length();
    const rise = MathUtils.clamp(from.dot(normal), -span, span);
    const target = MathUtils.clamp(rise + depth, -span, span);
    // A heel directly under the socket has little vertical leverage.
    const limit = .14 * smoothstep(to.crossVectors(from, normal).length(), .10, .25);
    if (!limit) return;
    const angle = MathUtils.clamp(Math.asin(target / span) - Math.asin(rise / span), -limit, limit);
    delta.setFromAxisAngle(to.normalize(), angle);
    ankle.copy(hip).add(from.applyQuaternion(delta));
    knee.sub(hip).applyQuaternion(delta).add(hip);
    hinge.applyQuaternion(delta);
  }

  pose(t: number, ankleBind: Quaternion): void {
    const { thigh, shin, foot, hip, knee, ankle } = this;
    thigh.getWorldPosition(hip);
    const pelvis = thigh.parent!.getWorldQuaternion(this.parent);
    this.solve(t, hip, pelvis);
    if (!this.fixedAnkle) {
      this.desired.rotateTowards(this.rotation, .20);
      this.seatBoot();
    }
    const upper = this.segment(hip, knee).multiply(this.upperFrame);
    thigh.quaternion.copy(pelvis.invert()).multiply(upper).normalize();
    this.parent.copy(upper).invert();
    const lower = this.segment(knee, ankle).multiply(this.lowerFrame);
    shin.quaternion.copy(this.parent).multiply(lower).normalize();
    foot.quaternion.copy(lower.invert()).multiply(this.desired).normalize();
    // The hip correction can add to the passive ankle rotation. Limit
    // flexion, roll and twist in the boot's bind frame before checking
    // their combined angle. The toe can pitch much farther than it turns.
    if (!this.fixedAnkle) {
      const angles = this.angles.setFromQuaternion(this.delta.copy(ankleBind).invert().multiply(foot.quaternion));
      angles.x = MathUtils.clamp(angles.x, -1.08, .55);
      angles.y = MathUtils.clamp(angles.y, -.39, .39);
      angles.z = MathUtils.clamp(angles.z, -.36, .36);
      foot.quaternion.copy(ankleBind).multiply(this.delta.setFromEuler(angles));
    }
    const excess = foot.quaternion.angleTo(ankleBind) - MAX_ANKLE_TURN;
    if (excess > 0) foot.quaternion.rotateTowards(ankleBind, excess);
    thigh.updateWorldMatrix(false, true);
  }

  private roll(rate: number, load: number): void {
    const { pivot, rotation, position } = this;
    this.last.copy(pivot).applyQuaternion(rotation);
    rotation.rotateTowards(this.desired, rate * STEP);
    this.from.copy(pivot).applyQuaternion(rotation);
    position.addScaledVector(this.last.sub(this.from), load);
  }

  // Use the same heel, instep and toe samples as solid contact. Separate
  // along the ankle line so switching the nearest point cannot flip the
  // correction to the other side of the opposing boot or calf.
  private separate(other: RaiderFootContact): void {
    const { position, from, to, axis } = this;
    const n = axis.subVectors(position, other.position).setY(0).normalize();
    let depth = .205 - position.distanceTo(other.position);
    for (let a = -1; a <= 1; a++) {
      from.set(0, .07 + .12 * a, -.025).applyQuaternion(this.rotation).add(position);
      for (let b = -2; b <= 1; b++) {
        if (b === -2) to.lerpVectors(other.position, other.currentKnee, .52);
        else to.set(0, .07 + .12 * b, -.025).applyQuaternion(other.rotation).add(other.position);
        depth = Math.max(depth, .193 - to.distanceTo(from));
      }
    }
    position.addScaledVector(n, MathUtils.clamp(depth, 0, STEP * 5));
  }

  step(t: number, hip: Vector3, ankle: Vector3, knee: Vector3, foot: Vector3, other: RaiderFootContact): void {
    if (t <= STEP) this.reset();
    const { fall, side, position, rotation, from, to } = this;
    const ground = fall.ground;
    const unload = this.unload(t) * (1 - smoothstep(t, .255, .455));
    const release = Math.max(fall.bootRelease(t, side), unload);
    const fold = fall.motion === "fold" && !fall.overCover;
    const seated = fall.wallLean(t);
    const lead = side === fall.lead;
    const standingSnap = !this.fixedAnkle && fall.motion === "snap" && !fall.running && !fall.overCover && !seated;
    const loose = !lead && (fold || (standingSnap && (this.overToes || fall.crossing)));
    const tuck = !fall.running && lead && this.overToes && !fold && !fall.overCover && fall.motion !== "side";
    const kneel = fall.motion === "knees";
    const kneeDown = !tuck ? 0 : kneel
      ? smoothstep(t, .039, .103) * (1 - smoothstep(t, .14, .188))
      : smoothstep(t, .22, .30) * (1 - smoothstep(t, .32, .45));
    let clearance = fall.lift(t, side);
    if (seated && !fall.running) {
      // Land the trailing foot before the pack takes the weight and
      // the tucked heel scuffs forward to make room for the calf.
      if (lead && fall.wallSide) clearance = .046 * smoothstep(t, .24, .29) * (1 - smoothstep(t, .37, .419));
      else if (lead) clearance = .035 * smoothstep(t, .254, .30) * (1 - smoothstep(t, .32, .411)) * seated;
      else if (fall.wallSide) clearance = .04 * smoothstep(t, .13, .175) * (1 - smoothstep(t, .23, .278));
      else clearance *= 1 - smoothstep(t, .234, .28);
    }
    // Once the lip takes the torso, the leading toe can slip free while
    // the knee folds. Stop driving the stride before the boot lands.
    const blocked = fall.overCover && fall.blockedStride;
    if (blocked && lead) {
      clearance = Math.max(clearance, .027 * smoothstep(t, .23, .38) * (1 - smoothstep(t, .51, .68)));
    }
    const tread = this.hull.length > 0 && fall.motion === "back";
    const catchStep = !fall.crossing && !this.overToes && (standingSnap ||
      (tread && !this.fixedAnkle && !fall.running && !seated && !fall.overCover));
    const sprint = fall.running && lead && this.overToes && !seated && !fall.overCover;
    const releaseTime = fall.motion === "snap" ? .226 : .32;
    // Unload before the hips pass the heel. Stagger the two releases
    // so the opposite foot or the first knee can take the weight.
    if (sprint) {
      const elapsed = t - releaseTime;
      clearance = Math.max(clearance, .032 * smoothstep(elapsed, 0, .066) * (1 - smoothstep(elapsed, .125, .21)));
    }
    if (fold) {
      if (lead) {
        clearance = Math.max(clearance, .067 * smoothstep(t, .187, .258) * (1 - smoothstep(t, .354, .423)));
      } else {
        // Let the first shin trail out as the second knee lands.
        const drape = smoothstep(t, .368, .465) * (1 - smoothstep(t, .493, .58));
        clearance = .068 * Math.sin(Math.PI * smoothstep(t, .033, .214)) + .048 * drape;
      }
    }
    if (kneel && !lead && !seated && !fall.overCover) {
      clearance = Math.max(clearance, .063 * smoothstep(t, .157, .234) * (1 - smoothstep(t, .31, .432)));
    }
    if (catchStep && lead) clearance = .049 * Math.sin(Math.PI * smoothstep(t, .058, .286));
    if (catchStep && !lead && !tread) clearance *= smoothstep(t, .23, .30);
    // Recover the outside foot early on a crossing hit. Free the toe
    // under the falling hip before the calf reaches the back of the thigh.
    // Waiting for full flexion forces the boot to lift the whole body.
    if (fall.crossing && lead) {
      const compress = 1 - smoothstep(position.distanceTo(hip), .63, .74);
      clearance = Math.max(clearance, .036 * compress * (1 - smoothstep(t, .29, .41)));
    } else if (fall.crossing) {
      clearance = standingSnap ? .054 * Math.sin(Math.PI * smoothstep(t, .033, .195))
        : .04 * Math.sin(Math.PI * smoothstep(t, .056, .232));
    } else if (loose && !fold) clearance = .054 * Math.sin(Math.PI * smoothstep(t, .053, .248));
    const lift = this.initialLift * (1 - smoothstep(t, .025, .26)) + Math.max(.024 * unload, .055 * kneeDown, clearance);

    const over = blocked ? smoothstep(t, .08, .45) * (1 - smoothstep(t, .25, .40)) : 0;
    this.previousKnee.copy(this.currentKnee);
    this.previousHinge.copy(this.lastHinge);
    // A centimetre of travel near full extension can whip the knee
    // through a large arc. Bound flexion before IK for both the contact
    // pass and the drawn pose. At cover the blocking face takes priority.
    this.near = this.compressed;
    this.far = this.reach;
    if (!this.fixedAnkle && !seated && !fall.overCover && this.span > .95 * this.reach) {
      const sum = this.upper ** 2 + this.lower ** 2;
      const scale = 2 * this.upper * this.lower;
      const flex = Math.acos(MathUtils.clamp((this.span ** 2 - sum) / scale, -1, 1));
      const rate = 11 * STEP;
      this.near = Math.max(this.near, Math.sqrt(sum + scale * Math.cos(flex + rate)));
      this.far = Math.min(this.far, Math.sqrt(sum + scale * Math.cos(Math.max(0, flex - rate))));
    }
    this.otherKnee.subVectors(t <= STEP ? other.kneeStart : other.currentKnee, hip)
      .applyQuaternion(this.delta.copy(fall.hipRotation).invert());
    this.otherThigh.subVectors(other.thigh.position, this.thigh.position).lerp(this.otherKnee, .67);
    this.solve(t, hip, fall.hipRotation, true);

    // Pivot about the loaded heel or toe before allowing a friction-limited slide.
    const previousY = position.y;
    const airborne = catchStep && lead ? 0 : smoothstep(Math.max(lift, this.lift), .006, loose ? .020 : .035);
    this.roll(10, 1 - airborne);
    const slide = .12 * release * (1 - smoothstep(t, .36, .63));
    to.copy(ankle).addScaledVector(fall.direction, -.16 * unload)
      .addScaledVector(fall.lateral, side * .075 * unload);
    let speed = 4;
    const catchWeight = fall.cornered ? 0 : fall.backstep;
    if (fall.backstep && (lead || !fall.cornered)) {
      // The first boot clears the folding leg. Keep the other heel in
      // place through the catch, then let it come loose in the air.
      if (lead) {
        speed = 3.8;
        to.copy(hip).addScaledVector(fall.direction, fall.cornered ? -.58 : -.46);
        to.addScaledVector(fall.lateral, side * .095 * catchWeight);
      } else {
        speed *= 1 - catchWeight * (1 - smoothstep(lift, .021, .043));
        to.copy(hip).addScaledVector(fall.direction, -.80).addScaledVector(fall.lateral, side * .25);
      }
    } else if (seated && !fall.running && !lead) {
      // The loose heel travels during the short lift. Keep it in its
      // own lane as the pelvis slips toward the wall.
      speed = 3.15;
      to.copy(hip).addScaledVector(fall.direction, -.83).addScaledVector(fall.lateral, side * .17);
    } else if (kneel && !lead && !fall.running && !fall.overCover) {
      to.copy(this.start).addScaledVector(fall.direction, -.35).addScaledVector(fall.lateral, -side * .15);
    } else if (fall.crossing && lead) {
      speed = 3.55;
      to.copy(hip).addScaledVector(fall.direction, -.47).addScaledVector(fall.lateral, -side * .24);
    } else if (fall.crossing && !standingSnap) {
      speed = 3.2;
      to.copy(this.start).addScaledVector(fall.direction, -.27).addScaledVector(fall.lateral, -side * .23);
    } else if (tuck) {
      speed = kneel ? 4.4 : 2.75;
      to.copy(hip).addScaledVector(fall.direction, kneel ? -.60 : -.38).addScaledVector(fall.lateral, -side * .14);
    } else if (fold && lead) {
      speed = 3.45;
      to.copy(hip).addScaledVector(fall.direction, MathUtils.lerp(-.28, -.54, smoothstep(t, .30, .395)));
      to.addScaledVector(fall.lateral, side * MathUtils.lerp(-.36, -.22, smoothstep(t, .30, .385)));
    } else if (sprint && t > releaseTime && t < .44) {
      speed = 2.8;
      to.copy(hip).addScaledVector(fall.direction, -.45);
    } else if (fall.motion === "side" && !lead) {
      // Pass alongside the planted ankle, keeping the lower shin clear.
      to.addScaledVector(fall.lateral, .29 * side);
    } else if (loose) {
      speed = t < .3 ? 2.95 : .84;
      to.copy(this.start).addScaledVector(fall.direction, -.52).addScaledVector(fall.lateral, side * .07);
      // An oblique hit can swing the loose heel across the stance and
      // force the folding knee through vertical as it meets the floor.
      const lane = from.subVectors(this.start, other.start).setY(0).normalize();
      const inward = this.last.subVectors(this.start, to).dot(lane);
      to.addScaledVector(lane, Math.max(0, inward - .04));
    } else if (seated && lead) speed = 0;
    to.sub(position).setY(0).clampLength(0, STEP * (speed * airborne + slide + 1.3 * over));
    position.add(to);
    if (fall.overCover && !fall.blockedStride) {
      // A stationary knee can meet a tall lip before the heel releases.
      // Return the free target to the reachable calf arc as it folds.
      from.subVectors(this.ankle, position).setY(0);
      position.add(from.multiplyScalar(.45).clampLength(0, STEP * 3));
    }
    // Let the shorter leg yield to an incoming toe. A nearly straight
    // leg has little lateral travel left before its sole loses contact.
    const yieldFirst = Math.abs(this.span - other.span) > .08 ? this.span < other.span : !lead;
    if (t > STEP && (this.lift > other.lift + .001 || (Math.abs(this.lift - other.lift) <= .001 && yieldFirst))) {
      this.separate(other);
    }
    // When the pack catches, the loaded heel needs room for a folded
    // calf. Yield as the hips descend, before the knee closes on the heel.
    if (seated && lead) {
      const room = fall.wallSide && !fall.running ? (side > 0 ? .49 : .405) * smoothstep(t, .236, .37)
        : .405 * smoothstep(t, fall.running ? .12 : .20, .37) * Math.sqrt(seated);
      const span = from.subVectors(hip, position).dot(fall.direction);
      position.addScaledVector(fall.direction, -MathUtils.clamp(room - span, 0, (fall.wallSide && !fall.running ? 3.5 : 2.55) * STEP * (1 - catchWeight)));
    } else if (seated && airborne) {
      const span = from.subVectors(hip, position).dot(fall.direction);
      const room = .78 * smoothstep(t, .04, .23);
      position.addScaledVector(fall.direction, -MathUtils.clamp(room - span, 0, 3.8 * STEP)
        * Math.sqrt(seated) * airborne * (1 - catchWeight));
    }
    const height = this.support();
    position.y = ground.floor(position) + height + lift;

    if (catchStep && lead) {
      // A split stance already leaves space under the hips. Shorten
      // the release and stop driving the heel once it regains contact.
      const stride = from.subVectors(this.start, other.start).setY(0);
      const trailing = smoothstep(Math.abs(stride.dot(fall.direction)), .16, .36);
      const length = tread ? .17 : MathUtils.lerp(.37, .31, trailing);
      const lane = stride.normalize().lerp(this.last.copy(fall.lateral).multiplyScalar(side), trailing);
      const drive = smoothstep(t, .075, .278);
      const direction = to.copy(fall.direction).negate().addScaledVector(lane, .95).normalize();
      const span = this.last.subVectors(position, this.start).dot(direction);
      const travel = 3.2 * STEP * (1 - trailing * smoothstep(t, .284, .32));
      position.addScaledVector(direction, MathUtils.clamp(length * drive - span, 0, travel));
    }
    // Once the hips carry the leg out of reach, the heel must give.
    if (fall.overCover) {
      // When the edge takes the weight, the hanging shin can lift the
      // boot instead of forcing its heel across the floor under the hip.
      from.subVectors(position, hip).clampLength(0, this.reach);
      position.copy(hip).add(from);
    } else {
      // Let the loose knee take up the change in tread height before
      // the sole lands. Landing at full extension drags the heel uphill.
      const reach = this.reach - Math.min(.08, this.treadRise(hip) * .5) * smoothstep(Math.max(this.lift, lift), .001, .026);
      const span = Math.sqrt(Math.max(.002, reach ** 2 - (hip.y - position.y) ** 2));
      const limit = Math.sqrt(Math.max(0, Math.max(.245, this.compressed) ** 2 - (hip.y - position.y) ** 2));
      from.subVectors(position, hip).setY(0);
      from.clampLength(Math.min(limit, from.length() + (this.fixedAnkle ? .4 : 2.8) * STEP), span);
      position.x = hip.x + from.x;
      position.z = hip.z + from.z;
      position.y = ground.floor(position) + height + lift;
    }
    if (this.hull.length) {
      this.clearSteps(height, lift);
      // A tread can end within a single substep. Bound the descent until
      // the next rigid contact so the knee cannot drop a stair in one frame.
      position.y = Math.max(position.y, previousY - 2.4 * STEP);
    }
    this.lift = fall.overCover ? Math.max(lift, position.y - ground.floor(position) - height) : lift;

    // The ankle particle alone cannot clear the toe of a sideways boot.
    for (let i = -1; i <= 1; i++) {
      from.set(0, .07 + .12 * i, -.025).applyQuaternion(rotation);
      to.copy(position).add(from);
      if (ground.constrainSolid(to, .11)) position.subVectors(to, from);
    }
    this.solve(t, hip, fall.hipRotation);
    knee.copy(this.knee);
    this.currentKnee.copy(knee);
    this.lastHinge.copy(this.hinge);
    this.span = this.ankle.distanceTo(hip);
    foot.copy(this.ankle);

    // An extended leg already has its heel pulled along by the hip.
    const tension = smoothstep(position.distanceTo(hip), this.reach - .04, this.reach);
    this.roll(4, (1 - airborne) * (1 - tension));
    const support = this.support();
    position.y = Math.max(ground.floor(position) + support + lift, position.y - 1.8 * STEP);
    if (this.hull.length) {
      this.clearSteps(support, lift);
      position.y = Math.max(position.y, previousY - 2.4 * STEP);
    }
  }
}

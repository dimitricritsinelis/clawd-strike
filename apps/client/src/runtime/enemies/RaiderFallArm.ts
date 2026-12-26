import { MathUtils, Quaternion, Vector3, type Object3D } from "three";
import { FallGround, Joint, link, STEP } from "./RaiderRagdoll";

const { clamp, smoothstep } = MathUtils;
const UP = new Vector3(0, 1, 0);
const NEUTRAL = new Quaternion();
const point = (bone: Object3D) => bone.getWorldPosition(new Vector3());

/** Retain twist from the preceding physics step. Reconstructing it from a
 * single rest direction flips a sleeve when the elbow passes that direction. */
class Segment {
  readonly rotation = new Quaternion();
  private readonly local: Quaternion;
  private readonly axis = new Vector3();
  private readonly direction = new Vector3();
  private readonly delta = new Quaternion();

  constructor(readonly bone: Object3D, private readonly child: Object3D, inverseChest: Quaternion) {
    this.local = bone.getWorldQuaternion(new Quaternion()).premultiply(inverseChest);
  }

  hold(chest: Quaternion): void {
    this.rotation.multiplyQuaternions(chest, this.local);
  }

  follow(start: Vector3, end: Vector3): void {
    this.axis.copy(this.child.position).normalize().applyQuaternion(this.rotation);
    this.direction.subVectors(end, start).normalize();
    this.delta.setFromUnitVectors(this.axis, this.direction);
    this.rotation.rotateTowards(this.delta.multiply(this.rotation), 21 * STEP).normalize();
  }

  apply(): void {
    this.bone.parent!.getWorldQuaternion(this.delta).invert();
    this.bone.quaternion.multiplyQuaternions(this.delta, this.rotation);
  }
}

export class RaiderFallArm {
  readonly shoulder = new Vector3();
  readonly forearm: Joint;
  readonly wrist: Joint;
  private readonly anchor: Vector3;
  private readonly bend: Vector3;
  private readonly grip: Vector3;
  private readonly humerus: Segment;
  private readonly lower: Segment;
  private readonly handRest: Quaternion;
  private readonly handRotation = new Quaternion();
  private readonly rotation = new Quaternion();
  private readonly upperLength: number;
  private readonly lowerLength: number;
  private readonly axis = new Vector3();
  private readonly offset = new Vector3();
  private readonly target = new Vector3();

  constructor(chest: Object3D, private readonly hand: Object3D, readonly sign: number,
    private readonly release: number, private readonly ground: FallGround,
    momentum: ReadonlyMap<Object3D, Vector3>) {
    const elbow = hand.parent!, upper = elbow.parent!;
    const inverse = chest.getWorldQuaternion(new Quaternion()).invert();
    this.humerus = new Segment(upper, elbow, inverse);
    this.lower = new Segment(elbow, hand, inverse);
    this.handRest = hand.quaternion.clone();
    this.upperLength = elbow.position.length();
    this.lowerLength = hand.position.length();
    this.forearm = new Joint(point(elbow), .106, momentum.get(elbow));
    this.wrist = new Joint(point(hand), .108, momentum.get(hand));
    this.anchor = chest.worldToLocal(point(upper));
    this.bend = chest.worldToLocal(point(elbow));
    this.grip = chest.worldToLocal(point(hand));
  }

  reset(): void {
    this.forearm.reset();
    this.wrist.reset();
    this.handRotation.copy(this.handRest);
  }

  step(t: number, chest: Vector3, rotation: Quaternion, lateral: Vector3, direction: Vector3,
    prone: boolean, wide: boolean, reach: boolean, slack: boolean, overCover: boolean, seated: number): void {
    const { shoulder, forearm, wrist, sign } = this;
    const age = t - this.release;
    shoulder.copy(this.anchor).applyQuaternion(rotation).add(chest);
    forearm.goal.copy(this.bend).applyQuaternion(rotation).add(chest);
    wrist.goal.copy(this.grip).applyQuaternion(rotation).add(chest);
    if (age <= 1e-7) {
      this.humerus.hold(rotation);
      this.lower.hold(rotation);
      this.handRotation.copy(this.handRest);
      forearm.step(1);
      wrist.step(1);
      forearm.finish(this.ground);
      wrist.finish(this.ground);
      return;
    }

    const lane = prone ? -sign : sign;
    const travel = reach ? .23 : slack ? .21 : .36;
    this.target.copy(shoulder).addScaledVector(lateral, lane * ((wide ? .235 : .16) + seated * .08))
      .addScaledVector(direction, reach ? .10 : -.145);
    this.target.y = Math.max(this.ground.floor(this.target) + .11, shoulder.y - .24);
    forearm.goal.lerp(this.target, smoothstep(age, 0, travel));
    this.target.addScaledVector(lateral, lane * (wide ? .16 : .055))
      .addScaledVector(direction, reach ? .17 : -.185);
    this.target.y = Math.max(this.ground.floor(this.target) + .113, this.target.y - (reach ? .27 : .215));
    wrist.goal.lerp(this.target, smoothstep(age, .015, travel + .035));
    // When the hand reaches the floor the weight shifts to the elbow.
    // Reduce the reach drive rather than keeping the arm braced.
    const drive = .135 * (1 - smoothstep(age, .11, reach ? .43 : .57)) + .043 * seated;
    const damping = 1 - .21 * smoothstep(t, .3, .56);
    forearm.velocity.multiplyScalar(damping);
    wrist.velocity.multiplyScalar(damping);
    forearm.step(drive);
    wrist.step(drive);

    const a = this.upperLength, b = this.lowerLength;
    // Limit shoulder swing across the vest and elbow flexion to 12–146°.
    const minReach = Math.sqrt(a*a + b*b - 1.658 * a*b);
    const maxReach = Math.sqrt(a*a + b*b + 1.956 * a*b);
    // A palm contacting the floor must take some weight before the wrist.
    const elbowDrop = (forearm.p.y - wrist.p.y) / b;
    this.rotation.multiplyQuaternions(this.lower.rotation, this.handRotation).invert();
    this.ground.normalAt(wrist.p, this.offset).applyQuaternion(this.rotation);
    const pad = .05 * this.offset.x - .15 * this.offset.y + sign * .118 * this.offset.z;
    // Heel of the hand, thumb and fingertips have different clearance.
    // Once the falling palm stops turning, let the unloaded wrist settle.
    const relax = smoothstep(age, .395, .71);
    const palm = Math.max(.064, pad + .006, -.20 * this.offset.y + .029);
    wrist.radius = MathUtils.lerp(Math.max(.112 + .062 * smoothstep(elbowDrop, .65, .99),
      Math.min(.197, pad + .007)), Math.min(.215, palm), relax);
    this.axis.set(.40, -1, sign * .72).normalize().applyQuaternion(rotation);
    for (let i = 0; i < 4; i++) {
      this.offset.subVectors(forearm.p, shoulder);
      const across = this.offset.dot(this.axis);
      if (across < -.52 * a) forearm.p.addScaledVector(this.axis, -.52 * a - across);
      link(shoulder, forearm.p, a);
      link(shoulder, wrist.p, clamp(wrist.p.distanceTo(shoulder), minReach, maxReach));
      link(forearm.p, wrist.p, b, .40);
      if (i < 3) {
        this.ground.constrain(forearm.p, forearm.radius);
        this.ground.constrain(wrist.p, wrist.radius);
        if (this.ground.hasSteps) {
          // The elbow can clear a tread while the sleeve intersects its lip.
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
            if (this.ground.constrainSolid(this.target, overCover ? .134 : .121)) {
              forearm.p.addScaledVector(this.offset.subVectors(this.target, this.offset), 1.35);
            }
          }
          this.target.lerpVectors(forearm.p, wrist.p, .46);
          this.offset.copy(this.target);
          if (this.ground.constrainSolid(this.target, .105)) {
            this.offset.subVectors(this.target, this.offset);
            forearm.p.add(this.offset);
            wrist.p.add(this.offset);
          }
        }
      }
    }
    forearm.finish(this.ground, .43);
    wrist.finish(this.ground, .38);
    this.humerus.follow(shoulder, forearm.p);
    this.lower.follow(forearm.p, wrist.p);

    // Open the grip with a loose wrist. Approach the tangent only on contact,
    // limiting flexion even when the forearm is almost vertical.
    this.rotation.copy(this.handRest).slerp(NEUTRAL, .76 * smoothstep(age, 0, .27));
    this.axis.copy(UP).applyQuaternion(this.rotation).applyQuaternion(this.lower.rotation);
    const gap = wrist.p.y - this.ground.floor(wrist.p);
    if (gap < .26) {
      this.offset.crossVectors(this.axis, this.ground.normal);
      const reachFloor = clamp((gap - .075) * 4.5, 0, .34) * smoothstep(age, .43, .63);
      const angle = Math.asin(clamp(this.axis.dot(this.ground.normal), -1, 1)) + reachFloor;
      if (this.offset.lengthSq() > .001) {
        this.offset.normalize().applyQuaternion(this.contact.copy(this.lower.rotation).invert());
        this.rotation.premultiply(this.contact.setFromAxisAngle(this.offset,
          clamp(-angle, -.92, .92) * (1 - smoothstep(gap, .115, .26))));
      }
    }
    this.handRotation.rotateTowards(this.rotation, (10 - 7 * relax) * STEP);
  }

  private readonly contact = new Quaternion();

  apply(t: number): void {
    if (t <= this.release) return;
    this.humerus.apply();
    this.lower.apply();
    this.hand.quaternion.copy(this.handRotation);
  }
}

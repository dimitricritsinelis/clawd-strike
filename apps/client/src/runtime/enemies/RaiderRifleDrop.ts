import { MathUtils, Matrix4, Quaternion, Vector3, type Object3D } from "three";
import { type FallGround, STEP, link } from "./RaiderRagdoll";

const GRAVITY = 9.81;
const EDGE_RADIUS = .086;
const SIDE_RADIUS = .036;
const RECEIVER = new Vector3(-.52, -.05, .008);
export const SUPPORT_RELEASE_LEAD_S = 7 * STEP;
// Contacts in MuzzleSocket space. The receiver extends farther on the
// ejection side, so its centre plane is 8 mm off-axis.
const STOCK = new Vector3(-.962, -.03, .008);
const SIGHT = new Vector3(-.018, -.03, .008);
const MAGAZINE = new Vector3(-.45, -.197, .008);
// The grips end 156 mm below the bore, 675 mm behind the AK muzzle and
// 679 mm behind the carbine muzzle. Seat the sphere inside that edge.
const PISTOL_GRIP = new Vector3(-.677, -.156 + SIDE_RADIUS, .008);
const GRIP_FRACTION = (PISTOL_GRIP.x - STOCK.x) / (SIGHT.x - STOCK.x);

export type RifleBody = {
  hips: Vector3; chest: Vector3; head: Vector3;
  arms: readonly { shoulder: Vector3; elbow: Vector3; hand: Vector3 }[];
  legs: readonly { hip: Vector3; knee: Vector3; foot: Vector3 }[];
};

type Ground = Pick<FallGround, "floor" | "constrain">;

/** Keep both mounts on the chest through trigger-hand release. After that
 * three distance-constrained contacts carry the rigid weapon independently. */
export class RaiderRifleDrop {
  private readonly muzzle;
  private readonly gun;
  private readonly mounts;
  private readonly points;
  private readonly edges;
  private readonly pose = new Matrix4();
  private readonly inverse = new Matrix4();
  private readonly gunOffset = new Matrix4();
  private readonly x = new Vector3();
  private readonly y = new Vector3();
  private readonly z = new Vector3();
  private frame = -1;
  private hasBody = false;
  private previousMount: Matrix4 | undefined;
  private readonly trigger = new Vector3(-.771, -.125, .045);
  private readonly dip = new Quaternion();
  private readonly recoil: number;
  private readonly kneeProbe: Vector3 | undefined;
  private readonly probe = new Vector3();
  private readonly axis = new Vector3();
  private readonly delta = new Vector3();
  private readonly travel = new Vector3();
  private readonly escape = new Vector3();

  constructor(model: Object3D, private readonly velocity: Vector3, private readonly fallDirection: Vector3,
    private readonly ground: Ground, private readonly releaseS: number) {
    this.muzzle = model.getObjectByName("MuzzleSocket");
    this.gun = model.getObjectByName("Raider_Rifle");
    // Snapshot the interrupted reload before calculating the rigid links.
    // A replay must use the original contacts even after the rig resets.
    const empty = this.gun?.userData.magazineOut === true;
    this.kneeProbe = empty ? undefined : new Vector3();
    this.points = [STOCK, SIGHT, empty ? PISTOL_GRIP : MAGAZINE].map(local => ({
      local, start: new Vector3(), kick: new Vector3(), p: new Vector3(), prev: new Vector3(), render: new Vector3(),
    }));
    this.edges = this.points.map((a, i) => {
      const b = this.points[(i + 1) % 3]!;
      return { a, b, length: a.local.distanceTo(b.local) };
    });
    // A shoulder falling away from the stock stops supporting the barrel
    // while the wrist is still carrying the grip.
    const bore = this.x.set(1, 0, 0);
    if (this.muzzle) bore.applyQuaternion(this.muzzle.getWorldQuaternion(this.dip));
    this.recoil = MathUtils.smoothstep(-bore.dot(fallDirection), .4, .9);
    const hand = model.getObjectByName("Hand_R");
    if (hand && this.muzzle) this.muzzle.worldToLocal(hand.getWorldPosition(this.trigger));
    this.mounts = [this.muzzle, this.gun].flatMap(node =>
      node ? [{ node, position: node.position.clone(), rotation: node.quaternion.clone(), scale: node.scale.clone() }] : []);
  }

  /** Called on each joint step, even if this frame is never drawn. */
  step(t: number, body: RifleBody): void {
    this.hasBody = true;
    if (t <= this.releaseS) {
      this.frame = -1;
      return;
    }
    // The release pose initializes the point velocities at the previous tick.
    if (this.frame >= 0) {
      this.advance(body);
      this.frame++;
    }
  }

  update(t: number): void {
    const { muzzle, gun } = this;
    if (!muzzle || !gun) return;
    if (t <= this.releaseS) {
      for (const { node, position, rotation, scale } of this.mounts) {
        node.position.copy(position);
        node.quaternion.copy(rotation);
        node.scale.copy(scale);
      }
      if (this.hasBody) {
        // After the forward hand lets go the trigger wrist yields under
        // the barrel, then checks its rotation as the grip opens. A
        // quadratic dip was fastest on release and snapped into free fall.
        const dipWeight = MathUtils.smoothstep(t, this.releaseS - SUPPORT_RELEASE_LEAD_S, this.releaseS);
        const dip = this.dip.setFromAxisAngle(this.z.set(0, 0, 1).applyQuaternion(muzzle.quaternion),
          -(.165 + .158 * this.recoil) * dipWeight);
        this.x.copy(this.trigger).applyQuaternion(muzzle.quaternion).add(muzzle.position);
        for (const { node } of this.mounts) {
          node.position.sub(this.x).applyQuaternion(dip).add(this.x);
          node.quaternion.premultiply(dip);
        }
        if (Math.abs(t - this.releaseS + STEP) < 1e-6) {
          muzzle.updateWorldMatrix(true, false);
          this.previousMount = muzzle.matrixWorld.clone();
        }
      }
      if (t < this.releaseS) return;
    }
    if (this.frame < 0) this.release(muzzle, gun);
    // A standalone drop can skip directly to any sample. With a falling
    // body the fixed-step loop has already accounted for each moving limb.
    const sample = (t - this.releaseS) / STEP;
    const frame = Math.ceil(sample - 1e-8);
    if (this.frame < 0 || this.frame > frame) {
      for (const point of this.points) {
        point.p.copy(point.start);
        point.prev.copy(point.start).sub(point.kick);
      }
      this.frame = 0;
    }
    if (!frame) return;
    while (this.frame < frame) {
      this.advance();
      this.frame++;
    }
    // Reconstruct one rigid orientation for both the model and its socket.
    const [stock, sight, lower] = this.points;
    for (const point of this.points) point.render.copy(point.p).lerp(point.prev, frame - sample);
    this.x.subVectors(sight!.render, stock!.render).normalize();
    this.y.subVectors(stock!.render, lower!.render);
    this.z.crossVectors(this.x, this.y).normalize();
    this.y.crossVectors(this.z, this.x);
    this.pose.makeBasis(this.x, this.y, this.z);
    this.pose.setPosition(this.x.copy(SIGHT).applyMatrix4(this.pose).negate().add(sight!.render));
    muzzle.parent!.updateWorldMatrix(true, false);
    this.pose.premultiply(this.inverse.copy(muzzle.parent!.matrixWorld).invert());
    this.pose.decompose(muzzle.position, muzzle.quaternion, muzzle.scale);
    this.pose.multiply(this.gunOffset).decompose(gun.position, gun.quaternion, gun.scale);
  }

  private release(muzzle: Object3D, gun: Object3D): void {
    muzzle.updateWorldMatrix(true, false);
    gun.updateWorldMatrix(true, false);
    this.gunOffset.copy(muzzle.matrixWorld).invert().multiply(gun.matrixWorld);
    // Inherit the measured step of each contact relative to the receiver.
    // Damp the aiming arm's abrupt turn, retaining the running velocity.
    const center = RECEIVER.clone().applyMatrix4(muzzle.matrixWorld);
    const drift = this.velocity.clone().clampLength(0, 4);
    const last = this.previousMount;
    const observed = last ? center.clone().sub(RECEIVER.clone().applyMatrix4(last)).divideScalar(STEP) : drift.clone();
    const right = this.z.setFromMatrixColumn(muzzle.matrixWorld, 2);
    const barrel = this.x.setFromMatrixColumn(muzzle.matrixWorld, 0);
    const side = right.dot(this.fallDirection) > .45 ? -1 : 1;
    drift.lerp(observed, .28).addScaledVector(right, .34 * side);
    drift.y = Math.min(-.66, drift.y - .57) - .68 * this.recoil;
    // When a forward stride catches, the arms swing down past the braced
    // shoulder. Carry that last swing through release, clear of the hood.
    const swing = MathUtils.smoothstep(this.velocity.dot(barrel), 1.6, 2.8);
    drift.addScaledVector(this.velocity, .19 * swing);
    // Even from a standstill a forward collapse sweeps the grip down.
    // The stock otherwise rides above the falling shoulder until impact.
    const forward = MathUtils.smoothstep(barrel.dot(this.fallDirection), .3, .75);
    // The grip loses support when a standing knee buckles. The rifle
    // carries on past the curling elbow instead of riding along the sleeve.
    const pitch = forward * (1 - MathUtils.smoothstep(this.velocity.length(), .5, 2.15));
    drift.addScaledVector(this.fallDirection, pitch * 1.05);
    drift.y -= 1.7 * Math.max(swing, .8 * forward);
    // A forward fall across the stock sweeps the barrel across the body.
    // Preserve the original lateral impulse on a pass parallel to the bore.
    const sweep = forward * MathUtils.smoothstep(-right.dot(this.fallDirection), .05, .45);
    // Set angular momentum toward a first contact on the sight. The final
    // roll and skid depend on the measured spin and the actual surface.
    const height = Math.max(.3, center.y - this.ground.floor(center));
    const time = (Math.sqrt(drift.y ** 2 + 2 * GRAVITY * height) + drift.y) / GRAVITY;
    const tilt = new Quaternion().setFromAxisAngle(this.y.set(0, 1, 0), Math.atan2(-barrel.z, barrel.x) - .4 * side + .86 * sweep)
      .multiply(new Quaternion().setFromAxisAngle(this.z.set(0, 0, 1), -.43 + .66 * sweep - .15 * this.recoil))
      .multiply(new Quaternion().setFromAxisAngle(this.x.set(1, 0, 0), 1.52 * side))
      .multiply(new Quaternion().setFromRotationMatrix(muzzle.matrixWorld).invert());
    const spin = new Quaternion().slerp(tilt, STEP / time);
    for (const point of this.points) {
      point.start.copy(point.local).applyMatrix4(muzzle.matrixWorld);
      point.kick.copy(point.start).sub(center).applyQuaternion(spin).add(center).sub(point.start)
        .addScaledVector(drift, STEP);
      if (last) {
        this.delta.copy(point.start).sub(this.probe.copy(point.local).applyMatrix4(last))
          .addScaledVector(observed, -STEP).clampLength(0, .025);
        point.kick.addScaledVector(this.delta, .15);
      }
    }
  }

  /** Project one anatomical sphere out of the stock-to-sight capsule.
   * Move all contacts together to prevent adding a false angular impulse. */
  private avoid(center: Vector3, radius: number, grip?: Vector3): void {
    const [stock, sight, lower] = this.points;
    const local = this.y.subVectors(center, this.travel);
    this.axis.subVectors(sight!.p, stock!.p);
    const distance = this.delta.subVectors(local, stock!.p).dot(this.axis);
    const t = Math.max(0, Math.min(1, distance / Math.max(.0001, this.axis.lengthSq())));
    this.delta.copy(stock!.p).addScaledVector(this.axis, t).sub(local);
    this.axis.subVectors(lower!.p, local);
    if (this.axis.lengthSq() < this.delta.lengthSq()) this.delta.copy(this.axis);
    if (grip) {
      this.axis.subVectors(grip, local);
      if (this.axis.lengthSq() < this.delta.lengthSq()) this.delta.copy(this.axis);
    }
    const combined = radius + .083;
    if (this.delta.lengthSq() >= combined * combined) return;
    // Opposing normals can trap the rifle between the boots. Bias grounded
    // contacts away from the hips so the rifle slides out past the toes.
    const d = this.delta.length();
    if (d < 1e-6) return;
    this.delta.divideScalar(d);
    // Preserve the actual penetration depth. Re-measuring distance after
    // removing the vertical component can kick a settled rifle sideways
    // when the hand or boot above it just grazes the collision volume.
    if (center.y - this.ground.floor(center) < .45) {
      this.delta.y = 0;
      if (this.delta.dot(this.escape) < .4) this.delta.addScaledVector(this.escape, 1.2).normalize();
    }
    this.travel.addScaledVector(this.delta, Math.min(.048, combined - d));
  }

  private contactBody(body: RifleBody): void {
    const opening = Math.min(1, this.frame / 12);
    this.travel.set(0, 0, 0);
    this.escape.lerpVectors(this.points[0]!.p, this.points[1]!.p, .5).sub(body.hips).setY(0).normalize();
    this.avoid(body.hips, .235);
    this.avoid(body.chest, .245);
    this.avoid(body.head, .254);
    for (const { shoulder, elbow, hand } of body.arms) {
      this.avoid(shoulder, .11);
      this.avoid(elbow, .13);
      this.avoid(hand, .04 + .135 * opening);
      this.avoid(this.probe.lerpVectors(shoulder, elbow, .5), .125);
      this.avoid(this.probe.lerpVectors(elbow, hand, .5), .082);
    }
    // Only the loaded rifle needs an extra knee probe between the stock
    // and magazine. Otherwise the grip is already the third contact.
    const grip = this.kneeProbe?.lerpVectors(this.points[0]!.p, this.points[2]!.p, .6);
    for (const { hip, knee, foot } of body.legs) {
      this.avoid(this.probe.lerpVectors(hip, knee, .5), .135);
      this.avoid(knee, .13, grip);
      this.avoid(this.probe.lerpVectors(knee, foot, .5), .123);
      this.avoid(foot, .26);
    }
    // Bound the correction as the grip opens. Shifting the preceding
    // sample too preserves almost all of the existing flight velocity.
    const limit = (.024 + opening * .012) * MathUtils.smoothstep(this.frame + 1, 0, 6);
    this.travel.clampLength(0, limit);
    for (const { p, prev } of this.points) {
      p.add(this.travel);
      prev.addScaledVector(this.travel, .985);
    }
  }

  private slideAlongWall(hit: Vector3, normal: Vector3, depth: number, velocity: Vector3, incoming: number): void {
    const [stock, sight] = this.points;
    const barrel = this.axis.subVectors(sight!.p, stock!.p);
    if (Math.abs(normal.y) >= .1 || Math.abs(barrel.dot(normal)) >= .4) return;
    // A glancing muzzle strike arrests the turn into the wall. Scale the
    // correction by distance from the sight so the rifle can still roll.
    const deflect = hit === sight!.p && incoming < -.008;
    const yaw = this.delta.subVectors(sight!.prev, stock!.prev).sub(barrel).dot(normal);
    const along = barrel.setY(0).addScaledVector(normal, -barrel.dot(normal)).normalize();
    const slide = deflect ? MathUtils.clamp(-velocity.dot(along) - .75 * incoming, 0, -incoming) : 0;
    // Redirect the part of the body's push that the wall just cancelled.
    // Move both samples equally so a pinned knee cannot keep adding speed.
    const blocked = MathUtils.clamp(-this.travel.dot(normal), 0, depth);
    for (const point of this.points) {
      if (deflect) point.prev.addScaledVector(normal, (SIGHT.x - point.local.x) * yaw * 1.3);
      point.p.addScaledVector(along, blocked);
      point.prev.addScaledVector(along, blocked - slide);
    }
  }

  private advance(body?: RifleBody): void {
    for (const { p, prev } of this.points) {
      this.x.subVectors(p, prev);
      prev.copy(p);
      p.add(this.x);
      p.y -= GRAVITY * STEP * STEP;
    }
    if (body) this.contactBody(body);
    let contact = false;
    let impact = false;
    for (let iteration = 0; iteration < 4; iteration++) {
      for (const { a, b, length } of this.edges) link(a.p, b.p, length, .5);
      if (!contact && iteration !== 0) continue;
      for (const { p, prev } of this.points) {
        this.y.copy(p);
        // Cover needs enough clearance for the butt plate and raised sight.
        // Offset the sphere so its bottom still matches the thinner receiver.
        p.y += EDGE_RADIUS - SIDE_RADIUS;
        const hit = this.ground.constrain(p, EDGE_RADIUS);
        p.y -= EDGE_RADIUS - SIDE_RADIUS;
        if (!hit) continue;
        contact = true;
        this.x.subVectors(this.y, prev);
        this.y.subVectors(p, this.y);
        const depth = this.y.length();
        if (depth < 1e-8) continue;
        this.y.divideScalar(depth);
        const incoming = Math.min(0, this.x.dot(this.y));
        if (this.y.y < .7) {
          // A wall should deflect the whole rifle. Pinning just the muzzle can
          // turn a glancing hit into a cartwheel or fling a clipped stock.
          for (const point of this.points) {
            if (point.p !== p) point.p.addScaledVector(this.y, depth);
            point.prev.addScaledVector(this.y, depth + 1.1 * incoming);
          }
          if (body) this.slideAlongWall(p, this.y, depth, this.x, incoming);
          continue;
        }
        if (incoming < -.01) impact = true;
        this.x.addScaledVector(this.y, -incoming).multiplyScalar(.62).addScaledVector(this.y, -.07 * incoming);
        prev.subVectors(p, this.x);
      }
    }
    // Resist the rotation induced by the first tip contact. A point mass
    // on its own would lever the opposite end off the ground repeatedly.
    if (impact) {
      const [stock, sight, lower] = this.points;
      if (lower!.local === PISTOL_GRIP) {
        // The shorter grip can roll through the barrel line as the stock
        // lands. Pass the stop to the faster descending part of the pair.
        const receiver = MathUtils.lerp(stock!.p.y - stock!.prev.y, sight!.p.y - sight!.prev.y, GRIP_FRACTION);
        const difference = receiver - (lower!.p.y - lower!.prev.y);
        if (difference > 0) lower!.prev.y -= difference;
        else stock!.prev.y += difference;
      }
      for (const { p, prev } of this.points) {
        if (p.y > prev.y) prev.y += .8 * (p.y - prev.y);
      }
    }
  }
}

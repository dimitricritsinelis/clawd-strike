import { BufferAttribute, BufferGeometry, DynamicDrawUsage, MathUtils, Matrix4, Quaternion, Sphere, Vector3,
  type Mesh, type Object3D } from "three";
import type { SquadId } from "../combat/CombatKit";
import type { TraversalSurfaceResolver } from "../sim/TraversalSurfaceResolver";
import faces from "./magazineFaces.json";

// The British receiver has sealed interior faces. Retire only triangles
// strictly contained by a second closed solid, even with the well empty.
export function trimCarbine(geometry: BufferGeometry): void {
  const source = geometry.index!.array;
  let read = 0, written = 0;
  for (const [first, end] of faces.hidden) {
    source.copyWithin(written, read, first! * 3);
    written += first! * 3 - read;
    read = end! * 3;
  }
  source.copyWithin(written, read);
  geometry.setIndex(new BufferAttribute(source.subarray(0, written + source.length - read), 1));
}

// The installed receiver, spent magazine and fresh magazine occupy three
// contiguous index ranges in a single draw. Only the two magazines move.
// Keep all the donor's UV seams, shading normals and material coordinates.
function layout(source: BufferGeometry, regular: boolean) {
  const mag = regular ? faces.straight : faces.curved;
  const index = source.index!.array;
  const total = source.getAttribute("position").count;
  const stationary: [number, number][] = regular ? [[0, 1470], [1734, total]] : [[0, 198], [838, 3841], [3902, total]];
  const remap = new Int16Array(total).fill(-1);
  let start = 0;
  for (const [first, end] of stationary) {
    for (let i = first; i < end; i++) remap[i] = start++;
  }
  const indices = new Uint16Array(index.length + (regular ? mag.length : 0));
  let cursor = mag.length;
  for (let i = 0; i < index.length; i++) {
    const id = remap[index[i]!]!;
    if (id >= 0) indices[cursor++] = id;
  }
  const vertices: number[] = [];
  for (let i = 0; i < mag.length; i++) {
    const id = mag[i]!;
    if (remap[id] === -1) {
      remap[id] = start + vertices.length;
      vertices.push(id);
    }
    indices[i] = remap[id]!;
  }
  const count = vertices.length;
  for (let i = 0; i < mag.length; i++) indices[cursor + i] = indices[i]! + count;
  const template = new BufferGeometry();
  template.setIndex(new BufferAttribute(indices.subarray(0, cursor + mag.length), 1));
  for (const [name, attr] of Object.entries(source.attributes)) {
    if (name === "machined" && !regular) continue;
    const size = attr.itemSize, data = new Float32Array(size * (start + 2 * count));
    for (const [a, b] of stationary) {
      data.set(attr.array.subarray(a * size, b * size), remap[a]! * size);
    }
    let offset = start * size;
    for (let i = 0; i < count; i++) {
      const base = vertices[i]! * size;
      for (let j = 0; j < size; j++) data[offset++] = attr.array[base+j]!;
    }
    data.copyWithin(offset, start * size, offset);
    template.setAttribute(name, new BufferAttribute(data, size));
  }
  if (!regular) template.setAttribute("machined", template.getAttribute("position"));
  return { template, start, count, indices: mag.length, shell: cursor - mag.length };
}

const layouts = new WeakMap<BufferGeometry, ReturnType<typeof layout>>();
export function prepareMagazines(source: BufferGeometry, regular: boolean) {
  let data = layouts.get(source);
  if (!data) layouts.set(source, data = layout(source, regular));
  return data;
}

const up = new Vector3(0, 1, 0);
const unit = new Vector3(1, 1, 1);
const spin = new Quaternion(), delta = new Vector3(), local = new Matrix4();
const turn = new Quaternion(), pose = new Vector3();

/** A cosmetic rigid prop. Carry the actor's velocity across release, then
 * let gravity take over in world space, independent of the barrel or hand. */
class LooseMagazine {
  readonly world = new Matrix4();
  private readonly origin = new Vector3();
  private readonly velocity = new Vector3();
  private readonly rotation = new Quaternion();
  private readonly rest = new Quaternion();
  private age = -1;
  private flight = 0;
  private height = 0;

  get held(): boolean { return this.age < 0; }
  get visible(): boolean { return this.age < this.flight + .24; }
  reset(): void { this.age = -1; }
  hide(): void { this.age = Infinity; }

  release(drift: Vector3, floor: number, surfaces?: TraversalSurfaceResolver): void {
    this.age = 0;
    this.origin.setFromMatrixPosition(this.world);
    this.rotation.setFromRotationMatrix(this.world);
    // The canted rifle points down. Follow the palm forward past the
    // fingertips before the free hand folds back to the vest.
    this.velocity.set(1.6, .30, .40).applyQuaternion(this.rotation).add(drift);
    const vy = this.velocity.y = Math.min(-.38, this.velocity.y);
    const flight = (y: number) => (Math.sqrt(vy * vy + 19.62 * Math.max(.04, this.origin.y - y)) + vy) / 9.81;
    const end = delta.copy(this.origin).addScaledVector(this.velocity, flight(floor));
    const ground = surfaces?.sample(end.x, end.z, floor);
    this.height = (ground?.elevationM ?? floor) + .019;
    this.flight = flight(this.height);
    // Roll onto the broad face. Choose the nearer face on the last
    // part of the tumble, to keep the base plate out of the floor.
    this.rest.copy(this.rotation).multiply(spin.setFromAxisAngle(up, .8));
    delta.set(0, 0, 1).applyQuaternion(this.rest);
    if (delta.y < 0) delta.negate();
    pose.copy(ground?.normal ?? up);
    this.rest.premultiply(spin.setFromUnitVectors(delta, pose));
  }

  advance(dt: number): void {
    if (!this.visible) return;
    this.age += dt;
    const t = Math.min(this.flight, this.age);
    pose.copy(this.origin).addScaledVector(this.velocity, t);
    pose.y -= 4.905 * t * t;
    const impact = this.age - this.flight;
    if (impact >= 0) {
      const bounce = Math.min(.115, impact);
      pose.addScaledVector(this.velocity, bounce * (.46 - 2 * bounce));
      pose.y = this.height + 4.905 * bounce * (.115 - bounce)
        - .044 * MathUtils.smoothstep(impact, .16, .24);
    }
    turn.copy(this.rotation).multiply(spin.setFromAxisAngle(up, 2.7 * t))
      .slerp(this.rest, MathUtils.smoothstep(t / this.flight, .14, 1));
    this.world.compose(pose, turn, unit);
  }
}

/** Only the active reload needs private position and normal streams.
 * Other actors keep drawing the unmodified shared rifle. */
export class RifleMagazine {
  readonly geometry = new BufferGeometry();
  private readonly data;
  private readonly positions: BufferAttribute;
  private readonly normals: BufferAttribute;
  private readonly toCentre = new Matrix4();
  private readonly inHand = new Matrix4();
  private readonly centre = new Vector3();
  private readonly heel = new Vector3();
  private readonly inverse = new Matrix4();
  private readonly spent = new LooseMagazine();
  private readonly fresh = new LooseMagazine();
  private readonly previous = new Vector3();
  private readonly drift = new Vector3();
  private readonly axis = new Vector3();
  private returning = 0;
  private readonly fromGrip = new Matrix4();
  private replacement = false;
  private inPouch = false;
  private floor = 0;
  private surfaces: TraversalSurfaceResolver | undefined;

  constructor(private readonly gun: Mesh, private readonly muzzle: Object3D, private readonly hand: Object3D,
    private readonly source: BufferGeometry, squad: SquadId) {
    const regular = squad === "british";
    this.data = prepareMagazines(source, regular);
    const { template } = this.data;
    this.geometry.setIndex(template.index);
    for (const [name, attr] of Object.entries(template.attributes)) {
      if (name === "machined" && squad === "raiders") continue;
      this.geometry.setAttribute(name, attr);
    }
    this.positions = (template.attributes.position as BufferAttribute).clone().setUsage(DynamicDrawUsage);
    this.normals = (template.attributes.normal as BufferAttribute).clone().setUsage(DynamicDrawUsage);
    this.geometry.setAttribute("position", this.positions);
    this.geometry.setAttribute("normal", this.normals);
    // The actor may run past the released magazine before the next seat.
    this.geometry.boundingSphere = new Sphere();
    gun.updateMatrix();
    muzzle.updateMatrix();
    this.centre.set(regular ? -.52 : -.485, regular ? -.144 : -.12, 0);
    this.heel.set(regular ? -.512 : -.450, regular ? -.21 : -.20, 0).sub(this.centre);
    this.toCentre.makeTranslation(-this.centre.x, -this.centre.y, 0)
      .multiply(local.copy(muzzle.matrix).invert()).multiply(gun.matrix);
    // Inverse of the fitted Hand_L grip relative to the barrel at contact.
    this.inHand.compose(delta.set(regular ? -.599 : -.537, -.355, -.111),
      turn.set(-.017006, -.51346, -.530321, .67441).normalize(), unit).invert()
      .multiply(local.makeTranslation(this.centre));
  }

  private get out(): boolean { return this.gun.userData.magazineOut === true; }

  update(phase: number | undefined, draw: number, dt: number, position: Vector3, surfaces?: TraversalSurfaceResolver): void {
    const active = this.gun.geometry === this.geometry;
    const exchange = draw > 0 && phase !== undefined && phase > .31 && phase < .65;
    const { spent, fresh } = this;
    if (!active) {
      if (!exchange) return;
      this.gun.userData.magazineOut = true;
      this.gun.geometry = this.geometry;
      this.previous.copy(position);
      // A late arrival can already be fetching the replacement.
      if (phase > .41) spent.hide();
    }
    this.floor = position.y;
    this.surfaces = surfaces;
    if (dt > 0) this.drift.subVectors(position, this.previous).divideScalar(dt).clampLength(0, 4);
    this.previous.copy(position);
    if (!spent.held) spent.advance(dt);

    if (exchange && this.out && !this.returning) {
      if (spent.held) {
        spent.world.multiplyMatrices(this.hand.matrixWorld, this.inHand);
        if (phase >= .38) spent.release(this.drift, this.floor, surfaces);
      }
      this.replacement = phase >= .425;
      if (this.replacement) this.drawSpare(phase);
    } else if (this.out && (this.returning || phase === undefined || phase < .65)) {
      // On cancellation or radio takeover, complete the interrupted
      // movement in receiver space instead of tracking the departing hand.
      const held = spent.held ? spent : fresh;
      if (!this.returning) {
        if (!this.replacement && !spent.held) {
          this.drawSpare(.425);
          this.replacement = true;
        }
        this.inPouch = false;
        this.fromGrip.copy(this.muzzle.matrixWorld).invert().multiply(held.world);
      }
      this.returning = Math.min(1, this.returning + dt * 8);
      const t = MathUtils.smoothstep(this.returning, 0, 1);
      pose.setFromMatrixPosition(this.fromGrip).lerp(this.centre, t);
      turn.setFromRotationMatrix(this.fromGrip).slerp(spin.identity(), t);
      held.world.compose(pose, turn, unit).premultiply(this.muzzle.matrixWorld);
      if (t >= 1) this.seat();
    } else if (this.out) this.seat();
    this.present();
  }

  private drawSpare(phase: number): void {
    this.inPouch = phase < .455;
    const world = this.fresh.world.multiplyMatrices(this.hand.matrixWorld, this.inHand);
    if (phase < .51) {
      // The heel comes out first. Pivot at the glove so the top of the
      // spare clears the vest and turns toward the empty well.
      const chest = this.muzzle.parent!.matrixWorld;
      pose.copy(this.heel).applyMatrix4(world)
        .lerp(delta.set(.165, -.025, -.068).applyMatrix4(chest), 1 - MathUtils.smoothstep(phase, .425, .47));
      const axis = delta.copy(this.heel).negate().transformDirection(world);
      const pocket = this.axis.set(-.87, .02, .49).transformDirection(chest);
      spin.setFromUnitVectors(axis, pocket).slerp(turn.identity(), MathUtils.smoothstep(phase, .44, .51));
      turn.setFromRotationMatrix(world).premultiply(spin);
      world.compose(pose.sub(delta.copy(this.heel).applyQuaternion(turn)), turn, unit);
    } else if (phase > .61) {
      // Compress the glove against the stop for the last four millimetres.
      pose.setFromMatrixPosition(world).addScaledVector(delta.setFromMatrixColumn(this.muzzle.matrixWorld, 1),
        -.004 * MathUtils.smoothstep(phase, .61, .65));
      world.setPosition(pose);
    }
  }

  private seat(): void {
    this.gun.userData.magazineOut = false;
    if (this.spent.held) this.spent.hide();
    this.replacement = true;
  }

  release(): void {
    if (!this.out) return;
    if (this.spent.held) this.spent.release(this.drift, this.floor, this.surfaces);
    if (this.inPouch) this.replacement = false;
    if (this.replacement) this.fresh.release(this.drift, this.floor, this.surfaces);
  }

  fall(dt: number): void {
    if (this.gun.geometry !== this.geometry || this.geometry.drawRange.count === this.data.shell) return;
    this.spent.advance(dt);
    if (this.out && this.replacement) this.fresh.advance(dt);
    this.gun.updateWorldMatrix(true, false);
    this.muzzle.updateWorldMatrix(false, false);
    this.present();
  }

  private present(): void {
    if (!this.out) {
      if (!this.spent.visible) {
        this.reset();
        return;
      }
      // On the fastest tier the spare can be seated before the spent
      // magazine has landed. Keep its world flight independent.
      this.fresh.world.copy(this.muzzle.matrixWorld).multiply(local.makeTranslation(this.centre));
    }
    this.upload(this.spent.visible, this.replacement && this.fresh.visible);
  }

  reset(): void {
    this.gun.geometry = this.source;
    this.gun.userData.magazineOut = false;
    this.spent.reset();
    this.fresh.reset();
    this.returning = 0;
    this.inPouch = this.replacement = false;
    this.drift.setScalar(0);
    this.surfaces = undefined;
  }

  dispose(): void {
    this.reset();
    // Three releases every attached buffer on disposal. Leave the shared
    // index and static material channels in the per-rifle layout cache.
    this.geometry.setIndex(null);
    for (const name of Object.keys(this.geometry.attributes)) {
      if (name !== "position" && name !== "normal") this.geometry.deleteAttribute(name);
    }
    this.geometry.dispose();
  }

  private upload(old: boolean, next: boolean): void {
    const { start, count, indices, shell } = this.data;
    this.geometry.setDrawRange(old ? 0 : indices, shell + (old ? indices : 0) + (next ? indices : 0));
    this.inverse.copy(this.gun.matrixWorld).invert();
    const sphere = this.geometry.boundingSphere!;
    // Both rifles fit the same stock-to-muzzle envelope. Only expand it
    // for the parts still visible in this draw.
    sphere.center.set(-.49, -.05, 0).applyMatrix4(this.muzzle.matrixWorld).applyMatrix4(this.inverse);
    sphere.radius = .53;
    if (!old && !next) return;
    if (old) this.move(this.spent.world, start);
    if (next) this.move(this.fresh.world, start + count);
    for (const attr of [this.positions, this.normals]) {
      attr.clearUpdateRanges();
      attr.addUpdateRange(3 * (old ? start : start + count), count * (old && next ? 6 : 3));
      attr.needsUpdate = true;
    }
  }

  private move(world: Matrix4, first: number): void {
    local.multiplyMatrices(this.inverse, world);
    const sphere = this.geometry.boundingSphere!;
    sphere.radius = Math.max(sphere.radius, delta.setFromMatrixPosition(local).distanceTo(sphere.center) + .14);
    const m = local.multiply(this.toCentre).elements;
    const p = this.positions.array, n = this.normals.array;
    const { position, normal } = this.data.template.attributes;
    const a = position!.array, b = normal!.array;
    for (let i = first * 3, end = i + this.data.count * 3; i < end; i += 3) {
      const x = a[i]!, y = a[i+1]!, z = a[i+2]!, u = b[i]!, v = b[i+1]!, w = b[i+2]!;
      p[i] = m[0]*x + m[4]*y + m[8]*z + m[12];
      p[i+1] = m[1]*x + m[5]*y + m[9]*z + m[13];
      p[i+2] = m[2]*x + m[6]*y + m[10]*z + m[14];
      n[i] = m[0]*u + m[4]*v + m[8]*w;
      n[i+1] = m[1]*u + m[5]*v + m[9]*w;
      n[i+2] = m[2]*u + m[6]*v + m[10]*w;
    }
  }
}

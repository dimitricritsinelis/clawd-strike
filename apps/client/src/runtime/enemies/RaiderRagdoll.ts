import { Vector3 } from "three";
import type { WorldColliderEntry, WorldColliders } from "../sim/collision/WorldColliders";
import { TraversalSurfaceResolver } from "../sim/TraversalSurfaceResolver";

export const STEP = 1 / 120;
const scratch = new Vector3();

/** A local, read-only subset of the installed collision world. */
export class FallGround {
  readonly solids: WorldColliderEntry[] = [];
  private readonly surfaces?: TraversalSurfaceResolver;
  readonly hasSteps: boolean = false;
  private readonly nearest = new Vector3();

  constructor(private readonly origin: Vector3, readonly normal: Vector3, world?: WorldColliders) {
    if (!world) return;
    const { x, y, z } = origin;
    const candidates: WorldColliderEntry[] = [];
    world.queryCandidates({ minX:x-4, minY:y-2, minZ:z-4, maxX:x+4, maxY:y+2, maxZ:z+4 }, candidates);
    this.solids = candidates.filter(b => (b.kind === "wall" || b.kind === "prop")
      && b.maxY > y - .4 && b.minY < y + 2 && b.maxX > x-4 && b.minX < x+4 && b.maxZ > z-4 && b.minZ < z+4);
    const surfaces = world.traversalSurfaces.surfaces.filter(({ rect: r }) =>
      r.x <= x+4 && r.x+r.w >= x-4 && r.y <= z+4 && r.y+r.h >= z-4);
    if (surfaces.length) this.surfaces = new TraversalSurfaceResolver(surfaces);
    this.hasSteps = surfaces.some(s => s.kind === "flat" && Math.abs(s.elevationM - y) > .005);
  }

  floor(p: Vector3): number {
    const {origin, normal} = this;
    if (this.surfaces) return this.surfaces.sample(p.x, p.z, origin.y)?.elevationM ?? origin.y;
    return origin.y - ((p.x - origin.x) * normal.x + (p.z - origin.z) * normal.z) / normal.y;
  }

  get level(): boolean {
    return !this.surfaces && this.normal.x === 0 && this.normal.z === 0;
  }

  normalAt(p: Vector3, out: Vector3): Vector3 {
    const n = this.surfaces?.sample(p.x, p.z, this.origin.y)?.normal ?? this.normal;
    return out.set(n.x, n.y, n.z);
  }

  constrain(p: Vector3, radius: number): boolean {
    const y = this.support(p, radius);
    const contact = p.y < y;
    if (contact) p.y = y;
    return this.constrainSolid(p, radius) || contact;
  }

  constrainSolid(p: Vector3, radius: number): boolean {
    let contact = false;
    for (const box of this.solids) {
      if (p.x < box.minX-radius || p.x > box.maxX+radius || p.z < box.minZ-radius || p.z > box.maxZ+radius ||
        p.y < box.minY-radius || p.y > box.maxY+radius) continue;
      const near = this.nearest.set(Math.max(box.minX, Math.min(box.maxX, p.x)),
        Math.max(box.minY, Math.min(box.maxY, p.y)), Math.max(box.minZ, Math.min(box.maxZ, p.z)));
      const distance = near.distanceTo(p);
      if (distance >= radius) continue;
      if (distance > 1e-7) {
        p.sub(near).multiplyScalar(radius / distance).add(near);
      } else if (box.maxY - p.y < Math.min(p.x - box.minX, box.maxX - p.x, p.z - box.minZ, box.maxZ - p.z)) {
        p.y = box.maxY + radius;
      } else {
        // A long initial pose can already extend into cover. Resolve toward
        // the character's side of the solid, never through to the far side.
        const x = Math.max(box.minX-this.origin.x, this.origin.x-box.maxX);
        const z = Math.max(box.minZ-this.origin.z, this.origin.z-box.maxZ);
        if (x > z) p.x = this.origin.x < box.minX ? box.minX-radius : box.maxX+radius;
        else p.z = this.origin.z < box.minZ ? box.minZ-radius : box.maxZ+radius;
      }
      contact = true;
    }
    return contact;
  }

  /** Keep the centre of a rounded contact above the highest tread it
   * overlaps. A single height directly below it misses stair edges. */
  support(p: Vector3, radius: number): number {
    let y = this.floor(p) + radius;
    if (!this.surfaces) return y;
    for (const surface of this.surfaces.surfaces) {
      if (surface.kind !== "flat" || surface.elevationM + radius <= y) continue;
      const { x, y: z, w, h } = surface.rect;
      const dx = Math.max(0, x - p.x, p.x - x - w);
      const dz = Math.max(0, z - p.z, p.z - z - h);
      const span = radius * radius - dx * dx - dz * dz;
      if (span > 0) y = Math.max(y, surface.elevationM + Math.sqrt(span));
    }
    return y;
  }

}

/** Position-based particle. The authored pose drives it until support
 * gives way. Ground impulses and friction then dissipate the remaining motion. */
export class Joint {
  readonly startRadius: number;
  readonly p = new Vector3();
  readonly goal = new Vector3();
  readonly velocity = new Vector3();
  private readonly previous = new Vector3();

  constructor(readonly start: Vector3, public radius: number, private readonly initialVelocity?: Vector3) {
    this.startRadius = radius;
    this.reset();
  }

  reset(): void {
    this.radius = this.startRadius;
    this.p.copy(this.start);
    if (this.initialVelocity) this.velocity.copy(this.initialVelocity);
    else this.velocity.setScalar(0);
  }

  step(drive: number, support = 0): void {
    this.previous.copy(this.p);
    this.velocity.multiplyScalar(.96);
    this.velocity.y -= 9.81 * STEP * (1 - support);
    this.p.addScaledVector(this.velocity, STEP).lerp(this.goal, drive);
  }

  resistSlide(weight: number): void {
    this.p.x += (this.previous.x - this.p.x) * weight;
    this.p.z += (this.previous.z - this.p.z) * weight;
  }

  finish(ground: FallGround, friction = .56): void {
    scratch.copy(this.p);
    const contact = ground.constrain(this.p, this.radius);
    // Constraint passes can put a joint exactly on the plane before this
    // final pass. Still apply friction there, or the residual drive skates.
    if (contact || this.p.y <= ground.floor(this.p) + this.radius + .0005) {
      if (contact) scratch.subVectors(this.p, scratch).normalize();
      else scratch.copy(ground.normal);
      const incoming = Math.min(0, this.velocity.dot(scratch));
      this.velocity.subVectors(this.p, this.previous).multiplyScalar(friction / STEP);
      this.velocity.addScaledVector(scratch, -this.velocity.dot(scratch) - .13 * incoming);
    } else {
      this.velocity.subVectors(this.p, this.previous).multiplyScalar(1 / STEP);
    }
    this.velocity.clampLength(0, 7);
  }
}

/** Enforce a bone length, splitting the correction by inverse mass. */
export function link(parent: Vector3, child: Vector3, length: number, parentShare = 0): void {
  scratch.subVectors(child, parent);
  const gap = scratch.length();
  if (gap < 1e-6) return;
  scratch.multiplyScalar(1 - length / gap);
  parent.addScaledVector(scratch, parentShare);
  child.addScaledVector(scratch, parentShare - 1);
}

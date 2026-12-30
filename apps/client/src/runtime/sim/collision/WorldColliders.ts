import type { RuntimeRect } from "../../map/spec/types";
import {
  TraversalSurfaceResolver,
  type TraversalSurfaceLike,
} from "../TraversalSurfaceResolver";
import type { MutableAabb } from "./Aabb";

const BROADPHASE_CELL_SIZE_M = 4;

export type WorldColliderKind = "wall" | "floor_slab" | "prop" | "traversal_surface";

export type RuntimeColliderAabb = {
  id: string;
  kind: WorldColliderKind;
  min: {
    x: number;
    y: number;
    z: number;
  };
  max: {
    x: number;
    y: number;
    z: number;
  };
};

export type PlayableBounds = {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
};

export type WorldColliderEntry = MutableAabb & {
  id: string;
  kind: WorldColliderKind;
};

function toEntry(collider: RuntimeColliderAabb): WorldColliderEntry {
  return {
    id: collider.id,
    kind: collider.kind,
    minX: collider.min.x,
    minY: collider.min.y,
    minZ: collider.min.z,
    maxX: collider.max.x,
    maxY: collider.max.y,
    maxZ: collider.max.z,
  };
}

function toCellCoord(value: number): number {
  return Math.floor(value / BROADPHASE_CELL_SIZE_M);
}

export class WorldColliders {
  readonly colliders: readonly WorldColliderEntry[];
  readonly playableBounds: PlayableBounds;
  readonly traversalSurfaces: TraversalSurfaceResolver;
  readonly hasTraversalSurfaces: boolean;
  private readonly buckets: (number[] | undefined)[] = [];
  private readonly firstX: number;
  private readonly firstZ: number;
  private readonly width: number;
  private readonly height: number;
  private readonly broadphaseVisited: Uint32Array;
  private broadphaseStamp = 1;

  constructor(
    colliders: RuntimeColliderAabb[],
    playableBoundary: RuntimeRect,
    traversalSurfaces: readonly TraversalSurfaceLike[] = [],
  ) {
    this.colliders = colliders.map(toEntry);
    // The installed world has a small fixed footprint. Offset cells from the
    // lowest occupied corner and keep holes empty, including on sparse maps.
    const first = this.colliders[0];
    let minX = first?.minX ?? 0, maxX = first?.maxX ?? 0;
    let minZ = first?.minZ ?? 0, maxZ = first?.maxZ ?? 0;
    for (const c of this.colliders) {
      minX = Math.min(minX, c.minX);
      minZ = Math.min(minZ, c.minZ);
      maxX = Math.max(maxX, c.maxX);
      maxZ = Math.max(maxZ, c.maxZ);
    }
    this.firstX = toCellCoord(minX);
    this.firstZ = toCellCoord(minZ);
    this.width = toCellCoord(maxX) - this.firstX + 1;
    this.height = toCellCoord(maxZ) - this.firstZ + 1;
    this.buildBroadphaseBuckets();
    this.broadphaseVisited = new Uint32Array(this.colliders.length);
    this.playableBounds = {
      minX: playableBoundary.x,
      maxX: playableBoundary.x + playableBoundary.w,
      minZ: playableBoundary.y,
      maxZ: playableBoundary.y + playableBoundary.h,
    };
    this.traversalSurfaces = new TraversalSurfaceResolver(traversalSurfaces);
    this.hasTraversalSurfaces = traversalSurfaces.length > 0;
  }

  queryCandidates(aabb: MutableAabb, out: WorldColliderEntry[]): number {
    let count = 0;
    if (this.colliders.length <= 16 || !this.buckets.length) {
      for (const collider of this.colliders) out[count++] = collider;
      out.length = count;
      return count;
    }

    // Long rays frequently extend beyond Bazaar. Clip only the grid lookup,
    // never the actual ray. Retain row-major order for equal-distance hits.
    const minX = Math.max(0, toCellCoord(aabb.minX) - this.firstX);
    const maxX = Math.min(this.width - 1, toCellCoord(aabb.maxX) - this.firstX);
    const minZ = Math.max(0, toCellCoord(aabb.minZ) - this.firstZ);
    const maxZ = Math.min(this.height - 1, toCellCoord(aabb.maxZ) - this.firstZ);
    if (minX === maxX && minZ === maxZ) {
      // Most body checks fit in one cell, where each collider occurs once.
      const bucket = this.buckets[minZ * this.width + minX];
      if (bucket) for (const index of bucket) out[count++] = this.colliders[index]!;
      out.length = count;
      return count;
    }

    if (this.broadphaseStamp === 0xffffffff) {
      this.broadphaseVisited.fill(0);
      this.broadphaseStamp = 1;
    }
    const stamp = this.broadphaseStamp;
    this.broadphaseStamp += 1;

    for (let z = minZ; z <= maxZ; z++) {
      const row = z * this.width;
      for (let x = minX; x <= maxX; x++) {
        const bucket = this.buckets[row + x];
        if (!bucket) continue;
        for (const index of bucket) {
          if (this.broadphaseVisited[index] === stamp) continue;
          this.broadphaseVisited[index] = stamp;
          out[count++] = this.colliders[index]!;
        }
      }
    }
    out.length = count;
    return count;
  }

  private buildBroadphaseBuckets(): void {
    for (let index = 0; index < this.colliders.length; index++) {
      const c = this.colliders[index]!;
      const minX = toCellCoord(c.minX) - this.firstX;
      const maxX = toCellCoord(c.maxX) - this.firstX;
      const minZ = toCellCoord(c.minZ) - this.firstZ;
      const maxZ = toCellCoord(c.maxZ) - this.firstZ;
      for (let z = minZ; z <= maxZ; z++) {
        for (let x = minX; x <= maxX; x++) {
          (this.buckets[z * this.width + x] ??= []).push(index);
        }
      }
    }
  }
}

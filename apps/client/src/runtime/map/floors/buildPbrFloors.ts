import { BufferGeometry, Float32BufferAttribute, Group, Mesh } from "three";
import type { FloorMaterialLibrary, FloorTextureQuality } from "../../render/materials/FloorMaterialLibrary";
import { applyFloorShaderTweaks } from "../../render/materials/applyFloorShaderTweaks";
import { deriveSubSeed } from "../../utils/Rng";
import { sectionFloorTreatmentShader } from "../sections/sectionRetirement";
import type {
  RuntimeBlockoutSpec,
  RuntimeBlockoutZone,
  RuntimeRect,
  RuntimeTraversalSurface,
} from "../spec/types";

const INCLUDED_ZONE_TYPES = new Set([
  "spawn_plaza",
  "main_lane_segment",
  "side_hall",
  "cut",
  "connector",
]);

type FloorMaterialId =
  | "large_sandstone_blocks_01"
  | "bz04_large_sandstone_blocks_01"
  | "spice_laid_stone_01"
  | "bz04_spice_laid_stone_01"
  | "grey_tiles"
  | "cobblestone_pavement"
  | "bz04_cobblestone_pavement"
  | "cobblestone_color"
  | "bz04_cobblestone_color"
  | "red_sandstone_pavement"
  | "bz04_red_sandstone_pavement"
  | "patterned_cobblestone"
  | "bz04_patterned_cobblestone"
  | "court_limestone_flags_01"
  | "bz04_court_limestone_flags_01"
  | "sand_01";

const UV_QUARTER_TURNS: 0 | 1 | 2 | 3 = 0;
const UV_OFFSET_U = 0;
const UV_OFFSET_V = 0;
const EDGE_EPSILON_M = 1e-4;
const ELEVATION_EPSILON_M = 0.015;
// A change of paving between two districts is a built joint, and a mason lays a
// real course of dressed stone across it, not a 24 cm sliver. At the width
// below the threshold reads as construction from the approach a player actually
// walks, which is what makes a court entrance a threshold rather than the point
// where one texture stops.
const MATERIAL_THRESHOLD_WIDTH_M = 0.86;
// A laid threshold course stands slightly proud of the paving it divides; at
// 1.2 cm it read as a texture band rather than construction, so a district
// transition announced itself only by the point at which one material stopped.
// Held at 3.5 cm: enough to catch a kerb highlight and its own shadow line,
// well under a step a player would notice against the flat collision surface.
const MATERIAL_THRESHOLD_RISE_M = 0.035;
const ELEVATION_THRESHOLD_WIDTH_M = 0.12;
const ELEVATION_THRESHOLD_RISE_M = 0.002;
const ELEVATED_FASCIA_DEPTH_M = 0.18;
const ELEVATED_FASCIA_OUTSET_M = 0.002;
const ELEVATED_FASCIA_MIN_HEIGHT_M = 0.025;
const ELEVATED_FASCIA_MAX_SEGMENT_M = 1;
const STAIR_TREAD_LIFT_M = 0.003;
const STAIR_TREAD_OVERLAP_M = 0.012;

type MaterialBatch = {
  positions: number[];
  normals: number[];
  uvs: number[];
  indices: number[];
  vertexCount: number;
};

type FloorRegion = {
  zoneId: string;
  rect: RuntimeRect;
  materialId: FloorMaterialId;
  uvQuarterTurns: 0 | 1 | 2 | 3;
  uvOffsetU: number;
  uvOffsetV: number;
  surface?: RuntimeTraversalSurface;
};

type EdgeSide = "west" | "east" | "south" | "north";

type SurfaceEdge = {
  region: FloorRegion;
  side: EdgeSide;
  orientation: "vertical" | "horizontal";
  coord: number;
  start: number;
  end: number;
};

type SharedEdge = {
  a: SurfaceEdge;
  b: SurfaceEdge;
  orientation: "vertical" | "horizontal";
  coord: number;
  start: number;
  end: number;
};

type FloorPolishStats = {
  transitionBandCount: number;
  materialTransitionCount: number;
  elevationJoinCount: number;
  elevationThresholdCount: number;
  sameMaterialWeldCount: number;
  fasciaQuadCount: number;
  stairTreadCount: number;
  stairRiserCount: number;
};

type BuildPbrFloorsOptions = {
  seed: number;
  quality: FloorTextureQuality;
  manifest: FloorMaterialLibrary;
  patchSizeM: number;
  floorTopY: number;
  bz04FloorTreatments?: readonly unknown[];
};

const MATERIAL_ORDER: FloorMaterialId[] = [
  "large_sandstone_blocks_01",
  "bz04_large_sandstone_blocks_01",
  "spice_laid_stone_01",
  "bz04_spice_laid_stone_01",
  "grey_tiles",
  "cobblestone_pavement",
  "bz04_cobblestone_pavement",
  "cobblestone_color",
  "bz04_cobblestone_color",
  "red_sandstone_pavement",
  "bz04_red_sandstone_pavement",
  "patterned_cobblestone",
  "bz04_patterned_cobblestone",
  "court_limestone_flags_01",
  "bz04_court_limestone_flags_01",
  "sand_01",
];

const FLOOR_MACRO_SETTINGS: Record<
  FloorMaterialId,
  { colorAmplitude: number; roughnessAmplitude: number; frequency: number }
> = {
  "bz04_court_limestone_flags_01": {"colorAmplitude": 0.045, "roughnessAmplitude": 0.05, "frequency": 0.042},
  "bz04_red_sandstone_pavement": {"colorAmplitude": 0.045, "roughnessAmplitude": 0.05, "frequency": 0.16},
  "bz04_cobblestone_pavement": {"colorAmplitude": 0.04, "roughnessAmplitude": 0.03, "frequency": 0.04},
  "bz04_cobblestone_color": {"colorAmplitude": 0.045, "roughnessAmplitude": 0.05, "frequency": 0.075},
  "bz04_patterned_cobblestone": {"colorAmplitude": 0.045, "roughnessAmplitude": 0.05, "frequency": 0.055},
  "bz04_spice_laid_stone_01": {"colorAmplitude": 0.045, "roughnessAmplitude": 0.05, "frequency": 0.045},
  "bz04_large_sandstone_blocks_01": { colorAmplitude: 0.187, roughnessAmplitude: 0.132, frequency: 0.146 },
  // The lane paving is the largest single surface in most review cameras, so it
  // needs variation far coarser than its 2.6 m tile or it resolves into even
  // noise. At this frequency the two octaves land near 20 m and 42 m, which
  // breaks a whole street into a few large weathered regions rather than
  // dusting every stone equally.
  large_sandstone_blocks_01: {
    colorAmplitude: 0.17,
    roughnessAmplitude: 0.15,
    frequency: 0.05,
  },
  spice_laid_stone_01: {
    colorAmplitude: 0.08,
    roughnessAmplitude: 0.06,
    frequency: 0.045,
  },
  grey_tiles: {
    colorAmplitude: 0.03,
    roughnessAmplitude: 0.025,
    frequency: 0.045,
  },
  cobblestone_pavement: {
    colorAmplitude: 0.04,
    roughnessAmplitude: 0.03,
    frequency: 0.04,
  },
  // Shares medieval_blocks_05 with the Spice lane, so it earns its own read
  // from tile scale, tint and a coarser weathering field rather than from a
  // grey dust wash — which only ever desaturated it toward the sky.
  cobblestone_color: {
    colorAmplitude: 0.15,
    roughnessAmplitude: 0.13,
    frequency: 0.075,
  },
  red_sandstone_pavement: {
    colorAmplitude: 0.18,
    roughnessAmplitude: 0.16,
    frequency: 0.16,
  },
  // Court paving covers a 16 m square in one view, so its weathering has to be
  // coarser than its 4 m tile to read as regions of a floor rather than
  // per-slab noise.
  patterned_cobblestone: {
    colorAmplitude: 0.16,
    roughnessAmplitude: 0.14,
    frequency: 0.055,
  },
  // Fountain Court and the other rotation pockets are read as one large laid
  // floor, so this shares the Spice lane's dressed-block source at a much
  // bigger tile and needs its weathering field coarser again to stay regional
  // rather than per-slab.
  court_limestone_flags_01: {
    colorAmplitude: 0.15,
    roughnessAmplitude: 0.13,
    frequency: 0.042,
  },
  sand_01: {
    colorAmplitude: 0.06,
    roughnessAmplitude: 0.05,
    frequency: 0.025,
  },
};

function getBatch(map: Map<FloorMaterialId, MaterialBatch>, materialId: FloorMaterialId): MaterialBatch {
  const existing = map.get(materialId);
  if (existing) return existing;
  const next: MaterialBatch = {
    positions: [],
    normals: [],
    uvs: [],
    indices: [],
    vertexCount: 0,
  };
  map.set(materialId, next);
  return next;
}

function rotateUv(u: number, v: number, quarterTurns: 0 | 1 | 2 | 3): { u: number; v: number } {
  if (quarterTurns === 1) {
    return { u: -v, v: u };
  }
  if (quarterTurns === 2) {
    return { u: -u, v: -v };
  }
  if (quarterTurns === 3) {
    return { u: v, v: -u };
  }
  return { u, v };
}

function resolveZoneUvVariation(
  seed: number,
  zoneId: string,
): { quarterTurns: 0 | 1 | 2 | 3; offsetU: number; offsetV: number } {
  const variationSeed = deriveSubSeed(seed, `floor-uv:${zoneId}`);
  return {
    quarterTurns: (variationSeed & 3) as 0 | 1 | 2 | 3,
    offsetU: ((variationSeed >>> 2) & 1023) / 1024,
    offsetV: ((variationSeed >>> 12) & 1023) / 1024,
  };
}

function pushVertex(
  batch: MaterialBatch,
  x: number,
  y: number,
  z: number,
  u: number,
  v: number,
  normal: { x: number; y: number; z: number },
): void {
  batch.positions.push(x, y, z);
  batch.normals.push(normal.x, normal.y, normal.z);
  batch.uvs.push(u, v);
}

function sampleSurface(
  surface: RuntimeTraversalSurface | undefined,
  x: number,
  z: number,
  fallbackY: number,
): { elevationM: number; normal: { x: number; y: number; z: number } } {
  if (!surface || surface.kind === "flat") {
    return {
      elevationM: surface?.elevationM ?? fallbackY,
      normal: { x: 0, y: 1, z: 0 },
    };
  }

  const axisStart = surface.axis === "x" ? surface.rect.x : surface.rect.y;
  const axisLength = surface.axis === "x" ? surface.rect.w : surface.rect.h;
  const axisCoord = surface.axis === "x" ? x : z;
  const t = Math.max(0, Math.min(1, (axisCoord - axisStart) / Math.max(axisLength, 1e-6)));
  const slope = (surface.endElevationM - surface.startElevationM) / Math.max(axisLength, 1e-6);
  const nx = surface.axis === "x" ? -slope : 0;
  const nz = surface.axis === "y" ? -slope : 0;
  const invLength = 1 / Math.hypot(nx, 1, nz);
  return {
    elevationM: surface.startElevationM + (surface.endElevationM - surface.startElevationM) * t,
    normal: { x: nx * invLength, y: invLength, z: nz * invLength },
  };
}

function appendPatchQuad(
  batch: MaterialBatch,
  rect: RuntimeRect,
  surface: RuntimeTraversalSurface | undefined,
  fallbackY: number,
  tileSizeM: number,
  quarterTurns: 0 | 1 | 2 | 3,
  offsetU: number,
  offsetV: number,
  elevationOffsetM = 0,
): void {
  const x0 = rect.x;
  const x1 = rect.x + rect.w;
  const z0 = rect.y;
  const z1 = rect.y + rect.h;
  const invTile = 1 / tileSizeM;
  const baseIndex = batch.vertexCount;

  const sampleUv = (x: number, z: number): { u: number; v: number } => {
    const baseU = x * invTile;
    const baseV = z * invTile;
    const rotated = rotateUv(baseU, baseV, quarterTurns);
    return {
      u: rotated.u + offsetU,
      v: rotated.v + offsetV,
    };
  };

  const uv0 = sampleUv(x0, z0);
  const uv1 = sampleUv(x1, z0);
  const uv2 = sampleUv(x1, z1);
  const uv3 = sampleUv(x0, z1);

  const sample0 = sampleSurface(surface, x0, z0, fallbackY);
  const sample1 = sampleSurface(surface, x1, z0, fallbackY);
  const sample2 = sampleSurface(surface, x1, z1, fallbackY);
  const sample3 = sampleSurface(surface, x0, z1, fallbackY);
  pushVertex(batch, x0, sample0.elevationM + elevationOffsetM, z0, uv0.u, uv0.v, sample0.normal);
  pushVertex(batch, x1, sample1.elevationM + elevationOffsetM, z0, uv1.u, uv1.v, sample1.normal);
  pushVertex(batch, x1, sample2.elevationM + elevationOffsetM, z1, uv2.u, uv2.v, sample2.normal);
  pushVertex(batch, x0, sample3.elevationM + elevationOffsetM, z1, uv3.u, uv3.v, sample3.normal);

  batch.indices.push(
    baseIndex,
    baseIndex + 2,
    baseIndex + 1,
    baseIndex,
    baseIndex + 3,
    baseIndex + 2,
  );

  batch.vertexCount += 4;
}

function appendFlatPatchQuad(
  batch: MaterialBatch,
  rect: RuntimeRect,
  elevationM: number,
  tileSizeM: number,
): void {
  const x0 = rect.x;
  const x1 = rect.x + rect.w;
  const z0 = rect.y;
  const z1 = rect.y + rect.h;
  const invTile = 1 / tileSizeM;
  const baseIndex = batch.vertexCount;

  pushVertex(batch, x0, elevationM, z0, x0 * invTile, z0 * invTile, { x: 0, y: 1, z: 0 });
  pushVertex(batch, x1, elevationM, z0, x1 * invTile, z0 * invTile, { x: 0, y: 1, z: 0 });
  pushVertex(batch, x1, elevationM, z1, x1 * invTile, z1 * invTile, { x: 0, y: 1, z: 0 });
  pushVertex(batch, x0, elevationM, z1, x0 * invTile, z1 * invTile, { x: 0, y: 1, z: 0 });
  batch.indices.push(
    baseIndex,
    baseIndex + 2,
    baseIndex + 1,
    baseIndex,
    baseIndex + 3,
    baseIndex + 2,
  );
  batch.vertexCount += 4;
}

function appendStairRiserQuad(
  batch: MaterialBatch,
  surface: Extract<RuntimeTraversalSurface, { kind: "ramp" }>,
  axisCoord: number,
  bottomY: number,
  topY: number,
  normalSign: -1 | 1,
  tileSizeM: number,
): void {
  if (topY - bottomY <= EDGE_EPSILON_M) return;
  const baseIndex = batch.vertexCount;
  // Register the riser with its own tread paving row, independently of elevation.
  const stepRun = (surface.axis === "x" ? surface.rect.w : surface.rect.h) / (surface.stepCount ?? 10);
  const centerV = (axisCoord - normalSign * stepRun * 0.5) / tileSizeM;
  const halfHeightV = (topY - bottomY) / (2 * tileSizeM);
  const bottomV = centerV - halfHeightV;
  const topV = centerV + halfHeightV;
  if (surface.axis === "y") {
    const x0 = surface.rect.x;
    const x1 = surface.rect.x + surface.rect.w;
    const normal = { x: 0, y: 0, z: normalSign };
    pushVertex(batch, x0, bottomY, axisCoord, x0 / tileSizeM, bottomV, normal);
    pushVertex(batch, x1, bottomY, axisCoord, x1 / tileSizeM, bottomV, normal);
    pushVertex(batch, x1, topY, axisCoord, x1 / tileSizeM, topV, normal);
    pushVertex(batch, x0, topY, axisCoord, x0 / tileSizeM, topV, normal);
    if (normalSign > 0) {
      batch.indices.push(baseIndex, baseIndex + 1, baseIndex + 2, baseIndex, baseIndex + 2, baseIndex + 3);
    } else {
      batch.indices.push(baseIndex, baseIndex + 2, baseIndex + 1, baseIndex, baseIndex + 3, baseIndex + 2);
    }
  } else {
    const z0 = surface.rect.y;
    const z1 = surface.rect.y + surface.rect.h;
    const normal = { x: normalSign, y: 0, z: 0 };
    pushVertex(batch, axisCoord, bottomY, z0, z0 / tileSizeM, bottomV, normal);
    pushVertex(batch, axisCoord, bottomY, z1, z1 / tileSizeM, bottomV, normal);
    pushVertex(batch, axisCoord, topY, z1, z1 / tileSizeM, topV, normal);
    pushVertex(batch, axisCoord, topY, z0, z0 / tileSizeM, topV, normal);
    if (normalSign < 0) {
      batch.indices.push(baseIndex, baseIndex + 1, baseIndex + 2, baseIndex, baseIndex + 2, baseIndex + 3);
    } else {
      batch.indices.push(baseIndex, baseIndex + 2, baseIndex + 1, baseIndex, baseIndex + 3, baseIndex + 2);
    }
  }
  batch.vertexCount += 4;
}

function appendPbrStairs(
  regions: readonly FloorRegion[],
  batches: Map<FloorMaterialId, MaterialBatch>,
  opts: BuildPbrFloorsOptions,
  stats: FloorPolishStats,
): void {
  for (const region of regions) {
    const surface = region.surface;
    if (!surface || surface.kind !== "ramp" || surface.visualStyle !== "stairs") continue;
    const stepCount = surface.stepCount ?? 10;
    const axisStart = surface.axis === "x" ? surface.rect.x : surface.rect.y;
    const axisLength = surface.axis === "x" ? surface.rect.w : surface.rect.h;
    const stepLength = axisLength / stepCount;
    const elevationDelta = surface.endElevationM - surface.startElevationM;
    const batch = getBatch(batches, region.materialId);
    const tileSizeM = opts.manifest.getTileSizeM(region.materialId);

    for (let stepIndex = 0; stepIndex < stepCount; stepIndex += 1) {
      const t0 = stepIndex / stepCount;
      const t1 = (stepIndex + 1) / stepCount;
      const elevation0 = surface.startElevationM + elevationDelta * t0;
      const elevation1 = surface.startElevationM + elevationDelta * t1;
      const topY = Math.max(elevation0, elevation1) + STAIR_TREAD_LIFT_M;
      const bottomY = Math.min(elevation0, elevation1);
      const rawStart = axisStart + stepLength * stepIndex;
      const rawEnd = rawStart + stepLength;
      const visualStart = Math.max(axisStart, rawStart - (stepIndex > 0 ? STAIR_TREAD_OVERLAP_M : 0));
      const visualEnd = Math.min(axisStart + axisLength, rawEnd + (stepIndex < stepCount - 1 ? STAIR_TREAD_OVERLAP_M : 0));
      const treadRect = surface.axis === "x"
        ? { x: visualStart, y: surface.rect.y, w: visualEnd - visualStart, h: surface.rect.h }
        : { x: surface.rect.x, y: visualStart, w: surface.rect.w, h: visualEnd - visualStart };
      appendFlatPatchQuad(batch, treadRect, topY, tileSizeM);

      const descendsAlongAxis = elevationDelta < 0;
      const riserCoord = descendsAlongAxis ? rawEnd : rawStart;
      appendStairRiserQuad(
        batch,
        surface,
        riserCoord,
        bottomY,
        topY,
        descendsAlongAxis ? 1 : -1,
        tileSizeM,
      );
      stats.stairTreadCount += 1;
      stats.stairRiserCount += 1;
    }
  }
}

function isFloorMaterialId(value: string | undefined): value is FloorMaterialId {
  return typeof value === "string" && MATERIAL_ORDER.includes(value as FloorMaterialId);
}

function resolveZoneMaterialId(zone: RuntimeBlockoutZone): FloorMaterialId {
  if (isFloorMaterialId(zone.floorMaterialId)) return zone.floorMaterialId;
  throw new Error(
    `[buildPbrFloors] v3 walkable zone '${zone.id}' has unresolved floor material '${zone.floorMaterialId ?? "missing"}'`,
  );
}

function resolveZoneSurface(
  zone: RuntimeBlockoutZone,
  surfacesById: ReadonlyMap<string, RuntimeTraversalSurface>,
): RuntimeTraversalSurface {
  const surface = zone.surfaceId ? surfacesById.get(zone.surfaceId) : undefined;
  if (!surface) {
    throw new Error(
      `[buildPbrFloors] v3 walkable zone '${zone.id}' has unresolved traversal surface '${zone.surfaceId ?? "missing"}'`,
    );
  }
  if (surface.zoneId !== zone.id) {
    throw new Error(
      `[buildPbrFloors] v3 zone '${zone.id}' references surface '${surface.id}' owned by '${surface.zoneId}'`,
    );
  }
  return surface;
}

function intersectRect(a: RuntimeRect, b: RuntimeRect): RuntimeRect | null {
  const minX = Math.max(a.x, b.x);
  const maxX = Math.min(a.x + a.w, b.x + b.w);
  const minZ = Math.max(a.y, b.y);
  const maxZ = Math.min(a.y + a.h, b.y + b.h);
  const width = maxX - minX;
  const height = maxZ - minZ;
  if (width <= 1e-6 || height <= 1e-6) return null;
  return {
    x: minX,
    y: minZ,
    w: width,
    h: height,
  };
}

function finalizeGeometry(batch: MaterialBatch): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(batch.positions, 3));
  geometry.setAttribute("normal", new Float32BufferAttribute(batch.normals, 3));

  const uv = new Float32BufferAttribute(batch.uvs, 2);
  geometry.setAttribute("uv", uv);
  geometry.setAttribute("uv2", new Float32BufferAttribute([...batch.uvs], 2));

  geometry.setIndex(batch.indices);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

function subtractRect(rect: RuntimeRect, cutter: RuntimeRect): RuntimeRect[] {
  const overlap = intersectRect(rect, cutter);
  if (!overlap) return [rect];
  const pieces: RuntimeRect[] = [];
  const rectMaxX = rect.x + rect.w;
  const rectMaxZ = rect.y + rect.h;
  const overlapMaxX = overlap.x + overlap.w;
  const overlapMaxZ = overlap.y + overlap.h;
  if (overlap.x > rect.x) {
    pieces.push({ x: rect.x, y: rect.y, w: overlap.x - rect.x, h: rect.h });
  }
  if (overlapMaxX < rectMaxX) {
    pieces.push({ x: overlapMaxX, y: rect.y, w: rectMaxX - overlapMaxX, h: rect.h });
  }
  if (overlap.y > rect.y) {
    pieces.push({ x: overlap.x, y: rect.y, w: overlap.w, h: overlap.y - rect.y });
  }
  if (overlapMaxZ < rectMaxZ) {
    pieces.push({ x: overlap.x, y: overlapMaxZ, w: overlap.w, h: rectMaxZ - overlapMaxZ });
  }
  return pieces;
}

function regionEdges(region: FloorRegion): SurfaceEdge[] {
  const { rect } = region;
  return [
    {
      region,
      side: "west",
      orientation: "vertical",
      coord: rect.x,
      start: rect.y,
      end: rect.y + rect.h,
    },
    {
      region,
      side: "east",
      orientation: "vertical",
      coord: rect.x + rect.w,
      start: rect.y,
      end: rect.y + rect.h,
    },
    {
      region,
      side: "south",
      orientation: "horizontal",
      coord: rect.y,
      start: rect.x,
      end: rect.x + rect.w,
    },
    {
      region,
      side: "north",
      orientation: "horizontal",
      coord: rect.y + rect.h,
      start: rect.x,
      end: rect.x + rect.w,
    },
  ];
}

function areOppositeSides(a: EdgeSide, b: EdgeSide): boolean {
  return (a === "west" && b === "east")
    || (a === "east" && b === "west")
    || (a === "south" && b === "north")
    || (a === "north" && b === "south");
}

function sharedEdgeBetween(a: FloorRegion, b: FloorRegion): SharedEdge | null {
  for (const edgeA of regionEdges(a)) {
    for (const edgeB of regionEdges(b)) {
      if (edgeA.orientation !== edgeB.orientation) continue;
      if (!areOppositeSides(edgeA.side, edgeB.side)) continue;
      if (Math.abs(edgeA.coord - edgeB.coord) > EDGE_EPSILON_M) continue;
      const start = Math.max(edgeA.start, edgeB.start);
      const end = Math.min(edgeA.end, edgeB.end);
      if (end - start <= EDGE_EPSILON_M) continue;
      return {
        a: edgeA,
        b: edgeB,
        orientation: edgeA.orientation,
        coord: (edgeA.coord + edgeB.coord) * 0.5,
        start,
        end,
      };
    }
  }
  return null;
}

function pointOnEdge(edge: SurfaceEdge, along: number): { x: number; z: number } {
  return edge.orientation === "vertical"
    ? { x: edge.coord, z: along }
    : { x: along, z: edge.coord };
}

function sampleRegionElevation(region: FloorRegion, x: number, z: number, fallbackY: number): number {
  return sampleSurface(region.surface, x, z, fallbackY).elevationM;
}

function sharedEdgeHasMatchingElevation(shared: SharedEdge, fallbackY: number): boolean {
  for (const along of [shared.start, shared.end, (shared.start + shared.end) * 0.5]) {
    const pointA = pointOnEdge(shared.a, along);
    const pointB = pointOnEdge(shared.b, along);
    const elevationA = sampleRegionElevation(shared.a.region, pointA.x, pointA.z, fallbackY);
    const elevationB = sampleRegionElevation(shared.b.region, pointB.x, pointB.z, fallbackY);
    if (Math.abs(elevationA - elevationB) > ELEVATION_EPSILON_M) return false;
  }
  return true;
}

function isElevatedRegion(region: FloorRegion, fallbackY: number): boolean {
  const { rect } = region;
  const elevations = [
    sampleRegionElevation(region, rect.x, rect.y, fallbackY),
    sampleRegionElevation(region, rect.x + rect.w, rect.y, fallbackY),
    sampleRegionElevation(region, rect.x + rect.w, rect.y + rect.h, fallbackY),
    sampleRegionElevation(region, rect.x, rect.y + rect.h, fallbackY),
  ];
  return Math.max(...elevations) > fallbackY + ELEVATED_FASCIA_MIN_HEIGHT_M;
}

function isElevationJoin(shared: SharedEdge, fallbackY: number): boolean {
  return shared.a.region.surface?.kind === "ramp"
    || shared.b.region.surface?.kind === "ramp"
    || isElevatedRegion(shared.a.region, fallbackY)
    || isElevatedRegion(shared.b.region, fallbackY);
}

function thresholdRectForEdgeSide(shared: SharedEdge, side: EdgeSide, halfWidthM: number): RuntimeRect {
  if (shared.orientation === "vertical") {
    return {
      x: side === "east" ? shared.coord - halfWidthM : shared.coord,
      y: shared.start,
      w: halfWidthM,
      h: shared.end - shared.start,
    };
  }
  return {
    x: shared.start,
    y: side === "north" ? shared.coord - halfWidthM : shared.coord,
    w: shared.end - shared.start,
    h: halfWidthM,
  };
}

function resolveThresholdMaterialId(_a: FloorMaterialId, _b: FloorMaterialId): FloorMaterialId {
  // A material change is an architectural joint, not a half-width extension
  // of either paving field. One world-scaled flagstone course gives every
  // court, lane and ramp transition the same readable construction language.
  return "large_sandstone_blocks_01";
}

function appendTransitionBands(
  regions: readonly FloorRegion[],
  batches: Map<FloorMaterialId, MaterialBatch>,
  opts: BuildPbrFloorsOptions,
  stats: FloorPolishStats,
): void {
  for (let aIndex = 0; aIndex < regions.length; aIndex += 1) {
    const a = regions[aIndex]!;
    for (let bIndex = aIndex + 1; bIndex < regions.length; bIndex += 1) {
      const b = regions[bIndex]!;
      const shared = sharedEdgeBetween(a, b);
      if (!shared || !sharedEdgeHasMatchingElevation(shared, opts.floorTopY)) continue;

      // BZ-04 paving meets its retained neighbour flush at the exact shared edge.
      if (a.materialId.startsWith("bz04_") || b.materialId.startsWith("bz04_")) continue;
      const materialChanges = a.materialId !== b.materialId;
      const elevationChanges = isElevationJoin(shared, opts.floorTopY);
      if (!materialChanges && !elevationChanges) continue;
      if (elevationChanges) stats.elevationJoinCount += 1;

      if (!materialChanges) {
        stats.sameMaterialWeldCount += 1;
        if (elevationChanges) {
          // The surfaces remain analytically welded, while one narrow, nearly
          // flush grey-stone threshold makes the terrace/ramp construction
          // intentional. This replaces the former pale same-material overlay.
          const thresholdMaterialId: FloorMaterialId = "grey_tiles";
          const batch = getBatch(batches, thresholdMaterialId);
          const tileSizeM = opts.manifest.getTileSizeM(thresholdMaterialId);
          for (const edge of [shared.a, shared.b]) {
            appendPatchQuad(
              batch,
              thresholdRectForEdgeSide(shared, edge.side, ELEVATION_THRESHOLD_WIDTH_M * 0.5),
              edge.region.surface,
              opts.floorTopY,
              tileSizeM,
              UV_QUARTER_TURNS,
              UV_OFFSET_U,
              UV_OFFSET_V,
              ELEVATION_THRESHOLD_RISE_M,
            );
          }
          stats.transitionBandCount += 1;
          stats.elevationThresholdCount += 1;
        }
        continue;
      }

      const widthM = MATERIAL_THRESHOLD_WIDTH_M;
      const riseM = MATERIAL_THRESHOLD_RISE_M;
      const materialId = resolveThresholdMaterialId(a.materialId, b.materialId);
      const batch = getBatch(batches, materialId);
      const tileSizeM = opts.manifest.getTileSizeM(materialId);

      for (const edge of [shared.a, shared.b]) {
        appendPatchQuad(
          batch,
          thresholdRectForEdgeSide(shared, edge.side, widthM * 0.5),
          edge.region.surface,
          opts.floorTopY,
          tileSizeM,
          UV_QUARTER_TURNS,
          UV_OFFSET_U,
          UV_OFFSET_V,
          riseM,
        );
      }

      stats.transitionBandCount += 1;
      if (materialChanges) stats.materialTransitionCount += 1;
    }
  }
}

function subtractIntervals(
  interval: { start: number; end: number },
  cutters: readonly { start: number; end: number }[],
): Array<{ start: number; end: number }> {
  return cutters.reduce<Array<{ start: number; end: number }>>(
    (parts, cutter) => parts.flatMap((part) => {
      const start = Math.max(part.start, cutter.start);
      const end = Math.min(part.end, cutter.end);
      if (end - start <= EDGE_EPSILON_M) return [part];
      const next: Array<{ start: number; end: number }> = [];
      if (start - part.start > EDGE_EPSILON_M) next.push({ start: part.start, end: start });
      if (part.end - end > EDGE_EPSILON_M) next.push({ start: end, end: part.end });
      return next;
    }),
    [interval],
  );
}

function appendFasciaQuad(
  batch: MaterialBatch,
  edge: SurfaceEdge,
  start: number,
  end: number,
  fallbackY: number,
  tileSizeM: number,
): boolean {
  const forward = edge.side === "west" || edge.side === "north";
  const along0 = forward ? start : end;
  const along1 = forward ? end : start;
  const point0 = pointOnEdge(edge, along0);
  const point1 = pointOnEdge(edge, along1);
  const outwardX = edge.side === "west" ? -1 : edge.side === "east" ? 1 : 0;
  const outwardZ = edge.side === "south" ? -1 : edge.side === "north" ? 1 : 0;
  point0.x += outwardX * ELEVATED_FASCIA_OUTSET_M;
  point0.z += outwardZ * ELEVATED_FASCIA_OUTSET_M;
  point1.x += outwardX * ELEVATED_FASCIA_OUTSET_M;
  point1.z += outwardZ * ELEVATED_FASCIA_OUTSET_M;

  const top0 = sampleRegionElevation(edge.region, point0.x, point0.z, fallbackY);
  const top1 = sampleRegionElevation(edge.region, point1.x, point1.z, fallbackY);
  if (Math.max(top0, top1) <= fallbackY + ELEVATED_FASCIA_MIN_HEIGHT_M) return false;
  const bottom0 = Math.max(fallbackY - 0.01, top0 - ELEVATED_FASCIA_DEPTH_M);
  const bottom1 = Math.max(fallbackY - 0.01, top1 - ELEVATED_FASCIA_DEPTH_M);
  const normal = { x: outwardX, y: 0, z: outwardZ };
  const baseIndex = batch.vertexCount;
  const u0 = along0 / tileSizeM;
  const u1 = along1 / tileSizeM;

  pushVertex(batch, point0.x, bottom0, point0.z, u0, bottom0 / tileSizeM, normal);
  pushVertex(batch, point1.x, bottom1, point1.z, u1, bottom1 / tileSizeM, normal);
  pushVertex(batch, point1.x, top1, point1.z, u1, top1 / tileSizeM, normal);
  pushVertex(batch, point0.x, top0, point0.z, u0, top0 / tileSizeM, normal);
  batch.indices.push(
    baseIndex,
    baseIndex + 1,
    baseIndex + 2,
    baseIndex,
    baseIndex + 2,
    baseIndex + 3,
  );
  batch.vertexCount += 4;
  return true;
}

function appendElevatedFascias(
  regions: readonly FloorRegion[],
  fasciaBatches: Map<FloorMaterialId, MaterialBatch>,
  opts: BuildPbrFloorsOptions,
  stats: FloorPolishStats,
): void {
  const allEdges = regions.flatMap(regionEdges);
  for (const edge of allEdges) {
    if (!isElevatedRegion(edge.region, opts.floorTopY)) continue;
    const connectedIntervals: Array<{ start: number; end: number }> = [];
    for (const other of allEdges) {
      if (other.region === edge.region) continue;
      if (other.orientation !== edge.orientation || !areOppositeSides(edge.side, other.side)) continue;
      if (Math.abs(edge.coord - other.coord) > EDGE_EPSILON_M) continue;
      const start = Math.max(edge.start, other.start);
      const end = Math.min(edge.end, other.end);
      if (end - start <= EDGE_EPSILON_M) continue;
      const shared: SharedEdge = {
        a: edge,
        b: other,
        orientation: edge.orientation,
        coord: edge.coord,
        start,
        end,
      };
      if (sharedEdgeHasMatchingElevation(shared, opts.floorTopY)) {
        connectedIntervals.push({ start, end });
      }
    }

    const exposedIntervals = subtractIntervals(
      { start: edge.start, end: edge.end },
      connectedIntervals,
    );
    const tileSizeM = opts.manifest.getTileSizeM(edge.region.materialId);
    const batch = getBatch(fasciaBatches, edge.region.materialId);
    for (const exposed of exposedIntervals) {
      const segmentCount = Math.max(
        1,
        Math.ceil((exposed.end - exposed.start) / ELEVATED_FASCIA_MAX_SEGMENT_M),
      );
      for (let segmentIndex = 0; segmentIndex < segmentCount; segmentIndex += 1) {
        const start = exposed.start
          + ((exposed.end - exposed.start) * segmentIndex) / segmentCount;
        const end = exposed.start
          + ((exposed.end - exposed.start) * (segmentIndex + 1)) / segmentCount;
        if (appendFasciaQuad(batch, edge, start, end, opts.floorTopY, tileSizeM)) {
          stats.fasciaQuadCount += 1;
        }
      }
    }
  }
}

// Pick the actual slabs in the installed quiet-flags photograph. Vary the
// mineral tone per slab, across repeats, with worn irregular transitions at
// the joints. Use the same finish wherever these particular flags are laid.
const LIMESTONE_FLAGS = /* glsl */ `
#ifdef USE_MAP
{
  vec2 tile = floor(vMapUv);
  vec2 st = fract(vMapUv);
  float t = 1. - st.y;
  float u = st.x;
  vec4 rows = step(vec4(.174,.45,.625,.78), vec4(t));
  float row = dot(rows, vec4(1.));
  vec3 joints = row < .5 ? vec3(.173,.563,1.)
              : row < 1.5 ? vec3(.38,.85,1.)
              : row < 2.5 ? vec3(.45,.64,1.)
              : row < 3.5 ? vec3(.362,.718,.978) : vec3(.185,.621,1.);
  float column = dot(step(joints, vec3(u)), vec3(1.));
  if (row == 3. && column == 3.) { column = 0.; tile.x += 1.; }
  float mineral = floorHash12(tile * 8. + vec2(column, row)) - .5;
  vec3 dist = abs(joints - u);
  float margin = min(dist.x, min(dist.y, dist.z));
  vec4 bed = abs(vec4(.174,.45,.625,.78) - t);
  margin = min(margin, min(min(bed.x, bed.y), min(bed.z, bed.w)));
  // The shallow worn lip follows the real block boundary. Its width
  // varies per stone and fades to the underlying photo at long range.
  float joint = min(margin, min(min(st.x, 1. - st.x), min(st.y, 1. - st.y)));
  float wear = smoothstep(.002, .028 + .017 * mineral, joint);
  float ridge = smoothstep(.003, .011, joint) * (1. - wear);
  float nearStone = 1. - smoothstep(.004, .021, max(fwidth(vMapUv.x), fwidth(vMapUv.y)));
  diffuseColor.rgb *= 1. + nearStone * (ridge * .225 - (1. - wear) * .135);
  diffuseColor.rgb *= 1. + mineral * vec3(.399,.365,.29) * wear
    + vec3(-.027, .018, .097) + floorMacroCentered * .19;
  roughnessFactor = clamp(roughnessFactor + mineral * .22 + .072 * (1. - wear), .66, 1.);
}
#endif
`;

function createFloorMaterial(
  materialId: FloorMaterialId,
  opts: BuildPbrFloorsOptions,
  namePrefix: string,
) {
  const material = opts.manifest.createStandardMaterial(materialId, opts.quality);
  material.name = `${namePrefix}-${materialId}-${opts.quality}`;
  const albedoBoost =
    typeof material.userData.floorAlbedoBoost === "number" && Number.isFinite(material.userData.floorAlbedoBoost)
      ? material.userData.floorAlbedoBoost
      : 1;
  const albedoGamma =
    typeof material.userData.floorAlbedoGamma === "number" && Number.isFinite(material.userData.floorAlbedoGamma)
      ? material.userData.floorAlbedoGamma
      : 1;
  const dustStrength =
    typeof material.userData.floorDustStrength === "number" && Number.isFinite(material.userData.floorDustStrength)
      ? material.userData.floorDustStrength
      : 0;
  const macro = FLOOR_MACRO_SETTINGS[materialId];
  applyFloorShaderTweaks(material, {
    albedoBoost,
    albedoGamma,
    dustStrength,
    macroColorAmplitude: macro.colorAmplitude,
    macroRoughnessAmplitude: macro.roughnessAmplitude,
    macroFrequency: macro.frequency,
    macroSeed: deriveSubSeed(opts.seed, `floor-macro:${materialId}`),
  });
  const district = namePrefix === "floor" ? (opts.bz04FloorTreatments ?? [])
    .map(value => sectionFloorTreatmentShader(value, materialId)).join("\n") : "";
  const treatment = namePrefix === "floor" && materialId === "bz04_court_limestone_flags_01"
    ? district + LIMESTONE_FLAGS : district;
  if (treatment.trim()) {
    const previous = material.onBeforeCompile;
    material.onBeforeCompile = (shader, renderer) => {
      previous.call(material, shader, renderer);
      shader.fragmentShader = shader.fragmentShader.replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>\n${treatment}`);
    };
    const cacheKey = material.customProgramCacheKey.bind(material);
    material.customProgramCacheKey = () => cacheKey()+treatment;
  } else if (materialId === "bz04_large_sandstone_blocks_01") {
    // BZ-04 courtyard floorTreatment. These exact receivers have no decal mesh
    // and no height change. Door approaches and open connectors remain clean.
    const previous = material.onBeforeCompile;
    material.onBeforeCompile = (shader, renderer) => {
      previous.call(material, shader, renderer);
      shader.fragmentShader = shader.fragmentShader.replace("#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
vec2 bz = vFloorWorldPos.xz;
if (bz.x >= 17.0 && bz.x <= 39.0 && bz.y >= 78.0 && bz.y <= 92.0) {
  if (bz.x >= 25.0 && bz.x <= 31.0) roughnessFactor = max(0.04, roughnessFactor - 0.025);
  float edgeDistance = 100.0;
  if (bz.y >= 81.0) edgeDistance = min(bz.x - 17.0, 39.0 - bz.x);
  edgeDistance = min(edgeDistance, 92.0 - bz.y);
  if (bz.x <= 21.0 || bz.x >= 34.0) edgeDistance = min(edgeDistance, bz.y - 78.0);
  bool doorService = (bz.x >= 22.55000 && bz.x <= 23.65000 && bz.y >= 91.20000 && bz.y <= 92.00000) || (bz.x >= 26.97500 && bz.x <= 28.32500 && bz.y >= 91.20000 && bz.y <= 92.00000) || (bz.x >= 36.90000 && bz.x <= 38.10000 && bz.y >= 91.20000 && bz.y <= 92.00000) || (bz.y >= 82.75000 && bz.y <= 84.25000 && bz.x >= 38.20000 && bz.x <= 39.00000) || (bz.y >= 86.92500 && bz.y <= 88.07500 && bz.x >= 38.20000 && bz.x <= 39.00000) || (bz.y >= 82.95000 && bz.y <= 84.25000 && bz.x >= 17.00000 && bz.x <= 17.80000);
  float edgeDust = doorService ? 0.0 : 0.06 * (1.0 - smoothstep(0.12, 0.18, edgeDistance));
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.60,0.56,0.50), edgeDust);
}
`);
    };
    const cacheKey = material.customProgramCacheKey.bind(material);
    material.customProgramCacheKey = () => cacheKey()+":bz04-b-floor-v1";
  }
  return material;
}

export function buildPbrFloors(spec: RuntimeBlockoutSpec, opts: BuildPbrFloorsOptions): Group {
  const root = new Group();
  root.name = "map-pbr-floors";

  const batches = new Map<FloorMaterialId, MaterialBatch>();
  const fasciaBatches = new Map<FloorMaterialId, MaterialBatch>();
  const patchSizeM = Math.max(0.25, opts.patchSizeM);
  const gridOriginX = spec.playable_boundary.x;
  const gridOriginZ = spec.playable_boundary.y;
  const surfacesById = new Map((spec.traversalSurfaces ?? []).map((surface) => [surface.id, surface]));
  const occupiedFloorRects: RuntimeRect[] = [];
  const regions: FloorRegion[] = [];
  const polishStats: FloorPolishStats = {
    transitionBandCount: 0,
    materialTransitionCount: 0,
    elevationJoinCount: 0,
    elevationThresholdCount: 0,
    sameMaterialWeldCount: 0,
    fasciaQuadCount: 0,
    stairTreadCount: 0,
    stairRiserCount: 0,
  };

  for (const zone of spec.zones) {
    if (!INCLUDED_ZONE_TYPES.has(zone.type)) continue;

    const materialId = resolveZoneMaterialId(zone);
    const tileSizeM = opts.manifest.getTileSizeM(materialId);
    const batch = getBatch(batches, materialId);
    const zoneFloorRects = occupiedFloorRects.reduce<RuntimeRect[]>(
      (parts, occupied) => parts.flatMap((part) => subtractRect(part, occupied)),
      [zone.rect],
    );
    occupiedFloorRects.push(zone.rect);
    const surface = resolveZoneSurface(zone, surfacesById);
    const uvVariation = resolveZoneUvVariation(opts.seed, zone.id);
    regions.push({
      zoneId: zone.id,
      rect: zone.rect,
      materialId,
      uvQuarterTurns: uvVariation.quarterTurns,
      uvOffsetU: uvVariation.offsetU,
      uvOffsetV: uvVariation.offsetV,
      surface,
    });
    for (const rect of zoneFloorRects) {
      const cellXStart = Math.floor((rect.x - gridOriginX) / patchSizeM);
      const cellXEnd = Math.ceil((rect.x + rect.w - gridOriginX) / patchSizeM) - 1;
      const cellZStart = Math.floor((rect.y - gridOriginZ) / patchSizeM);
      const cellZEnd = Math.ceil((rect.y + rect.h - gridOriginZ) / patchSizeM) - 1;

      for (let cellZ = cellZStart; cellZ <= cellZEnd; cellZ += 1) {
        for (let cellX = cellXStart; cellX <= cellXEnd; cellX += 1) {
          const cellRect: RuntimeRect = {
            x: gridOriginX + cellX * patchSizeM,
            y: gridOriginZ + cellZ * patchSizeM,
            w: patchSizeM,
            h: patchSizeM,
          };
          const patchRect = intersectRect(rect, cellRect);
          if (!patchRect) continue;

          appendPatchQuad(
            batch,
            patchRect,
            surface,
            opts.floorTopY,
            tileSizeM,
            uvVariation.quarterTurns,
            uvVariation.offsetU,
            uvVariation.offsetV,
          );
        }
      }
    }
  }

  appendTransitionBands(regions, batches, opts, polishStats);
  appendPbrStairs(regions, batches, opts, polishStats);
  appendElevatedFascias(regions, fasciaBatches, opts, polishStats);
  root.userData.floorPolish = Object.freeze({ formatVersion: spec.formatVersion, ...polishStats });

  for (const materialId of MATERIAL_ORDER) {
    const batch = batches.get(materialId);
    if (!batch || batch.vertexCount === 0) continue;

    const geometry = finalizeGeometry(batch);
    const material = createFloorMaterial(materialId, opts, "floor");

    const mesh = new Mesh(geometry, material);
    mesh.name = `floor-${materialId}`;
    mesh.receiveShadow = true;
    root.add(mesh);
  }

  for (const materialId of MATERIAL_ORDER) {
    const batch = fasciaBatches.get(materialId);
    if (!batch || batch.vertexCount === 0) continue;
    const geometry = finalizeGeometry(batch);
    const material = createFloorMaterial(materialId, opts, "floor-edge-fascia");
    const mesh = new Mesh(geometry, material);
    mesh.name = `floor-edge-fascia-${materialId}`;
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    root.add(mesh);
  }

  return root;
}

import { BufferGeometry, Float32BufferAttribute, Mesh } from "three";
import type { FloorMaterialLibrary, FloorTextureQuality } from "../../render/materials/FloorMaterialLibrary";
import { DeterministicRng, hashString32 } from "../../utils/Rng";
import type { RuntimeAnchorsSpec } from "../spec/types";
import { designToWorldVec3 } from "./coordinateTransforms";

// Sample individual slab interiors from the installed flagstone maps. The
// original rectangular mortar lines would cut across the radial joints.
const STONE_PATCHES = [
  [0.18, 0.02, 0.55, 0.14], [0.60, 0.02, 0.98, 0.14],
  [0.02, 0.21, 0.35, 0.42], [0.41, 0.21, 0.80, 0.42],
  [0.02, 0.48, 0.42, 0.59], [0.38, 0.65, 0.69, 0.75],
  [0.22, 0.81, 0.59, 0.97], [0.65, 0.81, 0.98, 0.97],
] as const;

type Tint = readonly [number, number, number];
type Point = readonly [number, number];
const limestone: Tint = [1.45, 1.51, 1.56];
const cream: Tint = [1.98, 2.14, 2.41];
const amber: Tint = [1.44, 0.93, 0.60];
const peacock: Tint = [0.19, 0.89, 1.99];
const lapis: Tint = [0.18, 0.46, 1.38];
const block: Point[] = [[0, 0], [1, 0], [2, 0], [2, 1], [1, 1], [0, 1]];
const half: Point[] = [[0, 0], [1, 0], [1, 1], [0, 1]];
const long: Point[] = [[0, 0], [1, 0], [2, 0], [3, 0], [3, 1], [2, 1], [1, 1], [0, 1]];

function stonework(seed: string, radius = 0) {
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const rng = new DeterministicRng(hashString32(seed));

  // Each piece has a central face, a worn chamfer and a darker shared joint.
  function piece(shape: Point[], tint: Tint, step: number, depth: number, project: (u: number, v: number) => Point) {
    const [left, top, right, bottom] = STONE_PATCHES[rng.int(0, STONE_PATCHES.length)]!;
    const reverse = rng.next() < 0.5;
    const light = rng.range(0.8, 1.2);
    const warmth = rng.range(-0.08, 0.08);
    const height = rng.range(0.008, 0.0095);
    const bevel = rng.range(0.008, 0.014);
    const span = shape === long ? 3 : shape === block ? 2 : Math.max(1, ...shape.map(p => p[0]));
    const centerU = shape.reduce((sum, [u]) => sum + u, 0) / shape.length;
    const centerV = shape.reduce((sum, [, v]) => sum + v, 0) / shape.length;

    function vertex(u: number, v: number, joint = false) {
      const [x, z] = project(u, v);
      positions.push(x, joint ? 0.007 : height, z);
      uvs.push(left + (right - left) * (reverse ? 1 - u / span : u / span),
        1 - top - (bottom - top) * (reverse ? 1 - v : v));

      // Splash reaches a little farther under the four streams. The fourth
      // channel carries a roughness multiplier on this fully opaque surface.
      const distance = Math.hypot(x, z) - radius;
      let wet = 0;
      if (radius > 0 && distance < 0.61) {
        const angle = Math.atan2(z, x);
        const reach = 0.35 + 0.17 * Math.cos(4 * angle) + 0.085 * Math.sin(17 * angle);
        wet = Math.max(0, Math.min(1, 1 - distance / reach));
      }
      // Foot traffic polishes the limestone faces. Mortar stays porous
      // where it meets the wet stone, and the blue inlay keeps its glaze.
      const inlay = tint === lapis || tint === peacock;
      const finish = joint ? 1.12 : inlay ? 0.54 : 0.83 + warmth;
      const value = light * (joint ? 0.47 : 1) * (1 - 0.46 * wet);
      colors.push((tint[0] + warmth) * value, tint[1] * value, (tint[2] - warmth) * value,
        finish * (1 - (joint ? 0.23 : 0.61) * wet));
    }

    const center = positions.length / 3;
    vertex(centerU, centerV);
    // Keep the bevel parallel to each sloping edge of the inlay pieces.
    const isSlab = shape === block || shape === half || shape === long || shape.length === 8;
    const insetU = isSlab ? 2 * bevel / (span * step) : bevel / 0.1;
    const insetV = isSlab ? 2 * bevel / depth : insetU;
    for (const [u, v] of shape) {
      vertex(u + (centerU - u) * insetU, v + (centerV - v) * insetV);
      vertex(u, v, true);
    }
    for (let i = 0; i < shape.length; i++) {
      const a = center + 1 + i * 2;
      const b = center + 1 + ((i + 1) % shape.length) * 2;
      indices.push(center, a, b, a, a + 1, b, b, a + 1, b + 1);
    }
  }

  return { piece, rng, positions, uvs, colors, indices };
}

function finishPaving(
  { positions, uvs, colors, indices }: ReturnType<typeof stonework>, name: string,
  floors: FloorMaterialLibrary, quality: FloorTextureQuality, x: number, z: number, elevation: number,
) {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", new Float32BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new Float32BufferAttribute(uvs, 2));
  geometry.setAttribute("color", new Float32BufferAttribute(colors, 4));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();

  const material = floors.createStandardMaterial("bz04_court_limestone_flags_01", quality);
  material.vertexColors = true;
  material.normalScale.setScalar(0.58);
  material.roughness = 0.87;
  material.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace("#include <roughnessmap_fragment>",
      "#include <roughnessmap_fragment>\nroughnessFactor *= vColor.a;");
  };
  // Keep joints clear of the ground without lifting the walking surface.
  material.polygonOffset = true;
  material.polygonOffsetUnits = -2;
  const paving = new Mesh(geometry, material);
  paving.name = name;
  paving.receiveShadow = true;
  paving.position.set(x, elevation, z);
  return paving;
}

export function buildCourtPaving(
  anchors: RuntimeAnchorsSpec | null,
  floors: FloorMaterialLibrary,
  quality: FloorTextureQuality,
) {
  const fountain = anchors?.anchors.find(anchor => anchor.id === "LMK_FOUNTAIN_01");
  if (!fountain) return null;

  const origin = designToWorldVec3(fountain.pos);
  const radius = (fountain.widthM ?? 3) / 2;
  const angleStep = Math.PI / 32;
  const stones = stonework(fountain.id, radius);
  const { piece, rng } = stones;
  // Every course shares 64 radial joint positions. Perturb the seams while
  // keeping the seat and outline fixed and the small inlay stones regular.
  function layStone(spoke: number, inner: number, outer: number, shape: Point[], tint: Tint) {
    piece(shape, tint, inner * angleStep, outer - inner, (u, v) => {
      const a = (spoke + u) * angleStep;
      const d = inner + v * (outer - inner) - radius;
      const weight = Math.min(1, (d + 0.04) * 4, (2 - d) * 4, 0.15 + 2 * Math.abs(d - 0.71));
      const angle = a + weight * 0.017 * Math.sin(a * 11 + d * 5);
      const r = radius + d + weight * 0.012 * Math.sin(a * 17 - d * 7);
      return [r * Math.cos(angle), r * Math.sin(angle)];
    });
  }

  // Mix block lengths where the court flags meet the inset.
  function field(inner: number, outer: number, tint: Tint, offset = 0) {
    for (let i = offset; i < 64 + offset; i += 4) {
      const varied = rng.next() < 0.48;
      layStone(i, radius + inner, radius + outer, varied ? half : block, tint);
      layStone(i + (varied ? 1 : 2), radius + inner, radius + outer, varied ? long : block, tint);
    }
  }

  for (let i = 0; i < 64; i += 2) {
    layStone(i, radius - 0.04, radius + 0.25, block, cream);
    layStone(i + 1, radius + 0.25, radius + 0.54, block, limestone);
    layStone(i, radius + 0.54, radius + 0.59, block, amber);

    const inlay = (shape: Point[], tint: Tint) => layStone(i, radius + 0.59, radius + 0.84, shape, tint);
    inlay([[0, 0.5], [1, 0], [2, 0.5], [1, 1]], i % 8 === 0 ? lapis : peacock);
    inlay([[0, 0], [1, 0], [0, 0.5]], cream);
    inlay([[1, 0], [2, 0], [2, 0.5]], cream);
    inlay([[0, 0.5], [1, 1], [0, 1]], cream);
    inlay([[2, 0.5], [2, 1], [1, 1]], cream);

    layStone(i, radius + 0.84, radius + 0.89, block, amber);
  }
  field(0.89, 1.25, [1.69, 1.77, 1.9], 1);
  field(1.25, 1.57, limestone);
  field(1.57, 2, [1.13, 1.17, 1.22], 1);

  // Carry the dressed stone down from the jambs. A broad worn sill is
  // edged with smaller, cooler setts on the side facing the court.
  function threshold(x: number, z: number, length: number, depth: number, facing: 1 | -1, tint: Tint) {
    const step = length / 14;
    for (let i = 0; i < 14; i++) {
      const project = (u: number, v: number): Point => {
        const t = (i + u) / 14;
        const bow = 4 * t * (1 - t);
        return [
          x - origin.x + facing * (depth + 0.09 * bow) * v,
          z - origin.z + facing * (length * (t - 0.5) + 0.043 * Math.sin(10 * Math.PI * t)),
        ];
      };
      if (i % 2 === 0) piece(block, tint, step, depth * 0.74, (u, v) => project(u, 0.74 * v));
      piece(half, [1.02, 1.15, 1.32], step, depth * 0.26, (u, v) => project(u, 0.74 + 0.26 * v));
    }
  }
  threshold(20, 44.5, 4.62, 0.68, 1, cream);
  threshold(19.12, 38.5, 5, 0.76, 1, limestone);
  threshold(37.28, 41.5, 5, 0.57, -1, [1.36, 1.21, 1.13]);

  return finishPaving(stones, "fountain-court-paving", floors, quality, origin.x, origin.z, origin.y);
}

// The exchange has a rectangular laid-stone forecourt. Bond the clipped
// corners of four adjacent flags with a single small contrasting insert.
function exchangeFloor() {
  const stones = stonework("south-exchange");
  const size = 0.59;
  const cut = 0.156;
  const flag: Point[] = [[cut,0],[1-cut,0],[1,cut],[1,1-cut],[1-cut,1],[cut,1],[0,1-cut],[0,cut]];
  const diamond: Point[] = [[0.5,0],[1,0.5],[0.5,1],[0,0.5]];
  const patina: Tint = [1.27, 1.29, 1.27];
  const green: Tint = [0.52, 0.87, 1.26];
  for (let i = -9; i < 9; i++) {
    for (let j = -7; j < 7; j++) {
      const outside = Math.abs(i + 0.5) > 8 || Math.abs(j + 0.5) > 6;
      const project = (u: number, v: number): Point => [(i + u) * size, -(j + v) * size];
      // Close the cuts at the outside of the pavement with an uncut
      // edge. Only corners shared by four pavers receive a cabochon.
      const edge = outside ? flag.map(([u, v]): Point => [
        (i === -9 && u === cut) || (i === 8 && u === 1 - cut) ? Math.round(u) : u,
        (j === -7 && v === cut) || (j === 6 && v === 1 - cut) ? Math.round(v) : v,
      ]).filter(([u, v], k, loop) => {
        const next = loop[(k + 1) % loop.length]!;
        return u !== next[0] || v !== next[1];
      }) : flag;
      stones.piece(edge, outside ? limestone : patina, size, size, project);
      if (i === -9 || j === -7) continue;
      const line = Math.abs(i) === 8 || Math.abs(j) === 6;
      stones.piece(diamond, line ? green : (i + j) % 2 ? amber : [0.85, 0.8, 0.713], size, size,
        (u, v) => project((u * 2 - 1) * cut, (v * 2 - 1) * cut));
    }
  }
  // Straight sandstone edging locks the octagons into the street.
  for (const side of [-1, 1]) {
    for (let i = -9; i < 9; i++) stones.piece(half, amber, size, 0.093,
      (u, v) => [side * (i + u) * size, -side * (7 * size + v * 0.093)]);
    const dz = size + 0.093 / 7;
    for (let j = -7; j < 7; j++) stones.piece(half, amber, dz, 0.093,
      (u, v) => [side * (9 * size + v * 0.093), side * (j + u) * dz]);
  }
  return stones;
}

// The rose house has a much wider gate. Two octagonal courses surround
// its open square with a broken red-and-cream braid between them.
function roseFloor() {
  const stones = stonework("rose-house");
  const red: Tint = [1.08, 0.678, 0.50];
  const diamond: Point[] = [[0,0.5],[0.5,0],[1,0.5],[0.5,1]];
  const corners: Point[][] = [
    [[0,0],[0.5,0],[0,0.5]], [[1,0],[1,0.5],[0.5,0]],
    [[1,1],[0.5,1],[1,0.5]], [[0,1],[0,0.5],[0.5,1]],
  ];
  for (let side = 0; side < 8; side++) {
    const angle = side * Math.PI / 4;
    const dx = Math.cos(angle), dz = Math.sin(angle);
    function course(offset: number, depth: number, count: number, tint: Tint, inlay = false) {
      const span = 2 * Math.tan(Math.PI / 8) / count;
      for (let i = 0; i < count; i++) {
        const project = (u: number, v: number): Point => {
          const r = offset + depth * v;
          const t = (i + u - count * 0.5) * span;
          return [r * (dx - t * dz), r * (dz + t * dx)];
        };
        if (inlay) {
          stones.piece(diamond, i % 2 ? red : amber, span * offset, depth, project);
          for (const corner of corners) stones.piece(corner, [1.68, 1.74, 1.78], span * offset, depth, project);
        } else stones.piece(half, tint, span * offset, depth, project);
      }
    }
    // The inner bands follow the eight facets instead of cutting the
    // original paving off mid-flag at the red border.
    course(1.61, 0.501, 3, [1.32, 1.38, 1.46]);
    course(2.111, 0.622, 4, [1.29, 1.31, 1.34]);
    course(2.733, 0.587, 4, [1.21, 1.24, 1.29]);
    course(3.32, 0.335, 5, limestone);
    course(3.655, 0.098, 5, red);
    course(3.753, 0.287, 8, cream, true);
    course(4.04, 0.11, 6, red);
    course(4.15, 0.487, 6, limestone);
    course(4.637, 0.352, 8, [1.19, 1.18, 1.14]);
  }
  return stones;
}

export function buildArrivalPaving(floors: FloorMaterialLibrary, quality: FloorTextureQuality, elevation: number) {
  return [
    finishPaving(exchangeFloor(), "exchange-apron", floors, quality, 28, 7, elevation),
    finishPaving(roseFloor(), "rose-house-apron", floors, quality, 27.65, 85, elevation),
  ];
}

// The bath follows the octagonal stone lip. The long planter and outdoor
// dye tanks have rectangular, mitred courses with a narrow drainage slot.
export function buildGardenPaving(anchors: RuntimeAnchorsSpec, floors: FloorMaterialLibrary, quality: FloorTextureQuality) {
  const meshes = [];
  for (const { id, pos, widthM } of anchors.anchors) {
    const bath = id === "COVER_BATH_BASIN", garden = id === "COVER_PALM_BED";
    if (!widthM || (!bath && !garden && id !== "COVER_DYE_VATS")) continue;
    const radius = widthM / 2;
    const stones = stonework(id, bath ? radius : 0);
    const sides = bath ? 8 : 4;
    const w = radius, d = bath ? w : garden ? 4 : 2;
    for (let side = 0; side < sides; side++) {
      const angle = side * Math.PI * 2 / sides;
      const dx = Math.cos(angle), dz = Math.sin(angle);
      const across = !bath && side % 2 ? w : d;
      const along = !bath && side % 2 ? d : w;
      const corner = Math.tan(Math.PI / sides);
      function course(start: number, end: number, count: number, tint: Tint) {
        for (let j = 0; j < count; j++) {
          stones.piece(half, tint, 2 * across * corner / count, end - start, (u, v) => {
            const offset = start + (end - start) * v;
            const t = (across + offset) * corner * (2 * (j + u) / count - 1);
            return [(along + offset) * dx - t * dz, (along + offset) * dz + t * dx];
          });
        }
      }
      const n = bath ? 3 : Math.ceil(3.5 * across);
      course(-0.026, 0.132, n, [0.90, 0.96, 1.04]);
      course(0.132, 0.196, n, bath ? peacock : [0.26, 0.38, 0.46]);
      course(0.196, 0.493, n, garden ? limestone : [1.14, 1.24, 1.37]);
      if (bath) {
        course(0.493, 0.572, 4, amber);
        course(0.572, 0.9, 4, limestone);
      }
    }
    meshes.push(finishPaving(stones, id + "-apron", floors, quality, pos.x, pos.y, pos.z));
  }
  return meshes;
}

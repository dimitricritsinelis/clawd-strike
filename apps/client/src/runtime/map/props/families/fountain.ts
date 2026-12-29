import {
  BufferGeometry,
  CircleGeometry,
  Float32BufferAttribute,
  LatheGeometry,
  QuadraticBezierCurve3,
  SphereGeometry,
  TubeGeometry,
  Vector2,
  Vector3,
} from "three";
import { FOUNTAIN_SURFACE_Y, JET_IMPACT_RADIUS } from "./fountainMaterials";
import { mergeProceduralGeometry, tintGeometry } from "./propsCore";

export const FOUNTAIN_REFERENCE_DIAMETER_M = 2.2;
export const FOUNTAIN_VISUAL_HEIGHT_M = 1.32;
export const FOUNTAIN_STONE_MATERIAL_ID = "ph_stone_trim_white";

// The authored instance stretches X/Z by 3 / 2.2. All radii below are local,
// with 1.1 at both footing and coping. Heights are unscaled metres.
const COURSES = 8;
const LOWER = 64;
const UPPER = 48;
const TAU = Math.PI * 2;
const SPOUT_X = 0.39;
const SPOUT_Y = 0.77;
const NOZZLE_TILT = 0.27;
const NOZZLE_LENGTH = 0.131;

type Profile = readonly (readonly [radius: number, y: number, shade?: number, flute?: number, damp?: number])[];

function lathe(profile: Profile, segments: number): LatheGeometry {
  return new LatheGeometry(profile.map(([r, y]) => new Vector2(r, y)), segments);
}

// The same sweep cuts the flutes in the shaft, the petals of the upper basin
// and the limestone bud. Let them die away into the straight mouldings, where
// the stone meets the ceramic. Shade the undercuts and wet edges per ring.
function carved(profile: Profile, segments: number, desktopStone = false): BufferGeometry {
  const geometry = lathe(profile, segments);
  const position = geometry.getAttribute("position");
  const uv = geometry.getAttribute("uv");
  const channels = desktopStone ? 4 : 3;
  const colors = new Float32Array(position.count * channels);
  // Keep the sandstone grain isotropic around the coping, cove and flutes.
  // The clear block face at (285, 310) is only 65 px tall. Fold the UVs at
  // profile edges before they reach a mortar joint in the 2 m source tile.
  const columns = segments === LOWER ? COURSES : 4;
  const rows = [0.634];
  let sign = 1;
  for (let i = 1; i < profile.length; ++i) {
    const [r0, y0] = profile[i - 1]!;
    const [r1, y1] = profile[i]!;
    const distance = Math.hypot((r1 - r0) * 3 / FOUNTAIN_REFERENCE_DIAMETER_M, y1 - y0);
    const step = distance * 0.235;
    const start = rows[i - 1]!;
    if (start + sign * step > 0.698 || start + sign * step < 0.634) sign *= -1;
    rows.push(Math.max(0.634, Math.min(0.698, start + sign * step)));
  }
  for (let i = 0; i < position.count; ++i) {
    const u = uv.getX(i);
    const [radius, height, shade = 1, flute = 0, damp = 0] = profile[i % profile.length]!;
    const angle = TAU * u;
    const groove = (1 - Math.cos(COURSES * angle)) * 0.5;
    const r = radius - flute * groove;
    position.setXYZ(i, r * Math.sin(angle), height, r * Math.cos(angle));
    const tone = shade * (1 - flute * groove * 6)
      * (0.96 + 0.03 * Math.cos(COURSES * angle + height * 5) + 0.03 * Math.sin(angle * 3 + 0.4));
    if (desktopStone) {
      // Spray is strongest along the four jet axes. The carved lip stays
      // dry on the outside. Alpha scales the photographed roughness.
      const wet = damp * (0.76 + 0.19 * Math.cos(4 * angle) + 0.05 * Math.sin(11 * angle));
      colors.set([tone * (1 - 0.48 * wet), tone * (1 - 0.4 * wet), tone * (1 - 0.31 * wet), 1 - 0.65 * wet], i * 4);
    } else colors.set([tone, tone, tone], i * 3);

    const across = 1 - Math.abs((u * columns) % 2 - 1);
    uv.setXY(i, 0.279 + 0.257 * across, rows[i % profile.length]!);
  }
  geometry.setAttribute("color", new Float32BufferAttribute(colors, channels));
  geometry.computeVertexNormals();
  // The duplicated UV seam needs the same lighting on both sides.
  const normals = geometry.getAttribute("normal");
  const average = new Vector3();
  const other = new Vector3();
  for (let first = 0; first < profile.length; ++first) {
    const last = first + segments * profile.length;
    average.fromBufferAttribute(normals, first).add(other.fromBufferAttribute(normals, last)).normalize();
    normals.setXYZ(first, average.x, average.y, average.z);
    normals.setXYZ(last, average.x, average.y, average.z);
  }
  return geometry;
}

export function createModularFountainStoneGeometry(desktopFinishes = false): BufferGeometry {
  // Solid returns behind the ceramic leave a continuous shadow caster.
  const basin = carved([
    [1.1, 0, 0.44], [1.1, 0.036, 0.73], [1.091, 0.051, 0.92],
    [1.05, 0.066], [1.043, 0.083, 0.62], [1.045, 0.095, 0.97],
    [1.019, 0.116], [0.985, 0.12, 0.53], [0.985, 0.31, 0.48],
    [1.03, 0.317, 0.66], [1.04, 0.344, 0.84], [1.083, 0.356],
    [1.1, 0.38], [1.091, 0.408], [1.056, 0.424, 1, 0, 0.12],
    [0.916, 0.422, 1, 0, 0.64], [0.885, 0.394, 0.88, 0, 0.92], [0.874, 0.314, 0.53, 0, 1],
  ], LOWER, desktopFinishes);
  const pedestal = carved([
    [0.443, 0.23, 0.51, 0, 1], [0.446, 0.368, 0.67, 0, 1], [0.42, 0.401, 1, 0, 0.76],
    [0.355, 0.422, 0.82, 0, 0.51], [0.35, 0.459, 1, 0, 0.23], [0.328, 0.478, 0.61],
    [0.312, 0.515, 1, 0.046], [0.255, 0.61, 0.9, 0.049],
    [0.246, 0.681, 0.78, 0.021], [0.275, 0.69, 0.86],
    [0.275, 0.725, 0.64], [0.255, 0.741, 0.58], [0.255, 0.91, 0.43],
  ], 32, desktopFinishes);
  const bowl = carved([
    [0.24, 0.818, 0.56], [0.29, 0.823, 0.84], [0.31, 0.851, 0.64],
    [0.394, 0.866, 0.9, 0.048], [0.475, 0.892, 0.98, 0.051],
    [0.509, 0.93, 1, 0.051], [0.493, 0.953, 0.63, 0.043],
    [0.522, 0.971, 1, 0.037], [0.525, 0.994, 1, 0.037], [0.505, 1.016, 1, 0.031],
    [0.447, 1.02, 1, 0, 0.41], [0.419, 1.002, 0.77, 0, 0.91], [0.394, 0.956, 0.5, 0, 1],
  ], UPPER, desktopFinishes);
  const finial = carved([
    [0.082, 1.049, 0.54], [0.126, 1.081, 0.92, 0.039],
    [0.145, 1.118, 1, 0.053], [0.143, 1.167, 1, 0.052],
    [0.115, 1.217, 1, 0.033], [0.064, 1.264, 1, 0.011],
    [0.022, 1.311], [0, FOUNTAIN_VISUAL_HEIGHT_M],
  ], UPPER, desktopFinishes);
  const geometry = mergeProceduralGeometry([basin, pedestal, bowl, finial]);
  geometry.userData.fountainConstruction = {
    wallSegments: COURSES,
    copingSegments: COURSES,
    lowerCourseSegments: COURSES,
    shoulderSegments: COURSES,
    jointWidthM: 0.002,
    finishedJointWidthM: 0.002,
    deterministicWearVariants: COURSES,
    reliefPanels: 0,
    reliefElements: 0,
    appliedPlaques: 0,
    drainageCurbs: 0,
    centralPedestals: 1,
    upperBasinSegments: COURSES,
    materialId: FOUNTAIN_STONE_MATERIAL_ID,
    uvProjection: "radial-face-local-2m",
    batteredWallNormals: "flat-face-shared",
    geometryConcept: "fluted-shaft-and-scalloped-dish",
    radialSegments: LOWER,
  };
  return geometry;
}

// Radial UVs put whole stars around the closed circumference. The tile is a
// continuous recessed course, with no individual plaques outside the stone.
function ceramic(profile: Profile, segments: number, repeats: number): BufferGeometry {
  const geometry = lathe(profile, segments);
  const uv = geometry.getAttribute("uv");
  const colors = new Float32Array(uv.count * 3);
  for (let i = 0; i < uv.count; ++i) {
    const u = uv.getX(i);
    const tone = profile[i % profile.length]![2] ?? 1;
    const patina = tone * (0.97 + 0.063 * Math.sin(u * TAU * 5 + 0.73));
    colors.set([patina, patina, patina], i * 3);
    uv.setX(i, u * repeats);
  }
  geometry.setAttribute("color", new Float32BufferAttribute(colors, 3));
  return geometry;
}

export function createModularFountainTileGeometry(): BufferGeometry {
  const geometry = mergeProceduralGeometry([
    ceramic([[1.007, 0.113, 0.93], [1.002, 0.316, 0.77]], LOWER, 40),
    ceramic([
      [0.89, 0.255, 0.43], [0.738, 0.255, 0.55],
      [0.586, 0.255, 0.58], [0.434, 0.255, 0.45],
    ], LOWER, 12),
    ceramic([[0.876, 0.334, 0.58], [0.865, 0.251, 0.51]], LOWER, 48),
    ceramic([[0.42, 0.931, 0.73], [0.2725, 0.931, 0.66], [0.125, 0.931, 0.4]], UPPER, 8),
    ceramic([[0.406, 0.977, 0.65], [0.395, 0.93, 0.52]], UPPER, 32),
  ]);
  geometry.userData.fountainTilework = {
    tileSegments: 0,
    groutJoints: COURSES * 2,
    jointWidthM: 0.009,
    basinLiningSegments: COURSES,
    basinFloorPanels: 1,
    upperBasinLiningSegments: COURSES,
    uvProjection: "radial-face-local-0.32m",
    surfaceFinish: "mottled-glaze",
    geometryConcept: "continuous-zellige-frieze",
    orderedPaletteSequence: "eight-segment-blue-green-ochre",
    exteriorInlays: 0,
  };
  return geometry;
}

export function createFountainDetailGeometry(): BufferGeometry {
  const geometry = mergeProceduralGeometry([
    lathe([[0.88, 0.361], [0.867, 0.326]], LOWER),
    lathe([[0.423, 1.001], [0.401, 0.967]], UPPER),
  ]);
  tintGeometry(geometry, [0.44, 0.55, 0.53]);
  geometry.userData.fountainDetails = {
    bronzeSpouts: 0,
    bronzeRosettes: 0,
    wetStreaks: 0,
    drainageNotches: 0,
    drainageChannels: 0,
    drainBars: 0,
    dampContactSegments: COURSES,
  };
  return geometry;
}

function pool(radius: number, height: number, segments: number): CircleGeometry {
  return new CircleGeometry(radius, segments).rotateX(-Math.PI / 2).translate(0, height, 0);
}

export function createFountainWaterGeometry(): BufferGeometry {
  const parts: BufferGeometry[] = [pool(0.878, FOUNTAIN_SURFACE_Y, LOWER), pool(0.416, 0.99, UPPER)];
  const x = SPOUT_X + NOZZLE_LENGTH * Math.cos(NOZZLE_TILT);
  const y = SPOUT_Y - NOZZLE_LENGTH * Math.sin(NOZZLE_TILT);
  const run = JET_IMPACT_RADIUS - x;
  const slope = run * Math.tan(NOZZLE_TILT);
  // The initial velocity follows the nozzle and gravity bends the stream
  // down to its impact point. The midpoint control fixes the exit tangent.
  const path = new QuadraticBezierCurve3(
    new Vector3(x, y, 0),
    new Vector3(x + run * 0.5, y - slope * 0.5, 0),
    new Vector3(JET_IMPACT_RADIUS, FOUNTAIN_SURFACE_Y, 0),
  );
  for (let i = 0; i < 4; i++) {
    const jet = new TubeGeometry(path, 10, 0.0105, 6, false);
    const splash = new SphereGeometry(0.031, 8, 4);
    splash.scale(1, 0.5, 1).translate(JET_IMPACT_RADIUS, FOUNTAIN_SURFACE_Y, 0);
    parts.push(jet.rotateY(i * TAU / 4), splash.rotateY(i * TAU / 4));
  }
  const geometry = mergeProceduralGeometry(parts);
  geometry.userData.fountainWater = {
    shallowSurfaces: 2,
    trickles: 4,
    drainSplashes: 4,
    spoutContactRipples: 4,
    surfaceElevationM: FOUNTAIN_SURFACE_Y,
  };
  return geometry;
}

export function createFountainBronzeGeometry(): BufferGeometry {
  const parts: BufferGeometry[] = [
    carved([
      [0.148, 0.92, 0.55], [0.154, 1.008, 0.72], [0.169, 1.018],
      [0.161, 1.036], [0.103, 1.046, 0.62], [0.109, 1.058], [0.078, 1.072],
    ], 32),
  ];
  for (let i = 0; i < 4; ++i) {
    const neck = carved([
      [0.069, 0.225], [0.071, 0.263], [0.053, 0.283], [0.035, 0.285, 0.57],
      [0.029, 0.307], [0.023, 0.355], [0.045, 0.367], [0.042, 0.41], [0, 0.428],
    ], 8);
    neck.rotateZ(-Math.PI / 2).translate(0, SPOUT_Y, 0);
    const nozzle = carved([
      [0.036, 0], [0.024, 0.082, 0.71], [0.033, 0.101],
      [0.032, NOZZLE_LENGTH], [0.017, NOZZLE_LENGTH, 0.49], [0.014, 0.109, 0.21],
    ], 8);
    nozzle.rotateZ(-Math.PI / 2 - NOZZLE_TILT).translate(SPOUT_X, SPOUT_Y, 0);
    parts.push(neck.rotateY(i * TAU / 4), nozzle.rotateY(i * TAU / 4));
  }
  const geometry = mergeProceduralGeometry(parts);
  geometry.userData.fountainBronze = {
    rosettes: 4,
    horizontalNecks: 4,
    downturnedNozzles: 4,
    elbows: 4,
  };
  return geometry;
}

export function createFountainCourtAccentGeometry(): BufferGeometry {
  // The textured court has a raised stone rosette around this base. Keep the
  // fallback contact wash below its surface. No depth-writing vertical faces.
  const geometry = lathe([[1.256, 0.002], [1.146, 0.003], [1.093, 0.004]], 8);
  const position = geometry.getAttribute("position");
  const colors = new Float32Array(position.count * 4);
  for (let i = 0; i < position.count; ++i) {
    const x = position.getX(i);
    const z = position.getZ(i);
    const tint = 0.52 + (i % 6 < 3 ? 0.03 : -0.03);
    const alpha = [0, 0.19, 0.68][i % 3]!;
    colors.set([tint, tint, tint, alpha], i * 4);
    geometry.getAttribute("uv").setXY(i, x / 1.25, z / 1.25);
  }
  geometry.setAttribute("color", new Float32BufferAttribute(colors, 4));
  geometry.userData.fountainCourtAccent = {
    apronSegments: COURSES,
    borderCourseSegments: COURSES,
    radialDatumKeys: 0,
    zelligeKeys: 0,
    dampStains: 4,
    jointWidthM: 0.024,
    geometryConcept: "jointed-octagonal-court-course",
  };
  return geometry;
}

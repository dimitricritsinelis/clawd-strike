import { buildNow, type BuildSteps } from "../world/sceneBuild";
import { Data3DTexture, LinearFilter, InstancedMesh, Mesh, RGFormat, type Object3D } from "three";
import type { RuntimeTraversalSurface } from "../spec/types";

// 1/3 m cells, with two metres of padding beyond each side of the plan.
// Two 8-bit channels share a single filtered lookup. GTAO handles small contacts.
const SCALE = 3;
// Centred on the unchanged market at (28,46), with room for both wings.
const WIDTH = 100 * SCALE;
const X_OFFSET = 22;
const DEPTH = 96 * SCALE;
const HEIGHT = 12 * SCALE;
const SLICE = WIDTH * DEPTH;
const gridX = (value: number) => (value + X_OFFSET) * SCALE;
const gridZ = (value: number) => (value + 2) * SCALE;

// The atmospheric batches are already in world space.
// Project the actual canopies and overhangs so the bake follows the art.
// Multiple levels can shadow the same patch of ground.
function projectShade(field: Uint8Array, dressing: Object3D) {
  dressing.traverseVisible(node => {
    if (!(node instanceof Mesh) || !node.castShadow || node instanceof InstancedMesh) return;
    const p = node.geometry.getAttribute("position");
    const index = node.geometry.getIndex();
    if (!index || !p || node.name === "r8-courtLeaves") return;
    for (let i = 0; i < index.count; i += 3) {
      const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
      const ay = p.getY(a), by = p.getY(b), cy = p.getY(c);
      if (Math.max(ay, by, cy) < 2.45 || Math.min(ay, by, cy) > 11.5) continue;
      const ax = gridX(p.getX(a)), az = gridZ(p.getZ(a));
      const bx = gridX(p.getX(b)), bz = gridZ(p.getZ(b));
      const cx = gridX(p.getX(c)), cz = gridZ(p.getZ(c));
      const det = (bx - ax) * (cz - az) - (bz - az) * (cx - ax);
      if (Math.abs(det) < 0.03) continue;
      const x0 = Math.max(0, Math.ceil(Math.min(ax, bx, cx) - 0.5));
      const x1 = Math.min(WIDTH - 1, Math.max(ax, bx, cx) - 0.5);
      const z0 = Math.max(0, Math.ceil(Math.min(az, bz, cz) - 0.5));
      const z1 = Math.min(DEPTH - 1, Math.max(az, bz, cz) - 0.5);
      for (let z = z0; z <= z1; z++) {
        for (let x = x0; x <= x1; x++) {
          const dx = x + 0.5 - ax, dz = z + 0.5 - az;
          const u = (dx * (cz - az) - dz * (cx - ax)) / det;
          const v = (dz * (bx - ax) - dx * (bz - az)) / det;
          if (u < 0 || v < 0 || u + v > 1) continue;
          const y = Math.floor(SCALE * (ay + u * (by - ay) + v * (cy - ay)));
          if (y >= 7 && y < HEIGHT - 1) field[y * SLICE + z * WIDTH + x] = 1;
        }
      }
    }
  });
}

type SunOffset = { x: number; y: number; z: number };

// Trace one ray per patch of paving at load time. The plan and the same
// overhang cells that occlude the sky block the sun. Spread the result over
// a few metres so large bright courtyards return more light than narrow lanes.
function groundLight(open: Uint8Array, blockers: Uint8Array, levels: Uint8Array, sun: SunOffset) {
  let flux = new Float32Array(SLICE);
  let tmp = new Float32Array(SLICE);
  const dx = sun.x / sun.y, dz = sun.z / sun.y;
  for (let i = 0; i < SLICE; i++) {
    if (!open[i]) continue;
    const x = i % WIDTH, z = Math.floor(i / WIDTH);
    const floor = levels[i]!;
    for (let y = floor + 1; y < HEIGHT; y++) {
      const sx = x + Math.round((y - floor) * dx), sz = z + Math.round((y - floor) * dz);
      if (sx < 0 || sx >= WIDTH || sz < 0 || sz >= DEPTH) break;
      const index = sx + sz * WIDTH;
      if (!open[index] || blockers[y * SLICE + index]) break;
      if (y === HEIGHT - 1) flux[i] = 1;
    }
  }
  for (let pass = 0; pass < 16; pass++) {
    for (let i = WIDTH + 1; i < SLICE - WIDTH - 1; i++) {
      if (!open[i]) continue;
      // Reflect at a wall instead of leaking a lit street into its neighbour.
      const v = flux[i]!;
      tmp[i] = v * 0.2 + 0.2 * ((open[i-1] ? flux[i-1]! : v) + (open[i+1] ? flux[i+1]! : v)
        + (open[i-WIDTH] ? flux[i-WIDTH]! : v) + (open[i+WIDTH] ? flux[i+WIDTH]! : v));
    }
    [flux, tmp] = [tmp, flux];
  }
  return flux;
}

export function bakeBazaarLight(
  surfaces: readonly RuntimeTraversalSurface[], dressing?: Object3D, sun?: SunOffset,
) {
  return buildNow(bakeBazaarLightSteps(surfaces, dressing, sun));
}

export function* bakeBazaarLightSteps(
  surfaces: readonly RuntimeTraversalSurface[], dressing?: Object3D, sun?: SunOffset,
): BuildSteps<Data3DTexture> {
  const field = new Uint8Array(SLICE * HEIGHT);
  const open = new Uint8Array(SLICE);
  const levels = new Uint8Array(SLICE);
  for (const surface of surfaces) {
    const { rect } = surface;
    const x0 = Math.max(0, Math.round(gridX(rect.x)));
    const x1 = Math.min(WIDTH, Math.round(gridX(rect.x + rect.w)));
    const z0 = Math.max(0, Math.round(gridZ(rect.y)));
    const z1 = Math.min(DEPTH, Math.round(gridZ(rect.y + rect.h)));
    if (x0 >= x1) continue;
    for (let z = z0; z < z1; z++) {
      open.fill(1, z * WIDTH + x0, z * WIDTH + x1);
      for (let x = x0; x < x1; x++) {
        const t = surface.kind === "flat" ? 0 : surface.axis === "x" ? (x - x0) / (x1 - x0) : (z - z0) / (z1 - z0);
        const level = surface.kind === "flat" ? surface.elevationM : surface.startElevationM + t * (surface.endElevationM - surface.startElevationM);
        levels[z * WIDTH + x] = Math.round(SCALE * level);
      }
    }
  }

  if (dressing) projectShade(field, dressing);
  yield;
  const bounce = sun && sun.y > 0 ? groundLight(open, field, levels, sun) : new Float32Array(SLICE);
  yield;
  field.fill(255, SLICE * (HEIGHT - 1));
  // Diffuse visibility down through the open cells. Read the occupancy bit
  // before overwriting each layer. No ray marching in the frame loop.
  for (let y = HEIGHT - 2; y >= 0; y--) {
    const layer = y * SLICE;
    for (let i = WIDTH + 1; i < SLICE - WIDTH - 1; i++) {
      if (!open[i] || field[layer + i]) {
        field[layer + i] = 0;
        continue;
      }
      const p = layer + SLICE + i;
      const sky = 4 * field[p]! + 2 * (field[p - 1]! + field[p + 1]! + field[p - WIDTH]! + field[p + WIDTH]!)
        + field[p - WIDTH - 1]! + field[p - WIDTH + 1]! + field[p + WIDTH - 1]! + field[p + WIDTH + 1]!;
      field[layer + i] = Math.round(sky / 16);
    }
  }
  yield;
  const channels = new Uint8Array(2 * field.length);
  for (let y = 0; y < HEIGHT; y++) {
    for (let i = 0; i < SLICE; i++) {
      const j = y * SLICE + i;
      const h = Math.max(0, y - levels[i]!) / SCALE;
      channels[2 * j] = field[j]!;
      channels[2 * j + 1] = Math.round(255 * bounce[i]! / (1 + h * h * 0.064));
    }
  }
  // Sky influence has completely faded at 11.4 m, below the last slice's
  // filter footprint. Reuse that slice for wear along actual street edges.
  // Measure the union of the walking surfaces, so an open junction never
  // picks up a border where two pieces of paving meet.
  const last = (HEIGHT - 1) * SLICE;
  for (let i = 0; i < SLICE; i++) {
    let cells = 0;
    if (open[i]) {
      while (cells < 6) {
        const r = cells + 1;
        if (!open[i - r] || !open[i + r] || !open[i - WIDTH * r] || !open[i + WIDTH * r]) break;
        cells++;
      }
    }
    channels[2 * (last + i)] = open[i] ? 36 + 36 * cells : 0;
  }
  const sky = new Data3DTexture(channels, WIDTH, DEPTH, HEIGHT);
  sky.name = "bazaar-sky-and-bounce";
  sky.format = RGFormat;
  sky.minFilter = sky.magFilter = LinearFilter;
  sky.needsUpdate = true;
  return sky;
}

// Bias toward the exposed side of each surface. Keep reflected light
// warm inside workshops, and a cooler sky fill on the open street.
export const BAZAAR_INDIRECT_LIGHT = /* glsl */ `
  vec3 cell = (vR8World.xzy + vR8Normal.xzy * .47 + vec3(${X_OFFSET}.,2.,0.)) / vec3(${WIDTH/SCALE}.,${DEPTH/SCALE}.,${HEIGHT/SCALE}.);
  float weight = 1. - smoothstep(.65, .95, cell.z);
  vec2 bzLighting = texture(uBazaarSky, cell).rg;
  vec3 skylight = mix(vec3(.43,.48,.63), vec3(.80,1.12,1.66), bzLighting.r);
  float facingGround = 1. - max(0., vR8Normal.y);
  vec3 limestone = vec3(1.15,.82,.48) * bzLighting.g * facingGround;
  reflectedLight.indirectDiffuse *= mix(vec3(1.), skylight + limestone, weight);
`;

// Distances are in metres from the frontage, including half a grid cell
// between the first open sample and the wall. Break up both bands with
// the stone's existing detail sample, without painting over the joints.
export const BAZAAR_FLOOR_WEAR = /* glsl */ `
  vec2 plan = (q + vec2(${X_OFFSET}.,2.)) / vec2(${WIDTH/SCALE}.,${DEPTH/SCALE}.);
  float frontage = (texture(uBazaarSky, vec3(plan, 1.)).r * (255./36.) - .5) / ${SCALE}.;
  float shoulder = max(0., frontage + .28 * mottle + .29 * mineralGrain);
  float silt = 1. - smoothstep(.09, .68, shoulder);
  float tread = smoothstep(.33, .83, shoulder) * (1. - smoothstep(.9, 1.83, shoulder));
  diffuseColor.rgb *= 1. - silt * vec3(.35,.43,.52) - tread * (.12 - .21 * mottle);
  r8Polish = tread * (.12 + .16 * mineralGrain);
`;

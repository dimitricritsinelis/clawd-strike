import {
  BufferAttribute, BufferGeometry, Mesh, Uint16BufferAttribute, Uint32BufferAttribute,
  type Group, type InterleavedBufferAttribute, type TypedArray, type TypedArrayConstructor,
} from "three";

// A gate replaces part of a baked storefront. x and z describe the two jambs
// on the old street. The sign points into the extension. Depth reaches the
// far side of the old backing wall, which varies with the section package.
export type GardenGate = {
  zone: string;
  x: number;
  z: number;
  width: number;
  direction: 1 | -1;
  depth: number;
};

export const gardenGates: GardenGate[] = [
  { zone: "SERVICE_SOUTH", x: 3, z: 24.5, width: 5, direction: -1, depth: 3.7 },
  { zone: "CARAVAN_COURT", x: 3, z: 40.5, width: 5, direction: -1, depth: 3.7 },
  { zone: "SERVICE_NORTH", x: 3, z: 53.5, width: 5, direction: -1, depth: 3.7 },
  { zone: "SERVICE_NORTH", x: 3, z: 72.5, width: 5, direction: -1, depth: 3.7 },
  { zone: "SPICE_STREET", x: 33, z: 28, width: 4, direction: 1, depth: 4.28 },
  { zone: "DYERS_ALLEY", x: 46, z: 18, width: 4, direction: -1, depth: 3.7 },
  { zone: "DYERS_ALLEY", x: 53, z: 24.5, width: 5, direction: 1, depth: 3.9 },
  { zone: "COVERED_SOUK", x: 53, z: 35.5, width: 5, direction: 1, depth: 3.7 },
  { zone: "DYERS_DOGLEG", x: 53, z: 52.5, width: 5, direction: 1, depth: 3.7 },
  { zone: "NORTH_COURT", x: 53, z: 68, width: 4, direction: 1, depth: 3.7 },
];

export const gateHead = 4.44;

export function onGate(x: number, z: number, width = 0): boolean {
  return gardenGates.some(g => Math.abs(g.x - x) < 0.55 && Math.abs(g.z - z) < (g.width + width) / 2 + 0.46);
}

// Classify each shared vertex once. A triangle on a plane is kept intact,
// while a crossing triangle still uses the strict tests in the clipper.
function outsideMasks(
  p: BufferAttribute | InterleavedBufferAttribute,
  south: number, north: number, top: number, edgeX: number, direction: number,
): Uint8Array {
  const masks = new Uint8Array(p.count);
  for (let i = 0; i < p.count; i++) {
    const z = p.getComponent(i, 2);
    masks[i] = (z <= south ? 1 : 0) | (z >= north ? 2 : 0) |
      (p.getComponent(i, 1) >= top ? 4 : 0) | (direction * (p.getComponent(i, 0) - edgeX) <= 0 ? 8 : 0);
  }
  return masks;
}

// The installed GLBs batch walls with windows, stock and trim. Subtract the
// opening from those triangles in section-local coordinates. Keep the original
// indexed vertices, adding only intersections and interpolating every channel.
// This is done once, before the model is mounted, including on mobile.
function carve(source: BufferGeometry, gate: GardenGate, ox: number, oz: number, balcony: boolean): BufferGeometry | null {
  const index = source.index;
  if (!index) return source;
  const p = source.getAttribute("position");
  const edgeX = gate.x - ox - gate.direction * 1.4;
  // Remove the entire obsolete sample counter and the split door leaf,
  // including the portions behind the new masonry returns.
  const south = (gate.zone === "DYERS_ALLEY" && gate.x === 53 ? 20.06 : gate.z - gate.width / 2) - oz - 0.006;
  const north = (balcony ? 56.23 : gate.zone === "DYERS_DOGLEG" ? 56.03 : gate.z + gate.width / 2) - oz + 0.006;
  // The old drying rail continues above the stone head. Its entire run
  // and cloth have to retire together, including the two terminal nails.
  const top = balcony ? 4.69 : gateHead;
  if (!source.boundingBox) source.computeBoundingBox();
  const { min, max } = source.boundingBox!;
  if (min.y >= top || min.z >= north || max.z <= south ||
      (gate.direction > 0 ? max.x <= edgeX : min.x >= edgeX)) return source;

  const attrs = Object.entries(source.attributes);
  const extra = attrs.map(() => [] as number[]);
  const pos = attrs.findIndex(([key]) => key === "position");
  function component(channel: number, i: number, k: number): number {
    const attr = attrs[channel]![1];
    return i < p.count ? attr.getComponent(i, k) : extra[channel]![(i - p.count) * attr.itemSize + k]!;
  }
  function intersection(a: number, b: number, t: number) {
    const i = p.count + extra[pos]!.length / 3;
    for (let j = 0; j < attrs.length; j++) {
      for (let k = 0; k < attrs[j]![1].itemSize; k++) {
        const v = component(j, a, k);
        extra[j]!.push(v + t * (component(j, b, k) - v));
      }
    }
    return i;
  }

  const planes = [
    (i: number) => (component(pos, i, 2) - south),
    (i: number) => (north - component(pos, i, 2)),
    (i: number) => top - component(pos, i, 1),
    (i: number) => gate.direction * (component(pos, i, 0) - edgeX),
  ];
  function clip(ia: number, ib: number, ic: number): number[] {
    const kept: number[] = [];
    let polygon = [ia, ib, ic];
    for (const dist of planes) {
      const outside: number[] = [], inside: number[] = [];
      let prev = polygon[polygon.length - 1]!;
      for (const current of polygon) {
        const a = dist(prev), b = dist(current);
        if ((a < 0) !== (b < 0)) {
          const cut = intersection(prev, current, a / (a - b));
          inside.push(cut);
          outside.push(cut);
        }
        (b < 0 ? outside : inside).push(current);
        prev = current;
      }
      for (let j = 2; j < outside.length; j++) kept.push(outside[0]!, outside[j - 1]!, outside[j]!);
      if (!inside.length) break;
      polygon = inside;
    }
    return kept;
  }

  // Keep runs of untouched indices as views until we know the output size.
  const masks = outsideMasks(p, south, north, top, edgeX, gate.direction);
  const indices = index.array;
  const runs: (TypedArray | number[])[] = [];
  let start = 0;
  for (let i = 0; i < index.count; i += 3) {
    const ia = indices[i]!, ib = indices[i + 1]!, ic = indices[i + 2]!;
    const ma = masks[ia]!, mb = masks[ib]!, mc = masks[ic]!;
    if (ma & mb & mc) continue;
    if (start < i) runs.push(indices.subarray(start, i));
    start = i + 3;
    if (!(ma | mb | mc)) continue;
    const kept = clip(ia, ib, ic);
    if (kept.length) runs.push(kept);
  }
  if (!start) return source;
  if (start < index.count) runs.push(indices.subarray(start));
  if (!runs.length) return null;

  // Match Three's setIndex(number[]) width, including its reserved 65535.
  const count = runs.reduce((sum, run) => sum + run.length, 0);
  const wide = p.count + extra[pos]!.length / 3 > 65535 && runs.some(run => run.some(i => i >= 65535));
  const output = wide ? new Uint32BufferAttribute(count, 1) : new Uint16BufferAttribute(count, 1);
  let offset = 0;
  for (const run of runs) {
    output.array.set(run, offset);
    offset += run.length;
  }
  const result = new BufferGeometry().setIndex(output);
  for (const [j, [name, attr]] of attrs.entries()) {
    const n = attr.itemSize;
    const target = new BufferAttribute(new (attr.array.constructor as TypedArrayConstructor)(attr.count * n + extra[j]!.length), n, attr.normalized);
    // The GLBs use packed floats and unsigned normalized colors. Interleaved
    // attributes and signed normalized minima need the component conversion.
    if (attr instanceof BufferAttribute && (!attr.normalized || attr.array instanceof Uint16Array || attr.array instanceof Uint8Array)) {
      target.array.set(attr.array);
    } else {
      for (let i = 0; i < attr.count; i++) {
        for (let k = 0; k < n; k++) target.setComponent(i, k, attr.getComponent(i, k));
      }
    }
    extra[j]!.forEach((value, i) => target.setComponent(attr.count + Math.floor(i / n), i % n, value));
    result.setAttribute(name, target);
  }
  return result;
}

export function openGardenGates(model: Group, zone: string, ox: number, oz: number) {
  const gates = gardenGates.filter(gate => gate.zone === zone);
  if (!gates.length) return;
  model.traverse(node => {
    if (!(node instanceof Mesh) || !node.visible) return;
    for (const gate of gates) {
      const balcony = zone === "DYERS_DOGLEG" && /^bz22_dogleg_(timber|cloth)$/.test(node.material.name);
      const geometry = carve(node.geometry, gate, ox, oz, balcony);
      if (!geometry) {
        node.visible = false;
        break;
      }
      node.geometry = geometry;
    }
  });
}

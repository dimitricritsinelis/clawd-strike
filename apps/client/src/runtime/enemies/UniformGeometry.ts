import { BufferAttribute, BufferGeometry, Float32BufferAttribute, type SkinnedMesh, type TypedArrayConstructor } from "three";

type Clothing = {
  points: number[];
  uv: number[];
  joints: number[];
  indices: number[];
  finish: number[];
  weights: number[];
  normals?: number[];
};

/** Assemble the actual skinned silhouette, including sparse glove morphs.
 * Retired vertices must leave the support cloud as well as the draw list,
 * otherwise a discarded pack or hood will still prop up a falling body. */
function joinUniform(mesh: SkinnedMesh, keep: number[], clothing: Clothing,
  positions: Float32Array, rifleTriangles: number): BufferGeometry {
  const base = mesh.geometry;
  const { points, uv, joints, indices, finish, weights } = clothing;
  const budget = (mesh.name === "Raider_High" ? 28000 : 8000) - rifleTriangles;
  if (keep.length + indices.length > budget * 3) {
    throw new Error(`${mesh.name} uniform exceeds its triangle budget: ${(keep.length + indices.length) / 3} > ${budget}`);
  }
  const used = new Int32Array(base.getAttribute("position").count).fill(-1);
  for (const i of keep) used[i] = 0;
  let start = 0;
  for (let i = 0; i < used.length; i++) if (used[i] === 0) used[i] = start++;
  const count = start + points.length / 3;
  const combine = (attribute: BufferAttribute, values?: ArrayLike<number>, source = attribute.array) => {
    const size = attribute.itemSize;
    const Constructor = attribute.array.constructor as TypedArrayConstructor;
    const array = new Constructor(count * size);
    for (let i = 0; i < used.length; i++) {
      const target = used[i]!;
      if (target < 0) continue;
      for (let j = 0; j < size; j++) array[target * size + j] = source[i * size + j]!;
    }
    if (values) array.set(values, start * size);
    return new BufferAttribute(array, size, attribute.normalized);
  };
  const result = new BufferGeometry();
  let normal: ArrayLike<number> | undefined = clothing.normals;
  if (!normal) {
    const trim = new BufferGeometry();
    trim.setAttribute("position", new Float32BufferAttribute(points, 3));
    trim.setIndex(indices);
    trim.computeVertexNormals();
    normal = trim.getAttribute("normal").array;
  }
  const values = { position: points, normal, uv, skinIndex: joints, skinWeight: weights };
  for (const [name, value] of Object.entries(values)) {
    result.setAttribute(name, combine(base.getAttribute(name) as BufferAttribute, value, name === "position" ? positions : undefined));
  }
  const fabric = new Uint8Array(count);
  fabric.set(finish, start);
  result.setAttribute("fabric", new BufferAttribute(fabric, 1, true));
  for (const name of ["position", "normal"] as const) {
    const morphs = base.morphAttributes[name];
    if (morphs) result.morphAttributes[name] = morphs.map(m => combine(m as BufferAttribute));
  }
  result.morphTargetsRelative = base.morphTargetsRelative;
  result.userData.donorCount = start;
  result.setIndex([...keep.map(i => used[i]!), ...indices.map(i => start + i)]);
  return result;
}

// Keep the authored finger deltas and the complete rolling contact patch.
// The irregular top of the boot is covered by the shaped shaft. A higher
// cut carries part of the original baggy cuff through the new gaiters.
export function fitExtremities(mesh: SkinnedMesh, clothing: Clothing, regular: boolean): BufferGeometry {
  const { index, attributes } = mesh.geometry;
  const position = attributes.position!, bone = attributes.skinIndex!, weight = attributes.skinWeight!;
  const keep: number[] = [], fitted = new Uint8Array(position.count);
  const positions = new Float32Array(position.array);
  for (let i = 0; i < position.count; i++) {
    const joint = mesh.skeleton.bones[bone.getX(i)]!.name;
    const y = position.getY(i);
    if (joint.startsWith("Hand_") && weight.getX(i) > .999) fitted[i] = 1;
    if (y > .222) continue;
    fitted[i] = 2;
    // A high, square toe box on the assault boot. The lighter field
    // boot has a sloped vamp. Leave the entire welt and outsole alone.
    const x = position.getX(i);
    if (x > .12 && y > .043 && y < .145) {
      const lift = Math.sin(Math.PI * (y - .043) / .102) * Math.min(1, (x - .12) / .07);
      positions[3 * i + 1] = y + lift * (regular ? .014 : -.008);
    }
  }
  const source = index!.array;
  for (let i = 0; i < source.length; i += 3) {
    const a = source[i]!, b = source[i + 1]!, c = source[i + 2]!;
    if (fitted[a] && fitted[a] === fitted[b] && fitted[b] === fitted[c]) keep.push(a, b, c);
  }
  // Reserve the full rifle allowance. Removing hidden parts from the
  // carbine must not silently increase the clothing budget.
  return joinUniform(mesh, keep, clothing, positions, regular ? 3280 : 3800);
}

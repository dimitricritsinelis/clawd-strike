import {
  BufferGeometry, Color, DataTexture, DoubleSide, Float32BufferAttribute, LinearFilter,
  LinearMipmapLinearFilter, MeshStandardMaterial, Vector3,
} from "three";
import { DeterministicRng } from "../../utils/Rng";
import type { Face } from "./courtGeometry";

// The two halves of this small mask describe a pointed leaf and a rounder
// bract. Material tint comes from the stem. Neutral UVs at (0,0) preserve
// the palm and herb silhouettes already in the same shadow-casting batch.
export function gardenMaterial() {
  const size = 128;
  const data = new Uint8Array(size * size * 2 * 4);
  for (let y = 0; y < size; y++) {
    const t = (y + 0.5) / size;
    for (let x = 0; x < size * 2; x++) {
      const bract = x >= size;
      const u = (bract ? (x - size + 0.5) / size : (x - 16 + 0.5) / (size - 16)) * 2 - 1;
      const edge = Math.sin(t * Math.PI) ** (bract ? 0.51 : 0.76) * (1 - t * (bract ? 0.14 : 0.34));
      const midrib = u - 0.074 * Math.sin(6 * t);
      const d = Math.abs(midrib) / Math.max(0.03, edge);
      const vein = Math.pow(Math.max(0, Math.cos(42 * (t - Math.abs(midrib) * 0.246))), 8);
      const value = 0.67 + 0.19 * t + 0.09 * vein + 0.06 * Math.cos(4 * u);
      const index = (y * size * 2 + x) * 4;
      const neutral = x < 12;
      const light = neutral ? 255 : Math.min(255, (value + (d < 0.041 ? 0.28 : 0)) * 255);
      data[index] = data[index+1] = data[index+2] = light;
      data[index+3] = neutral || d < 1 + 0.019 * Math.sin(101 * t) ? 255 : 0;
    }
  }
  const map = new DataTexture(data, size * 2, size);
  map.name = "garden-leaf-and-bract";
  map.magFilter = LinearFilter;
  map.minFilter = LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  const m = new MeshStandardMaterial({ map, vertexColors: true, side: DoubleSide, alphaTest: 0.43, roughness: 0.81 });
  m.name = "court_leaves";
  // Thin leaves transmit some warm light on their reverse face. The bark
  // and the woody stems use the neutral corner, with no transmission.
  m.onBeforeCompile = shader => {
    shader.fragmentShader = shader.fragmentShader.replace("#include <aomap_fragment>", `
      #include <aomap_fragment>
      #if NUM_DIR_LIGHTS > 0
        float throughLeaf = max(0., -dot(normal, directionalLights[0].direction));
        reflectedLight.indirectDiffuse += diffuseColor.rgb * vec3(.24,.219,.14)
          * throughLeaf * step(.001, vMapUv.x);
      #endif
    `);
  };
  return m;
}

export function cascade(f: Face, x: number, y: number, z: number, width: number, fall: number, seed: number, flowers = true) {
  const rng = new DeterministicRng(seed);
  const positions: number[] = [];
  const colors: number[] = [];
  const uv: number[] = [];
  const indices: number[] = [];
  function leaf(origin: Vector3, length: number, angle: number, color: Color, bract = false) {
    const across = new Vector3(Math.cos(angle), Math.sin(angle), rng.range(-0.41, 0.41));
    const along = new Vector3(-across.y, across.x, rng.range(-0.54, 0.65));
    const start = positions.length / 3;
    for (const side of [-1, 0, 1]) {
      for (const t of [0, 1]) {
        const p = origin.clone().addScaledVector(across, side * length * (bract ? 0.486 : 0.391))
          .addScaledVector(along, length * t);
        p.z -= length * (Math.abs(side) * 0.161 + t * 0.086);
        const light = (t ? 1.16 : 0.67) * (side === 0 ? 1 : 0.81);
        positions.push(p.x, p.y, p.z);
        colors.push(color.r * light, color.g * light, color.b * light);
        uv.push(bract ? 0.75 + side * 0.248 : 0.28125 + side * 0.214, t);
      }
    }
    for (const i of [start, start + 2]) indices.push(i, i+2, i+1, i+1, i+2, i+3);
  }

  // Let a few long stems lead each trailing group instead of distributing
  // flowers uniformly along the entire ledge.
  const stems = Math.ceil(width * 8.8);
  const rose = ["#c32655", "#e34668", "#b61f56", "#da3068"][Math.abs(Math.round(seed)) % 4]!;
  const arch = rng.range(-0.19, 0.19);
  for (let i = 0; i < stems; i++) {
    const u = (i + 0.5) / stems;
    const length = fall * (0.19 + 0.81 * Math.abs(2 * u - 1) ** 2) * rng.range(0.52, 1.16);
    const phase = rng.range(0, Math.PI * 2);
    const start = y + rng.range(0.015, 0.176);
    const origin = x + width * (u - 0.5);
    const front = z + rng.range(-0.042, 0.09);
    const tone = new Color(rose).offsetHSL(rng.range(-0.031, 0.018), 0, rng.range(-0.021, 0.045));
    let previous = new Vector3(origin, y - 0.099, z - 0.122);
    for (let v = 0; v <= length; v += 0.062) {
      const p = new Vector3(origin + 0.08 * Math.sin(phase + v * 4) + arch * v,
        start - v, front + Math.min(0.11, v * 0.62) + Math.sin(phase + v * 5) * 0.051);
      // Anchor the first stem inside the planter. Neutral UVs keep this
      // woody ribbon solid where the surrounding cutout leaves separate.
      const index = positions.length / 3;
      for (const p0 of [previous, p]) {
        for (const sign of [-1,1]) {
          positions.push(p0.x + sign * 0.005, p0.y, p0.z + sign * 0.002);
          colors.push(0.079, 0.083, 0.017);
          uv.push(0, 0);
        }
      }
      indices.push(index,index+1,index+2,index+1,index+3,index+2);
      previous = p.clone();
      const size = rng.range(0.132, 0.238) * Math.min(1, length + 0.76 - v);
      const green = new Color().setHSL(rng.range(0.196, 0.271), rng.range(0.43, 0.71), rng.range(0.065, 0.193));
      leaf(p, size, 2.1 + Math.sin(phase + v * 34), green);
      leaf(p, size * 0.938, -2.1 + Math.cos(phase + v * 26), green.clone().multiplyScalar(0.79));
      if (flowers && Math.sin(phase + v * 13) + rng.next() > 0.63) {
        p.z += size * 0.24;
        for (let n = 0; n < 3; n++) {
          leaf(p, size * 0.59, phase + n * 2.094, tone.clone().multiplyScalar(rng.range(0.72, 1.55)), true);
        }
        leaf(p, size * 0.153, phase, new Color("#ffd87e"), true);
      }
    }
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(positions, 3));
  g.setAttribute("color", new Float32BufferAttribute(colors, 3));
  g.setAttribute("uv", new Float32BufferAttribute(uv, 2));
  g.setIndex(indices);
  g.computeVertexNormals();
  f.colored("courtLeaves", g);
}

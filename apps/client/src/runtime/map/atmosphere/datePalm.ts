import { BufferGeometry, Color, CylinderGeometry, Float32BufferAttribute, Vector3 } from "three";
import { DeterministicRng } from "../../utils/Rng";
import { type Batches } from "./buildStreetAtmosphere";
import { face, stone, wood } from "./courtGeometry";

// Close terrace palms are seen against both sky and plaster, including from
// directly below. Folded leaflets share the garden draw and cast real shadows.
export function datePalm(
  batches: Batches, x: number, y: number, z: number, seed: number, height: number,
  setting: "terrace" | "garden" = "terrace",
) {
  const f = face(batches, x, y, z, [0, -1]);
  const rng = new DeterministicRng(seed);
  const positions: number[] = [];
  const colors: number[] = [];
  function triangle(a: Vector3, b: Vector3, c: Vector3, tint: Color, tip = 1) {
    positions.push(a.x,a.y,a.z, b.x,b.y,b.z, c.x,c.y,c.z);
    colors.push(tint.r,tint.g,tint.b, tint.r,tint.g,tint.b, tint.r*tip,tint.g*tip,tint.b*tip);
  }
  const garden = setting === "garden";
  if (!garden) {
    f.add(stone, "#c99b69", new CylinderGeometry(0.47, 0.36, 0.46, 12).translate(0, 0.23, 0));
    f.add(stone, "#f4d297", new CylinderGeometry(0.508, 0.49, 0.106, 12).translate(0, 0.456, 0));
    f.add(wood, "#442b1c", new CylinderGeometry(0.427, 0.44, 0.041, 12).translate(0, 0.497, 0));
  }

  // Old leaf bases form interlocking, staggered scales. The crown leans
  // out over the terrace so the back of the tree clears the masonry.
  const rings = Math.ceil(height * 8);
  const sectors = garden ? 11 : 8;
  // Open-garden trunks follow the vertical cover volumes throughout.
  const axis = (t: number) => garden
    ? new Vector3(0, t * height, 0)
    : new Vector3(-0.17 * t, 0.48 + t * height, 0.47 * t * (1.6 - 0.6 * t));
  const around = (a: number, r = 1) => new Vector3(Math.cos(a) * r, 0, Math.sin(a) * r);
  const bark = (i: number, j: number, lift = 0) => {
    const t = i / rings;
    const angle = (j + i * 0.5) * Math.PI * 2 / sectors;
    const p = axis(t).add(around(angle, 0.175 + 0.076 * t ** 5 + lift));
    if (garden) p.y += 0.026 * Math.sin(angle * 3 + i * 0.734);
    return p;
  };
  for (let i = 0; i < rings; i++) {
    for (let j = 0; j < sectors; j++) {
      const a = bark(i, j), b = bark(i, j + 1), c = bark(i + 1, j), d = bark(i + 1, j - 1);
      const relief = garden ? rng.range(0.011, 0.023) : rng.range(0.01, 0.035);
      const top = bark(i + 1, j, relief + 0.036 * (i / rings) ** 4);
      const umber = new Color("#9b683e").multiplyScalar(rng.range(0.62, 1.39));
      triangle(a, b, top, umber, garden ? 1.167 : 1.3);
      triangle(a, top, c, umber, 0.48);
      triangle(b, c, top, umber, 0.58);
      triangle(a, c, d, umber.multiplyScalar(garden ? 0.774 : 0.51));
    }
  }
  const barkVertices = positions.length / 3;
  const heart = axis(1);
  const up = new Vector3(0, 1, 0);
  // Spiral emergence avoids synchronized tiers. Older fronds sweep down;
  // fresh central stems are shorter, lighter and more upright.
  for (let i = 0; i < 24; i++) {
    const age = i / 23;
    const heading = i * 2.4 + seed + rng.range(-0.12, 0.12);
    const radial = around(heading), across = around(heading + Math.PI / 2);
    const length = (2.51 - 1.63 * age ** 2) * rng.range(0.87, 1.09);
    // The open bed has room for the full circumference of the crown.
    const span = garden ? length * 1.31
      : Math.min(length, radial.z < 0 ? 0.93 / -radial.z : length, radial.x > 0 ? 2.16 / radial.x : length);
    const lift = rng.range(1.15, 1.77) + 0.78 * age;
    const drop = 2.74 - 2.1 * age + rng.range(-0.14, 0.15);
    const twist = rng.range(-0.27, 0.27);
    const leaf = new Color(i % 3 ? "#829039" : "#54763c").multiplyScalar(0.65 + age * 0.59);
    const stem = (t: number) => heart.clone()
      .addScaledVector(radial, span * (1 - 0.16 * t) * t)
      .addScaledVector(up, lift * t - drop * t * t + 0.16 * age)
      .addScaledVector(across, twist * t * t);
    const steps = 27 + i % 5;
    const edge = (j: number, side: number) => stem(j / steps)
      .addScaledVector(across, side * (0.044 - 0.04 * j / steps));
    const vein = new Color("#a29040").multiplyScalar(rng.range(0.57, 1.12));
    for (let j = 0; j < steps; j++) {
      const a = edge(j, -1), b = edge(j, 1), c = edge(j + 1, -1), d = edge(j + 1, 1);
      triangle(a, b, c, vein);
      triangle(b, d, c, vein);
      if (j < 3 || j >= steps - 1) continue;
      for (const side of [-1, 1]) {
        const t = j / steps;
        const width = (0.08 + Math.sin(t * Math.PI) * 0.35) * rng.range(0.81, 1.16);
        const base = t + side * 0.007 + rng.range(-0.006, 0.006);
        const root = stem(base);
        const reach = rng.range(0.088, 0.14);
        const sweep = rng.range(0.61, 1.11) - twist * side;
        const mid = stem(base + reach * 0.46).addScaledVector(across, side * width * 0.65)
          .addScaledVector(up, width * (0.11 - sweep * 0.41));
        const tip = stem(base + reach).addScaledVector(across, side * width)
          .addScaledVector(up, -width * sweep);
        const lip = mid.clone().addScaledVector(radial, 0.049).addScaledVector(up, 0.019);
        const tint = leaf.clone().multiplyScalar(rng.range(0.67, 1.27));
        triangle(root, mid, lip, tint, 1.28);
        triangle(mid, tip, lip, tint, 1.2);
        triangle(root, lip, stem(base + 0.026), tint, 0.82);
      }
    }
  }

  // Fine drooping fruit sprays under the oldest leaves conceal the crown joint.
  for (let i = 0; i < 5; i++) {
    const radial = around(i * 1.26 + 0.45);
    const neck = heart.clone().addScaledVector(radial, 0.31);
    const top = heart.clone().addScaledVector(radial, 0.45).addScaledVector(up, -0.22);
    triangle(heart, neck, top, new Color("#926635"));
    for (let j = 0; j < 6; j++) {
      const end = top.clone().add(around(j * 1.047, 0.124)).addScaledVector(up, -rng.range(0.23, 0.52));
      const fruit = new Color(j % 2 ? "#b57025" : "#8e461a");
      for (let k = 0; k < 6; k++) {
        const p = top.clone().lerp(end, k / 6);
        const bottom = p.clone().addScaledVector(up, -0.084);
        const a = p.clone().add(around(k, 0.04)), b = p.clone().add(around(k + 2, 0.04));
        const c = p.clone().add(around(k + 4, 0.04));
        triangle(a, b, bottom, fruit, 0.47);
        triangle(b, c, bottom, fruit, 0.68);
        triangle(c, a, bottom, fruit, 0.55);
      }
    }
  }
  const tree = new BufferGeometry();
  tree.setAttribute("position", new Float32BufferAttribute(positions, 3));
  tree.setAttribute("color", new Float32BufferAttribute(colors, 3));
  tree.computeVertexNormals();
  // The lower scar edges remain crisp. Blend their faces toward the
  // contour on eye-level trunks to keep scale patterns out of silhouette.
  if (garden) {
    const normals = tree.getAttribute("normal"), p = tree.getAttribute("position");
    const n = new Vector3(), radial = new Vector3();
    for (let i = 0; i < barkVertices; i++) {
      n.fromBufferAttribute(normals, i);
      radial.fromBufferAttribute(p, i).setY(0).normalize();
      if (n.dot(radial) < 0) radial.negate();
      n.lerp(radial, 0.5).normalize();
      normals.setXYZ(i, n.x, n.y, n.z);
    }
  }
  f.colored("courtLeaves", tree);
}

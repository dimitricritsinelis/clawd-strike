import {
  CatmullRomCurve3, Color, CylinderGeometry, Float32BufferAttribute, LatheGeometry,
  PlaneGeometry, TubeGeometry, Vector2, Vector3,
} from "three";
import { box } from "./buildStreetAtmosphere";
import { bronze, glaze, iron, walnut, wood, type Face } from "./courtGeometry";

export const indigo = "#264670";
export const saffron = "#dd9737";
export const madder = "#ac3331";
export const verdigris = "#247571";
const silk = "#e4c899";
const brass = "#c59252";

// Run the warp over the rod and gather it into longitudinal folds. Two
// narrow rows of undyed linen follow the actual pleats near the selvedge.
export function drape(f: Face, x: number, y: number, z: number,
  width: number, length: number, tint: string) {
  const rows = [0, 0.04, 0.42, 0.81, 0.85, 0.88, 0.91, 0.93, 1];
  const cols = 12;
  const g = new PlaneGeometry(width, length, cols, rows.length - 1);
  const p = g.getAttribute("position");
  const colors = new Float32Array(p.count * 3);
  const phase = x * 4.8 + length;
  for (let i = 0; i < p.count; i++) {
    const u = (i % (cols + 1)) / cols;
    const row = Math.floor(i / (cols + 1));
    const t = rows[row]!;
    const fold = Math.sin(19 * u + phase + t * 0.56) + Math.cos(22 * u + t * 1.1) * 0.41;
    const drift = t * t * Math.sin(phase + t + u);
    p.setXYZ(i, x + width * (u - 0.5) * (1 - 0.047 * t) + drift * 0.052,
      y + 0.015 - length * t - t * (fold * 0.026 + u * 0.031),
      z + (row ? 0.047 : 0) + fold * (0.005 + 0.035 * t) + drift * 0.058);
    const border = row === 4 || row === 5 || (row === 7 && i % 2 === 1);
    const pigment = new Color(border ? silk : tint);
    pigment.multiplyScalar((0.83 + fold * 0.14) * (row === 0 ? 0.61 : 1));
    pigment.toArray(colors, i * 3);
  }
  g.setAttribute("color", new Float32BufferAttribute(colors, 3));
  g.computeVertexNormals();
  f.colored("cloth", g);
}

export function sampleRail(f: Face, width: number, lengths: number[], dyes: string[], depth: number) {
  const pitch = width / dyes.length;
  for (const side of [-1, 1]) {
    const x = side * (width / 2 + 0.048);
    f.block(wood, walnut, 0.074, 0.28, 0.076, x, -0.073, 0.037);
    f.block(iron, bronze, 0.055, 0.061, depth + 0.046, x, 0, depth / 2);
    f.add(iron, brass, box(0.034, Math.hypot(depth, 0.182), 0.032)
      .rotateX(Math.atan2(depth, 0.182)).translate(x, -0.094, depth / 2));
  }
  f.add(wood, "#9e693e", new CylinderGeometry(0.038, 0.038, width + 0.294, 8)
    .rotateZ(Math.PI / 2).translate(0, 0, depth));
  dyes.forEach((tint, i) => drape(f, pitch * (i + 0.5) - width / 2, 0, depth, pitch * 0.916, lengths[i]!, tint));
}

// Tied skeins on a wall rail inside the dye shops. A shallow open bowl and
// the wet meniscus sit below each bundle on a common work shelf.
export function dyeShelf(f: Face, colors: string[]) {
  const width = colors.length * 0.46;
  f.block(wood, walnut, width + 0.13, 0.08, 0.29, 0, 0, 0.145);
  f.block(wood, walnut, width + 0.13, 0.092, 0.199, 0, 1.148, 0.099);
  for (const side of [-1, 1]) {
    f.block(wood, walnut, 0.085, 1.446, 0.181, side * width / 2, 0.492, 0.091);
    f.block(iron, bronze, 0.094, 0.04, 0.201, side * width / 2, 1.074, 0.102);
  }
  colors.forEach((tint, i) => {
    const x = (i + 0.5) * 0.46 - width / 2;
    const h = 0.99 - 0.048 * (i % 3);
    const loop = new CatmullRomCurve3([
      new Vector3(0, h, 0), new Vector3(0.034, h - 0.118, 0.014),
      new Vector3(0.089, 0.49, 0.031), new Vector3(0, 0.374, 0.037),
      new Vector3(-0.089, 0.49, 0.025), new Vector3(-0.034, h - 0.118, -0.014),
    ], true);
    f.add("cloth", tint, new TubeGeometry(loop, 16, 0.039, 5, true).translate(x, 0, 0.134));
    f.add(iron, brass, new CylinderGeometry(0.082, 0.086, 0.036, 9)
      .scale(1, 1, 0.772).translate(x, h - 0.113, 0.134));
    f.block(iron, bronze, 0.019, 1.12 - h, 0.019, x, h + (1.12 - h) / 2, 0.134);
    const bowl = [[0.062, 0.04], [0.118, 0.118], [0.109, 0.228], [0.119, 0.258], [0.101, 0.258], [0.094, 0.211]];
    f.add(glaze, i % 2 ? "#c0783e" : "#d5aa79",
      new LatheGeometry(bowl.map(([r, y]) => new Vector2(r, y)), 10).translate(x, 0, 0.148));
    f.add(glaze, tint, new CylinderGeometry(0.099, 0.087, 0.028, 10).translate(x, 0.211, 0.148));
  });
}

// The two sail meshes in the Souk GLB have different catenaries. Fit the
// 23 cm woven borders to their measured edges and fold over the piping.
// The centre of each sail stays open to the original cream linen.
export function sailHems(f: Face, sag: number, dye: string) {
  const turns = [[-0.004, -0.012], [-0.009, 0.034], [0.035, 0.051],
    [0.081, 0.056], [0.123, 0.058], [0.159, 0.059], [0.23, 0.06]] as const;
  for (const side of [-1, 1]) {
    const cols = 40;
    const strip = new PlaneGeometry(12, 0.23, cols, turns.length - 1);
    const p = strip.getAttribute("position");
    const colors = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) {
      const t = (i % (cols + 1)) * 2 / cols - 1;
      const row = Math.floor(i / (cols + 1));
      const [inset, fold] = turns[row]!;
      const drop = sag * (1 - t * t) * (1 - 0.06 * t * t);
      p.setXYZ(i, t * 6, -drop - fold, side * (1.6 - inset));
      new Color(row === 3 || row === 5 ? silk : dye).toArray(colors, i * 3);
    }
    strip.setAttribute("color", new Float32BufferAttribute(colors, 3));
    strip.computeVertexNormals();
    f.colored("cloth", strip);
    f.block(wood, walnut, 0.13, 0.167, 3.43, 5.944 * side, -0.038, 0);
    for (const z of [-1.58, 1.58]) {
      f.block(wood, "#a46c34", 0.251, 0.297, 0.142, 5.887 * side, -0.102, z);
      f.block(iron, bronze, 0.295, 0.063, 0.163, 5.871 * side, -0.129, z);
    }
  }
}

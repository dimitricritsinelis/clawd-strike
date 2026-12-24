import { Color, CylinderGeometry, Float32BufferAttribute, LatheGeometry, SphereGeometry, Vector2, Vector3 } from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { box, tube } from "./buildStreetAtmosphere";
import { bronze, glaze, iron, walnut, wood, type Face } from "./courtGeometry";
import { DeterministicRng } from "../../utils/Rng";

const flax = "#e6c895";
const madder = "#a73627";
const indigo = "#284969";
const saffron = "#da923b";
const jade = "#31776b";
const brass = "#dfac59";

// A bundle has a rounded fold, compressed edges and a pair of woven bands.
// Small offsets keep stacks irregular while the contact heights stay exact.
function stack(f: Face, x: number, z: number, width: number, tones: string[], seed: number) {
  const rng = new DeterministicRng(seed);
  let y = 0;
  for (const tint of tones) {
    const h = rng.range(0.059, 0.085);
    const w = width * rng.range(0.94, 1.02);
    const u = x + rng.range(-0.019, 0.019);
    const depth = z + rng.range(-0.019, 0.019);
    const roll = rng.range(-0.072, 0.072);
    const fold = new RoundedBoxGeometry(w, h, 0.427, 1, 0.027);
    const p = fold.getAttribute("position");
    const colors = new Float32Array(p.count * 3);
    const dye = new Color(tint);
    for (let i = 0; i < p.count; i++) {
      const t = p.getY(i) / h + 0.5;
      const light = 0.54 + 0.46 * t + 0.06 * Math.cos(p.getX(i) * 34);
      dye.clone().multiplyScalar(light).toArray(colors, 3 * i);
    }
    fold.setAttribute("color", new Float32BufferAttribute(colors, 3));
    f.colored("cloth", fold.rotateY(roll).translate(u, y + h / 2, depth));
    for (const offset of [-0.068, -0.092]) {
      f.add("cloth", tint === flax ? madder : flax,
        box(0.011, h + 0.002, 0.432, w / 2 + offset).rotateY(roll).translate(u, y + h / 2, depth));
    }
    y += h;
  }
}

// The selvedge wraps around a hollow core. Keep the roll base on the
// counter and lean only its upper end. A loose lap casts a seam shadow.
function bolt(f: Face, x: number, z: number, h: number, tint: string, lean: number) {
  const r = 0.126;
  const rows = [[0, 1], [0.075, 1], [0.084, 1.02], [0.098, 1], [0.109, 1],
    [0.831, 1.02], [0.84, 1], [0.856, 1.01], [0.88, 1], [0.89, 1.02],
    [0.93, 1], [0.946, 1], [1, 1], [1.003, 0.36], [1.022, 0.32], [1.022, 0.21], [0.92, 0.21]] as const;
  const g = new LatheGeometry(rows.map(([t, radius]) => new Vector2(radius * r, t * h)), 20);
  const p = g.getAttribute("position");
  const colors: number[] = [];
  for (let i = 0; i < p.count; i++) {
    const row = i % rows.length;
    const t = rows[row]![0];
    const angle = Math.atan2(p.getX(i), p.getZ(i));
    const ripple = 1 + 0.049 * Math.sin(6 * angle + t * 2.3);
    p.setXYZ(i, p.getX(i) * ripple + t * lean, p.getY(i) + 0.012 * t * Math.sin(angle + x), p.getZ(i) * ripple);
    const pattern = row === 2 || row === 3 || row === 6 || row === 7 || row === 10 || row === 11;
    const color = row >= 14 ? walnut : row === 13 || pattern ? flax : row === 9 ? brass : tint;
    const shade = (row === 0 || row === 16 ? 0.41 : 0.87) + 0.23 * Math.cos(angle - 0.55);
    colors.push(...new Color(color).multiplyScalar(shade).toArray());
  }
  g.setAttribute("color", new Float32BufferAttribute(colors, 3));
  g.computeVertexNormals();
  f.colored("cloth", g.translate(x, 0, z));
  f.add("cloth", tint, box(0.054, h * 0.979, 0.019)
    .rotateZ(-Math.atan2(lean, h)).translate(x + lean / 2 - 0.032, h * 0.49, z + 0.124));
}

export function textilesForSale(f: Face, bay: "linen" | "arcade" | "souk") {
  if (bay === "linen") {
    stack(f, -0.477, -0.139, 0.78, [indigo, flax, saffron, madder, indigo, jade, flax], 471);
    stack(f, 0.299, -0.12, 0.634, [madder, jade, flax, indigo], 62);
    bolt(f, 0.81, -0.147, 0.975, madder, -0.102);
    return;
  }
  const sign = bay === "arcade" ? 1 : -1;
  const dyes = bay === "arcade" ? [madder, indigo, saffron] : [jade, madder, indigo];
  for (let i = 0; i < 3; i++) {
    bolt(f, sign * (-0.964 + i * 0.353), -0.113, [1.02, 1.301, 1.158][i]!, dyes[i]!, sign * (i - 0.6) * 0.11);
  }
  stack(f, 0.516 * sign, -0.131, 0.85, [indigo, jade, saffron, flax, madder, flax], 542 * sign);
  for (const [i, tint] of [jade, madder, indigo].entries()) {
    const u = 0.51 * sign + (i - 1) * 0.234;
    const axis = new CylinderGeometry(0.107, 0.107, 0.41, 14).rotateX(Math.PI / 2);
    // Seat the loose lengths on a separate ledge fixed to the back, above the pile.
    f.add("cloth", tint, axis.translate(u, 0.711, -0.314));
    f.add(wood, walnut, new CylinderGeometry(0.029, 0.029, 0.424, 10)
      .rotateX(Math.PI / 2).translate(u, 0.711, -0.314));
  }
  f.block(wood, walnut, 1.011, 0.069, 0.586, 0.516 * sign, 0.57, -0.329);
  for (const dx of [-0.402, 0.402]) f.block(wood, walnut, 0.058, 0.56, 0.082, 0.516 * sign + dx, 0.278, -0.554);
}

export function grainMerchant(f: Face) {
  // The balance, open sacks and wooden scoop already occupy the front counter.
  for (const side of [-1, 1]) f.block(wood, walnut, 0.098, 2.212, 0.404, side * 0.916, 1.106, -1.264);
  const shades = ["#d99b4e", "#b86536", "#e9cc81", "#958542", "#d5b06d", "#bb7a4a", "#ab6040", "#e2be77"];
  const rng = new DeterministicRng(335);
  for (let row = 0; row < 2; row++) {
    const y = 0.994 + row * 0.533;
    f.block(wood, walnut, 1.836, 0.083, 0.613, 0, y, -1.236);
    f.block(wood, "#ad7246", 1.795, 0.147, 0.039, 0, y + 0.101, -0.944);
    f.block(wood, walnut, 1.81, 0.335, 0.078, 0, y + 0.18, -1.508);
    for (let i = 0; i <= 4; i++) {
      const x = (i - 2) * 0.433;
      f.add(wood, "#99603c", box(0.035, 0.167, 0.55).rotateX(0.35).translate(x, y + 0.159, -1.231));
      if (i === 4) break;
      const tint = shades[row * 4 + i]!;
      // Irregular grain ridges taper into the sloped wooden partitions.
      const mound = new SphereGeometry(1, 29, 12, 0, Math.PI * 2, 0, Math.PI / 2);
      const p = mound.getAttribute("position");
      const hues = new Float32Array(p.count * 3);
      const peak = rng.range(0.095, 0.157);
      const grain = new Color(tint);
      for (let j = 0; j < p.count; j++) {
        const h = p.getY(j);
        // Coincident vertices at the peak and seam must agree in height.
        const ripple = 0.002 * Math.sin(83 * p.getX(j) + 41 * p.getZ(j));
        p.setXYZ(j, 0.215 * p.getX(j) + h * 0.018, peak * h * h + ripple,
          0.283 * p.getZ(j) - h * 0.052);
        grain.clone().multiplyScalar(rng.range(0.27, 1.24)).toArray(hues, j * 3);
      }
      mound.computeVertexNormals();
      mound.setAttribute("color", new Float32BufferAttribute(hues, 3));
      f.colored(glaze, mound.rotateX(0.29).translate(x + 0.216, y + 0.204, -1.223));
      f.block(iron, brass, 0.117, 0.056, 0.013, x + 0.216, y + 0.107, -0.916);
      f.block(iron, bronze, 0.067, 0.018, 0.02, x + 0.216, y + 0.107, -0.904);
    }
  }
  f.block(wood, walnut, 1.932, 0.072, 0.521, 0, 2.106, -1.263);
  for (let i = 0; i < 4; i++) {
    const x = i * 0.267 - 0.72;
    const h = 0.094 + i * 0.029;
    f.add(iron, brass, new LatheGeometry([new Vector2(0, 0), new Vector2(0.072, 0),
      new Vector2(0.083, h), new Vector2(0.072, h), new Vector2(0, 0.019)], 14).translate(x, 2.142, -1.191));
    f.add(iron, bronze, tube([new Vector3(x + 0.073, 2.15, -1.19), new Vector3(x + 0.135, 2.14 + h / 2, -1.19),
      new Vector3(x + 0.08, 2.135 + h, -1.19)], 0.012));
  }
  f.block(wood, walnut, 1.785, 0.112, 0.104, 0, 0.541, -1.296);
}

// Cloth bales in the recessed packer's shop are bound for transport.
// Their bases line up with the installed shelf boards, 1.75 m inside.
export function packedBales(f: Face) {
  // Cotton straps cross the unbleached bale on the foreground counter.
  for (const dx of [-0.149, 0.149]) {
    f.add("cloth", indigo, new RoundedBoxGeometry(0.033, 0.257, 0.429, 1, 0.013)
      .translate(-0.515 + dx, 1.071, -0.09));
  }
  f.block(wood, "#b78352", 0.156, 0.104, 0.017, -0.515, 1.066, 0.123);
  f.add(iron, bronze, box(0.059, 0.059, 0.014).rotateZ(Math.PI / 4).translate(-0.515, 1.066, 0.139));
  for (let i = 0; i < 6; i++) {
    const x = (i % 3 - 1) * 0.575;
    const height = i === 1 ? 0.324 : 0.249;
    const bottom = i < 3 ? 1.48 : 2.16;
    const color = [flax, "#cb8d54", "#c2ad83", "#cab47a", "#cfc0a7", "#e3b77b"][i]!;
    const z = -1.743;
    f.add("cloth", color, new RoundedBoxGeometry(0.465, height, 0.184, 1, 0.036)
      .translate(x, bottom + height / 2, z));
    for (const offset of [-0.127, 0.127]) {
      f.add("cloth", i % 2 ? madder : indigo, new RoundedBoxGeometry(0.026, height + 0.006, 0.196, 1, 0.01)
        .translate(x + offset, bottom + height / 2, z));
    }
    f.block(wood, walnut, 0.128, 0.084, 0.018, x, bottom + height / 2, z + 0.093);
    f.block(iron, brass, 0.039, 0.034, 0.02, x, bottom + height / 2, z + 0.105);
  }
}

export function teaCaddies(f: Face) {
  for (let i = 0; i < 9; i++) {
    const topRow = i >= 5;
    const x = topRow ? (i - 6.5) * 0.349 : (i - 2) * 0.311;
    const y = topRow ? 3.29 : 2.79;
    const h = 0.238 + (i * 5 % 4) * 0.027;
    const z = -1.787;
    const tint = [indigo, jade, "#76432d", madder, jade][i % 5]!;
    f.add(glaze, tint, new CylinderGeometry(0.099, 0.096, h, 10).translate(x, y + h/2, z));
    f.add(iron, brass, new CylinderGeometry(0.104, 0.105, 0.037, 10).translate(x, y + h, z));
    f.add(iron, brass, new CylinderGeometry(0.024, 0.018, 0.028, 8).translate(x, y + h + 0.03, z));
    f.add(glaze, flax, box(0.072, 0.072, 0.013).rotateZ(Math.PI / 4).translate(x, y + h/2, z + 0.095));
    f.block(iron, bronze, 0.03, 0.033, 0.012, x, y + h/2, z + 0.106);
  }
}

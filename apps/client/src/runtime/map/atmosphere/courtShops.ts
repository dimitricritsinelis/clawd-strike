import { textilesForSale } from "./merchantGoods";
import { Color, Float32BufferAttribute, CylinderGeometry, LatheGeometry, TorusGeometry, Vector2 } from "three";
import { box, type Batches } from "./buildStreetAtmosphere";
import { bronze, cutStone, face, glaze, iron, limestone, ochre, stone, walnut, wood, type Face } from "./courtGeometry";
import { cascade } from "./courtGarden";
import { portal } from "./courtHall";

const cedar = "#aa7546";
const shade = "#332625";
const teal = "#31817e";
const gilt = "#d6a15c";

function screen(f: Face, width: number, u: number, v: number, depth: number) {
  f.block(wood, shade, width, 1.79, 0.08, u, v + 0.89, depth - 0.14);
  for (let i = -3; i <= 3; i++) {
    const t = i / 8;
    const h = 1.08 + 0.26 * (1 - Math.abs(t * 2) ** 1.7);
    f.block(wood, cedar, 0.027, h, 0.043, u + t * width, v + 0.29 + h / 2, depth - 0.052);
  }
  for (let i = 0; i < 10; i++) {
    f.block(wood, i % 3 ? walnut : cedar, width - 0.08, 0.026, 0.04, u, v + 0.36 + i * 0.11, depth - 0.037);
  }
  const points = Array.from({ length: 17 }, (_, i) => {
    const t = (i - 8) / 8;
    return new Vector2(u + t * (width / 2 - 0.062), v + 1.356 + 0.267 * (1 - Math.abs(t) ** 1.7));
  });
  f.add(wood, walnut, cutStone([...points, new Vector2(u + width / 2, v + 1.79),
    new Vector2(u - width / 2, v + 1.79)], 0.094, 0.008).translate(0, 0, depth));
  f.block(wood, walnut, width, 0.312, 0.096, u, v + 0.155, depth);
  for (const side of [-1, 1]) {
    f.block(wood, cedar, 0.074, 1.796, 0.124, u + side * (width / 2 - 0.033), v + 0.9, depth);
    f.add(wood, cedar, box(0.165, 0.165, 0.038).rotateZ(Math.PI / 4)
      .translate(u + width * side * 0.22, v + 0.15, depth + 0.055));
    f.add(iron, gilt, box(0.084, 0.084, 0.03).rotateZ(Math.PI / 4)
      .translate(u + width * side * 0.22, v + 0.15, depth + 0.08));
  }
}

// Oriel screens stand off a dark inner lining. The side cheeks and carved
// brackets are visible from both cross streets, including directly below.
export function oriel(f: Face, bays: number, depth: number) {
  const width = bays * 0.91;
  for (const side of [-1, 1]) {
    f.block(wood, walnut, 0.118, 1.94, depth, side * (width / 2 - 0.045), 1.05, depth / 2);
    for (let i = 1; i < 7; i++) {
      f.block(wood, cedar, 0.066, 1.81, 0.032, side * (width / 2 + 0.022), 1.07, i * depth / 7);
    }
  }
  for (const [h, extra, thickness, tint] of [[-0.054, 0.07, 0.11, walnut], [0.061, 0.165, 0.132, cedar],
    [0.145, 0.098, 0.045, shade], [0.484, 0.18, 0.061, cedar], [1.99, 0.1, 0.13, cedar],
    [2.135, 0.19, 0.19, walnut], [2.265, 0.49, 0.09, cedar], [2.345, 0.56, 0.084, walnut]] as const) {
    f.block(wood, tint, width + extra, thickness, depth + extra / 2, 0, h, depth / 2 + extra / 4);
  }
  for (let i = 0; i <= bays; i++) {
    const x = (i - bays / 2) * 0.895;
    f.block(wood, walnut, 0.144, 0.83, 0.174, x, -0.463, 0.09);
    f.block(wood, walnut, 0.163, 0.144, depth, x, -0.17, depth / 2);
    f.add(wood, cedar, box(0.116, Math.hypot(depth * 0.75, 0.63), 0.121)
      .rotateX(Math.atan2(depth * 0.75, 0.63)).translate(x, -0.493, depth * 0.4));
    if (i < bays) screen(f, 0.91, (i + 0.5 - bays / 2) * 0.91, 0.166, depth);
  }
  for (let i = 0; i < bays * 7; i++) {
    f.block(wood, cedar, 0.058, 0.164, 0.146, (i + 0.5) * 0.13 - width / 2, 2.136, depth + 0.054);
  }
}

function garden(batches: Batches) {
  const f = face(batches, 22, 3.89, 48, [0, -1]);
  oriel(f, 3, 1.13);
  f.block(stone, ochre, 3.18, 0.335, 0.151, 0, 2.55, 1.292);
  f.block(stone, limestone, 3.23, 0.087, 0.199, 0, 2.75, 1.295);
  for (const side of [-1, 1]) {
    f.block(stone, ochre, 0.165, 0.335, 1.23, side * 1.5, 2.55, 0.62);
    f.block(stone, limestone, 0.195, 0.087, 1.23, side * 1.5, 2.75, 0.62);
  }
  cascade(f, 0.36, 2.87, 1.466, 2.63, 2.74, 317);
  cascade(f, -1.04, 2.837, 1.42, 0.86, 0.64, 103, false);
  // Shaded, shallow trellis above the planted box at the foot of the wall.
  const lower = face(batches, 22, 0, 48, [0, -1]);
  lower.block(stone, ochre, 3.56, 0.182, 0.175, 0, 0.19, 0.091);
  for (const side of [-1, 1]) {
    lower.block(stone, limestone, 0.182, 2.945, 0.17, side * 1.413, 1.475, 0.092);
    lower.block(stone, ochre, 0.244, 0.147, 0.224, side * 1.413, 2.891, 0.119);
  }
  lower.block(stone, limestone, 3.277, 0.11, 0.239, 0, 3.021, 0.123);
  lower.block(wood, walnut, 3.415, 0.157, 0.45, 0, 3.145, 0.23);
  for (let i = -4; i <= 4; i++) lower.block(wood, cedar, 0.095, 0.083, 0.582, i * 0.37, 3.238, 0.288);
  // A carved limestone sun above the existing planted box.
  medallion(lower);
  cascade(lower, -0.761, 3.24, 0.501, 1.255, 0.45, 634, false);
  cascade(lower, 1.21, 3.24, 0.485, 0.7, 0.45, 636);
}

function medallion(f: Face) {
  f.add(stone, ochre, new CylinderGeometry(0.697, 0.733, 0.109, 16).rotateX(Math.PI / 2).translate(0, 1.831, 0.054));
  f.add(glaze, "#265564", new CylinderGeometry(0.61, 0.61, 0.03, 48).rotateX(Math.PI / 2).translate(0, 1.831, 0.112));
  for (const r of [0.649, 0.249]) {
    f.add(stone, limestone, new TorusGeometry(r, 0.046, 7, 40).translate(0, 1.831, 0.129));
  }
  for (let i = 0; i < 12; i++) {
    const angle = i * Math.PI / 6;
    const petal = cutStone([new Vector2(0, 0.231), new Vector2(0.081, 0.432),
      new Vector2(0, 0.596), new Vector2(-0.081, 0.432)], 0.055, 0.009);
    f.add(stone, i % 2 ? limestone : "#ffebbd", petal.rotateZ(angle).translate(0, 1.831, 0.146));
  }
  for (const angle of [0, Math.PI / 4]) f.add(iron, gilt, box(0.25, 0.25, 0.081)
    .rotateZ(angle).translate(0, 1.831, 0.151 + angle * 0.01));
}

export function jug(f: Face, x: number, y: number, z: number, height: number, color: string, narrow: boolean) {
  const neck = narrow ? 0.104 : 0.196;
  const profile = [[0.142, 0], [0.167, 0.048], [0.158, 0.09], [0.262, 0.32], [0.27, 0.508],
    [0.232, 0.646], [neck, 0.787], [neck, 0.927], [neck + 0.03, 0.96], [neck + 0.015, 1],
    [neck - 0.017, 1], [neck - 0.018, 0.852], [0, 0.577]] as const;
  const vessel = new LatheGeometry(profile.map(([r, v]) => new Vector2(r * height, v * height)), 16);
  const paint: number[] = [];
  const pos = vessel.getAttribute("position");
  for (let i = 0; i < pos.count; i++) {
    const foot = Math.min(1, 0.44 + pos.getY(i) / height * 1.8);
    const sky = 0.69 + 0.31 * Math.cos(i / profile.length * Math.PI / 8 + 0.8);
    const tint = new Color(color).multiplyScalar(foot * sky);
    paint.push(tint.r, tint.g, tint.b);
  }
  vessel.setAttribute("color", new Float32BufferAttribute(paint, 3));
  f.colored(glaze, vessel.translate(x, y, z));
  for (const [radius, h] of [[0.269, 0.43], [0.254, 0.582], [neck + 0.012, 0.933]] as const) {
    f.add(glaze, "#e9cb8c", new CylinderGeometry((radius - 0.001) * height, (radius + 0.009) * height,
      height * 0.043, 16, 1, true).translate(x, y + height * h, z));
  }
  if (narrow) f.add(glaze, color, new TorusGeometry(height * 0.155, height * 0.034, 5, 12)
    .scale(0.71, 1.16, 1).translate(x + height * 0.165, y + height * 0.69, z));
}

function ceramicist(f: Face) {
  portal(f, 4.2, false);
  // The installed lattice is recessed 60 cm. Everything on display stays
  // inside the reveal, including the handles and the outer rail.
  f.block(wood, walnut, 3.55, 0.17, 0.565, 0, 1.032, -0.279);
  f.block(wood, cedar, 3.555, 0.078, 0.59, 0, 1.151, -0.283);
  for (const x of [-1.51, 0, 1.51]) f.block(wood, cedar, 0.075, 0.951, 0.237, x, 1.64, -0.479);
  f.block(wood, walnut, 3.51, 0.099, 0.412, 0, 2.08, -0.383);
  const glazes = ["#18436e", "#ffdfad", "#ae573a", teal, "#cf873b", "#335881"];
  for (let i = 0; i < 8; i++) {
    if (i === 2) {
      for (let j = 0; j < 4; j++) {
        const bowl = new LatheGeometry([new Vector2(0.075, 0), new Vector2(0.136, 0.053),
          new Vector2(0.174, 0.135), new Vector2(0.158, 0.132), new Vector2(0, 0.023)], 20);
        f.add(glaze, j % 2 ? "#f8e1a9" : "#375283", bowl.translate(-0.629, 1.19 + j * 0.064, -0.239));
      }
    } else jug(f, (i - 3.5) * 0.419, 1.19, -0.23, [0.697, 0.52, 0.328, 0.43, 0.626, 0.709, 0.381, 0.549][i]!,
      glazes[i % 6]!, i % 3 !== 2);
    if (i !== 2 && i !== 6) jug(f, (i - 3.5) * 0.394, 2.13, -0.36, 0.32 + ((i * 3) % 5) * 0.053, glazes[(i + 3) % 6]!, i % 2 === 1);
  }
  f.block(iron, bronze, 3.52, 0.04, 0.043, 0, 1.293, -0.038);
  for (let i = -3; i <= 3; i++) f.block(iron, gilt, 0.027, 0.167, 0.025, i * 0.509, 1.251, -0.037);
}

export function plantedSill(f: Face, seed: number, flowers: boolean) {
  f.block(stone, limestone, 1.806, 0.117, 0.59, 0, 0, 0.297);
  f.block(wood, walnut, 1.65, 0.257, 0.435, 0, 0.18, 0.27);
  f.block(wood, cedar, 1.705, 0.046, 0.501, 0, 0.313, 0.28);
  for (const side of [-1, 1]) {
    f.block(stone, ochre, 0.131, 0.239, 0.318, side * 0.59, -0.172, 0.162);
    f.block(iron, bronze, 0.054, 0.26, 0.037, side * 0.56, 0.18, 0.497);
  }
  cascade(f, 0, 0.354, 0.401, 1.61, 0.728, seed, flowers);
}

export function buildCourtShops(batches: Batches) {
  // Hang the samples from rails inside the two real shop recesses.
  for (const [x, z, span] of [[23.56, 49.29, 0.78], [35.8, 50.31, 0.95]] as const) {
    const rail = face(batches, x, 2.48, z, [1, 0]);
    for (const side of [-1, 1]) rail.block(iron, bronze, 0.024, 0.326, 0.024, side * (span / 2 - 0.05), 0.16, 0);
  }
  textilesForSale(face(batches, 35, 0.94, 49.95, [-1, 0]), "arcade");
  garden(batches);
  ceramicist(face(batches, 36, 0, 36.1, [-1, 0]));
  oriel(face(batches, 36, 5.319, 36.6, [-1, 0]), 3, 1.02);
  oriel(face(batches, 20, 3.95, 34, [1, 0]), 2, 0.772);
  plantedSill(face(batches, 34.5, 4.21, 32, [0, 1]), 0x328, false);
  plantedSill(face(batches, 24, 5.06, 50.825, [1, 0]), 0x624, true);
  plantedSill(face(batches, 33, 4.2, 30.3, [-1, 0]), 0x865, false);
  plantedSill(face(batches, 36, 7.465, 46, [-1, 0]), 0x495, true);
}

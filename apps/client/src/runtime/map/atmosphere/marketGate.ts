import { Vector2 } from "three";
import { box, type Batches } from "./buildStreetAtmosphere";
import { cutStone, face, glaze, iron, limestone, ochre, stone, walnut, wood, type Face } from "./courtGeometry";

const brass = "#d6a059";
const cedar = "#aa6d40";
const indigo = "#264462";

// LM01 is 80 cm deep, centred on Z77.10. Follow the two measured quadratic
// arcs on both faces. Leave the original spring, opening and north title clear.
function arch(f: Face, title: boolean) {
  for (const side of [-1, 1]) {
    function point(t: number, inset: number) {
      return new Vector2(side * (t * (11 - 4.5 * t) + inset * t),
        6.9 - t * (1 + 1.7 * t) + inset * (1 - 0.68 * t));
    }
    for (let i = 0; i < 18; i++) {
      const a = (i + 0.024) / 18;
      const b = (i + 0.976) / 18;
      // At player eye height a deep north keystone hides the little
      // original BAZAAR plaque, even when the two solids are disjoint.
      const depth = title && i < 2 ? 0.034 : i === 0 || i === 17 ? 0.17 : 0.115;
      const relief = (t: number) => title ? Math.min(0.46, 0.149 + Math.max(t - 0.09, 0) * 2.6) : 0.435;
      const wedge = cutStone([point(a, 0.042), point(b, 0.042),
        point(b, relief(b)), point(a, relief(a))], depth, 0.006);
      f.add(stone, i % 3 ? limestone : "#bd7846", wedge.translate(0, 0, depth / 2));
      if (title && i < 2) continue;
      const filet = cutStone([point(a, relief(a) + 0.01), point(b, relief(b) + 0.01),
        point(b, relief(b) + 0.085), point(a, relief(a) + 0.085)], 0.077);
      f.add(glaze, indigo, filet.translate(0, 0, 0.038));
    }
    for (const [y, w, h] of [[4.24, 0.91, 0.08], [4.35, 1.07, 0.14], [4.46, 1.18, 0.08]] as const) {
      f.block(stone, h === 0.14 ? ochre : limestone, w, h, 0.24, side * 6.964, y, 0.118);
    }
    // Framed hanging kilims on the two wings are supplied by dressMarket.
    for (const x of [4.23, 6.35]) {
      f.block(stone, limestone, 0.27, 1.27, 0.27, side * x, 8.04, 0.073);
      f.block(stone, ochre, 0.352, 0.114, 0.32, side * x, 8.702, 0.111);
      f.add(iron, brass, box(0.176, 0.176, 0.036).rotateZ(Math.PI / 4).translate(side * x, 8.253, 0.22));
    }
  }
}

// Open, shaded timber gallery over the old gate. The road is visible right
// through the arches from each end of the market.
function gallery(f: Face) {
  f.block(wood, walnut, 8.4, 0.244, 1.25, 0, 7.565, 0);
  f.block(wood, cedar, 8.514, 0.086, 1.34, 0, 7.719, 0);
  for (let i = 0; i < 6; i++) {
    const x = (i - 2.5) * 1.594;
    for (const side of [-1, 1]) {
      f.block(wood, walnut, 0.165, 2.05, 0.182, x, 8.773, side * 0.501);
      for (const y of [7.836, 9.132, 9.69]) {
        f.block(wood, cedar, 0.232, 0.132, 0.257, x, y, side * 0.503);
      }
      f.block(iron, brass, 0.174, 0.041, 0.19, x, 9.024, side * 0.5);
      if (i === 5) continue;
      const archHead = Array.from({ length: 13 }, (_, j) => {
        const t = (j - 6) / 6;
        return new Vector2(x + 0.797 + t * 0.733, 9.635 - 0.528 * Math.abs(t) ** 1.7);
      });
      f.add(wood, cedar, cutStone([...archHead, new Vector2(x + 1.53, 9.807),
        new Vector2(x + 0.064, 9.807)], 0.124).translate(0, 0, side * 0.513));
      const raised = i === 2 ? 0.12 : 0;
      f.block(wood, cedar, 1.47, 0.078, 0.118, x + 0.797, 8.379 + raised, side * 0.505);
      for (let j = 0; j < 8; j++) {
        const u = x + 0.168 + j * 0.18;
        f.block(wood, walnut, 0.052, 0.596 + raised, 0.085, u, 8.052 + raised * 0.5, side * 0.51);
        f.add(wood, cedar, box(0.124, 0.124, 0.09).rotateZ(Math.PI / 4).translate(u, 8.08, side * 0.51));
      }
    }
  }
  for (const side of [-1, 1]) {
    f.block(stone, ochre, 2.36, 1.03, 0.8, side * 5.316, 7.962, 0);
    f.block(stone, limestone, 2.275, 0.119, 1.064, side * 5.311, 8.537, 0);
    f.block(wood, cedar, 0.16, 0.084, 1.25, side * 3.985, 9.605, 0);
  }
  f.block(wood, walnut, 8.41, 0.245, 1.262, 0, 9.9, 0);
  for (let i = -16; i <= 16; i++) {
    f.block(wood, cedar, 0.095, 0.167, 1.522, i * 0.25, 9.935, 0);
  }
  f.block(wood, walnut, 8.83, 0.104, 1.644, 0, 10.071, 0);
  for (const side of [-1, 1]) {
    f.add(glaze, "#326d66", box(8.69, 0.11, 0.886).rotateX(side * 0.485).translate(0, 10.329, side * 0.39));
    for (let i = -13; i <= 13; i++) {
      f.add(glaze, "#498677", box(0.045, 0.045, 0.892).rotateX(side * 0.485).translate(i * 0.322, 10.39, side * 0.42));
    }
  }
  f.block(glaze, "#407c71", 8.79, 0.124, 0.164, 0, 10.55, 0);
}

export function buildMarketGate(batches: Batches) {
  arch(face(batches, 27.5, 0, 76.7, [0, -1]), false);
  arch(face(batches, 27.5, 0, 77.5, [0, 1]), true);
  gallery(face(batches, 27.5, 0, 77.1, [0, 1]));
}

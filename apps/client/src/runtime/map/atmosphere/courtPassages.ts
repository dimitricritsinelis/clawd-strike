import { CircleGeometry, LatheGeometry, RingGeometry, Vector2 } from "three";
import { box, type Batches } from "./buildStreetAtmosphere";
import { bronze, cutStone, face, glaze, iron, limestone, ochre, stone, walnut, wood, type Face } from "./courtGeometry";

// A chamfered pier bonded into each flank. The eastern utility cables run
// between the back of the upper course and the plaster, under its moulding.
function pier(f: Face, side: number, width: number, hall: boolean) {
  const course = (base: number, top: number, breadth: number, depth: number, color: string, back = 0) => {
    const w = breadth / 2;
    const bevel = depth * 0.26;
    const section = [
      new Vector2(back, -w), new Vector2(depth - bevel, -w), new Vector2(depth, bevel - w),
      new Vector2(depth, w - bevel), new Vector2(depth - bevel, w), new Vector2(back, w),
    ];
    f.add(stone, color, cutStone(section, top - base).rotateX(Math.PI / 2)
      .rotateY(side === 1 ? Math.PI : 0).translate(side * 2.5, (top + base) / 2 - 4.2, 0));
  };
  course(0, 0.16, width + 0.11, 0.243, ochre);
  course(0.16, 0.48, width + 0.045, 0.21, "#dcb685");
  course(0.48, 0.56, width + 0.10, 0.225, limestone);
  course(0.56, 0.62, width, 0.17, ochre);
  const molding = hall ? 3.56 : side === 1 ? 3.42 : 3.09;
  course(0.62, molding, width - 0.08, 0.134, limestone);
  course(molding, molding + 0.14, width, 0.17, ochre, hall ? 0 : 0.062);
  course(molding + 0.14, 3.85, width - 0.08, 0.134, limestone);
}

// Two-centred pointed arch at the hall, lower elliptical arch at the dyers.
// Each block crosses the full vault. Recessed masonry closes the mortar joints.
function arch(f: Face, hall: boolean) {
  const offset = hall ? 0.66 : 0;
  const depth = hall ? 0.76 : 0.57;
  const radius = 2.11;
  const count = hall ? 10 : 9;
  function curve(r: number, t: number) {
    const angle = (1 - Math.abs(t)) * Math.acos(offset / (r + offset));
    return new Vector2(Math.sign(t) * ((r + offset) * Math.cos(angle) - offset),
      (r + offset) * Math.sin(angle) * (hall ? 1 : 0.79));
  }
  const path = (r: number) => Array.from({ length: 2 * count + 1 }, (_, i) => curve(r, (i - count) / count));
  const backing = hall
    ? [new Vector2(2.5, 0), new Vector2(2.5, 3.19), new Vector2(-2.5, 3.19), new Vector2(-2.5, 0)]
    : path(2.5).reverse();
  f.add(stone, hall ? "#d5b382" : "#966840", cutStone([...path(radius + 0.01), ...backing], depth - 0.11));
  for (let i = -count; i < count; i++) {
    const a = (i + 0.044) / count;
    const b = (i + 0.956) / count;
    const crown = i === -1 || i === 0;
    const accent = crown || (!hall && (i === -count || i === count - 1));
    const tint = hall ? (i % 2 ? limestone : "#d8b57f") : (i % 2 ? "#bc7450" : "#f2d7a4");
    const outer = crown ? 2.54 : 2.486;
    f.add(stone, accent ? "#f3d39a" : tint, cutStone([
      curve(radius, a), curve(radius, b), curve(outer, b), curve(outer, a),
    ], accent ? depth + 0.07 : depth, 0.009));
  }
  for (const side of [-1, 1]) {
    pier(f, side, depth, hall);
    for (const [i, projection] of [0.16, 0.20, 0.244, 0.46].entries()) {
      f.block(stone, i % 2 ? limestone : ochre, projection, 0.122, depth + i * 0.05,
        side * (2.5 - projection / 2), -0.298 + i * 0.12, 0);
    }
  }
  if (hall) {
    f.block(stone, ochre, 5, 0.09, 0.78, 0, 3.225, 0);
    f.block(stone, limestone, 5, 0.13, 0.92, 0, 3.335, 0);
  }
}

// Small barred lights on the stone side of the hall, set back behind the jambs.
function lights(f: Face) {
  for (const u of [-0.57, 0.57]) {
    const arc = (r: number) => Array.from({ length: 13 }, (_, i) =>
      new Vector2(u + r * Math.cos(i * Math.PI / 12), 1.07 + r * Math.sin(i * Math.PI / 12)));
    f.add(wood, "#634633", cutStone([
      new Vector2(u + 0.41, 0), ...arc(0.41), new Vector2(u - 0.41, 0),
    ], 0.045).translate(0, 0, 0.035));
    f.add(stone, limestone, cutStone([...arc(0.52), ...arc(0.4).reverse()], 0.18, 0.007).translate(0, 0, 0.099));
    for (const side of [-1, 1]) {
      f.block(stone, limestone, 0.12, 1.07, 0.19, u + side * 0.46, 0.535, 0.095);
      f.block(stone, ochre, 0.16, 0.08, 0.22, u + side * 0.46, 1.03, 0.11);
    }
    // Keep the bars below a continuous transom. The fanlight spokes meet
    // a dark inner rim instead of ending against the bright stone soffit.
    f.add(glaze, "#cea46f", new CircleGeometry(0.401, 12, 0, Math.PI).translate(u, 1.07, 0.066));
    f.add(wood, walnut, cutStone([...arc(0.406), ...arc(0.354).reverse()], 0.11).translate(0, 0, 0.117));
    for (let i = -2; i <= 2; i++) {
      f.block(iron, bronze, 0.028, 1.07, 0.026, u + i * 0.15, 0.535, 0.127);
      f.add(iron, bronze, box(0.025, 0.365, 0.026, 0, 0.1825).rotateZ(i * Math.PI / 6).translate(u, 1.07, 0.12));
    }
    f.block(wood, walnut, 0.81, 0.075, 0.119, u, 1.07, 0.116);
    f.block(iron, bronze, 0.81, 0.038, 0.025, u, 0.36, 0.146);
  }
  f.block(stone, ochre, 2.21, 0.16, 0.17, 0, -0.15, 0.085);
  f.block(stone, limestone, 2.32, 0.09, 0.27, 0, -0.045, 0.135);
}

function shutters(f: Face, color: string) {
  f.block(wood, "#382419", 1.36, 1.36, 0.06, 0, 0.68, 0.039);
  for (const side of [-1, 1]) {
    f.block(stone, ochre, 0.12, 1.44, 0.145, side * 0.74, 0.72, 0.073);
    for (const x of [0.055, 0.628]) f.block(wood, color, 0.083, 1.34, 0.092, side * x, 0.68, 0.114);
    for (let i = 0; i < 12; i++) {
      f.add(wood, color, box(0.505, 0.096, 0.042).rotateX(-0.52).translate(side * 0.342, 0.168 + i * 0.093, 0.118));
    }
    for (const y of [0.068, 1.295]) {
      f.block(wood, color, 0.56, 0.105, 0.077, side * 0.345, y, 0.108);
      f.block(iron, bronze, 0.25, 0.038, 0.026, side * 0.575, y, 0.166);
    }
  }
  f.block(stone, limestone, 1.8, 0.11, 0.245, 0, -0.055, 0.123);
  f.block(wood, walnut, 1.61, 0.12, 0.18, 0, 1.42, 0.092);
  f.block(stone, limestone, 1.78, 0.085, 0.22, 0, 1.52, 0.11);
}

// Shallow ceramic merchant's case on the souk return. Vessels stay inside
// the shelf edge, with the furthest trim 29 cm from the plaster.
function merchant(f: Face) {
  f.block(wood, "#492e20", 2.04, 1.58, 0.045, 0, 0.79, 0.027);
  for (const side of [-1, 1]) {
    f.block(wood, walnut, 0.115, 1.59, 0.255, side * 0.98, 0.795, 0.13);
    f.block(wood, "#36736b", 0.05, 1.55, 0.035, side * 0.98, 0.775, 0.27);
    f.block(wood, walnut, 0.114, 0.52, 0.078, side * 0.83, -0.39, 0.04);
    f.add(wood, walnut, box(0.093, 0.38, 0.078).rotateX(0.53).translate(side * 0.83, -0.307, 0.144));
  }
  for (const y of [0, 0.55, 1.04, 1.58]) {
    f.block(wood, walnut, 2.09, 0.067, 0.275, 0, y, 0.139);
    f.block(glaze, "#d4a161", 2.04, 0.014, 0.01, 0, y, 0.281);
  }
  f.block(stone, limestone, 2.2, 0.104, 0.29, 0, -0.085, 0.145);
  f.block(wood, "#36736b", 2.22, 0.126, 0.29, 0, 1.676, 0.145);
  const lapis = "#315974", honey = "#dba359", cream = "#f0d59f", teal = "#498d84", clay = "#af5d36";
  const vessel = (u: number, shelf: number, h: number, tint: string, band: string) => {
    const lip = h > 0.35 ? 0.037 : 0.072;
    const low = new Vector2(0.099, h * 0.48);
    const high = new Vector2(0.097, h * 0.57);
    const turn = (color: string, points: Vector2[]) =>
      f.add(glaze, color, new LatheGeometry(points, 12).translate(u, shelf + 0.033, 0.16));
    turn(tint, [new Vector2(0.056, 0), new Vector2(0.088, h * 0.19), low]);
    turn(band, [low, high]);
    turn(tint, [high, new Vector2(0.084, h * 0.72), new Vector2(lip - 0.014, h * 0.86),
      new Vector2(lip, h), new Vector2(lip - 0.012, h), new Vector2(0, h * 0.7)]);
  };
  vessel(-0.75, 0, 0.42, teal, honey);
  vessel(-0.49, 0, 0.24, clay, cream);
  vessel(-0.12, 0, 0.31, cream, lapis);
  vessel(0.14, 0, 0.31, cream, lapis);
  vessel(0.64, 0, 0.39, lapis, honey);
  vessel(-0.75, 0.55, 0.32, cream, teal);
  vessel(0.75, 0.55, 0.32, cream, teal);
  // Three serving plates lean back against the case.
  for (const u of [-0.397, 0, 0.397]) {
    const tilt = 1.29;
    const dish = new LatheGeometry([new Vector2(0, 0), new Vector2(0.08, 0), new Vector2(0.18, 0.037),
      new Vector2(0.18, 0.05), new Vector2(0.11, 0.023), new Vector2(0, 0.023)], 24);
    f.add(glaze, u ? lapis : teal, dish.rotateX(tilt).translate(u, 0.746, 0.108));
    for (const [inner, outer, out] of [[0.16, 0.179, 0.051], [0.044, 0.068, 0.025]] as const) {
      f.add(glaze, honey, new RingGeometry(inner, outer, 24).translate(0, 0, out)
        .rotateX(tilt - Math.PI / 2).translate(u, 0.746, 0.108));
    }
  }
  vessel(-0.77, 1.04, 0.21, clay, cream);
  vessel(-0.54, 1.04, 0.24, clay, cream);
  vessel(-0.21, 1.04, 0.43, lapis, honey);
  vessel(0.07, 1.04, 0.43, teal, honey);
  vessel(0.49, 1.04, 0.26, clay, cream);
  vessel(0.72, 1.04, 0.21, clay, cream);
}

export function buildCourtPassages(batches: Batches): void {
  // Keep the west cable (X17.404), east bunting (X37.885) and corner pipes exposed.
  arch(face(batches, 19.5, 4.2, 38.5, [1, 0]), true);
  arch(face(batches, 36.99, 4.2, 41.5, [-1, 0]), false);
  lights(face(batches, 17.42, 1.48, 41, [0, -1]));
  shutters(face(batches, 18.17, 1.29, 36, [0, 1]), "#94633c");
  merchant(face(batches, 39.14, 0.93, 44, [0, -1]));
  shutters(face(batches, 38.95, 1.33, 39, [0, 1]), "#47796b");
}

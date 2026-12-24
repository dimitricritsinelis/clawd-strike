import { CylinderGeometry, LatheGeometry, SphereGeometry, TorusGeometry, Vector2, Vector3 } from "three";
import { box, tube, type Batches } from "./buildStreetAtmosphere";
import { bronze, cutStone, face, glaze, iron, limestone, ochre, stone, walnut, wood, type Face } from "./courtGeometry";

const bone = "#fff4d9";
const brass = "#d39b52";
const turquoise = "#217875";

// Fit the parabolic heads of the two existing openings. Each dressed wedge
// traverses the trim, with a slightly recessed joint exposing the old stone.
export function portal(f: Face, height: number, hall: boolean) {
  const spring = height * 0.74;
  const width = hall ? 0.48 : 0.31;
  const point = (side: number, t: number, outset: number) => new Vector2(
    side * (1 - t) * (1.8 - 0.216 * t + outset * (1 + t)),
    spring + height * t * (0.36 - 0.10 * t) + outset * t * (2 - t),
  );
  for (const side of [-1, 1]) {
    for (let i = 0; i < 8; i++) {
      const a = (i + 0.045) / 8;
      const b = (i + 0.955) / 8;
      const depth = i === 7 ? 0.31 : 0.255;
      f.add(stone, (i % 2 === 0 || !hall) ? bone : "#cf9357", cutStone([
        point(side, a, 0.005), point(side, b, 0.005), point(side, b, width), point(side, a, width),
      ], depth, 0.009).translate(0, 0, depth / 2));
    }
    for (const r of [0.035, width + 0.025]) {
      const path = Array.from({ length: 13 }, (_, i) => {
        const p = point(side, i / 12, r);
        return new Vector3(p.x, p.y, 0.258);
      });
      f.add(stone, limestone, tube(path, 0.034, 6));
    }
    const x = side * (1.8 + width / 2);
    const step = spring / 10;
    for (let i = 0; i < 10; i++) {
      f.block(stone, i % 3 === 1 ? limestone : bone, width, step - 0.009, 0.197, x, step * (i + 0.5), 0.1);
    }
    for (const [y, h, extra] of [[0.17, 0.34, 0.066], [0.37, 0.08, 0.092], [spring - 0.16, 0.16, 0.03],
      [spring - 0.06, 0.09, 0.12], [spring + 0.018, 0.066, 0.19]] as const) {
      f.block(stone, extra > 0.11 ? bone : limestone, width + extra, h, 0.275, x, y, 0.014 + extra * 0.06 + 0.126);
    }
    if (hall) {
      for (const dx of [-0.132, 0.132]) {
        f.add(stone, bone, new CylinderGeometry(0.075, 0.08, 2.63, 12).translate(x + dx, 1.72, 0.205));
      }
    }
  }
}

function rosette(f: Face, x: number, y: number, z: number, r: number) {
  for (const rotation of [0, Math.PI / 4]) {
    f.add(iron, brass, box(r * 1.44, r * 1.44, 0.026).rotateZ(rotation).translate(x, y, z + rotation * 0.006));
  }
  f.add(glaze, turquoise, new CylinderGeometry(r * 0.615, r * 0.65, 0.02, 8)
    .rotateX(Math.PI / 2).translate(x, y, z + 0.02));
  f.add(iron, brass, new SphereGeometry(r * 0.27, 8, 5).translate(x, y, z + 0.032));
}

function doors(f: Face) {
  for (const side of [-1, 1]) {
    const mid = side * 0.895;
    for (let i = 0; i < 8; i++) {
      f.block(wood, i % 3 === 1 ? "#9b643d" : walnut, 0.214, 2.895, 0.073, side * (i + 0.5) * 0.222, 1.46, -0.194);
    }
    for (const u of [0.088, 1.69]) f.block(wood, "#744528", 0.134, 2.92, 0.09, side * u, 1.47, -0.128);
    for (const y of [0.19, 0.82, 2.11, 2.75]) {
      f.block(wood, "#905932", 1.62, 0.171, 0.068, mid, y, -0.128);
      f.block(iron, bronze, 1.73, 0.086, 0.028, mid, y, -0.077);
      for (let i = 0; i < 7; i++) {
        f.add(iron, brass, new SphereGeometry(0.032, 7, 4).translate(side * (0.15 + 0.248 * i), y, -0.055));
      }
    }
    f.block(wood, walnut, 1.49, 0.08, 0.096, mid, 1.455, -0.114);
    for (let i = 0; i < 3; i++) {
      const x = side * (0.444 + i * 0.45);
      for (const y of [1.132, 1.78]) {
        f.add(wood, "#b78052", box(0.294, 0.294, 0.034).rotateZ(Math.PI / 4).translate(x, y, -0.142));
        f.add(wood, "#723e24", box(0.226, 0.226, 0.038).rotateZ(Math.PI / 4).translate(x, y, -0.119));
      }
    }
    rosette(f, side * 0.45, 1.485, -0.049, 0.204);
    f.add(iron, brass, new TorusGeometry(0.118, 0.021, 6, 24).translate(side * 0.45, 1.368, 0.01));
  }
  f.block(wood, "#845831", 3.6, 0.14, 0.1, 0, 2.965, -0.101);
}

function cupola(batches: Batches) {
  const f = face(batches, 17.6, 11.55, 44.5, [0, 1]);
  for (const [y, r, h, color] of [[0.87, 2.26, 1.74, limestone], [1.61, 2.31, 0.13, ochre],
    [1.75, 2.37, 0.14, bone], [1.89, 2.25, 0.17, turquoise]] as const) {
    f.add(color === turquoise ? glaze : stone, color, new CylinderGeometry(r, r, h, 12).rotateY(Math.PI / 12).translate(0, y, 0));
  }
  for (let i = 0; i < 12; i++) {
    const angle = i * Math.PI / 6;
    const vent = new CylinderGeometry(0.315, 0.315, 0.052, 14, 1, false, -Math.PI / 2, Math.PI)
      .rotateX(-Math.PI / 2).translate(0, 1.09, 2.184);
    f.add(wood, bronze, vent.rotateY(angle));
    f.add(wood, bronze, box(0.63, 0.46, 0.05, 0, 0.86, 2.184).rotateY(angle));
    for (let j = -2; j <= 2; j++) {
      f.add(stone, limestone, box(0.041, 0.703, 0.06, j * 0.116, 0.97, 2.215).rotateY(angle));
    }
  }

  const profile = Array.from({ length: 15 }, (_, i) => {
    const a = Math.PI * i / 28;
    return new Vector2(2.22 * Math.cos(a), 1.95 + 2.46 * Math.sin(a) + 0.25 * Math.sin(a) ** 12);
  });
  for (let i = 0; i < 24; i++) {
    const a = i * Math.PI / 12;
    f.add(glaze, ["#37847e", "#308184", "#377e82"][i % 3]!, new LatheGeometry(profile, 3, a, Math.PI / 12));
    f.add(iron, "#ae9056", tube(profile.map(p => new Vector3(p.x * Math.sin(a), p.y, p.x * Math.cos(a))), 0.038, 5));
  }
  f.add(iron, brass, new CylinderGeometry(0.018, 0.08, 0.88, 10).translate(0, 5.01, 0));
  for (const [y, r] of [[4.22, 0.21], [4.54, 0.129], [4.78, 0.074]] as const) {
    f.add(iron, brass, new SphereGeometry(r, 12, 8).translate(0, y + 0.44, 0));
  }
}

export function buildCourtHall(batches: Batches) {
  const f = face(batches, 20, 0, 44.5, [1, 0]);
  portal(f, 4.4, true);
  doors(f);
  f.block(glaze, "#1e595b", 4.88, 0.43, 0.114, 0, 5.26, 0.061);
  for (let i = -6; i <= 6; i++) rosette(f, i * 0.366, 5.26, 0.129, 0.16);
  for (const y of [4.98, 5.54]) {
    f.block(stone, bone, 5.07, 0.133, 0.253, 0, y, 0.134);
    f.block(stone, ochre, 4.97, 0.038, 0.27, 0, y + 0.035, 0.14);
  }
  // A deep sill and recessed bronze screen give the high opening a dark reveal.
  f.block(stone, limestone, 2.64, 0.12, 0.36, 0, 5.725, 0.18);
  for (let i = -8; i <= 8; i++) f.block(iron, bronze, 0.038, 1.26, 0.04, i * 0.119, 6.4, -0.123);
  for (const y of [5.88, 6.33, 6.78]) f.block(iron, bronze, 2.18, 0.037, 0.036, 0, y, -0.113);
  f.block(stone, limestone, 6.98, 0.16, 0.38, 0, 11.41, 0.192);
  for (let i = -10; i <= 10; i++) f.block(stone, limestone, 0.159, 0.207, 0.248, i * 0.326, 11.228, 0.13);
  cupola(batches);
}

import { Vector2 } from "three";
import { gardenGates, gateHead, type GardenGate } from "../sections/gardenOpenings";
import { box, type Batches } from "./buildStreetAtmosphere";
import { cutStone, face, glaze, iron, limestone, ochre, stone, walnut, wood, type Face } from "./courtGeometry";

// The arch is a filled ring of individually jointed voussoirs in front of
// a continuous through-vault. All of the passage remains open at eye level.
function vault(f: Face, gate: GardenGate, tile: string) {
  const { width, depth, z, x } = gate;
  const r = width / 2;
  const copper = x === 33 || x === 46;
  const timber = copper || gate.zone === "COVERED_SOUK" || gate.zone === "SERVICE_SOUTH";
  const spring = timber ? 3.19 : 2.99;
  const rise = timber ? 0.47 : 1.19;
  const point = (angle: number, relief: number) =>
    new Vector2((r + relief) * Math.cos(angle), spring + (rise + relief) * Math.sin(angle));
  const top = gateHead + 0.075;
  const outline = [new Vector2(-r - 0.16, top), new Vector2(r + 0.16, top), new Vector2(r + 0.16, spring)];
  for (let i = 0; i <= 24; i++) outline.push(point(i * Math.PI / 24, 0));
  outline.push(new Vector2(-r - 0.16, spring));
  f.add(stone, "#c79e71", cutStone(outline, depth + 0.08).translate(0, 0, -depth / 2));
  for (const side of [-1, 1]) {
    // A continuous reveal closes the cut edge of the original shell.
    f.block(stone, "#d8b487", 0.22, spring, depth, side * (r + 0.106), spring / 2, -depth / 2);
    for (const y of [0.18, 2.89]) {
      f.block(stone, limestone, 0.26, y < 1 ? 0.36 : 0.13, depth, side * (r + 0.089), y, -depth / 2);
    }
  }
  const pale = z === 40.5 || z === 35.5;
  for (const end of [0, -depth]) {
    const sign = end === 0 ? 1 : -1;
    const n = timber ? 13 : 17;
    for (let i = 0; i < n; i++) {
      const a = Math.PI * (i + 0.022) / n, b = Math.PI * (i + 0.978) / n;
      const key = i === (n - 1) / 2;
      const h = key ? 0.36 : 0.267;
      const shape = cutStone([point(a, -0.028), point(b, -0.028), point(b, h), point(a, h)], key ? 0.32 : 0.237, 0.008);
      const finish = timber ? (i % 2 ? "#bb7844" : "#945533") :
        key || i % 3 !== 1 ? limestone : pale ? "#dbb989" : "#ad633f";
      f.add(timber ? wood : stone, finish, shape.translate(0, 0, end + sign * 0.091));
    }
    for (const side of [-1, 1]) {
      const u = (r + 0.145) * side;
      for (let i = 0; i < 7; i++) {
        f.block(stone, i % 3 ? "#ebc996" : "#e1bc89", 0.347, 0.407, 0.32, u, 0.21 + i * 0.415, end + sign * 0.097);
      }
      f.block(stone, limestone, 0.44, 0.35, 0.366, u, 0.175, end + sign * 0.1);
      for (const [v,w,h] of [[2.781,0.386,0.076],[2.91,0.435,0.187],[3.038,0.49,0.071]] as const) {
        f.block(stone, v === 2.91 ? ochre : limestone, w, h, w * 0.78, u, v, end + sign * 0.104);
      }
      f.block(glaze, tile, 0.297, 0.14, 0.022, u, 2.91, end + sign * 0.277);
      f.add(iron, "#e9be66", box(0.079, 0.079, 0.023).rotateZ(0.7854).translate(u, 2.91, end + sign * 0.29));
    }
    if (timber) {
      // A low lintel and worked copper bosses mark the covered trades.
      f.block(wood, walnut, width + 0.66, 0.394, 0.318, 0, 4.204, end + sign * 0.137);
      f.block(wood, "#b57745", width + 0.8, 0.119, 0.41, 0, 4.444, end + sign * 0.12);
      const run = copper ? 4 : 5;
      for (let i = -run; i <= run; i++) {
        f.add(iron, "#c17b3d", box(0.161, 0.161, 0.04).rotateZ(Math.PI / 4)
          .translate(i * 0.457, 4.21, end + sign * 0.311));
        f.block(iron, "#e5b964", 0.07, 0.07, 0.043, i * 0.457, 4.21, end + sign * 0.346);
      }
    } else {
      f.block(stone, pale ? "#dfbf95" : limestone, width + 0.69, 0.118, 0.281, 0, 4.578, end + sign * 0.082);
    }
  }
}

// Two shop openings were wider than the new passage. Finish the exposed
// edges with a recessed shutter beside the dye shop and a solid stone pier
// under the dogleg balcony. Their back faces sit inside the old wall.
function closeRecesses(b: Batches) {
  const sample = face(b, 53, 0, 21.03, [-1, 0]);
  sample.block(stone, "#edc391", 2.005, 4.493, 0.31, 0, 2.244, -0.142);
  sample.block(stone, ochre, 1.98, 0.377, 0.16, 0, 0.187, -0.025);
  sample.block(wood, walnut, 1.112, 1.61, 0.084, -0.09, 1.787, 0.061);
  for (let j = 0; j < 12; j++) {
    sample.add(wood, "#1c5961", box(0.98, 0.139, 0.085).rotateX(-0.45).translate(-0.09, 1.094 + j * 0.126, 0.12));
  }
  for (const h of [0.934, 2.645]) sample.block(stone, limestone, 1.345, 0.11, 0.222, -0.09, h, 0.101);
  const pier = face(b, 53, 0, 55.53, [-1, 0]);
  pier.block(stone, "#c3a27d", 1.08, 4.49, 0.36, 0, 2.243, -0.17);
  for (let j = 0; j < 11; j++) pier.block(stone, j % 3 ? "#ddbb89" : "#d2a873", 0.706, 0.315, 0.108, 0.168, 0.165 + j * 0.331, 0.06);
  pier.block(stone, limestone, 0.788, 0.144, 0.26, 0.167, 3.7, 0.062);
  const sill = face(b, 53, 4.61, 55.04, [-1, 0]);
  sill.block(stone, ochre, 1.902, 0.187, 0.623, 0, 0, -0.024);
  sill.block(stone, limestone, 2.002, 0.073, 0.704, 0, 0.094, -0.011);
  const service = face(b, 3, 0, 27.43, [1, 0]);
  service.block(wood, walnut, 0.203, 2.85, 0.386, 0, 1.425, -0.108);
}

export function buildGardenGates(b: Batches) {
  closeRecesses(b);
  for (const gate of gardenGates) {
    const surface = face(b, gate.x, 0, gate.z, [-gate.direction, 0]);
    vault(surface, gate, gate.x === 3 ? "#277666" : gate.x === 53 ? "#2d5693" : "#b65b36");
  }
}

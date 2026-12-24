import { CylinderGeometry, TorusGeometry, Vector2 } from "three";
import { box, type Batches, type Vec2 } from "./buildStreetAtmosphere";
import { bronze, cutStone, face, iron, limestone, ochre, stone, walnut, wood, type Face } from "./courtGeometry";
import { cascade } from "./courtGarden";
import { jug, oriel } from "./courtShops";
import { arch, hood, lamp, lattice, windcatcher } from "./eastQuarter";
import { drape, dyeShelf, indigo, madder, saffron, sampleRail, verdigris } from "./eastTextiles";
import { copperMerchant, copperware, indigoVats, loom, washBench } from "./gardenEastCraft";
import { balcony } from "./marketStreet";

const chalk = "#f4e0b9";
const clay = "#bf6845";
const gold = "#d69f56";
const cedar = "#ad7043";
const shade = "#3b2822";
const blue = "#244b89";
const teal = "#295e61";

// Stepped plaster bays sit just proud of the stone shell. Keep a strip of
// the underlying wall at knee height and dress the join with a stone wash.
function renderBay(f: Face, w: number, tint: string) {
  f.block(stone, tint, w, 6.43, 0.044, 0, 3.772, 0.014);
  f.block(stone, ochre, w + 0.014, 0.083, 0.116, 0, 0.548, 0.046);
  f.block(stone, limestone, w + 0.022, 0.107, 0.234, 0, 6.873, 0.092);
}

function shutter(f: Face, width: number, tint: string) {
  f.block(wood, shade, width, 1.36, 0.078, 0, 0.68, 0.043);
  for (let j = 0; j < 10; j++) {
    f.add(wood, tint, box(width - 0.097, 0.124, 0.065).rotateX(-0.47).translate(0, 0.122 + j * 0.122, 0.101));
  }
  for (const s of [-1, 1]) f.block(wood, walnut, 0.086, 1.36, 0.124, s * width / 2, 0.68, 0.09);
  for (const y of [0, 1.36]) f.block(stone, limestone, width + 0.31, 0.119, 0.21, 0, y, 0.099);
}

function loft(f: Face, w: number, height: number, tint: string) {
  f.block(stone, tint, w, height, 2.92, 0, height / 2, -1.46);
  for (const y of [0.12, height - 0.47, height]) {
    f.block(stone, y === height ? chalk : ochre, w + 0.234, 0.148, 3.106, 0, y, -1.453);
  }
  for (const side of [-1, 1]) {
    shutterAt(side * w * 0.24);
    f.block(stone, limestone, 0.154, height - 0.566, 0.139, side * (w / 2 - 0.052), height / 2 - 0.139, 0.022);
  }
  function shutterAt(u: number) {
    f.block(wood, shade, 0.959, 0.853, 0.081, u, height - 1.352, 0.033);
    for (let i = -2; i <= 2; i++) f.block(wood, cedar, 0.962, 0.065, 0.116, u, height - 1.333 + i * 0.174, 0.118);
    f.block(stone, chalk, 1.227, 0.097, 0.272, u, height - 1.792, 0.128);
  }
}

// Backboard, planked leaves and ironwork sit in successive planes behind
// the dressed jambs. Use a solid transom to distinguish a closed shop.
function doors(f: Face, width: number, tint: string) {
  f.block(wood, shade, width, 2.661, 0.071, 0, 1.33, 0.047);
  const pitch = width / 12;
  for (let i = 0; i < 12; i++) {
    f.block(wood, tint, pitch - 0.009, 2.341, 0.033, (i - 5.5) * pitch, 1.191, 0.096);
  }
  for (const side of [-1, 1]) {
    const u = side * (width + 0.17) / 2;
    f.block(stone, limestone, 0.177, 2.762, 0.206, u, 1.381, 0.097);
    f.block(stone, ochre, 0.231, 0.219, 0.248, u, 0.111, 0.117);
    f.block(wood, walnut, 0.074, 2.317, 0.053, side * 0.041, 1.185, 0.127);
    for (const y of [0.269, 0.912, 2.102]) {
      f.block(iron, bronze, width / 2 - 0.103, 0.059, 0.019, side * width / 4, y, 0.119);
      for (const v of [0.157, 0.399]) f.block(iron, gold, 0.027, 0.028, 0.026, width * v * side, y, 0.133);
    }
    f.add(iron, gold, box(0.135, 0.135, 0.032).rotateZ(Math.PI / 4).translate(side * 0.176, 1.305, 0.121));
    f.add(iron, bronze, new TorusGeometry(0.074, 0.013, 4, 8).translate(side * 0.176, 1.25, 0.147));
  }
  for (const y of [2.389, 2.626]) f.block(wood, cedar, width, 0.058, 0.111, 0, y, 0.089);
  for (let i = -4; i <= 4; i++) f.add(wood, cedar, box(0.105, 0.105, 0.043)
    .rotateZ(Math.PI / 4).translate(i * width * 0.106, 2.511, 0.104));
  f.block(stone, chalk, width + 0.571, 0.148, 0.284, 0, 2.73, 0.13);
}

// The timber roof is open between the purlins. One lamp per alternating
// truss leaves a clear view down the central aisle from either entrance.
function trussRoof(f: Face, width: number, length: number, bays: number) {
  for (const side of [-1, 1]) {
    f.block(wood, walnut, 0.18, 0.265, length, side * (width / 2 - 0.051), 4.446, 0);
    f.block(wood, cedar, 0.16, 0.147, length, side * width * 0.218, 4.632, 0);
  }
  for (let i = 0; i <= bays; i++) {
    const z = (i / bays - 0.5) * (length - 0.301);
    f.block(wood, walnut, width + 0.066, 0.23, 0.189, 0, 4.449, z);
    for (const side of [-1, 1]) {
      f.block(wood, cedar, 0.186, 0.97, 0.204, side * (width / 2 - 0.079), 3.921, z);
      f.add(wood, walnut, box(0.119, 1.025, 0.145).rotateZ(side * 0.901)
        .translate(side * (width / 2 - 0.493), 4.019, z));
    }
    if (i % 2 === 1) lamp(f, 0, 4.364, z, 0.329);
  }
  const slats = Math.round(length / 0.365);
  for (let i = 0; i < slats; i++) {
    const z = (i + 0.5 - slats / 2) * length / slats;
    f.add(wood, i % 3 ? cedar : walnut,
      box(width + 0.075, 0.081, 0.204).rotateX(0.164).translate(0, 4.741, z));
  }
}

// Cut all the way through the spandrel so the yard-side openings have
// real reveals, with the same curve running into the side blocks.
function vault(f: Face, width: number, color: string) {
  const r = width / 2 - 0.207;
  const points = Array.from({ length: 15 }, (_, i) => {
    const t = (i - 7) / 7;
    return new Vector2(r * t, 3.009 + 1.233 * (1 - t * t));
  });
  f.add(stone, limestone, cutStone([...points, new Vector2(width / 2 + 0.027, 3.009),
    new Vector2(width / 2 + 0.027, 6.981), new Vector2(-width / 2 - 0.027, 6.981),
    new Vector2(-width / 2 - 0.027, 3.009)], 0.41).translate(0, 0, -0.201));
  arch(f, r, 3.009, 1.233, 0.157, color);
  for (const s of [-1, 1]) f.block(stone, limestone, 0.229, 3.01, 0.413, s * (width / 2 - 0.098), 1.505, -0.202);
  for (const y of [4.725, 6.911]) f.block(stone, chalk, width + 0.11, 0.119, 0.723, 0, y, -0.177);
  for (let i = -2; i <= 2; i++) {
    f.block(wood, shade, 0.293, 0.531, 0.082, i * 0.514, 5.921, -0.021);
    f.block(wood, cedar, 0.037, 0.536, 0.052, i * 0.514, 5.921, 0.04);
    f.block(wood, cedar, 0.391, 0.075, 0.149, i * 0.514, 5.649, 0.055);
  }
}

function copperPassage(b: Batches) {
  const wall = (x: number, z: number, n: Vec2, y = 0) => face(b, x, y, z, n);
  trussRoof(wall(40, 23, [0, 1]), 4, 13.99, 4);
  // The old two gatehouses cover the outer three metres of the returns.
  // Both turns have a lit work display on the wall facing the approach.
  renderBay(wall(42, 25, [-1, 0]), 9.94, "#d99a65");
  renderBay(wall(38, 21, [1, 0]), 9.94, "#d6aa80");
  copperware(wall(42, 28, [-1, 0]), 4);
  copperware(wall(38, 18, [1, 0]), 3);
  hood(wall(42, 28, [-1, 0], 2.821), 3.297, 0.66);
  hood(wall(38, 18, [1, 0], 2.821), 2.549, 0.634);
  doors(wall(42, 22.177, [-1, 0]), 1.78, "#4d6254");
  doors(wall(38, 23.716, [1, 0]), 1.853, walnut);
  shutter(wall(42, 25.039, [-1, 0], 1.08), 1.405, walnut);
  shutter(wall(38, 20.93, [1, 0], 1.03), 1.131, teal);
  renderBay(wall(37.491, 30, [0, -1]), 8.92, clay);
  renderBay(wall(42, 16, [0, 1]), 7.92, "#e4bf91");
  copperMerchant(wall(39.94, 30, [0, -1]));
  copperMerchant(wall(40.1, 16, [0, 1]));
  for (const [x, z, d] of [[35.6, 30, -1], [44.091, 16, 1]] as const) {
    const shop = wall(x, z, [0, d]);
    doors(shop, 1.719, d === 1 ? teal : walnut);
    shop.block(wood, cedar, 2.453, 0.146, 0.166, 0, 3.813, 0.078);
    shop.block(iron, bronze, 0.045, 0.061, 0.493, 0, 3.81, 0.245);
    lamp(shop, 0, 3.819, 0.413, 0.271);
  }
  copperware(wall(35.831, 26, [0, 1]), 3);
  shutter(wall(43.927, 20, [0, -1], 0.924), 1.632, verdigris);
}

function clothRail(f: Face) {
  const dyes = ["#608ab5", "#304d87", "#152f5b"];
  // The tie loops are wound around the same rail as the top edge of each sheet.
  f.add(wood, walnut, new CylinderGeometry(0.072, 0.072, 7.642, 12)
    .rotateZ(Math.PI / 2).translate(0, 4.852, 0.921));
  for (const s of [-1, 1]) {
    const x = s * 3.638;
    f.block(wood, walnut, 0.16, 1.208, 0.188, x, 4.562, 0.073);
    f.block(wood, cedar, 0.187, 0.176, 1.204, x, 4.829, 0.538);
    f.add(wood, cedar, box(0.123, 1.079, 0.144).rotateX(0.911).translate(x, 4.407, 0.515));
  }
  dyes.forEach((tint, i) => {
    const x = (i - 1) * 2.301;
    drape(f, x, 4.862, 0.917, 2.044, 2.144 - i * 0.08, tint);
    for (const dx of [-0.847, 0, 0.847]) {
      f.add(iron, gold, new TorusGeometry(0.092, 0.021, 5, 12).rotateY(Math.PI / 2)
        .translate(x + dx, 4.852, 0.921));
    }
  });
}

function herbs(f: Face, width: number, fall: number, seed: number) {
  f.block(wood, cedar, width, 0.216, 0.385, 0, 0, 0.17);
  for (const s of [-1, 1]) {
    f.block(iron, bronze, 0.059, 0.232, 0.402, s * width * 0.374, 0, 0.178);
    f.add(iron, bronze, box(0.032, 0.389, 0.039).rotateX(0.911).translate(s * width * 0.374, -0.219, 0.15));
  }
  cascade(f, 0, 0.147, 0.342, width * 0.943, fall, seed);
}

function jars(f: Face) {
  for (const [i, h] of [0.429, 0.506, 0.358, 0.461].entries()) {
    jug(f, (i - 2) * 0.328, 0, 0.146, h, [indigo, blue, verdigris, "#374886"][i]!, i % 2 === 0);
  }
}

function indigoYard(b: Batches) {
  indigoVats(b);
  washBench(b);
  // The southern loading bay is visible the whole length of the drying hall.
  const loading = face(b, 66, 0, 20, [0, 1]);
  renderBay(loading, 6.412, clay);
  doors(loading, 2.687, verdigris);
  hood(face(b, 66, 3.067, 20, [0, 1]), 3.309, 0.769);
  oriel(face(b, 66, 4.349, 20, [0, 1]), 4, 1.037);
  loft(face(b, 65, 6.94, 20, [0, 1]), 6.641, 2.711, "#eac68f");
  for (const s of [-1, 1]) {
    const x = 66 + s * 5.14;
    lattice(face(b, x, 1.156, 20, [0, 1]), 1.569, 1.336, walnut);
    shutter(face(b, x, 4.081, 20, [0, 1]), 1.285, teal);
  }
  // The planted sills break the continuous line of paired shutters.
  hood(face(b, 60.86, 3.202, 20, [0, 1]), 2.945, 1.317, teal);
  herbs(face(b, 60.86, 4.001, 20, [0, 1]), 1.612, 0.68, 159);
  herbs(face(b, 71.14, 4.014, 20, [0, 1]), 1.421, 0.783, 272);
  // The stepped eave protects an open rail of drying cloth.
  const wall = face(b, 73, 0, 29, [-1, 0]);
  renderBay(wall, 10.44, "#eab67d");
  clothRail(wall);
  doors(face(b, 73, 0, 22, [-1, 0]), 1.875, walnut);
  hood(face(b, 73, 3.265, 22, [-1, 0]), 2.691, 1.233, blue);
  shutter(face(b, 73, 4.591, 22, [-1, 0]), 1.595, indigo);
  for (const z of [25.88, 29, 32.12]) shutter(face(b, 73, 1.039, z, [-1, 0]), 1.315, teal);
  // The dyed sheets hang from the upper rail clear of the slatted vents.
  for (const z of [24.571, 33.429]) {
    const pier = face(b, 73, 0, z, [-1, 0]);
    pier.block(wood, walnut, 0.174, 6.419, 0.171, 0, 3.236, 0.081);
    pier.block(stone, limestone, 0.235, 0.748, 0.228, 0, 0.376, 0.111);
    for (const y of [0.78, 2.615, 5.094]) pier.block(iron, bronze, 0.196, 0.103, 0.199, 0, y, 0.095);
  }
  jars(face(b, 73, 0, 32.753, [-1, 0]));
  shutter(face(b, 73, 1.109, 37.64, [-1, 0]), 1.877, walnut);
  oriel(face(b, 73, 4.003, 36.833, [-1, 0]), 4, 1.117);
  loft(face(b, 73, 6.931, 36, [-1, 0]), 6.435, 3.218, "#e5bf8c");
  herbs(face(b, 73, 3.095, 36.751, [-1, 0]), 1.786, 0.425, 259);
  hood(face(b, 73, 6.441, 29, [-1, 0]), 9.851, 1.139);
  // Both entrances face across towards the samples dyed in this courtyard.
  for (const z of [24.5, 35.5]) vault(face(b, 59, 0, z, [1, 0]), 5, z === 24.5 ? ochre : clay);
  const booth = face(b, 59, 0, 30, [1, 0]);
  renderBay(booth, 5.912, "#be6946");
  dyeShelf(face(b, 59, 1.026, 30, [1, 0]), [saffron, madder, "#743f57", indigo, teal]);
  hood(face(b, 59, 2.938, 30, [1, 0]), 4.793, 1.105);
  shutter(face(b, 59, 4.15, 30, [1, 0]), 1.437, teal);
  balcony(face(b, 59, 4.06, 30, [1, 0]), 3.721, 1.16, teal, 376);
  // Deeply bracketed timber over the dyer's counter. The route continues
  // under its cross beam without a post in either of the two firing lanes.
  const counter = face(b, 61, 0, 40, [0, -1]);
  renderBay(counter, 3.93, "#deb27c");
  dyeShelf(face(b, 61, 0.934, 40, [0, -1]), [blue, indigo, "#4c66a8"]);
  hood(face(b, 61, 3.676, 40, [0, -1]), 3.884, 1.976);
  lamp(counter, 0, 3.67, 1.017, 0.353);
  shutter(face(b, 61, 4.544, 40, [0, -1]), 1.151, teal);
  const work = face(b, 71, 0, 40, [0, -1]);
  doors(work, 1.594, indigo);
  hood(face(b, 71, 3.084, 40, [0, -1]), 2.42, 0.751);
  lattice(face(b, 71, 4.115, 40, [0, -1]), 1.472, 1.41, walnut);
  work.block(stone, limestone, 3.98, 0.253, 3.912, 0, 7.048, -1.776);
  windcatcher(b, 71, 7.165, 41.93, "#e6ba83");
}

function passages(b: Batches) {
  // A lantern at the change from the stone throat to timber rafters.
  for (const [z, width, depth] of [[24.5, 5, 6], [35.5, 5, 6], [52.5, 5, 4], [68, 4, 4]] as const) {
    const portal = face(b, 53 + depth / 2, 0, z, [1, 0]);
    trussRoof(portal, width, depth - 0.34, 2);
  }
  lattice(face(b, 55.478, 1.103, 22, [0, 1]), 1.612, 1.324, teal);
  renderBay(face(b, 56, 0, 27, [0, -1]), 5.987, "#c37a51");
  sampleRail(face(b, 56, 2.137, 27, [0, -1]), 2.249, [1.043, 0.886, 1.173], [blue, indigo, verdigris], 0.136);
  doors(face(b, 56.721, 0, 33, [0, 1]), 1.582, teal);
  sampleRail(face(b, 56.548, 2.334, 38, [0, -1]), 2.568, [1.39, 1.062, 1.173], [madder, blue, ochre], 0.136);
  lattice(face(b, 55.08, 0.91, 66, [0, 1]), 1.492, 1.529, indigo);
  shutter(face(b, 54.964, 1.064, 70, [0, -1]), 1.272, walnut);
}

function dryingHall(b: Batches) {
  const north: Vec2 = [0, 1];
  trussRoof(face(b, 66, 0, 45.23, north), 6, 10.39, 4);
  for (const x of [63, 69]) {
    const n: Vec2 = [x === 63 ? 1 : -1, 0];
    for (const z of [42.617, 47.366]) {
      const f = face(b, x, 0, z, n);
      const isWest = x === 63;
      renderBay(f, 4.675, isWest ? "#e8c893":"#cf8b61");
      sampleRail(face(b, x, 4.141, z, n), 3.963, [1.377, 1.512, 1.187, 1.402],
        isWest ? [blue, "#453c72", indigo, "#6684b0"] : [saffron, madder, "#ce6a37", "#a73158"], 0.463);
      if ((z < 45) === isWest) shutter(face(b, x, 1.091, z, n), 1.364, teal);
      else doors(f, 1.467, walnut);
    }
  }
  const corner = face(b, 69, 0, 52.48, [-1, 0]);
  renderBay(corner, 4.891, clay);
  dyeShelf(face(b, 69, 1.011, 52.48, [-1, 0]), [indigo, "#58385b", madder, verdigris]);
  hood(face(b, 69, 3.366, 52.48, [-1, 0]), 3.167, 0.853, walnut);
  oriel(face(b, 69, 4.325, 52.48, [-1, 0]), 3, 1.122);
  renderBay(face(b, 66, 0, 55, [0, -1]), 5.917, "#eed4a2");
  lattice(face(b, 66, 1.014, 55, [0, -1]), 1.629, 1.333, verdigris);
  balcony(face(b, 66, 3.654, 55, [0, -1]), 3.219, 0.913, madder, 312);
  doors(face(b, 60.2, 0, 50, north), 1.576, walnut);
  hood(face(b, 60.2, 3.017, 50, north), 2.572, 1.232, indigo);
  shutter(face(b, 60.2, 4.521, 50, north), 1.823, teal);
  sampleRail(face(b, 55.115, 2.276, 50, north), 1.456, [1.011, 0.787], [indigo, teal], 0.158);
  lattice(face(b, 55, 1.121, 55, [0, -1]), 1.475, 1.307, walnut);
  vault(face(b, 60, 0, 55, [0, -1]), 6, clay);
  trussRoof(face(b, 60, 0, 57.5, north), 6, 4.966, 2);
  shutter(face(b, 57, 1.079, 57.5, [1, 0]), 1.439, teal);
  lattice(face(b, 63, 1.079, 57.5, [-1, 0]), 1.637, 1.245, walnut);
}

function loomHall(b: Batches) {
  loom(b);
  const entry = face(b, 57, 0, 68, [1, 0]);
  vault(entry, 4, ochre);
  // A hanging carpet advertises the weaving bay from the northern gate.
  sampleRail(face(b, 57, 2.735, 71.257, [1, 0]), 1.476, [2.103, 1.649], [madder, saffron], 0.135);
  const west = face(b, 57, 0, 63, [1, 0]);
  renderBay(west, 5.861, "#e2ac72");
  doors(west, 1.674, madder);
  oriel(face(b, 57, 3.894, 63, [1, 0]), 3, 1.079);
  const south = face(b, 66.5, 0, 60, [0, 1]);
  renderBay(south, 6.941, "#c1794f");
  for (const x of [64.893, 68.106]) {
    lattice(face(b, x, 1.011, 60, [0, 1]), 1.358, 1.325, walnut);
    shutter(face(b, x, 4.246, 60, [0, 1]), 1.177, indigo);
  }
  hood(face(b, 66.5, 2.885, 60, [0, 1]), 6.332, 1.229);
  loft(face(b, 66.5, 6.923, 60, [0, 1]), 6.765, 3.016, "#d6895b");
  // Yarn shelves flank the wood doors below high lattice windows.
  const shed = face(b, 70, 0, 66.25, [-1, 0]);
  renderBay(shed, 12.436, "#f3d39e");
  for (const [i, z] of [62.26, 66.25, 70.24].entries()) {
    const f = face(b, 70, 0, z, [-1, 0]);
    if (i === 1) doors(f, 2.142, teal);
    else if (i === 0) dyeShelf(face(b, 70, 0.928, z, [-1, 0]), [madder, saffron, teal, blue]);
    else sampleRail(face(b, 70, 2.564, z, [-1, 0]), 2.822, [1.456, 1.175, 1.359], [madder, "#c7663c", saffron], 0.145);
    lattice(face(b, 70, 4.361, z, [-1, 0]), 1.942, 1.555, walnut);
    for (const side of [-1, 1]) f.block(wood, cedar, 0.147, 6.802, 0.151, side * 1.825, 3.4, 0.072);
  }
  hood(face(b, 70, 3.785, 66.25, [-1, 0]), 11.933, 2.124, madder);
  const north = face(b, 63.5, 0, 72.5, [0, -1]);
  renderBay(north, 7.517, clay);
  doors(north, 2.491, walnut);
  hood(face(b, 63.5, 3.024, 72.5, [0, -1]), 3.313, 0.801);
  balcony(face(b, 63.5, 3.914, 72.5, [0, -1]), 4.446, 1.309, madder, 356);
  shutter(face(b, 63.5, 4.059, 72.5, [0, -1]), 1.937, indigo);
  for (const x of [59.062, 67.938]) {
    shutter(face(b, x, 1.013, 72.5, [0, -1]), 1.323, teal);
    shutter(face(b, x, 4.332, 72.5, [0, -1]), 1.314, walnut);
  }
  herbs(face(b, 59.062, 4.226, 72.5, [0, -1]), 1.813, 0.847, 248);
  herbs(face(b, 67.938, 4.226, 72.5, [0, -1]), 1.843, 0.911, 195);
  const rafters = face(b, 63.5, 0, 66.254, [0, 1]);
  for (const z of [-5.168, 0, 5.168]) {
    rafters.block(wood, walnut, 13.043, 0.344, 0.253, 0, 7.087, z);
    for (const s of [-1, 1]) {
      rafters.block(wood, walnut, 0.244, 1.918, 0.26, s * 6.41, 6.101, z);
      rafters.add(wood, cedar, box(0.177, 2.336, 0.19).rotateZ(s * 0.851).translate(s * 5.482, 6.188, z));
    }
  }
  // Hang the weaver's three finished lengths above the loom, directly
  // beneath a truss so that the support rope never crosses the skylight.
  for (const side of [-1, 1]) {
    rafters.block(iron, bronze, 0.031, 0.681, 0.031, 1.927 + side * 1.943, 6.608, 0);
  }
  rafters.add(wood, walnut, new CylinderGeometry(0.053, 0.053, 4.11, 10)
    .rotateZ(Math.PI / 2).translate(1.927, 6.284, 0));
  for (let i = -1; i <= 1; i++) drape(rafters, 1.927 + i * 1.167, 6.296, 0, 1.015, 1.797 - Math.abs(i) * 0.256,
    [indigo, madder, saffron][i + 1]!);
  for (let i = -6; i <= 6; i++) {
    const x = 0.467 * i;
    rafters.block(wood, cedar, 0.156, 0.166, 12.407, x, 7.332, 0);
  }
  for (const s of [-1, 1]) {
    rafters.block("cloth", s < 0 ? "#c78148":"#d19c5d", 2.537, 0.039, 12.4, s * 1.624, 7.424, 0);
  }
}

export function* buildGardenEast(batches: Batches) {
  copperPassage(batches);
  passages(batches);
  yield;
  indigoYard(batches);
  yield;
  dryingHall(batches);
  loomHall(batches);
}

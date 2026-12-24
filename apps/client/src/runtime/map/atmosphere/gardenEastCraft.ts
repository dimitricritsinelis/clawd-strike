import {
  Color, CylinderGeometry, Float32BufferAttribute, LatheGeometry, PlaneGeometry, TorusGeometry, Vector2, Vector3,
} from "three";
import { box, tube, type Batches } from "./buildStreetAtmosphere";
import { bronze, face, glaze, iron, limestone, ochre, stone, walnut, wood, type Face } from "./courtGeometry";
import { jug } from "./courtShops";
import { indigo, madder, saffron, verdigris } from "./eastTextiles";

const copper = "#d7844c";
const brass = "#dbad63";
const dark = "#513325";
const linen = "#f4d59e";

// Bend the wet fabric from its immersed edge onto the cap, over the lip
// and down the outside of the tank. Let the last folds darken at the hem.
function dipped(f: Face, width: number, fall: number, tint: string) {
  const profile: [number, number][] = [[-0.68, -0.164], [-0.512, -0.141], [-0.237, 0.016], [-0.126, 0.024], [0.021, 0.021],
    [0.041, -0.019], [0.032, -0.153], [0.042, -fall + 0.136], [0.042, -fall + 0.113], [0.037, -fall + 0.068], [0.036, -fall]];
  const g = new PlaneGeometry(1, 1, 24, profile.length - 1);
  const pos = g.getAttribute("position");
  const colors = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const u = i % 25 / 24, j = Math.floor(i / 25);
    const [z, y] = profile[j]!;
    const fold = Math.sin(31 * u + j * 0.24) + 0.62 * Math.cos(42 * u + j * 0.17);
    const v = j / 10;
    pos.setXYZ(i, (u - 0.5) * width * (1 - 0.062 * v), y + fold * (j === 10 ? 0.012 : 0.006), z + v * fold * 0.014);
    new Color(j === 7 || j === 8 ? "#9ab2b9" : tint).multiplyScalar(
      (j < 2 ? 0.43 : 0.83) * (0.98 + 0.135 * fold)).toArray(colors, i * 3);
  }
  g.setAttribute("color", new Float32BufferAttribute(colors, 3));
  g.computeVertexNormals();
  f.colored("cloth", g);
}

// Dyers work with two adjacent baths. Preserve the 3 × 4 m solid plinth
// and 90 cm lip. Smaller cut capstones leave the liquid in a true recess.
export function indigoVats(b: Batches) {
  const f = face(b, 63, 0, 29, [0, 1]);
  f.block(stone, "#b6895d", 3, 0.125, 4, 0, 0.0625, 0);
  f.block(stone, "#c59f71", 2.92, 0.531, 3.92, 0, 0.39, 0);
  for (const side of [-1, 1]) {
    const dye = side < 0 ? "#294876" : "#275672";
    f.block(stone, "#534a40", 2.606, 0.094, 1.633, 0, 0.7, side * 0.98);
    const bath = new PlaneGeometry(2.492, 1.534, 19, 12).rotateX(-Math.PI / 2);
    const p = bath.getAttribute("position");
    const colors = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), z = p.getZ(i);
      const wave = Math.sin(x * 4.2 + z * 17) * Math.cos(x * 9.7 - z * 4.8);
      const edge = Math.min(1.22 - Math.abs(x), 0.764 - Math.abs(z));
      p.setY(i, 0.773 + wave * 0.013);
      new Color(dye).multiplyScalar((0.94 + wave * 0.27) * (edge < 0.04 ? 0.39 : 1)).toArray(colors, i * 3);
    }
    bath.computeVertexNormals();
    bath.setAttribute("color", new Float32BufferAttribute(colors, 3));
    f.colored(glaze, bath.translate(0, 0, side * 0.97));
    for (let i = -2; i <= 2; i++) {
      f.block(stone, i % 2 ? "#d0b492" : limestone, 0.227, 0.214, 0.796, side * 1.337, 0.758, i * 0.8);
      f.block(glaze, dye, 0.012, 0.157, i === -2 || i === 2 ? 0.535 : 0.795, side * 1.223, 0.777, i * 0.735);
    }
    for (const x of [-1, 0, 1]) {
      f.block(stone, x ? limestone : "#dfbd8c", 0.84, 0.214, 0.228, x * 0.845, 0.758, side * 1.821);
      f.block(glaze, dye, 0.84, 0.157, 0.014, x * 0.845, 0.776, side * 1.708);
    }
    // Blue glazes along the inner rims and irregular dried indigo marks.
    for (let i = 0; i < 10; i++) {
      const length = 0.052 + 0.283 * Math.cos(4.084 * i + side) ** 4;
      const u = 0.68 * side + (-0.48 + i * 0.092);
      f.block(glaze, i % 2 ? "#334d6a" : "#5882a1", 0.01, length, i === 4 ? 0.048 : 0.026,
        side * 1.462, 0.656 - length / 2, u);
    }
    for (const x of [-1.171, 1.171]) {
      f.block(stone, "#ddb48b", 0.283, 0.55, 0.159, x, 0.385, side * 1.899);
      f.block(iron, bronze, 0.172, 0.163, 0.017, x, 0.419, side * 1.986);
      f.add(iron, brass, box(0.071, 0.071, 0.013).rotateZ(Math.PI / 4).translate(x, 0.419, side * 1.992));
    }
    for (const h of [0.246, 0.593]) {
      f.block(iron, bronze, 2.948, 0.043, 0.033, 0, h, side * 1.96);
      f.block(iron, bronze, 0.032, 0.043, 3.926, side * 1.46, h, 0);
    }
  }
  dipped(face(b, 63.398, 0.864, 27.064, [0, -1]), 0.948, 0.486, indigo);
  dipped(face(b, 64.438, 0.864, 30.074, [1, 0]), 1.076, 0.526, "#33558e");
  dipped(face(b, 61.562, 0.864, 28.515, [-1, 0]), 0.596, 0.329, "#527e9c");
  // The bleached wooden stirring paddle rests on both sides of the vat.
  f.add(wood, "#c58d4f", box(0.081, 0.027, 1.865).rotateY(0.178).translate(0.081, 0.878, 1.021));
  f.add(wood, "#885634", box(0.248, 0.034, 0.416).rotateY(0.178).translate(0.197, 0.881, 1.683));
  f.block(stone, ochre, 2.534, 0.232, 0.472, 0, 0.768, 0);
  for (let i = -2; i <= 2; i++) f.block(glaze, indigo, 0.497, 0.032, 0.443, 0.505 * i, 0.884, 0);
}

// A stone return for washing. Face the wet end in glazed bricks and
// board over it. The slatted footboard rests against two stone piers.
export function washBench(b: Batches) {
  const f = face(b, 71.25, 0, 35, [0, 1]);
  f.block(stone, ochre, 3.5, 0.24, 2, 0, 0.12, 0);
  f.block(stone, "#d7ae81", 3.456, 1.015, 1.944, 0, 0.745, 0);
  for (const side of [-1, 1]) {
    for (let i = -6; i <= 6; i++) {
      f.block(glaze, i % 2 ? indigo : verdigris, 0.256, 0.218, 0.029, i * 0.264, 1.094, side * 0.974);
      f.add(glaze, limestone, box(0.107, 0.107, 0.018).rotateZ(Math.PI / 4)
        .translate(i * 0.264, 1.094, side * 0.987));
    }
  }
  f.block(stone, limestone, 3.5, 0.088, 2, 0, 1.291, 0);
  for (let i = -6; i <= 6; i++) f.block(wood, i % 2 ? walnut : "#ab774c",
    0.248, 0.066, 1.912, i * 0.257, 1.367, 0);
  for (let i = -3; i <= 3; i++) {
    f.block(glaze, i % 2 ? indigo : verdigris, 0.03, 0.218, 0.26, -1.726, 1.094, i * 0.27);
    f.add(glaze, limestone, box(0.011, 0.106, 0.106).rotateX(Math.PI / 4).translate(-1.742, 1.094, i * 0.27));
  }
  for (const s of [-1, 1]) {
    f.block(stone, limestone, 0.247, 0.754, 0.25, -1.616, 0.621, s * 0.871);
    f.block(stone, ochre, 0.237, 0.754, 0.25, 1.616, 0.621, s * 0.871);
    f.block(stone, limestone, 2.932, 0.073, 0.057, 0, 0.874, s * 0.967);
  }
  for (let i = -2; i <= 2; i++) {
    f.block(wood, walnut, 0.05, 0.607, 0.251, -1.724, 0.542, i * 0.286);
    f.block(wood, dark, 0.023, 0.449, 0.104, -1.735, 0.545, i * 0.286);
  }
}

// A low horizontal loom with the warp rising from the cloth beam at the
// operator's side to the yarn roller at the back. The loom faces west.
export function loom(b: Batches) {
  const f = face(b, 65, 0, 65.5, [-1, 0]);
  const oak = "#ab7447";
  // Deep cross rails carry diagonal end braces. Ratchets let the operator
  // set the tension of the two beams independently.
  for (const s of [-1, 1]) {
    const x = s * 2.231;
    for (const z of [-0.809, 0.809]) {
      const height = z < 0 ? 1.6 : 1.182;
      f.block(wood, walnut, 0.207, height, 0.205, x, height / 2, z);
      f.block(wood, oak, 0.276, 0.179, 0.308, x, 0.0895, z);
      f.block(iron, bronze, 0.226, 0.068, 0.243, x, height - 0.291, z);
      f.add(iron, brass, new CylinderGeometry(0.05, 0.054, 0.024, 8)
        .rotateZ(Math.PI / 2).translate(x + s * 0.116, height - 0.291, z));
    }
    f.block(wood, oak, 0.169, 0.137, 1.716, x, 0.227, 0);
    f.add(wood, walnut, box(0.194, 0.169, 1.966).rotateX(0.259).translate(x, 0.987, 0));
    f.add(wood, oak, box(0.14, 0.14, 1.87).rotateX(0.574).translate(x, 0.716, 0.009));
    // Tension wheel on the rear roller, spokes joined to the axle.
    const y = 1.263, z = -0.578;
    f.add(wood, walnut, new TorusGeometry(0.296, 0.041, 6, 24).rotateY(Math.PI / 2)
      .translate(2.418 * s, y, z));
    for (let i = 0; i < 5; i++) f.add(wood, oak, box(0.046, 0.584, 0.037).rotateX(i * Math.PI / 5)
      .translate(s * 2.418, y, z));
    f.add(iron, brass, new CylinderGeometry(0.081, 0.081, 0.245, 12).rotateZ(Math.PI / 2)
      .translate(s * 2.374, y, z));
    f.block(wood, walnut, 4.41, 0.174, 0.166, 0, 0.337, s * 0.808);
  }
  // Folded carpets fill the lower frame and visually close the shot line.
  const dyes = [indigo, "#ad5233", verdigris, madder];
  for (let i = 0; i < 3; i++) {
    const u = (i - 1) * 1.387;
    for (let j = 0;j < 5;j++) {
      const x = u + 0.031 * Math.sin(i * 3 + j);
      f.block("cloth", dyes[(i + j) % 4]!, 1.295, 0.143, 1.534, x, 0.118 + j * 0.144, 0);
      f.block("cloth", linen, 1.238, 0.026, 1.542, x, 0.134 + j * 0.144, 0);
    }
  }
  f.add(wood, walnut, new CylinderGeometry(0.099, 0.099, 4.829, 12).rotateZ(Math.PI / 2).translate(0, 1.263, -0.578));
  f.add(wood, walnut, new CylinderGeometry(0.137, 0.137, 4.868, 12).rotateZ(Math.PI / 2).translate(0, 0.872, 0.786));
  // Yarn wound on the feed beam with narrow gaps between bobbins.
  for (let i = 0; i < 15; i++) {
    const u = (i - 7) * 0.276, tint = [saffron, linen, madder, indigo, linen][i % 5]!;
    f.add("cloth", tint, new CylinderGeometry(0.232, 0.232, 0.258, 14).rotateZ(Math.PI / 2).translate(u, 1.263, -0.578));
    for (const d of [-0.129, 0.129]) f.add(wood, oak, new CylinderGeometry(0.245, 0.245, 0.014, 12)
      .rotateZ(Math.PI / 2).translate(u + d, 1.263, -0.578));
  }
  f.block(wood, dark, 4.218, 0.542, 0.835, 0, 0.796, -0.419);
  f.block(wood, walnut, 4.168, 0.34, 0.614, 0, 1.004, 0.289);
  f.block(wood, walnut, 4.199, 0.381, 0.258, 0, 1.088, -0.148);
  f.block(wood, oak, 4.247, 0.064, 1.747, 0, 0.036, 0);
  f.add("cloth", linen, box(4.142, 0.034, 1.427).rotateX(0.302).translate(0, 1.249, 0.104));
  for (let i = -36; i <= 36; i++) {
    const tint = i % 7 ? "#edce96" : madder;
    f.add("cloth", tint, box(0.027, 0.022, 0.975).rotateX(0.302).translate(i * 0.056, 1.335, -0.111));
  }
  f.block(wood, oak, 4.496, 0.085, 0.079, 0, 1.535, -0.109);
  for (const side of [-1, 1]) {
    f.block(wood, walnut, 0.111, 0.678, 0.127, side * 2.158, 1.187, -0.109);
    f.block(iron, brass, 0.122, 0.090, 0.151, side * 2.158, 1.532, -0.109);
  }
  for (let i = -23; i <= 23; i++) f.block(wood, oak, 0.025, 0.247, 0.033, i * 0.089, 1.405, -0.109);
  f.add("cloth", madder, box(4.14, 0.037, 0.771).rotateX(0.302).translate(0, 1.19, 0.318));
  f.add("cloth", madder, new CylinderGeometry(0.183, 0.183, 4.152, 16).rotateZ(Math.PI / 2).translate(0, 0.872, 0.786));
  f.block("cloth", madder, 4.147, 0.731, 0.037, 0, 0.542, 0.951);
  for (const y of [0.245, 0.819]) {
    f.block("cloth", indigo, 4.12, 0.08, 0.016, 0, y, 0.972);
    f.block("cloth", linen, 4.12, 0.022, 0.009, 0, y, 0.981);
  }
  for (let i = -3; i <= 3; i++) {
    for (const [size, out, tint] of [[0.299, 0.972, linen], [0.241, 0.981, indigo], [0.108, 0.991, saffron]] as const) {
      f.add("cloth", tint, box(size, size, 0.011).rotateZ(Math.PI / 4).translate(i * 0.587, 0.529, out));
    }
  }
  for (let i = -27; i <= 27; i++) f.block("cloth", linen,
    0.079, 0.116 + Math.sin(i) * 0.023, 0.022, i * 0.075, 0.154, 0.957);
}

// Pitchers stand on the lower counter. Neck, handle, spout and lid are
// attached to the vessel, so they also read correctly from the side.
function ewer(f: Face, x: number, h: number, tint: string) {
  const profile: [number, number][] = [[0.138, 0], [0.077, 0.099], [0.169, 0.18], [0.218, 0.334], [0.197, 0.432], [0.084, 0.614],
    [0.073, 0.738], [0.119, 0.849], [0.116, 0.912], [0.036, 0.96], [0.001, 1]];
  f.add(iron, tint, new LatheGeometry(profile.map(([r, y]) => new Vector2(r * h, y * h)), 12).translate(x, 0.914, 0.153));
  for (const [r, y] of [[0.131, 0.153], [0.22, 0.321], [0.116, 0.837]] as const) {
    f.add(iron, brass, new CylinderGeometry(h * r, h * r, 0.018, 10, 1, true).translate(x, 0.914 + y * h, 0.153));
  }
  f.add(iron, tint, tube(([[0.19, 0.343], [0.321, 0.419], [0.367, 0.709], [0.443, 0.758]] as const)
    .map(([dx, y]) => new Vector3(x + dx * h, 0.914 + y * h, 0.153)), 0.022));
  f.add(iron, brass, tube(([[-0.201, 0.369], [-0.304, 0.424], [-0.276, 0.701], [-0.073, 0.809]] as const)
    .map(([dx, y]) => new Vector3(x + dx * h, 0.914 + y * h, 0.153)), 0.013));
}

function tray(f: Face, x: number, y: number, r: number, tint: string) {
  const plate = new LatheGeometry(([[1, 0.071], [0.96, 0.089], [0.911, 0.084], [0.84, 0.059], [0.718, 0.018], [0.61, 0.024], [0, 0.024]] as const)
    .map(([a, h]) => new Vector2(r * a, h)), 16);
  f.block(iron, bronze, 0.029, r + 0.066, 0.132, x, y + r / 2, 0.138);
  f.add(iron, tint, plate.rotateX(Math.PI / 2).translate(x, y, 0.148));
  for (const d of (r > 0.4 ? [0.41, 0.944] : [0.944])) {
    f.add(iron, d === 0.944 ? brass : bronze, new TorusGeometry(r * d, 0.012, 3, 12).translate(x, y, d === 0.944 ? 0.241 : 0.184));
  }
  for (let i = 0; i < 12; i++) {
    const a = i * Math.PI / 6;
    const petal = box(r * 0.101, r * 0.234, 0.021).rotateZ(a);
    f.add(iron, i % 2 ? brass : bronze, petal.translate(x - r * 0.574 * Math.sin(a), y + r * 0.574 * Math.cos(a), 0.177));
  }
  for (const a of [0, Math.PI / 4]) f.add(iron, brass, box(r * 0.523, r * 0.523, 0.019)
    .rotateZ(a).translate(x, y, 0.178 + a * 0.011));
  f.add(glaze, tint === copper ? verdigris : indigo, new CylinderGeometry(r * 0.191, r * 0.205, 0.021, 8)
    .rotateX(Math.PI / 2).translate(x, y, 0.203));
}

export function copperware(f: Face, count: number) {
  const w = 0.745 * count;
  f.block(wood, walnut, w + 0.111, 1.159, 0.082, 0, 1.618, 0.039);
  for (const s of [-1, 1]) {
    f.block(wood, dark, 0.079, 1.22, 0.119, s * w / 2, 1.618, 0.087);
    f.block(wood, "#a3653f", w + 0.254, 0.085, 0.192, 0, 1.618 + s * 0.552, 0.091);
  }
  for (let i = 0; i < count; i++) {
    const x = (i + 0.5 - count / 2) * 0.745;
    tray(f, x, 1.604, 0.325, i % 2 ? brass : copper);
  }
}

// A stepped, brass-strapped cabinet faces each turn of Copper Passage.
// A central chased tray is framed by two turquoise glazed pitchers.
export function copperMerchant(f: Face) {
  f.block(wood, dark, 3.159, 2.756, 0.129, 0, 1.382, 0.061);
  f.block(wood, walnut, 3.201, 0.893, 0.245, 0, 0.45, 0.119);
  for (const s of [-1, 1]) {
    for (const x of [0.572, 1.529]) f.block(wood, "#ad763f", 0.103, 2.78, 0.166, s * x, 1.396, 0.116);
    f.block(iron, brass, 0.087, 2.739, 0.025, s * 1.529, 1.391, 0.211);
    for (let j = 0;j < 3;j++) {
      const u = s * (0.238 + j * 0.477);
      f.block(wood, "#976039", 0.446, 0.616, 0.041, u, 0.479, 0.247);
      f.add(iron, copper, box(0.222, 0.222, 0.022).rotateZ(Math.PI / 4).translate(u, 0.479, 0.276));
      f.add(iron, brass, box(0.129, 0.129, 0.016).rotateZ(Math.PI / 4).translate(u, 0.479, 0.29));
    }
    ewer(f, s * 1.174, 0.626, copper);
    ewer(f, s * 0.783, 0.486, brass);
    f.block(wood, walnut, 0.928, 0.073, 0.283, s * 1.042, 1.571, 0.141);
    jug(f, s * 1.04, 1.608, 0.151, 0.481, s < 0 ? verdigris : indigo, false);
    tray(f, s * 1.04, 2.402, 0.276, brass);
  }
  for (const y of [0.102, 0.876, 2.734]) f.block(wood, "#ad753f", 3.342, 0.076, 0.292, 0, y, 0.144);
  for (const y of [0.151, 0.815, 2.671]) f.block(iron, copper, 3.144, 0.026, 0.028, 0, y, 0.254);
  tray(f, 0, 2.024, 0.492, copper);
  ewer(f, -0.24, 0.477, brass);
  ewer(f, 0.218, 0.577, copper);
}

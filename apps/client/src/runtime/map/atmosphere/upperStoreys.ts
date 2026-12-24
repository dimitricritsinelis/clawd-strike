import { CylinderGeometry, Vector2, Vector3 } from "three";
import { box, tube, type Batches } from "./buildStreetAtmosphere";
import { bronze, cutStone, face, glaze, iron, limestone, ochre, stone, walnut, wood, type Face } from "./courtGeometry";
import { drape } from "./eastTextiles";
import { cascade } from "./courtGarden";

const chalk = "#f6e5c2";
const clay = "#bd6943";
const umber = "#56321e";
const sage = "#42695a";

// A deep, open-fronted arcade. Cut each arch all the way through the
// spandrel, so the view up from the road includes the ceiling and reveals.
function arcade(f: Face, bays: number, pitch: number, depth: number, tint: string) {
  const width = pitch * bays;
  const front = depth - 0.16;
  const r = pitch / 2 - 0.109;
  const spring = 1.615;
  const crown = spring + r * 0.81 + 0.22;
  f.block(stone, tint, width + 0.28, 0.226, depth + 0.11, 0, 0, depth / 2);
  f.block(stone, chalk, width + 0.376, 0.094, depth + 0.17, 0, 0.125, depth / 2);
  for (let i = 0; i <= bays; i++) {
    const x = (i - bays / 2) * pitch;
    f.block(stone, ochre, 0.224, 0.159, 0.251, x, 0.247, front);
    f.add(stone, limestone, new CylinderGeometry(0.082, 0.107, 1.22, 10).translate(x, 0.932, front));
    f.block(stone, chalk, 0.264, 0.122, 0.295, x, 1.572, front);
    f.block(stone, tint, 0.204, crown - spring, 0.218, x, (crown + spring) / 2, front);
    f.block(wood, walnut, 0.171, 0.164, depth + 0.153, x, -0.191, depth / 2);
    f.add(wood, walnut, box(0.118, Math.hypot(front, 0.571), 0.126)
      .rotateX(Math.atan2(front, 0.571)).translate(x, -0.507, front / 2));
    if (i === bays) continue;
    const mid = x + pitch / 2;
    // A recessed opening in the back wall gives each bay a reason to exist.
    const door = i === Math.floor(bays / 2);
    const sill = door ? 0.156 : 0.772;
    const lintel = 1.978;
    const w = pitch * (door ? 0.63 : 0.53);
    const center = (sill + lintel) / 2;
    f.block(wood, "#35231c", w, lintel - sill, 0.122, mid, center, 0.06);
    for (const s of [-1, 1]) {
      f.block(wood, walnut, 0.078, lintel - sill, 0.164, mid + s * w / 2, center, 0.084);
      f.add(wood, tint === clay ? sage : "#916444", box(0.217, lintel - sill - 0.076, 0.037)
        .rotateY(s * 0.41).translate(mid - s * (w / 2 - 0.126), center, 0.201));
    }
    f.block(stone, limestone, w + 0.298, 0.097, 0.228, mid, lintel, 0.114);
    if (!door) f.block(stone, ochre, w + 0.216, 0.075, 0.237, mid, sill, 0.12);
    if (i === 0 && bays > 1) {
      f.block(wood, walnut, pitch - 0.107, 0.046, 0.054, mid, spring, front - 0.128);
      drape(f, mid + 0.196, spring, front - 0.131, 0.453, 0.807, tint === clay ? "#b88739" : "#91502d");
    }
    const curve = (radius: number) => Array.from({ length: 13 }, (_, j) =>
      new Vector2(mid + radius * Math.cos(j * Math.PI / 12), spring + 0.81 * radius * Math.sin(j * Math.PI / 12)));
    f.add(stone, tint, cutStone([...curve(r + 0.012),
      new Vector2(mid - r - 0.013, crown), new Vector2(mid + r + 0.013, crown)], 0.222).translate(0, 0, front));
    f.add(stone, chalk, cutStone([...curve(r), ...curve(r + 0.085).reverse()], 0.26).translate(0, 0, front));
    f.block(wood, umber, pitch - 0.1, 0.406, 0.093, mid, 0.38, front);
    for (let j = -2; j <= 2; j++) {
      f.add(wood, walnut, box(0.193, 0.193, 0.034).rotateZ(Math.PI / 4)
        .translate(mid + j * (pitch - 0.15) / 5, 0.371, front + 0.047));
    }
    f.block(wood, walnut, pitch - 0.08, 0.069, 0.141, mid, 0.607, front);
  }
  for (const side of [-1, 1]) {
    f.block(stone, tint, 0.145, crown - 0.16, front, side * width / 2, (crown + 0.16) / 2, front / 2);
  }
  f.block(wood, walnut, width + 0.423, 0.148, depth + 0.32, 0, crown + 0.066, depth / 2 + 0.08);
  f.block(stone, limestone, width + 0.491, 0.122, depth + 0.415, 0, crown + 0.196, depth / 2 + 0.093);
}

// Bevel the corners in plan, including the parapet. A quieter limewashed
// upper room behind the arcade makes a stepped silhouette against the sky.
function loft(f: Face, width: number, height: number, depth: number, tint: string) {
  function slab(overhang: number, base: number, h: number, color: string) {
    const w = width / 2 + overhang;
    const z = depth / 2 + overhang;
    const shape: Vector2[] = [];
    for (const side of [-1, 1]) {
      shape.push(new Vector2(side * w, side * (z - 0.39)), new Vector2(side * (w - 0.39), side * z),
        new Vector2(side * (0.39 - w), side * z), new Vector2(-side * w, side * (z - 0.39)));
    }
    f.add(stone, color, cutStone(shape, h).rotateX(-Math.PI / 2).translate(0, base + h / 2, 0));
  }
  slab(0, 0, height, tint);
  slab(0.075, height - 0.106, 0.116, ochre);
  slab(0.142, height + 0.01, 0.112, chalk);
  for (let i = -1; i <= 1; i++) {
    const x = i * Math.min(0.829, (width - 1.45) / 2);
    const y = height - 0.984;
    f.block(wood, "#291d1b", 0.444, 0.698, 0.02, x, y, depth / 2 + 0.003);
    for (let j = -2; j <= 2; j++) {
      f.add(wood, sage, box(0.459, 0.08, 0.05).rotateX(-0.65)
        .translate(x, y + j * 0.125, depth / 2 + 0.036));
    }
    f.block(stone, limestone, 0.574, 0.085, 0.162, x, y - 0.386, depth / 2 + 0.067);
  }
}

// A projecting corner stair turret with a faceted lower corbel and a
// shallow tiled cap. Only the supported upper floors project over the lane.
function turret(f: Face, height: number, tint: string, cap: string) {
  function course(y: number, h: number, lower: number, upper: number, color: string, finish = stone) {
    f.add(finish, color, new CylinderGeometry(upper, lower, h, 12)
      .rotateY(Math.PI / 12).translate(0, y + h / 2, -0.307));
  }
  course(0, 0.397, 0.295, 0.819, ochre);
  course(0.397, 0.159, 0.83, 0.866, chalk);
  course(0.556, height - 0.556, 0.79, 0.79, tint);
  for (const y of [1.007, height - 1.674]) {
    course(y, 0.077, 0.83, 0.854, limestone);
    course(y + 0.077, 0.134, 0.819, 0.819, "#785232");
    course(y + 0.211, 0.067, 0.851, 0.813, chalk);
  }
  for (const a of [-2, -1, 0, 1, 2, 3]) {
    const angle = a * Math.PI / 6;
    const y = height - 0.942;
    f.add(wood, "#372521", box(0.201, 0.917, 0.028, 0, y, 0.76).rotateY(angle).translate(0, 0, -0.307));
    f.add(wood, umber, box(0.175, 0.437, 0.026, 0, 2.117, 0.761).rotateY(angle).translate(0, 0, -0.307));
    f.add(stone, limestone, box(0.244, 0.052, 0.094, 0, 2.354, 0.782).rotateY(angle).translate(0, 0, -0.307));
    for (let j = -1; j <= 1; j++) f.add(iron, bronze, box(0.015, 0.939, 0.041, j * 0.057, y, 0.79)
      .rotateY(angle).translate(0, 0, -0.307));
    f.add(stone, limestone, box(0.333, 0.069, 0.14, 0, y - 0.49, 0.774).rotateY(angle).translate(0, 0, -0.307));
  }
  course(height - 0.29, 0.101, 0.812, 0.858, limestone);
  course(height - 0.189, 0.189, 0.857, 0.893, ochre);
  course(height, 0.086, 0.942, 0.931, walnut, wood);
  for (let j = 0; j < 6; j++) course(height + 0.086 + j * 0.118, 0.122, 0.956 - j * 0.14, 0.79 - j * 0.14, cap, glaze);
  course(height + 0.794, 0.275, 0.122, 0.017, "#bb8843", iron);
}

export function westRoofs(b: Batches) {
  // Recessed rooms sit on measured deck heights behind the parapets.
  loft(face(b, 11.725, 5.062, 22.131, [-1,0]), 5.517, 3.221, 2.79, "#da9862");
  arcade(face(b, 10, 5.392, 22.131, [-1,0]), 3, 1.546, 0.844, "#d4a773");
  loft(face(b, 1.411, 4.96, 35.273, [1,0]), 4.986, 3.839, 3.008, "#cb905e");
  arcade(face(b, 3, 5.131, 35.273, [1,0]), 2, 1.799, 1.163, "#d6b281");
  // The back of the fountain hall is a stockroom overlooking the yard.
  arcade(face(b, 15, 5.425, 44.443, [-1,0]), 3, 1.797, 1.167, "#b88b61");
  turret(face(b, 14.978, 5.378, 41.43, [-1,0]), 7.46, "#c99c6e", "#90623f");
  loft(face(b, 1.651, 7.366, 65.14, [1,0]), 5.197, 2.233, 2.468, "#e7ce9f");
  arcade(face(b, 3, 4.531, 65.147, [1,0]), 2, 1.473, 0.894, clay);
  // Paired projecting brick ribs mark the original 4.6 m wall joints.
  for (const z of [52.67, 57.34, 66.65, 71.31]) {
    const pier = face(b, 10, 0, z, [-1,0]);
    pier.block(stone, "#c5986b", 0.342, 6.74, 0.232, 0, 3.37, 0.062);
    for (const y of [0.225, 3.49, 6.612]) pier.block(stone, limestone, 0.472, 0.176, 0.315, 0, y, 0.096);
  }
  // The narrow east party wall cannot support a full room. Tie a light,
  // ventilated timber drying loft through the brick piers instead.
  const f = face(b, 10.09, 4.732, 55.365, [-1,0]);
  f.block(wood, "#332621", 1.43, 1.72, 0.081, 0, 0.914, 0.042);
  for (const side of [-1, 1]) {
    f.block(wood, walnut, 0.13, 1.822, 0.154, 0.717 * side, 0.904, 0.078);
    for (let j = 0; j < 11; j++) f.add(wood, side === 1 ? sage : "#44655b",
      box(0.627, 0.117, 0.049).rotateX(-0.617).translate(side * 0.329, 0.289 + j * 0.128, 0.114));
  }
  f.block(stone, limestone, 1.899, 0.128, 0.308, 0, 1.831, 0.141);
  for (let i = -2; i <= 2; i++) {
    const x = i * 0.608;
    f.block(wood, walnut, 0.093, 1.923, 0.105, x, 0.928, 0.794);
    f.block(wood, umber, 0.114, 0.143, 0.935, x, -0.076, 0.418);
    f.add(wood, walnut, box(0.084, 0.913, 0.092).rotateX(0.927).translate(x, -0.351, 0.349));
  }
  f.block(wood, walnut, 2.677, 0.125, 0.889, 0, 0.061, 0.409);
  for (const y of [0.222, 0.384, 0.546, 1.87]) f.block(wood, "#b6774c", 2.555, 0.104, 0.086, 0, y, 0.809);
  for (let i = -7; i <= 7; i++) f.block(wood, walnut, 0.083, 0.079, 1.134, i * 0.186, 1.945, 0.514);
  f.block("cloth", "#ab6e36", 2.854, 0.027, 1.126, 0, 1.995, 0.513);
}

export function northRoofs(b: Batches) {
  // This end of North Court is seen end-on from the dogleg and in reverse
  // through the upper link. Give both sides of the corner a finished face.
  arcade(face(b, 41, 5.94, 64.26, [1,0]), 2, 1.84, 1.18, "#ead4a7");
  turret(face(b, 40.626, 5.013, 66.81, [1,0]), 6.33, "#ecc599", "#427475");
  loft(face(b, 39.332, 9.966, 64.111, [1,0]), 3.765, 1.926, 2.57, "#cd9364");
  loft(face(b, 39.338, 10.066, 74.104, [0,-1]), 2.937, 2.154, 2.428, "#daab75");
  // Wrap the flat south face over the service passage with a deep bay.
  const end = face(b, 39.278, 0, 72, [0,-1]);
  // An old stepped coping wraps the two exposed fronts and ties the
  // recessed shutters back to the corner seen from the eastern approach.
  const east = face(b, 41, 0, 74, [1,0]);
  for (const [y,h,d,tint] of [[9.58,0.147,0.21,ochre], [9.725,0.174,0.37,chalk],
    [9.91,0.218,0.26,"#ceab79"], [10.077,0.128,0.422,limestone]] as const) {
    east.block(stone, tint, 4 + d, h, d, 0, y, d/2-0.031);
    end.block(stone, tint, 3.446, h, d, 0, y, d/2-0.031);
  }
  for (let i=0; i<17; i++) {
    east.block(stone, ochre, 0.355, 0.425, 0.17, 1.841, 0.353 + i*0.484, 0.057);
    end.block(stone, ochre, 0.384, 0.425, 0.17, -1.529, 0.353 + i*0.484, 0.057);
  }
  end.block(stone, limestone, 3.318, 0.168, 0.306, 0, 7.08, 0.141);
  end.block(glaze, "#457479", 3.029, 0.142, 0.058, 0, 6.875, 0.035);
  for (const x of [-1.14, -0.57, 0, 0.57, 1.14]) end.block(wood, walnut, 0.127, 0.263, 0.39, x, 6.901, 0.166);
  cascade(end, 0.069, 7.263, 0.299, 2.617, 1.855, 711, false);
  for (const side of [-1, 1]) {
    const x = side * 0.649;
    end.block(wood, "#3f291b", 0.956, 1.213, 0.063, x, 8.471, 0.035);
    for (let j = -4; j <= 4; j++) end.add(wood, sage,
      box(0.864, 0.111, 0.074).rotateX(-0.52).translate(x, 8.477 + j * 0.124, 0.098));
    for (const dx of [-0.5,0.5]) end.block(stone, limestone, 0.104, 1.224, 0.153, x + dx, 8.471, 0.081);
    end.block(stone, chalk, 1.19, 0.11, 0.265, x, 7.867, 0.126);
  }
  end.block(wood, walnut, 2.819, 0.147, 0.64, 0, 9.137, 0.312);
  end.block(stone, chalk, 2.963, 0.09, 0.692, 0, 9.253, 0.336);
  // A curved stone hood and hood ribs tie the shaded return into the corner.
  for (const y of [6.493, 6.607]) {
    east.add(stone, limestone, tube(Array.from({ length: 15 }, (_, i) => {
      const t = i / 14;
      return new Vector3(1.41 * (t * 2 - 1), y, 0.783 * Math.sin(t * Math.PI) + 0.032);
    }), 0.077, 6));
  }
}

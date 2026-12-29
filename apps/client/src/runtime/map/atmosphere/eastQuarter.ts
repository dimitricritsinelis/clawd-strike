import { northRoofs } from "./upperStoreys";
import { CylinderGeometry, Vector2 } from "three";
import { box, type Batches, type StreetAtmosphere, type Vec2 } from "./buildStreetAtmosphere";
import { bronze, cutStone, face, glaze, iron, limestone, ochre, stone, walnut, wood, type Face } from "./courtGeometry";
import { cascade } from "./courtGarden";
import { drape, dyeShelf, indigo, madder, saffron, sailHems, sampleRail, verdigris } from "./eastTextiles";
import { SOUK_ROOF } from "./soukSunlight";

const pale = "#ffe6b9";
const cedar = "#ac7344";
const shadow = "#372624";
const brass = "#e0ad55";

// These utility fittings, spans and roof rooms occupy the new workshop
// loft, bridge and windcatcher. Keep other domestic fittings in the lane.
export function dressEast(data: StreetAtmosphere): StreetAtmosphere {
  const blocked = /AC_(da-house|cs-w[ns]-L1|nc-eh|nc-wn)|CABLE_(da-works|DA_E_WORK|dd-e|da-s|leu-n|lse-s)|METER_(da-works|DA_E_WORK|dd-e)|PIPE_nc-ws/;
  return {
    ...data,
    wallKit: data.wallKit.filter(k => !blocked.test(k.id)),
    decals: data.decals.filter(d => !blocked.test(d.id)),
    rooftop: data.rooftop.filter(r => !/ROOF_(DA_E_SAMPLES|DA_E_WORK_0037|nc-n_|dd-w_0102|nc-ws_|nc-wn_)/.test(r.id)),
    spans: data.spans.filter(s => !/DYERS_ALLEY|COVERED_SOUK|DYERS_DOGLEG|NORTH_COURT_01[89]/.test(s.id)),
    awnings: [
      ...data.awnings.filter(a => !a.id.includes("COVERED_SOUK_EAST_GROUND_02")),
      { id: "souks-indigo", center: [53, 40], inward: [-1, 0], widthM: 3.34, depthM: 1.53,
        topZ: 3.57, frontZ: 3.04, valanceM: 0.22, color: indigo, stripe: "#35576a", scallop: true },
      { id: "madder-samples", center: [46, 52.2], inward: [1, 0], widthM: 3.19, depthM: 1.33,
        topZ: 3.27, frontZ: 2.83, valanceM: 0.23, color: "#a43b27", stripe: null, scallop: true },
      { id: "north-dyers", center: [53, 73.7], inward: [-1, 0], widthM: 3.15, depthM: 1.58,
        topZ: 3.43, frontZ: 2.99, valanceM: 0.25, color: verdigris, stripe: "#315953", scallop: true },
    ],
    ...(data.market && { market: {
      ...data.market,
      wallArt: data.market.wallArt.filter(a => !/BRASS_COVERED_SOUK|RUG_COVERED_SOUK_EAST_GROUND_03|SILLRUG_(nc-eh|da-house)/.test(a.id)),
    } }),
  };
}

// A stepped timber hood with its purlins, knees and wall plates visible
// from below. Use only above clear openings, with knees against solid wall.
export function hood(f: Face, width: number, depth: number, paint = walnut) {
  const half = width / 2;
  f.block(wood, paint, width, 0.13, 0.145, 0, 0, depth);
  f.block(wood, walnut, width + 0.11, 0.083, depth + 0.18, 0, 0.104, depth / 2 + 0.068);
  f.block(wood, cedar, width + 0.23, 0.05, depth + 0.22, 0, 0.17, depth / 2 + 0.101);
  const count = Math.ceil(width / 0.34);
  for (let i = 0; i <= count; i++) {
    f.block(wood, i % 3 ? walnut : cedar, 0.084, 0.104, depth + 0.109,
      (i / count - 0.5) * (width - 0.22), -0.025, depth / 2 + 0.044);
  }
  for (const side of [-1, 1]) {
    const x = side * (half - 0.218);
    f.block(wood, walnut, 0.13, 0.612, 0.142, x, -0.236, 0.066);
    f.add(wood, cedar, box(0.087, Math.hypot(depth - 0.089, 0.431), 0.099)
      .rotateX(Math.atan2(depth - 0.089, 0.431)).translate(x, -0.282, depth / 2 + 0.018));
  }
}

// The installed Souk heads are parabolas. Set the dressed intrados on
// that curve, with the old sandstone visible between the individual blocks.
export function arch(f: Face, radius: number, spring: number, rise: number, depth: number, accent: string) {
  const point = (t: number, offset: number) =>
    new Vector2(t * (radius + offset), spring + (rise + offset) * (1 - t * t));
  for (let i = -7; i < 7; i++) {
    const a = (i + 0.027) / 7;
    const b = (i + 0.973) / 7;
    const color = i % 2 ? pale : accent;
    f.add(stone, color, cutStone([point(a, 0), point(b, 0), point(b, 0.195), point(a, 0.195)],
      depth).translate(0, 0, depth / 2));
  }
  for (const side of [-1, 1]) {
    const x = side * (radius + 0.094);
    f.block(stone, limestone, 0.186, spring, depth * 0.89, x, spring / 2, depth * 0.445);
    for (const y of [0.055, 0.193, spring - 0.19, spring - 0.064]) {
      f.block(stone, y < 0.1 || y > spring - 0.1 ? pale : accent, 0.266, 0.116, depth + 0.043, x, y, depth / 2 + 0.021);
    }
  }
}

export function lattice(f: Face, width: number, height: number, paint: string) {
  f.block(wood, shadow, width, height, 0.079, 0, height / 2, 0.023);
  const count = Math.ceil(width / 0.135);
  for (let i = 1; i < count; i++) {
    f.block(wood, paint, 0.042, height, 0.05, width * (i / count - 0.5), height / 2, 0.09);
  }
  for (let i = 1; i < height / 0.156; i++) f.block(wood, cedar, width, 0.032, 0.046, 0, i * 0.156, 0.112);
  for (const side of [-1, 1]) {
    f.block(wood, paint, 0.111, height, 0.146, side * width / 2, height / 2, 0.083);
  }
  for (const y of [0, height]) {
    f.block(stone, limestone, width + 0.32, 0.112, 0.226, 0, y, 0.111);
    f.block(wood, paint, width + 0.24, 0.049, 0.18, 0, y + 0.076, 0.093);
  }
}

export function lamp(f: Face, x: number, y: number, z: number, drop: number) {
  f.block(iron, bronze, 0.026, drop, 0.026, x, y - drop / 2, z);
  const top = y - drop;
  f.add(iron, bronze, new CylinderGeometry(0.047, 0.188, 0.17, 8).translate(x, top - 0.08, z));
  f.add(glaze, "#f3b54d", new CylinderGeometry(0.148, 0.127, 0.33, 8).translate(x, top - 0.321, z));
  f.add(iron, brass, new CylinderGeometry(0.166, 0.058, 0.15, 8).translate(x, top - 0.55, z));
  for (let i = 0; i < 8; i++) {
    const a = i * Math.PI / 4;
    f.block(iron, bronze, 0.022, 0.364, 0.022, x + Math.sin(a) * 0.133, top - 0.317, z + Math.cos(a) * 0.133);
  }
}

// Wind scoops rise from the measured roof slabs. The four shaded mouths
// sit between projecting brick fins below a broad limestone cap.
export function windcatcher(b: Batches, x: number, y: number, z: number, color: string) {
  const base = face(b, x, y, z, [0, 1]);
  base.block(stone, color, 2.43, 2.61, 2.43, 0, 1.305, 0);
  base.block(stone, ochre, 2.55, 0.157, 2.55, 0, 2.62, 0);
  base.block(stone, color, 1.951, 2.11, 1.951, 0, 3.745, 0);
  for (const inward of [[1, 0], [-1, 0], [0, 1], [0, -1]] as Vec2[]) {
    const f = face(b, x, y, z, inward);
    f.block(wood, shadow, 2.081, 2.078, 0.052, 0, 3.741, 0.987);
    for (let i = -2; i <= 2; i++) {
      f.block(stone, color, i % 2 ? 0.105 : 0.154, 2.114, 0.282, i * 0.542, 3.742, 1.107);
    }
    f.block(wood, walnut, 2.102, 0.086, 0.113, 0, 3.88, 1.101);
    for (const u of [-0.812, -0.275, 0.275, 0.812]) f.block(wood, cedar, 0.121, 0.112, 0.36, u, 4.744, 1.18);
  }
  base.block(stone, pale, 2.78, 0.145, 2.78, 0, 4.871, 0);
  base.block(stone, color, 2.44, 0.346, 2.44, 0, 5.112, 0);
  base.block(stone, limestone, 2.552, 0.1, 2.552, 0, 5.325, 0);
}

function alley(b: Batches) {
  windcatcher(b, 54.74, 5.375, 21.93, "#db9a62");
  const yard = face(b, 49.5, 5.602, 19.72, [0, 1]);
  yard.block(wood, walnut, 7.043, 0.138, 0.155, 0, 0.026, 0);
  for (const side of [-1, 1]) {
    yard.block(wood, cedar, 0.174, 0.99, 0.21, side * 3.421, -0.388, 0);
    yard.add(wood, walnut, box(0.099, 1.184, 0.131).rotateZ(side * 0.84).translate(side * 2.97, -0.432, 0));
  }
  const swatches = [indigo, verdigris, "#ce7136", madder, saffron, "#733c4c"];
  swatches.forEach((color, i) => drape(yard, (i - 2.5) * 0.944, 0, 0, 0.865, 1.24 - (i % 3) * 0.124, color));
  // The lower window hood and sample rails occupied the Copper and Indigo entrances.
  hood(face(b, 46, 6.497, 17.5, [1, 0]), 3.95, 0.751);
  // Small-batch pigments beside the large baths, clear of the aisle.
  dyeShelf(face(b, 53, 1.1, 15.565, [-1, 0]), [saffron, madder, verdigris, indigo]);
  arch(face(b, 46, 0, 27, [1, 0]), 0.776, 2.34, 0.34, 0.163, ochre);
  hood(face(b, 46, 6.498, 27, [1, 0]), 2.097, 0.624);
  for (const z of [23.49, 30.5]) {
    const sill = face(b, 46, 4.345, z, [1, 0]);
    sill.block(stone, pale, 1.571, 0.14, 0.408, 0, 0, 0.201);
    if (z > 30) cascade(sill, 0, 0.12, 0.32, 1.146, 0.79, 34);
  }
  sampleRail(face(b, 53, 5.147, 28.941, [-1, 0]), 1.451, [1.023, 0.89, 1.072],
    [indigo, "#405e85", "#6c91a1"], 0.39);
  for (const x of [48.07, 51.11]) {
    lattice(face(b, x, 1.29, 9.951, [0, 1]), 1.59, 1.51, verdigris);
  }
  const wall = face(b, 49.53, 3.66, 9.95, [0, 1]);
  hood(wall, 6.41, 0.806);
  cascade(wall, 1.56, 0.26, 0.836, 1.482, 0.783, 731, false);
}

function souk(b: Batches) {
  sailHems(face(b, 47, 4.842, 35.5, [0, 1]), 0.52, "#885433");
  sailHems(face(b, 47, 6.642, 46, [0, 1]), 0.37, verdigris);
  // The existing white sails stop at 37.2 and restart at 44.3. The two
  // cross beams sit on solid masonry to either side of the mid passage.
  const { x: centerX, y, z: centerZ, bank, rise, pitch } = SOUK_ROOF;
  const roof = face(b, centerX, y, centerZ, [0, 1]);
  for (const z of [-3.061, 3.061]) {
    roof.block(wood, walnut, 12.06, 0.302, 0.24, 0, 0, z);
    for (const side of [-1, 1]) {
      roof.block(wood, cedar, 0.208, 1.305, 0.285, side * 5.91, -0.58, z);
      roof.add(wood, walnut, box(0.147, 1.924, 0.175).rotateZ(side * 0.981).translate(side * 5.056, -0.647, z));
      lamp(roof, side * 2.712, -0.14, z, 0.552);
    }
  }
  for (const side of [-1, 1]) {
    for (const x of [1.71, 5.739]) roof.block(wood, walnut, 0.149, 0.169, 6.418, x * side, 0.224, 0);
    for (let i = -10; i <= 10; i++) {
      roof.add(wood, i % 2 ? cedar : walnut, box(4.532, 0.067, 0.132).rotateX(0.251)
        .translate(side * bank, rise, i * pitch));
    }
  }
  // The former southern booth is now the entrance to Indigo Yard.
  for (const z of [40, 45.333]) {
    const center = z === 40;
    arch(face(b, 53, 0, z, [-1, 0]), center ? 1.697 : 1.297, center ? 2.543 : 2.255,
      center ? 0.555 : 0.496, 0.213, "#d0935a");
  }
  sampleRail(face(b, 53, 3.461, 42.702, [-1, 0]), 1.184, [1.194, 1.452, 1.172],
    [madder, saffron, verdigris], 0.116);
  hood(face(b, 53, 3.473, 45.331, [-1, 0]), 3.404, 1.13, verdigris);
  // Inside the weaver's opening, follow the existing warp with a crossbar.
  const loom = face(b, 41, 0, 35.5, [1, 0]);
  for (const side of [-1, 1]) loom.block(wood, cedar, 0.06, 1.61, 0.083, side * 0.746, 1.526, -0.205);
  loom.block(wood, walnut, 1.624, 0.084, 0.097, 0, 2.261, -0.206);
  dyeShelf(face(b, 41, 0.953, 45.832, [1, 0]), [indigo, "#27608a", verdigris, "#68955c", saffron]);
  hood(face(b, 41, 2.918, 45.832, [1, 0]), 2.962, 0.797, verdigris);
  const returnWall = face(b, 43.807, 0, 48, [0, -1]);
  lattice(face(b, 43.807, 4.39, 48, [0, -1]), 1.944, 1.355, walnut);
  returnWall.block(stone, pale, 2.353, 0.113, 0.45, 0, 4.257, 0.218);
  cascade(returnWall, 0.08, 4.396, 0.365, 1.578, 0.913, 1176);
  sampleRail(face(b, 43.776, 2.82, 48, [0, -1]), 2.71, [1.57, 1.683, 1.41, 1.764],
    [indigo, madder, "#e4b059", verdigris], 0.061);
  lattice(face(b, 44.287, 1.217, 32, [0, 1]), 1.24, 1.534, indigo);
  hood(face(b, 44.287, 3.179, 32, [0, 1]), 2.005, 0.609);
}

// A gallery joining the two houses. Both elevations are finished because
// this short crossing frames North Court and the Souk in opposite directions.
function gallery(b: Batches) {
  const bridge = face(b, 49.5, 4.879, 57.31, [0, 1]);
  bridge.block(wood, walnut, 7.058, 0.23, 1.534, 0, 0, 0);
  bridge.block(wood, shadow, 7.058, 1.741, 1.402, 0, 0.967, 0);
  bridge.block(wood, cedar, 7.038, 0.157, 2.149, 0, 1.899, 0);
  bridge.block(wood, walnut, 7.038, 0.085, 2.221, 0, 2.02, 0);
  for (let i = -7; i <= 7; i++) {
    bridge.block(wood, cedar, 0.172, 0.158, 1.944, i * 0.461, -0.168, 0);
    bridge.block(wood, walnut, 0.108, 0.138, 2.247, i * 0.461, 1.786, 0);
  }
  for (const side of [-1, 1]) {
    const f = face(b, 49.5, 4.879, 57.31 + side * 0.704, [0, side]);
    for (const end of [-1, 1]) {
      f.block(wood, walnut, 0.216, 1.077, 0.232, end * 3.395, -0.679, -0.093);
      f.add(wood, cedar, box(0.152, 1.536, 0.177).rotateZ(end * 0.932).translate(end * 2.78, -0.652, -0.083));
    }
    for (const h of [0.06, 0.449, 1.684]) f.block(wood, cedar, 7.009, 0.094, 0.179, 0, h, 0.082);
    for (let i = -3; i <= 3; i++) {
      const u = i * 0.973;
      f.block(wood, walnut, 0.106, 1.646, 0.133, u - 0.469, 0.859, 0.071);
      f.add(wood, cedar, box(0.245, 0.245, 0.061).rotateZ(Math.PI / 4).translate(u, 0.257, 0.048));
      f.add(glaze, verdigris, box(0.141, 0.141, 0.043).rotateZ(Math.PI / 4).translate(u, 0.257, 0.089));
      for (let j = -3; j <= 3; j++) {
        f.block(wood, cedar, 0.038, 1.175, 0.061, u + j * 0.114, 1.076, 0.038);
      }
      for (let j = 0; j < 7; j++) f.block(wood, walnut, 0.902, 0.052, 0.045, u, 0.624 + j * 0.154, 0.077);
      const arc = Array.from({ length: 9 }, (_, j) => new Vector2(
        u + (j - 4) * 0.109, 1.341 + 0.232 * Math.sin(j * Math.PI / 8),
      ));
      f.add(wood, walnut, cutStone([...arc, new Vector2(u + 0.438, 1.668),
        new Vector2(u - 0.438, 1.668)], 0.081).translate(0, 0, 0.115));
    }
    f.block(wood, walnut, 0.106, 1.646, 0.133, 3.415, 0.859, 0.071);
  }
  cascade(bridge, 2.148, 0.386, 0.851, 1.274, 0.297, 249);
  sampleRail(face(b, 46, 4.205, 51.85, [1, 0]), 2.06, [0.716, 0.695, 0.742],
    [madder, "#c16744", saffron], 0.295);
  hood(face(b, 46, 6.297, 51.85, [1, 0]), 3.13, 0.873);
  const dyer = face(b, 46, 2.441, 52.2, [1, 0]);
  dyer.block(wood, walnut, 1.779, 0.076, 0.298, 0, 0, -0.135);
  drape(dyer, 0.371, 0, -0.049, 0.617, 1.263, "#9d412c");
  drape(dyer, -0.415, 0, -0.049, 0.693, 1.11, "#315172");
  const sill = face(b, 53, 4.362, 59.903, [-1, 0]);
  sill.block(stone, pale, 1.568, 0.105, 0.373, 0, 0, 0.18);
  cascade(sill, 0, 0.116, 0.297, 1.337, 0.858, 926, false);
}

// A shaded, paired stone loggia in front of the house's two real windows.
// Side cheeks return the balcony to the facade. The capitals and corbels
// bear on the same axes as the balustrade and the voussoirs.
function loggia(b: Batches) {
  const f = face(b, 49.5, 3.83, 80, [0, -1]);
  for (const [y, h, d, color] of [[0, 0.218, 1.315, limestone], [-0.14, 0.073, 1.366, ochre],
    [0.164, 0.091, 1.381, pale], [3.088, 0.158, 1.343, ochre], [3.232, 0.145, 1.53, pale]] as const) {
    f.block(stone, color, 6.734, h, d, 0, y, d / 2 - 0.011);
  }
  for (const u of [-3.141, 0, 3.141]) {
    f.block(stone, limestone, 0.349, 2.181, 0.367, u, 1.218, 1.093);
    for (const h of [0.31, 1.971, 2.082]) f.block(stone, h > 2 ? pale : ochre, 0.465, 0.127, 0.466, u, h, 1.093);
    for (let i = 0; i < 3; i++) {
      const d = 1.175 - i * 0.314;
      f.block(stone, i === 1 ? ochre : pale, 0.383 - i * 0.054, 0.161, d, u, -0.25 - i * 0.157, d / 2 - 0.011);
    }
  }
  for (const side of [-1, 1]) {
    const x = side * 1.57;
    const archline = (offset: number) => Array.from({ length: 17 }, (_, i) => {
      const t = (i - 8) / 8;
      return new Vector2(x + t * (1.397 + offset), 2.143 + (0.648 + offset) * Math.cos(t * Math.PI / 2));
    });
    f.add(stone, limestone, cutStone([...archline(0), new Vector2(x + 1.57, 2.143),
      new Vector2(x + 1.57, 3.015), new Vector2(x - 1.57, 3.015), new Vector2(x - 1.57, 2.143)],
    0.348).translate(0, 0, 1.091));
    f.add(stone, ochre, cutStone([...archline(0.118), ...archline(0.019).reverse()], 0.067).translate(0, 0, 1.293));
    for (const y of [0.254, 0.965]) {
      f.block(wood, walnut, 2.829, 0.097, 0.134, x, y, 1.157);
      f.block(wood, walnut, 0.11, 0.097, 1.171, side * 3.192, y, 0.58);
    }
    for (let i = -7; i <= 7; i++) {
      f.add(stone, pale, new CylinderGeometry(0.045, 0.073, 0.63, 7).translate(x + i * 0.177, 0.61, 1.157));
    }
    for (let i = 1; i <= 5; i++) f.block(wood, cedar, 0.065, 0.64, 0.063, side * 3.192, 0.61, 0.167 * i);
    lamp(f, x, 3.03, 0.554, 0.331);
    cascade(f, x + side * 0.762, 1.047, 1.208, 0.91, 1.04, side + 319);
  }
}

function northCourt(b: Batches) {
  windcatcher(b, 48.237, 10.078, 81.806, "#e2ac75");
  loggia(b);
  const court = face(b, 49.5, 0, 80, [0, -1]);
  arch(court, 1.03, 1.965, 0.818, 0.197, ochre);
  lattice(face(b, 49.5, 0.946, 80, [0, -1]), 1.571, 1.104, verdigris);
  const fan = Array.from({ length: 17 }, (_, i) => new Vector2(
    Math.cos(i * Math.PI / 16) * 0.786, 2.135 + Math.sin(i * Math.PI / 16) * 0.539,
  ));
  court.add(wood, shadow, cutStone(fan, 0.094).translate(0, 0, 0.043));
  for (let i = 1; i < 16; i += 2) {
    const p = fan[i]!;
    const dy = p.y - 2.135;
    court.add(wood, cedar, box(0.036, Math.hypot(p.x, dy), 0.049)
      .rotateZ(-Math.atan2(p.x, dy)).translate(p.x / 2, 2.135 + dy / 2, 0.107));
  }
  for (const u of [-2.131, 2.131]) {
    court.block(stone, ochre, 0.921, 0.921, 0.088, u, 1.736, 0.042);
    court.block(glaze, "#1b605f", 0.796, 0.796, 0.071, u, 1.736, 0.092);
    for (const a of [0, Math.PI / 4]) {
      court.add(stone, limestone, box(0.52, 0.52, 0.061).rotateZ(a).translate(u, 1.736, 0.144 + a * 0.01));
    }
    court.add(glaze, indigo, new CylinderGeometry(0.184, 0.198, 0.053, 8)
      .rotateX(Math.PI / 2).translate(u, 1.736, 0.189));
    court.add(iron, brass, new CylinderGeometry(0.062, 0.105, 0.062, 8)
      .rotateX(Math.PI / 2).translate(u, 1.736, 0.237));
  }
  // Lift the gallery and its corbels over the new entrance into Loom Hall.
  hood(face(b, 53, 7.771, 66.5, [-1, 0]), 8.368, 1.097, verdigris);
  const balcony = face(b, 53, 5.329, 66.5, [-1, 0]);
  balcony.block(stone, limestone, 7.837, 0.162, 0.946, 0, 0, 0.46);
  balcony.block(wood, walnut, 7.694, 0.151, 0.196, 0, 2.361, 0.821);
  for (const u of [-3.711, -1.423, 1.423, 3.711]) {
    balcony.block(wood, verdigris, 0.156, 2.277, 0.151, u, 1.194, 0.816);
    balcony.block(wood, cedar, 0.19, 0.18, 0.926, u, -0.168, 0.461);
    balcony.add(wood, walnut, box(0.114, 0.939, 0.15).rotateX(0.952).translate(u, -0.481, 0.386));
  }
  balcony.block(wood, cedar, 7.647, 0.089, 0.12, 0, 0.965, 0.817);
  for (let i = -20; i <= 20; i++) balcony.block(iron, bronze, 0.029, 0.878, 0.028, i * 0.18, 0.516, 0.81);
  for (const [u, width, fall, seed] of [[2.84, 1.437, 1.185, 238], [-0.558, 1.414, 1.061, 361]] as const) {
    balcony.block(wood, walnut, width + 0.049, 0.224, 0.241, u, 0.918, 0.966);
    for (const s of [-1, 1]) balcony.block(iron, bronze, 0.045, 0.242, 0.341, u + s * width * 0.389, 0.918, 0.935);
    cascade(balcony, u, 1.03, 1.109, width, fall, seed, seed !== 238);
  }
  sampleRail(face(b, 53, 4.212, 73.616, [-1, 0]), 2.362, [0.54, 0.622, 0.501],
    [verdigris, "#c15431", saffron], 0.31);
  hood(face(b, 53, 6.347, 73.616, [-1, 0]), 3.087, 0.882);
  const tintRack = face(b, 53.01, 2.593, 73.623, [-1, 0]);
  // The plaster opens behind the display, so hang it from the lintel.
  for (const u of [-1.089, 1.089]) tintRack.block(wood, walnut, 0.074, 0.279, 0.075, u, 0.153, 0.037);
  sampleRail(tintRack, 2.083, [0.963, 0.635, 0.423, 0.492],
    ["#305380", "#a83c31", "#c58332", verdigris], 0.091);
  hood(face(b, 53, 3.196, 78.193, [-1, 0]), 1.893, 0.753);
  hood(face(b, 41, 4.725, 64.5, [1, 0]), 3.631, 1.11);
  hood(face(b, 41, 6.163, 74, [1, 0]), 2.858, 0.814);
  arch(face(b, 41, 0, 74, [1, 0]), 0.821, 2.331, 0.521, 0.17, ochre);
  lattice(face(b, 43.5, 1.211, 62, [0, 1]), 1.717, 1.507, walnut);
  hood(face(b, 43.5, 3.257, 62, [0, 1]), 2.468, 0.72);
}

function connectors(b: Batches) {
  // Two lane mouths and the taller, shaded lane at the Rug Gate.
  lattice(face(b, 40.7, 1.196, 13.049, [0, -1]), 1.527, 1.339, indigo);
  lattice(face(b, 46.05, 1.491, 9.076, [-1, 0]), 0.834, 1.557, walnut);
  const south = face(b, 40.7, 3.063, 13.049, [0, -1]);
  hood(south, 2.394, 0.69);
  cascade(south, 0.204, 0.218, 0.754, 1.581, 0.605, 72, false);
  sampleRail(face(b, 44.159, 2.92, 7.952, [0, 1]), 2.834, [1.825, 1.683, 2.083, 1.756],
    [madder, "#7e3b38", saffron, indigo], 0.08);
  lattice(face(b, 44.293, 1.382, 81.049, [0, -1]), 1.617, 1.483, verdigris);
  hood(face(b, 44.293, 3.527, 81.049, [0, -1]), 2.49, 0.834);
  const wall = face(b, 44.293, 6.814, 81.049, [0, -1]);
  wall.block(stone, limestone, 3.156, 0.182, 0.442, 0, 0, 0.215);
  cascade(wall, -0.561, 0.149, 0.362, 1.124, 1.358, 113);
  // A rib across the north exit, between the corner pipe and the turn.
  // Below the spring the two pilasters only thicken the wall by 18 cm.
  const exit = face(b, 40.346, 4.265, 78.5, [1, 0]);
  function curve(t: number, r: number) {
    return new Vector2(Math.sin(t) * r, Math.cos(t) * r * 0.733);
  }
  const rib = (r: number) => Array.from({ length: 19 }, (_, i) => curve((i - 9) * Math.PI / 18, r));
  exit.add(stone, "#ab7756", cutStone([...rib(2.271), ...rib(2.487).reverse()], 0.493));
  for (let i = -9; i < 9; i++) {
    const a = Math.PI * (i + 0.024) / 18;
    const d = Math.PI * (i + 0.976) / 18;
    exit.add(stone, i % 2 ? pale : ochre, cutStone([
      curve(a, 2.26), curve(d, 2.26), curve(d, 2.504), curve(a, 2.504),
    ], 0.526));
  }
  for (const side of [-1, 1]) {
    exit.block(stone, limestone, 0.182, 4.158, 0.442, side * 2.416, -2.186, 0);
    for (const h of [-4.174, -0.259, -0.083]) {
      exit.block(stone, h > -0.2 ? pale : ochre, 0.242, 0.178, 0.571, side * 2.38, h, 0);
    }
    const panel = face(b, 40.346, 1.304, side === 1 ? 81 : 76, [0, -side]);
    panel.block(glaze, "#245954", 0.241, 1.719, 0.036, 0, 0.859, 0.19);
    for (const u of [-0.132, 0.132]) panel.block(stone, ochre, 0.041, 1.751, 0.063, u, 0.859, 0.192);
    for (let i = 0; i < 6; i++) {
      panel.add(iron, brass, box(0.129, 0.129, 0.027).rotateZ(Math.PI / 4)
        .translate(0, 0.137 + i * 0.289, 0.21));
      panel.add(glaze, verdigris, box(0.077, 0.077, 0.026).rotateZ(Math.PI / 4)
        .translate(0, 0.137 + i * 0.289, 0.224));
    }
  }
  lattice(face(b, 36.249, 1.29, 67, [0, 1]), 1.42, 1.503, verdigris);
  lattice(face(b, 39.517, 1.227, 72, [0, -1]), 1.194, 1.208, walnut);
  // The southern wall steps back 9 cm inside the reveal at X 37.16–37.84.
  // Seat both beams in full-depth masonry to its east.
  const pergola = face(b, 38.976, 4.983, 69.5, [1, 0]);
  for (const side of [-1, 1]) {
    pergola.block(wood, walnut, 5.061, 0.246, 0.187, 0, 0, side * 0.917);
    for (const end of [-1, 1]) {
      pergola.block(wood, cedar, 0.145, 0.52, 0.185, end * 2.432, -0.271, side * 0.917);
    }
  }
  for (let i = -7; i <= 7; i++) pergola.block(wood, cedar, 0.119, 0.115, 2.773, i * 0.335, 0.173, 0);
  cascade(pergola, 0.392, 0.244, 1.212, 1.351, 0.447, 386, false);
}

export function buildEastQuarter(batches: Batches): void {
  northRoofs(batches);
  alley(batches);
  souk(batches);
  gallery(batches);
  northCourt(batches);
  connectors(batches);
}

import { packedBales, teaCaddies } from "./merchantGoods";
import { westRoofs } from "./upperStoreys";
import { BufferGeometry, Color, CylinderGeometry, Float32BufferAttribute, LatheGeometry, RingGeometry, TorusGeometry, Vector2 } from "three";
import { box, type Batches, type StreetAtmosphere } from "./buildStreetAtmosphere";
import { bronze, cutStone, face, glaze, iron, limestone, ochre, stone, walnut, wood, type Face } from "./courtGeometry";
import { cascade } from "./courtGarden";

const sand = "#d8b884";
const ivory = "#fae5ba";
const cedar = "#ae7343";
const dark = "#39261d";
const copper = "#db8643";
const brass = "#edbd67";
const jade = "#34766a";
const blue = "#305268";

// The caravan gateway occupies the two southern roof corners. The packer's
// gallery and permanent loading hood replace the old rooftop plant and shade.
export function dressWest(data: StreetAtmosphere): StreetAtmosphere {
  return {
    ...data,
    rooftop: data.rooftop.filter(r => !/^R8_ROOF_(?:ss-e_013[0124]|ss-w_0142|cc-w_007[5-9]|sn-w_012[23])$/.test(r.id)),
    // The original terrace drain lengths included the 1.4 m rise twice.
    // Discard loose wire ends on recessed wall panels without a receiver.
    wallKit: data.wallKit.filter(k => !/^R8_CABLE_(?:lnw-n|lsw-s|sn-n|tl-w)$/.test(k.id)).map(k => {
      if (k.id === "R8_PIPE_tt-w") return { ...k, center: [10.95, 65.6], size: [0.1, 6.85, 0.1] };
      if (k.id === "R8_PIPE_tt-e") return { ...k, size: [0.1, 9.55, 0.1] };
      if (k.id === "R8_CABLE_sn-w") return { ...k, z: 3.407 };
      if (k.id === "R8_METER_sn-w") return { ...k, center: [3, 57.179], cableTopZ: 3.407 };
      return k;
    }),
    // The dividing wall has inset panels on both sides. Carry the end
    // fittings through to the stone, leaving the two flush piers alone.
    spans: data.spans.filter(span => !/SERVICE_NORTH_00[67]/.test(span.id)).map(span => {
      if (/^R8_SPAN_SERVICE_NORTH_(009|010)$/.test(span.id)) {
        return { ...span, b: [10.09, span.b[1], span.b[2]] };
      }
      if (span.id.startsWith("R8_SPAN_TEA_TERRACE_")) return { ...span, a: [10.95, span.a[1], span.a[2]] };
      return span;
    }),
    awnings: [
      ...data.awnings.filter(a => a.id !== "R8_AWNING_sn-w-DELIVERY-2"),
      { id: "packer-cloth", center: [3, 45.217], inward: [1, 0], widthM: 3.33, depthM: 1.58,
        topZ: 3.15, frontZ: 2.84, valanceM: 0.2, color: "#ac512a", stripe: "#e0ad61", scallop: true },
      { id: "cooper-cloth", center: [10, 25.6], inward: [-1, 0], widthM: 3.51, depthM: 1.14,
        topZ: 3.25, frontZ: 2.86, valanceM: 0.22, color: "#34645f", stripe: null, scallop: false },
      { id: "brass-cloth", center: [15.43, 81], inward: [0, -1], widthM: 2.49, depthM: 1.05,
        topZ: 3.3, frontZ: 2.88, valanceM: 0.22, color: "#993d22", stripe: null, scallop: true },
      { id: "north-cloth", center: [3, 77.6], inward: [1, 0], widthM: 2, depthM: 0.94,
        topZ: 2.98, frontZ: 2.79, valanceM: 0.2, color: "#326566", stripe: "#ac925d", scallop: true },
    ],
  };
}

function rosette(f: Face, u: number, v: number, out: number, radius: number, color: string) {
  for (const a of [0, Math.PI / 4]) {
    f.add(glaze, color, box(radius * 1.42, radius * 1.42, 0.029).rotateZ(a).translate(u, v, out + a * 0.008));
  }
  f.add(iron, brass, new CylinderGeometry(radius * 0.47, radius * 0.55, 0.025, 8)
    .rotateX(Math.PI / 2).translate(u, v, out + 0.029));
}

function louvres(f: Face, x: number, sill: number, width: number, height: number, color: string) {
  f.block(wood, dark, width, height, 0.08, x, sill + height / 2, 0.038);
  const rows = Math.ceil((height - 0.1) / 0.131);
  for (let i = 0; i < rows; i++) {
    f.add(wood, color, box(width - 0.08, 0.106, 0.043).rotateX(-0.65)
      .translate(x, sill + 0.05 + (i + 0.5) * (height - 0.1) / rows, 0.125));
  }
  for (const side of [-1, 1]) {
    f.block(wood, walnut, 0.088, height, 0.184, x + side * (width / 2 - 0.035), sill + height / 2, 0.09);
  }
  f.block(stone, limestone, width + 0.18, 0.11, 0.226, x, sill, 0.11);
  f.block(wood, cedar, width + 0.11, 0.095, 0.204, x, sill + height, 0.1);
}

// Glazed fanlights cast a dark rim against pale dressed jambs. The arched
// panels sit against existing closed walls and never suggest an open route.
function fanlight(f: Face, u: number, sill: number, color: string) {
  const arc = (r: number) => Array.from({ length: 11 }, (_, i) => {
    const a = Math.PI * i / 10;
    return new Vector2(u + r * Math.cos(a), sill + 1.18 + r * Math.sin(a));
  });
  f.add(wood, dark, cutStone([new Vector2(u + 0.56, sill), ...arc(0.56), new Vector2(u - 0.56, sill)],
    0.07).translate(0, 0, 0.034));
  f.add(stone, limestone, cutStone([...arc(0.69), ...arc(0.53).reverse()], 0.167).translate(0, 0, 0.085));
  for (const side of [-1, 1]) {
    f.block(stone, limestone, 0.16, 1.18, 0.17, u + side * 0.61, sill + 0.59, 0.084);
    f.block(stone, ochre, 0.194, 0.09, 0.2, u + side * 0.61, sill + 1.145, 0.1);
  }
  for (let i = -3; i <= 3; i++) {
    f.add(wood, cedar, box(0.035, 0.54, 0.043, 0, 0.27).rotateZ(i * Math.PI / 8).translate(u, sill + 1.18, 0.101));
    f.block(wood, color, 0.125, 1.15, 0.046, u + i * 0.142, sill + 0.58, 0.087);
  }
  f.block(wood, walnut, 1.09, 0.089, 0.123, u, sill + 1.16, 0.093);
  for (const v of [0.2, 0.93]) f.block(iron, bronze, 1.084, 0.046, 0.037, u, sill + v, 0.126);
  f.block(stone, sand, 1.49, 0.106, 0.235, u, sill, 0.116);
}

function lattice(f: Face, u: number, sill: number, color: string) {
  const width = 1.38;
  f.block(wood, dark, width, 1.53, 0.066, u, sill + 0.762, 0.031);
  for (const side of [-1, 1]) {
    f.block(wood, walnut, 0.119, 1.585, 0.153, u + side * width / 2, sill + 0.764, 0.075);
    f.block(wood, color, width, 0.136, 0.164, u, sill + 0.763 + side * 0.712, 0.079);
  }
  for (let j = -4; j <= 4; j++) {
    const p = j * 0.14, len = 1.285 - 2 * Math.abs(p);
    for (const direction of [-1, 1]) {
      f.add(wood, cedar, box(0.033, Math.SQRT2 * len, 0.033).rotateZ(direction * Math.PI / 4)
        .translate(u + p, sill + 0.763 + direction * p, 0.103 + direction * 0.012));
    }
  }
  f.block(stone, sand, width + 0.231, 0.108, 0.23, u, sill - 0.074, 0.114);
}

function arbor(f: Face, width: number, projection: number, flowers: boolean, seed: number) {
  const span = width / 2 - 0.17;
  for (const u of [-span, span]) {
    f.block(wood, walnut, 0.113, 0.52, 0.12, u, -0.22, 0.056);
    f.add(wood, cedar, box(0.084, Math.hypot(0.4, projection - 0.12), 0.09)
      .rotateX(Math.atan2(projection - 0.12, 0.4)).translate(u, -0.225, projection / 2));
  }
  f.block(wood, walnut, width, 0.117, 0.13, 0, 0, projection - 0.08);
  f.block(wood, cedar, width, 0.116, 0.125, 0, 0, 0.054);
  const n = Math.ceil(width / 0.27);
  for (let i = 0; i <= n; i++) {
    f.block(wood, i % 2 ? cedar : walnut, 0.081, 0.09, projection + 0.126,
      (width - 0.09) * (i / n - 0.5), 0.084, projection / 2 + 0.04);
  }
  f.block(stone, ochre, width - 0.17, 0.18, 0.3, 0, 0.207, projection - 0.19);
  const plantedWidth = Math.min(width - 0.23, flowers ? 1.81 : 1.43);
  const center = (seed % 2 ? 0.37 : -0.36) * (width - plantedWidth);
  cascade(f, center, 0.279, projection - 0.104, plantedWidth, flowers ? 0.83 : 0.53, seed, flowers);
  if (width > 3.8) cascade(f, -center, 0.279, projection - 0.104, 1.09, 0.47, seed + 7, false);
}

function slattedShade(f: Face, width: number, length: number) {
  // Roof slats bear on three full-depth beams and the end wall plates.
  for (const u of [-width / 2 + 0.09, width / 2 - 0.09]) {
    f.block(wood, dark, 0.2, 0.17, length + 0.27, u, 0, length / 2);
  }
  for (const z of [0, length / 2, length]) {
    f.block(wood, walnut, width + 0.045, 0.168, 0.17, 0, 0.143, z);
    for (const side of [-1, 1]) {
      f.add(wood, cedar, box(0.89, 0.112, 0.14).rotateZ(-side * 0.48).translate(side * (width / 2 - 0.4), -0.14, z));
    }
  }
  const count = Math.floor(width / 0.225);
  for (let i = 0; i < count; i++) {
    f.add(wood, i % 3 ? cedar : "#c08a54", box(0.16, 0.063, length + 0.295).rotateZ(0.26)
      .translate((i + 0.5 - count / 2) * width / count, 0.263, length / 2));
  }
}

// The low service façades end at 5.6 m. Heavy piers and windcatchers on
// those roofs carry a deeper, twin-faced segmental gateway into the yard.
function caravanGate(b: Batches) {
  const gate = face(b, 6.5, 4.33, 29.52, [0, 1]);
  const point = (t: number, r: number) => new Vector2(
    (3.095 + r) * Math.sin(t * Math.PI / 2), (2.32 + r) * Math.cos(t * Math.PI / 2));
  const inner = Array.from({ length: 24 }, (_, i) => point(2 * i / 23 - 1, 0.012));
  gate.add(stone, "#b78857", cutStone([
    new Vector2(-3.5, 0), ...inner, new Vector2(3.5, 0), new Vector2(3.5, 3.23), new Vector2(-3.5, 3.23),
  ], 0.672));
  for (let i = 0; i < 23; i++) {
    const a = 2 * (i + 0.036) / 23 - 1;
    const e = 2 * (i + 0.964) / 23 - 1;
    const outer = i === 11 ? 0.56 : 0.4;
    gate.add(stone, i === 11 ? ivory : i % 2 ? "#e2b16c" : limestone,
      cutStone([point(a, 0), point(e, 0), point(e, outer), point(a, outer)], i === 11 ? 0.884 : 0.816, 0.008));
  }
  for (const side of [-1, 1]) {
    const shaft = face(b, side < 0 ? 3 : 10, 0, 29.52, [-side, 0]);
    shaft.block(stone, sand, 0.738, 4.24, 0.157, 0, 2.12, 0.076);
    for (const u of [-0.228, 0.228]) {
      shaft.add(stone, ivory, new CylinderGeometry(0.076, 0.089, 3.65, 12).translate(u, 2.22, 0.171));
    }
    for (const [y, w, h, d] of [[0.17, 0.847, 0.34, 0.287], [0.39, 0.81, 0.108, 0.276],
      [4, 0.805, 0.131, 0.292], [4.143, 0.858, 0.16, 0.32], [4.279, 0.899, 0.134, 0.462]] as const) {
      shaft.block(stone, y === 4 ? ochre : limestone, w, h, d, 0, y, d / 2);
    }
    // The towers straddle the two roof bearings, clear of the drainpipe
    // at Z28.9 and the small room beginning at Z30.82.
    const tower = face(b, 6.5 + 4.34 * side, 5.045, 29.52, [0, 1]);
    const tall = side < 0 ? 4.66 : 3.51;
    tower.block(stone, sand, 1.71, tall, 1.66, 0, tall / 2, 0);
    tower.block(stone, ochre, 1.806, 0.19, 1.76, 0, 0.587, 0);
    tower.block(stone, ochre, 1.806, 0.17, 1.756, 0, tall - 1.74, 0);
    tower.block(stone, limestone, 1.986, 0.176, 1.91, 0, tall - 0.055, 0);
    tower.block(stone, "#b77845", 1.773, 0.089, 1.721, 0, tall + 0.074, 0);
    for (const sign of [-1, 1]) {
      const vent = face(b, 6.5 + 4.34 * side, 5.045 + tall - 1.554, 29.52 + 0.83 * sign, [0, sign]);
      for (const x of [-0.385, 0.385]) louvres(vent, x, 0, 0.535, 1.247, walnut);
      rosette(face(b, 6.5, 4.33, 29.52, [0, sign]), side * 2.802, 2.233, 0.347, 0.374, jade);
    }
  }
  gate.block(stone, limestone, 7.154, 0.146, 0.95, 0, 3.236, 0);
  gate.block(stone, ochre, 7.09, 0.106, 0.869, 0, 3.36, 0);
  for (let i = -8; i <= 8; i++) {
    gate.block(wood, walnut, 0.139, 0.125, 0.913, i * 0.39, 3.11, 0);
  }
  // The eastern tower projects past the courtyard-facing return.
  const returnWall = face(b, 10.84, 5.045, 30, [0, 1]);
  for (const u of [-0.48, 0.48]) {
    returnWall.block(stone, sand, 0.237, 0.18, 0.354, u, -0.087, 0.176);
    returnWall.block(stone, ochre, 0.209, 0.18, 0.218, u, -0.26, 0.107);
  }
}

// Ribbed cotton parasol hung from the stone garden wall. The valance is
// 4.25 m above the terrace, leaving its elevation and the floor entirely free.
function teaShade(b: Batches) {
  const wall = face(b, 10.95, 0, 60.8, [1, 0]);
  wall.block(wood, walnut, 0.307, 1.897, 0.291, 0, 6.441, 0.135);
  wall.block(wood, cedar, 0.168, 0.107, 0.974, 0, 5.671, 0.482);
  wall.add(wood, walnut, box(0.137, 2.389, 0.124).rotateX(1.202).translate(0, 6.088, 1.996));
  wall.add(iron, bronze, box(0.048, 3.12, 0.048).rotateX(1.702).translate(0, 7.077, 1.553));
  wall.add(iron, brass, new CylinderGeometry(0.062, 0.088, 0.508, 10).translate(0, 6.669, 3.08));

  const f = face(b, 14.03, 0, 60.8, [0, 1]);
  const positions: number[] = [];
  const colors: number[] = [];
  const segments = 12;
  for (let i = 0; i < segments; i++) {
    const dye = new Color(i % 2 ? "#39806f" : "#2e675c");
    const point = (s: number, t: number, drop: number, trim: boolean) => {
      const a = (i + t) * 2 * Math.PI / segments;
      const scallop = Math.sin(t * Math.PI);
      const radius = 2.36 * s * (1 - 0.027 * scallop);
      const y = 6.764 - s * (0.818 + 0.075 * scallop) - drop;
      positions.push(radius * Math.sin(a), y, radius * Math.cos(a));
      const tint = trim ? new Color("#edc37b") : dye;
      colors.push(tint.r, tint.g, tint.b);
    };
    const rib = box(0.034, 0.041, 2.485).rotateX(0.334).translate(0, 6.316, 1.18).rotateY(i * Math.PI * 2 / segments);
    f.add(wood, cedar, rib);
    for (let j = 0; j < 6; j++) {
      const a = j / 6, c = (j + 1) / 6;
      const hem = (t: number) => 0.139 + 0.07 * Math.sin(t * Math.PI);
      point(0, a, 0, false); point(0.91, a, 0, false); point(0.91, c, 0, false);
      for (const [s0, s1, valance] of [[0.91, 0.95, false], [0.95, 1, false], [1, 1, true]] as const) {
        const stripe = s0 === 0.91;
        for (const t of [a, c]) {
          point(s0, t, 0, stripe); point(s1, a, valance ? hem(a) : 0, stripe);
          if (t === a) point(s0, c, 0, stripe);
          else point(s1, c, valance ? hem(c) : 0, stripe);
        }
      }
    }
  }
  const cloth = new BufferGeometry();
  cloth.setAttribute("position", new Float32BufferAttribute(positions, 3));
  cloth.setAttribute("color", new Float32BufferAttribute(colors, 3));
  cloth.computeVertexNormals();
  f.colored("cloth", cloth);
  f.add(iron, brass, new CylinderGeometry(0.095, 0.17, 0.178, 12).translate(0, 6.708, 0));
}

// A coppersmith shows trays on pegs over a single shallow plinth.
function coppersmith(f: Face) {
  f.block(wood, dark, 2.14, 1.635, 0.066, 0, 1.8, 0.03);
  for (const v of [1.077, 1.847, 2.56]) f.block(wood, cedar, 2.23, 0.09, 0.174, 0, v, 0.083);
  for (const side of [-1, 1]) {
    f.block(wood, walnut, 0.09, 1.687, 0.162, side * 1.08, 1.82, 0.08);
    f.add(wood, cedar, box(0.105, 0.307, 0.102).rotateX(0.521).translate(side * 0.928, 0.749, 0.083));
  }
  f.block(stone, sand, 2.32, 0.128, 0.247, 0, 0.94, 0.12);
  for (const v of [1.47, 2.188]) {
    const count = v < 2 ? 3 : 4;
    const r = count === 3 ? 0.289 : 0.222;
    for (let i = 0; i < count; i++) {
      const u = (i - count / 2 + 0.5) * (2.027 / count);
      const color = i % 2 ? brass : copper;
      f.add(iron, color, new CylinderGeometry(r, r * 0.795, 0.089, 16)
        .rotateX(Math.PI / 2).translate(u, v, 0.106));
      f.add(iron, brass, new RingGeometry(r * 0.86, r * 0.969, 16).translate(u, v, 0.153));
      f.add(glaze, i % 2 ? blue : jade, new RingGeometry(r * 0.683, r * 0.762, 16).translate(u, v, 0.154));
      rosette(f, u, v, 0.156, r * 0.466, i % 2 ? "#65503a" : blue);
    }
  }
}

// Coopers' hoops and wooden cart wheels hang from a peg rail. Keep the
// recess visible between the spokes rather than painting a wheel on it.
function wheels(f: Face, width: number) {
  f.block(wood, walnut, width, 0.119, 0.105, 0, 2.53, 0.05);
  for (const side of [-1, 1]) {
    const r = (width / 5.1) * (side < 0 ? 1 : 0.85);
    const x = side * width * 0.242, y = 2.425 - r;
    f.block(iron, bronze, 0.058, 0.22, 0.162, x, 2.48, 0.076);
    f.add(wood, cedar, new TorusGeometry(r, 0.067, 6, 24).translate(x, y, 0.113));
    f.add(iron, bronze, new TorusGeometry(r + 0.056, 0.023, 5, 24).translate(x, y, 0.113));
    for (let i = 0; i < 6; i++) {
      f.add(wood, i % 2 ? walnut : cedar, box(0.048, 2 * r, 0.056).rotateZ(i * Math.PI / 6).translate(x, y, 0.112));
    }
    f.add(iron, bronze, new CylinderGeometry(0.114, 0.142, 0.193, 12).rotateX(Math.PI / 2).translate(x, y, 0.138));
    f.add(iron, brass, new CylinderGeometry(0.058, 0.065, 0.045, 10).rotateX(Math.PI / 2).translate(x, y, 0.23));
  }
}

function teaGarden(b: Batches) {
  teaShade(b);
  teaCaddies(face(b, 19, 0, 58.01, [-1, 0]));
  const wall = face(b, 10.95, 0, 60.8, [1, 0]);
  for (const side of [-1, 1]) {
    fanlight(wall, side * 3.072, 2.519, jade);
    lattice(wall, side * 1.478, 2.697, jade);
  }
  const center = 3.394;
  wall.add(stone, limestone, new CylinderGeometry(0.586, 0.644, 0.146, 12).rotateX(Math.PI / 2).translate(0, center, 0.07));
  wall.add(glaze, jade, new CylinderGeometry(0.547, 0.577, 0.038, 12).rotateX(Math.PI / 2).translate(0, center, 0.155));
  for (let i = 0; i < 12; i++) {
    const petal = [new Vector2(0, 0.148), new Vector2(0.074, 0.324),
      new Vector2(0, 0.478), new Vector2(-0.074, 0.324)];
    wall.add(glaze, i % 2 ? ivory : brass, cutStone(petal, 0.045).rotateZ(i * Math.PI / 6).translate(0, center, 0.187));
  }
  rosette(wall, 0, center, 0.187, 0.163, blue);
  for (const u of [-3.93, 3.93]) {
    wall.block(wood, walnut, 0.116, 2.806, 0.139, u, 3.328, 0.07);
    wall.block(stone, sand, 0.176, 0.136, 0.188, u, 1.94, 0.092);
  }
  wall.block(wood, walnut, 8.042, 0.196, 0.25, 0, 4.65, 0.121);
  for (const offset of [-2.91, 0, 2.79]) {
    arbor(face(b, 10.95, 4.806, 60.8 + offset, [1, 0]), 2.655, 0.744, offset !== 0, 129 + offset * 100);
  }
  const gallery = face(b, 19, 0, 60, [-1, 0]);
  for (const u of [-1.11, 1.136]) {
    gallery.block(wood, cedar, 1.398, 0.242, 0.286, u, 5.099, 0.115);
    for (const s of [-1, 1]) {
      gallery.add(wood, walnut, box(0.084, 0.33, 0.071).rotateX(0.74).translate(u + s * 0.512, 4.872, 0.102));
    }
    gallery.block(wood, walnut, 1.47, 0.067, 0.316, u, 5.219, 0.129);
    cascade(gallery, u, 5.199, 0.197, 1.219, 0.312, u < 0 ? 438 : 754, u > 0);
  }
  // Back of the installed seating recess is 70 cm behind the shop plane.
  const bench = face(b, 19.7, 0, 60.57, [-1, 0]);
  for (let i = -2; i <= 2; i++) {
    rosette(bench, i * 0.29, 2.68, 0.013, i === 0 ? 0.173 : 0.124, i % 2 ? blue : jade);
  }
  bench.block(wood, cedar, 1.73, 0.094, 0.085, 0, 2.365, 0.04);
  // Preserve the entire run of the installed rails and all open steps.
  arbor(face(b, 10.95, 4.385, 52, [1, 0]), 4.61, 0.72, false, 402);
  for (const z of [50.68, 53.32]) louvres(face(b, 10.95, 0, z, [1, 0]), 0, 2.69, 1.525, 1.02, jade);
  arbor(face(b, 19, 4.342, 51.933, [-1, 0]), 3.932, 0.647, true, 338);
  const hall = face(b, 17, 0, 48, [0, 1]);
  for (const u of [-0.786, 0.786]) fanlight(hall, u, 2.31, walnut);
  arbor(face(b, 17, 5.23, 48, [0, 1]), 3.49, 0.765, false, 140);
  // Stairs fall northwards. These windows face the handrail on the far side.
  for (const z of [67.65, 70.47]) lattice(face(b, 19, 0, z, [-1, 0]), 0, z < 69 ? 2.13 : 1.48, jade);
  louvres(face(b, 10.86, 0, 69.18, [1, 0]), 0, 3.18, 2.274, 1.289, walnut);
  arbor(face(b, 10.86, 3.934, 74, [1, 0]), 3.176, 0.611, false, 853);
  louvres(face(b, 10.86, 0, 74, [1, 0]), 0, 1.348, 2.175, 1.209, jade);
  fanlight(face(b, 18, 0, 76.6, [0, -1]), 0, 1.051, jade);
  // Leave the full-height downpipe on the return at X20.6 visible.
  louvres(face(b, 19.766, 0, 72, [0, 1]), 0, 1.234, 1.086, 1.465, walnut);
  louvres(face(b, 20, 0, 76.5, [0, -1]), 0, 4.031, 1.172, 1.457, jade);
}

// The packer's upper gallery sits on the existing roof deck, inside the
// street parapet. Its east eave is carried on timber brackets.
function packingHouse(b: Batches) {
  packedBales(face(b, 3, 0, 44.34, [1, 0]));
  // Rebate the counter against the new gate with a narrow hardwood jamb.
  const post = face(b, 3, 0, 43.439, [1, 0]);
  post.block(wood, walnut, 0.145, 2.804, 0.237, 0, 1.402, 0.094);
  for (const h of [0.163, 1.06, 2.57]) post.block(iron, bronze, 0.167, 0.091, 0.246, 0, h, 0.098);
  const gallery = face(b, 2.72, 4.962, 42.827, [1, 0]);
  gallery.block(stone, "#cf985f", 8.649, 3.06, 2.872, 0, 1.524, -1.436);
  gallery.block(wood, dark, 8.858, 0.181, 3.269, 0, 3.049, -1.318);
  gallery.block(stone, sand, 8.953, 0.127, 3.385, 0, 3.201, -1.31);
  for (let i = -2; i <= 2; i++) {
    fanlight(gallery, i * 1.625, 0.768, i % 2 ? walnut : "#875840");
    for (const sign of [-1, 1]) {
      gallery.add(wood, cedar, box(0.117, 0.512, 0.115).rotateX(0.865)
        .translate(i * 1.625 + sign * 0.546, 2.82, 0.16));
    }
  }
  // The packer's wheel repair pegs moved inside the new side passage.
  wheels(face(b, 1.04, 0, 43, [0, -1]), 2.374);
  const delivery = face(b, 3, 0, 35.4, [1, 0]);
  for (const u of [-1.277, 1.277]) {
    delivery.block(stone, sand, 0.137, 2.781, 0.125, u, 1.39, 0.06);
    delivery.block(stone, ochre, 0.206, 0.337, 0.218, u, 0.17, 0.104);
  }
  delivery.block(wood, cedar, 2.912, 0.178, 0.261, 0, 2.853, 0.13);
  for (const z of [34.45, 36.35]) rosette(delivery, 35.4 - z, 2.858, 0.265, 0.091, jade);
  const hall = face(b, 15, 0, 44.5, [-1, 0]);
  for (const u of [-1.828, 0, 1.828]) fanlight(hall, u, 1.085, walnut);
  arbor(face(b, 15, 4.071, 44.5, [-1, 0]), 5.491, 0.885, false, 714);
  louvres(face(b, 15, 0, 33.892, [-1, 0]), 0, 1.196, 1.918, 1.491, jade);
  fanlight(face(b, 11.895, 0, 30, [0, 1]), 0, 0.996, walnut);
}

function dryingRail(f: Face) {
  f.block(wood, walnut, 3.321, 0.104, 0.109, 0, 2.728, 0.186);
  for (const side of [-1, 1]) f.block(iron, bronze, 0.063, 0.178, 0.217, side * 1.562, 2.69, 0.106);
  for (const [i, dye] of ["#ad5834", "#dbb567", "#367364", "#39516b", "#a84623"].entries()) {
    const u = (i - 2) * 0.591;
    const height = [1.13, 1.49, 1.314][i % 3]!;
    const positions: number[] = [];
    const colors: number[] = [];
    const field = new Color(dye), hem = new Color("#ffcf8b");
    const y = [0, 0.72, 0.82, 0.856, 0.93, 0.946, 1];
    const point = (col: number, row: number, tint: Color) => {
      const t = col / 14, v = y[row]!;
      positions.push(u + (t - 0.5) * 0.514 + 0.023 * v * Math.sin(i), 2.775 - v * (height + 0.065 * t),
        0.244 + 0.023 * Math.sin(t * 16 + v * 2 + i) + 0.013 * v);
      colors.push(tint.r, tint.g, tint.b);
    };
    for (let j = 0; j < y.length - 1; j++) for (let k = 0; k < 14; k++) {
      const tint = j === 2 || j === 4 ? hem : field;
      point(k, j, tint); point(k + 1, j, tint); point(k, j + 1, tint);
      point(k, j + 1, tint); point(k + 1, j, tint); point(k + 1, j + 1, tint);
    }
    const cloth = new BufferGeometry();
    cloth.setAttribute("position", new Float32BufferAttribute(positions, 3));
    cloth.setAttribute("color", new Float32BufferAttribute(colors, 3));
    cloth.computeVertexNormals();
    f.colored("cloth", cloth);
    for (const side of [-1, 1]) f.block(wood, cedar, 0.032, 0.15, 0.11, u + side * 0.182, 2.742, 0.241);
  }
}

function pot(f: Face, x: number, height: number, color: string) {
  const profile = [new Vector2(0.063, 0), new Vector2(0.094, height * 0.58),
    new Vector2(0.071, height * 0.78), new Vector2(0.054, height * 0.84),
    new Vector2(0.062, height), new Vector2(0.047, height), new Vector2(0, height * 0.68)];
  f.add(glaze, color, new LatheGeometry(profile, 12).translate(x, 1.324, 0.126));
}

function serviceLanes(b: Batches) {
  // The southern link has opposing recessed panels, each 5 cm behind
  // its nominal wall. The low wall opposite will not carry a high span.
  louvres(face(b, 11.959, 0, 7.95, [0, 1]), 0, 1.21, 2.051, 1.52, jade);
  fanlight(face(b, 15.434, 0, 8, [0, 1]), 0, 3.996, walnut);
  fanlight(face(b, 15.29, 0, 13.05, [0, -1]), 0, 1.136, jade);
  arbor(face(b, 11.855, 3.698, 13, [0, -1]), 2.8, 0.761, false, 603);
  for (const u of [-1.68, 0, 1.68]) lattice(face(b, 6.475 + u, 0, 10, [0, 1]), 0, 1.244, jade);
  slattedShade(face(b, 6.5, 4.724, 16.66, [0, 1]), 7, 3.198);
  wheels(face(b, 10, 0, 25.578, [-1, 0]), 2.99);
  coppersmith(face(b, -2.58, 0, 22, [0, 1]));
  louvres(face(b, 10, 0, 15.86, [-1, 0]), 0, 1.157, 1.83, 1.312, blue);
  arbor(face(b, -2.58, 3.427, 22, [0, 1]), 2.761, 0.734, false, 314);

  // Service North has six existing wall bays opposite the loading doors.
  // Timberwork bears on the recessed panels, 9 cm behind the brick returns.
  for (const z of [50.4, 54.966, 69.033]) {
    const panel = face(b, 10.09, 0, z, [-1, 0]);
    for (const u of [-0.875, 0.875]) {
      if (z < 52) fanlight(panel, u, 1.432, jade);
      else lattice(panel, u, 1.562, z < 56 ? walnut : blue);
    }
    panel.block(wood, cedar, 3.611, 0.139, 0.298, 0, 3.531, 0.134);
    for (const side of [-1, 1]) panel.block(wood, walnut, 0.148, 0.163, 0.211, side * 1.642, 3.405, 0.087);
  }
  slattedShade(face(b, 6.5, 4.932, 58.695, [0, 1]), 7.175, 2.893);
  dryingRail(face(b, 10.09, 0, 59.938, [-1, 0]));
  arbor(face(b, 10.09, 3.788, 64.292, [-1, 0]), 3.525, 1.028, true, 946);
  louvres(face(b, 10.09, 0, 64.292, [-1, 0]), 0, 1.453, 2.332, 1.469, jade);
  wheels(face(b, 10.09, 0, 73.661, [-1, 0]), 3.24);
  for (const z of [49.88, 60.8]) {
    const front = face(b, 3, 0, z, [1, 0]);
    front.block(wood, walnut, z === 60.8 ? 1.633 : 1.19, 0.129, 0.249, 0, 1.261, 0.121);
    for (const u of [-0.52, 0.52]) {
      front.add(wood, cedar, box(0.104, 0.332, 0.072).rotateX(0.493).translate(u, 1.067, 0.107));
    }
    if (z === 49.88) {
      pot(front, 0.084, 0.277, blue);
      pot(front, 0.391, 0.228, ochre);
    }
    if (z === 60.8) {
      pot(front, -0.48, 0.217, limestone);
      pot(front, -0.191, 0.341, "#94452b");
      pot(front, 0.183, 0.319, "#b45630");
    }
    if (z !== 60.8) louvres(front, 0.452, 4.026, 1.435, 1.129, walnut);
  }
  louvres(face(b, 3, 0, 63.824, [1, 0]), 0, 1.374, 1.773, 1.208, jade);
  for (const x of [4.75, 8.25]) {
    fanlight(face(b, x, 0, 80.09, [0, -1]), 0, 1.086, jade);
    arbor(face(b, x, 4.181, 80.09, [0, -1]), 2.44, 0.713, false, x * 4);
  }
  louvres(face(b, 11.744, 0, 81.05, [0, -1]), 0, 1.395, 2.04, 1.189, walnut);
  coppersmith(face(b, 15.43, 0, 81, [0, -1]));

  // Extend the drain clips into the recessed wall and seat both meter feeds
  // in junction boxes where the cross-court wires sag between their clips.
  for (const z of [56.944, 57.744]) {
    const pipe = face(b, 10.09, 0, z, [-1, 0]);
    for (const h of [1.2, 3.1, 5]) pipe.block(iron, bronze, 0.096, 0.068, 0.115, 0, h, 0.055);
  }
  for (const [z, h] of [[36.89, 3.329], [57.119, 3.392]] as const) {
    face(b, 3, h, z, [1, 0]).block(iron, bronze, 0.153, 0.101, 0.087, 0, 0, 0.043);
  }
}

export function buildWestQuarter(batches: Batches) {
  westRoofs(batches);
  serviceLanes(batches);
  caravanGate(batches);
  packingHouse(batches);
  teaGarden(batches);
}

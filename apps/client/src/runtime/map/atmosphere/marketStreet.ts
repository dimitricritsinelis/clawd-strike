import { grainMerchant, weaverCounter } from "./merchantGoods";
import { BufferGeometry, Color, CylinderGeometry, Float32BufferAttribute, LatheGeometry, PlaneGeometry, Vector2, Vector3 } from "three";
import { box, clothGrid, type Batches, type StreetAtmosphere, type Vec2 } from "./buildStreetAtmosphere";
import { cascade } from "./courtGarden";
import { bronze, face, iron, limestone, ochre, stone, walnut, wood, type Face } from "./courtGeometry";
import { buildMarketGate } from "./marketGate";
import { buildMarketShade } from "./marketShade";

const cedar = "#aa6b3e";
const green = "#31654c";
const brass = "#dfb16b";
const dyes = ["#92352f", "#e5bc74", "#2d6266", "#e8d7a2", "#394c77", "#b36246"];

export function dressMarket(data: StreetAtmosphere): StreetAtmosphere {
  const market = data.market!;
  const inWay = /_AC_(S_E_(SOUTH|MID)|T_E_LOOM|T_W_DYER)/;
  const wallArt = market.wallArt.filter(a => !["R8M_BRASS_T_W_FOLDS-STAFF-DOOR", "R8M_BRASS_S_W_SHOP_1"].includes(a.id));
  function kilim(id: string, center: Vec2, inward: Vec2, zTop: number, widthM: number, heightM: number, variant: number) {
    wallArt.push({ id, kind: "rug", center, inward, zTop, widthM, heightM, projectionM: 0.11, variant, seed: 103 + variant });
  }
  for (const d of [-1, 1]) {
    for (const x of [22.2, 32.8]) {
      kilim("gate-" + x + "-" + d, [x, 77.1 + 0.413 * d], [0, d], 8.46, 1.23, 1.895, x < 27.5 ? 0 : 3);
    }
  }
  kilim("cloth-dyer", [23.52, 54.628], [1, 0], 2.52, 0.654, 1.242, 3);
  kilim("packing-runner", [23.48, 61.33], [1, 0], 2.48, 0.618, 1.334, 4);
  kilim("gate-sampler", [21, 68.954], [1, 0], 5.92, 1.061, 1.685, 1);
  kilim("dyers-corner", [22.478, 64], [0, 1], 4.64, 1.479, 2.438, 2);
  return {
    ...data, market: { ...market, wallArt },
    wallKit: data.wallKit.filter(r => !inWay.test(r.id)),
    decals: data.decals.filter(r => !inWay.test(r.id)),
    rooftop: data.rooftop.filter(r => !/^R8_ROOF_(S_W_MID|R_W_ABUTMENT|R_E_HOUSE)_/.test(r.id)),
    // Rehang the laundry clear of the grain gallery and the new balconies.
    spans: data.spans.filter(s => !/SPICE_STREET_000|TEXTILE_ARCADE_004/.test(s.id)).map(s => {
      if (s.id === "R8_SPAN_SPICE_STREET_001") return { ...s, a: [21, 20.72, 6.33], b: [33, 20.23, 6.23] };
      if (s.id === "R8_SPAN_SPICE_STREET_002") return { ...s, a: [21, 27.48, 6.36], b: [33, 25.48, 6.21] };
      if (s.id === "R8_SPAN_RUG_GATE_005") return { ...s, a: [21, 64.521, 7.243], b: [34, 65.854, 7.243] };
      return s;
    }),
    awnings: [
      ...data.awnings,
      { id: "weaver-shade", center: [24, 55.284], inward: [1, 0], widthM: 3.168, depthM: 1.742,
        topZ: 3.462, frontZ: 2.865, valanceM: 0.243, color: "#316569", stripe: "#48887a", scallop: true },
      { id: "dyer-shade", center: [35, 60.58], inward: [-1, 0], widthM: 2.996, depthM: 1.536,
        topZ: 3.227, frontZ: 2.818, valanceM: 0.208, color: "#b55a38", stripe: null, scallop: true },
    ],
  };
}

// Warp the cloth around its pole. Creases spread as the fabric falls and
// the bottom edge picks up the folds instead of ending on a straight line.
function hanging(f: Face, x: number, top: number, z: number, w: number, h: number, tint: string, gather = 0) {
  const rows = [-.068, -.03, 0, .11, .2, .31, .425, .5, .565, .577, .593, .625, .638, .685, .76, .86, .88, .89, .927, .94, .976, 1];
  const cols = 24;
  const g = new PlaneGeometry(w, h, cols, rows.length - 1);
  const p = g.getAttribute("position");
  const colors: number[] = [];
  const phase = x * 22 + h * 7;
  const dye = new Color(tint);
  const border = new Color(dye.r > .41 ? "#783e2c" : "#d7ad72");
  for (let i = 0; i < p.count; i++) {
    const u = (i % (cols + 1)) / cols;
    const v = rows[Math.floor(i / (cols + 1))]!;
    // Wrap over the back of the rail before releasing the folds. As the
    // tucks relax they open unequally and pull the outside corners up.
    const drop = Math.max(0, v);
    const side = 2 * u - 1;
    const pleat = u * 17 + phase + .84 * Math.sin(6 * u + 2 * drop + phase) + side * drop;
    const fold = Math.sin(pleat) + .31 * Math.sin(2 * pleat + .6);
    const tilt = gather ? .015 : .061 * Math.cos(phase);
    const lift = drop * (.009 * fold + .036 * side * side + tilt * side);
    const wrap = v < -.04 ? -.103 : v < 0 ? -.046 : .009;
    // A partly drawn sample bunches at the side, then falls free below
    // the gathered section. The pole and the two attachment corners stay put.
    const pull = gather * Math.sin(Math.min(drop, .92) * Math.PI * .84) ** 3;
    const fall = .045 * Math.sin(drop * Math.PI) + drop * (.029 * Math.sin(phase) + .047 * fold);
    p.setXYZ(i, x + p.getX(i) * (.925 + .075 * drop - .54 * pull) + .042 * pull + .016 * drop * Math.cos(phase),
      top + (v < -.04 ? -.062 : v < 0 ? .027 : lift - h * v + gather * drop * .108),
      z + wrap + fall + pull * .054);
    const band = (gather && (v === .593 || v === .625)) || v === .88 || v === .89 || v === .94 || u === 0 || u === 1;
    const c = band ? border : dye;
    const value = (.83 + .19 * fold - .16 * Math.cos(pleat * 2)) * (v < 0 || v === 1 ? .63 : 1);
    colors.push(value * c.r, value * c.g, value * c.b);
  }
  g.setAttribute("color", new Float32BufferAttribute(colors, 3));
  g.computeVertexNormals();
  f.colored("cloth", clothGrid(g, cols + 1));
}

// A timber balcony with its own shaded rail and a projecting fabric rack.
export function balcony(f: Face, width: number, depth: number, color: string, seed: number) {
  f.block(wood, walnut, width + 0.13, 0.126, depth, 0, 0, depth / 2);
  f.block(wood, cedar, width + 0.19, 0.082, depth + 0.07, 0, 0.082, depth / 2 + 0.035);
  for (const side of [-1, 1]) {
    const x = side * (width / 2 - 0.07);
    f.block(wood, walnut, 0.166, 0.568, 0.172, x, -0.322, 0.089);
    f.add(wood, cedar, box(0.117, Math.hypot(depth * 0.718, 0.456), 0.123)
      .rotateX(Math.atan2(depth * 0.718, 0.456)).translate(x, -0.288, depth * 0.415));
    f.block(wood, walnut, 0.135, 2.215, 0.134, x, 1.159, depth - 0.076);
    f.block(wood, cedar, 0.083, 0.079, depth, x, 0.836, depth / 2);
    f.block(wood, cedar, 0.165, 0.175, depth + 0.27, x, 2.244, (depth + 0.27) / 2);
    f.block(wood, cedar, 0.213, 0.176, 0.196, x, 2.107, depth - 0.076);
    for (let i = 1; i <= 5; i++) f.block(wood, walnut, 0.046, 0.695, 0.046, x, 0.46, i * depth / 6);
  }
  f.block(wood, cedar, width, 0.096, 0.103, 0, 0.842, depth - 0.046);
  const n = Math.round(width / 0.155);
  for (let i = 1; i < n; i++) {
    const x = (i / n - 0.5) * (width - 0.097);
    f.block(wood, walnut, 0.056, 0.695, 0.058, x, 0.46, depth - 0.046);
    f.add(wood, cedar, box(0.103, 0.103, 0.085).rotateZ(Math.PI / 4).translate(x, 0.509, depth - 0.046));
  }
  f.block(wood, walnut, width + 0.349, 0.132, depth + 0.382, 0, 2.387, (depth + 0.382) / 2);
  f.block(wood, color, width + 0.433, 0.093, depth + 0.43, 0, 2.479, (depth + 0.43) / 2);
  f.block(wood, cedar, 1.012, 0.225, 0.222, -0.521, 0.942, depth - 0.026);
  cascade(f, -0.52, 1.062, depth + 0.069, 0.914, 0.663, seed, seed % 2 === 0);
  hanging(f, 0.513, 0.859, depth + 0.057, 0.724, 0.912, color);
}

function doors(f: Face, width: number, paint: string) {
  const n = 12;
  for (let i = 0; i < n; i++) {
    f.block(wood, i % 5 === 0 ? cedar : paint, width / n - 0.01, 2.781, 0.057,
      (i + 0.5 - n / 2) * width / n, 1.418, -0.279);
  }
  for (const s of [-1, 1]) {
    for (const x of [0.061, width / 2 - 0.068]) {
      f.block(wood, walnut, 0.105, 2.778, 0.069, s * x, 1.418, -0.228);
    }
    for (const y of [0.177, 0.823, 2.136, 2.735]) {
      f.block(wood, walnut, width / 2 - 0.164, 0.129, 0.062, s * width / 4, y, -0.218);
      f.block(iron, bronze, width / 2 - 0.081, 0.048, 0.029, s * width / 4, y, -0.171);
      for (let i = 0; i < 4; i++) {
        f.add(iron, brass, new CylinderGeometry(0.015, 0.02, 0.016, 7).rotateX(Math.PI / 2)
          .translate(s * (0.149 + i * 0.236), y, -0.149));
      }
    }
    f.add(iron, brass, box(0.168, 0.168, 0.037).rotateZ(Math.PI / 4).translate(s * 0.213, 1.302, -0.238));
    f.block(iron, bronze, 0.04, 0.161, 0.052, s * 0.213, 1.237, -0.201);
  }
}

function roofTerrace(batches: Batches) {
  // A 7.48 m roof sits between the two full-height Spice Street houses.
  const f = face(batches, 20.651, 7.48, 24.44, [1, 0]);
  for (const x of [-2.174, 0, 2.174]) {
    for (const z of [0, -1.73]) {
      f.block(wood, walnut, 0.164, 1.982, 0.164, x, 0.991, z);
      f.block(wood, cedar, 0.242, 0.129, 0.266, x, 1.86, z);
    }
  }
  for (const z of [0, -1.73]) f.block(wood, cedar, 4.827, 0.136, 0.145, 0, 2.039, z);
  for (let i = -8; i <= 8; i++) f.block(wood, walnut, 0.096, 0.136, 2.728, i * 0.296, 2.166, -0.606);
  f.block("cloth", "#ba743b", 4.93, 0.038, 2.291, 0, 2.235, -0.666);
  cascade(f, 1.314, 0.566, 0.411, 1.72, 0.967, 935, false);
}

// Tie the stems directly to the drying rail. Each lance-shaped leaf starts
// on a stem, so a player looking up from the counter can see the attachment.
function dryingRack(herb: Face) {
  herb.block(wood, green, 2.41, 0.081, 0.103, 0, 2.543, -0.282);
  for (const s of [-1, 1]) herb.block(wood, cedar, 0.08, 0.196, 0.083, s * 1.123, 2.655, -0.283);
  const leaves: number[] = [];
  const colors: number[] = [];
  for (let i = 0; i < 5; i++) {
    const x = (i - 2) * 0.426;
    const fall = 0.079 + (i % 3) * 0.056;
    const knot = new Vector3(x, 2.51 - fall, -0.287);
    herb.block("cloth", "#bd9462", 0.012, fall, 0.013, x, 2.51 - fall / 2, knot.z);
    herb.add("cloth", "#d8b27e", new CylinderGeometry(0.023, 0.028, 0.033, 7).translate(x, knot.y, knot.z));
    for (let j = 0; j < 6; j++) {
      const a = j * Math.PI / 3 + i * 1.16;
      const end = new Vector3(0.079 * Math.cos(a), -0.334 - 0.09 * Math.sin(a * 3.4), 0.091 * Math.sin(a));
      const stem = new CylinderGeometry(0.004, 0.003, end.length(), 4);
      stem.rotateZ(Math.asin(-end.x / end.length())).rotateX(Math.atan2(end.z, end.y));
      herb.add(wood, "#687542", stem.translate(x + end.x / 2, knot.y + end.y / 2, knot.z + end.z / 2));
      for (let k = 0; k < 10; k++) {
        const base = knot.clone().addScaledVector(end, 0.085 * (k + 1));
        const angle = a + k * 2.43;
        const axis = new Vector3(Math.sin(angle) * 0.073, -0.101, Math.cos(angle) * 0.073);
        const side = new Vector3(Math.cos(angle) * 0.022, 0.009, -Math.sin(angle) * 0.022);
        const mid = base.clone().addScaledVector(axis, 0.49);
        const left = mid.clone().add(side);
        const right = mid.clone().sub(side);
        const tip = base.clone().add(axis);
        const tint = new Color().setHSL(0.208 + Math.sin(angle) * 0.045, 0.48, 0.082 + k * 0.019);
        for (const p of [base, left, right, right, left, tip]) {
          leaves.push(p.x, p.y, p.z);
          colors.push(tint.r, tint.g, tint.b);
        }
      }
    }
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(leaves, 3));
  g.setAttribute("color", new Float32BufferAttribute(colors, 3));
  g.computeVertexNormals();
  herb.colored("courtLeaves", g);
}

function spice(batches: Batches) {
  roofTerrace(batches);
  grainMerchant(batches);
  // Flared copper lips seat the installed spice cones in their trays.
  for (const z of [15.278, 17.228, 24.95, 25.95]) {
    const lip = new LatheGeometry([new Vector2(0.106, 0), new Vector2(0.158, 0.052),
      new Vector2(0.155, 0.064), new Vector2(0.144, 0.063), new Vector2(0.129, 0.024)], 18);
    face(batches, 20.85, 0.94, z, [1, 0]).add(iron, "#c88347", lip);
  }
  dryingRack(face(batches, 21, 0, 25.88, [1, 0]));
  const trim = face(batches, 21, 4.014, 24.44, [1, 0]);
  trim.block(wood, green, 5.098, 0.182, 0.242, 0, 0.196, 0.828);
  trim.block(wood, cedar, 5.174, 0.071, 0.257, 0, 0.289, 0.835);
  cascade(trim, -1.714, 0.362, 0.954, 1.307, 0.551, 476, false);
  cascade(trim, 1.389, 0.378, 0.951, 1.595, 0.657, 847);

  const spiceShop = face(batches, 21, 0, 16.27, [1, 0]);
  spiceShop.block(wood, walnut, 2.574, 0.107, 0.096, 0, 2.589, -0.196);
  spiceShop.block(wood, cedar, 1.964, 0.194, 0.353, 0, 4.326, 0.167);
  spiceShop.block(stone, limestone, 2.106, 0.083, 0.437, 0, 4.205, 0.214);
  cascade(spiceShop, 0.21, 4.466, 0.322, 1.494, 0.565, 651, false);
  for (const side of [-1, 1]) {
    hanging(spiceShop, side * 1.078, 2.609, -0.193, 0.34, 1.162, "#a8432c");
    spiceShop.block(wood, cedar, 0.079, 2.65, 0.073, side * 1.226, 1.358, 0.133);
  }

  doors(face(batches, 33, 0, 17.05, [-1, 0]), 2.08, walnut);
  doors(face(batches, 33, 0, 22.45, [-1, 0]), 1.99, green);
  balcony(face(batches, 33, 3.949, 22.45, [-1, 0]), 2.775, 1.17, green, 322);
  const head = face(batches, 33, 0, 17.05, [-1, 0]);
  for (const s of [-1, 1]) {
    head.block(stone, ochre, 0.192, 2.846, 0.174, s * 1.148, 1.423, 0.09);
    head.block(stone, limestone, 0.263, 0.118, 0.237, s * 1.148, 2.79, 0.118);
    head.block(stone, ochre, 0.268, 0.243, 0.215, s * 1.148, 0.122, 0.108);
  }
  head.block(stone, limestone, 2.656, 0.098, 0.229, 0, 2.894, 0.115);
}

function textiles(batches: Batches) {
  // Each folded bolt hangs from its own pole, inside the existing counter
  // recess. Leave the side doors, stock and central cloth labels exposed.
  for (const [x, z, east] of [[24, 55.285, false], [24, 60.55, false], [35, 55.285, true], [21, 66.4, false]] as const) {
    const f = face(batches, x, 0, z, east ? [-1, 0] : [1, 0]);
    const top = east ? 2.025 : 2.498;
    const rail = east ? -0.698 : -0.621;
    f.block(wood, walnut, 2.484, 0.058, 0.088, 0, top, rail);
    for (const side of [-1, 1]) {
      f.block(iron, bronze, 0.045, 2.768 - top, 0.045, side * 1.067, (top + 2.768) / 2, rail);
    }
    const n = x === 24 ? 3 : 2;
    for (let i = 0; i < n; i++) {
      const u = x === 24 ? (z > 60 ? 1 : -1) * (i * 0.486 - 0.085) : (i === 0 ? -0.941 : 0.941);
      const weaver = x === 24 && z < 60;
      const length = weaver ? [1.021, 1.259, 1.148][i]! : (east ? .861 : 1.204) - (i % 2) * .201;
      hanging(f, u, top + .012, rail + .044, weaver && i === 1 ? .49 : .42, length,
        dyes[(Math.floor(z) + i + x) % dyes.length]!, weaver && i === 1 ? 1 : 0);
    }
    if (x === 24) {
      const u = z > 60 ? -0.78 : 0.657;
      for (const side of [-1, 1]) {
        f.block(iron, bronze, 0.024, 0.288, 0.025, u + side * 0.24, 2.625, -0.479);
      }
    }
  }
  weaverCounter(face(batches, 24, .94, 55.285, [1, 0]));
  balcony(face(batches, 24, 5.059, 56.2, [1, 0]), 3.219, 1.002, "#963e2b", 247);
  balcony(face(batches, 35, 4.089, 61.192, [-1, 0]), 2.155, 1.194, "#375479", 643);
  balcony(face(batches, 21, 4.151, 66.389, [1, 0]), 2.433, 1.077, "#853a28", 812);
}

export function buildMarketStreet(batches: Batches) {
  spice(batches);
  textiles(batches);
  buildMarketGate(batches);
  buildMarketShade(batches);
}

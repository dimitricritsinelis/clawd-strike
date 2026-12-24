import { Color, CylinderGeometry, Float32BufferAttribute, PlaneGeometry, TorusGeometry, Vector2 } from "three";
import { type Batches, box } from "./buildStreetAtmosphere";
import { bronze, cutStone, face, glaze, iron, limestone, ochre, stone, walnut, wood, type Face } from "./courtGeometry";
import { cascade } from "./courtGarden";
import { bathBasin, palmBed, tileBand } from "./gardenWestCourts";

const cream = "#fff1cb";
const umber = "#42251c";
const clay = "#cd774b";
const jade = "#317669";
const cedar = "#b67541";
const brass = "#e6ad57";

function lamp(f: Face, u: number, ceiling: number, z: number) {
  f.add(iron, bronze, new CylinderGeometry(0.018, 0.018, 0.37, 6).translate(u, ceiling - 0.18, z));
  for (const [y, top, bottom, height, color] of [
    [0.41, 0.055, 0.175, 0.17, bronze], [0.658, 0.132, 0.132, 0.33, brass],
    [0.894, 0.17, 0.038, 0.143, bronze], [0.994, 0.042, 0.018, 0.076, brass],
  ] as const) {
    f.add(iron, color, new CylinderGeometry(top, bottom, height, 8).translate(u, ceiling - y, z));
  }
  for (let i = 0; i < 8; i++) {
    const a = i * Math.PI / 4;
    f.block(iron, bronze, 0.025, 0.36, 0.025, u + Math.sin(a) * 0.132, ceiling - 0.66, z + Math.cos(a) * 0.132);
  }
}

// Arched masonry is cut right through the wall. Each wedge projects from
// both faces of the opening to give the arch a return from underneath.
function arch(f: Face, u: number, spring: number, w: number, rise: number, z: number, back: number,
  height: number, color: string, banded: boolean) {
  const point = (t: number, offset: number) =>
    new Vector2(u - (w / 2 - 0.235 + offset) * Math.cos(t * Math.PI), spring + (rise + offset) * Math.sin(t * Math.PI));
  const n = 15;
  const edge = Array.from({ length: n + 1 }, (_, i) => point(i / n, 0.013));
  f.add(stone, color, cutStone([
    new Vector2(u - w / 2, spring), ...edge, new Vector2(u + w / 2, spring),
    new Vector2(u + w / 2, height), new Vector2(u - w / 2, height),
  ], z - back).translate(0, 0, (z + back) / 2));
  for (let i = 0; i < n; i++) {
    const a = (i + 0.019) / n, b = (i + 0.981) / n;
    const r = i === 7 ? 0.288 : 0.221;
    f.add(stone, banded && i % 2 === 0 ? "#d2965e" : i % 3 ? cream : limestone,
      cutStone([point(a, 0), point(b, 0), point(b, r), point(a, r)], z - back + (i === 7 ? 0.201 : 0.141))
        .translate(0, 0, (z + back) / 2));
  }
}

// The strips sit on a solid dark panel. Form a two-sided ridge along each
// one so raking light catches the edge, without modelling hidden end caps.
function strip(width: number, height: number, relief: number) {
  const across = width > height;
  const g = new PlaneGeometry(width, height, across ? 1 : 2, across ? 2 : 1);
  const p = g.getAttribute("position");
  for (let i = 0; i < p.count; i++) {
    if ((across ? p.getY(i) : p.getX(i)) === 0) p.setZ(i, relief);
  }
  g.computeVertexNormals();
  return g;
}

function grille(f: Face, u: number, y: number, z: number, size: number, tint: string) {
  f.block(wood, "#34251e", size, size, 0.082, u, y, z + 0.031);
  const n = Math.ceil(size / 0.167);
  for (const s of [-1, 1]) {
    f.block(wood, walnut, 0.085, size + 0.08, 0.144, u + s * size / 2, y, z + 0.071);
    f.block(wood, tint, size - 0.077, 0.087, 0.141, u, y + s * size / 2, z + 0.069);
    for (let i = 1 - n; i < n; i++) {
      const d = size / 2 * i / n;
      f.add(wood, tint, strip(0.036, Math.SQRT2 * (size - 2 * Math.abs(d)), 0.017).rotateZ(s * Math.PI / 4)
        .translate(u + d, y + s * d, z + 0.086 + s * 0.012));
    }
  }
}

function shutters(f: Face, u: number, y: number, width: number, color: string, z = 0) {
  f.block(wood, umber, width, 1.466, 0.093, u, y, z + 0.046);
  for (const m of [-1, 0, 1]) f.block(wood, walnut, 0.081, 1.482, 0.16, u + m * width / 2, y, z + 0.08);
  for (const s of [-1, 1]) {
    const x = u + s * width / 4;
    for (let i = -5; i <= 5; i++) {
      f.add(wood, color, strip(width / 2 - 0.053, 0.124, 0.019).rotateX(-0.591).translate(x, y + i * 0.117, z + 0.129));
    }
    f.block(wood, walnut, width + 0.109, 0.098, 0.174, u, y + s * 0.698, z + 0.086);
  }
  f.block(stone, limestone, width + 0.315, 0.132, 0.229, u, y - 0.811, z + 0.112);
}

// Each arcade has its own complete back wall, piers, interior ceiling
// and roof. A low bench follows the course of the original solid edge.
function arcade(b: Batches, bath: boolean) {
  const [x, z, width, bays, pitch, spring, top] = bath
    ? [-15, 36.5, 17, 3, 3.48, 2.542, 4.47] as const
    : [-17, 63, 24, 4, 4.044, 2.874, 5.126] as const;
  const f = face(b, x, 0, z, [1, 0]);
  const wall = bath ? clay : "#e2c28f";
  const reach = pitch * bays / 2;
  f.block(stone, "#cc9d69", width, 7, 0.44, 0, 3.5, -1.61);
  f.block(stone, wall, reach * 2, 0.26, 1.66, 0, top - 0.139, -0.66);
  f.block(stone, ochre, reach * 2, 0.099, 1.654, 0, 0.041, -0.635);
  for (let i = 0; i < bays; i++) {
    const mid = (i + 0.5) * pitch - reach;
    arch(f, mid, spring, pitch, bath ? 1.398 : 1.741, 0.131, -0.349, top, wall, bath);
    const span = pitch - 0.417;
    f.block(stone, "#ba8759", span, 0.417, 1.432, mid, 0.232, -0.659);
    f.block(stone, limestone, span, 0.092, 1.537, mid, 0.477, -0.644);
    if (bath) {
      tileBand(face(b, x - 1.38, 0, z - mid, [1, 0]), span, 1.265, 0, 17);
    } else {
      grille(f, mid, 2.327, -1.397, 1.084, walnut);
      f.block(wood, walnut, span, 0.095, 0.216, mid, 1.131, -1.289);
    }
    lamp(f, mid, top - 0.261, -0.789);
  }
  for (let i = 0; i <= bays; i++) {
    const u = i * pitch - reach;
    f.block(stone, limestone, 0.468, spring - 0.108, 0.456, u, spring / 2, -0.083);
    if (bath) {
      f.add(stone, cream, new CylinderGeometry(0.158, 0.178, 1.978, 12).translate(u, 1.29, 0.1));
    }
    for (const [y, h, size, c] of [[0.15, 0.3, 0.617, ochre], [0.328, 0.078, 0.561, cream],
      [spring - 0.22, 0.131, 0.536, ochre], [spring - 0.091, 0.182, 0.661, limestone]] as const) {
      f.block(stone, c, size, h, size, u, y, -0.036);
    }
  }

  // Corbels carry a continuous projecting cedar screen gallery.
  f.block(stone, wall, reach * 2, 1.99, 1.84, 0, top + 0.98, -0.48);
  for (const y of [top, top + 1.805]) {
    f.block(wood, umber, reach * 2 + 0.14, 0.141, 0.928, 0, y, 0.34);
    for (let i = 0; i <= bays * 6; i++) {
      f.block(wood, cedar, 0.116, 0.095, 0.739, (i - bays * 3) * pitch / 6, y - 0.114, 0.32);
    }
  }
  for (let i = 0; i < bays * 2; i++) {
    const u = (i + 0.5) * pitch / 2 - reach;
    grille(f, u, top + 0.89, 0.438, 1.317, cedar);
    for (const v of [0.147, 1.645]) f.block(wood, walnut, pitch * 0.5, 0.126, 0.1, u, top + v, 0.536);
    f.block(wood, walnut, pitch / 2 - 0.09, 1.438, 0.067, u, top + 0.89, 0.461);
  }
  for (let i = 0; i <= bays * 2; i++) {
    const u = i * pitch / 2 - reach;
    f.block(wood, walnut, 0.136, 1.655, 0.18, u, top + 0.887, 0.488);
    f.add(wood, walnut, box(0.099, 0.53, 0.138).rotateX(0.96).translate(u, top - 0.183, 0.343));
  }
  f.block(stone, wall, reach * 2 + 0.195, 0.779, 1.991, 0, top + 2.204, -0.827);
  f.block(stone, limestone, reach * 2 + 0.357, 0.153, 2.25, 0, top + 2.626, -0.739);
  for (const side of [-1, 1]) {
    const w = width / 2 - reach, u = side * (width / 2 - w / 2);
    const h = bath === (side < 0) ? 8.75 : 7.44;
    f.block(stone, side === 1 ? "#d8a170" : "#f3d8a9", w + 0.051, h, 1.413, u, h / 2, -0.693);
    f.block(stone, ochre, w, 0.377, 1.548, u, 0.192, -0.641);
    grille(f, u, 1.817, 0.011, 1.111, cedar);
    shutters(f, u, 5.116, 1.479, side === 1 ? jade : walnut, 0.014);
    f.block(stone, cream, w + 0.205, 0.174, 1.889, u, h, -0.682);
    f.block(wood, walnut, w + 0.084, 0.095, 1.697, u, h + 0.112, -0.683);
  }
}

// The cupola sits over the bathing hall. Vary the glaze between courses
// and individual rectangular tiles instead of stretching a single colour.
function bathRoof(b: Batches) {
  const drum = face(b, -16.699, 7.027, 36.5, [0, 1]);
  drum.block(stone, clay, 3.384, 2.47, 4.779, -0.687, -1.221, 0);
  for (const [y, h, radius, c] of [[0.086, 0.244, 2.376, cream], [0.369, 0.379, 2.281, ochre], [0.526, 0.134, 2.348, limestone]] as const) {
    drum.add(stone, c, new CylinderGeometry(radius, radius, h, 16).translate(0, y, 0));
  }
  const colors = ["#2b7064", "#368275", "#367c6c", "#498879", "#30765f"];
  const r = 2.239, rise = 2.071, steps = 10;
  for (let i = 0; i < steps; i++) {
    const a = Math.PI * i / (2 * steps), e = Math.PI * (i + 1) / (2 * steps);
    const top = r * Math.cos(e), base = r * Math.cos(a);
    const y = 0.589 + rise * Math.sin(a), h = rise * (Math.sin(e) - Math.sin(a));
    // Each tapered course shares the same angular step so its edges meet.
    const ring = new CylinderGeometry(top, base, h, 32, 1, true).toNonIndexed();
    const tint = new Float32Array(32 * 6 * 3);
    for (let j = 0; j < 32; j++) {
      const color = new Color(colors[(7 * i + 11 * j + i * j) % colors.length]!);
      for (let k = 0; k < 6; k++) color.toArray(tint, j * 18 + k * 3);
    }
    ring.setAttribute("color", new Float32BufferAttribute(tint, 3));
    drum.colored(glaze, ring.translate(0, y + h / 2, 0));
    drum.add(stone, "#bba87d", new CylinderGeometry(base + 0.01, base + 0.01, 0.028, 32, 1, true).translate(0, y, 0));
    if (i === 0) for (let j = 0; j < 32; j += 2) {
      const angle = j * Math.PI / 16;
      drum.add(glaze, jade, box(0.187, 0.187, 0.04).rotateZ(Math.PI / 4)
        .translate(0, 0.33, 2.248).rotateY(angle));
    }
  }
  drum.add(iron, brass, new CylinderGeometry(0.029, 0.119, 0.51, 10).translate(0, 2.851, 0));
}

function door(f: Face, u: number) {
  f.block(wood, umber, 1.848, 2.781, 0.107, u, 1.39, 0.06);
  for (const side of [-1, 1]) {
    const x = u + side * 0.451;
    for (let i = 0; i < 5; i++) {
      f.block(wood, i % 2 ? "#875239" : "#925a37", 0.17, 2.643, 0.061, x + (i - 2) * 0.172, 1.34, 0.116);
    }
    for (const v of [0.24, 0.885, 1.903, 2.554]) {
      f.block(wood, walnut, 0.86, 0.147, 0.057, x, v, 0.163);
      for (const du of [-0.316, 0, 0.316]) {
        f.add(iron, brass, new CylinderGeometry(0.028, 0.042, 0.018, 8).rotateX(Math.PI / 2).translate(x + du, v, 0.197));
      }
    }
    f.add(iron, bronze, box(0.169, 0.169, 0.036).rotateZ(Math.PI / 4).translate(u + side * 0.193, 1.382, 0.16));
    f.add(iron, brass, new TorusGeometry(0.096, 0.019, 5, 18).translate(u + side * 0.193, 1.303, 0.191));
    f.block(stone, limestone, 0.191, 2.775, 0.228, u + side * 0.991, 1.388, 0.114);
    f.block(stone, ochre, 0.266, 0.39, 0.26, u + side * 0.991, 0.195, 0.126);
  }
  f.block(stone, limestone, 2.262, 0.208, 0.274, u, 2.788, 0.136);
  f.block(wood, walnut, 2.637, 0.159, 0.579, u, 2.951, 0.286);
  for (let j = -4; j <= 4; j++) f.block(wood, cedar, 0.089, 0.117, 0.705, u + j * 0.284, 3.062, 0.337);
  f.block(stone, ochre, 2.741, 0.103, 0.738, u, 3.156, 0.35);
}

function flowerBox(f: Face, u: number, y: number, seed: number) {
  for (const s of [-1, 1]) {
    f.block(wood, walnut, 0.119, 0.139, 0.566, u + s * 0.762, y - 0.265, 0.264);
    f.add(wood, cedar, box(0.092, 0.541, 0.091).rotateX(0.891).translate(u + s * 0.762, y - 0.451, 0.194));
  }
  f.block(stone, "#b56033", 2.134, 0.222, 0.436, u, y - 0.109, 0.263);
  f.block(stone, "#e9a965", 2.192, 0.085, 0.465, u, y - 0.026, 0.274);
  cascade(f, u, y, 0.415, 2.002, 0.859, seed);
}

// Two projecting loggias interrupt the long, orthogonal runs of shutters.
// The rear shutters stay visible in the shade behind the open railings.
function loggia(f: Face, u: number, width: number, color: string, seed: number) {
  f.block(wood, walnut, width, 0.126, 1.057, u, 4.063, 0.488);
  f.block(wood, umber, width + 0.249, 0.14, 1.268, u, 6.222, 0.586);
  f.block(stone, color, width + 0.3, 0.106, 1.344, u, 6.341, 0.605);
  for (const side of [-1, 1]) {
    const end = u + side * (width * 0.5 - 0.176);
    f.block(wood, cedar, 0.096, 2.078, 0.096, end, 5.115, 0.915);
    f.block(wood, walnut, 0.11, 0.094, 0.894, end, 4.862, 0.466);
    f.block(wood, umber, 0.144, 0.83, 0.121, end, 3.604, 0.111);
    f.add(wood, walnut, box(0.143, 1.142, 0.136).rotateX(0.854).translate(end, 3.603, 0.518));
    for (let j = 0; j < 4; j++) f.block(wood, cedar, 0.067, 0.735, 0.066, end, 4.476, 0.214 + j * 0.169);
  }
  f.block(wood, walnut, width, 0.089, 0.102, u, 4.862, 0.92);
  const count = Math.floor(width / 0.157);
  for (let i = 0; i < count; i++) {
    const x = u + (i / (count - 1) - 0.5) * (width - 0.67);
    f.block(wood, cedar, 0.066, 0.733, 0.068, x, 4.477, 0.917);
    f.block(wood, cedar, 0.095, 0.083, 0.366, x, 6.123, 1.004);
  }
  f.block(stone, "#ad5b34", 1.614, 0.203, 0.32, u, 4.183, 1.062);
  cascade(f, u, 4.337, 1.209, 1.556, 0.836, seed);
}

// Ground-facing blocks use only a thin lime coat over the assembled wall.
// Full-depth returns begin at the upper storey and continue above the roof.
function house(f: Face, width: number, h: number, color: string, windows: number, green: boolean) {
  // Thin returns back onto the narrow shoulder of Orange Gate. Keep
  // enough clearance for the corresponding opening below the lintel.
  f.block(stone, color, width, 3.51, 0.079, 0, 1.755, 0.005);
  f.block(stone, color, width, h - 3.46, 0.829, 0, (h + 3.46) / 2, -0.357);
  f.block(stone, "#cb9d6c", width, 0.483, 0.148, 0, 0.243, 0.072);
  f.block(stone, limestone, width, 0.087, 0.165, 0, 0.517, 0.08);
  f.block(stone, limestone, width + 0.173, 0.17, 1.108, 0, h - 0.028, -0.337);
  f.block(stone, ochre, width + 0.075, 0.11, 1.037, 0, h + 0.083, -0.344);
  for (let i = 0; i < windows; i++) {
    const u = (i + 0.5 - windows / 2) * width / windows;
    shutters(f, u, h < 8 ? 5.822 : 5.108, 1.344, green ? jade : walnut, 0.061);
    if (h > 9 && (!green || i % 2)) grille(f, u, 7.938, 0.059, 0.888, cedar);
  }
}

function facades(b: Batches) {
  // Stepped, inhabited plaster elevations catch the afternoon sun opposite
  // the screened timber gallery. Keep the upper planting off the gate heads.
  const north = face(b, -10.5, 0, 75, [0, -1]);
  house(north, 13, 9.817, clay, 4, false);
  door(north, 2.014);
  grille(north, -3.153, 1.747, 0.041, 0.983, cedar);
  flowerBox(north, -4.875, 4.066, 407);
  loggia(north, 1.625, 3.236, "#ad5c34", 667);
  const corner = face(b, -2.5, 0, 75, [0, -1]);
  house(corner, 3, 10.781, cream, 1, false);
  grille(corner, 0, 1.939, 0.044, 1.103, cedar);

  const east = face(b, -1, 0, 63, [-1, 0]);
  house(east, 14, 9.872, "#f1d8ab", 4, true);
  door(east, -1.75);
  loggia(east, -1.75, 3.376, jade, 428);
  for (const u of [-5.25, 1.75, 5.25]) grille(east, u, 1.943, 0.043, 1.342, walnut);
  flowerBox(east, 1.75, 4.006, 779);

  const south = face(b, -14, 0, 51, [0, 1]);
  house(south, 6, 9.931, "#e1b475", 2, true);
  shutters(south, 0, 1.957, 1.317, walnut, 0.046);
  const se = face(b, -3, 0, 51, [0, 1]);
  house(se, 4, 10.775, "#f2d39d", 1, false);
  grille(se, 0.461, 1.935, 0.046, 1.249, cedar);

  const baths = face(b, -2, 0, 33, [-1, 0]);
  house(baths, 10, 9.865, "#e8bd83", 3, false);
  door(baths, 0);
  for (const u of [-3.33, 3.33]) {
    shutters(baths, u, 1.916, 1.252, jade, 0.046);
    flowerBox(baths, u, 4.018, u > 0 ? 311 : 195);
  }
  for (const s of [-1, 1]) {
    const corner = face(b, -13, 0, s === 1 ? 28 : 45, [0, s]);
    house(corner, 4, s === 1 ? 9.793 : 10.845, s === 1 ? cream : "#d68b59", 1, false);
    grille(corner, 0.037, 1.881, 0.04, 1.156, cedar);
  }
  const bathReturn = face(b, -3.5, 0, 45, [0, -1]);
  house(bathReturn, 3, 9.979, "#f2dab3", 1, false);
  flowerBox(bathReturn, 0, 4.005, 601);
  grille(bathReturn, 0.03, 1.849, 0.04, 1.05, cedar);
  const laundry = face(b, -3.5, 0, 28, [0, 1]);
  house(laundry, 3, 10.805, clay, 1, false);
  shutters(laundry, 0, 1.927, 1.241, jade, 0.045);
  const flank = face(b, -2, 0, 44, [-1, 0]);
  flank.block(stone, "#f2dab3", 2.035, 9.951, 0.847, 0, 4.974, -0.392);
  flank.block(stone, limestone, 2.151, 0.217, 1.156, 0, 9.944, -0.356);
  tileBand(flank, 1.976, 1.208, 0.035, 11);
  grille(flank, -0.06, 6.013, 0.031, 0.961, cedar);
}

// Between the two courts one continuous barrel vault carries the upper
// room. The cut stone bands and lamps join the soffit on both approaches.
function gardenArch(b: Batches) {
  const f = face(b, -8, 0, 48, [0, 1]);
  arch(f, 0, 3.19, 6, 2.19, 3.088, -3.087, 7.613, "#d6ae78", false);
  lamp(f, 0, 5.418, 0);
  for (const side of [-1, 1]) {
    const wall = face(b, -8 - side * 3, 0, 48, [side, 0]);
    wall.block(stone, "#d7b081", 6.08, 3.2, 0.069, 0, 1.6, 0.02);
    wall.block(stone, ochre, 6.136, 0.287, 0.104, 0, 0.14, 0.051);
    tileBand(wall, 5.017, 1.017, 0.056, 28);
    for (const u of [-2.792, 2.792]) {
      for (let j = 0; j < 8; j++) wall.block(stone, j % 3 ? limestone : cream, 0.64, 0.395, 0.264, u, (j + 0.5) * 0.399, 0.103);
      wall.block(stone, ochre, 0.716, 0.282, 0.309, u, 0.141, 0.118);
      wall.block(stone, cream, 0.752, 0.167, 0.343, u, 3.119, 0.119);
    }
    const end = face(b, -8, 0, 48 + 3.088 * side, [0, side]);
    end.block(stone, cream, 6.102, 0.197, 0.284, 0, 7.588, 0.064);
    end.block(wood, walnut, 6.044, 0.093, 0.157, 0, 7.464, 0.066);
    for (const u of [-1.39, 0, 1.39]) grille(end, u, 6.49, 0, 0.962, cedar);
  }
}

// Cap the four gateways where the carved old sections meet the taller
// court walls. Their lower arches and working doorway widths stay intact.
function gateRooms(b: Batches) {
  for (const [x, z, h, color] of [[-1, 72.5, 8.697, cream], [-1, 53.5, 7.818, "#dfbc87"],
    [-2, 40.5, 7.396, "#dec294"], [-0.832, 24.5, 7.461, "#f5ddb0"]] as const) {
    const front = face(b, x, 0, z, [-1, 0]);
    const depth = 1.36 - x;
    front.block(stone, color, 5.022, h - 4.46, depth, 0, (h + 4.46) / 2, -depth / 2);
    front.block(wood, walnut, 5.07, 0.162, 0.26, 0, 4.56, 0.053);
    front.block(stone, limestone, 5.191, 0.144, depth + 0.29, 0, h, -depth / 2);
    front.block(stone, ochre, 5.1, 0.093, depth + 0.226, 0, h + 0.102, -depth / 2);
    if (z === 72.5) {
      shutters(front, 0, 6.958, 1.61, walnut);
      flowerBox(front, 0, 5.84, 213);
    } else {
      for (const x of [-1.06, 1.06]) grille(front, x, 5.949, 0, 1.11, cedar);
    }
    if (z === 40.5) {
      // Bridge the extra 1.3 m from the existing tunnel to the bath face.
      front.block(wood, walnut, 5.167, 0.185, 1.411, 0, 4.375, -0.643);
      for (let i = -5; i <= 5; i++) front.block(wood, cedar, 0.149, 0.142, 1.355, i * 0.444, 4.29, -0.586);
    }
  }
}

function orangePassage(b: Batches) {
  const end = face(b, -8, 0, 22, [0, 1]);
  house(end, 6, 7.881, "#e8bf8a", 2, false);
  door(end, 0);
  const shop = face(b, -11, 0, 25, [1, 0]);
  house(shop, 6, 7.382, "#cb8354", 2, true);
  for (const u of [-1.486, 1.486]) grille(shop, u, 1.689, 0.045, 1.182, cedar);
  const north = face(b, -2.969, 0, 27, [0, -1]);
  shutters(north, 0, 1.881, 1.522, walnut);
  const roof = face(b, -8, 4.569, 28, [0, 1]);
  for (const z of [-0.27, -2.039]) {
    roof.block(wood, walnut, 6.177, 0.218, 0.18, 0, 0, z);
  }
  // The inner beam spans to a longitudinal runner at the open corner.
  roof.block(wood, cedar, 0.178, 0.162, 6.241, 2.967, -0.156, -3.024);
  for (let j = -11; j <= 11; j++) {
    roof.add(wood, j % 3 ? cedar : walnut, box(0.183, 0.076, 2.62).rotateZ(0.24)
      .translate(0.252 * j, 0.139, -1.134));
  }
}

export function* buildGardenWest(b: Batches) {
  palmBed(b);
  bathBasin(b);
  yield;
  arcade(b, true);
  arcade(b, false);
  bathRoof(b);
  yield;
  facades(b);
  gardenArch(b);
  yield;
  gateRooms(b);
  orangePassage(b);
}

import { Color, CylinderGeometry, Float32BufferAttribute, LatheGeometry, PlaneGeometry, Vector2, Vector3 } from "three";
import { RoundedBoxGeometry } from "three/addons/geometries/RoundedBoxGeometry.js";
import { box, clothGrid, tube, type Batches } from "./buildStreetAtmosphere";
import { bronze, face, glaze, iron, walnut, wood, type Face } from "./courtGeometry";
import { DeterministicRng } from "../../utils/Rng";

const flax = "#e6c895";
const madder = "#a73627";
const indigo = "#284969";
const saffron = "#da923b";
const jade = "#31776b";
const brass = "#dfac59";

// A bundle has a rounded fold, compressed edges and a pair of woven bands.
// Small offsets keep stacks irregular while the contact heights stay exact.
function stack(f: Face, x: number, z: number, width: number, tones: string[], seed: number, y = 0) {
  const rng = new DeterministicRng(seed);
  for (const tint of tones) {
    const h = rng.range(0.059, 0.085);
    const w = width * rng.range(0.88, 1.02);
    const u = x + rng.range(-0.019, 0.019);
    const depth = z + rng.range(-0.019, 0.019);
    const roll = rng.range(-0.072, 0.072);
    const fold = new RoundedBoxGeometry(w, h, 0.427, 1, 0.027);
    const p = fold.getAttribute("position");
    const colors = new Float32Array(p.count * 3);
    const dye = new Color(tint).lerp(new Color("#a88762"), .12);
    for (let i = 0; i < p.count; i++) {
      const t = p.getY(i) / h + 0.5;
      const light = .4 + .6 * t + .09 * Math.cos(p.getX(i) * 34);
      // Squeeze the outer fold at each seam without lifting it off the pile.
      p.setX(i, p.getX(i) + .009 * Math.sin(t * 3.1 + 17 * p.getZ(i)));
      dye.clone().multiplyScalar(light).toArray(colors, 3 * i);
    }
    fold.setAttribute("color", new Float32BufferAttribute(colors, 3));
    f.colored("cloth", fold.rotateY(roll).translate(u, y + h / 2, depth));
    const end = rng.next() < 0.5 ? -1 : 1;
    for (const offset of [-0.068, -0.092]) {
      const strip = new PlaneGeometry(.011, 1, 1, 6);
      const v = strip.getAttribute("position");
      const path = [[-.19, h], [.183, h], [.205, h - .007], [.214, h - .024],
        [.214, .024], [.205, .007], [.183, 0]] as const;
      for (let i = 0; i < v.count; i++) {
        const [z, y] = path[Math.floor(i / 2)]!;
        v.setXYZ(i, v.getX(i) + end * (w / 2 + offset), y - h / 2 + .001, z);
      }
      strip.computeVertexNormals();
      f.add("cloth", tint === flax ? madder : flax, clothGrid(strip, 2).rotateY(roll).translate(u, y + h / 2, depth));
    }
    y += h;
  }
}

// A cut end shows the cloth wrapped back onto itself. The raised lips form
// a shallow spiral around the hollow core. Pin the lowest ring to the shelf.
function rolledCloth(f: Face, x: number, base: number, z: number, r: number, tint: string, phase: number) {
  const rows = [[.22, -.38], [.95, -.38], [1, -.36], [1, -.14], [.98, -.136], [.98, -.119],
    [1, -.115], [1, -.028], [.97, -.006], [.91, 0], [.8, 0], [.69, 0], [.58, 0], [.47, 0],
    [.36, 0], [.24, 0], [.2, -.003], [.2, -.38]] as const;
  const roll = new LatheGeometry(rows.map(([radius, depth]) => new Vector2(r * radius, depth)), 20);
  const p = roll.getAttribute("position");
  const colors: number[] = [];
  const dye = new Color(tint).lerp(new Color("#a88762"), .17);
  const binding = new Color(flax);
  for (let i = 0; i < p.count; i++) {
    const row = i % rows.length;
    const a = Math.atan2(p.getX(i), p.getZ(i));
    const side = Math.sin(a);
    const down = Math.cos(a);
    const fold = Math.sin(5 * a + phase + 4 * p.getY(i));
    const swell = 1 + .044 * fold + .037 * side * Math.cos(phase);
    const lip = row >= 9 && row < 16 ? Math.cos(a + phase + row * 2.7) : 0;
    const lapping = .006 * lip + .007 * Math.sin(a + phase);
    p.setXYZ(i, p.getX(i) * swell, p.getY(i) + lapping,
      p.getZ(i) * (1 + (swell - 1) * (1 - Math.max(0, down))));
    const shade = row >= 16 ? .16 : (1 - .28 * down + .09 * fold + .33 * lip);
    const c = row === 4 || row === 5 ? binding : dye;
    colors.push(c.r * shade, c.g * shade, c.b * shade);
  }
  roll.setAttribute("color", new Float32BufferAttribute(colors, 3));
  roll.computeVertexNormals();
  f.colored("cloth", clothGrid(roll, rows.length).rotateX(Math.PI / 2).translate(x, base + r, z));
}

// A sample opened out across the existing 168 mm stack, falling over the
// bench nose. Keep the label clear and turn the loose corner back in.
function openSample(f: Face) {
  const rows = [[-.25,.17], [-.036,.17], [.079,.17], [.107,.167], [.12,.134], [.125,.072],
    [.158,.018], [.177,-.038], [.184,-.221], [.19,-.24], [.19,-.25], [.19,-.277],
    [.19,-.287], [.19,-.302], [.19,-.329]] as const;
  const sample = new PlaneGeometry(.279, 1, 18, rows.length - 1);
  const p = sample.getAttribute("position");
  const colors: number[] = [];
  const border = new Color(flax);
  const dye = new Color("#98513c");
  for (let i = 0; i < p.count; i++) {
    const row = Math.floor(i / 19);
    const [z, y] = rows[row]!;
    const x = p.getX(i);
    const fold = Math.sin(47 * x + y * 3) + .53 * Math.sin(73 * x - 4 * y);
    const free = Math.max(0, -y) * 3;
    const hem = Math.max(0, 3.5 * (x + .14)) ** 3;
    p.setXYZ(i, x - .56 + .08 * z + free * .031, y + free * (.084 * hem + .012 * fold),
      z + free * (.063 * hem + .029 * fold));
    const c = [9,10,12,13].includes(row) || i % 19 === 1 ? border : dye;
    const light = .78 + .16 * fold;
    colors.push(c.r * light, c.g * light, c.b * light);
  }
  sample.setAttribute("color", new Float32BufferAttribute(colors, 3));
  sample.computeVertexNormals();
  f.colored("cloth", clothGrid(sample, 19));
}

export function weaverCounter(f: Face) {
  // The fitted bench has a 900 mm drop to the sill. Mortised stretchers
  // bridge its narrow front legs, with two cleats holding the existing tag.
  f.block(wood, walnut, 1.61, .079, .092, 0, -.697, .076);
  f.block(wood, "#ab7644", 2.39, .043, .099, 0, -.242, .083);
  for (const side of [-1, 1]) {
    const x = .68 * side;
    f.block(wood, walnut, .145, .679, .156, x, -.56, .078);
    f.block(wood, "#a3633b", .173, .098, .19, x, -.851, .075);
    f.block(wood, walnut, .16, .084, .595, x, -.697, -.151);
    f.add(wood, walnut, box(.085, .458, .077).rotateZ(-.86 * side)
      .translate(.868 * side, -.397, .059));
    f.block(iron, bronze, .027, .073, .013, .324 * side, -.225, .229);
    f.block(iron, bronze, .027, .012, .135, .324 * side, -.197, .167);
    f.add(iron, brass, new CylinderGeometry(.009, .012, .007, 8)
      .rotateX(Math.PI / 2).translate(.324 * side, -.241, .237));
  }
  openSample(f);
  rolledCloth(f, -1.081, 0, .093, .097, madder, .45);
  rolledCloth(f, -.899, 0, .053, .086, jade, 3.1);
  rolledCloth(f, -.982, .155, .023, .088, indigo, 4.7);
  stack(f, .981, -.128, .409, [saffron, jade, flax, indigo, madder], 358);
  // Back stock rests on a shelf in the 1.90 m recess. Keep the counter
  // runner, the hanging sampler and the rug on the back wall clear.
  f.block(wood, walnut, 2.03, .074, .544, 0, -.065, -1.62);
  for (const side of [-1, 1]) f.block(wood, walnut, .078, .806, .404, side * .936, -.505, -1.628);
  stack(f, -.622, -1.59, .606, [jade, saffron, madder, flax], 124, -.028);
  stack(f, -.032, -1.566, .393, [indigo, madder], 15, -.028);
  stack(f, .588, -1.611, .633, [flax, madder, jade, indigo, saffron], 715, -.028);
}

// The selvedge wraps around a hollow core. Keep the roll base on the
// counter and lean only its upper end. A loose lap casts a seam shadow.
function bolt(f: Face, x: number, z: number, h: number, tint: string, lean: number) {
  const r = 0.126;
  const rows = [[0, 1], [0.075, 1], [0.084, 1.02], [0.098, 1], [0.109, 1],
    [0.831, 1.02], [0.84, 1], [0.856, 1.01], [0.88, 1], [0.89, 1.02],
    [0.93, 1], [0.946, 1], [1, 1], [1.003, 0.36], [1.022, 0.32], [1.022, 0.21], [0.92, 0.21]] as const;
  const g = new LatheGeometry(rows.map(([t, radius]) => new Vector2(radius * r, t * h)), 20);
  const p = g.getAttribute("position");
  const colors: number[] = [];
  for (let i = 0; i < p.count; i++) {
    const row = i % rows.length;
    const t = rows[row]![0];
    const angle = Math.atan2(p.getX(i), p.getZ(i));
    const ripple = 1 + 0.049 * Math.sin(6 * angle + t * 2.3);
    p.setXYZ(i, p.getX(i) * ripple + t * lean, p.getY(i) + 0.012 * t * Math.sin(angle + x), p.getZ(i) * ripple);
    const pattern = row === 2 || row === 3 || row === 6 || row === 7 || row === 10 || row === 11;
    const color = row >= 14 ? walnut : row === 13 || pattern ? flax : row === 9 ? brass : tint;
    const shade = (row === 0 || row === 16 ? 0.41 : 0.87) + 0.23 * Math.cos(angle - 0.55);
    colors.push(...new Color(color).multiplyScalar(shade).toArray());
  }
  g.setAttribute("color", new Float32BufferAttribute(colors, 3));
  g.computeVertexNormals();
  f.colored("cloth", clothGrid(g, rows.length).translate(x, 0, z));
  f.add("cloth", tint, box(0.054, h * 0.979, 0.019)
    .rotateZ(-Math.atan2(lean, h)).translate(x + lean / 2 - 0.032, h * 0.49, z + 0.124));
}

export function textilesForSale(f: Face, bay: "linen" | "arcade" | "souk") {
  if (bay === "linen") {
    stack(f, -0.477, -0.139, 0.78, [indigo, flax, saffron, madder, indigo, jade, flax], 471);
    stack(f, 0.299, -0.12, 0.634, [madder, jade, flax, indigo], 62);
    bolt(f, 0.81, -0.147, 0.975, madder, -0.102);
    return;
  }
  const sign = bay === "arcade" ? 1 : -1;
  const dyes = bay === "arcade" ? [madder, indigo, saffron] : [jade, madder, indigo];
  for (let i = 0; i < 3; i++) {
    bolt(f, sign * (-0.964 + i * 0.353), -0.113, [1.02, 1.301, 1.158][i]!, dyes[i]!, sign * (i - 0.6) * 0.11);
  }
  stack(f, 0.516 * sign, -0.131, 0.85, [indigo, jade, saffron, flax, madder, flax], 542 * sign);
  for (const [i, tint] of [jade, madder, indigo].entries()) {
    const u = 0.51 * sign + (i - 1) * 0.234;
    rolledCloth(f, u, .6045, -.103 + .025 * Math.sin(i * 4), .106, tint, 1.4 * i);
  }
  f.block(wood, walnut, 1.011, 0.069, 0.586, 0.516 * sign, 0.57, -0.329);
  for (const dx of [-0.402, 0.402]) f.block(wood, walnut, 0.058, 0.56, 0.082, 0.516 * sign + dx, 0.278, -0.554);
}

function grainStall(batches: Batches) {
  return face(batches, 21, 0, 23, [1, 0]);
}

// The shelves belong to the district wood draw. Fill the bins using the
// market's existing matte stock draw, alongside the open sacks and spices.
export function grainStock(batches: Batches) {
  const f = grainStall(batches);
  const shades = ["#d99b4e", "#b86536", "#e9cc81", "#958542", "#d5b06d", "#bb7a4a", "#ab6040", "#e2be77"];
  const rng = new DeterministicRng(335);
  for (const [i, tint] of shades.entries()) {
    const x = (i % 4 - 1.5) * .433;
    const y = .994 + Math.floor(i / 4) * .533;
    const mound = new PlaneGeometry(.42, .55, 16, 18).rotateX(-Math.PI / 2);
    const p = mound.getAttribute("position");
    const hues = new Float32Array(p.count * 3);
    const peak = rng.range(.074, .139);
    const scoopX = rng.range(-.09, .09);
    const hollow = rng.range(.025, .074);
    const grain = new Color(tint);
    for (let j = 0; j < p.count; j++) {
      const u = p.getX(j), v = p.getZ(j);
      // A scoop leaves a shallow trough from the near lip to one side
      // of the ridge. Let the grain pool across the full width of the bin.
      const ridge = Math.max(0, 1 - Math.hypot((u + scoopX * .48) / .25, (v + .072) / .38));
      const scoop = Math.max(0, 1 - ((u - scoopX) / .092) ** 2 - ((v - .056) / .184) ** 2) ** 2;
      const h = Math.max(0, peak * ridge - hollow * scoop);
      p.setY(j, h + rng.range(-.004,.004));
      grain.clone().multiplyScalar(rng.range(.38, 1.36) * (1 - .29 * scoop)).toArray(hues, j * 3);
    }
    mound.computeVertexNormals();
    mound.setAttribute("color", new Float32BufferAttribute(hues, 3));
    f.colored("stock", mound.rotateX(.29).translate(x, y + .225, -1.223));
  }
}

export function grainMerchant(batches: Batches) {
  const f = grainStall(batches);
  // The balance, open sacks and wooden scoop already occupy the front counter.
  for (const side of [-1, 1]) f.block(wood, walnut, 0.098, 2.212, 0.404, side * 0.916, 1.106, -1.264);
  for (let row = 0; row < 2; row++) {
    const y = 0.994 + row * 0.533;
    f.block(wood, walnut, 1.836, 0.083, 0.613, 0, y, -1.236);
    f.block(wood, "#ad7246", 1.795, 0.147, 0.039, 0, y + 0.101, -0.944);
    f.block(wood, walnut, 1.81, 0.335, 0.078, 0, y + 0.18, -1.508);
    for (let i = 0; i <= 4; i++) {
      const x = (i - 2) * 0.433;
      f.add(wood, "#99603c", box(0.035, 0.167, 0.55).rotateX(0.35).translate(x, y + 0.159, -1.231));
      if (i === 4) break;
      f.block(iron, brass, 0.117, 0.056, 0.013, x + 0.216, y + 0.107, -0.916);
      f.block(iron, bronze, 0.067, 0.018, 0.02, x + 0.216, y + 0.107, -0.904);
    }
  }
  f.block(wood, walnut, 1.932, 0.072, 0.521, 0, 2.106, -1.263);
  for (let i = 0; i < 4; i++) {
    const x = i * .232 - .722 + .032 * Math.sin(i * 3.8);
    const h = 0.094 + i * 0.029;
    f.add(iron, i % 2 ? "#b67b4f" : brass, new LatheGeometry([new Vector2(0, 0), new Vector2(.054, 0),
      new Vector2(.069, .012), new Vector2(.074, h * .5), new Vector2(.07, h - .018),
      new Vector2(.082, h - .01), new Vector2(.083, h), new Vector2(.072, h),
      new Vector2(.061, h - .02), new Vector2(0, .019)], 14).translate(x, 2.142, -1.191));
    f.add(iron, bronze, tube([new Vector3(x + 0.073, 2.15, -1.19), new Vector3(x + 0.135, 2.14 + h / 2, -1.19),
      new Vector3(x + 0.08, 2.135 + h, -1.19)], 0.012));
  }
  f.block(wood, walnut, 1.785, 0.112, 0.104, 0, 0.541, -1.296);
}

// Cloth bales in the recessed packer's shop are bound for transport.
// Their bases line up with the installed shelf boards, 1.75 m inside.
export function packedBales(f: Face) {
  // Cotton straps cross the unbleached bale on the foreground counter.
  for (const dx of [-0.149, 0.149]) {
    f.add("cloth", indigo, new RoundedBoxGeometry(0.033, 0.257, 0.429, 1, 0.013)
      .translate(-0.515 + dx, 1.071, -0.09));
  }
  f.block(wood, "#b78352", 0.156, 0.104, 0.017, -0.515, 1.066, 0.123);
  f.add(iron, bronze, box(0.059, 0.059, 0.014).rotateZ(Math.PI / 4).translate(-0.515, 1.066, 0.139));
  for (let i = 0; i < 6; i++) {
    const x = (i % 3 - 1) * 0.575;
    const height = i === 1 ? 0.324 : 0.249;
    const bottom = i < 3 ? 1.48 : 2.16;
    const color = [flax, "#cb8d54", "#c2ad83", "#cab47a", "#cfc0a7", "#e3b77b"][i]!;
    const z = -1.743;
    f.add("cloth", color, new RoundedBoxGeometry(0.465, height, 0.184, 1, 0.036)
      .translate(x, bottom + height / 2, z));
    for (const offset of [-0.127, 0.127]) {
      f.add("cloth", i % 2 ? madder : indigo, new RoundedBoxGeometry(0.026, height + 0.006, 0.196, 1, 0.01)
        .translate(x + offset, bottom + height / 2, z));
    }
    f.block(wood, walnut, 0.128, 0.084, 0.018, x, bottom + height / 2, z + 0.093);
    f.block(iron, brass, 0.039, 0.034, 0.02, x, bottom + height / 2, z + 0.105);
  }
}

export function teaCaddies(f: Face) {
  for (let i = 0; i < 9; i++) {
    const topRow = i >= 5;
    const x = topRow ? (i - 6.5) * 0.349 : (i - 2) * 0.311;
    const y = topRow ? 3.29 : 2.79;
    const h = 0.238 + (i * 5 % 4) * 0.027;
    const z = -1.787;
    const tint = [indigo, jade, "#76432d", madder, jade][i % 5]!;
    f.add(glaze, tint, new CylinderGeometry(0.099, 0.096, h, 10).translate(x, y + h/2, z));
    f.add(iron, brass, new CylinderGeometry(0.104, 0.105, 0.037, 10).translate(x, y + h, z));
    f.add(iron, brass, new CylinderGeometry(0.024, 0.018, 0.028, 8).translate(x, y + h + 0.03, z));
    f.add(glaze, flax, box(0.072, 0.072, 0.013).rotateZ(Math.PI / 4).translate(x, y + h/2, z + 0.095));
    f.block(iron, bronze, 0.03, 0.033, 0.012, x, y + h/2, z + 0.106);
  }
}

import { BufferGeometry, Color, CylinderGeometry, Float32BufferAttribute, PlaneGeometry, Vector3 } from "three";
import { DeterministicRng } from "../../utils/Rng";
import { box, type Batches } from "./buildStreetAtmosphere";
import { face, glaze, limestone, ochre, stone, wood, type Face } from "./courtGeometry";
import { datePalm } from "./datePalm";

const gold = "#ebb866";
const white = "#fff3ce";
const lapis = "#1a4e65";

// Inlaid eight-point stars repeat around the basin and on the tiled dado in
// the bathing hall. Place the points of the rotated squares at the tile joints.
export function tileBand(f: Face, w: number, y: number, z: number, count: number) {
  const pitch = w / count;
  f.block(glaze, lapis, w, 0.176, 0.016, 0, y, z - 0.005);
  for (const s of [-1, 1]) f.block(glaze, gold, w, 0.014, 0.019, 0, y + s * 0.084, z);
  for (let j = 0; j < count; j++) {
    const x = (j + 0.5) * pitch - w / 2;
    f.add(glaze, white, new PlaneGeometry(0.101, 0.101).rotateZ(Math.PI / 4).translate(x, y, z + 0.008));
    f.add(glaze, gold, new PlaneGeometry(0.096, 0.096).translate(x, y, z + 0.012));
    f.add(glaze, "#278b84", new PlaneGeometry(0.069, 0.069).rotateZ(Math.PI / 4).translate(x, y, z + 0.016));
  }
}

// A shallow, quiet pool. Darken the perimeter beneath the stone lip and
// carry the reflection of the sky in broken rings on the glazed surface.
function pool(f: Face) {
  const p: number[] = [], colors: number[] = [], idx: number[] = [];
  const rng = new DeterministicRng(424);
  const n = 64;
  for (let i = 0; i <= 18; i++) {
    const t = i / 18;
    for (let j = 0; j < n; j++) {
      const a = j * 2 * Math.PI / n;
      const r = 1.3 * t / Math.cos((j % 8 - 4) * Math.PI / 32);
      const x = r * Math.sin(a), z = r * Math.cos(a);
      const wave = Math.sin(28 * Math.hypot(x - 0.59, z - 0.35) + Math.sin(6 * z));
      p.push(x, 0.754 + 0.005 * wave, z);
      const tint = new Color("#2e8a84").lerp(new Color("#aed6cd"), 0.45 + 0.16 * x - 0.18 * z);
      colors.push(...tint.multiplyScalar((1 - 0.7 * t ** 12) * (rng.range(0.83, 1.16) + wave * 0.11)).toArray());
      if (!i) continue;
      const a0 = (i - 1) * n + j, b0 = (i - 1) * n + (j + 1) % n;
      idx.push(a0, a0 + n, b0 + n);
      if (i > 1) idx.push(a0, b0 + n, b0);
    }
  }
  const water = new BufferGeometry();
  water.setAttribute("position", new Float32BufferAttribute(p, 3));
  water.setAttribute("color", new Float32BufferAttribute(colors, 3));
  water.setIndex(idx);
  water.computeVertexNormals();
  f.colored(glaze, water);
}

export function bathBasin(b: Batches) {
  const f = face(b, -10.5, 0, 35.5, [0, 1]);
  const course = (bottom: number, h: number, apothem: number, color: string) => {
    const r = apothem / Math.cos(Math.PI / 8);
    f.add(stone, color, new CylinderGeometry(r, r, h, 8, 1, false, Math.PI / 8).translate(0, bottom + h / 2, 0));
  };
  course(0, 0.102, 1.5, ochre);
  course(0.102, 0.058, 1.458, limestone);
  course(0.16, 0.505, 1.405, "#dcb882");
  course(0.665, 0.036, 1.44, limestone);
  course(0.701, 0.034, 1.467, ochre);
  for (let i = 0; i < 8; i++) {
    const a = i * Math.PI / 4;
    const side = face(b, -10.5, 0, 35.5, [Math.sin(a), Math.cos(a)]);
    tileBand(side, 2 * 1.405 * Math.tan(Math.PI / 8) - 0.006, 0.545, 1.406, 7);
    for (const x of [-0.39, 0, 0.39]) {
      side.block(stone, "#c49966", 0.012, 0.298, 0.012, x, 0.309, 1.403);
    }
    // A tapered coping stone follows each octagon face, including the inner edge.
    const slab = box(1, 0.095, 0.224);
    const p = slab.getAttribute("position");
    for (let j = 0; j < p.count; j++) {
      p.setX(j, Math.sign(p.getX(j)) * ((1.388 + p.getZ(j)) * Math.tan(Math.PI / 8) - 0.002));
    }
    slab.computeVertexNormals();
    side.add(stone, i % 3 ? white : limestone, slab.translate(0, 0.7825, 1.388));
  }
  pool(f);
}

function underplanting(f: Face) {
  const rng = new DeterministicRng(957);
  const p: number[] = [], colors: number[] = [], uv: number[] = [], indices: number[] = [];
  function blade(start: Vector3, end: Vector3, w: number, a: number, color: Color, flower = false) {
    const across = new Vector3(Math.cos(a), 0, Math.sin(a));
    const i = p.length / 3;
    for (const s of [-1, 0, 1]) for (const t of [0, 1]) {
      const pt = start.clone().lerp(end, t).addScaledVector(across, s * w);
      pt.y -= Math.abs(s) * w * 0.34;
      p.push(pt.x, pt.y, pt.z);
      uv.push(flower ? 0.75 + s * 0.245 : 0.28125 + s * 0.213, t);
      const value = (t ? 1.14 : 0.49) * (s ? 0.85 : 1);
      colors.push(color.r * value, color.g * value, color.b * value);
    }
    for (const k of [i, i + 2]) indices.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
  }
  for (let i = 0; i < 182; i++) {
    const start = new Vector3(rng.range(-1.215, 1.215), 0.79, rng.range(-3.47, 3.47));
    const size = rng.range(0.18, 0.46);
    const hue = new Color().setHSL(rng.range(0.174, 0.313), 0.54, rng.range(0.162, 0.347));
    for (let j = 0; j < 7; j++) {
      const a = 2.4 * j + i;
      const reach = (1 - j / 10) * size * 0.74;
      const t = start.clone().add(new Vector3(reach * Math.sin(a), size - 0.61 * reach, reach * Math.cos(a)));
      blade(start, t, size * 0.251, -a, hue);
    }
    if (i % 3) continue;
    const pink = new Color(i % 4 ? "#c5354a" : "#ffd059");
    const center = start.clone();
    center.y += size * 0.82;
    for (let j = 0; j < 5; j++) {
      const a = 1.257 * j;
      const t = center.clone().add(new Vector3(Math.sin(a) * 0.113, 0.071, Math.cos(a) * 0.113));
      blade(center, t, 0.066, -a, pink, true);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute("position", new Float32BufferAttribute(p, 3));
  g.setAttribute("color", new Float32BufferAttribute(colors, 3));
  g.setAttribute("uv", new Float32BufferAttribute(uv, 2));
  g.setIndex(indices);
  g.computeVertexNormals();
  f.colored("courtLeaves", g);
}

export function palmBed(b: Batches) {
  const f = face(b, -9.25, 0, 63, [0, 1]);
  f.block(stone, "#aa7548", 3.5, 0.08, 8, 0, 0.04, 0);
  f.block(stone, "#af8457", 3.24, 0.72, 7.76, 0, 0.438, 0);
  f.block(wood, "#553b26", 3.026, 0.042, 7.43, 0, 0.794, 0);
  for (const s of [-1, 1]) {
    const longSide = face(b, -9.25 + s * 1.75, 0, 63, [s, 0]);
    longSide.block(glaze, "#25706b", 7.87, 0.088, 0.162, 0, 0.119, -0.085);
    longSide.block(glaze, lapis, 7.92, 0.111, 0.036, 0, 0.13, -0.018);
    for (let j = 0; j < 10; j++) {
      const u = (j - 4.5) * 0.772;
      longSide.block(stone, j % 3 ? "#ddbb87" : "#eac993", 0.762, 0.611, 0.115, u, 0.468, -0.118);
      longSide.block(stone, limestone, 0.765, 0.1, 0.245, u, 0.81, -0.131);
    }
    const end = face(b, -9.25, 0, 63 + s * 4, [0, s]);
    end.block(stone, ochre, 3.488, 0.102, 0.24, 0, 0.126, -0.124);
    for (let j = -2; j <= 2; j++) {
      end.block(stone, j % 2 ? "#ddbb87" : "#eac993", 0.666, 0.614, 0.15, j * 0.675, 0.467, -0.135);
    }
    end.block(stone, limestone, 3.49, 0.1, 0.272, 0, 0.81, -0.14);
  }
  underplanting(f);
  // The soil and the base of the trunks sit just below the stone lip.
  datePalm(b, -9.65, 0.779, 61, 319, 7.381, "garden");
  datePalm(b, -8.84, 0.779, 65.42, 471, 5.181, "garden");
}

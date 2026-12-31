import {
  BufferGeometry, Color, Float32BufferAttribute,
  Mesh, MeshStandardMaterial, Uint8BufferAttribute, Vector3,
} from "three";


/**
 * Editable viewmodel parts. Dimensions in rig-local millimetres (+X forward,
 * +Y up). A profile is a convex outline, counterclockwise seen from +Z.
 * Generate only the selected kit. All fixed parts share one indexed draw.
 */
type Profile = readonly (readonly [number, number])[];
type Axis = "x" | "y" | "z";
const point = new Vector3(), normal = new Vector3(), colour = new Color();

export class KitSurfaces {
  private readonly profiles: number[] = [];
  private coating: readonly [number, number] = [1, 1];
  constructor(
    private readonly coatings?: Readonly<Record<number, readonly [number, number]>>,
    private readonly bevelNormals: "flat" | "rolled" = "flat",
    private readonly mapping: "uv" | "triplanar" = "uv",
  ) {}

  private paint(hex: number) {
    colour.setHex(hex);
    if (this.coatings) this.coating = this.coatings[hex] ?? [1, 1];
  }

  private readonly xyz: number[] = [];
  private readonly normals: number[] = [];
  private readonly colours: number[] = [];
  private readonly uv: number[] = [];
  private readonly indices: number[] = [];

  private vertex(x: number, y: number, z: number, nx: number, ny: number, nz: number, edge: number): number {
    this.xyz.push(x * .001, y * .001, z * .001);
    this.normals.push(nx, ny, nz);
    if (this.coatings) {
      const wear = edge > 1 ? Math.min(1, (edge - 1) * 2.25) : 0;
      if (this.mapping === "triplanar") {
        // Four-byte alignment. The roughness multiplier spans [0, 2].
        this.profiles.push(Math.round(wear * 255), Math.round(this.coating[0] * 255), Math.round(this.coating[1] * 127.5), 0);
      } else this.profiles.push(wear, this.coating[0], this.coating[1]);
      edge = Math.min(edge, 1.06);
    }
    this.colours.push(colour.r * edge, colour.g * edge, colour.b * edge);
    if (this.mapping === "uv") {
      const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
      this.uv.push((ax > Math.max(ay, az) ? z : x) / 96, (ay > Math.max(ax, az) ? z : y) / 96);
    }
    return this.xyz.length / 3 - 1;
  }

  private quad(a: number, b: number, c: number, d: number): void {
    this.indices.push(a, b, c, a, c, d);
  }

  /** Extrude a transverse profile in (-Z, Y) along the bore. */
  section(paint: number, path: Profile, x: number, length: number, bevel: number): void {
    const start = this.xyz.length;
    this.plate(paint, path, x, length, bevel);
    for (const values of [this.xyz, this.normals]) {
      for (let i = start; i < values.length; i += 3) {
        const u = values[i]!;
        values[i] = values[i + 2]!;
        values[i + 2] = -u;
      }
    }
  }

  /** Perforated sheet. Tilt rotates the outward normal from -Z toward +Y.
   * Each opening has a radiused mouth, bevel and dark inner wall. The
   * assembly underneath is visible through it, including at grazing angles. */
  slots(paint: number, x: number, y: number, z: number, tilt: number,
    count: number, pitch: number, height: number, width: number, gap: number, depth: number): void {
    this.paint(paint);
    const c = Math.cos(tilt), s = Math.sin(tilt);
    const b = Math.min(.72, gap * .16, depth * .32);
    const r = Math.min(width, gap) * .46;
    const sides = 20;
    for (let cell = 0; cell < count; cell++) {
      const centre = x + (cell - (count - 1) / 2) * pitch;
      const base = this.xyz.length / 3;
      for (let i = 0; i < sides; i++) {
        const q = Math.floor(i / 5), angle = (q + (i % 5) / 4) * Math.PI / 2;
        const dx = Math.cos(angle), dy = Math.sin(angle);
        const u = centre + (q === 0 || q === 3 ? 1 : -1) * (width / 2 - r);
        const v = (q < 2 ? 1 : -1) * (gap / 2 - r);
        const add = (a: number, h: number, d: number, radial: number, axial: number, value: number) => {
          this.vertex(a, y + h * c - d * s, z + h * s + d * c,
            -dx * radial, axial * s - dy * c * radial, -axial * c - dy * s * radial, value);
        };
        const k = Math.max(Math.abs(dx), Math.abs(dy));
        add(u + dx * ((pitch - width) / 2 + r) / k, v + dy * ((height - gap) / 2 + r) / k, 0, 0, 1, 1);
        add(u + (r + b) * dx, v + (r + b) * dy, 0, 0, 1, 1);
        add(u + (r + b) * dx, v + (r + b) * dy, 0, .383, .924, 1.27);
        add(u + r * dx, v + r * dy, b, .924, .383, .60);
        add(u + r * dx, v + r * dy, depth, 1, 0, .15);
        const a = base + 5 * i, next = base + 5 * ((i + 1) % sides);
        this.quad(a, a + 1, next + 1, next);
        this.quad(a + 2, a + 3, next + 3, next + 2);
        this.quad(a + 3, a + 4, next + 4, next + 3);
      }
    }
  }

  /** A milled plate, with a bright chamfer and a darker vertical wall. */
  plate(paint: number, path: Profile, z: number, width: number, bevel = .7): void {
    this.paint(paint);
    const n = path.length;
    const b = Math.min(bevel, width * .44);
    const inset = path.map(([x, y], i) => {
      const [ax, ay] = path[(i + n - 1) % n]!, [cx, cy] = path[(i + 1) % n]!;
      const al = Math.hypot(x - ax, y - ay), cl = Math.hypot(cx - x, cy - y);
      const dx = (x - ax) / al + (cx - x) / cl, dy = (y - ay) / al + (cy - y) / cl;
      const scale = b / Math.max(.4, (dx * (x - ax) + dy * (y - ay)) / al);
      return [x - dy * scale, y + dx * scale] as const;
    });
    const lo = z - width / 2, hi = z + width / 2;
    for (const side of [-1, 1]) {
      const face = this.xyz.length / 3;
      for (const [x, y] of inset) this.vertex(x, y, side < 0 ? lo : hi, 0, 0, side, 1);
      for (let i = 2; i < n; i++) {
        if (side > 0) this.indices.push(face, face + i - 1, face + i);
        else this.indices.push(face, face + i, face + i - 1);
      }
    }
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const [x, y] = path[i]!, [u, v] = path[j]!, [a, c] = inset[i]!, [d, e] = inset[j]!;
      const l = Math.hypot(v - y, x - u), nx = (v - y) / l, ny = (x - u) / l;
      const wall = (x1: number, y1: number, x2: number, y2: number, z1: number,
        x3: number, y3: number, x4: number, y4: number, z2: number, slope: number, wear: number) => {
        // Roll the highlight over the fillet, from the broad face into
        // the cut wall. A single 45-degree normal made every rail tooth
        // flash at once. Keep the same silhouette and triangle count.
        const near = this.bevelNormals === "rolled" ? Math.sin(Math.PI / 8) : Math.SQRT1_2;
        const far = this.bevelNormals === "rolled" ? Math.cos(Math.PI / 8) : Math.SQRT1_2;
        const k1 = !slope ? 1 : slope < 0 ? near : far;
        const k2 = !slope ? 1 : slope < 0 ? far : near;
        this.quad(
          this.vertex(x1, y1, z1, nx * k1, ny * k1, slope * k2, wear),
          this.vertex(x2, y2, z1, nx * k1, ny * k1, slope * k2, wear),
          this.vertex(x4, y4, z2, nx * k2, ny * k2, slope * k1, wear),
          this.vertex(x3, y3, z2, nx * k2, ny * k2, slope * k1, wear),
        );
      };
      wall(x, y, u, v, lo + b, x, y, u, v, hi - b, 0, .91);
      if (b > 0) {
        wall(a, c, d, e, lo, x, y, u, v, lo + b, -1, 1.34);
        wall(x, y, u, v, hi - b, a, c, d, e, hi, 1, 1.34);
      }
    }
  }

  box(paint: number, x: number, y: number, z: number, length: number, height: number, width: number,
    bevel = .65, tilt = 0): void {
    const a = length / 2, b = height / 2;
    const c = Math.min(a * .7, b * .7, bevel);
    const cos = Math.cos(tilt), sin = Math.sin(tilt);
    const corners: Profile = this.coatings && c > 1.25 ? Array.from({ length: 16 }, (_, i) => {
      const quadrant = Math.floor(i / 4);
      const angle = (quadrant + (i % 4) / 3) * Math.PI / 2;
      return [(quadrant === 0 || quadrant === 3 ? a - c : c - a) + c * Math.cos(angle),
        (quadrant < 2 ? b - c : c - b) + c * Math.sin(angle)] as const;
    }) : c ? [
      [-a + c, -b], [a - c, -b], [a, -b + c], [a, b - c],
      [a - c, b], [-a + c, b], [-a, b - c], [-a, -b + c],
    ] : [[-a, -b], [a, -b], [a, b], [-a, b]];
    this.plate(paint, corners.map(([u, v]) => [x + u * cos - v * sin, y + u * sin + v * cos]), z, width, this.coatings ? c * .68 : c);
  }

  /** Draw a continuous casing through rounded sections along the bore.
   * Each row gives x, centre height, height, width and corner radius.
   * Split at each change of taper but blend through the corner arcs. */
  casing(paint: number, sections: readonly (readonly [number, number, number, number, number])[]): void {
    this.paint(paint);
    const sides = 32;
    const rings = sections.map(([x, y, h, w, r]) => Array.from({ length: sides }, (_, i) => {
      const q = Math.floor(i / 8);
      const a = Math.PI / 2 * (q + ((i % 8) / 7));
      const c = Math.cos(a), s = Math.sin(a);
      return { x, y: y + (q === 0 || q === 3 ? 1 : -1) * (h / 2 - r) + c * r,
        z: (q < 2 ? 1 : -1) * (w / 2 - r) + s * r, c, s };
    }));
    for (let i = 1; i < rings.length; i++) {
      const a = rings[i - 1]!, b = rings[i]!;
      const base = this.xyz.length / 3;
      for (let j = 0; j < sides; j++) {
        const p = a[j]!, q = b[j]!;
        const slope = ((p.y - q.y) * p.c + (p.z - q.z) * p.s) / (q.x - p.x);
        normal.set(slope, p.c, p.s).normalize();
        for (const v of [p, q]) this.vertex(v.x, v.y, v.z, normal.x, normal.y, normal.z, Math.abs(slope) > .5 ? 1.16 : 1);
        const k = base + 2 * j, next = base + 2 * ((j + 1) % sides);
        this.quad(k, next, next + 1, k + 1);
      }
    }
    for (const s of [-1, 1]) {
      const ring = s < 0 ? rings[0]! : rings[rings.length - 1]!;
      const first = this.xyz.length / 3;
      for (const p of ring) this.vertex(p.x, p.y, p.z, s, 0, 0, .94);
      for (let i = 2; i < sides; i++) this.indices.push(first, first + i - Number(s > 0), first + i - Number(s < 0));
    }
  }

  /** Revolve a lathed section about its long axis. Optional open bore for sights and dovetails. */
  rod(paint: number, axis: Axis, x: number, y: number, z: number, length: number, radius: number,
    bore = 0, sides = 20, chamfer = .45): void {
    this.paint(paint);
    const h = length / 2, b = Math.min(chamfer, h * .6, (radius - bore) * .42);
    const ring = (t: number, r: number, axial: number, radial: number, wear: number) => {
      const first = this.xyz.length / 3;
      for (let i = 0; i < sides; i++) {
        const theta = Math.PI * 2 * i / sides, c = Math.cos(theta), s = Math.sin(theta);
        if (axis === "x") {
          point.set(t, c * r, s * r);
          normal.set(axial, c * radial, s * radial);
        } else if (axis === "z") {
          point.set(c * r, s * r, t);
          normal.set(c * radial, s * radial, axial);
        } else {
          point.set(s * r, t, c * r);
          normal.set(s * radial, axial, c * radial);
        }
        this.vertex(x + point.x, y + point.y, z + point.z, normal.x, normal.y, normal.z, wear);
      }
      return first;
    };
    const band = (a: number, c: number) => {
      for (let i = 0; i < sides; i++) {
        const j = (i + 1) % sides;
        this.quad(a + i, a + j, c + j, c + i);
      }
    };
    band(ring(-h + b, radius, 0, 1, .93), ring(h - b, radius, 0, 1, 1));
    if (bore) band(ring(h, bore, 0, -1, .49), ring(-h, bore, 0, -1, .49));
    for (const sign of [-1, 1]) {
      const lip = ring(h * sign, radius - b, sign, 0, 1);
      if (bore) {
        const inner = ring(h * sign, bore, sign, 0, 1.19);
        if (sign > 0) band(lip, inner);
        else band(inner, lip);
      } else {
        for (let i = 2; i < sides; i++) this.indices.push(lip, lip + i - Number(sign > 0), lip + i - Number(sign < 0));
      }
      if (!b) continue;
      const a = ring(h * sign, radius - b, sign * .94, .342, 1.46);
      const c = ring((h - b) * sign, radius, sign * .342, .94, 1.26);
      if (sign > 0) band(c, a);
      else band(a, c);
    }
  }

  /** A seated head on the left wall. Turn the rim, then cut back into
   * the face. The socket floor sits behind the lip even at grazing angles. */
  insetHead(rim: number, face: number, recess: number, x: number, y: number, z: number, r: number, hex: boolean): void {
    const sides = 24;
    let last = -1;
    const ring = (paint: number, radius: number, depth: number, tilt: number, wear: number, socket = false) => {
      this.paint(paint);
      const first = this.xyz.length / 3;
      const axial = -Math.sqrt(1 - tilt * tilt);
      for (let i = 0; i < sides; i++) {
        const a = i * Math.PI / 12, u = Math.cos(a), v = Math.sin(a);
        const length = radius * r * (socket && hex ? .8660254 / Math.cos(((i % 4) - 2) * Math.PI / 12) : 1);
        this.vertex(x + u * length, y + v * length, z - depth - (last < 0 ? 0 : hex ? .97 : .36), tilt * u, tilt * v, axial, wear);
        if (last >= 0) {
          const j = (i + 1) % sides;
          this.quad(last + i, first + i, first + j, last + j);
        }
      }
      last = first;
    };
    ring(recess, 1.13, -1.5, .94, .67);
    ring(face, 1.08, .15, .37, .97);
    ring(rim, .94, .29, .75, 1.12);
    ring(rim, .87, .52, .17, 1.38);
    ring(face, .73, .54, 0, 1);
    ring(face, hex ? .53 : .29, .52, -.15, 1.14, true);
    ring(recess, hex ? .45 : .17, .28, -.90, .69, true);
    ring(recess, hex ? .44 : .14, hex ? -.32 : .17, 0, .50, true);
    for (let i = 2; i < sides; i++) this.indices.push(last, last + i, last + i - 1);
  }

  /** Rounded set head over a punched hole, seen from the exposed left wall. */
  rivet(paint: number, x: number, y: number, z: number, r: number, depth: number): void {
    this.paint(paint);
    const sides = 24;
    const base = this.xyz.length / 3;
    for (let row = 0; row <= 3; row++) {
      const t = row * Math.PI / 8;
      for (let i = 0; i < sides; i++) {
        const a = Math.PI * 2 * i / sides, u = Math.cos(a), v = Math.sin(a);
        const w = Math.cos(t);
        normal.set(u * w, v * w, -r / depth * Math.sin(t)).normalize();
        this.vertex(x + r * w * u, y + r * w * v, z - Math.sin(t) * depth,
          normal.x, normal.y, normal.z, row === 1 ? 1.2 : 1);
        if (row === 0) continue;
        const previous = base + (row - 1) * sides;
        const j = (i + 1) % sides;
        this.quad(previous + i, previous + i + sides, previous + j + sides, previous + j);
      }
    }
    const tip = this.vertex(x, y, z - depth, 0, 0, -1, 1);
    for (let i = 0; i < sides; i++) this.indices.push(tip, tip - sides + (i + 1) % sides, tip - sides + i);
  }

  finish(name: string, material: MeshStandardMaterial): Mesh<BufferGeometry, MeshStandardMaterial> {
    const geometry = new BufferGeometry();
    geometry.setIndex(this.indices);
    if (this.coatings) geometry.setAttribute("surfaceProfile", this.mapping === "triplanar"
      ? new Uint8BufferAttribute(this.profiles, 4, true) : new Float32BufferAttribute(this.profiles, 3));
    geometry.setAttribute("position", new Float32BufferAttribute(this.xyz, 3));
    geometry.setAttribute("normal", new Float32BufferAttribute(this.normals, 3));
    geometry.setAttribute("color", new Float32BufferAttribute(this.colours, 3));
    if (this.uv.length) geometry.setAttribute("uv", new Float32BufferAttribute(this.uv, 2));
    const mesh = new Mesh(geometry, material);
    mesh.name = name;
    mesh.frustumCulled = false;
    mesh.castShadow = mesh.receiveShadow = true;
    return mesh;
  }
}

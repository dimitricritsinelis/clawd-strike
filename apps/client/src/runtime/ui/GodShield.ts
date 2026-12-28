import { clamp01 } from "../utils/math";

const CHARGE = .42;
const RIPPLE = .56;
const RELEASE = .6;
const TAU = 2 * Math.PI;

type Point = { x: number; y: number };
type Impact = Point & { bearing: number; age: number; radius: number; energy: number; angle: number; depth: number };
type Cell = Point & {
  depth: number; seed: number; phase: number; edge: number;
  face: Path2D; lip: Path2D; vertex: Point;
};

// Superelliptic contours let the shell wrap the corners without looking
// rectangular. HitVignette uses the same clockwise angle from twelve o'clock.
function contour(x: number, y: number): number {
  return Math.sqrt(Math.sqrt(x ** 4 + y ** 4));
}

function buildShell(w: number, h: number, unit: number) {
  const cells: Cell[] = [];
  const rim = new Path2D();
  for (let i = 0; i <= 160; i++) {
    const x = Math.sin(i * TAU / 160), y = -Math.cos(i * TAU / 160);
    const r = contour(x, y);
    rim.lineTo(w * x / r, h * y / r);
  }
  rim.closePath();

  // Warp the lattice as a single surface. Shared corners use the same small
  // perturbation on both sides of a seam, even where the facets foreshorten.
  const pitch = unit * 50;
  function project(col: number, row: number): Point {
    const u = (col + .18 * Math.sin(col * 14 + row * 5)) * pitch / (2 * w);
    const v = (row + .2 * Math.cos(row * 23 - col * 4)) * pitch / (Math.sqrt(12) * h);
    return { x: w * u * (1.24 - .15 * u*u - .09 * v*v), y: h * v * (1.24 - .15 * v*v - .09 * u*u) };
  }
  const rows = Math.ceil(h * 1.24 / pitch);
  const cols = Math.ceil(w * 1.08 / pitch);
  for (let j = -rows; j <= rows; j++) {
    for (let i = -cols; i <= cols; i++) {
      const col = 2 * i + (j & 1), row = 3 * j;
      const { x, y } = project(col, row);
      const depth = contour(x / w, y / h);
      if (depth < .57 || Math.abs(x) > w + pitch || Math.abs(y) > h + pitch) continue;
      const seed = .5 + .5 * Math.sin(col * 71.1 + row * 8.8);
      const corners = [
        project(col, row - 2), project(col + 1, row - 1), project(col + 1, row + 1),
        project(col, row + 2), project(col - 1, row + 1), project(col - 1, row - 1),
      ];
      const face = new Path2D(), lip = new Path2D();
      for (let k = 0; k < 6; k++) {
        const p = corners[k]!;
        face.lineTo(p.x, p.y);
        if (k < 4) lip.lineTo(p.x, p.y);
      }
      face.closePath();
      const phase = Math.atan2(y, x) * 6 + depth * 16 + seed * 1.7;
      const edge = clamp01((depth - .73) * 3.8) ** 2;
      cells.push({ x, y, depth, edge, phase, seed, face, lip, vertex: corners[0]! });
    }
  }
  // Bake the soft corona and hot core once. A scaled stamp replaces a
  // shadow blur for every energized junction, flying shard and strike.
  const spark = document.createElement("canvas");
  spark.width = spark.height = 96;
  const ctx = spark.getContext("2d");
  if (ctx) {
    const light = ctx.createRadialGradient(48, 48, 0, 48, 48, 48);
    light.addColorStop(0, "#fff");
    light.addColorStop(.065, "#e0ffff");
    light.addColorStop(.17, "#68faffd5");
    light.addColorStop(.38, "#05a2ff84");
    light.addColorStop(.72, "#045cff24");
    light.addColorStop(1, "#0052ff00");
    ctx.fillStyle = light;
    ctx.fillRect(0, 0, 96, 96);
  }
  return { cells, rim, spark };
}

export class GodShield {
  private readonly canvas = document.createElement("canvas");
  private readonly ctx = this.canvas.getContext("2d");
  private shell?: ReturnType<typeof buildShell>;
  private unit = 1;
  private readonly impacts: Impact[] = [];
  private active = false;
  private age = 0;
  private release = RELEASE;
  private frame = -1;
  private yaw = 0;

  constructor(private readonly mount: HTMLElement, private readonly reducedMotion: MediaQueryList) {
    this.canvas.className = "hud-god-shield";
    this.canvas.setAttribute("aria-hidden", "true");
    this.canvas.hidden = true;
    Object.assign(this.canvas.style, {
      position: "absolute", inset: "0", width: "100%", height: "100%", zIndex: "15", pointerEvents: "none",
    });
    mount.append(this.canvas);
    this.resize();
    window.addEventListener("resize", this.resize);
  }

  private readonly resize = () => {
    const w = this.mount.clientWidth, h = this.mount.clientHeight;
    if (!this.ctx || !w || !h) return;
    // Bound the backing store independently of retina resolution.
    const scale = Math.min(window.devicePixelRatio, 1536 / Math.max(w, h), 864 / Math.min(w, h));
    const width = Math.round(w * scale), height = Math.round(h * scale);
    if (this.shell && width === this.canvas.width && height === this.canvas.height) return;
    this.canvas.width = width;
    this.canvas.height = height;
    this.unit = Math.max(Math.min(width, height) / 864, Math.max(width, height) / 2100);
    this.shell = buildShell(width / 2, height / 2, this.unit);
    this.ctx.translate(width / 2, height / 2);
    this.ctx.lineJoin = this.ctx.lineCap = "round";
    this.frame = -1;
  };

  activate(): void {
    this.active = true;
    this.age = 0;
    this.release = 0;
    this.frame = -1;
  }

  hit(bearing: number): void {
    if (!this.active) return;
    const index = this.impacts.findIndex(p => Math.cos(p.bearing - bearing) > .96);
    if (index >= 0) this.impacts.splice(index, 1);
    if (this.impacts.length === 4) this.impacts.shift();
    this.impacts.push({ bearing, age: 0, x: 0, y: 0, radius: 0, energy: 0, angle: 0, depth: 0 });
    this.frame = -1;
  }

  expire(): void {
    if (!this.active) return;
    this.active = false;
    this.impacts.length = 0;
    this.frame = -1;
    if (this.reducedMotion.matches) this.clear();
  }

  update(dt: number, cameraYaw: number, renderFrame: boolean): void {
    const steady = this.reducedMotion.matches;
    if (!this.active) {
      if (this.release >= RELEASE) return;
      this.release += dt;
      if (steady || this.release >= RELEASE) return this.clear();
    }
    this.age += dt;
    for (let i = this.impacts.length - 1; i >= 0; i--) {
      const p = this.impacts[i]!;
      p.age += dt;
      if (p.age >= RIPPLE) {
        this.impacts.splice(i, 1);
        this.frame = -1;
      }
    }
    if (!renderFrame || !this.ctx) return;
    if (!this.shell) this.resize();
    if (!this.shell) return;
    const busy = !this.active || this.age < CHARGE || this.impacts.length > 0;
    const frame = steady ? 0 : 1 + Math.floor(this.age * (busy ? 48 : 20));
    if (frame === this.frame && (!this.impacts.length || cameraYaw === this.yaw)) return;
    this.frame = frame;
    this.yaw = cameraYaw;
    this.paint(this.ctx, this.shell, steady);
    this.canvas.hidden = false;
  }

  private paint(ctx: CanvasRenderingContext2D, shell: ReturnType<typeof buildShell>, steady: boolean): void {
    const w = this.canvas.width / 2, h = this.canvas.height / 2, u = this.unit;
    ctx.clearRect(-w, -h, 2*w, 2*h);
    const time = steady ? 0 : this.age;
    const charge = steady || !this.active ? 1 : clamp01(time / CHARGE);
    const front = 1.16 - .62 * (1 - charge) ** 2;
    for (const p of this.impacts) {
      const x = Math.sin(p.bearing + this.yaw), y = -Math.cos(p.bearing + this.yaw);
      // Lift front contacts over the clock while keeping their bearing.
      p.depth = .88 + .084 * clamp01((-y - .88) / .12);
      const d = p.depth / contour(x, y);
      p.x = w * x * d;
      p.y = h * y * d;
      // The normal to the rounded shell differs from the radial bearing
      // on widescreen and portrait displays.
      p.angle = Math.atan2(x ** 3 / w, -(y ** 3) / h);
      const t = steady ? .12 : p.age / RIPPLE;
      p.radius = u * (10 + 305 * t * (1.55 - .55 * t));
      p.energy = steady ? .68 : 1 - t*t;
    }

    for (const cell of shell.cells) {
      const { edge, depth, seed, x, y } = cell;
      const lit = clamp01((front - depth + .1) * 8);
      let surge = charge < 1 ? clamp01(1 - Math.abs(front - depth) * 8) * (1 - charge) : 0;
      for (const p of this.impacts) {
        const dx = x - p.x, dy = y - p.y;
        if (dx*dx + dy*dy > (p.radius + 95*u) ** 2) continue;
        const along = dx * Math.cos(p.angle) + dy * Math.sin(p.angle);
        const across = (depth - p.depth) * Math.min(w, h) * 2.65;
        const dist = Math.sqrt(along*along + across*across);
        const wave = clamp01(1 - Math.abs(dist - p.radius) / (83 * u));
        const core = clamp01(1 - dist / (95 * u)) * (steady ? 1 : clamp01(1 - p.age * 3));
        surge = Math.max(surge, Math.max(wave, core) * p.energy * clamp01((depth - .59) * 5));
      }
      const shimmer = .5 + .5 * Math.sin(cell.phase - time * 2.25);
      const crest = shimmer ** 4;
      const gleam = edge * lit * crest * seed;
      let light = edge * lit * (.24 + .42 * seed + .2 * shimmer + .48 * crest) + surge;
      if (!this.active) {
        const split = (this.release - seed * .15) / .45;
        if (split <= 0) light *= .6 + .35 * Math.sin(39 * this.release + cell.phase);
        else {
          if (edge > .08) this.fragment(ctx, cell, split, u, shell.spark);
          continue;
        }
      }
      if (light < .016) continue;
      ctx.globalAlpha = Math.min(.46, light * (.095 + .15 * seed) + .16 * surge);
      ctx.fillStyle = seed < .6 ? "#0764ef" : "#05bcff";
      ctx.fill(cell.face);
      ctx.globalAlpha = Math.min(.5, .2 * light + .2 * surge);
      ctx.strokeStyle = "#0274ff";
      ctx.lineWidth = u * (4.6 + 3 * gleam);
      ctx.stroke(cell.lip);
      ctx.globalAlpha = Math.min(1, .83 * light + .48 * surge);
      ctx.strokeStyle = surge > .3 ? "#efffff" : "#82f3ff";
      ctx.lineWidth = u * (1.42 + .72 * gleam + 1.35 * surge);
      ctx.stroke(cell.lip);
      const power = Math.min(1, 1.12 * gleam + surge);
      if (power > .1) {
        const r = u * (7 + power * 10);
        const { x, y } = cell.vertex;
        ctx.globalAlpha = power;
        ctx.drawImage(shell.spark, x - r, y - r, 2*r, 2*r);
        if (power > .75 && seed > .68) ctx.drawImage(shell.spark, x - 1.8*r, y - .18*r, 3.6*r, .36*r);
      }
    }
    if (charge < 1) {
      ctx.save();
      ctx.scale(front, front);
      ctx.globalAlpha = .22 * (1 - charge);
      ctx.strokeStyle = "#169fff";
      ctx.lineWidth = 16 * u;
      ctx.stroke(shell.rim);
      ctx.globalAlpha = .82 * (1 - charge);
      ctx.strokeStyle = "#c1ffff";
      ctx.lineWidth = 2.4 * u;
      ctx.stroke(shell.rim);
      ctx.restore();
    }
    for (const p of this.impacts) this.ripple(ctx, p, u, steady, shell.spark);
    // Guard the sights even on extreme aspect ratios and under resampling.
    ctx.clearRect(-.4*w - 2, -.4*h - 2, .8*w + 4, .8*h + 4);
  }

  private ripple(ctx: CanvasRenderingContext2D, p: Impact, u: number, steady: boolean, spark: HTMLCanvasElement): void {
    const flash = steady ? .38 : clamp01(1 - p.age * 3);
    const w = this.canvas.width / 2, h = this.canvas.height / 2;
    const dx = Math.cos(p.angle), dy = Math.sin(p.angle);
    // Split the wave at the contact. Its tapered wings follow the same
    // rounded surface as the facets, trailing off before reaching the HUD.
    for (let side = -1; side <= 1; side += 2) {
      const r = side * p.radius;
      const tint = ctx.createLinearGradient(p.x, p.y, p.x + dx*r, p.y + dy*r);
      tint.addColorStop(0, "#1fcaff00");
      tint.addColorStop(.45, "#37beff38");
      tint.addColorStop(.86, "#68fbffdb");
      tint.addColorStop(1, "#ffffff");
      ctx.beginPath();
      for (let j = 0; j <= 36; j++) {
        const a = (j / 36 - .5) * 3;
        const along = Math.cos(a) * r;
        const across = Math.sin(a) * Math.min(.22, p.radius / (2.65 * Math.min(w, h)));
        const x = p.x + along * dx, y = p.y + along * dy;
        const ratio = (p.depth + across) / contour(x / w, y / h);
        ctx.lineTo(x * ratio, y * ratio);
      }
      ctx.globalAlpha = .24 * p.energy;
      ctx.strokeStyle = tint;
      ctx.lineWidth = u * (7 + 6 * flash);
      ctx.stroke();
      ctx.globalAlpha = p.energy;
      ctx.lineWidth = u * (1.8 + 1.7 * flash);
      ctx.stroke();
    }
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(p.angle);
    const size = u * (60 + 90 * flash);
    ctx.globalAlpha = p.energy * (.24 + .76 * flash);
    ctx.drawImage(spark, -size, -.64*size, 2*size, 1.28*size);
    ctx.drawImage(spark, -1.6*size, -.13*size, 3.2*size, .26*size);
    ctx.restore();
  }

  private fragment(ctx: CanvasRenderingContext2D, cell: Cell, t: number, u: number, spark: HTMLCanvasElement): void {
    if (t >= 1) return;
    const { vertex, seed, phase, edge } = cell;
    const dx = u * Math.sin(phase) * 62 * t, dy = u * (t*t * 74 - t * seed * 95);
    if (t < .36) {
      ctx.save();
      ctx.translate(dx, dy);
      ctx.globalAlpha = edge * (1 - t / .36);
      ctx.strokeStyle = "#baffff";
      ctx.lineWidth = u * 1.9;
      ctx.stroke(cell.lip);
      ctx.restore();
    }
    ctx.globalAlpha = Math.sqrt(edge) * (1 - t*t);
    for (let i = 1; i <= 3; i++) {
      const x = vertex.x + dx + u * 36 * Math.sin(i * 4 + phase) * t;
      const y = vertex.y + dy + u * 39 * Math.cos(i * 3 + phase) * t;
      const size = u * (.64 + .4 * seed) * (4.3 - i * .88) * (1 - t*t);
      ctx.fillStyle = i === 1 ? "#30cbff" : "#e2ffff";
      if (i === 1) ctx.drawImage(spark, x - 4*size, y - 4*size, 8*size, 8*size);
      else ctx.fillRect(x, y, size, size);
    }
  }

  clear(): void {
    this.active = false;
    this.release = RELEASE;
    this.impacts.length = 0;
    this.canvas.hidden = true;
  }

  dispose(): void {
    window.removeEventListener("resize", this.resize);
    this.canvas.remove();
  }
}

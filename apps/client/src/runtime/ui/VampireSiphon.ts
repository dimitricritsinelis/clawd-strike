import { Vector3, type PerspectiveCamera } from "three";
import { clamp01 } from "../utils/math";
import type { HealthHud } from "./HealthHud";

type Source = { x: number; y: number; z: number };
type Flight = { source: Source; x: number; y: number; age: number; healing: boolean };
const ARRIVAL = .34;
const DURATION = .68;

// Sample the same cubic for the head and its wake. Each drop fans out of the
// torso, then the paths converge on the health cross from above and to the right.
function curve(a: number, b: number, c: number, d: number, t: number): number {
  const s = 1 - t;
  return s * s * s * a + 3 * s * t * (s * b + t * c) + t * t * t * d;
}

export class VampireSiphon {
  private readonly canvas = document.createElement("canvas");
  private readonly gain = document.createElement("span");
  private readonly reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
  private readonly projected = new Vector3();
  private readonly flights: Flight[] = [];
  private gainAge = Infinity;
  private gained = 0;
  private targetX = 0;
  private targetY = 0;

  constructor(private readonly mount: HTMLElement, private readonly health: HealthHud) {
    this.canvas.className = "hud-siphon";
    this.canvas.setAttribute("aria-hidden", "true");
    this.canvas.hidden = this.gain.hidden = true;
    this.gain.className = "hud-vampire-gain";
    this.health.root.append(this.gain);
    this.mount.append(this.canvas);
  }

  private align(): void {
    const width = this.mount.clientWidth;
    const height = this.mount.clientHeight;
    if (!width || !height) return;
    const scale = Math.min(window.devicePixelRatio, 1600 / width, 1000 / height);
    const w = Math.round(width * scale), h = Math.round(height * scale);
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    const bounds = this.mount.getBoundingClientRect();
    const cross = this.health.cross.getBoundingClientRect();
    this.targetX = (cross.left + cross.width / 2 - bounds.left) / width;
    this.targetY = (cross.top + cross.height / 2 - bounds.top) / height;
  }

  resize(): void {
    if (this.flights.length) this.align();
  }

  collect(sources: readonly Source[], restored: number, camera: PerspectiveCamera): void {
    // Credit healing immediately in the simulation. Only show the effective
    // gain, including a single combined amount for simultaneous deaths.
    if (restored > 0) {
      // Don't postpone the first arrival or blink on simultaneous kills.
      if (this.gainAge < ARRIVAL + .34) {
        this.gained += restored;
        this.gainAge = Math.min(ARRIVAL, this.gainAge);
      } else {
        this.gained = restored;
        this.gainAge = this.reduced.matches ? ARRIVAL : 0;
      }
      this.gain.textContent = `+${this.gained} HP`;
    }
    if (this.reduced.matches || !sources.length) return;
    camera.updateMatrixWorld();
    for (const source of sources) {
      const p = this.projected.copy(source).project(camera);
      if (Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z)) > 1) continue;
      if (!this.flights.length) this.align();
      if (this.flights.length >= 4) this.flights.shift();
      this.flights.push({ source, x: .5 + p.x / 2, y: .5 - p.y / 2, age: 0, healing: restored > 0 });
    }
  }

  update(dt: number, camera: PerspectiveCamera, render: boolean): void {
    if (dt <= 0) return;
    if (this.gainAge < 1.05) {
      this.gainAge += dt;
      const t = clamp01((this.gainAge - ARRIVAL) / .7);
      this.gain.hidden = t <= 0 || t >= 1;
      this.gain.style.opacity = String(Math.min(1, 3 * (1 - t)));
      const motion = !this.reduced.matches && t > 0 && t < 1;
      this.gain.style.transform = motion ? `translateY(${-t * .65}em)` : "";
      this.health.cross.style.transform = motion ? `scale(${1 + .38 * (1 - t) ** 6})` : "";
    }
    if (!this.flights.length) return;
    for (let i = this.flights.length - 1; i >= 0; i--) {
      const flight = this.flights[i]!;
      flight.age += dt;
      if (this.reduced.matches || flight.age > (flight.healing ? DURATION : .21)) this.flights.splice(i, 1);
    }
    this.canvas.hidden = !this.flights.length;
    if (!render || this.canvas.hidden) return;
    const ctx = this.canvas.getContext("2d");
    if (!ctx) return;
    const { width, height } = this.canvas;
    const size = Math.min(height / 720, width / 820);
    ctx.clearRect(0, 0, width, height);
    camera.updateMatrixWorld();
    for (const flight of this.flights) {
      // Track the initial turn after a kill. Once released, the drops belong
      // to the HUD and cannot whip across the screen when the player turns.
      if (flight.age < .28) {
        const p = this.projected.copy(flight.source);
        p.y -= flight.age * flight.age * 3;
        p.project(camera);
        if (Math.abs(p.z) < 1) {
          flight.x = clamp01(.5 + p.x / 2);
          flight.y = clamp01(.5 - p.y / 2);
        }
      }
      this.draw(ctx, flight, width, height, size);
    }
    ctx.globalAlpha = 1;
  }

  private draw(ctx: CanvasRenderingContext2D, flight: Flight, width: number, height: number, scale: number): void {
    const sx = flight.x * width, sy = flight.y * height;
    const ex = this.targetX * width, ey = this.targetY * height;
    const age = flight.age;
    if (age < .21) {
      const t = age / .21;
      ctx.globalAlpha = 1 - t;
      for (let i = 0; i < 14; i++) {
        const angle = i * 2.4, r = (9 + (i % 4) * 4 + 50 * t) * scale;
        this.bead(ctx, sx + Math.cos(angle) * r, sy + Math.sin(angle) * r + t * t * 20 * scale, (2 + i % 4) * scale, angle);
      }
    }
    if (!flight.healing) return;
    const count = this.flights.length > 1 ? 4 : 7;
    for (let i = 0; i < count; i++) {
      const time = (age - i * .023) / (ARRIVAL + (i % 3) * .04);
      if (time <= 0 || time >= 1.19) continue;
      const angle = i * 2.4;
      const fan = Math.sin(angle) * 135 * scale;
      const ax = sx - (108 + 105 * Math.cos(angle)) * scale;
      const ay = sy + fan + (i === 0 ? -88 : 45) * scale;
      // Curve in from above the cross so the final drops clear the digits.
      const bx = ex + (16 + 41 * Math.sin(angle)) * scale;
      const by = ey - (172 + 68 * Math.cos(angle)) * scale;
      const u = clamp01(time), v = clamp01(time - (i === 0 ? .31 : .12 + .045 * (i % 4)));
      const x = curve(sx, ax, bx, ex, u), y = curve(sy, ay, by, ey, u);
      const tx = curve(sx, ax, bx, ex, v), ty = curve(sy, ay, by, ey, v);
      const mx = curve(sx, ax, bx, ex, (u + v) / 2), my = curve(sy, ay, by, ey, (u + v) / 2);
      const radius = scale * (i === 0 ? 8.5 : 3 + i % 4) * (.7 + .4 * u);
      const heading = Math.atan2(y - my, x - mx);
      const nx = Math.sin(heading) * radius, ny = -Math.cos(heading) * radius;
      ctx.globalAlpha = Math.min(1 - .06 * (i % 4), time * 12, (1.19 - time) * 5);
      // Wine-dark border, translucent red tail and a hot reflected edge.
      const trail = ctx.createLinearGradient(tx, ty, x, y);
      trail.addColorStop(0, "#b0002600");
      trail.addColorStop(.6, "#990326dc");
      trail.addColorStop(1, "#ff1649");
      const cx = 2 * mx - (x + tx) / 2, cy = 2 * my - (y + ty) / 2;
      ctx.fillStyle = trail;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.quadraticCurveTo(cx + nx * .36, cy + ny * .36, x + nx, y + ny);
      ctx.lineTo(x - nx, y - ny);
      ctx.quadraticCurveTo(cx - nx * .36, cy - ny * .36, tx, ty);
      ctx.fill();
      if (time < 1) {
        ctx.strokeStyle = "#ff97a770";
        ctx.lineWidth = scale * 1.3;
        ctx.beginPath();
        ctx.moveTo(mx + nx * .14, my + ny * .14);
        ctx.quadraticCurveTo((cx + x) / 2 + nx * .4, (cy + y) / 2 + ny * .4, x + nx * .5, y + ny * .5);
        ctx.stroke();
        this.bead(ctx, x, y, radius, heading);
        this.bead(ctx, tx + ny, ty - nx, radius * .32, heading);
      }
    }
    if (age > ARRIVAL) {
      const t = (age - ARRIVAL) / (DURATION - ARRIVAL);
      ctx.globalAlpha = (1 - t) ** 2;
      ctx.lineWidth = 3 * scale;
      ctx.strokeStyle = "#ff4c77";
      ctx.beginPath();
      ctx.arc(ex, ey, scale * (13 + 37 * t), 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  private bead(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, angle: number): void {
    const shine = ctx.createRadialGradient(x - .3 * r, y - .4 * r, 0, x, y, 1.2 * r);
    shine.addColorStop(0, "#fff6eb");
    shine.addColorStop(.2, "#ff788d");
    shine.addColorStop(.42, "#fb0738");
    shine.addColorStop(.85, "#90051e");
    shine.addColorStop(1, "#470415");
    ctx.fillStyle = shine;
    ctx.beginPath();
    ctx.ellipse(x, y, r * 1.3, r, angle, 0, Math.PI * 2);
    ctx.fill();
  }

  clear(): void {
    this.flights.length = 0;
    this.gainAge = Infinity;
    this.canvas.hidden = this.gain.hidden = true;
    this.health.cross.style.transform = "";
  }

  dispose(): void {
    this.clear();
    this.canvas.remove();
    this.gain.remove();
  }
}

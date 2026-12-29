import { BUFF_DEFINITIONS, BUFF_TYPES, type BuffType } from "../buffs/BuffTypes";
import type { EdgeFrame } from "./buffEdges/EdgeFrame";
import { drawAim, drawRail, drawSpeed, drawTime } from "./buffEdges/Precision";
import { drawAmmo, drawBloodlust, drawLightning, warmMachinery } from "./buffEdges/Machinery";
import { drawArmor, drawVampire, drawRage, drawBlast, prepareMaterials } from "./buffEdges/Materials";

const painters = {
  speed_boost: drawSpeed, rapid_fire: drawBloodlust, unlimited_ammo: drawAmmo,
  health_boost: drawArmor, vampire: drawVampire, one_tap: drawRail,
  chain_lightning: drawLightning, explosive_rounds: drawBlast, bullet_time: drawTime,
  aimbot: drawAim, berserker: drawRage,
} satisfies Record<Exclude<BuffType, "god_mode">, (ctx: CanvasRenderingContext2D, state: EdgeFrame) => void>;

const WIDTH = 117;
const HEIGHT = 900;
const SIZE = 64;

function surface(width: number, height: number, animated = false): CanvasRenderingContext2D | null {
  const el = document.createElement("canvas");
  el.width = width;
  el.height = height;
  // Keep static sprite sources local, but let the browser accelerate the
  // two animated strips. Gameplay never reads those pixels back.
  return el.getContext("2d", animated ? undefined : { willReadFrequently: true });
}

// The two edges share a small sprite sheet. Bake every hue at setup so the
// first pickup, refreshes and stacked color changes only select an existing row.
export function createFlareArt() {
  const ctx = surface(4 * SIZE, BUFF_TYPES.length * SIZE);
  const palettes = new Map<BuffType, { row: number; arc: string; edge: string }>();
  if (!ctx) return null;
  prepareMaterials();
  warmMachinery();
  for (const [index, type] of BUFF_TYPES.entries()) {
    const rgb = BUFF_DEFINITIONS[type].orbColor;
    const channels = [rgb >> 16, (rgb >> 8) & 255, rgb & 255];
    const low = Math.min(...channels);
    const span = Math.max(1, Math.max(...channels) - low);
    // Preserve the paler silver cyan of Bullet Time beside Adrenaline's teal.
    const saturation = Math.min(1, (255 - low) / 145);
    const color = (black: number, white: number, alpha = 1) => {
      const rgb = channels.map(c => Math.round(white - (white - black) * saturation * (low + span - c) / span));
      return `rgba(${rgb.join(",")},${alpha})`;
    };
    const row = index * SIZE;
    const stamp = (column: number, stops: [number, string][]) => {
      const x = column * SIZE, r = SIZE / 2;
      const ramp = ctx.createRadialGradient(x + r, row + r, 0, x + r, row + r, r);
      for (const [at, tint] of stops) ramp.addColorStop(at, tint);
      ramp.addColorStop(1, "transparent");
      ctx.fillStyle = ramp;
      ctx.fillRect(x, row, SIZE, SIZE);
    };
    stamp(0, [[0, color(4, 51, .94)], [.36, color(4, 64, .58)], [.62, color(0, 82, .21)]]);
    stamp(1, [[0, color(99, 255, .9)], [.22, color(58, 246, .73)], [.56, color(34, 221, .29)]]);
    stamp(2, [[0, color(220, 255)], [.1, color(168, 255, .87)], [.34, color(88, 255, .5)], [.65, color(41, 243, .15)]]);
    stamp(3, [[0, "white"], [.14, color(250, 255)], [.25, color(223, 255, .85)], [.43, color(133, 255, .47)], [.72, color(58, 248, .13)]]);
    palettes.set(type, { row, arc: color(37, 255), edge: color(125, 255) });
  }
  return { sheet: ctx.canvas, palettes };
}

export function createFlareStrip(right: boolean, art: ReturnType<typeof createFlareArt>, animated: boolean) {
  const element = document.createElement("div");
  const ctx = surface(WIDTH, HEIGHT, animated);
  if (!ctx || !art) return { element, draw: () => {} };
  element.append(ctx.canvas);
  ctx.lineCap = ctx.lineJoin = "round";
  // Keep the two approved, asymmetric clusters stable across pickups.
  let seed = 33987 + (right ? 708 : 0);
  function range(min: number, max: number): number {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return min + (max - min) * seed / 4294967296;
  }
  const clusters = (right ? [223, 347, 465] : [178, 308, 442, 575, 691]).map(y => ({
    y: y + range(-19, 19), phase: range(0, 2 * Math.PI), drift: range(-2, 2),
    rate: range(.83, 1.48), height: range(178, 253), width: range(32, 56),
  }));
  const sparks = Array.from({ length: right ? 78 : 112 }, (_, i) => ({
    x: range(0, 11), y: clusters[i % clusters.length]!.y + range(-22, 34),
    travel: range(8, 68), rise: range(34, 133), phase: range(0, 1), angle: range(0, Math.PI * 2),
    size: i % 4 ? range(.34, 1.05) : range(1.18, 1.6), duration: range(1.01, 2.36), shimmer: range(3.6, 7.1),
  }));

  // Fade the small canvas directly. CSS masks can compile a new compositor
  // pipeline on pickup. Leave the lower right clear for the weapon and ammo.
  const top = right ? 160 : 103;
  const bottom = right ? 680 : 777;
  const ends = ctx.createLinearGradient(0, 0, 0, HEIGHT);
  ends.addColorStop((top - 14) / HEIGHT, "transparent");
  ends.addColorStop((top + 78) / HEIGHT, "black");
  ends.addColorStop((bottom - 106) / HEIGHT, "black");
  ends.addColorStop(bottom / HEIGHT, "transparent");
  const fade = ctx.createLinearGradient(0, 0, WIDTH, 0);
  fade.addColorStop(.43, "black");
  fade.addColorStop(.71, "#000000a6");
  fade.addColorStop(1, "transparent");
  const reload = ctx.createLinearGradient(0, 251, 0, 361);
  reload.addColorStop(0, "transparent");
  reload.addColorStop(1, "black");

  const { sheet, palettes } = art;
  let row = -1;
  let layerAlpha = 1;
  const spot = (column: number, x: number, y: number, rx: number, ry: number, alpha: number) => {
    if (alpha < .006) return;
    ctx.globalAlpha = Math.min(1, alpha);
    ctx.drawImage(sheet, column * SIZE, row, SIZE, SIZE, x - rx, y - ry, rx * 2, ry * 2);
  };
  const light = (x: number, y: number, r: number, power: number, stretch: number) => {
    spot(2, x, y, r * 9, r * 9 * stretch, power * .71);
    spot(3, x, y, r * 3.4, r * 3.4 * stretch, power);
  };
  const stroke = (style: string, width: number, alpha: number) => {
    ctx.strokeStyle = style;
    ctx.lineWidth = width;
    ctx.globalAlpha = alpha;
    ctx.stroke();
  };
  // The surrounding God Mode shell retains its original cool corona.
  const corona = (palette: { arc: string; edge: string }, t: number, pulse: number, dissipate: number) => {
    ctx.save();
    ctx.translate(-42 * dissipate, 0);
    for (const k of clusters) {
      const a = t * k.rate + k.phase;
      const x = 8 + 6 * Math.cos(a), y = k.y + 14 * Math.sin(a * .7);
      const power = .69 + .31 * Math.cos(a * 2.8);
      spot(0, -5, k.y, 81, 141, .32);
      spot(1, 5 + 5 * Math.sin(t * .84 + k.phase), k.y + 12 * Math.cos(t * .64 + k.drift), 60 + pulse * 9, 142, .2 + .09 * pulse);
      spot(1, x - 3, y, 50, 73, power * .85);
      spot(2, x, y, 20, 31, power * .75);
      // Local discharges stay rooted at the glowing ends of the rising sparks.
      for (let branch = 0; branch < 4; branch++) {
        const c = a * .86 + branch * 2.176;
        const length = (branch === 0 || branch === 3 ? 1 : .56) * k.width * (.85 + .15 * Math.sin(c));
        const rise = (branch === 3 ? -.71 : 1) * k.height * (.22 + .086 * Math.cos(c * .84));
        const gain = power * (branch === 0 ? 1 : branch === 3 ? .7 : .43);
        ctx.beginPath();
        for (let j = 0; j <= 36; j++) {
          const v = j / 36, arc = Math.sin(v * Math.PI);
          const noise = Math.sin(v * 17 + c) + .55 * Math.cos(v * 37 + c * 2.16) + .34 * Math.sin(v * 98 + a * 3.14);
          const px = x + v * length + arc * (.29 * length * Math.sin(v * 4 + c) + 2 * noise);
          const py = y - rise * v - arc * (6 * Math.cos(6 * v + c) + 2 * noise);
          ctx.lineTo(px, py);
          if (j === 24 && branch === 0) light(px, py, 1.25, gain, 1);
        }
        stroke(palette.arc, 5, .19 * gain);
        stroke(palette.edge, 2, .35 * gain);
        stroke("white", .95, .57 * gain);
      }
      light(x, y, 2.24, power, 1.21);
    }
    ctx.restore();
    for (const p of sparks) {
      const age = (t / p.duration + p.phase) % 1;
      const sway = age * 4 + p.angle;
      const x = p.x + p.travel * age * (2 - age) + 3.2 * Math.sin(sway) + dissipate * 36 * p.phase;
      const y = p.y - p.rise * (age + dissipate * .67) + Math.cos(sway) * 4;
      const twinkle = .67 + .33 * Math.sin(p.angle * 3 + t * p.shimmer);
      const gain = Math.sin(age * Math.PI) * (.56 + .44 * twinkle) * (.86 + .14 * pulse);
      const r = p.size * (.84 + .16 * pulse);
      if (r > .98) {
        const tail = 11 * p.size * (.65 + twinkle * .35);
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(Math.atan2((1 - age) * p.travel * 2 + Math.cos(sway) * 12, p.rise + 6 * Math.sin(sway)));
        spot(2, 0, tail * .3, 3.4 * r, tail, gain);
        spot(3, 0, tail * .34, 1.75 * r, tail, gain * .87);
        light(0, 0, r, gain, 1.26);
        ctx.restore();
      } else light(x, y, r, gain * (.63 + .47 * twinkle), 1.12);
    }
  };

  const glow: EdgeFrame["glow"] = (x, y, rx, ry, power, column = 2) =>
    spot(column, x, y, rx, ry, layerAlpha * power);

  const paint = (layer: EdgeFrame, alpha: number, secondary: boolean): void => {
    const palette = palettes.get(layer.type)!;
    row = palette.row;
    layerAlpha = layer.alpha = alpha;
    layer.right = right;
    layer.glow = glow;
    ctx.save();
    if (secondary) ctx.scale(.74, 1);
    if (layer.type === "god_mode") {
      corona(palette, layer.time, layer.pulse, layer.exit);
    } else {
      painters[layer.type](ctx, layer);
    }
    ctx.restore();
  };

  const draw = (lead: EdgeFrame, support: EdgeFrame | null, clear: number, crowded: boolean) => {
    ctx.clearRect(0, 0, WIDTH, HEIGHT);
    // Favor opposite sides so a solid plate can't hide a finer line.
    // At three or more pickups the timers can cover the right side. Briefly
    // echo combat reactions behind the left edge, then restore a clear lead.
    if (support && right && !support.exit) {
      if (!crowded) paint(lead, .5, true);
      paint(support, crowded ? .79 + .18 * support.reaction : .95, false);
    } else {
      if (support) {
        const power = crowded && !support.exit ? .6 * support.reaction : .46 + .24 * support.reaction;
        if (power > .02) paint(support, power * (1 - support.exit), true);
      }
      paint(lead, 1, false);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "destination-in";
    ctx.fillStyle = ends;
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    ctx.fillStyle = fade;
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
    if (right && clear > 0) {
      ctx.globalCompositeOperation = "destination-out";
      ctx.globalAlpha = clear;
      ctx.fillStyle = reload;
      ctx.fillRect(0, 0, WIDTH, HEIGHT);
    }
    ctx.globalCompositeOperation = "source-over";
  };
  // Prepare the backing store before the first pickup.
  ctx.drawImage(sheet, 0, 0);
  return { element, draw };
}

// Paint one half of each effect for this viewport and mirror it on the right.
// Only transforms and opacity change during play.
export function drawBuffMotion([left, right]: readonly [HTMLDivElement, HTMLDivElement]): void {
  // Keep the previous artwork through a zero-size viewport or failed allocation.
  if (window.innerWidth <= 0 || window.innerHeight <= 0) return;
  const height = Math.min(1080, window.innerHeight);
  const viewportWidth = window.innerWidth * height / window.innerHeight;
  const cx = viewportWidth / 2;
  const cy = height / 2;
  const originals: HTMLCanvasElement[] = [];
  const mirrors: HTMLCanvasElement[] = [];
  for (const time of [false, true]) {
    const width = Math.ceil(Math.min(viewportWidth * (time ? .14 : .21), height * (time ? .2 : .33)));
    const ctx = surface(width, height);
    const mirror = surface(width, height);
    if (!ctx || !mirror) return;

    // A slow, bowed wavefront holds silver motes in suspension. The rush
    // streaks run straight from the vanishing point toward the player's sides.
    if (time) {
      for (let i = 0; i < 3; i++) {
        const shift = width * (.86 - .16 * i);
        ctx.beginPath();
        ctx.moveTo(-12, .07 * height);
        ctx.bezierCurveTo(shift, cy * .68, shift, cy * 1.32, -12, .93 * height);
        ctx.lineWidth = i ? 2 : 6;
        ctx.strokeStyle = i ? "#91edff5a" : "#64c6ff4a";
        ctx.stroke();
        ctx.lineWidth = i ? .9 : 1.6;
        ctx.strokeStyle = i ? "#fff7" : "#ebffff";
        ctx.stroke();
      }
      for (let i = 0; i < 76; i++) {
        const x = width * (.09 + (i * 43 % 83) / 100);
        const y = height * (.13 + (i * 59 % 73) / 100);
        const radius = i % 6 ? 2 : 5;
        const glint = ctx.createRadialGradient(x, y, 0, x, y, radius);
        glint.addColorStop(0, "#f7ffff");
        glint.addColorStop(.38, "#99faffba");
        glint.addColorStop(1, "#6beaff00");
        ctx.fillStyle = glint;
        ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
      }
    } else {
      for (let i = 0; i < 52; i++) {
        const x = width * (i * 53 % 61) / 115;
        const y = height * (.1 + (i * 43 % 83) / 104);
        const length = (.13 + (i * 17 % 53) / 100) * width;
        const endY = y + (cy - y) * length / (cx - x);
        const trail = ctx.createLinearGradient(x, y, x + length, endY);
        trail.addColorStop(0, "#caffff");
        trail.addColorStop(.19, "#6bfdf3cc");
        trail.addColorStop(1, "#48dfed00");
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + length, endY);
        ctx.strokeStyle = trail;
        ctx.globalAlpha = .23;
        ctx.lineWidth = i % 4 ? 4 : 9;
        ctx.stroke();
        ctx.globalAlpha = i % 4 ? .66 : 1;
        ctx.lineWidth = i % 4 ? 1.1 : 2;
        ctx.stroke();
      }
    }
    ctx.globalAlpha = 1;
    const fade = ctx.createLinearGradient(0, 0, width, 0);
    fade.addColorStop(0, "black");
    fade.addColorStop(1, "transparent");
    ctx.globalCompositeOperation = "destination-in";
    ctx.fillStyle = fade;
    ctx.fillRect(0, 0, width, height);
    mirror.drawImage(ctx.canvas, 0, 0);
    originals.push(ctx.canvas);
    mirrors.push(mirror.canvas);
  }
  left.replaceChildren(...originals);
  right.replaceChildren(...mirrors);
}

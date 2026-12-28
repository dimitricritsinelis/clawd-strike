import { clamp01 } from "../../utils/math";
import { CHAIN_STEP_S, type EdgeFrame } from "./EdgeFrame";

type Context = CanvasRenderingContext2D;
let sheet: HTMLCanvasElement | undefined;

// The shutter and its opening have separate faces so they can foreshorten
// independently. Bake those and the cartridge at double resolution.
export function warmMachinery(): void {
  if (sheet) return;
  const canvas = document.createElement("canvas");
  canvas.width = 288;
  canvas.height = 244;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return;
  ctx.scale(2, 2);
  const face = (paint: string | CanvasGradient, ...points: number[]) => {
    ctx.fillStyle = paint;
    ctx.beginPath();
    for (let i = 0; i < points.length; i += 2) ctx.lineTo(points[i]!, points[i + 1]!);
    ctx.fill();
  };
  // A recessed socket with a machined rim and four black wells.
  ctx.save();
  ctx.translate(80, 10);
  const bevel = ctx.createLinearGradient(12, -8, 46, 109);
  bevel.addColorStop(0, "#dcd6ff");
  bevel.addColorStop(.09, "#514675");
  bevel.addColorStop(.19, "#20182e");
  bevel.addColorStop(.54, "#877cab");
  bevel.addColorStop(.68, "#3d3554");
  bevel.addColorStop(1, "#a15fff");
  face("#0a0613", 0,-10, 48,-10, 61,3, 41,100, 31,110, 0,110);
  face(bevel, 0,-9, 47,-9, 59,3, 39,100, 30,108, 0,108);
  face("#211932", 0,-6, 45,-6, 55,4, 36,98, 29,105, 0,105);
  face("#080411", 0,-3, 45,-3, 52,4, 33,98, 28,102, 0,102);
  for (let i = 0; i < 4; i++) {
    const x = 50 - 5 * i, y = 25 * i;
    face("#3f3258", 0,y + 23, x - 4,y + 23, x - 5,y + 25, 0,y + 25);
    face("#140d21", x + 4,y + 5, x + 8,y + 5, x + 6,y + 14, x + 2,y + 14);
    face("#bb75ff", x + 4,y + 6, x + 7,y + 6, x + 6,y + 10, x + 3,y + 10);
  }
  ctx.restore();

  // Rolled leading edge, brushed steel, underside lit by the open chamber.
  const metal = ctx.createLinearGradient(0, 0, 0, 22);
  metal.addColorStop(0, "#e1dcff");
  metal.addColorStop(.09, "#736992");
  metal.addColorStop(.18, "#41395b");
  metal.addColorStop(.53, "#231e32");
  metal.addColorStop(.66, "#100a1c");
  metal.addColorStop(.72, "#8e62bd");
  metal.addColorStop(.81, "#332150");
  metal.addColorStop(1, "#100526");
  face(metal, 0,0, 48,0, 55,7, 45,22, 0,22);
  face("#aaa2d6", 23,0, 48,0, 55,7, 47,2);
  face("#191629", 48,3, 55,7, 46,17, 43,15);
  face("#b580ff", 0,20, 44,20, 53,10, 45,22, 0,22);
  for (let x = 22; x < 43; x += 6) {
    face("#615188", x,4, x + 4,4, x,12, x - 4,12);
    face("#100c1c", x,4, x + 4,4, x,10, x - 4,10);
  }
  const plasma = ctx.createLinearGradient(0, 26, 0, 44);
  plasma.addColorStop(0, "#3d07b6");
  plasma.addColorStop(.28, "#a612ff");
  plasma.addColorStop(.59, "#ffe4ff");
  plasma.addColorStop(.77, "#c43aff");
  plasma.addColorStop(1, "#4a00ff");
  face(plasma, 0,26, 50,26, 43,44, 0,44);
  face("#ffffff", 0,35, 47,36, 16,38, 0,38);
  const jet = ctx.createLinearGradient(0, 0, 52, 0);
  jet.addColorStop(0, "#eeafff");
  jet.addColorStop(.3, "#bc49ffcf");
  jet.addColorStop(1, "#6b00ff00");
  face(jet, 0,52, 22,52, 56,47, 29,56, 50,57, 12,61, 0,65);
  face(jet, 0,56, 40,51, 0,60);

  // Brass case, extractor groove, crimp and pointed copper jacket.
  const brass = ctx.createLinearGradient(60, 0, 74, 0);
  brass.addColorStop(0, "#a55107");
  brass.addColorStop(.16, "#ffab16");
  brass.addColorStop(.3, "#ffffcc");
  brass.addColorStop(.52, "#ffe46c");
  brass.addColorStop(.86, "#d96a02");
  brass.addColorStop(1, "#ffda52");
  face("#5a2604", 59, 1, 75, 1, 75, 24, 72, 28, 72, 36, 67, 44, 62, 36, 62, 28, 59, 24);
  face(brass, 60, 2, 74, 2, 74, 5, 60, 5);
  face(brass, 60, 7, 74, 7, 74, 23, 71, 26, 71, 28, 63, 28, 63, 26, 60, 23);
  face("#fff5a1", 60, 6, 74, 6, 74, 7, 60, 7);
  face("#ff9800", 63, 29, 71, 29, 71, 35, 67, 43, 63, 35);
  face("#fff6a2", 64, 30, 67.5, 30, 67, 42, 64.5, 36);
  sheet = canvas;
}

function stroke(ctx: Context, color: string, width: number, alpha: number) {
  ctx.globalAlpha = alpha;
  ctx.lineWidth = width;
  ctx.strokeStyle = color;
  ctx.stroke();
}

export function drawBloodlust(ctx: Context, f: EdgeFrame): void {
  if (!sheet) warmMachinery();
  if (!sheet) return;
  const stage = Math.max(0, Math.min(3, Math.round((f.rpm - 900) / 100)));
  const fire = f.reduced ? 0 : clamp01(1 - f.shotAge * 3);
  const boost = f.reduced ? 0 : clamp01(1 - f.killAge * 3.5);
  const spine = f.right ? 405 : 427;
  const charge = f.enter * (1 - f.exit);
  f.glow(1, spine, 46, 379, .67 * charge, 1);
  f.glow(1, spine, 12, 330, .84 * charge, 2);
  for (let bank = 0; bank < 3; bank++) {
    const y = f.right ? 262 + bank * 150 : 219 + bank * 209;
    const phase = bank * 2.3 + (f.right ? 1.6 : 0);
    const deploy = clamp01(f.enter * 2 - bank * .5) * (1 - f.exit);
    if (!deploy) continue;
    const heat = Math.min(1, .42 + .08 * stage + .27 * fire + .1 * f.pulse + .32 * boost);
    const scale = bank === 1 ? 1 : .89;
    f.glow(1, y, 76, 133, .72 * deploy, 0);
    f.glow(10, y, 78, 145, heat * deploy, 1);
    ctx.save();
    ctx.transform(scale, -.41 * scale, 0, 1, -60 * (1 - deploy) ** 2, y - 31);
    ctx.globalAlpha = f.alpha * deploy * .96;
    ctx.drawImage(sheet, 160, 0, 128, 244, 0, -10, 64, 122);
    // One louver per 100 RPM. When the regulator steps up, the banks
    // follow one another. At the cap, kills vent heat without cycling them.
    const travel = f.reduced ? 1 : clamp01((f.rpmAge - bank * .045) / .14);
    for (let i = 0; i < 4; i++) {
      const open = deploy * (i > stage ? 0 : i === stage ? 1 - (1 - travel) ** 3 : 1);
      const width = 50 - i * 5;
      const slot = i * 25;
      const gap = 2 + (13 + 2 * fire) * open;
      const breath = .5 + .5 * Math.sin(phase + 4.7 * i - f.time * (6 + i));
      ctx.globalAlpha = f.alpha * deploy * (.52 + .48 * open);
      ctx.drawImage(sheet, 0, 52, 100, 36, 0, slot + 24 - gap, width, gap);
      if (open > 0) {
        const center = slot + 24 - gap * .45;
        const pressure = heat * (.64 + .36 * breath);
        ctx.globalAlpha = f.alpha * open * pressure;
        ctx.drawImage(sheet, 0, 94, 112, 36, width - 11, center - 10, 26 + 38 * pressure, 18);
        f.glow(width - 5, center, 29 + 21 * pressure, gap * 1.33, pressure * open, 1);
        f.glow(width * (.38 + .41 * breath), center, width * .74, .41 * gap, (.66 + .34 * heat) * open, 3);
      }
      // The tip swings out while the top face foreshortens.
      ctx.globalAlpha = f.alpha * deploy;
      ctx.drawImage(sheet, 0, 0, 110, 44, 0, slot - 2 * open, width + 19 * open, 24 - gap + 3 * open);
    }
    if (!f.reduced) {
      for (let i = 0; i < 15; i++) {
        const age = (f.time * (1.4 + (i % 3) * .45) + i * .618 + phase) % 1;
        const slot = i % (1 + stage);
        const gain = Math.sin(Math.PI * age) * deploy * (slot === stage ? travel : 1);
        const x = 43 - slot * 5 + age * (21 + 16 * Math.sin(i * 8 + phase) + 17 * heat);
        const py = 17 + 25 * slot - age * (12 + 4 * i);
        f.glow(x, py, 3.6, 5 + heat * 7, gain * (i < 6 ? 1 : heat), 3);
      }
    }
    ctx.restore();
  }
}

export function drawAmmo(ctx: Context, f: EdgeFrame): void {
  if (!sheet) warmMachinery();
  if (!sheet) return;
  const top = f.right ? 167 : 120;
  const span = f.right ? 420 : 548;
  // Keep each case solid through the first few shots. Only the last part
  // of the steady-fire windup draws the staggered belts into continuous light.
  const steady = clamp01((f.steady - .62) / .38);
  const loose = 1 - steady;
  const fire = f.reduced ? 0 : clamp01(1 - f.shotAge * 4);
  const advance = f.reduced ? 0 : f.shotCount - clamp01(1 - f.shotAge * 15) ** 2;
  const feed = f.time * 1.13 + .23 * advance + 1.8 * f.exit;
  const start = f.exit ** 2;
  const end = 1 - (1 - f.enter) ** 2;
  const count = f.right ? 6 : 8;
  f.glow(16, top + span * .54, 75, span * .78, .84, 0);
  for (let lane = -1; lane <= 1; lane += 2) {
    const rail = 27 + lane * (10 + 5 * loose);
    ctx.beginPath();
    for (let j = 0; j <= 32; j++) {
      const v = start + (end - start) * j / 32;
      ctx.lineTo(rail + (7 - rail) * v ** 12, top + span * v);
    }
    stroke(ctx, "#ff8700", 20, f.alpha * (.10 + .21 * steady));
    if (steady > 0) {
      stroke(ctx, "#ffba17", 7, f.alpha * .76 * steady);
      stroke(ctx, "#fff6af", 2.45, f.alpha * .92 * steady);
    }
    for (let i = 0; i < count; i++) {
      const v = (i + ((feed + (lane === 1 ? .5 : 0)) % 1)) / count;
      const fade = clamp01((end - v) * 8) * clamp01((v - start) * 9);
      if (!fade) continue;
      const px = rail + (7 - rail) * v ** 12;
      const py = top + v * span;
      const tilt = (7 - rail) * 12 * v ** 11 / span - .20 * loose;
      const power = fade * (lane === 1 ? .97 : .85);
      f.glow(px, py, 31 - steady * 21, 53, .63 * power, 1);
      ctx.save();
      ctx.translate(px, py);
      ctx.rotate(-Math.atan(tilt));
      const w = 19 * loose * fade;
      const h = 53 * Math.sqrt(fade);
      if (w > .4) {
        ctx.globalAlpha = f.alpha * power;
        ctx.drawImage(sheet, 118, 0, 32, 88, -w / 2, -h / 2, w, h);
      }
      f.glow(0, -h * .46, 9, 4 + 30 * steady, power, 3);
      ctx.restore();
    }
  }
  f.glow(6, top + span * end, 48 + fire * 24, 77, .84, 1);
  const seated = steady * clamp01((end - start) * 6);
  f.glow(8, top + span * end, 16 + fire * 12, 34, .96 - .42 * seated, 3);
  if (seated > 0) {
    // Keep a round where the moving highlights on both ribbons converge.
    const y = top + span * end;
    ctx.save();
    ctx.translate(14, y - 6);
    ctx.rotate(.26);
    ctx.globalAlpha = f.alpha * seated;
    ctx.drawImage(sheet, 118, 0, 32, 88, -10, -27, 20, 54);
    f.glow(0, -21, 16, 5, seated, 3);
    ctx.restore();
  }
}

// Keep long runs between the sharper turns. Adjacent sections share their
// endpoints, with no separate terminals lighting up between strikes.
const conductor = [
  [4,119, 17,144, 14,165, 29,175, 26,196, 47,245],
  [47,245, 29,266, 35,268, 14,321, 26,329, 10,352, 46,377, 38,379, 32,414],
  [32,414, 16,430, 14,451, 41,441, 53,458, 44,469, 49,500],
  [49,500, 37,512, 23,514, 34,531, 13,588, 33,605, 28,627],
  [28,627, 46,664, 27,673, 31,688, 12,707, 18,723, 6,754],
];

// Share one scratch path between strips. Each step can add two fractures.
const wire = new Float32Array(2 + 3 * conductor.reduce((n, path) => Math.max(n, path.length - 2), 0));

// Trace both sides of the hot core as a single fill. The head of a real
// discharge races ahead of the thinner afterglow, following the same bends.
function core(ctx: Context, f: EdgeFrame, count: number, energy: number, front: number, gain: number, light: number): void {
  ctx.beginPath();
  let px = wire[0]!, py = wire[1]!, headX = px;
  for (let j = 0; j < count; j += 2) {
    const x = wire[j]!, y = wire[j + 1]!;
    const next = Math.min(count - 2, j + 2);
    const dx = wire[next]! - px, dy = wire[next + 1]! - py;
    const taper = clamp01(Math.min(y - 119, 754 - y) / 127);
    const flare = gain * clamp01(1 - Math.abs(y - front) / 54);
    const radius = .27 + taper * (.65 + .32 * Math.sin(y * .093 + f.time * 7) + .49 * energy + .82 * flare);
    const scale = Math.min(2.1, radius) / Math.max(1, Math.sqrt(dx * dx + dy * dy));
    ctx.lineTo(x + dy * scale, y - dx * scale);
    if (front >= y && front <= wire[next + 1]! && y < wire[next + 1]!) {
      headX = x + (wire[next]! - x) * (front - y) / (wire[next + 1]! - y);
    }
    px = x;
    py = y;
    wire[j] = x - dy * scale;
    wire[j + 1] = y + dx * scale;
  }
  for (let j = count - 2; j >= 0; j -= 2) ctx.lineTo(wire[j]!, wire[j + 1]!);
  ctx.fillStyle = "#f5ffff";
  ctx.globalAlpha = light;
  ctx.fill();
  if (gain > 0) f.glow(headX, front, 15, 34, gain * .8, 3);
}

// A branch grows quickly and burns away from the tip. Width falls off at
// each split, with the finer filaments fading before their parent branch.
function fork(ctx: Context, x: number, y: number, phase: number, reach: number, rise: number, alpha: number): void {
  if (alpha < .04) return;
  const knee = 8 * Math.sin(phase);
  const ax = x + .34 * reach, ay = y + .4 * rise + knee;
  const bx = ax + knee, by = ay + .22 * rise;
  const cx = x + .74 * reach, cy = y + .58 * rise - .36 * knee;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(ax, ay);
  ctx.lineTo(bx, by);
  ctx.lineTo(cx, cy);
  ctx.lineTo(x + reach, y + rise);
  if (reach > 39) {
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + 7, cy - .24 * rise);
    ctx.lineTo(cx + 13, cy - .19 * rise);
    ctx.lineTo(cx + 24 + knee, cy - .5 * rise);
  }
  stroke(ctx, "#3622ff", 4.1, .52 * alpha);
  stroke(ctx, "#b7daff", .97, alpha);
  ctx.beginPath();
  ctx.moveTo(x, y - 1.65);
  ctx.lineTo(ax, ay - 1);
  ctx.lineTo(bx, by - .8);
  ctx.lineTo(cx, cy);
  ctx.lineTo(bx, by + .8);
  ctx.lineTo(ax, ay + 1);
  ctx.lineTo(x, y + 1.65);
  ctx.fillStyle = "#f2ffff";
  ctx.fill();
}

export function drawLightning(ctx: Context, f: EdgeFrame): void {
  const t = f.time;
  const charge = f.reduced ? 0 : f.charge;
  const age = f.reduced ? Infinity : f.shockAge;
  if (f.right) ctx.transform(1, 0, 0, -.77, 0, 756);
  ctx.miterLimit = 3;
  f.glow(10, 425, 100, 470, f.enter * (1 - f.exit), 0);
  for (let i = 0; i < conductor.length; i++) {
    const lit = clamp01(f.enter * 5 - i) * clamp01((1 - f.exit) * 5 - i);
    if (!lit) continue;
    const points = conductor[i]!;
    const last = points.length - 2;
    const order = (i + 4) % 5;
    const dt = order <= f.jumps ? age - order * CHAIN_STEP_S : Infinity;
    const flash = dt >= 0 ? clamp01(1 - dt / .088) : 0;
    const echo = dt >= .09 ? clamp01(1 - (dt - .09) / .084) : 0;
    const ember = dt >= 0 ? clamp01(1 - dt / .39) : 0;
    const surge = Math.max(flash, .74 * echo, .53 * ember, 3 * lit * (1 - lit));
    const seed = i * 5.17 + (f.right ? 3.3 : 0);
    const breath = .5 + .5 * Math.cos(t * 3.4 + seed * 3);
    const energy = clamp01(.08 + .12 * breath + .17 * charge + .83 * surge);
    const forward = dt >= 0 && dt < CHAIN_STEP_S;
    const gain = forward ? .78 + .22 * flash : .54 * echo;
    const front = points[1]! + (points[last + 1]! - points[1]!) * (forward ? dt / CHAIN_STEP_S : echo);
    const power = lit * (.7 + .3 * energy);
    const center = (points[1]! + points[last + 1]!) / 2;
    f.glow(18, center, 71 + 28 * energy, 106, power * (.42 + .43 * energy), 1);

    // The delayed return stroke takes a different path between the same
    // bends. Keep its brief flash local, even under automatic fire.
    let rootX = 0, rootY = 0, tipX = 0, tipY = 0;
    for (let pass = echo > 0 ? 1 : 0; pass >= 0; pass--) {
      ctx.beginPath();
      let px = points[0]!, py = points[1]!;
      ctx.moveTo(px, py);
      let n = 0;
      wire[n++] = px;
      wire[n++] = py;
      for (let j = 2; j <= last; j += 2) {
        const phase = seed + j * 7.1;
        const drift = 5 * Math.sin(t * 3.7 + phase) + 3 * Math.sin(t * 11 + j);
        const kick = 8 * surge * Math.sin(phase * 4) + pass * (19 + 13 * Math.cos(phase));
        const x = points[j]! + (j === last ? 0 : drift + kick);
        const y = points[j + 1]! + (j === last ? 0 : (4 + 9 * pass) * Math.cos(phase + t * 5));
        // Unequal steps leave stretches of clean line between small fractures.
        if (Math.abs(y - py) + Math.abs(x - px) > 28) {
          const v = .44 + .19 * Math.sin(phase);
          const noise = (3 + energy * 5) * Math.sin(t * 17 + phase * 5);
          const mx = px + (x - px) * v + noise, my = py + (y - py) * v - .56 * noise;
          wire[n++] = mx;
          wire[n++] = my;
          wire[n++] = mx + (x - px) * .14 - noise * .72;
          wire[n++] = my + (y - py) * .12;
        }
        wire[n++] = x;
        wire[n++] = y;
        px = x;
        py = y;
        if (j === 4) { rootX = x; rootY = y; }
        if (j === last - 4) { tipX = x; tipY = y; }
      }
      for (let j = 2; j < n; j += 2) ctx.lineTo(wire[j]!, wire[j + 1]!);
      const light = f.alpha * power;
      ctx.lineJoin = "round";
      ctx.lineCap = "butt";
      if (pass) {
        stroke(ctx, "#5823ff", 8, light * echo * .58);
        stroke(ctx, "#82beff", 3.6, light * echo);
        stroke(ctx, "white", 1.85, light * echo);
      } else {
        f.glow(rootX, rootY, 23 + 39 * energy, 34 + 31 * energy, power * (.38 + .6 * energy));
        f.glow(tipX, tipY, 36, 53, power * (.28 + .56 * energy));
        stroke(ctx, "#3715dd", 20 + 16 * energy, light * .15);
        stroke(ctx, "#321aff", 12 + 11 * energy, light * .28);
        stroke(ctx, "#203aff", 6 + 6 * energy, light * .66);
        stroke(ctx, "#56baff", 3 + 2.5 * energy, light * .86);
        ctx.lineJoin = "miter";
        ctx.lineCap = "round";
        core(ctx, f, n, energy, front, gain * lit, light);
      }
    }
    const life = clamp01(1.28 * Math.sin(t * (5 + i) + seed * 2.6));
    const direction = i % 3 === 0 ? 1 : -1;
    const branch = Math.max(life, surge);
    fork(ctx, rootX, rootY, t * 9 + seed, 23 + 24 * branch + 13 * energy,
      direction * (21 + 32 * branch), f.alpha * power * branch);
    const spark = Math.max(1 - life, echo);
    fork(ctx, tipX, tipY, t * 13 + seed, 12 + 22 * spark + 16 * surge,
      -direction * (18 + 13 * breath), f.alpha * power * spark * (.52 + .43 * energy));
  }
}

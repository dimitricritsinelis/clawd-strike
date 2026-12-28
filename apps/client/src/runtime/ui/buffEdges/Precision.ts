import { clamp01 } from "../../utils/math";
import type { EdgeFrame } from "./EdgeFrame";

type Context = CanvasRenderingContext2D;

function stroke(ctx: Context, color: string, width: number, alpha: number): void {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.globalAlpha = alpha;
  ctx.stroke();
}

function fill(ctx: Context, color: string, alpha: number): void {
  ctx.fillStyle = color;
  ctx.globalAlpha = alpha;
  ctx.fill();
}

// Short flecks and long vanes follow the same rays as the wide motion layer.
// Travel is integrated through acceleration, kill bursts and coast in EdgeFrame.
export function drawSpeed(ctx: Context, f: EdgeFrame): void {
  const { glow, right, rush, enter, exit } = f;
  const speed = f.reduced ? 0 : f.speed;
  const strafe = speed * f.strafe * (right ? -1 : 1);
  const kick = f.reduced ? 0 : Math.max(1 - enter, rush ? clamp01(1 - f.killAge * 2.8) : 0);
  const drive = .53 * speed + .29 * Number(rush) + .18 * kick;
  const travel = f.travel + f.time * .16 + .39 * enter + .54 * exit;
  const light = clamp01(.61 + .32 * drive + .17 * strafe) * enter;
  glow(4, 430, 111, 391, .82 * enter, 0);
  glow(1, 430, 81, 374, light * .74, 1);
  for (let i = 0; i < 48; i++) {
    const seed = (i * .618034 + (right ? .17 : .67)) % 1;
    const phase = (seed + travel * (.76 + .42 * ((i * .4142) % 1))) % 1;
    const vane = i % 3 === 0;
    const reach = vane ? 145 : 120;
    const x = 108 - reach * (.48 + .52 * phase) * phase - strafe * 10;
    const lane = (i * .271 + (right ? .31 : .53)) % 1;
    const rim = right ? 164 + lane * 510 : 109 + lane * 657;
    const slope = (450 - rim) / (590 + 155 * strafe);
    const y = rim + slope * x;
    const length = (vane ? 39 + 57 * drive : 5 + 25 * drive) * (.64 + .51 * seed + .18 * strafe);
    const width = (vane ? 1.8 + drive * 1.7 : .9 + drive * .65) * (.5 + phase);
    const power = light * clamp01(phase * 5) * clamp01((1 - phase) * 5);
    const tail = y + slope * length;
    if (vane) {
      ctx.beginPath();
      ctx.moveTo(x - 5, y - 2 * width);
      ctx.lineTo(x + length + 21, tail + 21 * slope);
      ctx.lineTo(x - 5, y + 2 * width);
      fill(ctx, "#00e6c2", f.alpha * .27 * power);
      glow(x, y, 28, 16, .76 * power, 1);
    }
    ctx.beginPath();
    ctx.moveTo(x - width * 1.6, y - slope * width * 1.6);
    ctx.lineTo(x, y - width);
    ctx.lineTo(x + length, tail);
    ctx.lineTo(x, y + width);
    fill(ctx, vane ? "#38ffe2" : "#9afffb", f.alpha * power);
    if (vane || i % 5 === 0) {
      ctx.beginPath();
      ctx.moveTo(x, y - width * .55);
      ctx.lineTo(x + length * .72, y + slope * length * .72);
      ctx.lineTo(x, y + width * .55);
      fill(ctx, "#eeffff", f.alpha * power);
      glow(x, y, 9, 7, power, 3);
    }
  }
}

const RADIUS = 625;

// A brushed rim, inset dial and engraved index marks share an offscreen pivot.
export function drawTime(ctx: Context, f: EdgeFrame): void {
  const { alpha, time, glow, exit } = f;
  const pivot = 646 - 38 * (1 - f.enter) ** 2 - 41 * exit;
  const sweep = .09 * (1 - f.enter) + .18 * exit * exit;
  const start = f.right ? -.35 : -.53;
  const end = f.right ? .46 : .56;
  glow(8, 444, 105, 384, .67, 0);
  glow(11, 444, 61, 342, .36, 1);
  ctx.lineCap = "butt";
  ctx.beginPath();
  ctx.arc(pivot, 450, RADIUS, Math.PI + start, Math.PI + end);
  stroke(ctx, "#375f76", 32, alpha * .48);
  stroke(ctx, "#ccfaff", 29, alpha * .58);
  stroke(ctx, "#1a415a", 25, alpha * .94);
  stroke(ctx, "#5792aa", 18, alpha * .41);
  for (let i = -6; i <= 6; i++) {
    const a = i * .09 + sweep;
    if (a < start || a > end) continue;
    const light = .5 + .5 * Math.cos(i - time * .67);
    ctx.beginPath();
    ctx.arc(pivot, 450, RADIUS + 12, Math.PI + a - .043, Math.PI + a + .043);
    stroke(ctx, "#6ce6ff", 5, alpha * (.31 + .27 * light));
    stroke(ctx, "#f0ffff", 1.8, alpha * (.58 + .42 * light));
    ctx.beginPath();
    ctx.arc(pivot, 450, RADIUS - 18, Math.PI + a - .033, Math.PI + a + .033);
    stroke(ctx, "#b6f7ff", 1.3, alpha * (.53 + .29 * light));
  }
  for (let major = 0; major <= 1; major++) {
    ctx.beginPath();
    for (let i = -40; i <= 32; i++) {
      const a = i * .018 + sweep;
      if (a < start || a > end || Number(i % 5 === 0) !== major) continue;
      const x = Math.cos(a), y = Math.sin(a);
      const r = RADIUS - (major ? 8 : -1);
      ctx.moveTo(pivot - x * (RADIUS + 8), 450 - y * (RADIUS + 8));
      ctx.lineTo(pivot - x * r, 450 - y * r);
    }
    stroke(ctx, "#0d2d41", major ? 5 : 2.8, alpha * .81);
    stroke(ctx, "#e5ffff", major ? 2.7 : 1.4, alpha * (major ? 1 : .74));
  }

  // The second hand hesitates between ticks, then seats with a tiny recoil.
  const tick = time * 1.15;
  const phase = tick % 1;
  const step = Math.floor(tick) + clamp01(phase * 7) + .17 * Math.sin(phase * 19) * clamp01(1 - phase * 3);
  for (let i = 0; i < 2; i++) {
    const a = (i ? .12 + time * .005 : -.245 + step * .018) + sweep;
    const x = pivot - Math.cos(a) * (RADIUS + 8), y = 450 - Math.sin(a) * (RADIUS + 8);
    const length = i ? 70 : 108;
    const shoulder = i ? 17 : 25;
    const w = i ? 8 : 4;
    glow(x + 16, y, 40, 21, .78);
    ctx.save();
    ctx.transform(1, Math.tan(a), 0, 1, x, y);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(shoulder, -w);
    if (i) ctx.lineTo(36, -2);
    ctx.lineTo(length, -1);
    ctx.lineTo(length, 1);
    if (i) ctx.lineTo(36, 2);
    ctx.lineTo(shoulder, w);
    ctx.closePath();
    fill(ctx, i ? "#195776" : "#1784ac", alpha * .91);
    stroke(ctx, "#dcffff", 1.5, alpha);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(shoulder, -w);
    if (i) ctx.lineTo(36, -2);
    ctx.lineTo(length, 0);
    fill(ctx, "#edffff", alpha);
    if (i) {
      // The slow hand has a bevelled lozenge with a dark recess.
      ctx.beginPath();
      ctx.moveTo(8, 0);
      ctx.lineTo(17, -3.8);
      ctx.lineTo(29, 0);
      ctx.lineTo(17, 3.8);
      ctx.closePath();
      fill(ctx, "#082c42", alpha);
      stroke(ctx, "#97eeff", 1.2, alpha);
    }
    ctx.restore();
    glow(x, y, 12, 9, .94, 3);
  }

  // A near pass sends a narrow wake out from eye level. Only the shards
  // reached by the front tumble. When time resumes they fall away together.
  const pass = f.reduced ? Infinity : f.passAge;
  const release = exit * exit;
  for (let i = 0; i < 10; i++) {
    const phase = i * 2.41 + Number(f.right);
    const seed = .5 + .5 * Math.cos(phase);
    const base = (f.right ? 215 + i * 43 : 172 + i * 57) + 11 * Math.sin(phase + time * .31);
    const age = pass - Math.abs(base - 450) / 685;
    const wake = age > 0 && age < .33 ? Math.sin(age * 19) * (1 - age / .33) : 0;
    const gleam = clamp01(1 - Math.abs(age - .085) / .085);
    const x = 42 + seed * 36 + 5 * Math.cos(phase + time * .43) - 22 * wake - 58 * release;
    const y = base + Math.sign(base - 450) * 16 * wake + release * (86 + 94 * seed);
    const r = 4.1 + 3 * ((i * .63) % 1);
    const dx = r * Math.sin(phase + time * .36 + wake * 1.6 + 4 * release);
    const light = clamp01(.72 + .18 * Math.cos(phase + time * .73) + .58 * gleam);
    glow(x, y, 3.6 * r, 4.8 * r, light * .7 + .48 * Math.abs(wake));
    ctx.beginPath();
    ctx.moveTo(x + dx, y - 2.3 * r);
    ctx.lineTo(x - r, y);
    ctx.lineTo(x - dx, y + 1.6 * r);
    ctx.lineTo(x + r, y - r * .5);
    ctx.closePath();
    fill(ctx, "#348ab2", alpha * .86);
    stroke(ctx, "#ccfbff", 1.1 + 1.4 * gleam, alpha * light);
    ctx.beginPath();
    ctx.moveTo(x + dx, y - 2.3 * r);
    ctx.lineTo(x - r, y);
    ctx.lineTo(x + r * .25, y - r * .32);
    fill(ctx, "#f4ffff", alpha * light);
    ctx.beginPath();
    ctx.moveTo(x + r * .25, y - r * .32);
    ctx.lineTo(x - dx, y + 1.6 * r);
    ctx.lineTo(x - r, y);
    fill(ctx, "#b2faff", alpha * (.57 + .43 * gleam));
    if (gleam > 0) glow(x, y - r * .32, 3.4 * r, 4.7 * r, gleam, 3);
    glow(x - r, y, r * 1.4, r * 1.4, light, 3);
  }
}

// The two halves close on the same horizontal line as the sight. Keep the
// scan cursor separate so target acquisition reads even when the gun is idle.
export function drawAim(ctx: Context, f: EdgeFrame): void {
  const { alpha, time, glow, locked } = f;
  const transition = f.reduced ? 0 : clamp01(1 - f.lockAge / (locked ? .14 : .24));
  // A head lock may last a single tick. Keep its confirmation visible
  // through the release without indicating a lock on an ordinary shot.
  const shot = f.reduced ? 0 : clamp01(1 - f.shotAge * 6);
  const snap = Math.max(shot, locked ? 1 - transition ** 3 : transition ** 2);
  const open = (1 - f.enter) ** 2 + f.exit ** 2;
  const x = 15 - 22 * open + 6 * snap;
  const scan = 450 + 79 * Math.sin(time * 2.8) * (1 - snap);
  glow(x, 435, 87, 338, .59, 0);
  glow(x, scan, 53, 75, .37 + .32 * snap, 1);
  ctx.lineCap = "butt";
  ctx.lineJoin = "miter";
  for (let sign = -1; sign <= 1; sign += 2) {
    const y = 450 + sign * (202 - 39 * snap + 83 * open);
    const jaw = 450 + sign * (98 - 88 * snap + 8 * shot + 61 * open);
    // Chamfered glass bezel, stepped inner lip and three segmented status lamps.
    ctx.beginPath();
    ctx.moveTo(-1, y - 22 * sign);
    ctx.lineTo(x + 18, y + 4 * sign);
    ctx.lineTo(x + 69, y + 4 * sign);
    ctx.lineTo(x + 22, y - 8 * sign);
    ctx.lineTo(x + 6, y - 25 * sign);
    ctx.lineTo(x + 6, jaw + sign * 13);
    ctx.lineTo(-1, jaw);
    fill(ctx, "#15371c", .51 * alpha);
    ctx.beginPath();
    ctx.moveTo(x + 2, y - 21 * sign);
    ctx.lineTo(x + 21, y - 2 * sign);
    ctx.lineTo(x + 61, y - 2 * sign);
    ctx.lineTo(x + 23, y - 8 * sign);
    fill(ctx, "#b3ff3a", .48 * alpha);
    ctx.beginPath();
    ctx.moveTo(x - 4, jaw + sign * 29);
    ctx.lineTo(x - 4, y - sign * 28);
    ctx.lineTo(x + 5, y - sign * 38);
    ctx.lineTo(x + 5, jaw + sign * 41);
    fill(ctx, "#91fb59", .23 * alpha);
    ctx.beginPath();
    ctx.moveTo(x, jaw + 21 * sign);
    ctx.lineTo(x, y - 20 * sign);
    ctx.lineTo(x + 20, y);
    ctx.lineTo(x + 69, y);
    stroke(ctx, "#a1ff26", 7, alpha * .21);
    stroke(ctx, "#e4ffa9", 1.6, alpha * .94);
    glow(x + 19, y, 27, 9, .31 + .22 * snap);
    ctx.beginPath();
    ctx.moveTo(x + 9, y - 47 * sign);
    ctx.lineTo(x + 9, y - 27 * sign);
    ctx.lineTo(x + 26, y - 10 * sign);
    ctx.lineTo(x + 40, y - 10 * sign);
    stroke(ctx, "#c1ff50", 2.5, alpha * .78);
    for (let i = 0; i < 3; i++) {
      const py = y - (34 + i * 12) * sign;
      ctx.beginPath();
      ctx.moveTo(x - 8, py);
      ctx.lineTo(x - 8, py - 8 * sign);
      stroke(ctx, "#dbff86", 4, alpha * (i === 0 ? .89 : .32 + .62 * snap));
    }
    ctx.beginPath();
    ctx.moveTo(x - 9, jaw + sign * 32);
    ctx.lineTo(x - 9, jaw + sign * 10);
    ctx.lineTo(x + 1, jaw);
    ctx.lineTo(x + 25, jaw);
    ctx.lineTo(x + 19, jaw + sign * 5);
    ctx.lineTo(x + 4, jaw + sign * 5);
    fill(ctx, "#beff48", alpha * (.7 + .3 * snap));
    ctx.beginPath();
    ctx.moveTo(x - 8, jaw + sign * 10);
    ctx.lineTo(x + 2, jaw);
    ctx.lineTo(x + 25, jaw);
    stroke(ctx, "#f2ffdc", 1.5, alpha * (.59 + .41 * snap));
    glow(x, jaw, 24, 20, .54 + .35 * snap);
    if (shot > 0) {
      ctx.beginPath();
      ctx.moveTo(x + 11, jaw + sign * 4);
      ctx.lineTo(x + 72 - shot * 31, jaw + sign * 4);
      stroke(ctx, "#f6ffda", 2.4, alpha * shot);
    }
  }
  if (snap < 1) {
    ctx.beginPath();
    for (let i = -6; i <= 6; i++) {
      ctx.moveTo(x - 9, 450 + i * 13);
      ctx.lineTo(x - (i % 3 ? 5 : 1), 450 + i * 13);
    }
    stroke(ctx, "#bfff62", 1.4, alpha * .61 * (1 - snap));
  }
  ctx.beginPath();
  ctx.moveTo(x + 5, scan - 7);
  ctx.lineTo(x + 13, scan);
  ctx.lineTo(x + 5, scan + 7);
  if (locked || shot > 0) {
    ctx.lineTo(x - 3, scan);
    ctx.closePath();
    fill(ctx, "#ddff7b", alpha * (locked ? .94 : shot));
    glow(x + 5, scan, 27 + 27 * shot, 10, .54 + shot * .42, 3);
  }
  stroke(ctx, "#e7ffad", 2.1, alpha * .96);
  ctx.beginPath();
  ctx.moveTo(x + 19, scan);
  ctx.lineTo(x + 33 + 21 * snap, scan);
  stroke(ctx, "#bdff70", 1.4, alpha * .76);
}

// The face and the cut edge share a shallow tilt. Keeping the hit in the
// face's own coordinates holds the molten lip precisely on the flight line.
function drawSliver(ctx: Context, alpha: number, hot: number, scar: number): void {
  ctx.beginPath();
  ctx.moveTo(-45, -12);
  ctx.lineTo(35, -12);
  ctx.lineTo(45, 11);
  ctx.lineTo(-35, 11);
  ctx.closePath();
  fill(ctx, "#110f15", .83 * alpha);
  stroke(ctx, "#ff994d", 2.6, alpha);
  ctx.beginPath();
  ctx.moveTo(-44, -11);
  ctx.lineTo(2, -11);
  ctx.lineTo(-27, 10);
  ctx.lineTo(-35, 10);
  fill(ctx, "#e68d59", .34 * alpha);
  ctx.beginPath();
  ctx.moveTo(19, -11);
  ctx.lineTo(31, -11);
  ctx.lineTo(2, 10);
  ctx.lineTo(-3, 10);
  fill(ctx, "#ffedd6", .26 * alpha);
  ctx.beginPath();
  ctx.moveTo(-35, 11);
  ctx.lineTo(-45, -12);
  ctx.moveTo(35, -12);
  ctx.lineTo(45, 11);
  stroke(ctx, "#fa762e", 4, alpha);
  stroke(ctx, "#ffe1a7", 1.8, alpha);
  ctx.beginPath();
  ctx.moveTo(-35, 11);
  ctx.lineTo(45, 11);
  ctx.lineTo(42, 16);
  ctx.lineTo(-37, 16);
  fill(ctx, "#993308", .91 * alpha);
  ctx.beginPath();
  ctx.moveTo(-36, 13);
  ctx.lineTo(43, 13);
  stroke(ctx, "#ff833c", 3.3, alpha);
  ctx.beginPath();
  ctx.moveTo(-35, 11);
  ctx.lineTo(44, 11);
  stroke(ctx, "#ffe3c8", 1.4, alpha);

  if (scar <= 0) return;
  ctx.beginPath();
  ctx.ellipse(0, 0, 11, 7, 0, 0, 2 * Math.PI);
  stroke(ctx, "#360e07", 6, alpha * scar);
  stroke(ctx, "#ff500b", 5, alpha * (scar * .31 + hot * .69));
  stroke(ctx, "#fff1ac", 2.4, alpha * hot);
  fill(ctx, "#0e0909", alpha * scar);
  ctx.beginPath();
  ctx.ellipse(0, 0, 8.5, 5, 0, Math.PI, 2 * Math.PI);
  stroke(ctx, "#ff9845", 1.6, alpha * scar);
}

const FLIGHT_S = .17;

// One continuous tracer behind a faceted copper dart. Positive local y is
// behind the point, so the point, body and entire tracer share a single axis.
function drawDart(ctx: Context, alpha: number, trail: number): void {
  if (trail > 0) {
    ctx.beginPath();
    ctx.moveTo(-6, 40);
    ctx.lineTo(0, trail + 85);
    ctx.lineTo(6, 40);
    fill(ctx, "#ff5b13", .56 * alpha);
    ctx.beginPath();
    ctx.moveTo(-2, 46);
    ctx.lineTo(0, trail + 77);
    ctx.lineTo(2, 46);
    fill(ctx, "#fff2b2", .92 * alpha);
  }
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(10, 54);
  ctx.lineTo(7, 81);
  ctx.lineTo(0, 88);
  ctx.lineTo(-7, 81);
  ctx.lineTo(-10, 54);
  ctx.closePath();
  fill(ctx, "#bc390c", alpha);
  stroke(ctx, "#ff994b", 2, alpha);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(-10, 54);
  ctx.lineTo(-7, 81);
  ctx.lineTo(0, 72);
  fill(ctx, "#ffc278", alpha);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(5, 54);
  ctx.lineTo(0, 78);
  ctx.lineTo(-6, 54);
  fill(ctx, "#fff9e2", alpha);
  ctx.beginPath();
  ctx.moveTo(-7, 78);
  ctx.lineTo(0, 84);
  ctx.lineTo(7, 78);
  stroke(ctx, "#ffe5b2", 2, alpha);
}

export function drawRail(ctx: Context, f: EdgeFrame): void {
  const { alpha, glow, rounds, right } = f;
  const count = f.reduced ? 0 : rounds.length;
  const start = right ? 514 : 586;
  const length = start - (right ? 192 : 139);
  const x = 32 - 49 * ((1 - f.enter) ** 2 + f.exit ** 2);
  const slope = 34 / length;
  glow(x, 431, 95, 375, .71, 0);
  glow(x, 431, 65, 363, .27 + .12 * f.pulse, 1);

  // The first four panes are always visible. Extend the vanishing line
  // for larger groups, without ever shifting the preceding hit locations.
  let panes = 4;
  for (let i = 0; i < count; i++) panes = Math.max(panes, rounds[i]!.hits);
  for (let i = panes - 1; i >= 0; i--) {
    const depth = .15 + 1.15 * i / (i + 4);
    const scale = 1.1 - .74 * depth;
    const px = x + 34 * depth, py = start - length * depth;
    let elapsed = Infinity;
    let visible = i < 4 ? 1 : 0;
    // Automatic fire can revisit a pane before it cools. Keep its previous
    // hole until a new hit reaches it. A miss never punches or clears one.
    for (let j = count - 1; j >= 0; j--) {
      const round = rounds[j]!;
      if (round.hits <= i) continue;
      visible = Math.max(visible, clamp01((.54 - round.age) / .1));
      if (round.age >= FLIGHT_S * depth) {
        elapsed = round.age - FLIGHT_S * depth;
        break;
      }
    }
    const scar = clamp01((.54 - FLIGHT_S * depth - elapsed) / .11);
    const hot = clamp01(1 - elapsed / .2);
    glow(px, py, 59 * scale, 29 * scale, .29 * visible + .63 * hot, 1);
    ctx.save();
    ctx.transform(scale, -.25 * scale, 0, scale, px, py);
    drawSliver(ctx, alpha * visible, hot, scar);
    ctx.restore();
    if (hot > 0) {
      glow(px, py, 54 * scale, 12 * scale, hot * hot, 3);
      glow(px, py, 16 * scale, 46 * scale, hot * hot);
    }
  }

  // Process the oldest shot first. Only darts still crossing the strip
  // need geometry. Older shots contribute cooling scars alone.
  for (let i = 0; i <= count; i++) {
    const ready = i === count;
    const depth = ready ? 0 : rounds[i]!.age / FLIGHT_S;
    const strength = ready ? (count ? clamp01((rounds[count - 1]!.age - FLIGHT_S) / .1) : 1)
      : clamp01((1.28 - depth) / .37);
    if (strength <= 0) continue;
    const px = x + 34 * depth, py = start - length * depth;
    const scale = 1 - .44 * depth;
    const power = ready ? strength * (.62 + .38 * f.pulse) : strength;
    glow(px - 3, py + 48 * scale, 41 * scale, 111 * scale, power, 1);
    glow(px - 3, py + 34 * scale, 21 * scale, 76 * scale, power, 3);
    ctx.save();
    ctx.transform(scale, 0, -slope * scale, scale, px, py);
    drawDart(ctx, alpha * strength, Math.min(214, length * depth) / scale);
    ctx.restore();
    glow(px, py, 25, 9, power, 3);
  }
}

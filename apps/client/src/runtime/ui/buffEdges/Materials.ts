import { clamp01 } from "../../utils/math";
import type { EdgeFrame } from "./EdgeFrame";

type Context = CanvasRenderingContext2D;
type Tile = readonly [number, number, number, number];

const PLATE = [0, 0, 64, 120] as const;
const SEAM = [66, 0, 64, 120] as const;
const DENT = [132, 0, 42, 64] as const;
const DROP = [178, 0, 16, 28] as const;
const VEINS = [0, 124, 112, 268] as const;
const RESERVE = [114, 124, 112, 268] as const;
const CLAW = [230, 0, 108, 128] as const;
const BURN = [340, 0, 108, 128] as const;
const ROCK = [230, 132, 80, 260] as const;
const MAGMA = [312, 132, 80, 260] as const;
const FLAME = [394, 132, 54, 180] as const;
const SPLINTER = [198, 0, 22, 26] as const;
const CINDER = [198, 28, 16, 18] as const;
const CROWN = [450, 0, 64, 120] as const;
const HEEL = [516, 0, 64, 120] as const;
const CRUST = [450, 132, 80, 260] as const;
const PULSE = [532, 124, 112, 268] as const;
let sheet: HTMLCanvasElement | undefined;

// Bake the engraved surfaces and their independently lit inlays once.
// The gutters keep adjacent tiles out of bilinear samples on small displays.
export function prepareMaterials(): void {
  if (sheet || typeof Path2D === "undefined") return;
  const canvas = document.createElement("canvas");
  canvas.width = 644;
  canvas.height = 392;
  const c = canvas.getContext("2d", { willReadFrequently: true });
  if (!c) return;
  c.lineCap = c.lineJoin = "round";
  const paint = ([x, y, w, h]: Tile, draw: () => void) => {
    c.save();
    c.translate(x, y);
    c.beginPath();
    c.rect(0, 0, w, h);
    c.clip();
    draw();
    c.restore();
  };
  const fill = (path: string, color: string | CanvasGradient) => {
    c.fillStyle = color;
    c.fill(new Path2D(path));
  };
  const line = (path: string, color: string, width: number) => {
    c.strokeStyle = color;
    c.lineWidth = width;
    c.stroke(new Path2D(path));
  };
  const ramp = (x: number, y: number, ...stops: string[]) => {
    const gradient = c.createLinearGradient(0, 0, x, y);
    stops.forEach((color, i) => gradient.addColorStop(i / (stops.length - 1), color));
    return gradient;
  };

  const lip = "M-4 22L22 35L36 60V89L23 103L-4 89Z";
  const seam = "M-3 13L27 28L45 57V86L42 89";
  paint(PLATE, () => {
    fill("M-3 0L34 18L55 53V90L28 118L-3 100Z", "#071518");
    fill("M-2 2L33 20L53 53L36 60L22 35L-2 22Z", ramp(38, 32, "#3f6160", "#f0fffa", "#6b8889", "#aec5c4", "#2b464c"));
    fill("M36 60L53 53V89L36 104Z", ramp(0, 100, "#14252a", "#14252a", "#def3ed", "#385359", "#101923", "#678783"));
    fill("M0 84L36 88L52 89L27 115L0 99Z", ramp(36, 5, "#18222c", "#4e6e72", "#09131c", "#7da597"));
    line(lip, "#061218", 5);
    fill(lip, ramp(15, 100, "#0a1921", "#304854", "#637878", "#24343d", "#0e1e23", "#091719"));
    c.save();
    c.clip(new Path2D(lip));
    for (let i = 0; i < 96; i++) {
      const x = i * 17 % 47 - 14;
      const y = 19 + i * 39 % 83;
      c.fillStyle = i % 3 ? "#03152954" : "#ddfffb61";
      c.fillRect(x, y, 4 + i % 24, .65);
    }
    c.restore();
    line("M0 22L22 35L36 60L52 53M36 60V89L23 103M50 90L29 112", "#e3fffac7", 1.6);
    line("M0 5L30 21L46 47M51 62V83M40 84V64", "#eefffcba", 1.2);
    line(seam, "#041311", 9);
    line(seam, "#136a4d", 4.5);
    // Inset vent, machined slots, stud and fine wear on the flat face.
    fill("M0 32L19 42L29 59L0 44Z", "#0b191b");
    line("M0 45L29 60M3 52L17 59M3 58L14 64M3 64L10 68", "#92cdb565", 1.5);
    line("M3 50L17 57M3 56L14 62M3 62L10 66", "#0b181b", 2.2);
    fill("M19 73L24 70L30 73V79L24 82L19 79Z", "#05181a");
    fill("M20 73L24 71L28 73L26 75H22Z", "#7b9c97");
    line("M6 31L18 46M2 32L6 36M33 65L30 66M7 75L20 70M22 49L25 48M4 84L17 81M14 83L33 78M33 24L29 32", "#dffdfb98", .85);
  });
  paint(SEAM, () => {
    line(seam, "#00ff7666", 14);
    line(seam, "#00ee7d", 5);
    line("M-3 13L27 28L40 49M45 61V74", "#e2ffed", 2);
    line("M3 40L18 48M48 58V63M7 94L23 102L33 92", "#8bffbf", 1.8);
  });
  paint(DENT, () => {
    const split = "M0 4L16 22L13 26L26 34L17 38L10 55M17 38L29 43L36 58M25 34L32 20L42 15";
    line(split, "#dcfff0b8", 4);
    c.translate(0, -1);
    line(split, "#020a11", 2.8);
    fill("M7 29L20 31L29 25L25 40L18 46L10 38Z", "#02080b");
    fill("M10 38L18 42L25 38L18 47Z", "#c2d6ce");
  });
  // Cut the same plate along the impact scar, leaving exposed metal on both halves.
  const tear = "M-1 46L14 61L21 57L33 74L42 66L49 70L56 59";
  for (const tile of [CROWN, HEEL]) {
    paint(tile, () => {
      c.clip(new Path2D(tear + (tile === CROWN ? "V0H-1Z" : "V120H-1Z")));
      c.drawImage(canvas, ...PLATE, 0, 0, 64, 120);
      c.drawImage(canvas, ...SEAM, 0, 0, 64, 120);
      line(tear, "#040f17", 10);
      line(tear, "#b0d4d6", 6);
      line(tear, "#a5ffbd", 2);
    });
  }
  paint(SPLINTER, () => {
    fill("M1 2L21 8L15 18L5 25Z", "#132328");
    fill("M1 2L21 8L16 12L5 8Z", "#cffcf3");
    fill("M5 8L16 12L5 25Z", "#557d7e");
    line("M4 11L14 15", "#1eff88", 3);
  });

  // A tapered artery, with long branches on alternating sides of its bends.
  const artery = "M-8 268C2 212 30 211 20 175S4 137 29 104S40 61 33 46S37 13 55 0";
  const fork = "M12 216C39 182 55 209 66 170C70 155 95 154 100 132M21 182C14 149 46 164 51 131S68 110 74 79C80 58 87 71 96 31M13 135C20 108 4 102 10 77S10 46 1 32M34 96C57 71 66 91 78 54";
  const tips = "M46 145Q56 132 65 136T89 116M67 168Q73 151 66 141M30 201Q48 197 53 175M9 84Q13 71 24 63L28 47M34 32Q35 23 28 11M22 115Q39 90 57 98M74 79Q69 61 80 37M4 239Q23 221 32 225T60 213";
  paint(VEINS, () => {
    line(artery, "#68032637", 21);
    line(artery, "#550024ad", 13);
    line(fork, "#72002870", 7);
    line(tips, "#7e082cbd", 2.7);
    line(tips, "#ff689b", 1.1);
    line(fork, "#9d0036", 4);
    line(fork, "#ff3471", 2.1);
    line(fork, "#ffc2cc", 1);
    fill("M-8 268C-7 212 25 207 15 177S-1 134 26 102S38 62 31 46S37 13 55 0C40 14 29 26 35 46S48 82 32 106S15 136 25 174S8 214 4 268Z",
      ramp(0, 266, "#ed2266", "#ab0037", "#ff427b", "#b40039", "#ff5387", "#a20032"));
    c.translate(2, 0);
    line(artery, "#730029b0", 4);
    c.translate(-2, 0);
    line(artery, "#fe3168", 3.2);
    line(artery, "#ff9aae", 1.4);
    line("M21 181Q25 194 16 209M16 127Q11 137 17 148M38 90Q43 81 42 74M33 47L31 39", "#ffe6dc", 1.8);
    c.globalCompositeOperation = "destination-in";
    c.fillStyle = ramp(96, 0, "black", "black", "black", "#000c", "#0000");
    c.fillRect(0, 0, 112, 268);
    c.fillStyle = ramp(0, 268, "#0000", "black", "black", "black", "black", "black", "#0000");
    c.fillRect(0, 0, 112, 268);
  });
  paint(PULSE, () => {
    line(artery, "#ff004980", 20);
    line(artery, "#ff3472", 11);
    line(artery, "#fff4ec", 5.5);
    line(fork, "#ff336e", 6);
    line(fork, "#fffafa", 2.5);
    line(tips, "#ffcfda", 1.6);
  });
  paint(RESERVE, () => {
    const twigs = "M11 218Q38 206 55 216T93 195M56 217Q73 219 76 232T102 254M58 194Q70 175 85 179T110 157M50 135Q55 118 76 119T110 92M76 119Q89 113 87 99L99 75M33 47Q28 27 52 25T83 4M52 25Q63 26 61 45T57 62M20 177Q22 150 8 152T0 134";
    line(twigs, "#950039cc", 4);
    line(twigs, "#ff5688", 2);
    line(twigs, "#ffe5ea", .85);
  });
  paint(DROP, () => {
    fill("M8 1C9 9 15 12 15 19C15 29 1 29 1 19C1 13 7 10 8 1Z", ramp(12, 3, "#610027", "#ff427d", "#97052b", "#480222"));
    line("M4 18Q4 16 7 12M7 24Q11 25 13 21", "#ffcbd1", 1.5);
  });

  const cut = "M-7 98L23 73L18 84L52 41L48 54L81 21L76 31L104 3Q76 48 41 80L50 76L14 108L16 102L-7 127Z";
  const spine = "M-5 103Q48 69 104 3Q70 49 42 70L46 63L11 100L13 94L-6 112Z";
  paint(CLAW, () => {
    c.translate(-2, 5);
    line(cut, "#b3050f69", 7);
    line(cut, "#380114", 3.5);
    fill(cut, ramp(79, 78, "#ff5638", "#cd0e18", "#550016", "#200010"));
    fill(spine, "#ff3c2f");
    line("M1 104L34 80L28 89M40 75L87 25M5 116L16 102", "#ff8976", 1.5);
    fill("M-2 92L22 63L11 81ZM45 44L65 21L55 37ZM47 87L67 65L60 77Z", "#ca1b11");
  });
  paint(BURN, () => {
    c.translate(-2, 5);
    fill(cut, "#c6080a");
    line(spine, "#ff5a17", 5);
    fill(spine, "#fff2c3");
    line("M9 104L38 79M47 60L74 33M78 30L100 8", "#ffcd78", 1.8);
  });
  paint(FLAME, () => {
    fill("M-4 180V61Q7 72 6 96C30 61 1 52 36 3C14 59 45 47 28 101Q46 90 51 56C57 121 13 124 22 145Q35 138 38 123C41 146 20 158 -4 180Z",
      ramp(0, 167, "#ff1c0000", "#ff2b0bdb", "#ff4a07", "#e20c01", "#a3020b00"));
    fill("M-3 169V97L4 115C8 89 29 95 23 54C38 106 6 98 16 128L28 113C25 130 8 134 10 149Z",
      ramp(0, 160, "#ff340100", "#ff510b", "#ffaf48", "#fa220000"));
    fill("M-4 136Q-1 119 16 102Q7 117 12 124ZM39 100L48 83Q46 97 39 100Z", "#ffdb84d9");
  });

  const fault = "M-3 33L18 56L12 67L24 86L20 98L32 119L18 133L16 151L6 168L11 179L6 196L19 213L14 229L-3 244";
  const cracks = "M18 56L29 53L31 41M12 67L3 76L6 89L-3 95M20 98L41 85L47 90L56 84M32 119L40 141L46 144M18 133L8 129L-3 111M16 151L23 170L34 181M6 196L20 189L31 197L37 189M19 213L33 211L41 221M14 229L24 237";
  paint(ROCK, () => {
    const basalt = "M-3 0L13 24L8 37L27 34L39 50L34 59L48 67L46 74L60 84L53 107L46 110L41 121L50 136L45 143L48 156L28 168L40 184L36 192L49 211L42 222L34 224L24 251L13 244L5 258L-3 250Z";
    line(basalt, "#0d090b", 4);
    fill(basalt, ramp(31, 23, "#4a2e1e", "#18171a", "#312624", "#261b1b", "#100d12"));
    fill("M2 38L15 55L7 65L0 61ZM21 59L34 56L43 72L38 86L27 82L20 67ZM22 101L46 93L40 115L34 118ZM18 149L39 143L31 159L27 166ZM16 186L25 176L31 193ZM21 218L35 218L25 239Z", "#655049");
    fill("M21 59L34 56L27 82L20 67ZM22 101L46 93L38 100L28 105ZM18 149L39 143L26 152ZM21 218L35 218L26 225Z", "#c7602e");
    fill("M37 86L45 73L60 84L44 83ZM40 115L46 93L53 107ZM39 143L50 136L48 156L32 164ZM19 213L35 203L48 210L34 218Z", "#120e14");
    c.save();
    c.clip(new Path2D(basalt));
    for (let i = 0; i < 340; i++) {
      c.fillStyle = i % 4 ? "#0a040894" : "#ffb67957";
      c.fillRect(i * 23 % 57, i * 53 % 257, i % 3 + 1, i % 2 + 1);
    }
    c.restore();
    fill("M7 73L18 95L5 86ZM2 111L16 105L22 121L10 126ZM38 126L42 137L29 134ZM4 170L12 156L18 179L13 179ZM25 199L33 202L33 209L20 208ZM1 236L12 226L5 215Z", "#08080b");
    line("M5 35L11 41L28 36M40 65L44 69M53 109L57 86L48 81M42 128L47 138M48 152L28 167M40 199L45 211L40 218", "#b18d5b8c", 1.8);
    fill("M52 61L59 65L53 70ZM56 116L62 106L69 110L65 117ZM43 172L50 166L53 178ZM33 245L42 235L37 246Z", "#392114");
    line("M57 115L62 108L67 110M46 172L49 169", "#f69414", 1.5);
    line(fault, "#ab2b04b8", 14);
    line(fault, "#ff5900", 8);
    line(cracks, "#ac2e00", 5);
    line(cracks, "#ff8202", 3);
    line(cracks, "#ffdc46", 1.4);
    line("M42 85L40 77L32 73M31 197L28 203L18 202M8 129L11 117M32 119L38 117L46 110M24 237L34 225", "#ff9625", 1.1);
  });
  // Separate the two banks along the very same fault. The seam is a real
  // gap onto the hot interior even at rest, widening under pressure.
  const bank = new Path2D(fault + "Z");
  paint(CRUST, () => {
    c.drawImage(canvas, ...ROCK, 0, 0, 80, 260);
    c.globalCompositeOperation = "destination-out";
    c.fillStyle = "black";
    c.fill(bank);
    line(fault, "black", 5);
  });
  paint(ROCK, () => {
    c.globalCompositeOperation = "destination-in";
    c.fillStyle = "black";
    c.fill(bank);
    c.globalCompositeOperation = "destination-out";
    line(fault, "black", 5);
  });
  paint(MAGMA, () => {
    line(fault, "#ef3002", 34);
    line(fault, "#ff7203", 24);
    line(fault, "#ffba0b", 15);
    line(fault, "#ffff89", 8);
    line(fault, "#fffde6", 3.5);
  });
  paint(CINDER, () => {
    fill("M1 7L8 1L15 5L12 15L5 17Z", "#1c1012");
    fill("M1 7L8 1L15 5L7 6L5 17Z", "#b74a19");
    line("M1 7L7 6L5 14", "#ffbb31", 2);
  });
  sheet = canvas;
}

function stamp(c: Context, tile: Tile, alpha: number, x: number, y: number, w = tile[2], h = tile[3]): void {
  if (!sheet || alpha < .004) return;
  c.globalAlpha = Math.min(1, alpha);
  c.drawImage(sheet, ...tile, x, y, w, h);
}

export function drawArmor(c: Context, f: EdgeFrame): void {
  const hit = f.reduced ? 0 : clamp01(1 - f.armorAge / .35);
  const bottom = f.right ? 679 : 770;
  const broken = f.shield === 0 && f.exit > 0;
  // Drain from the top. Keep dents after the impact light subsides.
  for (let i = 0; i < 5; i++) {
    const lift = clamp01(f.enter * 2 - i * .25);
    const split = broken ? clamp01(f.exit * 1.25 - .06 * i) : 0;
    const charge = clamp01(f.shield * 5 - i);
    const shock = hit * (i === Math.floor(f.shield * 5) ? 1 : .36);
    const x = -64 * (1 - lift) ** 2 - shock ** 3 * 7 - (broken ? 0 : 58 * f.exit ** 2);
    const y = bottom - 111 - i * 93;
    const w = 68 - i * i * 2.1;
    const alpha = f.alpha * lift;
    const glint = .5 + .5 * Math.cos(f.time * 3 - i * 1.5);
    c.save();
    c.translate(x, y);
    f.glow(w * .54, 57, 64, 113, (.17 + charge * .48) * lift * (1 - split), 1);
    if (split) {
      const energy = 1 - split ** 3;
      const drop = 58 * split ** 2;
      // The fractured halves tumble around their own centers. Keep the
      // bright torn bevel visible against the red health damage flash.
      for (let j = 0; j < 2; j++) {
        const sign = j ? 1 : -1;
        c.save();
        c.translate(w * .38 + split * (j === i % 2 ? 56 : 22), 60 + drop + sign * (25 + split * 51));
        c.rotate(sign * split * (1.23 + i * .17));
        stamp(c, j ? HEEL : CROWN, alpha * energy, -w * .38, -60 - sign * 25, w, 120);
        c.restore();
      }
      for (let j = 0; j < 3; j++) {
        const size = 7 + (i + j * 3) % 9;
        c.save();
        c.translate(w * .42 + split * (45 + j * 19), 60 + drop + split * (j * 36 - 61));
        c.rotate(i + split * (j + 3));
        stamp(c, SPLINTER, alpha * energy, -size / 2, -size / 2, size, size * 1.3);
        c.restore();
      }
      f.glow(30 + 43 * split, 57 + drop, 37, 61, energy * lift, 1);
    } else {
      stamp(c, PLATE, alpha, 0, 0, w, 120);
      stamp(c, SEAM, alpha * (.06 + charge * (.74 + glint * .2)), 0, 0, w, 120);
      if (charge < 1) stamp(c, DENT, alpha * Math.sqrt(1 - charge), w * (.1 + .06 * (i % 3)), 21 + (i % 3) * 9, w * .74, 69);
      f.glow(.44 * w, 28, 17, 15, (.24 + glint ** 4 * .56) * charge * lift);
      if (shock) f.glow(.54 * w, 54, 56, 74, shock * lift, 3);
    }
    c.restore();
  }
}

export function drawVampire(c: Context, f: EdgeFrame): void {
  // Send the pulse out along the vessel after the siphon reaches the hand.
  const travel = f.reduced ? 1 : clamp01((f.healAge - .34) / .44);
  const heal = Math.min(1, travel * 8, (1 - travel) * 4);
  const phase = f.time * .92 % 1;
  const beat = f.reduced ? .45 : clamp01(1 - ((phase - .16) / .15) ** 2)
    + .57 * clamp01(1 - ((phase - .44) / .12) ** 2);
  const root = f.right ? 365 : 478;
  const reach = f.enter * (1 - f.exit);
  for (let i = 0; i < 2; i++) {
    const h = (i ? (f.right ? 324 : 302) : (f.right ? 227 : 386)) * (.32 + .68 * reach);
    c.save();
    c.translate(0, root);
    c.scale(reach * ((i ? .75 : .94) + .04 * beat + .09 * heal), (i ? -1 : 1) * h / 268);
    c.translate(0, -268);
    f.glow(0, 122, 86, 232, .52 + .19 * beat + heal * .24, 0);
    f.glow(12, 146, 74, 156, .54 + .29 * beat + heal * .16, 1);
    stamp(c, RESERVE, f.alpha * Math.sqrt(f.bonusHp), 0, 0);
    stamp(c, VEINS, f.alpha * (.78 + .16 * beat + .06 * heal), 0, 0);
    f.glow(19, 191, 16 + beat * 15, 35, .34 + .41 * beat + .24 * heal);
    f.glow(41, 77, 16, 24, .24 + .39 * beat + .36 * heal);
    if (heal && sheet) {
      // Sweep a thin white front and a red wake along the actual forks.
      const front = 260 - travel * 256;
      for (let band = 0; band < 3; band++) {
        const start = front + band * 19;
        const height = Math.min(19, PULSE[3] - start);
        if (height <= 0) break;
        c.globalAlpha = f.alpha * heal * (1 - band * .4);
        c.drawImage(sheet, PULSE[0], PULSE[1] + start, PULSE[2], height, 0, start, PULSE[2], height);
      }
      f.glow(12 + travel * 29, front + 12, 48, 40, .96 * heal);
    }
    // Keep the suspended drops upright on the lower, inverted branch.
    if (i) {
      c.translate(0, 268);
      c.scale(1, -1);
    }
    stamp(c, DROP, f.alpha * .93, i ? 54 : 60, (i ? 134 : 169) + 3 * beat, 10 + heal * 2, 18 + 5 * heal);
    stamp(c, DROP, f.alpha * .84, i ? 66 : 75, (i ? 195 : 84) + 2 * beat, 6, 11);
    c.restore();
  }
}

export function drawRage(c: Context, f: EdgeFrame): void {
  const kill = f.reduced ? 0 : clamp01(1 - f.killAge / .46);
  const eruption = f.reduced ? 0 : clamp01(1 - f.bonusAge / .6);
  const rage = clamp01(f.kills / 5);
  const base = f.right ? 657 : 750;
  const reach = f.enter * (1 - f.exit);
  const rise = reach * (.73 + rage * .23 + kill * .2 + eruption * .65);
  const t = f.time * 4 + (f.right ? 3.7 : 0);
  f.glow(1, base - 124, 68, 242, reach * (.52 + .24 * rage), 0);
  f.glow(5, base - 96, 55, 173, reach * (.42 + kill * .34), 1);
  // Anchor the base while the upper curl leans and stretches independently.
  for (let i = 0; i < 5; i++) {
    const a = i * 2.41 + t * (1 + i * .04);
    const y = base - i * 45;
    const h = rise * (212 + 40 * Math.sin(a * .9));
    const w = (55 + 14 * Math.cos(a * .37)) * rise;
    const strength = reach * (1 - i / 6);
    f.glow(14, y - h * .34, 43, h * .47, strength * .38, 1);
    c.save();
    c.translate(0, y);
    c.transform(1, 0, .092 * Math.sin(a - 1.4), 1, 0, 0);
    stamp(c, FLAME, f.alpha * strength, 0, -h, w, h);
    c.restore();
  }

  const firstCut = base - (f.right ? 349 : 399);
  for (let i = 0; i < 3; i++) {
    const lit = f.kills > i;
    const flare = Math.max(eruption, (f.kills - 1) % 3 === i ? kill : 0);
    const y = firstCut + i * 52;
    const w = (i === 1 ? 107 : i === 0 ? 90 : 83) * clamp01(f.enter * 1.5 - i * .25) * (1 - f.exit) * (1 + .12 * flare);
    f.glow(15, y + 83, w * .66, 52, reach * (lit ? .74 : .33), 1);
    stamp(c, CLAW, f.alpha * reach, 0, y, w, 128);
    if (!lit) continue;
    stamp(c, BURN, f.alpha * reach * (.68 + .32 * flare), 0, y, w, 128);
    f.glow(w * .43, y + 66, 31, 27, reach * (.31 + .57 * flare));
    if (flare) {
      const sweep = 1 - flare ** 2;
      f.glow(w * sweep, y + 111 - sweep * 103, 39, 43, reach * flare, 3);
    }
  }
  if (eruption) {
    // Each spark leaves a different point on one of the three torn edges.
    // Follow the angle of the cut, then let the lighter flecks rise faster.
    const lift = 1 - eruption * eruption;
    for (let i = 0; i < 15; i++) {
      const cut = i % 3;
      const along = .11 + .69 * ((i * .618 + .37) % 1);
      const spread = Math.sin(i * 4.7 + 1);
      const x = along * (cut === 1 ? 106 : 86) + lift * (26 + 40 * spread);
      const y = firstCut + cut * 52 + 111 - along * 103 - (1 - eruption) * (109 + 14 * i);
      const h = (19 + 31 * (.5 + .5 * spread)) * eruption;
      stamp(c, FLAME, f.alpha * reach * eruption, x - 6, y - h, 10 + h * .13, h);
      f.glow(x, y, 5, 12, reach * eruption * .88, 3);
    }
  }
}

export function drawBlast(c: Context, f: EdgeFrame): void {
  const heat = f.reduced ? 0 : f.heat;
  const wave = f.reduced ? 0 : clamp01(1 - f.blastAge / .36);
  const reach = f.enter * (1 - f.exit);
  const base = f.right ? 680 : 777;
  const span = f.right ? 520 : 674;
  const center = base - span * .5;
  const fire = clamp01((heat - .2) * 1.25);
  const t = f.time * 5 + (f.right ? 2 : 0);

  // The middle bank opens first. Pressure travels up and down the seam,
  // then the plates close while the embers continue to cool.
  for (let i = 0; i < 3; i++) {
    const age = 1 - wave - (i === 1 ? 0 : i ? .11 : .16);
    const burst = clamp01(age * 9) * clamp01(1 - (age - .11) / .72) ** 2;
    const gap = 16 * burst + 5 * fire;
    const light = reach * (.62 + heat * .22 + .08 * Math.sin(t * .6 + i * 4));
    const flip = i === 1 ? -1 : 1;
    const y = center + (1 - i) * span * .306;
    const w = (i === 1 ? 68 : i ? 72 : 82) * f.enter;
    f.glow(5, y, 82, span * .32, light * .81, 1);
    c.save();
    c.translate(0, y + f.exit ** 2 * (72 + 19 * i));
    c.scale(w / 80, flip * span / 674);
    c.translate(0, -130);
    stamp(c, MAGMA, f.alpha * reach * (.83 + .17 * heat), gap * .36, 0);
    stamp(c, ROCK, f.alpha * reach, -gap * .17, 0);
    stamp(c, CRUST, f.alpha * reach, gap * .83 + 32 * f.exit ** 2, 0);
    f.glow(32 + gap * .4, 119, 32 + burst * 21, 53, light + burst * reach);
    f.glow(16, 65, 23, 21, light * .86, 3);
    f.glow(18, 211, 36, 26, light);
    if (burst) {
      f.glow(23 + gap * .4, 142, 43, 125, burst * reach, 3);
      f.glow(27 + gap * .4, 98, 52, 74, burst * reach, 3);
    }
    c.restore();
  }

  if (fire || wave) {
    // Short jets at impact become overlapping tongues rooted in the fault.
    for (let i = 0; i < 9; i++) {
      const phase = t * (1 + (i % 4) * .11) + i * 3.53;
      const jet = wave * clamp01(1.6 - Math.abs(i - 4) * .57);
      const strength = Math.max(fire * (.79 + .21 * Math.sin(phase)), jet);
      if (strength < .01) continue;
      const h = (94 + 79 * strength + 31 * Math.cos(phase * 1.48)) * span / 674;
      const w = 26 + 21 * strength + 9 * Math.sin(phase * 1.13) + jet * 14;
      c.save();
      c.translate(6 + (i % 3) * 6, base - (i + .1) * span / 11);
      c.transform(1, 0, .09 * Math.sin(phase) - jet * .13, 1, 0, 0);
      stamp(c, FLAME, f.alpha * reach * strength, 0, -h, w, h);
      f.glow(10, -h * .32, 24, h * .34, strength * reach * .73);
      c.restore();
    }
  }
  for (let i = 0; i < 22; i++) {
    const phase = (i * .618 + f.time * (.56 + .07 * (i % 7))) % 1;
    const x = 21 + phase * (30 + (i % 5) * 11) + 6 * Math.sin(i + phase * 5);
    const y = base - (i * 173 % (span - 60)) - phase * (94 + i * 3);
    const power = reach * Math.sin(phase * Math.PI) * (.64 + .36 * heat);
    if (i % 4 === 0) {
      stamp(c, CINDER, f.alpha * power, x, y, 4, 5);
    } else {
      f.glow(x, y, 4, 6 + heat * 7, power, 3);
    }
  }
  if (!wave) return;
  const travel = 1 - wave ** 2;
  const x = 24 + 79 * travel;
  const radius = 98 + 97 * travel;
  c.beginPath();
  c.moveTo(x - 47, center - radius);
  c.quadraticCurveTo(x + 47, center, x - 47, center + radius);
  c.quadraticCurveTo(x + 39, center, x - 47, center - radius);
  c.globalAlpha = f.alpha * reach * wave * .72;
  c.fillStyle = "#fffbb2";
  c.fill();
  f.glow(x, center, 32, radius, reach * wave * .64);
  for (let j = 0; j < 5; j++) {
    const size = 7 + j * 7 % 9;
    c.save();
    c.translate(28 + travel * (39 + j * 17 % 41), center + (j - 2) * (31 + 60 * travel) - 49 * wave * travel);
    c.rotate(j + travel * (j % 2 ? 4 : -3));
    stamp(c, CINDER, f.alpha * reach * Math.min(1, wave * 3), -size / 2, -size / 2, size, size);
    c.restore();
  }
}

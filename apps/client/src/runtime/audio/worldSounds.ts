import type { RuntimeBlockoutSpec } from "../map/spec/types";
import type { BuffType } from "../buffs/BuffTypes";
import { DeterministicRng, hashString32 } from "../utils/Rng";

type Point = { x: number; y: number; z: number };
export type Footing = "limestone" | "sandstone" | "stairs";
const IMPACT_LENGTH_S = {
  stone: .12, metal: .28, wood: .12, water: .12, brass: .28,
  plaster: .16, ceramic: .18, glass: .21, soft: .1,
};
export type ImpactMaterial = keyof typeof IMPACT_LENGTH_S;
export const IMPACT_MATERIALS = Object.keys(IMPACT_LENGTH_S) as ImpactMaterial[];
const BUFF_LENGTH_S = {
  ignition: .32, ward: .5, current: .36, pulse: .78,
  shock: .32, siphon: .59, shield: .23, break: .36, god: .26, oneTap: .26, extend: .12, blast: .46,
};
const LENGTH_S = {
  limestone: .12, sandstone: .12, stairs: .12, pass: .15, vest: .121, head: .083,
  ...IMPACT_LENGTH_S, ...BUFF_LENGTH_S,
};
type PickupAccent = "ignition" | "ward" | "current" | "pulse";
export const PICKUP_ACCENT: Record<BuffType, PickupAccent> = {
  speed_boost: "current", rapid_fire: "ignition", unlimited_ammo: "ignition", health_boost: "ward",
  vampire: "pulse", one_tap: "ignition", god_mode: "ward", chain_lightning: "current",
  explosive_rounds: "ignition", bullet_time: "current", aimbot: "current", berserker: "pulse",
};
export type WorldSound = keyof typeof LENGTH_S;
export const PASS_RADIUS_M = 1.65;

export function footingAt(map: RuntimeBlockoutSpec | null, { x, z }: Pick<Point, "x" | "z">): Footing {
  const zone = map?.zones.find(({ rect: r }) => x >= r.x && x < r.x + r.w && z >= r.y && z < r.y + r.h);
  if (!zone) return "limestone";
  const surface = map?.traversalSurfaces?.find(s => s.id === zone.surfaceId);
  if (surface?.kind === "ramp" && surface.visualStyle === "stairs") return "stairs";
  return zone.floorMaterialId?.includes("sandstone") ? "sandstone" : "limestone";
}

// Use only the segment actually flown. Clamping to the end of a blocked
// ray would turn a nearby wall impact into a bullet flying past the ear.
export function closestPass(
  { origin, direction, rangeM }: { origin: Point; direction: Point; rangeM: number },
  listener: Point, height: number, matrix: ArrayLike<number>,
) {
  const x = origin.x - listener.x, y = origin.y - listener.y - height, z = origin.z - listener.z;
  const along = -(x * direction.x + y * direction.y + z * direction.z);
  if (along < .5 || along >= rangeM) return;
  const dx = x + direction.x * along, dy = y + direction.y * along, dz = z + direction.z * along;
  const distanceM = Math.hypot(dx, dy, dz);
  if (distanceM >= PASS_RADIUS_M) return;
  const pan = (dx * matrix[0]! + dy * matrix[1]! + dz * matrix[2]!) / Math.max(.28, distanceM);
  return { distanceM, pan, point: { x: listener.x + dx, y: listener.y + height + dy, z: listener.z + dz } };
}

// Short mono details, cached once per material and pitched at playback.
// Footfalls layer these over the existing low boot thump.
export const WORLD_SOUND_RATE = 24000;
export function makeWorldSound(kind: WorldSound, rate = WORLD_SOUND_RATE): Float32Array<ArrayBuffer> {
  const rng = new DeterministicRng(hashString32(kind));
  const buff = kind in BUFF_LENGTH_S;
  const data = new Float32Array(Math.round(rate * LENGTH_S[kind]));
  const ring = (start: number, frequency: number, decay: number, level: number, sweep = 0) => {
    const end = buff ? Math.min(data.length, (start + 7 * decay) * rate) : data.length;
    for (let i = Math.round(start * rate); i < end; i++) {
      const t = i / rate - start;
      data[i] = data[i]! + level * Math.exp(-t / decay) * Math.sin(2 * Math.PI * t * (frequency + sweep * t));
    }
  };
  const grain = (start: number, decay: number, level: number, brightness: number, cutoff = .12) => {
    let low = 0, body = 0;
    for (let j = 0, i = Math.round(start * rate); i < data.length && j < 6 * decay * rate; i++, j++) {
      low += brightness * (rng.range(-1, 1) - low);
      body += cutoff * (low - body);
      data[i] = data[i]! + (low - body) * level * Math.exp(-j / (rate * decay));
    }
  };
  // Several grains carry the sole from heel to toe. Keep this in the
  // same short mono clip so it follows the boot through every wall filter.
  const scuff = (time: number, level: number, grit: number) => {
    grain(time, .021, level, .18, .024);
    for (let i = 0; i < 13; i++) {
      const at = rng.next() * .066;
      grain(time + at, rng.range(.002, .006), level * (.48 - at * 5), grit);
    }
  };
  // Damped, uneven surface modes. A short noisy contact roughens the
  // ringing without the pure sustained note of a confirmation sound.
  const strike = (start: number, hz: number, decay: number, level: number) => {
    const end = Math.min(data.length, Math.round((start + 6 * decay) * rate));
    const f = 2 * Math.PI * hz / rate;
    let displacement = 0;
    for (let i = Math.round(start * rate); i < end; i++) {
      const t = i / rate - start;
      displacement += rng.range(-.3, .3);
      data[i] = data[i]! + level * Math.exp(-t / decay) * Math.sin(t * rate * f + displacement);
    }
  };
  // Rapid pressure drop that settles into a low resonance. The overtone
  // keeps the strike audible on speakers too small to reproduce the bass.
  const thump = (start: number, pitch: number, decay: number, level: number) => {
    const end = Math.min(data.length, (start + 7 * decay) * rate);
    for (let i = Math.round(start * rate); i < end; i++) {
      const t = i / rate - start;
      const phase = 2 * Math.PI * (pitch * t + 2.6 * (1 - Math.exp(-62 * t)));
      data[i] = data[i]! + level * Math.exp(-t / decay) * (Math.sin(phase) + .28 * Math.sin(2 * phase));
    }
  };
  switch (kind) {
    // Accents leave the second half of the shared electrical pickup untouched.
    case "ignition":
      thump(.018, 86, .057, .46);
      grain(.026, .07, .84, .24, .024);
      for (let i = 0; i < 15; i++) grain(rng.range(.06, .24), .005, .29, .64);
      break;
    case "ward":
      ring(.026, 354, .106, .21);
      ring(.029, 817, .071, .14);
      ring(.032, 1180, .048, .08);
      grain(.023, .03, .32, .42);
      break;
    case "current":
      for (const t of [.01, .056, .072, .138, .185, .198, .246]) {
        grain(t, .011, .56, .8);
        ring(t, 515, .014, .13, -3900);
      }
      break;
    case "pulse":
      thump(.005, 68, .061, .4);
      thump(.194, 97, .058, .49);
      thump(.603, 64, .044, .32);
      grain(.013, .084, .57, .081, .01);
      grain(.196, .043, .61, .14, .017);
      break;
    case "shock":
      // The second snap coincides with the arc's visible return stroke.
      for (const t of [.006, .022, .029, .036, .071, .104, .116, .124, .17, .178, .231, .267]) {
        grain(t, .008, .63, .95);
        ring(t, rng.range(390, 730), .011, .19, -4700);
      }
      grain(.113, .042, .71, .46, .04);
      thump(.116, 142, .028, .32);
      break;
    case "siphon":
      // Rising suction, then a wet double beat as the blood reaches the player.
      for (let i = 0; i < 27; i++) grain(.012 * i, .027, .19 + .012 * i, .07 + i * .009, .04);
      for (let i = 0; i < 12; i++) grain(rng.range(.315, .397), .008, .33, .37, .024);
      thump(.334, 81, .046, .65);
      grain(.335, .033, .52, .23, .038);
      thump(.455, 107, .028, .32);
      break;
    case "shield":
      grain(0, .019, .55, .88);
      ring(.002, 476, .035, .29);
      ring(.003, 1128, .049, .24);
      ring(.004, 1740, .033, .21);
      ring(.008, 3150, .022, .14);
      break;
    case "break":
      thump(0, 108, .041, .47);
      grain(0, .044, .62, .55);
      for (let i = 0; i < 16; i++) {
        const at = rng.next() ** 2 * .25;
        ring(at, rng.range(680, 2870), .024, .135);
        grain(at, .009, .35, .92);
      }
      break;
    case "god":
      // The field absorbs the hit in place. A short electrical crackle folds
      // into a low pressure thump and a decaying, downward-bending resonance.
      thump(.001, 106, .041, .67);
      ring(.002, 535, .046, .25, -850);
      ring(.005, 316, .064, .16, -310);
      grain(0, .013, .51, .67);
      for (let i = 0; i < 5; i++) grain(.008 + i * .009, .004, .73, .32 - i * .05);
      break;
    case "oneTap":
      thump(.019, 94, .05, .66);
      grain(.023, .021, .84, .36, .035);
      grain(.057, .023, .58, .27, .03);
      break;
    case "extend":
      grain(.005, .006, .53, .94);
      ring(.005, 1250, .006, .45);
      ring(.048, 1890, .009, .52);
      break;
    case "blast":
      thump(.022, 66, .097, .64);
      thump(.137, 86, .064, .29);
      grain(0, .072, .81, .31, .023);
      grain(.035, .123, .94, .14, .01);
      for (let i = 0; i < 19; i++) grain(rng.next() ** 2 * .31, .007, .3, .69);
      break;
    case "limestone":
      grain(0, .006, .52, .67);
      strike(.003, 630, .006, .14);
      scuff(.019, .54, .63);
      break;
    case "sandstone":
      grain(0, .008, .32, .44);
      scuff(.008, .46, .57);
      for (let i = 0; i < 23; i++) grain(.022 + rng.next() ** 2 * .078, .004, rng.range(.08, .27), .59);
      break;
    case "stairs":
      grain(0, .009, .56, .65);
      strike(0, 355, .014, .23);
      grain(.027, .014, .64, .48, .038);
      strike(.031, 670, .011, .145);
      scuff(.034, .5, .58);
      break;
    case "vest":
      // Cloth tears over a padded stop. Buckles chatter once as the rig shifts.
      grain(0, .007, .66, .67);
      thump(.001, 117, .018, .61);
      grain(.004, .024, .84, .28, .037);
      strike(.012, 588, .009, .17);
      for (const t of [.024, .035, .058]) {
        grain(t, .006, .31, .73);
        strike(t, rng.range(1160, 1800), .006, .075);
      }
      break;
    case "head":
      // A short brittle double crack, with no added pitch cue or sustained ring.
      grain(0, .007, .88, .92);
      strike(0, 1530, .008, .32);
      thump(.002, 217, .011, .38);
      grain(.009, .012, .69, .65, .046);
      strike(.011, 2800, .009, .23);
      strike(.015, 830, .008, .24);
      for (const t of [.017, .024, .031, .043]) {
        grain(t, .006, .46, .86);
        strike(t, rng.range(1720, 3150), .005, .13);
      }
      break;
    case "pass":
      // A short pressure crack followed by air losing its high end.
      grain(0, .004, .85, .95);
      for (let i = 0; i < 9; i++) grain(.003 + i * .008, .014, .42 - i * .035, .72 - i * .065);
      ring(.002, 1970, .026, .073, -7900);
      break;
    case "metal":
      grain(0, .007, .76, .89);
      strike(0, 2300, .033, .127);
      strike(0, 4100, .021, .132);
      strike(.003, 1360, .027, .103);
      grain(.003, .016, .51, .49, .043);
      grain(.024, .008, .31, .74);
      break;
    case "brass":
      grain(0, .007, .72, .85);
      strike(0, 965, .063, .115);
      strike(.001, 2150, .034, .1);
      strike(.002, 3420, .02, .115);
      strike(.006, 1018, .049, .081);
      grain(.003, .017, .54, .41, .043);
      grain(.022, .012, .29, .62);
      break;
    case "stone":
      grain(0, .011, .87, .77);
      strike(0, 1120, .008, .18);
      grain(.003, .019, .48, .21, .03);
      for (let i = 0; i < 7; i++) grain(rng.range(.015, .085), .003, .29, .8);
      break;
    case "plaster":
      // A dry snap followed by grains coming free in a soft cascade.
      grain(0, .006, .72, .7);
      grain(.004, .037, .71, .31, .046);
      for (let i = 0; i < 9; i++) grain(rng.range(.018, .114), .005, .26, .65);
      break;
    case "ceramic":
      grain(0, .007, .77, .83);
      strike(0, 1570, .013, .219);
      strike(0, 680, .009, .185);
      strike(.001, 3260, .012, .17);
      for (const at of [.023, .049, .085]) {
        grain(at, .004, .34, .78);
        strike(at, rng.range(1850, 3450), .009, .13);
      }
      break;
    case "glass":
      // One pierced pane with fine falling fragments, no sustained crash.
      grain(0, .006, .76, .96);
      strike(0, 3740, .014, .22);
      for (const at of [.009, .016, .035, .052, .081, .119]) {
        grain(at, .002, .23, .94);
        strike(at, rng.range(2700, 5460), .012, .12);
      }
      break;
    case "soft":
      grain(0, .014, .59, .32, .045);
      grain(.007, .006, .32, .76);
      grain(.017, .014, .28, .44);
      break;
    case "water":
      grain(0, .032, .79, .58);
      for (let i = 0; i < 12; i++) ring(rng.range(.004, .076), rng.range(390, 1490), .006, .17, 9500);
      break;
    case "wood":
      grain(0, .011, .67, .54);
      strike(0, 385, .012, .29);
      grain(.002, .021, .68, .26, .029);
      strike(0, 860, .009, .17);
      grain(.015, .008, .52, .63);
      for (const at of [.031, .039, .067]) grain(at, .003, .24, .72);
      break;
  }
  for (let i = 0; i < data.length; i++) {
    const sample = buff ? Math.tanh(data[i]!) : Math.max(-1, Math.min(1, data[i]!));
    data[i] = sample * Math.min(1, (data.length - i - 1) / 96);
  }
  return data;
}
